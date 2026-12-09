import { publicProcedure } from "../../../procedures";
import {
  miniFanoutCreateFeeBudgetLamports,
  miniFanoutCreatePath,
  miniFanoutCreateTransactions,
  miniFanoutMatchesRequest,
} from "./helpers/mini-fanout-create";
import { env } from "@/lib/env";
import { HNT_LAZY_DISTRIBUTOR_ADDRESS } from "@/lib/constants/lazy-distributor";
import { preTaskUrl, TASK_QUEUE_ID } from "@/lib/constants/tuktuk";
import {
  createSolanaConnection,
  getAssetEndpoint,
  getCluster,
} from "@/lib/solana";
import { fetchOwnedAsset } from "@/lib/utils/asset-ownership";
import {
  calculateRequiredBalance,
  getTotalTransactionFees,
  BASE_TX_FEE_LAMPORTS,
  FANOUT_FUNDING_AMOUNT,
  getMiniFanoutRentParts,
  getWelcomePackRentParts,
  getWelcomePackCost,
  RECIPIENT_SPACE,
  getRentLamports,
} from "@/lib/utils/balance-validation";
import {
  buildVersionedTransaction,
  transactionOverPacketLimit,
} from "@/lib/utils/build-transaction";
import { getAssetIdFromPubkey } from "@/lib/utils/hotspot-helpers";
import {
  getJitoTipAmountLamports,
  getJitoTipTransaction,
  serializeWithTipMetadata,
  shouldUseJitoBundle,
} from "@/lib/utils/jito";
import { toSixColumnCron } from "@/lib/utils/misc";
import {
  resolveTokenAmountInput,
  toTokenAmountOutput,
} from "@/lib/utils/token-math";
import {
  generateTransactionTag,
  TRANSACTION_TYPES,
} from "@/lib/utils/transaction-tags";
import {
  initializeCompressionRecipient,
  init as initLd,
  recipientKey,
  updateCompressionDestination,
} from "@helium/lazy-distributor-sdk";
import { init as initMiniFanout, miniFanoutKey } from "@helium/mini-fanout-sdk";
import { getAsset, getAssetProof, HNT_MINT } from "@helium/spl-utils";
import { NATIVE_MINT } from "@solana/spl-token";
import {
  init as initTuktuk,
  nextAvailableTaskIds,
  taskKey,
} from "@helium/tuktuk-sdk";
import {
  init,
  initializeWelcomePack,
  userWelcomePacksKey,
  welcomePackKey,
} from "@helium/welcome-pack-sdk";
import {
  PACKET_DATA_SIZE,
  PublicKey,
  SystemProgram,
  TransactionInstruction,
} from "@solana/web3.js";
import BN from "bn.js";

export const create = publicProcedure.rewardContract.create.handler(
  async ({ input, errors }) => {
    const {
      entityPubKey,
      signerWalletAddress,
      delegateWalletAddress,
      recipients,
      rewardSchedule,
    } = input;

    const assetId = await getAssetIdFromPubkey(entityPubKey);
    if (!assetId) {
      throw errors.NOT_FOUND({ message: "Hotspot not found" });
    }

    const { connection, provider } =
      createSolanaConnection(signerWalletAddress);
    const assetEndpoint = getAssetEndpoint();
    const assetPubkey = new PublicKey(assetId);

    await fetchOwnedAsset({
      assetEndpoint,
      assetId: assetPubkey,
      expectedOwner: signerWalletAddress,
      message: "Wallet does not own the specified entity.",
      errors,
    });

    const ldProgram = await initLd(provider);

    const recipientK = recipientKey(
      new PublicKey(HNT_LAZY_DISTRIBUTOR_ADDRESS),
      assetPubkey
    )[0];
    const recipientAcc =
      await ldProgram.account.recipientV0.fetchNullable(recipientK);

    const recipientInitIx = recipientAcc
      ? undefined
      : await (
          await initializeCompressionRecipient({
            program: ldProgram,
            assetId: assetPubkey,
            payer: new PublicKey(signerWalletAddress),
            assetEndpoint,
            lazyDistributor: new PublicKey(HNT_LAZY_DISTRIBUTOR_ADDRESS),
          })
        ).instruction();

    const hasClaimable = recipients.some((r) => r.type === "CLAIMABLE");

    // Check wallet has sufficient balance
    const walletBalance = await connection.getBalance(
      new PublicKey(signerWalletAddress)
    );
    let rentCost = 0;
    if (!recipientAcc) {
      rentCost += await getRentLamports(connection, RECIPIENT_SPACE);
    }

    const welcomePackProgram = hasClaimable ? await init(provider) : undefined;
    const uwpAcc = welcomePackProgram
      ? await welcomePackProgram.account.userWelcomePacksV0.fetchNullable(
          userWelcomePacksKey(new PublicKey(delegateWalletAddress))[0]
        )
      : null;
    const taskQueueId = TASK_QUEUE_ID;
    const tuktukProgram = hasClaimable ? undefined : await initTuktuk(provider);
    // Read early only for min_crank_reward; the task bitmap is re-read right
    // before picking task ids so the window for another caller to take them
    // stays as short as it was.
    const minCrankReward =
      tuktukProgram &&
      (await tuktukProgram.account.taskQueueV0.fetch(taskQueueId))
        .minCrankReward;

    // A welcome pack create checks for this wallet's fanout too: it must not
    // build a second contract beside a finished or half-created one.
    const fanoutProgram = await initMiniFanout(provider);
    const [miniFanoutK] = miniFanoutKey(
      new PublicKey(signerWalletAddress),
      assetPubkey.toBuffer()
    );
    const miniFanoutAcc =
      await fanoutProgram.account.miniFanoutV0.fetchNullable(miniFanoutK);
    const existingFanoutPath = miniFanoutCreatePath({
      miniFanout: miniFanoutK,
      fanoutExists: !!miniFanoutAcc,
      destination: recipientAcc?.destination,
    });
    if (existingFanoutPath === "exists") {
      throw errors.CONFLICT({
        message: "A reward contract already exists for this hotspot",
      });
    }
    if (hasClaimable && existingFanoutPath === "resume") {
      throw errors.CONFLICT({
        message:
          "A reward contract for this hotspot is half created. Finish it with the same settings, or delete it first",
      });
    }
    const miniFanoutProgram = hasClaimable ? undefined : fanoutProgram;
    const miniFanoutPath = hasClaimable ? undefined : existingFanoutPath;

    const miniFanoutShares =
      miniFanoutProgram &&
      (await Promise.all(
        recipients.map(async (r) => {
          const wallet =
            r.type === "PRESET"
              ? new PublicKey(r.walletAddress)
              : PublicKey.default;

          if (r.receives.type === "FIXED") {
            return {
              wallet,
              share: {
                fixed: {
                  amount: await resolveTokenAmountInput(
                    r.receives.tokenAmount,
                    HNT_MINT.toBase58()
                  ),
                },
              },
            };
          }
          return {
            wallet,
            share: { share: { amount: r.receives.shares } },
          };
        })
      ));
    if (
      miniFanoutPath === "resume" &&
      !miniFanoutMatchesRequest(miniFanoutAcc!, {
        owner: new PublicKey(delegateWalletAddress),
        schedule: toSixColumnCron(rewardSchedule),
        shares: miniFanoutShares!,
      })
    ) {
      throw errors.CONFLICT({
        message:
          "A reward contract already exists for this hotspot with a different configuration",
      });
    }

    if (hasClaimable) {
      // Welcome pack path - add pack rent + gifted SOL
      // With more than one recipient, initialize_welcome_pack_v0 also escrows
      // the future mini fanout's rent, its HNT ATA rent and FANOUT_FUNDING_AMOUNT.
      const numFixedShares = recipients.filter(
        (r) => r.receives.type === "FIXED"
      ).length;
      const scheduleLen = toSixColumnCron(rewardSchedule).length;
      const hasFanout = recipients.length > 1;
      const { welcomePackRent, userWelcomePacksRent, fanoutRent, ataRent } =
        await getWelcomePackRentParts(connection, {
          numFixedShares,
          numPercentageShares: recipients.length - numFixedShares,
          scheduleLen,
          preTaskUrlLen: preTaskUrl(assetId).length,
          userWelcomePacksExists: !!uwpAcc,
        });
      const claimableRecipient = recipients.find((r) => r.type === "CLAIMABLE");
      const giftLamports =
        claimableRecipient?.type === "CLAIMABLE"
          ? (
              await resolveTokenAmountInput(
                claimableRecipient.giftedCurrency,
                NATIVE_MINT.toBase58()
              )
            ).toNumber()
          : 0;
      const { packCost } = getWelcomePackCost({
        welcomePackRent,
        fanoutRent,
        ataRent,
        giftLamports,
        hasFanout,
      });
      rentCost += packCost + userWelcomePacksRent;
    } else if (miniFanoutPath === "create") {
      // Mini-fanout path: the fanout, its HNT ATA, the two tuktuk tasks
      // initialize_mini_fanout_v0 queues (each paid the queue's min crank
      // reward) and FANOUT_FUNDING_AMOUNT. A resume pays for none of these:
      // the transaction that did is already on chain.
      const scheduleLen = toSixColumnCron(rewardSchedule).length;
      const { fanoutRent, ataRent, distTaskRent, preTaskRent } =
        await getMiniFanoutRentParts(connection, {
          numShares: recipients.length,
          scheduleLen,
          preTaskUrlLen: preTaskUrl(assetId).length,
        });
      rentCost +=
        fanoutRent +
        ataRent +
        distTaskRent +
        preTaskRent +
        2 * minCrankReward!.toNumber() +
        FANOUT_FUNDING_AMOUNT;
    }

    const required = await calculateRequiredBalance(
      connection,
      miniFanoutPath
        ? miniFanoutCreateFeeBudgetLamports({
            path: miniFanoutPath,
            cluster: getCluster(),
            jitoTipLamports: getJitoTipAmountLamports(),
          })
        : BASE_TX_FEE_LAMPORTS,
      rentCost
    );
    if (walletBalance < required) {
      throw errors.INSUFFICIENT_FUNDS({
        message: "Insufficient SOL balance to create reward contract",
        data: { required, available: walletBalance },
      });
    }

    let transactionInstructions: TransactionInstruction[][];
    if (hasClaimable) {
      const program = welcomePackProgram!;

      if (uwpAcc && uwpAcc.nextId > 0) {
        const packKeys = Array.from(
          { length: uwpAcc.nextId },
          (_, i) => welcomePackKey(new PublicKey(delegateWalletAddress), i)[0]
        );
        const packs =
          await program.account.welcomePackV0.fetchMultiple(packKeys);
        if (packs.some((p) => p && p.asset.equals(assetPubkey))) {
          throw errors.CONFLICT({
            message: "A welcome pack already exists for this hotspot",
          });
        }
      }

      const claimableRecipient = recipients.find((r) => r.type === "CLAIMABLE");
      const solAmount =
        claimableRecipient?.type === "CLAIMABLE"
          ? await resolveTokenAmountInput(
              claimableRecipient.giftedCurrency,
              NATIVE_MINT.toBase58()
            )
          : new BN(0);

      const rewardsSplit = await Promise.all(
        recipients.map(async (r) => {
          const wallet =
            r.type === "PRESET"
              ? new PublicKey(r.walletAddress)
              : PublicKey.default;

          if (r.receives.type === "FIXED") {
            return {
              share: {
                fixed: {
                  amount: await resolveTokenAmountInput(
                    r.receives.tokenAmount,
                    HNT_MINT.toBase58()
                  ),
                },
              },
              wallet,
            };
          }
          return {
            share: { share: { amount: r.receives.shares } },
            wallet,
          };
        })
      );

      const { instruction: ix } = await (
        await initializeWelcomePack({
          program,
          assetId: assetPubkey,
          owner: new PublicKey(delegateWalletAddress),
          solAmount,
          rentRefund: new PublicKey(signerWalletAddress),
          assetReturnAddress: new PublicKey(signerWalletAddress),
          rewardsSplit,
          rewardsSchedule: toSixColumnCron(rewardSchedule),
          getAssetFn: (_, id) => getAsset(assetEndpoint, id),
          getAssetProofFn: (_, id) => getAssetProof(assetEndpoint, id),
          assetEndpoint,
          lazyDistributor: new PublicKey(HNT_LAZY_DISTRIBUTOR_ADDRESS),
        })
      ).prepare();
      transactionInstructions = [
        recipientInitIx ? [recipientInitIx, ix] : [ix],
      ];
    } else {
      const setRecipientIx = await (
        await updateCompressionDestination({
          program: ldProgram,
          assetId: assetPubkey,
          lazyDistributor: new PublicKey(HNT_LAZY_DISTRIBUTOR_ADDRESS),
          destination: miniFanoutK,
          assetEndpoint,
        })
      ).instruction();

      switch (miniFanoutPath!) {
        case "create": {
          const oracleSigner = new PublicKey(env.ORACLE_SIGNER);

          const { instruction: initIx, pubkeys } =
            await miniFanoutProgram!.methods
              .initializeMiniFanoutV0({
                seed: assetPubkey.toBuffer(),
                shares: miniFanoutShares!,
                schedule: toSixColumnCron(rewardSchedule),
                preTask: {
                  remoteV0: {
                    url: preTaskUrl(assetId),
                    signer: oracleSigner,
                  },
                },
              })
              .accounts({
                payer: new PublicKey(signerWalletAddress),
                owner: new PublicKey(delegateWalletAddress),
                taskQueue: taskQueueId,
                rentRefund: new PublicKey(signerWalletAddress),
                mint: HNT_MINT,
              })
              .prepare();

          const taskQueueAcc =
            await tuktukProgram!.account.taskQueueV0.fetch(taskQueueId);
          const [taskId, preTaskId] = nextAvailableTaskIds(
            taskQueueAcc.taskBitmap,
            2,
            false,
            taskQueueAcc.capacity
          );

          const scheduleIx = await miniFanoutProgram!.methods
            .scheduleTaskV0({
              program: miniFanoutProgram,
              miniFanout: pubkeys.miniFanout!,
              taskId,
              preTaskId,
            })
            .accounts({
              taskQueue: taskQueueId,
              payer: new PublicKey(signerWalletAddress),
              miniFanout: pubkeys.miniFanout!,
              task: taskKey(taskQueueId, taskId)[0],
              preTask: taskKey(taskQueueId, preTaskId)[0],
              nextTask: pubkeys.miniFanout!,
              nextPreTask: pubkeys.miniFanout!,
            })
            .instruction();

          transactionInstructions = miniFanoutCreateTransactions({
            path: "create",
            initFanout: initIx,
            fundFanout: SystemProgram.transfer({
              fromPubkey: new PublicKey(signerWalletAddress),
              toPubkey: pubkeys.miniFanout!,
              lamports: FANOUT_FUNDING_AMOUNT,
            }),
            scheduleTask: scheduleIx,
            recipientInit: recipientInitIx,
            setDestination: setRecipientIx,
          });
          break;
        }
        case "resume":
          transactionInstructions = miniFanoutCreateTransactions({
            path: "resume",
            recipientInit: recipientInitIx,
            setDestination: setRecipientIx,
          });
          break;
      }
    }

    const txs = await Promise.all(
      transactionInstructions.map((instructions) =>
        buildVersionedTransaction({
          connection,
          draft: {
            instructions,
            feePayer: new PublicKey(signerWalletAddress),
          },
        })
      )
    );

    // The Jito tip transaction added below is small and built elsewhere.
    const oversize = transactionOverPacketLimit(txs);
    if (oversize) {
      throw errors.TRANSACTION_TOO_LARGE({
        message: `Transaction ${oversize.index + 1} is ${oversize.size} bytes, over the ${PACKET_DATA_SIZE} byte packet limit; use fewer recipients or a shorter schedule`,
      });
    }

    // On a Jito cluster more than one transaction goes out as a bundle, which
    // must carry a tip.
    const useJito = shouldUseJitoBundle(txs.length, getCluster());
    if (useJito) {
      txs.push(await getJitoTipTransaction(new PublicKey(signerWalletAddress)));
    }

    const tag = generateTransactionTag({
      type: TRANSACTION_TYPES.REWARD_CONTRACT_CREATE,
      walletAddress: signerWalletAddress,
      entityPubKey,
    });

    const txFees = await getTotalTransactionFees(connection, txs);
    const jitoTipCost = useJito ? getJitoTipAmountLamports() : 0;
    const estimatedSolFeeLamports = txFees + jitoTipCost + rentCost;

    return {
      unsignedTransactionData: {
        transactions: serializeWithTipMetadata(
          txs,
          {
            type: "reward_contract_create",
            description: "Create reward contract",
          },
          useJito
        ),
        parallel: false,
        tag,
      },
      estimatedSolFee: await toTokenAmountOutput(
        new BN(estimatedSolFeeLamports),
        NATIVE_MINT.toBase58()
      ),
    };
  }
);
