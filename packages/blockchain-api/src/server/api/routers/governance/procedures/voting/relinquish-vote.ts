import { publicProcedure } from "@/server/api/procedures";
import { createSolanaConnection, getCluster } from "@/lib/solana";
import { getTotalTransactionFees } from "@/lib/utils/balance-validation";
import { getJitoTipAmountLamports } from "@/lib/utils/jito";
import { toTokenAmountOutput } from "@/lib/utils/token-math";
import {
  generateTransactionTag,
  TRANSACTION_TYPES,
} from "@/lib/utils/transaction-tags";
import { init as initHplCrons } from "@helium/hpl-crons-sdk";
import { init as initProxy, proxyAssignmentKey } from "@helium/nft-proxy-sdk";
import { init as initProposal } from "@helium/proposal-sdk";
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
import { PublicKey, SystemProgram } from "@solana/web3.js";
import BN from "bn.js";
import {
  TASK_QUEUE,
  validatePositionOwnershipBatch,
  buildBatchedTransactions,
  isForeignProposal,
  relinquishForeignVoteInstruction,
  requirePositionRegistrars,
} from "../helpers";
import type { InstructionGroup } from "../helpers";

export const relinquishVote = publicProcedure.governance.relinquishVote.handler(
  async ({ input, errors }) => {
    const { walletAddress, proposalKey, positionMints, choice } = input;

    const { connection, provider } = createSolanaConnection(walletAddress);
    const walletPubkey = new PublicKey(walletAddress);
    const proposalPubkey = new PublicKey(proposalKey);

    const vsrProgram = await initVsr(provider);
    const proposalProgram = await initProposal(provider);
    const proxyProgram = await initProxy(provider);

    const proposalAcc =
      await proposalProgram.account.proposalV0.fetchNullable(proposalPubkey);

    if (!proposalAcc) {
      throw errors.NOT_FOUND({ message: "Proposal not found" });
    }

    if (choice >= proposalAcc.choices.length) {
      throw errors.BAD_REQUEST({
        message: `Invalid choice ${choice}. Proposal has ${proposalAcc.choices.length} choices.`,
      });
    }

    const positionMintPubkeys = positionMints.map((m) => new PublicKey(m));
    const positionPubkeys = positionMintPubkeys.map((m) => positionKey(m)[0]);
    const markerKeys = positionMintPubkeys.map(
      (m) => voteMarkerKey(m, proposalPubkey)[0],
    );

    const [positionAccounts, markerAccounts] = await Promise.all([
      vsrProgram.account.positionV0.fetchMultiple(positionPubkeys),
      vsrProgram.account.voteMarkerV0.fetchMultiple(markerKeys),
    ]);

    // Batched ownership + proxy-assignment resolution (see vote.ts): one
    // getMultipleAccounts per 100 instead of ~2 sequential RPCs per position, so
    // a large proxied relinquish doesn't exceed the gateway timeout. Owned
    // positions need their registrar too, for its proposal namespace.
    const ownershipByIndex = await validatePositionOwnershipBatch(
      connection,
      positionMintPubkeys,
      walletPubkey,
    );

    const positions = await requirePositionRegistrars(
      vsrProgram,
      positionMints,
      positionAccounts,
      errors,
    );

    const proxyAssignmentIndexes: number[] = [];
    const proxyAssignmentKeys: PublicKey[] = [];
    for (let i = 0; i < positionMints.length; i++) {
      if (!ownershipByIndex[i].isOwner) {
        proxyAssignmentIndexes.push(i);
        proxyAssignmentKeys.push(
          proxyAssignmentKey(
            positions[i].registrar.proxyConfig,
            positionMintPubkeys[i],
            walletPubkey,
          )[0],
        );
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

    const groups: InstructionGroup[] = [];
    let hasProxies = false;

    for (let i = 0; i < positionMints.length; i++) {
      const { registrar } = positions[i];

      if (!ownershipByIndex[i].isOwner) {
        const proxyAssignment = proxyAssignmentByIndex.get(i);
        if (!proxyAssignment) {
          throw errors.BAD_REQUEST({
            message: `Wallet does not own or have proxy for position ${positionMints[i]}`,
          });
        }
        // This API relinquishes a vote on a proposal outside the registrar's
        // namespace only with relinquishForeignVoteV0, which the owner must sign.
        // One such position refuses the whole request, as in vote.ts.
        if (isForeignProposal(registrar, proposalAcc)) {
          throw errors.BAD_REQUEST({
            message: `Only the owner of position ${positionMints[i]} can relinquish its vote on proposal ${proposalKey}: its registrar only accepts proposals in namespace ${registrar.proposalNamespace.toBase58()}`,
          });
        }
        hasProxies = true;
        continue;
      }

      const marker = markerAccounts[i];

      if (!marker || !marker.choices.includes(choice)) {
        continue;
      }

      if (isForeignProposal(registrar, proposalAcc)) {
        groups.push({
          instructions: [
            await relinquishForeignVoteInstruction(vsrProgram, {
              position: positionPubkeys[i],
              tokenAccount: ownershipByIndex[i].tokenAccount,
              owner: walletPubkey,
              proposal: proposalPubkey,
            }),
          ],
          metadata: {
            type: "voting_relinquish",
            description: `Relinquish every choice on proposal ${proposalKey}`,
          },
        });
        continue;
      }

      groups.push({
        instructions: [
          await vsrProgram.methods
            .relinquishVoteV1({ choice })
            .accountsPartial({
              proposal: proposalPubkey,
              position: positionPubkeys[i],
              marker: markerKeys[i],
              voter: walletPubkey,
            })
            .instruction(),
        ],
        metadata: {
          type: "voting_relinquish",
          description: `Relinquish vote for choice ${choice}`,
        },
      });
    }

    if (hasProxies) {
      const proxyVoteMarkerK = proxyVoteMarkerKey(
        walletPubkey,
        proposalPubkey,
      )[0];
      const proxyMarkerAcc =
        await vsrProgram.account.proxyMarkerV0.fetchNullable(proxyVoteMarkerK);

      if (proxyMarkerAcc?.choices.includes(choice)) {
        const hplCronsProgram = await initHplCrons(provider);
        const tuktukProgram = await initTuktuk(provider);
        const taskQueueAcc =
          await tuktukProgram.account.taskQueueV0.fetch(TASK_QUEUE);

        const task1 = nextAvailableTaskIds(
          taskQueueAcc.taskBitmap,
          1,
          false,
          taskQueueAcc.capacity,
        )[0];
        const queueAuthority = PublicKey.findProgramAddressSync(
          [Buffer.from("queue_authority")],
          hplCronsProgram.programId,
        )[0];

        groups.unshift({
          instructions: [
            await vsrProgram.methods
              .proxiedRelinquishVoteV1({ choice })
              .accountsPartial({
                proposal: proposalPubkey,
                voter: walletPubkey,
                marker: proxyVoteMarkerK,
              })
              .instruction(),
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
          ],
          metadata: {
            type: "voting_relinquish_proxy",
            description: `Relinquish proxy vote for choice ${choice}`,
          },
        });
      }
    }

    if (groups.length === 0) {
      throw errors.BAD_REQUEST({
        message:
          "No votes to relinquish - positions have not voted for this choice",
      });
    }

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
      type: TRANSACTION_TYPES.VOTING_RELINQUISH,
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
          type: "voting_relinquish",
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
    };
  },
);
