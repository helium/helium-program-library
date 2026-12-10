import { publicProcedure } from "@/server/api/procedures";
import { initCachedProgram } from "@/lib/anchor-idl-cache";
import { createSolanaConnection, getCluster } from "@/lib/solana";
import {
  generateTransactionTag,
  TRANSACTION_TYPES,
} from "@/lib/utils/transaction-tags";
import {
  delegatedPositionKey,
  getLockupEffectiveEndTs,
  init as initHsd,
  PROGRAM_ID as HSD_PROGRAM_ID,
  subDaoKey,
} from "@helium/helium-sub-daos-sdk";
import {
  delegationClaimBotKey,
  init as initHplCrons,
  PROGRAM_ID as HPL_CRONS_PROGRAM_ID,
} from "@helium/hpl-crons-sdk";
import {
  init as initProxy,
  PROGRAM_ID as PROXY_PROGRAM_ID,
} from "@helium/nft-proxy-sdk";
import { HNT_MINT } from "@helium/spl-utils";
import {
  PROGRAM_ID as TUKTUK_PROGRAM_ID,
  init as initTuktuk,
  nextAvailableTaskIds,
  taskKey,
} from "@helium/tuktuk-sdk";
import {
  init as initVsr,
  positionKey,
  PROGRAM_ID as VSR_PROGRAM_ID,
} from "@helium/voter-stake-registry-sdk";
import { NATIVE_MINT } from "@solana/spl-token";
import {
  AccountMeta,
  LAMPORTS_PER_SOL,
  PublicKey,
  SYSVAR_CLOCK_PUBKEY,
  SystemProgram,
  TransactionInstruction,
} from "@solana/web3.js";
import BN from "bn.js";
import {
  getTotalTransactionFees,
  getMinWalletRentLamports,
  getRentLamports,
} from "@/lib/utils/balance-validation";
import { getJitoTipAmountLamports } from "@/lib/utils/jito";
import { toTokenAmountOutput } from "@/lib/utils/token-math";
import {
  requireOwnedPosition,
  validatePositionOwnershipBatch,
  getCurrentSeasonEnd,
  changeDelegationAccounts,
  closeDelegationAccounts,
  delegateAccounts,
  extendExpirationAccounts,
  extendClosesInCurrentEpoch,
  DELEGATION_CLOSES_THIS_EPOCH,
  lockupEffectiveEndTs,
  buildClaimInstructions,
  type ClaimInstructionsResult,
  buildBatchedTransactions,
  PREPAID_TX_FEES,
  TASK_QUEUE,
  HNT_EPOCH,
  getLockupKind,
  LockupKind,
  getAutomationRentLamports,
  getMissingEpochInfoRentLamports,
  DELEGATED_POSITION_SPACE,
  DELEGATION_CLAIM_TASK_SPACE,
  initDelegationClaimBotAccounts,
  startDelegationClaimBotAccounts,
  closeDelegationClaimBotAccounts,
  fetchTaskRentRefunds,
  delegationSubmitsInParallel,
  epochBlockingDelegation,
  changedPositionMints,
  blockingEpochMessage,
} from "../helpers";
import type { InstructionGroup } from "../helpers";

export const delegate = publicProcedure.governance.delegatePositions.handler(
  async ({ input, errors }) => {
    const {
      walletAddress,
      positionMints,
      subDaoMint,
      automationEnabled = false,
    } = input;

    const { connection, provider } = createSolanaConnection(walletAddress);
    const walletPubkey = new PublicKey(walletAddress);
    const subDaoMintPubkey = new PublicKey(subDaoMint);

    const [vsrProgram, hsdProgram, proxyProgram, hplCronsProgram] =
      await Promise.all([
        initCachedProgram(initVsr, VSR_PROGRAM_ID, provider),
        initCachedProgram(initHsd, HSD_PROGRAM_ID, provider),
        initCachedProgram(initProxy, PROXY_PROGRAM_ID, provider),
        initCachedProgram(initHplCrons, HPL_CRONS_PROGRAM_ID, provider),
      ]);

    const [subDaoK] = subDaoKey(subDaoMintPubkey);
    const subDaoAcc = await hsdProgram.account.subDaoV0.fetchNullable(subDaoK);

    if (!subDaoAcc) {
      throw errors.NOT_FOUND({ message: "Sub-DAO not found" });
    }

    const clock = await connection.getAccountInfo(SYSVAR_CLOCK_PUBKEY);
    const unixTime = clock!.data.readBigInt64LE(8 * 4);
    const now = new BN(Number(unixTime));

    const positionsNeedingClaim: {
      mint: PublicKey;
      pubkey: PublicKey;
      account: Awaited<ReturnType<typeof vsrProgram.account.positionV0.fetch>>;
      delegatedPositionKey: PublicKey;
      delegatedPosition: Awaited<
        ReturnType<typeof hsdProgram.account.delegatedPositionV0.fetch>
      >;
    }[] = [];

    const positionInfos: {
      positionMintPubkey: PublicKey;
      positionPubkey: PublicKey;
      positionAcc: Awaited<
        ReturnType<typeof vsrProgram.account.positionV0.fetch>
      >;
      delegatedPosKey: PublicKey;
      delegatedPositionAcc: Awaited<
        ReturnType<typeof hsdProgram.account.delegatedPositionV0.fetch>
      > | null;
      registrar: Awaited<ReturnType<typeof vsrProgram.account.registrar.fetch>>;
      proxyConfig: Awaited<
        ReturnType<typeof proxyProgram.account.proxyConfigV0.fetch>
      >;
      needsChange: boolean;
      /** `registrar.clock_unix_timestamp()` for this position's registrar. */
      now: BN;
    }[] = [];

    const positionMintPubkeys = positionMints.map((m) => new PublicKey(m));
    const positionPubkeys = positionMintPubkeys.map((m) => positionKey(m)[0]);
    const delegatedPosKeys = positionPubkeys.map(
      (p) => delegatedPositionKey(p)[0],
    );

    const delegationClaimBotKeys = delegatedPosKeys.map(
      (p) => delegationClaimBotKey(TASK_QUEUE, p)[0],
    );

    const [
      positionAccounts,
      delegatedPositionAccounts,
      positionOwnership,
      delegationClaimBots,
      taskQueueAcc,
    ] = await Promise.all([
      vsrProgram.account.positionV0.fetchMultiple(positionPubkeys),
      hsdProgram.account.delegatedPositionV0.fetchMultiple(delegatedPosKeys),
      // One getMultipleAccounts per 100 positions instead of one
      // getAccountInfo per position.
      validatePositionOwnershipBatch(
        connection,
        positionMintPubkeys,
        walletPubkey,
      ),
      hplCronsProgram.account.delegationClaimBotV0.fetchMultiple(
        delegationClaimBotKeys,
      ),
      automationEnabled
        ? initCachedProgram(initTuktuk, TUKTUK_PROGRAM_ID, provider).then(
            (tuktukProgram) =>
              tuktukProgram.account.taskQueueV0.fetchNullable(TASK_QUEUE),
          )
        : Promise.resolve(null),
    ]);

    // Tuktuk closes a bot's next task only to the rent refund that task names. One read per
    // 100 tasks covers every bot that still points at a task.
    const nextTaskKeys: PublicKey[] = [];
    for (const bot of delegationClaimBots) {
      if (bot && !bot.nextTask.equals(PublicKey.default)) {
        nextTaskKeys.push(bot.nextTask);
      }
    }
    const taskRentRefunds =
      nextTaskKeys.length > 0
        ? await initCachedProgram(initTuktuk, TUKTUK_PROGRAM_ID, provider).then(
            (tuktukProgram) =>
              fetchTaskRentRefunds(connection, tuktukProgram, nextTaskKeys),
          )
        : new Map<string, PublicKey>();
    /** The remaining accounts that let an instruction refund the task it dequeues. */
    const taskRentRefundMetas = (nextTask: PublicKey): AccountMeta[] => {
      const rentRefund = taskRentRefunds.get(nextTask.toBase58());
      return rentRefund
        ? [{ pubkey: rentRefund, isWritable: true, isSigner: false }]
        : [];
    };

    const registrarCache = new Map<
      string,
      Awaited<ReturnType<typeof vsrProgram.account.registrar.fetch>>
    >();
    const proxyConfigCache = new Map<
      string,
      Awaited<ReturnType<typeof proxyProgram.account.proxyConfigV0.fetch>>
    >();

    for (let i = 0; i < positionMints.length; i++) {
      const positionAcc = positionAccounts[i];
      if (!positionAcc) {
        throw errors.NOT_FOUND({
          message: `Position ${positionMints[i]} not found`,
        });
      }

      requireOwnedPosition(
        positionOwnership[i].isOwner,
        positionMints[i],
        errors,
      );

      const registrarKey = positionAcc.registrar.toBase58();
      let registrar = registrarCache.get(registrarKey);
      if (!registrar) {
        registrar = await vsrProgram.account.registrar.fetch(
          positionAcc.registrar,
        );
        registrarCache.set(registrarKey, registrar);
      }

      // The program judges every lockup, expiration and season against
      // `registrar.clock_unix_timestamp()`, which is the cluster clock plus
      // the registrar's time_offset. Zero on mainnet; tests dial it forward.
      const positionNow = now.add(registrar.timeOffset);

      const lockupKind = getLockupKind(positionAcc.lockup);
      if (
        lockupKind !== LockupKind.CONSTANT &&
        positionAcc.lockup.endTs.lte(positionNow)
      ) {
        throw errors.BAD_REQUEST({
          message: "Position lockup has fully decayed and cannot be delegated",
        });
      }

      const proxyConfigKey = registrar.proxyConfig.toBase58();
      let proxyConfig = proxyConfigCache.get(proxyConfigKey);
      if (!proxyConfig) {
        proxyConfig = await proxyProgram.account.proxyConfigV0.fetch(
          registrar.proxyConfig,
        );
        proxyConfigCache.set(proxyConfigKey, proxyConfig);
      }

      const delegatedPositionAcc = delegatedPositionAccounts[i];

      const needsChange =
        delegatedPositionAcc !== null &&
        !delegatedPositionAcc.subDao.equals(subDaoK);

      if (needsChange) {
        positionsNeedingClaim.push({
          mint: positionMintPubkeys[i],
          pubkey: positionPubkeys[i],
          account: positionAcc,
          delegatedPositionKey: delegatedPosKeys[i],
          delegatedPosition: delegatedPositionAcc,
        });
      }

      positionInfos.push({
        positionMintPubkey: positionMintPubkeys[i],
        positionPubkey: positionPubkeys[i],
        positionAcc,
        delegatedPosKey: delegatedPosKeys[i],
        delegatedPositionAcc,
        registrar,
        proxyConfig,
        needsChange,
        now: positionNow,
      });
    }

    /**
     * The per-position half of every delegation instruction's account list.
     * Supplied explicitly so `accountsStrict` leaves Anchor no account to
     * resolve, and its resolvers make no RPC calls.
     */
    const positionAccountArgs = (info: (typeof positionInfos)[number]) => ({
      wallet: walletPubkey,
      position: info.positionPubkey,
      positionMint: info.positionMintPubkey,
      lockupEndTs: lockupEffectiveEndTs(info.positionAcc.lockup),
      genesisEndTs: info.positionAcc.genesisEnd,
      registrar: info.positionAcc.registrar,
      proxyConfig: info.registrar.proxyConfig,
      dao: subDaoAcc.dao,
      delegatedPosition: info.delegatedPosKey,
      now: info.now,
    });

    const tag = generateTransactionTag({
      type: TRANSACTION_TYPES.DELEGATION_DELEGATE,
      walletAddress,
      subDaoMint,
      positionCount: positionMints.length,
    });

    // change_delegation_v0 rejects an expired delegation
    // (CannotExtendExpiredPosition), so a sub-DAO change on one closes it and
    // delegates afresh, the same as a re-delegation to the same sub-DAO.
    const expiredPositionInfos = positionInfos.filter(
      (info) =>
        info.delegatedPositionAcc &&
        info.delegatedPositionAcc.expirationTs.lte(info.now),
    );

    for (const info of expiredPositionInfos) {
      // A change is already queued for its claims above.
      if (info.needsChange) continue;
      positionsNeedingClaim.push({
        mint: info.positionMintPubkey,
        pubkey: info.positionPubkey,
        account: info.positionAcc,
        delegatedPositionKey: info.delegatedPosKey,
        delegatedPosition: info.delegatedPositionAcc!,
      });
    }

    const expiredCloseInstructions: TransactionInstruction[] = [];
    // close_delegation_v0 opens the old sub-DAO's current epoch info
    // (init_if_needed), and the wallet pays its rent.
    const expiredCloseEpochInfoKeys: PublicKey[] = [];
    for (const info of expiredPositionInfos) {
      const accounts = closeDelegationAccounts({
        ...positionAccountArgs(info),
        subDao: info.delegatedPositionAcc!.subDao,
        expirationTs: info.delegatedPositionAcc!.expirationTs,
      });
      expiredCloseInstructions.push(
        await hsdProgram.methods
          .closeDelegationV0()
          .accountsStrict(accounts)
          .instruction(),
      );
      expiredCloseEpochInfoKeys.push(accounts.subDaoEpochInfo);
      info.delegatedPositionAcc = null;
    }

    let claimResult: ClaimInstructionsResult = {
      instructionBatches: [],
      hasMore: false,
      hasRewards: false,
      rewardMints: [],
      unclaimableEpochs: [],
    };

    if (positionsNeedingClaim.length > 0) {
      claimResult = await buildClaimInstructions({
        positions: positionsNeedingClaim,
        walletPubkey,
        connection,
        hsdProgram,
        vsrProgram,
      });

      // closeDelegationV0 and changeDelegationV0 both fail unless every
      // required epoch is claimed, so an unclaimable one blocks both.
      const blocking = epochBlockingDelegation({
        unclaimableEpochs: claimResult.unclaimableEpochs,
        changedMints: changedPositionMints(positionInfos),
        closedMints: expiredPositionInfos.map(
          (info) => info.positionMintPubkey,
        ),
      });
      if (blocking) {
        throw errors.BAD_REQUEST({
          message: blockingEpochMessage(blocking),
        });
      }

      if (claimResult.hasMore) {
        const claimGroups: InstructionGroup[] =
          claimResult.instructionBatches.map((instructions) => ({
            instructions,
            metadata: {
              type: "delegation_claim_rewards",
              description:
                "Claim delegation rewards before changing delegation",
            },
          }));

        const {
          transactions: claimTransactions,
          versionedTransactions: claimVersionedTxs,
        } = await buildBatchedTransactions({
          groups: claimGroups,
          connection,
          feePayer: walletPubkey,
        });

        const claimTxFee = await getTotalTransactionFees(
          connection,
          claimVersionedTxs,
        );
        const claimCluster = getCluster();
        const claimJitoTipCost =
          (claimCluster === "mainnet" || claimCluster === "mainnet-beta") &&
          claimVersionedTxs.length > 1
            ? getJitoTipAmountLamports()
            : 0;
        const claimRequired = claimTxFee + claimJitoTipCost;

        const claimWalletBalance = await connection.getBalance(walletPubkey);
        if (claimWalletBalance < claimRequired) {
          throw errors.INSUFFICIENT_FUNDS({
            message: "Insufficient SOL balance for transaction fees",
            data: { required: claimRequired, available: claimWalletBalance },
          });
        }

        return {
          transactionData: {
            transactions: claimTransactions,
            parallel: false,
            tag,
          },
          hasMore: true,
          estimatedSolFee: await toTokenAmountOutput(
            new BN(claimTxFee),
            NATIVE_MINT.toBase58(),
          ),
        };
      }
    }

    const allGroups: InstructionGroup[] = [];
    const epochInfoKeys: PublicKey[] = [...expiredCloseEpochInfoKeys];

    // Every automated position queues its own tuktuk task, so all the ids are
    // reserved from one bitmap read up front. Reading the bitmap per position
    // hands out ids the earlier positions in this same bundle already took, and
    // the duplicate task account makes the bundle fail on-chain.
    // nextAvailableTaskIds throws when the queue holds fewer free ids than asked.
    let reservedTaskIds: number[] = [];
    if (taskQueueAcc) {
      try {
        reservedTaskIds = nextAvailableTaskIds(
          taskQueueAcc.taskBitmap,
          positionInfos.length,
          false,
          taskQueueAcc.capacity,
        );
      } catch {
        throw errors.BAD_REQUEST({
          message:
            "The automation task queue does not have enough free slots. Try again later or delegate fewer positions at a time.",
        });
      }
    }

    for (const instructions of claimResult.instructionBatches) {
      allGroups.push({
        instructions,
        metadata: {
          type: "delegation_claim_rewards",
          description: "Claim delegation rewards before changing delegation",
        },
      });
    }

    if (expiredCloseInstructions.length > 0) {
      allGroups.push({
        instructions: expiredCloseInstructions,
        metadata: {
          type: "delegation_close_expired",
          description: "Close expired delegations before re-delegating",
        },
      });
    }

    /**
     * What each position needs, decided before anything is built. Every
     * rejection this endpoint owns is raised here rather than partway through
     * the build below, in position order and delegation before automation.
     */
    const positionPlans = positionInfos.map((info, index) => {
      const { positionAcc, delegatedPositionAcc, proxyConfig } = info;
      const seasonEnd = getCurrentSeasonEnd(proxyConfig.seasons, info.now);

      let delegation: "delegate" | "change" | "extend" | null = null;
      if (
        !delegatedPositionAcc ||
        !delegatedPositionAcc.subDao.equals(subDaoK)
      ) {
        if (!seasonEnd) {
          throw errors.BAD_REQUEST({
            message: "No valid expiration timestamp found",
          });
        }
        delegation = delegatedPositionAcc ? "change" : "delegate";
      } else if (seasonEnd) {
        const newExpirationTs = Math.min(
          seasonEnd.toNumber(),
          getLockupEffectiveEndTs(positionAcc.lockup).toNumber(),
        );
        if (delegatedPositionAcc.expirationTs.lt(new BN(newExpirationTs))) {
          if (
            extendClosesInCurrentEpoch({
              expirationTs: delegatedPositionAcc.expirationTs,
              newExpirationTs: new BN(newExpirationTs),
              now: info.now,
            })
          ) {
            throw errors.BAD_REQUEST({ message: DELEGATION_CLOSES_THIS_EPOCH });
          }
          delegation = "extend";
        }
      }

      const claimBot = delegationClaimBots[index];

      if (
        automationEnabled &&
        delegatedPositionAcc &&
        delegatedPositionAcc.lastClaimedEpoch.toNumber() < HNT_EPOCH &&
        !info.needsChange
      ) {
        throw errors.BAD_REQUEST({
          message:
            "Must claim IOT/MOBILE delegation rewards before enabling automation",
        });
      }

      return {
        info,
        seasonEnd,
        delegation,
        claimBot,
        claimBotKey: delegationClaimBotKeys[index],
        createsClaimBot: automationEnabled && !claimBot,
        // One id per automated position, taken by index from the single
        // bitmap read, so no two positions in this bundle claim the same task.
        taskId:
          automationEnabled && taskQueueAcc ? reservedTaskIds[index] : null,
      };
    });

    const newClaimBots = positionPlans.filter(
      (plan) => plan.createsClaimBot,
    ).length;

    // Every instruction below is built with accountsStrict, so Anchor never
    // runs its resolvers and nothing here touches the network: a plain loop
    // costs the same as building them concurrently.
    for (const plan of positionPlans) {
      const { info, seasonEnd, delegation, claimBot, claimBotKey } = plan;
      const {
        positionMintPubkey,
        positionPubkey,
        delegatedPosKey,
        delegatedPositionAcc,
      } = info;

      const delegationInstructions: TransactionInstruction[] = [];

      if (delegation === "delegate") {
        const accounts = delegateAccounts({
          ...positionAccountArgs(info),
          subDao: subDaoK,
          seasonEndTs: seasonEnd!,
        });
        delegationInstructions.push(
          await hsdProgram.methods
            .delegateV0()
            .accountsStrict(accounts)
            .instruction(),
        );
        epochInfoKeys.push(
          accounts.subDaoEpochInfo,
          accounts.closingTimeSubDaoEpochInfo,
          accounts.genesisEndSubDaoEpochInfo,
        );
      } else if (delegation === "change") {
        const accounts = changeDelegationAccounts({
          ...positionAccountArgs(info),
          subDao: subDaoK,
          oldSubDao: delegatedPositionAcc!.subDao,
          expirationTs: delegatedPositionAcc!.expirationTs,
          seasonEndTs: seasonEnd!,
        });
        delegationInstructions.push(
          await hsdProgram.methods
            .changeDelegationV0()
            .accountsStrict(accounts)
            .instruction(),
        );
        epochInfoKeys.push(
          accounts.subDaoEpochInfo,
          accounts.closingTimeSubDaoEpochInfo,
          accounts.genesisEndSubDaoEpochInfo,
          accounts.oldSubDaoEpochInfo,
          accounts.oldClosingTimeSubDaoEpochInfo,
          accounts.oldGenesisEndSubDaoEpochInfo,
        );
      } else if (delegation === "extend") {
        const accounts = extendExpirationAccounts({
          ...positionAccountArgs(info),
          subDao: delegatedPositionAcc!.subDao,
          expirationTs: delegatedPositionAcc!.expirationTs,
          seasonEndTs: seasonEnd!,
        });
        delegationInstructions.push(
          await hsdProgram.methods
            .extendExpirationTsV0()
            .accountsStrict(accounts)
            .instruction(),
        );
        epochInfoKeys.push(
          accounts.closingTimeSubDaoEpochInfo,
          accounts.genesisEndSubDaoEpochInfo,
        );
      }

      const claimBotArgs = {
        wallet: walletPubkey,
        taskQueue: TASK_QUEUE,
        position: positionPubkey,
        positionMint: positionMintPubkey,
        delegatedPosition: delegatedPosKey,
        delegationClaimBot: claimBotKey,
      };

      const automationInstructions: TransactionInstruction[] = [];

      if (!automationEnabled) {
        if (claimBot) {
          automationInstructions.push(
            await hplCronsProgram.methods
              .closeDelegationClaimBotV0()
              .accountsStrict(
                closeDelegationClaimBotAccounts({
                  ...claimBotArgs,
                  nextTask: claimBot.nextTask,
                  rentRefund: claimBot.rentRefund,
                }),
              )
              .remainingAccounts(taskRentRefundMetas(claimBot.nextTask))
              .instruction(),
          );
        }
      } else {
        if (plan.createsClaimBot) {
          automationInstructions.push(
            await hplCronsProgram.methods
              .initDelegationClaimBotV0()
              .accountsStrict(initDelegationClaimBotAccounts(claimBotArgs))
              .instruction(),
            SystemProgram.transfer({
              fromPubkey: walletPubkey,
              toPubkey: claimBotKey,
              lamports: BigInt(PREPAID_TX_FEES * LAMPORTS_PER_SOL),
            }),
          );
        }

        if (plan.taskId !== null) {
          const task = taskKey(TASK_QUEUE, plan.taskId)[0];
          automationInstructions.push(
            await hplCronsProgram.methods
              .startDelegationClaimBotV1({ taskId: plan.taskId })
              .accountsStrict(
                startDelegationClaimBotAccounts({
                  ...claimBotArgs,
                  task,
                  nextTask:
                    !claimBot || claimBot.nextTask.equals(PublicKey.default)
                      ? task
                      : claimBot.nextTask,
                  rentRefund: claimBot?.rentRefund || walletPubkey,
                  subDao: subDaoK,
                  dao: subDaoAcc.dao,
                  hntMint: HNT_MINT,
                }),
              )
              .remainingAccounts(
                claimBot ? taskRentRefundMetas(claimBot.nextTask) : [],
              )
              .instruction(),
          );
        }
      }

      if (delegationInstructions.length > 0) {
        allGroups.push({
          instructions: delegationInstructions,
          metadata: {
            type: "delegation_delegate",
            description: "Delegate position to sub-DAO",
          },
        });
      }

      if (automationInstructions.length > 0) {
        allGroups.push({
          instructions: automationInstructions,
          metadata: {
            type: "delegation_automation",
            description: automationEnabled
              ? "Enable delegation claim automation"
              : "Disable delegation claim automation",
          },
        });
      }
    }

    if (allGroups.length === 0) {
      return {
        transactionData: { transactions: [], parallel: false, tag },
        hasMore: false,
        estimatedSolFee: await toTokenAmountOutput(
          new BN(0),
          NATIVE_MINT.toBase58(),
        ),
      };
    }

    const {
      transactions: allTransactions,
      versionedTransactions,
      hasMore,
    } = await buildBatchedTransactions({
      groups: allGroups,
      connection,
      feePayer: walletPubkey,
    });

    const txFees = await getTotalTransactionFees(
      connection,
      versionedTransactions,
    );
    const cluster = getCluster();
    const jitoTipCost =
      (cluster === "mainnet" || cluster === "mainnet-beta") &&
      versionedTransactions.length > 1
        ? getJitoTipAmountLamports()
        : 0;
    // Only a position that gets a new claim bot is topped up; an existing bot
    // keeps whatever balance it already holds.
    const automationCost = newClaimBots * PREPAID_TX_FEES * LAMPORTS_PER_SOL;

    const queuedTasks = positionPlans.filter(
      (plan) => plan.taskId !== null,
    ).length;
    const newDelegations = positionPlans.filter(
      (plan) => plan.delegation === "delegate",
    ).length;

    // Every account these instructions open is rent the wallet pays. Omitting
    // any of them lets a low-SOL wallet pass this check and then fail on-chain
    // with a System ResultWithNegativeLamports surfaced as an opaque Custom(1).
    const [
      automationRent,
      epochInfoRent,
      delegatedPositionRent,
      claimTaskRent,
      walletBalance,
    ] = await Promise.all([
      getAutomationRentLamports({
        connection,
        walletPubkey,
        newClaimBots,
        // startDelegationClaimBotV1 requires an existing delegator ATA here;
        // unlike createPosition this path never creates one.
        createsHntAta: false,
      }),
      getMissingEpochInfoRentLamports({ connection, epochInfoKeys }),
      newDelegations > 0
        ? getRentLamports(connection, DELEGATED_POSITION_SPACE)
        : Promise.resolve(0),
      queuedTasks > 0
        ? getRentLamports(connection, DELEGATION_CLAIM_TASK_SPACE)
        : Promise.resolve(0),
      connection.getBalance(walletPubkey),
    ]);

    // tuktuk moves the queue's minimum crank reward onto every task it queues.
    const queuedTaskCrankReward = taskQueueAcc
      ? taskQueueAcc.minCrankReward.toNumber() * queuedTasks
      : 0;

    const estimatedSolFeeLamports =
      txFees +
      jitoTipCost +
      automationCost +
      automationRent +
      epochInfoRent +
      // Each expired delegation's close refunds its rent to the wallet before the new delegate lands.
      (newDelegations - expiredPositionInfos.length) * delegatedPositionRent +
      queuedTasks * claimTaskRent +
      queuedTaskCrankReward +
      (await getMinWalletRentLamports(connection));

    if (walletBalance < estimatedSolFeeLamports) {
      throw errors.INSUFFICIENT_FUNDS({
        message:
          "Insufficient SOL balance for transaction fees and account rent",
        data: { required: estimatedSolFeeLamports, available: walletBalance },
      });
    }

    const hasClaimTransactions =
      claimResult.instructionBatches.length > 0 ||
      expiredCloseInstructions.length > 0;

    return {
      transactionData: {
        transactions: allTransactions,
        parallel: delegationSubmitsInParallel({
          hasClaimTransactions,
          positions: positionPlans,
        }),
        tag,
        actionMetadata: {
          type: "delegation_delegate",
          subDaoMint,
          positionCount: positionMints.length,
        },
      },
      estimatedSolFee: await toTokenAmountOutput(
        new BN(estimatedSolFeeLamports),
        NATIVE_MINT.toBase58(),
      ),
      hasMore,
    };
  },
);
