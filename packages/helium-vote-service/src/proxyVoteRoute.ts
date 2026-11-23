import { Program } from "@anchor-lang/core";
import { verifyRemoteTask } from "@helium/hpl-crons-sdk";
import { HplCrons } from "@helium/idls/lib/types/hpl_crons";
import { VoterStakeRegistry } from "@helium/idls/lib/types/voter_stake_registry";
import { Proposal } from "@helium/modular-governance-idls/lib/types/proposal";
import { StateController } from "@helium/modular-governance-idls/lib/types/state_controller";
import { organizationKey } from "@helium/organization-sdk";
import { HNT_MINT, IOT_MINT, MOBILE_MINT } from "@helium/spl-utils";
import {
  compileTransaction,
  customSignerKey,
  RemoteTaskTransactionV0,
} from "@helium/tuktuk-sdk";
import { Tuktuk } from "@helium/tuktuk-idls/lib/types/tuktuk";
import {
  positionKey,
  proxyVoteMarkerKey,
  voteMarkerKey,
} from "@helium/voter-stake-registry-sdk";
import { createMemoInstruction } from "@solana/spl-memo";
import {
  Keypair,
  PublicKey,
  SystemProgram,
  TransactionInstruction,
} from "@solana/web3.js";
import BN from "bn.js";
import { FastifyInstance } from "fastify";
import { Sequelize } from "sequelize";
import { sign } from "tweetnacl";

export const ORG_IDS = {
  [HNT_MINT.toBase58()]: organizationKey("Helium")[0].toBase58(),
  [MOBILE_MINT.toBase58()]: organizationKey("Helium MOBILE")[0].toBase58(),
  [IOT_MINT.toBase58()]: organizationKey("Helium IOT")[0].toBase58(),
};

const HNT_REGISTRAR = new PublicKey(
  "BMnWRWZrWqb6JMKznaDqNxWaWAHoaTzVabM6Qwyh3WKz"
);
const HELIUM_PROXY_CONFIG = new PublicKey(
  "ADWefNt1foP9YJamZFjcUwuMUanw29bEhtsHBEbfKpWZ"
);
const MAX_VOTES_PER_TASK = 1;
const MARKERS_TO_CHECK = 10;

export type ProxyVotePrograms = {
  tuktukProgram: Program<Tuktuk>;
  proposalProgram: Program<Proposal>;
  voterStakeRegistryProgram: Program<VoterStakeRegistry>;
  hplCronsProgram: Program<HplCrons>;
  stateControllerProgram: Program<StateController>;
};

// The URL origins in a comma-separated envValue. Throws when an entry is not
// an http or https URL.
export const urlOrigins = (
  envValue: string | undefined,
  source: string
): string[] =>
  (envValue || "")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean)
    .map((origin) => {
      let url: URL | undefined;
      try {
        url = new URL(origin);
      } catch {}
      if (!url || (url.protocol !== "http:" && url.protocol !== "https:")) {
        throw new Error(
          `${source} entry "${origin}" needs an http or https scheme`
        );
      }
      return url.origin;
    });

// Registered separately from index.ts so the route can be exercised with
// fastify.inject() in a unit test; index.ts reads the keypair and the database
// settings at import time.
export const registerProxyVote = (
  server: FastifyInstance,
  deps: {
    getPrograms: () => Promise<ProxyVotePrograms>;
    keypair: Keypair;
    sequelize: Sequelize;
    allowedQueues: PublicKey[];
    allowedOrigins: string[];
    maxVotingPeriodSecs: number;
    maxProxyCountsPerPosition: number;
  }
) => {
  const { keypair, sequelize } = deps;
  server.post<{
    Params: { proposal: string; wallet: string };
    Body: { task_queue: string; task: string; task_queued_at: number };
  }>("/v1/proposals/:proposal/proxy-vote/:wallet", async (request, reply) => {
    const proposal = new PublicKey(request.params.proposal);
    const wallet = new PublicKey(request.params.wallet);
    const {
      tuktukProgram,
      proposalProgram,
      voterStakeRegistryProgram,
      hplCronsProgram,
      stateControllerProgram,
    } = await deps.getPrograms();

    const taskQueue = new PublicKey(request.body.task_queue);
    const task = new PublicKey(request.body.task);
    const taskQueuedAt = new BN(request.body.task_queued_at);
    // Sign only for the task that names this proposal and wallet.
    const check = await verifyRemoteTask(tuktukProgram, {
      task,
      taskQueue,
      taskQueuedAt,
      allowedQueues: deps.allowedQueues,
      expectedSigner: keypair.publicKey,
      expectedPathAndQuery: `/v1/proposals/${proposal.toBase58()}/proxy-vote/${wallet.toBase58()}`,
      allowedOrigins: deps.allowedOrigins,
    });
    if (!check.ok) {
      reply.status(check.status).send({ message: check.reason });
      return;
    }
    const taskQueueAcc =
      await tuktukProgram.account.taskQueueV0.fetch(taskQueue);
    const proxyVoteMarker = proxyVoteMarkerKey(wallet, proposal)[0];
    const choices = (
      await voterStakeRegistryProgram.account.proxyMarkerV0.fetch(
        proxyVoteMarker
      )
    ).choices;
    const proposalAccount =
      await proposalProgram.account.proposalV0.fetch(proposal);
    const proposalConfig = await proposalProgram.account.proposalConfigV0.fetch(
      proposalAccount.proposalConfig
    );
    // Proxy votes count only on Helium proposals voted with the HNT registrar.
    if (
      !Object.values(ORG_IDS).includes(proposalAccount.namespace.toBase58()) ||
      !proposalConfig.voteController.equals(HNT_REGISTRAR)
    ) {
      reply.status(400).send({ message: "Proposal is not a Helium proposal" });
      return;
    }
    const resolutionSettingsAccount =
      await stateControllerProgram.account.resolutionSettingsV0.fetch(
        proposalConfig.stateController
      );
    const endTs = proposalAccount.state.resolved
      ? new BN(proposalAccount.state.resolved.endTs)
      : proposalAccount.state.voting
      ? new BN(proposalAccount.state.voting.startTs).add(
          resolutionSettingsAccount.settings.nodes.find(
            (node) => typeof node.offsetFromStartTs !== "undefined"
          )?.offsetFromStartTs?.offset ?? new BN(0)
        )
      : undefined;
    if (!endTs) {
      reply.status(400).send({ message: "Proposal has no end time" });
      return;
    }
    // The clean-up task runs no later than the longest voting period.
    const triggerTs = BN.min(
      endTs,
      new BN(Math.floor(Date.now() / 1000) + deps.maxVotingPeriodSecs)
    );
    try {
      const needsVoteRaw: any[] = (
        await sequelize.query(`
            SELECT
              pa.asset,
              pa.address as "proxyAssignment",
              pa.index as "proxyIndex",
              dp.address as "delegatedPosition"
            FROM proxy_assignments pa
            JOIN positions p ON p.mint = pa.asset AND p.registrar = '${HNT_REGISTRAR.toBase58()}'
            LEFT OUTER JOIN vote_markers vm ON vm.mint = pa.asset AND (
              vm.registrar = '${HNT_REGISTRAR.toBase58()}' AND vm.proposal = '${proposal.toBase58()}'
            )
            LEFT OUTER JOIN delegated_positions dp ON dp.mint = pa.asset
            LEFT OUTER JOIN proxy_vote_counts pvc ON pvc.mint = pa.asset AND pvc.proposal = '${proposal.toBase58()}'
            WHERE pa.proxy_config = '${HELIUM_PROXY_CONFIG.toBase58()}' AND pa.voter = '${wallet.toBase58()}' AND pa.index > 0 AND pa.expiration_time > FLOOR(EXTRACT(EPOCH FROM CURRENT_TIMESTAMP)) AND (
              vm is NULL
              OR (
                vm.proxy_index >= pa.index AND
                (
                  NOT vm.choices <@ CAST(:choices AS integer[]) OR
                  NOT vm.choices @> CAST(:choices AS integer[])
                )
              )
            ) AND (
              pvc.count IS NULL OR
              pvc.count < :maxCounts OR
              (pvc.last_choices @> CAST(:choices AS integer[]) AND pvc.last_choices <@ CAST(:choices AS integer[]))
            )
            LIMIT ${MARKERS_TO_CHECK}
          `,
          {
            replacements: {
              choices: `{${choices.join(",")}}`,
              maxCounts: deps.maxProxyCountsPerPosition,
            },
          }
        )
      )[0];

      // Check against the RPC as it's more up-to-date
      let needsVote: any[] = [];
      for (const vote of needsVoteRaw) {
        if (needsVote.length >= MAX_VOTES_PER_TASK) {
          break;
        }
        const marker = voteMarkerKey(new PublicKey(vote.asset), proposal)[0];
        let markerAccount;
        try {
          markerAccount =
            await voterStakeRegistryProgram.account.voteMarkerV0.fetchNullable(
              marker
            );
        } catch (err) {
          console.error(err);
          reply.code(503).send({
            error: "Service Unavailable",
            message: "Vote marker could not be read, please retry",
          });
          return;
        }
        // The owner took the vote back (relinquish sets proxy_index to 0), and
        // count_proxy_vote_v0 refuses such a marker.
        if (markerAccount && markerAccount.proxyIndex < vote.proxyIndex) {
          continue;
        }
        if (!markerAccount || !arrayEquals(markerAccount.choices, choices)) {
          needsVote.push({ ...vote, marker, markerExists: !!markerAccount });
        }
      }

      if (needsVote.length === 0 && needsVoteRaw.length === MARKERS_TO_CHECK) {
        reply.code(503).send({
          error: "Service Unavailable",
          message:
            "Indexer is still processing recent transactions, please retry later",
        });
        return;
      }

      // Record each count before signing it. count is the number of distinct
      // vote changes this service served for the position. A repeat of the
      // last served choices costs no count. The update holds the cap even
      // when requests for the same position run at once.
      for (const vote of needsVote) {
        const [counted] = await sequelize.query(
          `
            INSERT INTO proxy_vote_counts (mint, proposal, count, last_choices, cleanup_queued, updated_at)
            VALUES (:mint, :proposal, 1, CAST(:lastChoices AS integer[]), :cleanupQueued, NOW())
            ON CONFLICT (mint, proposal) DO UPDATE SET
              count = proxy_vote_counts.count + CASE
                WHEN proxy_vote_counts.last_choices @> EXCLUDED.last_choices
                  AND proxy_vote_counts.last_choices <@ EXCLUDED.last_choices
                THEN 0 ELSE 1 END,
              last_choices = EXCLUDED.last_choices,
              cleanup_queued = proxy_vote_counts.cleanup_queued OR EXCLUDED.cleanup_queued,
              updated_at = EXCLUDED.updated_at
            WHERE proxy_vote_counts.count < :maxCounts
              OR (proxy_vote_counts.last_choices @> EXCLUDED.last_choices
                AND proxy_vote_counts.last_choices <@ EXCLUDED.last_choices)
            RETURNING count
          `,
          {
            replacements: {
              mint: vote.asset,
              proposal: proposal.toBase58(),
              lastChoices: `{${choices.join(",")}}`,
              cleanupQueued: !vote.markerExists,
              maxCounts: deps.maxProxyCountsPerPosition,
            },
          }
        );
        if (counted.length === 0) {
          reply.code(503).send({
            error: "Service Unavailable",
            message: "Position was counted by another request, please retry",
          });
          return;
        }
      }

      const [pdaWallet, bump] = customSignerKey(taskQueue, [
        Buffer.from("vote_payer"),
        wallet.toBuffer(),
      ]);
      const bumpBuffer = Buffer.alloc(1);
      bumpBuffer.writeUint8(bump);
      let instructions: TransactionInstruction[] = [];
      // Done end the task chain.
      if (needsVote.length === 0) {
        instructions.push(
          createMemoInstruction(
            `Voting done for voter ${wallet.toBase58()} proposal ${proposal.toBase58()}`,
            [pdaWallet]
          )
        );
      } else {
        instructions.push(
          // Fund the next crank turn
          SystemProgram.transfer({
            fromPubkey: pdaWallet,
            toPubkey: task,
            lamports:
              2 * taskQueueAcc.minCrankReward.toNumber() * needsVote.length,
          }),
          // Count as many votes as possible
          ...(
            await Promise.all(
              needsVote.map(async (vote) => {
                const instructions: TransactionInstruction[] = [];
                const {
                  instruction: countIx,
                  pubkeys: { marker, position },
                } = await voterStakeRegistryProgram.methods
                  .countProxyVoteV0()
                  .accountsPartial({
                    payer: pdaWallet,
                    marker: vote.marker,
                    proxyMarker: proxyVoteMarker,
                    voter: wallet,
                    proxyAssignment: new PublicKey(vote.proxyAssignment),
                    registrar: HNT_REGISTRAR,
                    position: positionKey(new PublicKey(vote.asset))[0],
                    proposal,
                    proposalConfig: proposalAccount.proposalConfig,
                    stateController: proposalConfig.stateController,
                    onVoteHook: proposalConfig.onVoteHook,
                  })
                  .prepare();
                instructions.push(countIx);
                // An existing marker had its clean-up queued at its first vote
                // or count, and a marker stays until the proposal ends.
                if (!vote.markerExists) {
                  const closeIx = await hplCronsProgram.methods
                    .requeueRelinquishExpiredVoteMarkerV0({
                      triggerTs,
                    })
                    .accounts({
                      marker: marker!,
                      position: position!,
                    })
                    .instruction();
                  instructions.push(closeIx);
                }
                return instructions;
              })
            )
          ).flat(),
          // Requeue ourselves
          await hplCronsProgram.methods
            .requeueProxyVoteV0()
            .accountsPartial({
              marker: proxyVoteMarker,
            })
            .instruction()
        );
      }

      const { transaction, remainingAccounts } = await compileTransaction(
        instructions,
        [[Buffer.from("vote_payer"), wallet.toBuffer(), bumpBuffer]]
      );
      const remoteTx = new RemoteTaskTransactionV0({
        task,
        taskQueuedAt,
        transaction: {
          ...transaction,
          accounts: remainingAccounts.map((acc) => acc.pubkey),
        },
      });
      const serialized = await RemoteTaskTransactionV0.serialize(
        tuktukProgram.coder.accounts,
        remoteTx
      );
      const resp = {
        transaction: serialized.toString("base64"),
        signature: Buffer.from(
          sign.detached(Uint8Array.from(serialized), keypair.secretKey)
        ).toString("base64"),
        remaining_accounts: remainingAccounts.map((acc) => ({
          pubkey: acc.pubkey.toBase58(),
          is_signer: acc.isSigner,
          is_writable: acc.isWritable,
        })),
      };
      reply.status(200).send(resp);
    } catch (err) {
      console.error(err);
      reply.status(500).send({
        message: "Request failed",
      });
    }
  });
};

const arrayEquals = (choices: number[], choices1: number[]) => {
  if (choices.length !== choices1.length) return false;

  // Sort both arrays to normalize order
  const sorted1 = [...choices].sort((a, b) => a - b);
  const sorted2 = [...choices1].sort((a, b) => a - b);

  // Compare sorted arrays
  for (let i = 0; i < sorted1.length; i++) {
    if (sorted1[i] !== sorted2[i]) return false;
  }

  return true;
};
