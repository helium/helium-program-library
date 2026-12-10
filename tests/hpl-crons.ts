import * as anchor from "@anchor-lang/core";
import { Program } from "@anchor-lang/core";
import { VoterStakeRegistry } from "@helium/idls/lib/types/voter_stake_registry";
import { NftProxy } from "@helium/modular-governance-idls/lib/types/nft_proxy";
import { Proposal } from "@helium/modular-governance-idls/lib/types/proposal";
import { cronJobKey, cronJobNameMappingKey } from "@helium/cron-sdk";
import { init as initNftProxy } from "@helium/nft-proxy-sdk";
import { init as initOrganization } from "@helium/organization-sdk";
import { init as initProposal } from "@helium/proposal-sdk";
import { init as initStateController } from "@helium/state-controller-sdk";
import {
  createAtaAndMint,
  createAtaAndTransfer,
  createMint,
  sendInstructions,
  toBN,
} from "@helium/spl-utils";
import { Tuktuk } from "@helium/tuktuk-idls/lib/types/tuktuk";
import {
  compileTransaction,
  customSignerKey,
  init as initTuktuk,
  nextAvailableTaskIds,
  RemoteTaskTransactionV0,
  runTask,
  taskKey,
  taskQueueAuthorityKey,
  taskQueueKey,
  taskQueueNameMappingKey,
  tuktukConfigKey,
} from "@helium/tuktuk-sdk";
import { createMemoInstruction } from "@solana/spl-memo";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import {
  AccountMeta,
  ComputeBudgetProgram,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";
import { expect } from "chai";
import { sign } from "tweetnacl";
import {
  daoEpochInfoKey,
  daoKey,
  delegatedPositionKey,
  EPOCH_LENGTH,
  init as initHsd,
} from "../packages/helium-sub-daos-sdk/src";
import {
  delegationClaimBotKey,
  entityCronAuthorityKey,
  epochTrackerKey,
  init as initHplCrons,
  queueAuthorityKey,
  taskRentRefund,
  taskReturnAccountKey,
} from "../packages/hpl-crons-sdk/src";
import { init as initVsrProgram } from "../packages/voter-stake-registry-sdk/src";
import { HeliumSubDaos } from "../target/types/helium_sub_daos";
import { HplCrons } from "../target/types/hpl_crons";
import { initTestDao, initTestSubdao } from "./utils/daos";
import { ensureVSRIdl } from "./utils/fixtures";
import { getUnixTimestamp } from "./utils/solana";
import { createPosition, initVotingProposal, initVsr } from "./utils/vsr";
import { expectDeprecated } from "./utils/deprecated";

describe("hpl-crons", () => {
  anchor.setProvider(anchor.AnchorProvider.local("http://127.0.0.1:8899"));

  const provider = anchor.getProvider() as anchor.AnchorProvider;
  const me = provider.wallet.publicKey;
  const tuktukConfig: PublicKey = tuktukConfigKey()[0];
  const taskQueueName = `test-${Math.random().toString(36).substring(2, 15)}`;

  let program: Program<HplCrons>;
  let hsdProgram: Program<HeliumSubDaos>;
  let tuktukProgram: Program<Tuktuk>;
  let taskQueue: PublicKey;
  let dao: PublicKey;
  let iotSubDao: PublicKey;
  let mobileSubDao: PublicKey;

  before(async () => {
    program = await initHplCrons(
      provider,
      anchor.workspace.HplCrons.programId,
      anchor.workspace.HplCrons.idl
    );
    hsdProgram = await initHsd(
      provider,
      anchor.workspace.HeliumSubDaos.programId,
      anchor.workspace.HeliumSubDaos.idl
    );
    tuktukProgram = await initTuktuk(provider);

    const config = await tuktukProgram.account.tuktukConfigV0.fetch(
      tuktukConfig
    );
    expect(config.nextTaskQueueId).to.eq(
      14,
      "hpl-crons tests need a fresh validator: HELIUM_TASK_QUEUE is queue id 14 in a TESTING build"
    );
    taskQueue = taskQueueKey(tuktukConfig, config.nextTaskQueueId)[0];
    expect(taskQueue.toBase58()).to.eq(
      "BqeunqUKRY9p9anSvzXmwcfTZUHFWVEJbeei73NGmWPk"
    );
    await tuktukProgram.methods
      .initializeTaskQueueV0({
        name: taskQueueName,
        minCrankReward: new anchor.BN(1),
        capacity: 100,
        lookupTables: [],
        staleTaskAge: 10000,
      })
      .accounts({
        tuktukConfig,
        payer: me,
        updateAuthority: me,
        taskQueue,
        taskQueueNameMapping: taskQueueNameMappingKey(
          tuktukConfig,
          taskQueueName
        )[0],
      })
      .rpc();

    await tuktukProgram.methods
      .addQueueAuthorityV0()
      .accounts({
        payer: me,
        queueAuthority: me,
        taskQueue,
      })
      .rpc();

    ({ dao } = await initTestDao(hsdProgram, provider, 100, me));
    ({ subDao: iotSubDao } = await initTestSubdao({
      hsdProgram,
      provider,
      authority: me,
      dao,
    }));
    ({ subDao: mobileSubDao } = await initTestSubdao({
      hsdProgram,
      provider,
      authority: me,
      dao,
    }));

    await program.methods
      .initEpochTracker()
      .accounts({
        payer: me,
        dao,
        authority: me,
        taskQueue,
      })
      .rpc({ skipPreflight: true });
  });

  // Compiles queue_end_epoch under `queue`'s custom "helium" signer, which pays the task
  // return account's rent, and queues it as task `taskId` on that queue.
  const queueEndEpochTask = async ({
    queue,
    taskId,
    description,
  }: {
    queue: PublicKey;
    taskId: number;
    description: string;
  }) => {
    const [payer, bump] = customSignerKey(queue, [
      Buffer.from("helium", "utf-8"),
    ]);
    await sendInstructions(provider, [
      SystemProgram.transfer({
        fromPubkey: me,
        toPubkey: payer,
        lamports: 1000000000,
      }),
    ]);
    const bumpBuffer = Buffer.alloc(1);
    bumpBuffer.writeUint8(bump);
    const { transaction, remainingAccounts } = compileTransaction(
      [
        await program.methods
          .queueEndEpoch()
          .accountsStrict({
            payer,
            taskReturnAccount: taskReturnAccountKey()[0],
            epochTracker: epochTrackerKey(dao)[0],
            taskQueue: queue,
            dao,
            iotSubDao,
            mobileSubDao,
            hntPriceOracle: me,
            systemProgram: SystemProgram.programId,
          })
          .instruction(),
      ],
      [[Buffer.from("helium", "utf-8"), bumpBuffer]]
    );
    const task = taskKey(queue, taskId)[0];
    await tuktukProgram.methods
      .queueTaskV0({
        id: taskId,
        trigger: { now: {} },
        crankReward: null,
        freeTasks: 2,
        transaction: { compiledV0: [transaction] },
        description,
      })
      .accountsPartial({ task, taskQueue: queue })
      .remainingAccounts(remainingAccounts)
      .rpc({ skipPreflight: true, commitment: "confirmed" });
    return task;
  };

  // Simulates running `task`. The simulation returns the program's own log line, which names
  // the error, where a failed send reports only that the transaction failed; the node supplies
  // the blockhash, so the simulation cannot fail before the program runs and leave the
  // assertion reading an empty log.
  const simulateRunTask = async (task: PublicKey) => {
    const message = new TransactionMessage({
      payerKey: me,
      recentBlockhash: (await provider.connection.getLatestBlockhash())
        .blockhash,
      instructions: [
        ComputeBudgetProgram.setComputeUnitLimit({ units: 1400000 }),
        ...(await runTask({
          program: tuktukProgram,
          task,
          crankTurner: me,
        })),
      ],
    }).compileToV0Message();
    return provider.connection.simulateTransaction(
      new VersionedTransaction(message),
      { commitment: "confirmed", replaceRecentBlockhash: true }
    );
  };

  /** The anchor error name and number of a failed run. */
  const errorOf = async (run: Promise<unknown>) => {
    try {
      await run;
    } catch (e: any) {
      const errorCode = e?.error?.errorCode;
      // Anything without an anchor error code is an infra failure, not a program verdict.
      if (!errorCode) throw e;
      return `${errorCode.code} ${errorCode.number}`;
    }
  };

  // Creates the next task queue, which is not the Helium task queue, with `authorities` as its
  // queue authorities.
  const initForeignQueue = async (authorities: PublicKey[]) => {
    const config = await tuktukProgram.account.tuktukConfigV0.fetch(
      tuktukConfig
    );
    const name = `foreign-${Math.random().toString(36).substring(2, 15)}`;
    const queue = taskQueueKey(tuktukConfig, config.nextTaskQueueId)[0];
    await tuktukProgram.methods
      .initializeTaskQueueV0({
        name,
        minCrankReward: new anchor.BN(1),
        capacity: 100,
        lookupTables: [],
        staleTaskAge: 10000,
      })
      .accounts({
        tuktukConfig,
        payer: me,
        updateAuthority: me,
        taskQueue: queue,
        taskQueueNameMapping: taskQueueNameMappingKey(tuktukConfig, name)[0],
      })
      .rpc();
    for (const queueAuthority of authorities) {
      await tuktukProgram.methods
        .addQueueAuthorityV0()
        .accounts({ payer: me, queueAuthority, taskQueue: queue })
        .rpc();
    }
    return queue;
  };

  it("fails each deprecated v0 instruction with Deprecated", async () => {
    for (const [name, numAccounts] of [
      ["requeue_entity_claim_cron_v0", 15],
      ["queue_relinquish_expired_vote_marker_v0", 10],
      ["queue_relinquish_expired_proxy_vote_marker_v0", 8],
      ["return_pyth_task_v0", 4],
    ] as const) {
      await expectDeprecated(provider, program.programId, name, numAccounts);
    }
  });

  // Regression test for the mainnet outage where queue_end_epoch blew the 32KB
  // SBF heap ("memory allocation failed, out of memory") while serializing the
  // two compiled return transactions. Mirrors the production flow exactly:
  // start-cron.ts queues the bootstrap task, then a crank turner runs it.
  it("runs queue_end_epoch through tuktuk without exhausting the heap", async () => {
    const [epochTracker] = epochTrackerKey(dao);
    const epochBefore = (
      await program.account.epochTrackerV0.fetch(epochTracker)
    ).epoch;
    const task = await queueEndEpochTask({
      queue: taskQueue,
      taskId: 0,
      description: `queue end epoch ${epochBefore.add(new anchor.BN(1))}`,
    });

    // This is the step that OOMed on mainnet: RunTaskV0 CPIs into
    // queue_end_epoch, which compiles the 5-instruction end-epoch transaction
    // plus its own reschedule and writes both into the task return account.
    const sig = await sendInstructions(provider, [
      ComputeBudgetProgram.setComputeUnitLimit({ units: 1400000 }),
      ...(await runTask({
        program: tuktukProgram,
        task,
        crankTurner: me,
      })),
    ]);

    // queue_end_epoch trades allocation for computation: it dedupes and indexes accounts by
    // linear scan rather than by hashing, because the 32KB heap is the scarcer budget and a
    // bump allocator never reclaims what a HashMap's growth chain leaves behind. That trade is
    // only safe while the compute side stays clear of its own ceiling, so measure it here
    // rather than reasoning about it: the crank turner sets the limit, and a regression that
    // pushes past it fails the epoch exactly as an overflow would.
    // A confirmed signature is not immediately queryable on a busy RPC, so getTransaction can
    // return null for a transaction that landed. Retry, or this measures RPC timing rather than
    // compute and fails as a flake instead of as a regression.
    let executed: Awaited<
      ReturnType<typeof provider.connection.getTransaction>
    > = null;
    for (let i = 0; i < 10 && !executed; i++) {
      executed = await provider.connection.getTransaction(sig, {
        commitment: "confirmed",
        maxSupportedTransactionVersion: 1,
      });
      if (!executed) await new Promise((r) => setTimeout(r, 500));
    }
    const consumed = executed?.meta?.computeUnitsConsumed;
    console.log(`    queue_end_epoch consumed ${consumed} compute units`);
    expect(consumed, "compute units should be reported").to.be.a("number");
    expect(
      consumed!,
      "queue_end_epoch compute has regressed; the linear scans that keep the heap down are the " +
        "likely cause, and the crank turner's limit is what this has to stay under"
    ).to.be.lessThan(900000);

    const epochAfter = (
      await program.account.epochTrackerV0.fetch(epochTracker)
    ).epoch;
    expect(epochAfter.toString()).to.equal(
      epochBefore.add(new anchor.BN(1)).toString()
    );
  });

  // The epoch tracker names the one task queue whose tasks advance its epoch. The payer PDA is
  // seeded by whichever queue the instruction is passed, so the tracker's own field is what
  // decides which queue that is.
  it("rejects queue_end_epoch driven by a task queue the tracker does not name", async () => {
    const config = await tuktukProgram.account.tuktukConfigV0.fetch(
      tuktukConfig
    );
    const otherName = `other-${Math.random().toString(36).substring(2, 15)}`;
    const otherQueue = taskQueueKey(tuktukConfig, config.nextTaskQueueId)[0];
    await tuktukProgram.methods
      .initializeTaskQueueV0({
        name: otherName,
        minCrankReward: new anchor.BN(1),
        capacity: 100,
        lookupTables: [],
        staleTaskAge: 10000,
      })
      .accounts({
        tuktukConfig,
        payer: me,
        updateAuthority: me,
        taskQueue: otherQueue,
        taskQueueNameMapping: taskQueueNameMappingKey(
          tuktukConfig,
          otherName
        )[0],
      })
      .rpc();
    await tuktukProgram.methods
      .addQueueAuthorityV0()
      .accounts({ payer: me, queueAuthority: me, taskQueue: otherQueue })
      .rpc();

    const otherTask = await queueEndEpochTask({
      queue: otherQueue,
      taskId: 0,
      description: "queue end epoch from an unnamed queue",
    });

    const sim = await simulateRunTask(otherTask);
    expect(sim.value.err, "a task from a queue the tracker does not name must not run").to.not.be
      .null;
    expect((sim.value.logs ?? []).join("\n")).to.include("InvalidTaskQueue");
  });

  // A tracker whose task_queue is the default key names no queue, so nothing advances its epoch
  // until update_epoch_tracker points it at a live one. Setting it is what re-arms the cron.
  it("runs queue_end_epoch again once the tracker names the live queue", async () => {
    const [epochTracker] = epochTrackerKey(dao);

    await program.methods
      .updateEpochTracker({
        epoch: null,
        authority: null,
        taskQueue: PublicKey.default,
      })
      .accountsStrict({
        authority: me,
        epochTracker,
      })
      .rpc();

    const task = await queueEndEpochTask({
      queue: taskQueue,
      taskId: 50,
      description: "queue end epoch across a queue change",
    });

    const epochBefore = (
      await program.account.epochTrackerV0.fetch(epochTracker)
    ).epoch;

    const sim = await simulateRunTask(task);
    expect(sim.value.err, "the tracker names no queue, so the task must not run").to.not.be
      .null;
    expect((sim.value.logs ?? []).join("\n")).to.include("InvalidTaskQueue");

    await program.methods
      .updateEpochTracker({
        epoch: null,
        authority: null,
        taskQueue,
      })
      .accountsStrict({
        authority: me,
        epochTracker,
      })
      .rpc();

    await sendInstructions(provider, [
      ComputeBudgetProgram.setComputeUnitLimit({ units: 1400000 }),
      ...(await runTask({
        program: tuktukProgram,
        task,
        crankTurner: me,
      })),
    ]);

    const epochAfter = (
      await program.account.epochTrackerV0.fetch(epochTracker)
    ).epoch;
    expect(epochAfter.toString()).to.equal(
      epochBefore.add(new anchor.BN(1)).toString()
    );
  });

  it("refuses to point the tracker at a non-Helium queue", async () => {
    const [epochTracker] = epochTrackerKey(dao);
    const foreignQueue = await initForeignQueue([]);

    expect(
      await errorOf(
        program.methods
          .updateEpochTracker({
            epoch: null,
            authority: null,
            taskQueue: foreignQueue,
          })
          .accountsStrict({
            authority: me,
            epochTracker,
          })
          .rpc({ skipPreflight: true, commitment: "confirmed" })
      )
    ).to.eq("InvalidTaskQueue 6007");
    const tracker = await program.account.epochTrackerV0.fetch(epochTracker);
    expect(tracker.taskQueue.toBase58()).to.eq(taskQueue.toBase58());
  });

  describe("queue authority task rent", () => {
    let queueAuthority: PublicKey;
    let nextTaskId = 50;

    const balance = (key: PublicKey) => provider.connection.getBalance(key);
    const rent = (space: number) =>
      provider.connection.getMinimumBalanceForRentExemption(space);
    const fund = (to: PublicKey, lamports: number) =>
      sendInstructions(provider, [
        SystemProgram.transfer({ fromPubkey: me, toPubkey: to, lamports }),
      ]);

    // The first free task id and its task account.
    const freeTask = async () => {
      while (
        await provider.connection.getAccountInfo(
          taskKey(taskQueue, nextTaskId)[0],
        )
      )
        nextTaskId++;
      const id = nextTaskId++;
      return { id, task: taskKey(taskQueue, id)[0] };
    };

    // Queues a task on the first free task id through `queue`, and returns the task account,
    // its size, its rent_refund and its trigger.
    const queueTask = async (
      queue: (taskId: number, task: PublicKey) => Promise<unknown>,
    ) => {
      const { id, task } = await freeTask();
      await queue(id, task);
      const info = await provider.connection.getAccountInfo(task);
      const { rentRefund, trigger } =
        await tuktukProgram.account.taskV0.fetch(task);
      return { task, space: info!.data.length, rentRefund, trigger };
    };

    // Queues three tasks through `queue`, all the same size. The queue authority pays a task's
    // rent exactly when its balance covers that rent plus its own rent-exempt minimum;
    // otherwise the payer pays and the queue authority's balance does not change.
    const expectQueueAuthorityPaysOnlyWhenRentExempt = async (
      queue: (taskId: number, task: PublicKey) => Promise<unknown>,
    ) => {
      const start = await balance(queueAuthority);

      // Below the threshold, the payer pays the rent and is the task's rent_refund.
      const first = await queueTask(queue);
      expect(first.rentRefund.toBase58()).to.eq(me.toBase58());
      expect(await balance(queueAuthority)).to.eq(start);

      const taskRent = await rent(first.space);
      const threshold = taskRent + (await rent(0));

      // One lamport short of covering the task and its own rent-exempt minimum.
      await fund(queueAuthority, threshold - 1 - start);
      const short = await queueTask(queue);
      expect(short.space).to.eq(first.space);
      expect(short.rentRefund.toBase58()).to.eq(me.toBase58());
      expect(await balance(queueAuthority)).to.eq(threshold - 1);

      // Exactly enough: the queue authority pays the rent and keeps its minimum.
      await fund(queueAuthority, 1);
      const covered = await queueTask(queue);
      expect(covered.space).to.eq(first.space);
      expect(covered.rentRefund.toBase58()).to.eq(queueAuthority.toBase58());
      expect(await balance(queueAuthority)).to.eq(await rent(0));
    };

    before(async () => {
      [queueAuthority] = queueAuthorityKey(anchor.workspace.HplCrons.programId);
      await tuktukProgram.methods
        .addQueueAuthorityV0()
        .accounts({ payer: me, queueAuthority, taskQueue })
        .rpc();
    });

    describe("queue_wallet_claim_v0", () => {
      // Use only 44-character addresses, so every claim task has the same size.
      const nextWallet = () => {
        let wallet = Keypair.generate().publicKey;
        while (wallet.toBase58().length !== 44)
          wallet = Keypair.generate().publicKey;
        return wallet;
      };

      it("has the queue authority pay a claim task's rent only when it stays rent exempt", async () => {
        expect(await balance(queueAuthority)).to.eq(0);
        await expectQueueAuthorityPaysOnlyWhenRentExempt((freeTaskId, task) =>
          program.methods
            .queueWalletClaimV0({ freeTaskId })
            .accounts({ payer: me, wallet: nextWallet(), taskQueue, task })
            .rpc({ skipPreflight: true }),
        );
      });
    });

    // The vote tasks read a proxy marker, and a vote marker with the position that voted.
    describe("vote tasks", () => {
      let vsrProgram: Program<VoterStakeRegistry>;
      let proposalProgram: Program<Proposal>;
      let registrar: PublicKey;
      let proxyMarker: PublicKey;
      let voteMarker: PublicKey;
      let position: PublicKey;

      // A marker takes one relinquish task, so each call votes on a new proposal.
      const newVoteMarker = async () => {
        const { proposalConfig, proposal } = await initVotingProposal(
          proposalProgram,
          registrar,
          me,
        );
        const vote = await vsrProgram.methods
          .voteV0({ choice: 0 })
          .accountsPartial({
            registrar,
            proposal,
            position,
            proposalConfig,
            stateController: me,
            onVoteHook: PublicKey.default,
          })
          // A vote uses more compute for each proposal the position voted on before.
          .preInstructions([
            ComputeBudgetProgram.setComputeUnitLimit({ units: 1400000 }),
          ])
          .rpcAndKeys({ skipPreflight: true });
        // Undoing the vote removes the proposal from the position.
        const discard = () =>
          vsrProgram.methods
            .relinquishVoteV1({ choice: 0 })
            .accountsPartial({
              registrar,
              proposal,
              position,
              proposalConfig,
              stateController: me,
              onVoteHook: PublicKey.default,
              rentRefund: me,
            })
            .rpc({ skipPreflight: true });
        return {
          marker: vote.pubkeys.marker!,
          proposal,
          proposalConfig,
          discard,
        };
      };
      const newProxyMarker = async () => {
        const { proposalConfig, proposal } = await initVotingProposal(
          proposalProgram,
          registrar,
          me,
        );
        const proxiedVote = await vsrProgram.methods
          .proxiedVoteV1({ choice: 0 })
          .accountsPartial({ proposal, voter: me })
          .rpcAndKeys({ skipPreflight: true });
        return {
          marker: proxiedVote.pubkeys.marker!,
          proposal,
          proposalConfig,
        };
      };

      before(async () => {
        vsrProgram = await initVsrProgram(
          provider,
          anchor.workspace.VoterStakeRegistry.programId,
          anchor.workspace.VoterStakeRegistry.idl,
        );
        const proxyProgram = await initNftProxy(provider);
        proposalProgram = await initProposal(provider);
        const hntMint = await createMint(provider, 8, me, me);
        await createAtaAndMint(provider, hntMint, toBN(1000, 8));
        ({ registrar } = await initVsr(
          vsrProgram,
          proxyProgram,
          provider,
          me,
          hntMint,
          me,
        ));
        ({ position } = await createPosition(
          vsrProgram,
          provider,
          registrar,
          hntMint,
          { lockupPeriods: 200, lockupAmount: 100 },
        ));
        // These two markers never get a relinquish task.
        ({ marker: voteMarker } = await newVoteMarker());
        ({ marker: proxyMarker } = await newProxyMarker());
      });

      it("has the queue authority pay a proxy vote task's rent only when it stays rent exempt", async () => {
        await expectQueueAuthorityPaysOnlyWhenRentExempt((freeTaskId, task) =>
          program.methods
            .queueProxyVoteV0({ freeTaskId })
            // The client cannot resolve `voter` from the marker, so it is passed.
            .accountsPartial({
              payer: me,
              voter: me,
              marker: proxyMarker,
              taskQueue,
              task,
            })
            .rpc({ skipPreflight: true }),
        );
      });

      const relinquishTaskKey = (marker: PublicKey) =>
        PublicKey.findProgramAddressSync(
          [Buffer.from("relinquish_task"), marker.toBuffer()],
          program.programId,
        )[0];

      // A queue call for the relinquish task of `marker`. `payer` defaults to me, the voter of
      // every marker here.
      const voteRelinquish = (
        marker: PublicKey,
        triggerTs: anchor.BN,
        freeTaskId: number,
        task: PublicKey,
        payer?: Keypair,
      ) =>
        program.methods
          .queueRelinquishExpiredVoteMarkerV1({ freeTaskId, triggerTs })
          .accounts({
            payer: payer?.publicKey ?? me,
            marker,
            position,
            taskQueue,
            task,
          })
          .signers(payer ? [payer] : []);
      const proxyRelinquish = (
        marker: PublicKey,
        triggerTs: anchor.BN,
        freeTaskId: number,
        task: PublicKey,
        payer?: Keypair,
      ) =>
        program.methods
          .queueRelinquishExpiredProxyVoteMarkerV1({ freeTaskId, triggerTs })
          .accounts({
            payer: payer?.publicKey ?? me,
            marker,
            taskQueue,
            task,
          })
          .signers(payer ? [payer] : []);

      // Queue the relinquish task of `marker` on the first free task id.
      const queueVoteRelinquish = (
        marker: PublicKey,
        triggerTs: anchor.BN,
        payer?: Keypair,
      ) =>
        queueTask((freeTaskId, task) =>
          voteRelinquish(marker, triggerTs, freeTaskId, task, payer).rpc({
            skipPreflight: true,
          }),
        );
      const queueProxyRelinquish = (
        marker: PublicKey,
        triggerTs: anchor.BN,
        payer?: Keypair,
      ) =>
        queueTask((freeTaskId, task) =>
          proxyRelinquish(marker, triggerTs, freeTaskId, task, payer).rpc({
            skipPreflight: true,
          }),
        );

      // The size of the task account that `queue` would create.
      const simulatedTaskSpace = async (
        queue:
          | ReturnType<typeof voteRelinquish>
          | ReturnType<typeof proxyRelinquish>,
        task: PublicKey,
      ) => {
        const message = new TransactionMessage({
          payerKey: me,
          recentBlockhash: (await provider.connection.getLatestBlockhash())
            .blockhash,
          instructions: [await queue.instruction()],
        }).compileToV0Message();
        const { value } = await provider.connection.simulateTransaction(
          new VersionedTransaction(message),
          {
            replaceRecentBlockhash: true,
            accounts: { encoding: "base64", addresses: [task.toBase58()] },
          },
        );
        return Buffer.from(value.accounts![0]!.data[0], "base64").length;
      };

      // Queues relinquish tasks of one size, each for a new marker. tuktuk sizes a task up to
      // the last address its instructions use, and the address order changes from marker to
      // marker. So this simulates each task, and skips the markers whose task has another size.
      // A skipped vote marker's vote is undone, so the position does not collect proposals.
      const sameSizeRelinquish = (
        newMarker: () => Promise<{
          marker: PublicKey;
          discard?: () => Promise<unknown>;
        }>,
        relinquish: typeof voteRelinquish | typeof proxyRelinquish,
      ) => {
        let size: number | undefined;
        return async (freeTaskId: number, task: PublicKey) => {
          while (true) {
            const { marker, discard } = await newMarker();
            const queue = relinquish(
              marker,
              new anchor.BN(0),
              freeTaskId,
              task,
            );
            const space = await simulatedTaskSpace(queue, task);
            size ??= space;
            if (space === size) return queue.rpc({ skipPreflight: true });
            await discard?.();
          }
        };
      };

      it("has the queue authority pay a relinquish expired vote marker task's rent only when it stays rent exempt", async () => {
        await expectQueueAuthorityPaysOnlyWhenRentExempt(
          sameSizeRelinquish(newVoteMarker, voteRelinquish),
        );
      });

      const I64_MAX = new anchor.BN("9223372036854775807");
      // 30 days.
      const MAX_RELINQUISH_DELAY = 30 * 24 * 60 * 60;

      // How many seconds after the clock the task from `queue` triggers. The clock moves while
      // `queue` runs, so the delay is known only as a range.
      const triggerDelay = async (queue: () => Promise<{ trigger: any }>) => {
        const before = Number(await getUnixTimestamp(provider));
        const { trigger } = await queue();
        const after = Number(await getUnixTimestamp(provider));
        const timestamp = Number(trigger.timestamp[0].toString());
        return { atLeast: timestamp - after, atMost: timestamp - before };
      };

      it("clamps a relinquish trigger to the delay cap", async () => {
        const { marker } = await newVoteMarker();
        const { atLeast, atMost } = await triggerDelay(() =>
          queueVoteRelinquish(marker, I64_MAX),
        );
        expect(MAX_RELINQUISH_DELAY).to.be.within(atLeast, atMost);
      });

      it("clamps a proxy relinquish trigger to the delay cap", async () => {
        const { marker } = await newProxyMarker();
        const { atLeast, atMost } = await triggerDelay(() =>
          queueProxyRelinquish(marker, I64_MAX),
        );
        expect(MAX_RELINQUISH_DELAY).to.be.within(atLeast, atMost);
      });

      it("clamps a proxy relinquish trigger to now or later", async () => {
        const { marker } = await newProxyMarker();
        const { atLeast, atMost } = await triggerDelay(() =>
          queueProxyRelinquish(marker, new anchor.BN(0)),
        );
        expect(0).to.be.within(atLeast, atMost);
      });

      it("clamps a requeued relinquish trigger to the delay cap", async () => {
        const { atLeast, atMost } = await triggerDelay(
          async () =>
            (
              await program.methods
                .requeueRelinquishExpiredVoteMarkerV0({ triggerTs: I64_MAX })
                .accounts({ marker: voteMarker, position })
                .view()
            ).tasks[0],
        );
        expect(MAX_RELINQUISH_DELAY).to.be.within(atLeast, atMost);
      });

      // A task as a read-only account of a queue call.
      const readOnly = (task: PublicKey): AccountMeta => ({
        pubkey: task,
        isSigner: false,
        isWritable: false,
      });

      // Queues a relinquish task of a new marker, then tries to queue a second one while the
      // first task is still queued.
      const expectSecondRelinquishRefused = async (
        newMarker: typeof newVoteMarker,
        relinquish: typeof voteRelinquish | typeof proxyRelinquish,
      ) => {
        const { marker } = await newMarker();
        const first = await queueTask((freeTaskId, task) =>
          relinquish(marker, new anchor.BN(0), freeTaskId, task).rpc({
            skipPreflight: true,
          }),
        );
        const { id, task } = await freeTask();
        const second = () => relinquish(marker, new anchor.BN(0), id, task);

        // The instruction needs the account of the task that the marker records.
        expect(
          await errorOf(
            second().rpc({ skipPreflight: true, commitment: "confirmed" }),
          ),
        ).to.eq("RelinquishTaskAccountMissing 6013");
        expect(
          await errorOf(
            second()
              .remainingAccounts([readOnly(first.task)])
              .rpc({ skipPreflight: true, commitment: "confirmed" }),
          ),
        ).to.eq("RelinquishTaskQueued 6012");
        expect(await provider.connection.getAccountInfo(task)).to.be.null;
        const stored = await program.account.relinquishTaskV0.fetch(
          relinquishTaskKey(marker),
        );
        expect(stored.task.toBase58()).to.eq(first.task.toBase58());
      };

      it("refuses a second relinquish task for a vote marker while its task is queued", async () => {
        await expectSecondRelinquishRefused(newVoteMarker, voteRelinquish);
      });

      it("refuses a second relinquish task for a proxy marker while its task is queued", async () => {
        await expectSecondRelinquishRefused(newProxyMarker, proxyRelinquish);
      });

      it("has the payer pay the rent when the payer is not the proxy marker's voter", async () => {
        const stranger = Keypair.generate();
        await fund(stranger.publicKey, LAMPORTS_PER_SOL);
        const { marker } = await newProxyMarker();
        let threshold = 0;

        const { space, rentRefund } = await queueTask(
          async (freeTaskId, task) => {
            const queue = proxyRelinquish(
              marker,
              new anchor.BN(0),
              freeTaskId,
              task,
              stranger,
            );
            // The queue authority holds exactly enough to pay for this task.
            threshold =
              (await rent(await simulatedTaskSpace(queue, task))) +
              (await rent(0));
            await fund(
              queueAuthority,
              threshold - (await balance(queueAuthority)),
            );
            await queue.rpc({ skipPreflight: true });
          },
        );

        // The payer pays, not the queue authority.
        expect((await rent(space)) + (await rent(0))).to.eq(threshold);
        expect(rentRefund.toBase58()).to.eq(stranger.publicKey.toBase58());
        expect(await balance(queueAuthority)).to.eq(threshold);
      });

      it("has the payer pay a relinquish expired proxy vote marker task's rent when the queue authority could", async () => {
        const { marker } = await newProxyMarker();
        await fund(queueAuthority, await rent(10_000));
        const before = await balance(queueAuthority);
        const { space, rentRefund } = await queueProxyRelinquish(
          marker,
          new anchor.BN(0)
        );
        expect(before).to.be.gte((await rent(space)) + (await rent(0)));
        expect(rentRefund.toBase58()).to.eq(me.toBase58());
        expect(await balance(queueAuthority)).to.eq(before);
      });

      const endProposal = ({
        proposal,
        proposalConfig,
      }: {
        proposal: PublicKey;
        proposalConfig: PublicKey;
      }) =>
        proposalProgram.methods
          .updateStateV0({ newState: { cancelled: {} } })
          .accountsPartial({ proposal, proposalConfig })
          .rpc({ skipPreflight: true });

      it("closes the relinquish task account once the marker is gone", async () => {
        const payer = Keypair.generate();
        await fund(payer.publicKey, LAMPORTS_PER_SOL);
        const vote = await newVoteMarker();
        const queued = await queueVoteRelinquish(
          vote.marker,
          new anchor.BN(0),
          payer
        );

        const relinquishTask = relinquishTaskKey(vote.marker);
        const info = await provider.connection.getAccountInfo(relinquishTask);
        // A discriminator, 60 spare bytes, three addresses and a bump.
        expect(info!.data.length).to.eq(8 + 60 + 32 + 32 + 1 + 32);
        expect(info!.lamports).to.eq(await rent(165));

        const close = (
          accounts: {
            marker?: PublicKey;
            rentRefund?: PublicKey;
            task?: PublicKey;
          } = {}
        ) =>
          program.methods
            .closeRelinquishTaskV0()
            .accounts({
              relinquishTask,
              marker: vote.marker,
              rentRefund: payer.publicKey,
              task: queued.task,
              taskQueue,
              ...accounts,
            })
            .rpc({ skipPreflight: true, commitment: "confirmed" });
        expect(await errorOf(close())).to.eq("MarkerNotRelinquished 6010");
        expect(await provider.connection.getAccountInfo(relinquishTask)).to.not
          .be.null;

        await endProposal(vote);
        await vsrProgram.methods
          .relinquishExpiredVoteV0()
          .accounts({
            marker: vote.marker,
            position,
            proposal: vote.proposal,
            rentRefund: me,
          })
          .rpc({ skipPreflight: true });
        // The account closes only for its own marker and task, and to its own rent refund.
        expect(await errorOf(close({ rentRefund: me }))).to.eq(
          "RequireKeysEqViolated 2502",
        );
        expect(
          await errorOf(close({ marker: Keypair.generate().publicKey })),
        ).to.eq("RequireKeysEqViolated 2502");
        expect(
          await errorOf(close({ task: Keypair.generate().publicKey }))
        ).to.eq("RequireKeysEqViolated 2502");
        // The account stays while its task is queued.
        expect(await errorOf(close())).to.eq("RelinquishTaskQueued 6012");
        await tuktukProgram.methods
          .dequeueTaskV0()
          .accountsPartial({
            task: queued.task,
            taskQueue,
            rentRefund: queued.rentRefund,
          })
          .rpc({ skipPreflight: true, commitment: "confirmed" });
        const payerBalance = await balance(payer.publicKey);
        await close();

        expect(await provider.connection.getAccountInfo(relinquishTask)).to.be
          .null;
        expect(await balance(payer.publicKey)).to.eq(
          payerBalance + info!.lamports,
        );
      });

      it("runs a relinquish task that closes the marker and its relinquish task account", async () => {
        const vote = await newVoteMarker();
        const proxy = await newProxyMarker();
        const queued = [
          {
            ...vote,
            ...(await queueVoteRelinquish(vote.marker, new anchor.BN(0))),
          },
          {
            ...proxy,
            ...(await queueProxyRelinquish(proxy.marker, new anchor.BN(0))),
          },
        ];

        const left: boolean[][] = [];
        for (const { marker, task, ...proposal } of queued) {
          await endProposal(proposal);
          await sendInstructions(provider, [
            ComputeBudgetProgram.setComputeUnitLimit({ units: 1400000 }),
            ...(await runTask({
              program: tuktukProgram,
              task,
              crankTurner: me,
            })),
          ]);
          const accounts = await provider.connection.getMultipleAccountsInfo([
            marker,
            relinquishTaskKey(marker),
            task,
          ]);
          left.push(accounts.map((account) => account !== null));
        }

        // For the vote marker and for the proxy marker: no marker, no relinquish task account
        // and no task are left.
        expect(left).to.deep.eq([
          [false, false, false],
          [false, false, false],
        ]);
      });

      // A vote marker and a proxy marker, each with a queued relinquish task and an ended
      // proposal. `relinquish` closes the marker with a direct call, as anyone can.
      const endedWithRelinquishTask = async () => {
        const vote = await newVoteMarker();
        const proxy = await newProxyMarker();
        const queued = [
          {
            ...vote,
            ...(await queueVoteRelinquish(vote.marker, new anchor.BN(0))),
            relinquish: () =>
              vsrProgram.methods
                .relinquishExpiredVoteV0()
                .accounts({
                  marker: vote.marker,
                  position,
                  proposal: vote.proposal,
                  rentRefund: me,
                })
                .rpc({ skipPreflight: true }),
          },
          {
            ...proxy,
            ...(await queueProxyRelinquish(proxy.marker, new anchor.BN(0))),
            relinquish: () =>
              vsrProgram.methods
                .relinquishExpiredProxyVoteV0()
                .accounts({
                  marker: proxy.marker,
                  proposal: proxy.proposal,
                  rentRefund: me,
                })
                .rpc({ skipPreflight: true }),
          },
        ];
        for (const ended of queued) await endProposal(ended);
        return queued;
      };
      const run = async (task: PublicKey) =>
        sendInstructions(provider, [
          ComputeBudgetProgram.setComputeUnitLimit({ units: 1400000 }),
          ...(await runTask({ program: tuktukProgram, task, crankTurner: me })),
        ]);
      const exist = async (keys: PublicKey[]) =>
        (await provider.connection.getMultipleAccountsInfo(keys)).map(
          (account) => account !== null,
        );

      it("runs a relinquish task after someone else relinquished its marker", async () => {
        const left: boolean[][] = [];
        for (const { marker, task, relinquish } of await endedWithRelinquishTask()) {
          const accounts = [marker, relinquishTaskKey(marker), task];
          await relinquish();
          left.push(await exist(accounts));
          await run(task);
          left.push(await exist(accounts));
        }

        // For the vote marker and for the proxy marker: the marker is gone before the task
        // runs, and the run leaves no relinquish task account and no task.
        expect(left).to.deep.eq([
          [false, true, true],
          [false, false, false],
          [false, true, true],
          [false, false, false],
        ]);
      });

      it("keeps a relinquish task account from someone else's close while its task is queued", async () => {
        const left: boolean[][] = [];
        for (const { marker, task, relinquish } of await endedWithRelinquishTask()) {
          const accounts = [marker, relinquishTaskKey(marker), task];
          await relinquish();
          expect(
            await errorOf(
              program.methods
                .closeRelinquishTaskV0()
                .accounts({
                  relinquishTask: relinquishTaskKey(marker),
                  marker,
                  rentRefund: me,
                  task,
                  taskQueue,
                })
                .rpc({ skipPreflight: true, commitment: "confirmed" })
            )
          ).to.eq("RelinquishTaskQueued 6012");
          left.push(await exist(accounts));
          await run(task);
          left.push(await exist(accounts));
        }

        // For the vote marker and for the proxy marker: the relinquish task account and the
        // task are left before the task runs, and the run leaves nothing.
        expect(left).to.deep.eq([
          [false, true, true],
          [false, false, false],
          [false, true, true],
          [false, false, false],
        ]);
      });

      it("relinquishes an expired proxy vote only for the marker's proposal and to the marker's rent refund", async () => {
        const proxy = await newProxyMarker();
        const ended = await newProxyMarker();
        await endProposal(ended);
        const relinquish = (
          accounts: { proposal?: PublicKey; rentRefund?: PublicKey } = {},
        ) =>
          vsrProgram.methods
            .relinquishExpiredProxyVoteV0()
            .accounts({
              marker: proxy.marker,
              proposal: proxy.proposal,
              rentRefund: me,
              ...accounts,
            })
            .rpc({ skipPreflight: true, commitment: "confirmed" });

        // The proposal of the marker is in voting, and the other proposal is not.
        expect(await errorOf(relinquish({ proposal: ended.proposal }))).to.eq(
          "RequireKeysEqViolated 2502",
        );
        await endProposal(proxy);
        expect(
          await errorOf(relinquish({ rentRefund: Keypair.generate().publicKey })),
        ).to.eq("RequireKeysEqViolated 2502");
        expect(await exist([proxy.marker])).to.deep.eq([true]);

        await relinquish();
        expect(await exist([proxy.marker])).to.deep.eq([false]);
      });

      // Queues a relinquish task of a new marker for another payer, has a queue authority
      // remove the task, and queues a second relinquish task.
      const expectRelinquishRequeued = async (
        newMarker: typeof newVoteMarker,
        relinquish: typeof voteRelinquish | typeof proxyRelinquish,
      ) => {
        const firstPayer = Keypair.generate();
        await fund(firstPayer.publicKey, LAMPORTS_PER_SOL);
        const marked = await newMarker();
        const relinquishTask = relinquishTaskKey(marked.marker);
        const first = await queueTask((freeTaskId, task) =>
          relinquish(
            marked.marker,
            new anchor.BN(0),
            freeTaskId,
            task,
            firstPayer,
          ).rpc({ skipPreflight: true }),
        );
        await tuktukProgram.methods
          .dequeueTaskV0()
          .accountsPartial({
            task: first.task,
            taskQueue,
            rentRefund: first.rentRefund,
          })
          .rpc({ skipPreflight: true, commitment: "confirmed" });
        // The task is gone, and its relinquish task account is left.
        expect(await exist([first.task, relinquishTask])).to.deep.eq([
          false,
          true,
        ]);

        const second = await queueTask((freeTaskId, task) =>
          relinquish(marked.marker, new anchor.BN(0), freeTaskId, task)
            .remainingAccounts([readOnly(first.task)])
            .rpc({ skipPreflight: true }),
        );
        expect(second.task.toBase58()).to.not.eq(first.task.toBase58());
        const stored =
          await program.account.relinquishTaskV0.fetch(relinquishTask);
        expect({
          task: stored.task.toBase58(),
          rentRefund: stored.rentRefund.toBase58(),
        }).to.deep.eq({
          task: second.task.toBase58(),
          rentRefund: firstPayer.publicKey.toBase58(),
        });

        // The second task relinquishes the marker, and the rent of the relinquish task
        // account goes to its first payer.
        await endProposal(marked);
        const payerBalance = await balance(firstPayer.publicKey);
        await run(second.task);
        expect(
          await exist([marked.marker, relinquishTask, second.task]),
        ).to.deep.eq([false, false, false]);
        expect(await balance(firstPayer.publicKey)).to.eq(
          payerBalance + (await rent(165)),
        );
      };

      it("queues a new relinquish task for a vote marker once its task is gone", async () => {
        await expectRelinquishRequeued(newVoteMarker, voteRelinquish);
      });

      it("queues a new relinquish task for a proxy marker once its task is gone", async () => {
        await expectRelinquishRequeued(newProxyMarker, proxyRelinquish);
      });

      // Queues a relinquish task of a new marker, has a queue authority remove the task, and
      // queues the relinquish task of another marker on the same task id. Then queues a
      // second relinquish task of the first marker.
      const expectRelinquishRequeuedAfterTaskIdReuse = async (
        newMarker: typeof newVoteMarker,
        relinquish: typeof voteRelinquish | typeof proxyRelinquish,
      ) => {
        const marked = await newMarker();
        const other = await newMarker();
        const relinquishTask = relinquishTaskKey(marked.marker);
        const otherRelinquishTask = relinquishTaskKey(other.marker);
        const { id, task } = await freeTask();
        await relinquish(marked.marker, new anchor.BN(0), id, task).rpc({
          skipPreflight: true,
        });
        const { rentRefund } = await tuktukProgram.account.taskV0.fetch(task);
        await tuktukProgram.methods
          .dequeueTaskV0()
          .accountsPartial({ task, taskQueue, rentRefund })
          .rpc({ skipPreflight: true, commitment: "confirmed" });
        await relinquish(other.marker, new anchor.BN(0), id, task).rpc({
          skipPreflight: true,
          commitment: "confirmed",
        });

        // The first marker still records the task id. The task there now names the relinquish
        // task account of the other marker, and not the one of the first marker.
        const recorded =
          await program.account.relinquishTaskV0.fetch(relinquishTask);
        expect(recorded.task.toBase58()).to.eq(task.toBase58());
        const reused = await tuktukProgram.account.taskV0.fetch(task);
        const named = reused.transaction.compiledV0![0].accounts.map((a) =>
          a.toBase58(),
        );
        expect(named).to.include(otherRelinquishTask.toBase58());
        expect(named).to.not.include(relinquishTask.toBase58());

        const second = await queueTask((freeTaskId, secondTask) =>
          relinquish(marked.marker, new anchor.BN(0), freeTaskId, secondTask)
            .remainingAccounts([readOnly(task)])
            .rpc({ skipPreflight: true }),
        );
        // Each marker records its own task, and both tasks are queued.
        const stored = await program.account.relinquishTaskV0.fetchMultiple([
          relinquishTask,
          otherRelinquishTask,
        ]);
        expect(stored.map((account) => account!.task.toBase58())).to.deep.eq([
          second.task.toBase58(),
          task.toBase58(),
        ]);
        expect(second.task.toBase58()).to.not.eq(task.toBase58());
        expect(await exist([second.task, task])).to.deep.eq([true, true]);
      };

      it("queues a new relinquish task for a vote marker when another task took the id of its task", async () => {
        await expectRelinquishRequeuedAfterTaskIdReuse(
          newVoteMarker,
          voteRelinquish,
        );
      });

      it("queues a new relinquish task for a proxy marker when another task took the id of its task", async () => {
        await expectRelinquishRequeuedAfterTaskIdReuse(
          newProxyMarker,
          proxyRelinquish,
        );
      });

      // The queue's owner adds the queue authority to it, so only the address of the queue
      // is left to refuse it.
      it("refuses each queue instruction that the queue authority signs on a non-Helium queue", async () => {
        const foreignQueue = await initForeignQueue([queueAuthority]);
        const tasks = [0, 1, 2, 3].map((id) => taskKey(foreignQueue, id)[0]);
        const triggerTs = new anchor.BN(0);

        const refusals = {
          queue_wallet_claim_v0: await errorOf(
            program.methods
              .queueWalletClaimV0({ freeTaskId: 0 })
              .accounts({
                payer: me,
                wallet: me,
                taskQueue: foreignQueue,
                task: tasks[0],
              })
              .rpc({ skipPreflight: true, commitment: "confirmed" }),
          ),
          queue_proxy_vote_v0: await errorOf(
            program.methods
              .queueProxyVoteV0({ freeTaskId: 1 })
              .accountsPartial({
                payer: me,
                voter: me,
                marker: proxyMarker,
                taskQueue: foreignQueue,
                task: tasks[1],
              })
              .rpc({ skipPreflight: true, commitment: "confirmed" }),
          ),
          queue_relinquish_expired_vote_marker_v1: await errorOf(
            program.methods
              .queueRelinquishExpiredVoteMarkerV1({ freeTaskId: 2, triggerTs })
              .accounts({
                payer: me,
                marker: voteMarker,
                position,
                taskQueue: foreignQueue,
                task: tasks[2],
              })
              .rpc({ skipPreflight: true, commitment: "confirmed" }),
          ),
          queue_relinquish_expired_proxy_vote_marker_v1: await errorOf(
            program.methods
              .queueRelinquishExpiredProxyVoteMarkerV1({
                freeTaskId: 3,
                triggerTs,
              })
              .accounts({
                payer: me,
                marker: proxyMarker,
                taskQueue: foreignQueue,
                task: tasks[3],
              })
              .rpc({ skipPreflight: true, commitment: "confirmed" }),
          ),
        };

        expect(refusals).to.deep.eq({
          queue_wallet_claim_v0: "InvalidTaskQueue 6007",
          queue_proxy_vote_v0: "InvalidTaskQueue 6007",
          queue_relinquish_expired_vote_marker_v1: "InvalidTaskQueue 6007",
          queue_relinquish_expired_proxy_vote_marker_v1: "InvalidTaskQueue 6007",
        });
        expect(
          await provider.connection.getMultipleAccountsInfo(tasks),
        ).to.deep.eq([null, null, null, null]);
      });

      // The instruction takes the organization named "Helium" and a proposal in voting whose
      // state controller is a resolution settings account. The organization is a PDA of its
      // name, so the suite makes it once.
      const makeHeliumVoting = async () => {
        const organizationProgram = await initOrganization(provider);
        const stateControllerProgram = await initStateController(provider);
        const name = `resolve-${Math.random().toString(36).substring(2, 12)}`;
        const {
          pubkeys: { resolutionSettings },
        } = await stateControllerProgram.methods
          .initializeResolutionSettingsV0({
            name,
            settings: {
              nodes: [{ offsetFromStartTs: { offset: new anchor.BN(60) } }],
            },
          })
          .rpcAndKeys({ skipPreflight: true });
        const {
          pubkeys: { proposalConfig },
        } = await proposalProgram.methods
          .initializeProposalConfigV0({
            name,
            voteController: me,
            stateController: resolutionSettings!,
            onVoteHook: PublicKey.default,
            authority: me,
          })
          .rpcAndKeys({ skipPreflight: true });
        const {
          pubkeys: { organization: namespace },
        } = await organizationProgram.methods
          .initializeOrganizationV0({
            name: "Helium",
            authority: me,
            defaultProposalConfig: proposalConfig!,
            proposalProgram: proposalProgram.programId,
            uri: "https://example.com",
          })
          .rpcAndKeys({ skipPreflight: true });
        const startVoting = async (proposal: PublicKey) => {
          await stateControllerProgram.methods
            .updateStateV0({
              newState: {
                voting: {
                  startTs: new anchor.BN(await getUnixTimestamp(provider)),
                },
              },
            })
            .accountsPartial({ proposal })
            .rpc({ skipPreflight: true });
        };
        return {
          namespace: namespace!,
          proposalConfig: proposalConfig!,
          startVoting,
        };
      };
      let heliumVoting: ReturnType<typeof makeHeliumVoting> | undefined;
      const initHeliumVoting = () => (heliumVoting ??= makeHeliumVoting());
      const proposalArgs = (name: string) => ({
        maxChoicesPerVoter: 1,
        name,
        uri: "https://example.com",
        choices: [
          { name: "Yes", uri: null },
          { name: "No", uri: null },
        ],
        tags: ["test"],
      });

      it("refuses queue_resolve_proposal_v0 on a non-Helium queue", async () => {
        const foreignQueue = await initForeignQueue([queueAuthority]);
        const task = taskKey(foreignQueue, 0)[0];
        const { namespace, startVoting } = await initHeliumVoting();
        const organizationProgram = await initOrganization(provider);
        const {
          pubkeys: { proposal },
        } = await organizationProgram.methods
          .initializeProposalV0(proposalArgs("resolve-foreign-queue"))
          .accountsPartial({ organization: namespace })
          .rpcAndKeys({ skipPreflight: true });
        await startVoting(proposal!);

        expect(
          await errorOf(
            program.methods
              .queueResolveProposalV0({ freeTaskId: 0 })
              .accountsPartial({
                payer: me,
                namespace,
                proposal,
                taskQueue: foreignQueue,
                task,
              })
              .rpc({ skipPreflight: true, commitment: "confirmed" }),
          ),
        ).to.eq("InvalidTaskQueue 6007");
        expect(await provider.connection.getAccountInfo(task)).to.be.null;
      });

      // Anyone can make a proposal under their own namespace and set its start time. Only the
      // Helium organization's authority can make one under the Helium namespace.
      it("refuses queue_resolve_proposal_v0 for a proposal outside the Helium namespace", async () => {
        const { namespace, proposalConfig, startVoting } =
          await initHeliumVoting();
        const name = `resolve-own-${Math.random().toString(36).substring(2, 12)}`;
        const {
          pubkeys: { proposal },
        } = await proposalProgram.methods
          .initializeProposalV0({
            seed: Buffer.from(name, "utf-8"),
            ...proposalArgs(name),
          })
          .accountsPartial({ proposalConfig })
          .rpcAndKeys({ skipPreflight: true });
        await startVoting(proposal!);
        const queue = await tuktukProgram.account.taskQueueV0.fetch(taskQueue);
        const freeTaskId = nextAvailableTaskIds(
          queue.taskBitmap,
          1,
          false,
          queue.capacity
        )[0];
        const task = taskKey(taskQueue, freeTaskId)[0];

        expect(
          await errorOf(
            program.methods
              .queueResolveProposalV0({ freeTaskId })
              .accountsPartial({
                payer: me,
                namespace,
                proposal,
                taskQueue,
                task,
              })
              .rpc({ skipPreflight: true, commitment: "confirmed" })
          )
        ).to.eq("ProposalNotInNamespace 6017");
        expect(await provider.connection.getAccountInfo(task)).to.be.null;
      });
    });
  });

  // A pyth verification chain advances one step at a time, so the task it hands back carries a
  // fixed spawn budget rather than a caller-chosen one.
  describe("return_pyth_task_v1", () => {
    const taskId = 20;
    let task: PublicKey;
    // Signs the remote transactions of the tasks this suite runs.
    const pythSigner = Keypair.generate();
    let pythPayer: PublicKey;
    let pythPayerSeeds: Buffer[];

    before(async () => {
      const [customWallet] = customSignerKey(taskQueue, [
        Buffer.from("pyth", "utf-8"),
      ]);

      task = taskKey(taskQueue, taskId)[0];
      await tuktukProgram.methods
        .queueTaskV0({
          id: taskId,
          trigger: { now: {} },
          crankReward: null,
          freeTasks: 1,
          transaction: {
            remoteV0: { url: "https://example.com/pyth", signer: customWallet },
          },
          description: "pyth bounds",
        })
        .accountsPartial({ task, taskQueue })
        .rpc({ skipPreflight: true });

      const [payer, bump] = customSignerKey(taskQueue, [
        Buffer.from("pyth-payer", "utf-8"),
      ]);
      pythPayer = payer;
      pythPayerSeeds = [Buffer.from("pyth-payer", "utf-8"), Buffer.from([bump])];
      await sendInstructions(provider, [
        SystemProgram.transfer({
          fromPubkey: me,
          toPubkey: payer,
          lamports: LAMPORTS_PER_SOL,
        }),
      ]);
    });

    async function returnPythTask(freeTasks: number) {
      let code: string | undefined;
      try {
        await program.methods
          .returnPythTaskV1({ index: 0, freeTasks })
          .accountsPartial({ task, taskQueue, payer: me })
          .rpc();
      } catch (e: any) {
        code = e?.error?.errorCode?.code;
        // Anything without an anchor error code is an infra failure, not a program verdict.
        if (!code) throw e;
      }
      return code;
    }

    // Queues a task at `url` whose remote transaction, signed by `pythSigner`, calls
    // return_pyth_task_v1 with `args`, and builds the instructions that run it. The run hands
    // the task it returns the account `returnedTask`.
    const pythRun = async (
      url: string,
      args: { index: number; freeTasks: number }
    ) => {
      const queue = await tuktukProgram.account.taskQueueV0.fetch(taskQueue);
      const [runningId, returnedId] = nextAvailableTaskIds(
        queue.taskBitmap,
        2,
        false,
        queue.capacity
      );
      const running = taskKey(taskQueue, runningId)[0];
      await tuktukProgram.methods
        .queueTaskV0({
          id: runningId,
          trigger: { now: {} },
          crankReward: null,
          freeTasks: 1,
          transaction: { remoteV0: { url, signer: pythSigner.publicKey } },
          description: "pyth step",
        })
        .accountsPartial({ task: running, taskQueue })
        .rpc({ skipPreflight: true, commitment: "confirmed" });
      const instructions = await runTask({
        program: tuktukProgram,
        task: running,
        crankTurner: me,
        nextAvailableTaskIds: [returnedId],
        fetcher: async ({ task, taskQueuedAt }) => {
          const { transaction, remainingAccounts } = compileTransaction(
            [
              await program.methods
                .returnPythTaskV1(args)
                .accountsPartial({ task, taskQueue, payer: pythPayer })
                .instruction(),
            ],
            [pythPayerSeeds]
          );
          const remoteTaskTransaction = await RemoteTaskTransactionV0.serialize(
            tuktukProgram.coder.accounts,
            new RemoteTaskTransactionV0({
              task,
              taskQueuedAt,
              transaction: {
                ...transaction,
                accounts: remainingAccounts.map((acc) => acc.pubkey),
              },
            })
          );
          return {
            remoteTaskTransaction,
            remainingAccounts,
            signature: Buffer.from(
              sign.detached(
                Uint8Array.from(remoteTaskTransaction),
                pythSigner.secretKey
              )
            ),
          };
        },
      });
      return {
        instructions: [
          ComputeBudgetProgram.setComputeUnitLimit({ units: 1400000 }),
          ...instructions,
        ],
        returnedTask: taskKey(taskQueue, returnedId)[0],
      };
    };

    // Simulates the run `pythRun` builds. The simulation returns the program's own log line,
    // which names the error, where a failed send reports only that the transaction failed.
    const simulatePythRun = async (
      url: string,
      args: { index: number; freeTasks: number }
    ) => {
      const { instructions } = await pythRun(url, args);
      const message = new TransactionMessage({
        payerKey: me,
        recentBlockhash: (await provider.connection.getLatestBlockhash())
          .blockhash,
        instructions,
      }).compileToV0Message();
      return provider.connection.simulateTransaction(
        new VersionedTransaction(message),
        { commitment: "confirmed", replaceRecentBlockhash: true }
      );
    };

    it("returns the next step from a running task", async () => {
      const { instructions, returnedTask } = await pythRun(
        "https://example.com/pyth",
        { index: 2, freeTasks: 1 }
      );
      await sendInstructions(provider, instructions);

      const returned = await tuktukProgram.account.taskV0.fetch(returnedTask);
      expect(returned.transaction.remoteV0?.url).to.eq(
        "https://example.com/pyth?i=2"
      );
    });

    it("refuses a task other than the running one", async () => {
      expect(
        await errorOf(
          program.methods
            .returnPythTaskV1({ index: 1, freeTasks: 1 })
            .accountsPartial({ task, taskQueue, payer: me })
            .rpc()
        )
      ).to.eq("InvalidTaskForPyth 6004");
    });

    it("refuses a step that does not move forward", async () => {
      const sim = await simulatePythRun("https://example.com/pyth?i=3", {
        index: 3,
        freeTasks: 1,
      });
      expect(sim.value.err, "a step must come after the running one").to.not.be
        .null;
      expect((sim.value.logs ?? []).join("\n")).to.include("InvalidPythStep");
    });

    // A full price update is at most nine instructions: close the old encoded VAA, create it,
    // initialize it, four writes of a VAA with 19 guardian signatures, verify it, post the price.
    // The service returns one step per instruction after the first, so the highest step today is
    // 8. The cap of 12 leaves room for three more instructions.
    it("returns the last step below the cap", async () => {
      const sim = await simulatePythRun("https://example.com/pyth", {
        index: 11,
        freeTasks: 1,
      });
      expect(sim.value.err, "step 11 is below the cap").to.be.null;
    });

    it("refuses a step at the cap", async () => {
      const sim = await simulatePythRun("https://example.com/pyth", {
        index: 12,
        freeTasks: 1,
      });
      expect(sim.value.err, "a step at the cap must not be returned").to.not.be
        .null;
      expect((sim.value.logs ?? []).join("\n")).to.include("InvalidPythStep");
    });

    it("rejects a free task count above the bound", async () => {
      expect(await returnPythTask(2)).to.eq("TooManyFreeTasks");
    });

    // The pyth service always requeues with a single free task; guard the accept side of the
    // bound so an off-by-one in MAX_FREE_TASKS can't slip past CI.
    it("accepts a free task count at the bound", async () => {
      const { instructions, returnedTask } = await pythRun(
        "https://example.com/pyth",
        { index: 1, freeTasks: 1 }
      );
      await sendInstructions(provider, instructions);

      const returned = await tuktukProgram.account.taskV0.fetch(returnedTask);
      expect(returned.freeTasks).to.eq(1);
    });
  });

  // Start and close dequeue the bot's next task, and tuktuk closes a task only to the rent
  // refund the task itself names. A task that start queued names start's payer; a task that a
  // run returned names the task queue. A rent refund that is no account of the instruction is
  // passed as a writable remaining account.
  describe("delegation claim bot", () => {
    const [queueAuthority] = queueAuthorityKey();

    let vsrProgram: Program<VoterStakeRegistry>;
    let proxyProgram: Program<NftProxy>;
    let hntMint: PublicKey;
    let registrar: PublicKey;
    let subDao: PublicKey;
    let botDao: PublicKey;

    before(async () => {
      vsrProgram = await initVsrProgram(
        provider,
        anchor.workspace.VoterStakeRegistry.programId,
        anchor.workspace.VoterStakeRegistry.idl
      );
      ensureVSRIdl();
      proxyProgram = await initNftProxy(provider);

      hntMint = await createMint(provider, 8, me, me);
      await createAtaAndMint(provider, hntMint, toBN(3000, 8));
      ({ registrar } = await initVsr(
        vsrProgram,
        proxyProgram,
        provider,
        me,
        hntMint,
        daoKey(hntMint)[0]
      ));
      // A delegation records the registrar's current epoch as its last claimed epoch, and the
      // bot's first task is due once the epoch after that one has ended. Three days back makes
      // that task due at once, so a test can run it.
      await vsrProgram.methods
        .setTimeOffsetV0(new anchor.BN(-3 * 60 * 60 * 24))
        .accountsPartial({ registrar })
        .rpc({ skipPreflight: true });
      ({ dao: botDao } = await initTestDao(
        hsdProgram,
        provider,
        100,
        me,
        undefined,
        hntMint,
        registrar
      ));
      ({ subDao } = await initTestSubdao({
        hsdProgram,
        provider,
        authority: me,
        dao: botDao,
        registrar,
      }));
      // start_delegation_claim_bot_v1 reads the epoch tracker of the position's DAO. The wallet
      // is its authority.
      await program.methods
        .initEpochTracker()
        .accounts({ payer: me, dao: botDao, authority: me, taskQueue })
        .rpc({ skipPreflight: true });

      // An earlier suite of this file may have added the queue authority already.
      const taskQueueAuthority = taskQueueAuthorityKey(
        taskQueue,
        queueAuthority
      )[0];
      if (!(await provider.connection.getAccountInfo(taskQueueAuthority))) {
        await tuktukProgram.methods
          .addQueueAuthorityV0()
          .accounts({ payer: me, queueAuthority, taskQueue })
          .rpc();
      }
      // A run pays the task return account from the queue's "helium" signer, and the rent of
      // the tasks it returns from the task queue.
      await sendInstructions(provider, [
        SystemProgram.transfer({
          fromPubkey: me,
          toPubkey: customSignerKey(taskQueue, [
            Buffer.from("helium", "utf-8"),
          ])[0],
          lamports: LAMPORTS_PER_SOL,
        }),
        SystemProgram.transfer({
          fromPubkey: me,
          toPubkey: taskQueue,
          lamports: LAMPORTS_PER_SOL,
        }),
      ]);
    });

    const lamportsOf = (account: PublicKey) =>
      provider.connection.getBalance(account, "confirmed");

    // What tuktuk leaves in a task: the rent exemption for its data, and its crank reward.
    const lamportsHeldBy = async (task: PublicKey) => {
      const { data } = (await provider.connection.getAccountInfo(
        task,
        "confirmed"
      ))!;
      const { crankReward } = tuktukProgram.coder.accounts.decode(
        "taskV0",
        data
      );
      return (
        (await provider.connection.getMinimumBalanceForRentExemption(
          data.length
        )) + Number(crankReward.toString())
      );
    };

    const fundedKeypair = async () => {
      const keypair = Keypair.generate();
      await sendInstructions(provider, [
        SystemProgram.transfer({
          fromPubkey: me,
          toPubkey: keypair.publicKey,
          lamports: LAMPORTS_PER_SOL,
        }),
      ]);
      return keypair;
    };

    type Bot = {
      delegationClaimBot: PublicKey;
      delegatedPosition: PublicKey;
      position: PublicKey;
      mint: PublicKey;
    };

    const rentRefundMeta = (
      pubkey: PublicKey,
      isWritable = true
    ): AccountMeta => ({ pubkey, isWritable, isSigner: false });

    /** The accounts of start that follow the holder of the position token. */
    const holderAccounts = ({ mint }: Bot, holder: PublicKey) => ({
      positionAuthority: holder,
      positionTokenAccount: getAssociatedTokenAddressSync(mint, holder),
      delegatorAta: getAssociatedTokenAddressSync(hntMint, holder),
    });

    /**
     * start_delegation_claim_bot_v1 on the next free task id, with `payer` paying for the new
     * task, or the wallet without one. The wallet of `sender` pays the transaction fee. With
     * `version` "v2", it sends start_delegation_claim_bot_v2 with the same accounts and the epoch
     * tracker of the DAO.
     */
    const start = async (
      { delegationClaimBot, delegatedPosition, mint }: Bot,
      payer: Keypair | null,
      remainingAccounts: AccountMeta[] = [],
      overrides: Partial<
        Record<
          | "subDao"
          | "positionAuthority"
          | "mint"
          | "positionTokenAccount"
          | "delegatorAta",
          PublicKey
        >
      > = {},
      sender: Program<HplCrons> = program,
      version: "v1" | "v2" = "v1"
    ) => {
      const { taskBitmap, capacity } =
        await tuktukProgram.account.taskQueueV0.fetch(taskQueue);
      const [taskId] = nextAvailableTaskIds(taskBitmap, 1, false, capacity);
      const task = taskKey(taskQueue, taskId)[0];
      const { nextTask } = await program.account.delegationClaimBotV0.fetch(
        delegationClaimBot
      );
      const accounts = {
        payer: payer?.publicKey ?? me,
        queueAuthority,
        delegationClaimBot,
        taskQueue,
        taskQueueAuthority: taskQueueAuthorityKey(
          taskQueue,
          queueAuthority
        )[0],
        task,
        delegatedPosition,
        subDao,
        dao: botDao,
        hntMint,
        positionAuthority: me,
        mint,
        positionTokenAccount: getAssociatedTokenAddressSync(mint, me),
        delegatorAta: getAssociatedTokenAddressSync(hntMint, me),
        nextTask: nextTask.equals(PublicKey.default) ? task : nextTask,
        rentRefund: me,
        ...overrides,
      };
      const method =
        version === "v1"
          ? sender.methods
              .startDelegationClaimBotV1({ taskId })
              .accountsPartial(accounts)
          : sender.methods.startDelegationClaimBotV2({ taskId }).accountsPartial({
              common: accounts,
              epochTracker: epochTrackerKey(botDao)[0],
            });
      await method
        .remainingAccounts(remainingAccounts)
        // The instruction derives four addresses, so its compute cost moves with their bumps.
        .preInstructions([
          ComputeBudgetProgram.setComputeUnitLimit({ units: 400000 }),
        ])
        .signers(payer ? [payer] : [])
        .rpc({ skipPreflight: true, commitment: "confirmed" });
      return task;
    };

    const close = (
      { delegationClaimBot, delegatedPosition, position, mint }: Bot,
      nextTask: PublicKey,
      remainingAccounts: AccountMeta[] = []
    ) =>
      program.methods
        .closeDelegationClaimBotV0()
        .accountsPartial({
          rentRefund: me,
          delegationClaimBot,
          taskQueue,
          delegatedPosition,
          position,
          positionAuthority: me,
          mint,
          positionTokenAccount: getAssociatedTokenAddressSync(mint, me),
          nextTask,
          taskQueueAuthority: taskQueueAuthorityKey(
            taskQueue,
            queueAuthority
          )[0],
          queueAuthority,
        })
        .remainingAccounts(remainingAccounts)
        .rpc({ skipPreflight: true, commitment: "confirmed" });

    /** Sets the registrar clock `days` days behind the validator clock. */
    const setDaysBack = (days: number) =>
      vsrProgram.methods
        .setTimeOffsetV0(new anchor.BN(-days * 60 * 60 * 24))
        .accountsPartial({ registrar })
        .rpc({ skipPreflight: true });

    /**
     * A delegated position that `holder` holds, or the wallet without one, with a claim bot that
     * has not started. The position delegates `daysBack` days behind the validator clock, so its
     * last claimed epoch is that many epochs back.
     */
    const unstartedBot = async (
      holder?: Keypair,
      daysBack = 3
    ): Promise<Bot> => {
      const authority = holder?.publicKey ?? me;
      const signers = holder ? [holder] : [];
      if (holder) {
        await createAtaAndTransfer(
          provider,
          hntMint,
          toBN(100, 8),
          me,
          authority
        );
      }
      const { position } = await createPosition(
        vsrProgram,
        provider,
        registrar,
        hntMint,
        { lockupPeriods: 183, lockupAmount: 100 },
        holder
      );
      const { mint } = await vsrProgram.account.positionV0.fetch(position);
      await setDaysBack(daysBack);
      try {
        await hsdProgram.methods
          .delegateV0()
          .accountsPartial({ position, subDao, positionAuthority: authority })
          .signers(signers)
          .rpc({ skipPreflight: true });
      } finally {
        await setDaysBack(3);
      }
      const delegatedPosition = delegatedPositionKey(position)[0];
      const delegationClaimBot = delegationClaimBotKey(
        taskQueue,
        delegatedPosition
      )[0];
      await program.methods
        .initDelegationClaimBotV0()
        .accountsPartial({
          payer: me,
          delegationClaimBot,
          taskQueue,
          delegatedPosition,
          position,
          positionAuthority: authority,
          mint,
          positionTokenAccount: getAssociatedTokenAddressSync(mint, authority),
        })
        .signers(signers)
        .rpc({ skipPreflight: true });
      return { delegationClaimBot, delegatedPosition, position, mint };
    };

    /** The program with `wallet` as the fee payer, so the wallet of the suite does not sign. */
    const programOf = (wallet: Keypair) =>
      initHplCrons(
        new anchor.AnchorProvider(
          provider.connection,
          new anchor.Wallet(wallet),
          provider.opts
        ),
        program.programId,
        program.idl
      );

    /** A delegated position with a claim bot that `payer` started, so its task refunds to `payer`. */
    const startedBot = async () => {
      const bot = await unstartedBot();
      const payer = await fundedKeypair();
      const task = await start(bot, payer);
      const taskAcc = await tuktukProgram.account.taskV0.fetch(task);
      expect(taskAcc.rentRefund.toBase58()).to.equal(
        payer.publicKey.toBase58()
      );
      return { bot, payer, task };
    };

    /** Runs the bot's task, which leaves the bot on a task that the run returned. */
    const returnedTask = async ({ delegationClaimBot }: Bot, task: PublicKey) => {
      await sendInstructions(provider, [
        ComputeBudgetProgram.setComputeUnitLimit({ units: 1400000 }),
        ...(await runTask({
          program: tuktukProgram,
          task,
          crankTurner: me,
        })),
      ]);
      const { nextTask } = await program.account.delegationClaimBotV0.fetch(
        delegationClaimBot
      );
      expect(nextTask.toBase58()).to.not.equal(task.toBase58());
      const nextTaskAcc = await tuktukProgram.account.taskV0.fetch(nextTask);
      expect(nextTaskAcc.rentRefund.toBase58()).to.equal(taskQueue.toBase58());
      // A task that a run queues names the bot.
      expect(
        nextTaskAcc.transaction.compiledV0![0].accounts.map((a) => a.toBase58())
      ).to.include(delegationClaimBot.toBase58());
      return nextTask;
    };

    /**
     * Queues a memo task at the address the bot records. The transaction of that task does not name
     * the bot. Returns the task's lamports.
     */
    const memoTaskAt = async ({ delegationClaimBot }: Bot, task: PublicKey) => {
      const own = await tuktukProgram.account.taskV0.fetch(task);
      // The task that start queued names the bot.
      expect(
        own.transaction.compiledV0![0].accounts.map((a) => a.toBase58())
      ).to.include(delegationClaimBot.toBase58());
      await tuktukProgram.methods
        .dequeueTaskV0()
        .accountsPartial({ task, taskQueue, rentRefund: own.rentRefund })
        .rpc({ skipPreflight: true, commitment: "confirmed" });
      const { transaction, remainingAccounts } = compileTransaction(
        [createMemoInstruction("memo", [])],
        []
      );
      await tuktukProgram.methods
        .queueTaskV0({
          id: own.id,
          trigger: { now: {} },
          crankReward: null,
          freeTasks: 0,
          transaction: { compiledV0: [transaction] },
          description: "memo",
        })
        .accountsPartial({ task, taskQueue })
        .remainingAccounts(remainingAccounts)
        .rpc({ skipPreflight: true, commitment: "confirmed" });
      return lamportsHeldBy(task);
    };

    it("refuses init_epoch_tracker and init_delegation_claim_bot_v0 on a non-Helium queue", async () => {
      const foreignQueue = await initForeignQueue([]);
      const { dao: untrackedDao } = await initTestDao(
        hsdProgram,
        provider,
        100,
        me
      );
      const { position } = await createPosition(
        vsrProgram,
        provider,
        registrar,
        hntMint,
        { lockupPeriods: 183, lockupAmount: 100 }
      );
      const { mint } = await vsrProgram.account.positionV0.fetch(position);
      await hsdProgram.methods
        .delegateV0()
        .accountsPartial({ position, subDao, positionAuthority: me })
        .rpc({ skipPreflight: true });
      const delegatedPosition = delegatedPositionKey(position)[0];

      const refusals = {
        init_epoch_tracker: await errorOf(
          program.methods
            .initEpochTracker()
            .accounts({
              payer: me,
              dao: untrackedDao,
              authority: me,
              taskQueue: foreignQueue,
            })
            .rpc({ skipPreflight: true, commitment: "confirmed" })
        ),
        init_delegation_claim_bot_v0: await errorOf(
          program.methods
            .initDelegationClaimBotV0()
            .accountsPartial({
              payer: me,
              delegationClaimBot: delegationClaimBotKey(
                foreignQueue,
                delegatedPosition
              )[0],
              taskQueue: foreignQueue,
              delegatedPosition,
              position,
              positionAuthority: me,
              mint,
              positionTokenAccount: getAssociatedTokenAddressSync(mint, me),
            })
            .rpc({ skipPreflight: true, commitment: "confirmed" })
        ),
      };

      expect(refusals).to.deep.eq({
        init_epoch_tracker: "InvalidTaskQueue 6007",
        init_delegation_claim_bot_v0: "InvalidTaskQueue 6007",
      });
    });

    // A bot stores its task queue, and only the Helium task queue takes a new bot. So the bot
    // refuses a different queue before the instruction examines the queue itself.
    it("refuses start_delegation_claim_bot_v0, v1 and v2 on a non-Helium queue", async () => {
      const foreignQueue = await initForeignQueue([queueAuthority]);
      const {
        bot: { delegationClaimBot, delegatedPosition, mint },
        task: nextTask,
      } = await startedBot();
      const task = taskKey(foreignQueue, 0)[0];
      const accounts = {
        payer: me,
        queueAuthority,
        delegationClaimBot,
        taskQueue: foreignQueue,
        taskQueueAuthority: taskQueueAuthorityKey(
          foreignQueue,
          queueAuthority
        )[0],
        task,
        delegatedPosition,
        subDao,
        dao: botDao,
        hntMint,
        positionAuthority: me,
        mint,
        positionTokenAccount: getAssociatedTokenAddressSync(mint, me),
        delegatorAta: getAssociatedTokenAddressSync(hntMint, me),
      };

      const refusals = {
        start_delegation_claim_bot_v0: await errorOf(
          program.methods
            .startDelegationClaimBotV0({ taskId: 0 })
            .accountsPartial(accounts)
            .rpc({ skipPreflight: true, commitment: "confirmed" })
        ),
        start_delegation_claim_bot_v1: await errorOf(
          program.methods
            .startDelegationClaimBotV1({ taskId: 0 })
            .accountsPartial({ ...accounts, nextTask, rentRefund: me })
            .rpc({ skipPreflight: true, commitment: "confirmed" })
        ),
        start_delegation_claim_bot_v2: await errorOf(
          program.methods
            .startDelegationClaimBotV2({ taskId: 0 })
            .accountsPartial({
              common: { ...accounts, nextTask, rentRefund: me },
              epochTracker: epochTrackerKey(botDao)[0],
            })
            .rpc({ skipPreflight: true, commitment: "confirmed" })
        ),
      };

      expect(refusals).to.deep.eq({
        start_delegation_claim_bot_v0: "ConstraintHasOne 2001",
        start_delegation_claim_bot_v1: "ConstraintHasOne 2001",
        start_delegation_claim_bot_v2: "ConstraintHasOne 2001",
      });
      expect(await provider.connection.getAccountInfo(task)).to.be.null;
    });

    // The clients find the remaining account with this helper.
    it("gives the rent refund a task names as a writable remaining account, and none with no task", async () => {
      const { bot, payer, task } = await startedBot();
      const resolve = async (key: PublicKey) =>
        (await taskRentRefund(tuktukProgram, key)).map((meta) => ({
          ...meta,
          pubkey: meta.pubkey.toBase58(),
        }));
      const writable = (pubkey: PublicKey) => [
        { pubkey: pubkey.toBase58(), isWritable: true, isSigner: false },
      ];

      expect(await resolve(task)).to.deep.equal(writable(payer.publicKey));
      const returned = await returnedTask(bot, task);
      expect(await resolve(returned)).to.deep.equal(writable(taskQueue));
      // The run closed the task. The run can queue the returned task on the freed id of the
      // task, so check the task only when its address differs. A bot that never started stores
      // the default key.
      if (!returned.equals(task)) {
        expect(await resolve(task)).to.deep.equal([]);
      }
      expect(await resolve(PublicKey.default)).to.deep.equal([]);
    });

    describe("start_delegation_claim_bot_v1", () => {
      it("refunds the replaced task to the payer with no remaining account", async () => {
        const { bot, payer, task } = await startedBot();

        const newTask = await start(bot, payer);

        expect(
          await provider.connection.getAccountInfo(task, "confirmed")
        ).to.equal(null);
        const { nextTask } = await program.account.delegationClaimBotV0.fetch(
          bot.delegationClaimBot
        );
        expect(nextTask.toBase58()).to.equal(newTask.toBase58());
      });

      it("fails when the rent refund of the replaced task is not passed", async () => {
        const { bot, task } = await startedBot();

        expect(await errorOf(start(bot, await fundedKeypair()))).to.eq(
          "RentRefundAccountMissing 6008"
        );
        const { nextTask } = await program.account.delegationClaimBotV0.fetch(
          bot.delegationClaimBot
        );
        expect(nextTask.toBase58()).to.equal(task.toBase58());
      });

      it("fails when the rent refund of the replaced task is a read-only remaining account", async () => {
        const { bot, payer, task } = await startedBot();

        expect(
          await errorOf(
            start(bot, await fundedKeypair(), [
              rentRefundMeta(payer.publicKey, false),
            ])
          )
        ).to.eq("RentRefundAccountNotWritable 6009");
        const { nextTask } = await program.account.delegationClaimBotV0.fetch(
          bot.delegationClaimBot
        );
        expect(nextTask.toBase58()).to.equal(task.toBase58());
      });

      it("refunds the replaced task to a writable remaining account", async () => {
        const { bot, payer, task } = await startedBot();
        const newPayer = await fundedKeypair();
        const taskLamports = await lamportsHeldBy(task);
        expect(await lamportsOf(task)).to.equal(taskLamports);
        const before = await lamportsOf(payer.publicKey);

        const newTask = await start(bot, newPayer, [rentRefundMeta(payer.publicKey)]);

        expect(
          await provider.connection.getAccountInfo(task, "confirmed")
        ).to.equal(null);
        expect(await lamportsOf(payer.publicKey)).to.equal(
          before + taskLamports
        );
        const { nextTask } = await program.account.delegationClaimBotV0.fetch(
          bot.delegationClaimBot
        );
        expect(nextTask.toBase58()).to.equal(newTask.toBase58());
      });

      it("refunds a task that a run returned to the task queue", async () => {
        const { bot, task } = await startedBot();
        const returned = await returnedTask(bot, task);
        const newPayer = await fundedKeypair();
        const taskLamports = await lamportsHeldBy(returned);
        expect(await lamportsOf(returned)).to.equal(taskLamports);
        const before = await lamportsOf(taskQueue);

        const newTask = await start(bot, newPayer);

        expect(
          await provider.connection.getAccountInfo(returned, "confirmed")
        ).to.equal(null);
        expect(await lamportsOf(taskQueue)).to.equal(before + taskLamports);
        const { nextTask } = await program.account.delegationClaimBotV0.fetch(
          bot.delegationClaimBot
        );
        expect(nextTask.toBase58()).to.equal(newTask.toBase58());
      });

      it("leaves a task whose transaction does not name the bot queued", async () => {
        const { bot, task } = await startedBot();
        const taskLamports = await memoTaskAt(bot, task);

        const newTask = await start(bot, await fundedKeypair());

        expect(await lamportsOf(task)).to.equal(taskLamports);
        const { nextTask } = await program.account.delegationClaimBotV0.fetch(
          bot.delegationClaimBot
        );
        expect(nextTask.toBase58()).to.equal(newTask.toBase58());
      });

      it("refuses a restart signed by neither the owner nor the tracker authority", async () => {
        const owner = await fundedKeypair();
        const bot = await unstartedBot(owner);
        const holder = holderAccounts(bot, owner.publicKey);
        // The owner pays for the task, so the owner signs.
        const task = await start(bot, owner, [], holder);
        const stranger = await fundedKeypair();
        const restart = async (version: "v1" | "v2") =>
          errorOf(
            start(
              bot,
              stranger,
              [rentRefundMeta(owner.publicKey)],
              holder,
              await programOf(stranger),
              version
            )
          );

        expect({ v1: await restart("v1"), v2: await restart("v2") }).to.deep.equal({
          v1: "Unauthorized 6014",
          v2: "Unauthorized 6014",
        });

        const { nextTask } = await program.account.delegationClaimBotV0.fetch(
          bot.delegationClaimBot
        );
        expect(nextTask.toBase58()).to.equal(task.toBase58());
      });

      // v1 keeps the account list that ends before the epoch tracker, so it takes only the owner.
      it("refuses a start that the owner did not sign, even from the tracker authority", async () => {
        const owner = await fundedKeypair();
        const bot = await unstartedBot(owner);

        // The wallet pays and is the authority of the epoch tracker. The owner does not sign.
        expect(
          await errorOf(start(bot, null, [], holderAccounts(bot, owner.publicKey)))
        ).to.equal("Unauthorized 6014");
      });

      it("does not lower last_claimed_epoch on restart", async () => {
        const { bot, task } = await startedBot();
        await returnedTask(bot, task);
        const { lastClaimedEpoch: positionEpoch } =
          await hsdProgram.account.delegatedPositionV0.fetch(
            bot.delegatedPosition
          );
        // The run queued the claim of the epoch after the position's last claim.
        const queuedEpoch = positionEpoch.toNumber() + 1;
        const { lastClaimedEpoch: before } =
          await program.account.delegationClaimBotV0.fetch(
            bot.delegationClaimBot
          );
        expect(before.toNumber()).to.equal(queuedEpoch);

        await start(bot, await fundedKeypair());

        const { lastClaimedEpoch: after } =
          await program.account.delegationClaimBotV0.fetch(
            bot.delegationClaimBot
          );
        expect(after.toNumber()).to.equal(queuedEpoch);
      });

      // start accepts the mint and the sub-DAO that the delegated position stores, and the holder
      // of the position token.
      describe("account constraints", () => {
        /** The anchor error code of a start with `overrides`. */
        const startRejection = async (
          overrides: Parameters<typeof start>[3]
        ) => {
          const { bot, payer, task } = await startedBot();
          let code: string | undefined;
          try {
            await start(
              bot,
              await fundedKeypair(),
              [rentRefundMeta(payer.publicKey)],
              overrides
            );
          } catch (e: any) {
            code = e?.error?.errorCode?.code;
            // Anything without an anchor error code is an infra failure, not a program verdict.
            if (!code) throw e;
          }
          const { nextTask } = await program.account.delegationClaimBotV0.fetch(
            bot.delegationClaimBot
          );
          expect(nextTask.toBase58()).to.equal(task.toBase58());
          return code;
        };

        it("requires the mint the delegated position stores", async () => {
          const { mint } = (await startedBot()).bot;

          expect(
            await startRejection({
              mint,
              positionTokenAccount: getAssociatedTokenAddressSync(mint, me),
            })
          ).to.eq("ConstraintHasOne");
        });

        it("requires a position token account of the position's mint", async () => {
          const { mint } = (await startedBot()).bot;

          expect(
            await startRejection({
              positionTokenAccount: getAssociatedTokenAddressSync(mint, me),
            })
          ).to.eq("ConstraintTokenMint");
        });

        it("requires the position authority to hold the position token", async () => {
          expect(
            await startRejection({
              positionAuthority: Keypair.generate().publicKey,
            })
          ).to.eq("ConstraintTokenOwner");
        });

        it("requires the sub-DAO the delegated position stores", async () => {
          const { subDao: otherSubDao } = await initTestSubdao({
            hsdProgram,
            provider,
            authority: me,
            dao: botDao,
            registrar,
          });

          expect(await startRejection({ subDao: otherSubDao })).to.eq(
            "ConstraintHasOne"
          );
        });
      });
    });

    describe("start_delegation_claim_bot_v2", () => {
      it("lets the tracker authority restart a bot with no live task", async () => {
        const owner = await fundedKeypair();
        const bot = await unstartedBot(owner);

        // The wallet pays and is the authority of the epoch tracker. The owner does not sign.
        const task = await start(
          bot,
          null,
          [],
          holderAccounts(bot, owner.publicKey),
          program,
          "v2"
        );

        const { nextTask } = await program.account.delegationClaimBotV0.fetch(
          bot.delegationClaimBot
        );
        expect(nextTask.toBase58()).to.equal(task.toBase58());
      });

      it("refuses an admin restart while a future task is queued", async () => {
        const owner = await fundedKeypair();
        // The first claim of a position delegated this epoch waits for the end of the next epoch.
        const bot = await unstartedBot(owner, 0);
        const holder = holderAccounts(bot, owner.publicKey);
        const task = await start(bot, null, [], holder, program, "v2");
        const { trigger } = await tuktukProgram.account.taskV0.fetch(task);
        // The refusal covers only a task whose trigger is still ahead of the clock.
        expect(trigger.timestamp![0].toNumber()).to.be.greaterThan(
          Date.now() / 1000
        );

        expect(
          await errorOf(start(bot, null, [], holder, program, "v2"))
        ).to.equal("TaskAlreadyQueued 6015");

        const { nextTask } = await program.account.delegationClaimBotV0.fetch(
          bot.delegationClaimBot
        );
        expect(nextTask.toBase58()).to.equal(task.toBase58());
      });

      it("refunds the replaced task to a writable remaining account for the owner", async () => {
        const { bot, payer, task } = await startedBot();
        const taskLamports = await lamportsHeldBy(task);
        const before = await lamportsOf(payer.publicKey);

        // The wallet owns the position and signs.
        const newTask = await start(
          bot,
          await fundedKeypair(),
          [rentRefundMeta(payer.publicKey)],
          {},
          program,
          "v2"
        );

        expect(
          await provider.connection.getAccountInfo(task, "confirmed")
        ).to.equal(null);
        expect(await lamportsOf(payer.publicKey)).to.equal(
          before + taskLamports
        );
        const { nextTask } = await program.account.delegationClaimBotV0.fetch(
          bot.delegationClaimBot
        );
        expect(nextTask.toBase58()).to.equal(newTask.toBase58());
      });
    });

    describe("close_delegation_claim_bot_v0", () => {
      it("refunds a task the rent refund queued with no remaining account", async () => {
        const { bot, payer } = await startedBot();
        const task = await start(bot, null, [rentRefundMeta(payer.publicKey)]);
        const { rentRefund } = await tuktukProgram.account.taskV0.fetch(task);
        expect(rentRefund.toBase58()).to.equal(me.toBase58());

        await close(bot, task);

        expect(
          await provider.connection.getAccountInfo(task, "confirmed")
        ).to.equal(null);
        expect(
          await program.account.delegationClaimBotV0.fetchNullable(
            bot.delegationClaimBot
          )
        ).to.equal(null);
      });

      it("fails when the rent refund of the bot's task is not passed", async () => {
        const { bot, task } = await startedBot();

        expect(await errorOf(close(bot, task))).to.eq(
          "RentRefundAccountMissing 6008"
        );
        expect(
          await program.account.delegationClaimBotV0.fetchNullable(
            bot.delegationClaimBot
          )
        ).to.not.equal(null);
      });

      it("fails when the rent refund of the bot's task is a read-only remaining account", async () => {
        const { bot, payer, task } = await startedBot();

        expect(
          await errorOf(
            close(bot, task, [rentRefundMeta(payer.publicKey, false)])
          )
        ).to.eq("RentRefundAccountNotWritable 6009");
        expect(
          await program.account.delegationClaimBotV0.fetchNullable(
            bot.delegationClaimBot
          )
        ).to.not.equal(null);
      });

      it("refunds the bot's task to a writable remaining account", async () => {
        const { bot, payer, task } = await startedBot();
        const taskLamports = await lamportsHeldBy(task);
        expect(await lamportsOf(task)).to.equal(taskLamports);
        const before = await lamportsOf(payer.publicKey);

        await close(bot, task, [rentRefundMeta(payer.publicKey)]);

        expect(
          await provider.connection.getAccountInfo(task, "confirmed")
        ).to.equal(null);
        expect(await lamportsOf(payer.publicKey)).to.equal(
          before + taskLamports
        );
        expect(
          await program.account.delegationClaimBotV0.fetchNullable(
            bot.delegationClaimBot
          )
        ).to.equal(null);
      });

      it("refunds a task that a run returned to the task queue", async () => {
        const { bot, task } = await startedBot();
        const returned = await returnedTask(bot, task);
        const taskLamports = await lamportsHeldBy(returned);
        expect(await lamportsOf(returned)).to.equal(taskLamports);
        const before = await lamportsOf(taskQueue);

        await close(bot, returned);

        expect(
          await provider.connection.getAccountInfo(returned, "confirmed")
        ).to.equal(null);
        expect(await lamportsOf(taskQueue)).to.equal(before + taskLamports);
        expect(
          await program.account.delegationClaimBotV0.fetchNullable(
            bot.delegationClaimBot
          )
        ).to.equal(null);
      });

      it("leaves a task whose transaction does not name the bot queued", async () => {
        const { bot, task } = await startedBot();
        const taskLamports = await memoTaskAt(bot, task);

        await close(bot, task);

        expect(await lamportsOf(task)).to.equal(taskLamports);
        expect(
          await program.account.delegationClaimBotV0.fetchNullable(
            bot.delegationClaimBot
          )
        ).to.equal(null);
      });
    });

    describe("queue_delegation_claim_v0", () => {
      /** The number of queued claim tasks of the bot's position for `epoch`. */
      const claimTaskCount = async (
        { delegatedPosition }: Bot,
        epoch: number
      ) =>
        (await tuktukProgram.account.taskV0.all()).filter(
          ({ account }) =>
            account.taskQueue.equals(taskQueue) &&
            account.description === `delegation epoch ${epoch}` &&
            account.transaction.compiledV0?.[0].accounts.some((a) =>
              a.equals(delegatedPosition)
            )
        ).length;

      it("queues one claim task per epoch", async () => {
        // A position delegated two epochs back. Its first run queues the claim of the last epoch
        // that ended.
        const bot = await unstartedBot(undefined, 2);
        const task = await start(bot, await fundedKeypair());
        const { lastClaimedEpoch } =
          await hsdProgram.account.delegatedPositionV0.fetch(
            bot.delegatedPosition
          );
        const epoch = lastClaimedEpoch.toNumber() + 1;
        await returnedTask(bot, task);
        expect(await claimTaskCount(bot, epoch)).to.equal(1);

        const restarted = await start(bot, await fundedKeypair());
        await returnedTask(bot, restarted);

        expect(await claimTaskCount(bot, epoch)).to.equal(1);
      });

      it("queues the claim again in the gap arm", async () => {
        // A position delegated three epochs back. Its first run queues the claim of the next
        // epoch and its next run at once. No claim lands here, so that next run finds the same
        // epoch still unclaimed, one epoch behind the epoch it expected.
        const bot = await unstartedBot();
        const task = await start(bot, await fundedKeypair());
        const { lastClaimedEpoch } =
          await hsdProgram.account.delegatedPositionV0.fetch(
            bot.delegatedPosition
          );
        const epoch = lastClaimedEpoch.toNumber() + 1;
        const gapRun = await returnedTask(bot, task);
        expect(await claimTaskCount(bot, epoch)).to.equal(1);
        const { lastClaimedEpoch: botEpoch } =
          await program.account.delegationClaimBotV0.fetch(
            bot.delegationClaimBot
          );
        expect(botEpoch.toNumber()).to.equal(epoch);

        const heliumSigner = customSignerKey(taskQueue, [
          Buffer.from("helium", "utf-8"),
        ])[0];
        const signerLamports = await lamportsOf(heliumSigner);
        const runTs = Number(await getUnixTimestamp(provider));
        const nextBoundary =
          (Math.floor(runTs / EPOCH_LENGTH) + 1) * EPOCH_LENGTH;
        const afterGapRun = await returnedTask(bot, gapRun);

        // The gap run leaves the bot on the epoch it has queued, and queues its claim again.
        const { lastClaimedEpoch: botEpochAfter } =
          await program.account.delegationClaimBotV0.fetch(
            bot.delegationClaimBot
          );
        expect(botEpochAfter.toNumber()).to.equal(epoch);
        expect(await claimTaskCount(bot, epoch)).to.equal(2);
        const { trigger } = await tuktukProgram.account.taskV0.fetch(
          afterGapRun
        );
        // A gap run more than 15 minutes before the next boundary reschedules before it.
        if (runTs < nextBoundary - 15 * 60) {
          expect(trigger.timestamp![0].toNumber()).to.be.lessThan(nextBoundary);
        } else {
          expect(trigger.timestamp![0].toNumber()).to.be.at.least(nextBoundary);
        }
        // The run returned two tasks (reschedule and claim), so it paid two minimum crank
        // rewards. The suite's queue sets that reward to 1 lamport.
        expect(signerLamports - (await lamportsOf(heliumSigner))).to.equal(2);
      });

      // claim_rewards_v1 writes the dao epoch info. A compiled task fixes the writable flag of
      // each account when the run queues it.
      it("queues the claim with a writable dao epoch info", async () => {
        const { bot, task } = await startedBot();
        const { taskBitmap, capacity } =
          await tuktukProgram.account.taskQueueV0.fetch(taskQueue);
        // The run queues its next run on the first free task id and the claim on the second.
        const freeTaskIds = nextAvailableTaskIds(taskBitmap, 2, false, capacity);
        await sendInstructions(provider, [
          ComputeBudgetProgram.setComputeUnitLimit({ units: 1400000 }),
          ...(await runTask({
            program: tuktukProgram,
            task,
            crankTurner: me,
            nextAvailableTaskIds: freeTaskIds,
          })),
        ]);

        // The run records the epoch of the claim it queued on the bot.
        const { lastClaimedEpoch } =
          await program.account.delegationClaimBotV0.fetch(
            bot.delegationClaimBot
          );
        const daoEpochInfo = daoEpochInfoKey(
          botDao,
          lastClaimedEpoch.mul(new anchor.BN(EPOCH_LENGTH))
        )[0];
        const claimTask = await tuktukProgram.account.taskV0.fetch(
          taskKey(taskQueue, freeTaskIds[1])[0]
        );
        // A compiled transaction lists its accounts as writable signers, read-only signers,
        // writable accounts, then read-only accounts.
        const { numRwSigners, numRoSigners, numRw, accounts } =
          claimTask.transaction.compiledV0![0];
        const firstWritable = numRwSigners + numRoSigners;
        expect(
          accounts.findIndex((account) => account.equals(daoEpochInfo))
        ).to.be.within(firstWritable, firstWritable + numRw - 1);
      });
    });
  });

  describe("requeue_entity_claim_cron_v1", () => {
    let queueAuthority: PublicKey;

    before(async () => {
      [queueAuthority] = queueAuthorityKey(anchor.workspace.HplCrons.programId);
      // An earlier suite of this file may have added the queue authority already.
      const taskQueueAuthority = taskQueueAuthorityKey(
        taskQueue,
        queueAuthority
      )[0];
      if (!(await provider.connection.getAccountInfo(taskQueueAuthority))) {
        await tuktukProgram.methods
          .addQueueAuthorityV0()
          .accounts({ payer: me, queueAuthority, taskQueue })
          .rpc();
      }
    });

    const firstFreeTask = async (queue: PublicKey) => {
      const { taskBitmap, capacity } =
        await tuktukProgram.account.taskQueueV0.fetch(queue);
      return taskKey(
        queue,
        nextAvailableTaskIds(taskBitmap, 1, false, capacity)[0]
      )[0];
    };

    // The localnet has no IDL account for the cron program, so this reads the two CronJobV0
    // fields that a requeue writes from the account data.
    const cronJobState = async (cronJob: PublicKey) => {
      const { data } = (await provider.connection.getAccountInfo(cronJob))!;
      // discriminator, id, user_cron_jobs, task_queue, authority,
      // free_tasks_per_transaction, num_tasks_per_queue_call
      let offset = 8 + 4 + 32 * 3 + 1 + 1;
      // schedule, name
      for (let i = 0; i < 2; i++) offset += 4 + data.readUInt32LE(offset);
      // current_exec_ts, current_transaction_id, num_transactions, next_transaction_id
      offset += 8 + 4 * 3;
      return {
        removedFromQueue: data[offset] === 1,
        // bump_seed is the byte between the two fields.
        nextScheduleTask: new PublicKey(
          data.subarray(offset + 2, offset + 34)
        ).toBase58(),
      };
    };

    // Starts an entity claim cron for a new wallet and runs its schedule task. The cron job
    // holds only its own rent, so it cannot pay the crank reward and it stands down.
    const stoodDownCron = async () => {
      const user = Keypair.generate();
      const authority = entityCronAuthorityKey(user.publicKey)[0];
      const cronJob = cronJobKey(authority, 0)[0];
      const cronJobNameMapping = cronJobNameMappingKey(
        authority,
        "entity_claim"
      )[0];
      const task = await firstFreeTask(taskQueue);
      await program.methods
        // Each minute, so the schedule task can run at once.
        .initEntityClaimCronV0({ schedule: "0 * * * * *" })
        .accounts({
          userAuthority: user.publicKey,
          taskQueue,
          cronJob,
          task,
          cronJobNameMapping,
        })
        .preInstructions([
          ComputeBudgetProgram.setComputeUnitLimit({ units: 1400000 }),
        ])
        .signers([user])
        .rpc({ skipPreflight: true, commitment: "confirmed" });
      await sendInstructions(provider, [
        ComputeBudgetProgram.setComputeUnitLimit({ units: 1400000 }),
        ...(await runTask({ program: tuktukProgram, task, crankTurner: me })),
      ]);
      expect(await cronJobState(cronJob)).to.deep.eq({
        removedFromQueue: true,
        nextScheduleTask: PublicKey.default.toBase58(),
      });
      return { user, cronJob, cronJobNameMapping };
    };

    // Requeues `cron` on the first free task of `queue`, and returns that task.
    const requeue = async (
      {
        user,
        cronJob,
        cronJobNameMapping,
      }: { user: Keypair; cronJob: PublicKey; cronJobNameMapping: PublicKey },
      queue: PublicKey
    ) => {
      const task = await firstFreeTask(queue);
      const { nextScheduleTask } = await cronJobState(cronJob);
      await program.methods
        .requeueEntityClaimCronV1()
        .accounts({
          userAuthority: user.publicKey,
          taskQueue: queue,
          cronJob,
          task,
          cronJobNameMapping,
          nextScheduleTask,
        })
        .preInstructions([
          ComputeBudgetProgram.setComputeUnitLimit({ units: 1400000 }),
        ])
        .signers([user])
        .rpc({ skipPreflight: true, commitment: "confirmed" });
      return task;
    };

    it("requeues a stood-down cron and records the schedule task", async () => {
      const cron = await stoodDownCron();

      const task = await requeue(cron, taskQueue);

      expect(await cronJobState(cron.cronJob)).to.deep.eq({
        removedFromQueue: false,
        nextScheduleTask: task.toBase58(),
      });
      expect(await provider.connection.getAccountInfo(task)).to.not.be.null;
    });

    it("refuses a second requeue while the schedule task is queued", async () => {
      const cron = await stoodDownCron();
      await requeue(cron, taskQueue);

      expect(await errorOf(requeue(cron, taskQueue))).to.eq(
        "CronJobNotRemovedFromQueue 6001"
      );
    });

    it("refuses a requeue on a non-Helium queue", async () => {
      const cron = await stoodDownCron();
      const foreignQueue = await initForeignQueue([queueAuthority]);

      expect(await errorOf(requeue(cron, foreignQueue))).to.eq(
        "InvalidTaskQueue 6007"
      );
    });

    it("refuses init_entity_claim_cron_v0 on a non-Helium queue", async () => {
      const foreignQueue = await initForeignQueue([queueAuthority]);
      const user = Keypair.generate();
      const authority = entityCronAuthorityKey(user.publicKey)[0];
      const cronJob = cronJobKey(authority, 0)[0];

      expect(
        await errorOf(
          program.methods
            .initEntityClaimCronV0({ schedule: "0 * * * * *" })
            .accounts({
              userAuthority: user.publicKey,
              taskQueue: foreignQueue,
              cronJob,
              task: await firstFreeTask(foreignQueue),
              cronJobNameMapping: cronJobNameMappingKey(
                authority,
                "entity_claim"
              )[0],
            })
            .preInstructions([
              ComputeBudgetProgram.setComputeUnitLimit({ units: 1400000 }),
            ])
            .signers([user])
            .rpc({ skipPreflight: true, commitment: "confirmed" })
        )
      ).to.eq("InvalidTaskQueue 6007");
      expect(await provider.connection.getAccountInfo(cronJob)).to.be.null;
    });
  });
});
