import { publicProcedure } from "@/server/api/procedures";
import type { SkippedPosition } from "@helium/blockchain-api/schemas/governance";
import { createSolanaConnection, getCluster } from "@/lib/solana";
import { getTotalTransactionFees } from "@/lib/utils/balance-validation";
import { getJitoTipAmountLamports } from "@/lib/utils/jito";
import { toTokenAmountOutput } from "@/lib/utils/token-math";
import {
  generateTransactionTag,
  TRANSACTION_TYPES,
} from "@/lib/utils/transaction-tags";
import {
  init as initHplCrons,
  relinquishTaskQueueing,
} from "@helium/hpl-crons-sdk";
import { init as initProxy, proxyAssignmentKey } from "@helium/nft-proxy-sdk";
import { init as initProposal } from "@helium/proposal-sdk";
import { init as initStateController } from "@helium/state-controller-sdk";
import {
  customSignerKey,
  nextAvailableTaskIds,
  taskKey,
  taskQueueAuthorityKey,
  init as initTuktuk,
} from "@helium/tuktuk-sdk";
import {
  init as initVsr,
  positionKey,
  proxyVoteMarkerKey,
  voteMarkerKey,
} from "@helium/voter-stake-registry-sdk";
import { NATIVE_MINT } from "@solana/spl-token";
import {
  PublicKey,
  SystemProgram,
  TransactionInstruction,
} from "@solana/web3.js";
import BN from "bn.js";
import {
  TASK_QUEUE,
  validatePositionOwnershipBatch,
  buildBatchedTransactions,
  isForeignProposal,
} from "../helpers";
import type { InstructionGroup } from "../helpers";

export const vote = publicProcedure.governance.vote.handler(
  async ({ input, errors }) => {
    const { walletAddress, proposalKey, positionMints, choice } = input;

    const { connection, provider } = createSolanaConnection(walletAddress);
    const walletPubkey = new PublicKey(walletAddress);
    const proposalPubkey = new PublicKey(proposalKey);

    const vsrProgram = await initVsr(provider);
    const proposalProgram = await initProposal(provider);
    const stateControllerProgram = await initStateController(provider);
    const hplCronsProgram = await initHplCrons(provider);
    const tuktukProgram = await initTuktuk(provider);
    const proxyProgram = await initProxy(provider);

    const proposalAcc =
      await proposalProgram.account.proposalV0.fetchNullable(proposalPubkey);

    if (!proposalAcc) {
      throw errors.NOT_FOUND({ message: "Proposal not found" });
    }

    if (!proposalAcc.state.voting) {
      throw errors.BAD_REQUEST({ message: "Proposal is not in voting state" });
    }

    if (choice >= proposalAcc.choices.length) {
      throw errors.BAD_REQUEST({
        message: `Invalid choice ${choice}. Proposal has ${proposalAcc.choices.length} choices.`,
      });
    }

    const proposalConfigAcc =
      await proposalProgram.account.proposalConfigV0.fetch(
        proposalAcc.proposalConfig,
      );
    const resolutionSettings =
      await stateControllerProgram.account.resolutionSettingsV0.fetchNullable(
        proposalConfigAcc.stateController,
      );

    let endTs: BN;
    if (proposalAcc.state.resolved) {
      endTs = new BN(proposalAcc.state.resolved.endTs);
    } else if (proposalAcc.state.voting && resolutionSettings) {
      const startTs = new BN(proposalAcc.state.voting.startTs);
      const offsetNode = resolutionSettings.settings.nodes.find(
        (node: { offsetFromStartTs?: { offset: BN } }) =>
          typeof node.offsetFromStartTs !== "undefined",
      );
      const offset = offsetNode?.offsetFromStartTs?.offset ?? new BN(0);
      endTs = startTs.add(offset);
    } else {
      throw errors.BAD_REQUEST({
        message: "Unable to determine voting end time",
      });
    }
    const taskQueueAcc =
      await tuktukProgram.account.taskQueueV0.fetch(TASK_QUEUE);

    type VoteMarkerV0 = Awaited<
      ReturnType<typeof vsrProgram.account.voteMarkerV0.fetchNullable>
    >;

    interface PositionVoteData {
      positionMint: string;
      positionMintPubkey: PublicKey;
      positionPubkey: PublicKey;
      markerKey: PublicKey;
      existingMarker: VoteMarkerV0;
      needsTask: boolean;
      isProxied: boolean;
    }

    const ownedPositionsToVote: PositionVoteData[] = [];
    const proxiedPositionsToVote: PositionVoteData[] = [];
    const skipped: SkippedPosition[] = [];
    let ownedTaskIdsNeeded = 0;
    let hasProxies = false;

    const positionMintPubkeys = positionMints.map((m) => new PublicKey(m));
    const positionPubkeys = positionMintPubkeys.map((m) => positionKey(m)[0]);
    const markerKeys = positionMintPubkeys.map(
      (m) => voteMarkerKey(m, proposalPubkey)[0],
    );

    const [positionAccounts, markerAccounts] = await Promise.all([
      vsrProgram.account.positionV0.fetchMultiple(positionPubkeys),
      vsrProgram.account.voteMarkerV0.fetchMultiple(markerKeys),
    ]);

    // Ownership for every position in one batched call (ceil(N/100) round-trips
    // instead of one getAccountInfo per position).
    const isOwnerByIndex = await validatePositionOwnershipBatch(
      connection,
      positionMintPubkeys,
      walletPubkey,
    );

    // For non-owned positions we must confirm a proxy assignment exists. Resolve
    // each position's registrar (→ proxyConfig), then fetch all proxy assignments
    // in one batched call instead of one fetchNullable per position. Without this,
    // a large proxied voter triggers ~2 sequential RPCs per position and the
    // request exceeds the gateway timeout. Owned positions need their registrar
    // too, for its proposal namespace.
    const registrarKeySet = new Set<string>();
    positionAccounts.forEach((acc: (typeof positionAccounts)[number]) => {
      if (acc) {
        registrarKeySet.add(acc.registrar.toBase58());
      }
    });
    const registrarKeysToFetch: string[] = Array.from(registrarKeySet);
    const registrarAccounts = registrarKeysToFetch.length
      ? await vsrProgram.account.registrar.fetchMultiple(
          registrarKeysToFetch.map((k: string) => new PublicKey(k)),
        )
      : [];
    const registrarByKey = new Map<string, (typeof registrarAccounts)[number]>(
      registrarKeysToFetch.map(
        (k: string, i: number) => [k, registrarAccounts[i]] as const,
      ),
    );

    const proxyAssignmentIndexes: number[] = [];
    const proxyAssignmentKeys: PublicKey[] = [];
    for (let i = 0; i < positionMints.length; i++) {
      const acc = positionAccounts[i];
      if (acc && !isOwnerByIndex[i]) {
        const registrar = registrarByKey.get(acc.registrar.toBase58());
        if (registrar) {
          proxyAssignmentIndexes.push(i);
          proxyAssignmentKeys.push(
            proxyAssignmentKey(
              registrar.proxyConfig,
              positionMintPubkeys[i],
              walletPubkey,
            )[0],
          );
        }
      }
    }
    const proxyAssignmentAccounts = proxyAssignmentKeys.length
      ? await proxyProgram.account.proxyAssignmentV0.fetchMultiple(
          proxyAssignmentKeys,
        )
      : [];
    const proxyAssignmentByIndex = new Map<
      number,
      (typeof proxyAssignmentAccounts)[number]
    >();
    proxyAssignmentIndexes.forEach((idx, j) => {
      proxyAssignmentByIndex.set(idx, proxyAssignmentAccounts[j]);
    });

    for (let i = 0; i < positionMints.length; i++) {
      const positionMint = positionMints[i];
      const positionMintPubkey = positionMintPubkeys[i];
      const positionPubkey = positionPubkeys[i];
      const positionAcc = positionAccounts[i];

      if (!positionAcc) {
        throw errors.NOT_FOUND({
          message: `Position ${positionMint} not found`,
        });
      }

      const registrar = registrarByKey.get(positionAcc.registrar.toBase58());
      if (registrar && isForeignProposal(registrar, proposalAcc)) {
        throw errors.BAD_REQUEST({
          message: `Position ${positionMint} cannot vote on proposal ${proposalKey}: its registrar only accepts proposals in namespace ${registrar.proposalNamespace.toBase58()}`,
        });
      }

      const isOwner = isOwnerByIndex[i];

      let isProxied = false;
      if (!isOwner) {
        const proxyAssignment = proxyAssignmentByIndex.get(i);
        if (!proxyAssignment) {
          throw errors.BAD_REQUEST({
            message: `Wallet does not own or have proxy for position ${positionMint}`,
          });
        }
        isProxied = true;
        hasProxies = true;
      }

      const existingMarker = markerAccounts[i];

      if (existingMarker?.choices.includes(choice)) {
        skipped.push({ positionMint, reason: "alreadyVotedThisChoice" });
        continue;
      }

      if (
        existingMarker &&
        existingMarker.choices.length >= proposalAcc.maxChoicesPerVoter
      ) {
        skipped.push({ positionMint, reason: "maxChoicesReached" });
        continue;
      }

      const needsTask = !existingMarker && !isProxied;
      if (needsTask) {
        ownedTaskIdsNeeded += 1;
      }

      const data: PositionVoteData = {
        positionMint,
        positionMintPubkey,
        positionPubkey,
        markerKey: markerKeys[i],
        existingMarker,
        needsTask,
        isProxied,
      };

      if (isProxied) {
        proxiedPositionsToVote.push(data);
      } else {
        ownedPositionsToVote.push(data);
      }
    }

    const totalTaskIds = (hasProxies ? 2 : 0) + ownedTaskIdsNeeded;
    const nextAvailable = nextAvailableTaskIds(
      taskQueueAcc.taskBitmap,
      totalTaskIds,
      false,
      taskQueueAcc.capacity,
    );

    const allInstructions: TransactionInstruction[][] = [];

    if (hasProxies) {
      const proxyVoteMarkerK = proxyVoteMarkerKey(
        walletPubkey,
        proposalPubkey,
      )[0];
      const proxyMarkerAcc =
        await vsrProgram.account.proxyMarkerV0.fetchNullable(proxyVoteMarkerK);

      if (!proxyMarkerAcc?.choices.includes(choice)) {
        const proxyInstructions: TransactionInstruction[] = [];

        proxyInstructions.push(
          await vsrProgram.methods
            .proxiedVoteV1({ choice })
            .accountsPartial({
              proposal: proposalPubkey,
              voter: walletPubkey,
              marker: proxyVoteMarkerK,
            })
            .instruction(),
        );

        const task1 = nextAvailable.pop()!;
        const task2 = nextAvailable.pop()!;
        const queueAuthority = PublicKey.findProgramAddressSync(
          [Buffer.from("queue_authority")],
          hplCronsProgram.programId,
        )[0];

        proxyInstructions.push(
          await hplCronsProgram.methods
            .queueProxyVoteV0({ freeTaskId: task1 })
            .accountsPartial({
              marker: proxyVoteMarkerK,
              task: taskKey(TASK_QUEUE, task1)[0],
              taskQueue: TASK_QUEUE,
              payer: walletPubkey,
              systemProgram: SystemProgram.programId,
              queueAuthority,
              tuktukProgram: tuktukProgram.programId,
              voter: walletPubkey,
              pdaWallet: customSignerKey(TASK_QUEUE, [
                Buffer.from("vote_payer"),
                walletPubkey.toBuffer(),
              ])[0],
              taskQueueAuthority: taskQueueAuthorityKey(
                TASK_QUEUE,
                queueAuthority,
              )[0],
            })
            .instruction(),
        );

        const relinquishTask = taskKey(TASK_QUEUE, task2)[0];
        const relinquishQueueing = proxyMarkerAcc
          ? undefined
          : await relinquishTaskQueueing(
              hplCronsProgram,
              tuktukProgram,
              proxyVoteMarkerK,
              relinquishTask,
            );
        // hpl-crons refuses a new relinquish task while the marker's recorded task is still queued for it.
        if (relinquishQueueing?.kind === "queue") {
          proxyInstructions.push(
            await hplCronsProgram.methods
              .queueRelinquishExpiredProxyVoteMarkerV1({
                freeTaskId: task2,
                triggerTs: endTs,
              })
              .accountsPartial({
                marker: proxyVoteMarkerK,
                task: relinquishTask,
                taskQueue: TASK_QUEUE,
                payer: walletPubkey,
                systemProgram: SystemProgram.programId,
                queueAuthority,
                tuktukProgram: tuktukProgram.programId,
                taskQueueAuthority: taskQueueAuthorityKey(
                  TASK_QUEUE,
                  queueAuthority,
                )[0],
              })
              .remainingAccounts(relinquishQueueing.remainingAccounts)
              .instruction(),
          );
        }

        allInstructions.push(proxyInstructions);
      }
    }

    for (const data of ownedPositionsToVote) {
      const instructions: TransactionInstruction[] = [];

      instructions.push(
        await vsrProgram.methods
          .voteV0({ choice })
          .accountsPartial({
            proposal: proposalPubkey,
            voter: walletPubkey,
            position: data.positionPubkey,
            marker: data.markerKey,
          })
          .instruction(),
      );

      if (data.needsTask) {
        if (nextAvailable.length === 0) {
          throw errors.BAD_REQUEST({ message: "No available task IDs" });
        }
        const freeTaskId = nextAvailable.pop()!;
        const task = taskKey(TASK_QUEUE, freeTaskId)[0];
        const relinquishQueueing = await relinquishTaskQueueing(
          hplCronsProgram,
          tuktukProgram,
          data.markerKey,
          task,
        );
        // hpl-crons refuses a new relinquish task while the marker's recorded task is still queued for it.
        if (relinquishQueueing.kind === "queue") {
          instructions.push(
            await hplCronsProgram.methods
              .queueRelinquishExpiredVoteMarkerV1({
                freeTaskId,
                triggerTs: endTs,
              })
              .accountsPartial({
                marker: data.markerKey,
                position: data.positionPubkey,
                task,
                taskQueue: TASK_QUEUE,
              })
              .remainingAccounts(relinquishQueueing.remainingAccounts)
              .instruction(),
          );
        }
      }

      allInstructions.push(instructions);
    }

    if (allInstructions.length === 0) {
      throw errors.ALL_POSITIONS_SKIPPED({ data: { skipped } });
    }

    const groups: InstructionGroup[] = allInstructions.map((instructions) => ({
      instructions,
      metadata: {
        type: "voting_vote",
        description: `Vote on proposal choice ${choice}`,
      },
    }));

    const { transactions, versionedTransactions, hasMore } =
      await buildBatchedTransactions({
        groups,
        connection,
        feePayer: walletPubkey,
      });

    const cluster = getCluster();
    const jitoTipCost =
      (cluster === "mainnet" || cluster === "mainnet-beta") &&
      versionedTransactions.length > 1
        ? getJitoTipAmountLamports()
        : 0;
    const [txFees, walletBalance] = await Promise.all([
      getTotalTransactionFees(connection, versionedTransactions),
      connection.getBalance(walletPubkey),
    ]);
    const totalFee = txFees + jitoTipCost;
    if (walletBalance < totalFee) {
      throw errors.INSUFFICIENT_FUNDS({
        message: "Insufficient SOL balance for transaction fees",
        data: { required: totalFee, available: walletBalance },
      });
    }

    const tag = generateTransactionTag({
      type: TRANSACTION_TYPES.VOTING_VOTE,
      walletAddress,
      proposalKey,
      choice,
      positionCount: positionMints.length,
    });

    return {
      transactionData: {
        transactions,
        parallel: true,
        tag,
        actionMetadata: {
          type: "voting_vote",
          proposalKey,
          choice,
          positionCount: positionMints.length,
        },
      },
      hasMore,
      estimatedSolFee: await toTokenAmountOutput(
        new BN(totalFee),
        NATIVE_MINT.toBase58(),
      ),
      skipped,
    };
  },
);
