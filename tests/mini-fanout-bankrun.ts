import * as anchor from "@anchor-lang/core";
import { Program } from "@anchor-lang/core";
import { Tuktuk } from "@helium/tuktuk-idls/lib/types/tuktuk";
import {
  compileTransaction,
  init as initTuktuk,
  nextAvailableTaskIds,
  runTask,
  taskKey,
  taskQueueAuthorityKey,
  taskQueueKey,
  taskQueueNameMappingKey,
  tuktukConfigKey,
} from "@helium/tuktuk-sdk";
import { createMemoInstruction } from "@solana/spl-memo";
import {
  AccountLayout,
  createAssociatedTokenAccountIdempotentInstruction,
  createInitializeMint2Instruction,
  createMintToInstruction,
  getAssociatedTokenAddressSync,
  MINT_SIZE,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import {
  AccountMeta,
  ComputeBudgetProgram,
  Keypair,
  PublicKey,
  SystemProgram,
  Transaction,
} from "@solana/web3.js";
import { BankrunProvider } from "anchor-bankrun";
import { ProgramTestContext } from "solana-bankrun";
import { expect } from "chai";
import { createHash } from "crypto";
import { queueAuthorityKey } from "../packages/mini-fanout-sdk/src";
import { MiniFanout } from "../target/types/mini_fanout";
import {
  ensureCloned,
  overwriteAccountData,
  readAccount,
  startBankrun,
  usePinnedProgram,
  warpTo,
} from "./utils/bankrun";

const MINI_FANOUT = new PublicKey(
  "mfanLprNnaiP4RX9Zz1BMcDosYHCqnG24H1fMEbi9Gn"
);
const TUKTUK = new PublicKey("tuktukUrfhXT6ZT77QTU8RQtvgL967uRuVagWF57zVA");
// shared_utils::ORACLE_SIGNER, which the tests build against because `anchor build` here runs
// without the `devnet` feature.
const ORACLE_SIGNER = new PublicKey(
  "orc1TYY5L4B4ZWDEMayTqu99ikPM9bQo9fqzoaCPP5Q"
);
// shared_utils::ORACLE_URL of the same build.
const ORACLE_URL = "https://hnt-rewards.oracle.helium.io";
// tuktuk's config, and the IDL account `initTuktuk` reads to build its Program. Both are what
// `Anchor.toml` clones for the localnet suites, so both suites run against the same tuktuk.
const TUKTUK_CONFIG = tuktukConfigKey()[0];
const TUKTUK_IDL = new PublicKey(
  "GkUxZMcw2RbwZ64VL3MvBtYNV8zim3y7UfzabFTybAUJ"
);

const FANOUT_AMOUNT = 1000000000;
// No cron string can be "two seconds from now" without racing the run that reads it. Under
// bankrun the trigger is reached by moving the clock, so the schedule is an ordinary one.
const HOURLY = "0 0 * * * *";
const RENT_REFUND_MISSING =
  /Error Code: RentRefundAccountMissing\. Error Number: 6014\./;
const RENT_REFUND_NOT_WRITABLE =
  /Error Code: RentRefundAccountNotWritable\. Error Number: 6015\./;

/** The logs of a failed transaction, which is where an Anchor error names itself. */
async function programErrorLogs(run: Promise<unknown>): Promise<string> {
  try {
    await run;
  } catch (e: any) {
    return [String(e.message ?? e), ...(e.logs ?? [])].join("\n");
  }
  throw new Error("expected the transaction to fail, and it succeeded");
}

async function tokenAmount(
  ctx: ProgramTestContext,
  address: PublicKey
): Promise<bigint> {
  const data = await readAccount(ctx, address);
  if (!data) {
    throw new Error(`no token account at ${address.toBase58()}`);
  }
  return AccountLayout.decode(data).amount;
}

describe("mini-fanout under bankrun", () => {
  let ctx: ProgramTestContext;
  let provider: BankrunProvider;
  let program: Program<MiniFanout>;
  let tuktukProgram: Program<Tuktuk>;
  let me: PublicKey;
  let mint: PublicKey;
  let taskQueue: PublicKey;

  const queueAuthority = queueAuthorityKey()[0];

  // compileTransaction hands the account list back separately so it can ride as remaining
  // accounts on queue_task_v0, which merges them in. A pre task is stored on the fanout
  // instead, so it has to carry its own accounts for program_id_index to resolve against.
  const memoPreTask = (() => {
    const { transaction, remainingAccounts } = compileTransaction(
      [createMemoInstruction("HELLO!", [])],
      []
    );
    return { ...transaction, accounts: remainingAccounts.map((a) => a.pubkey) };
  })();

  // The asset a fanout is for. Its id is the seed of the fanout.
  const assetOf = (seed: string) =>
    new PublicKey(createHash("sha256").update(seed).digest());

  // The one shape a fanout stores: a remote transaction that the oracle signs, fetched from the
  // oracle route of the fanout's asset. No test runs it, because a run fetches the URL.
  const remotePreTask = (seed: string) => ({
    remoteV0: {
      url: `${ORACLE_URL}/v1/tuktuk/asset/${assetOf(seed).toBase58()}`,
      signer: ORACLE_SIGNER,
    },
  });

  const send = (instructions: anchor.web3.TransactionInstruction[]) =>
    provider.sendAndConfirm(new Transaction().add(...instructions));

  async function createMint(): Promise<PublicKey> {
    const mintKeypair = Keypair.generate();
    const lamports =
      await provider.connection.getMinimumBalanceForRentExemption(MINT_SIZE);
    await provider.sendAndConfirm(
      new Transaction().add(
        SystemProgram.createAccount({
          fromPubkey: me,
          newAccountPubkey: mintKeypair.publicKey,
          space: MINT_SIZE,
          lamports,
          programId: TOKEN_PROGRAM_ID,
        }),
        createInitializeMint2Instruction(mintKeypair.publicKey, 8, me, me)
      ),
      [mintKeypair]
    );
    return mintKeypair.publicKey;
  }

  /** The wallet's ATA, created if absent and credited with `amount`. */
  async function ataWith(
    owner: PublicKey,
    amount: number,
    allowOwnerOffCurve = false
  ) {
    const ata = getAssociatedTokenAddressSync(mint, owner, allowOwnerOffCurve);
    const instructions = [
      createAssociatedTokenAccountIdempotentInstruction(me, ata, owner, mint),
    ];
    if (amount > 0) {
      instructions.push(createMintToInstruction(mint, ata, me, amount));
    }
    await send(instructions);
    return ata;
  }

  before(async () => {
    usePinnedProgram("tuktuk");
    ctx = await startBankrun(
      [
        { name: "mini_fanout", programId: MINI_FANOUT },
        { name: "tuktuk", programId: TUKTUK },
      ],
      [
        ensureCloned("tuktuk_config", TUKTUK_CONFIG),
        ensureCloned("tuktuk_idl", TUKTUK_IDL),
      ]
    );
    provider = new BankrunProvider(ctx);
    program = new Program<MiniFanout>(
      require("../target/idl/mini_fanout.json"),
      provider
    );
    tuktukProgram = await initTuktuk(provider);
    me = provider.wallet.publicKey;
    mint = await createMint();

    const name = "bankrun";
    const { nextTaskQueueId } =
      await tuktukProgram.account.tuktukConfigV0.fetch(TUKTUK_CONFIG);
    taskQueue = taskQueueKey(TUKTUK_CONFIG, nextTaskQueueId)[0];
    await tuktukProgram.methods
      .initializeTaskQueueV0({
        name,
        minCrankReward: new anchor.BN(1),
        capacity: 1000,
        lookupTables: [],
        staleTaskAge: 10000,
      })
      .accounts({
        tuktukConfig: TUKTUK_CONFIG,
        payer: me,
        updateAuthority: me,
        taskQueue,
        taskQueueNameMapping: taskQueueNameMappingKey(TUKTUK_CONFIG, name)[0],
      })
      .rpc();
    await tuktukProgram.methods
      .addQueueAuthorityV0()
      .accounts({ payer: me, queueAuthority, taskQueue })
      .rpc();
    // A second queue authority, so a test can queue and dequeue a task directly.
    await tuktukProgram.methods
      .addQueueAuthorityV0()
      .accounts({ payer: me, queueAuthority: me, taskQueue })
      .rpc();
  });

  /**
   * A fanout with its distribution scheduled: the same state the localnet suite reaches by
   * waiting for a cron string two seconds out, minus the wait and the race. `payer` pays for
   * the queued tasks, and so is their rent refund.
   */
  async function scheduledFanout({
    seed,
    shares,
    funding = FANOUT_AMOUNT,
    preTask = remotePreTask(seed) as any,
    payer,
    schedule = HOURLY,
  }: {
    seed: string;
    shares: any[];
    funding?: number;
    preTask?: any;
    payer?: Keypair;
    schedule?: string;
  }) {
    const {
      pubkeys: { miniFanout },
    } = await program.methods
      .initializeMiniFanoutV0({
        seed: assetOf(seed).toBuffer(),
        shares,
        schedule,
        preTask,
      })
      .accounts({ payer: me, owner: me, taskQueue, rentRefund: me, mint })
      .rpcAndKeys();

    // The crank reward comes out of the fanout's own lamports; without it distribute_v0
    // unschedules itself instead of re-queuing, and never reads the pre task.
    await send([
      SystemProgram.transfer({
        fromPubkey: me,
        toPubkey: miniFanout!,
        lamports: 1000000000,
      }),
    ]);

    const { taskBitmap, capacity } =
      await tuktukProgram.account.taskQueueV0.fetch(taskQueue);
    const [preTaskId, taskId] = nextAvailableTaskIds(
      taskBitmap,
      2,
      false,
      capacity
    );
    await program.methods
      .scheduleTaskV0({ taskId, preTaskId })
      .preInstructions([
        ComputeBudgetProgram.setComputeUnitLimit({ units: 1400000 }),
      ])
      .accounts({
        payer: payer?.publicKey ?? me,
        miniFanout: miniFanout!,
        task: taskKey(taskQueue, taskId)[0],
        preTask: taskKey(taskQueue, preTaskId)[0],
      })
      .signers(payer ? [payer] : [])
      .rpc();

    if (funding > 0) {
      await ataWith(miniFanout!, funding, true);
    }
    return {
      miniFanout: miniFanout!,
      task: taskKey(taskQueue, taskId)[0],
      preTask: taskKey(taskQueue, preTaskId)[0],
    };
  }

  /**
   * Rewrite the fanout's stored `next_pre_task` to `key`. A fanout holding a claim on a
   * slot it does not own is a state no instruction writes, so only a direct rewrite of
   * the account produces it.
   */
  async function plantNextPreTask(miniFanout: PublicKey, key: PublicKey) {
    const original = await readAccount(ctx, miniFanout);
    const before = program.coder.accounts.decode(
      "miniFanoutV0",
      Buffer.from(original!)
    );
    const planted = Buffer.from(original!);
    const at = planted.indexOf(Buffer.from(before.nextPreTask.toBytes()));
    expect(at).to.be.greaterThan(-1);
    planted.set(key.toBytes(), at);
    await overwriteAccountData(ctx, miniFanout, planted);
  }

  /**
   * Rewrite fields of the fanout in place. It produces a state that no instruction writes, so
   * only a direct rewrite of the account reaches it.
   */
  const rewriteFanout = async (miniFanout: PublicKey, fields: object) => {
    const acc = await program.account.miniFanoutV0.fetch(miniFanout);
    const encoded = await program.coder.accounts.encode("miniFanoutV0", {
      ...acc,
      ...fields,
    });
    const original = await readAccount(ctx, miniFanout);
    expect(encoded.length).to.be.at.most(original!.length);
    const rewritten = Buffer.alloc(original!.length);
    encoded.copy(rewritten);
    await overwriteAccountData(ctx, miniFanout, rewritten);
  };

  /** Take `task` off the queue as `me`. It refunds to the rent refund that the task names. */
  const dequeue = async (task: PublicKey) => {
    const own = await tuktukProgram.account.taskV0.fetch(task);
    await tuktukProgram.methods
      .dequeueTaskV0()
      .accounts({
        queueAuthority: me,
        rentRefund: own.rentRefund,
        taskQueueAuthority: taskQueueAuthorityKey(taskQueue, me)[0],
        taskQueue,
        task,
      })
      .rpc();
    return own;
  };

  /**
   * Replace `task` with a task that `me` queues at the same id and that is due now. `alter`
   * changes the transaction and the free task count. Without it the task keeps both.
   */
  const requeueNow = async (
    task: PublicKey,
    alter: (own: any) => { transaction: any; freeTasks: number } = (own) => own
  ) => {
    const own = await dequeue(task);
    const { transaction, freeTasks } = alter(own);
    await tuktukProgram.methods
      .queueTaskV0({
        id: own.id,
        trigger: { now: {} },
        transaction,
        crankReward: null,
        freeTasks,
        description: own.description,
      })
      .accounts({
        payer: me,
        queueAuthority: me,
        taskQueueAuthority: taskQueueAuthorityKey(taskQueue, me)[0],
        taskQueue,
        task,
      })
      .rpc();
  };

  // dequeue_task_v0 refunds to the task's own rent_refund, which is the payer for a task
  // queue_task_v0 created and the queue itself for one a run returned.
  // Read through banksClient: anchor's fetchNullable goes through BankrunConnectionProxy,
  // which throws on a missing account rather than returning null.
  const taskRentRefundOf = async (miniFanout: PublicKey) => {
    const { nextTask } = await program.account.miniFanoutV0.fetch(miniFanout);
    return nextTask.equals(miniFanout)
      ? me
      : (tuktukProgram.coder.accounts.decode(
          "taskV0",
          (await readAccount(ctx, nextTask))!
        ).rentRefund as PublicKey);
  };

  /** A rent refund in the shape of a remaining account. */
  const rentRefundMeta = (pubkey: PublicKey, isWritable = true): AccountMeta => ({
    pubkey,
    isWritable,
    isSigner: false,
  });

  /** Reschedule through `update_mini_fanout_v0`, changing the task ids and, when given, the schedule. */
  async function rescheduleViaUpdate(
    miniFanout: PublicKey,
    remainingAccounts: AccountMeta[] = [],
    schedule: string | null = null
  ) {
    const { taskBitmap, capacity } =
      await tuktukProgram.account.taskQueueV0.fetch(taskQueue);
    const [newPreTaskId, newTaskId] = nextAvailableTaskIds(
      taskBitmap,
      2,
      true,
      capacity
    );
    await program.methods
      .updateMiniFanoutV0({ shares: null, schedule, newTaskId, newPreTaskId })
      .preInstructions([
        ComputeBudgetProgram.setComputeUnitLimit({ units: 1400000 }),
      ])
      .accounts({
        payer: me,
        owner: me,
        miniFanout,
        newTask: taskKey(taskQueue, newTaskId)[0],
        newPreTask: taskKey(taskQueue, newPreTaskId)[0],
        taskRentRefund: me,
      })
      .remainingAccounts(remainingAccounts)
      .rpc();
  }

  const crank = async (task: PublicKey) =>
    send([
      ComputeBudgetProgram.setComputeUnitLimit({ units: 1400000 }),
      ...(await runTask({ program: tuktukProgram, task, crankTurner: me })),
    ]);

  /**
   * Move the clock to the distribution's trigger and take the pre task off the queue. A run of
   * the remote pre task fetches its URL, so a dequeue stands in for the run. distribute_v0
   * refuses to run while the pre task account still exists.
   */
  async function reachDistribution(task: PublicKey, preTask: PublicKey) {
    const { trigger } = await tuktukProgram.account.taskV0.fetch(task);
    await warpTo(ctx, BigInt(trigger.timestamp![0].toString()));
    await dequeue(preTask);
    return () => crank(task);
  }

  const shareOf = (wallet: PublicKey, amount: number) => ({
    wallet,
    share: { share: { amount } },
  });

  it("distributes to wallets when the clock reaches the trigger", async () => {
    const [wallet1, wallet2, wallet3] = [
      Keypair.generate(),
      Keypair.generate(),
      Keypair.generate(),
    ];
    // wallet2 gets no ATA on purpose: its payout has nowhere to go and must be recorded as
    // owed rather than silently dropped.
    const wallet1Ata = await ataWith(wallet1.publicKey, 0);
    const wallet3Ata = await ataWith(wallet3.publicKey, 0);

    const { miniFanout, task, preTask } = await scheduledFanout({
      seed: "distributes",
      shares: [
        shareOf(wallet1.publicKey, 50),
        shareOf(wallet2.publicKey, 50),
        {
          wallet: wallet3.publicKey,
          share: { fixed: { amount: new anchor.BN(100000000) } },
        },
      ],
    });
    const fanoutAta = getAssociatedTokenAddressSync(mint, miniFanout, true);

    const distribute = await reachDistribution(task, preTask);
    await distribute();

    expect(Number(await tokenAmount(ctx, fanoutAta))).to.equal(450000000);
    expect(Number(await tokenAmount(ctx, wallet1Ata))).to.equal(450000000);
    expect(Number(await tokenAmount(ctx, wallet3Ata))).to.equal(100000000);

    const acc = await program.account.miniFanoutV0.fetch(miniFanout);
    // There was no ATA for this wallet, so the total owed is the amount we couldn't transfer
    expect(acc.shares[1].totalOwed.toNumber()).to.equal(450000000);

    // distribute_v0 re-queues both tasks every cycle, so this is the read-through at that call
    // site: the stored pre task reaches the queue, and it carries no free tasks, which is what
    // keeps a pre task from spawning children of its own.
    expect(await tuktukProgram.account.taskV0.fetch(acc.nextTask)).to.not.be
      .null;
    const nextPreTask = await tuktukProgram.account.taskV0.fetch(
      acc.nextPreTask
    );
    expect(nextPreTask.freeTasks).to.equal(0);
    expect(nextPreTask.transaction.remoteV0!.url).to.equal(
      remotePreTask("distributes").remoteV0.url
    );
    expect(nextPreTask.transaction.remoteV0!.signer.toBase58()).to.equal(
      ORACLE_SIGNER.toBase58()
    );
  });

  it("records no next pre task when the fanout has none", async () => {
    const wallet = Keypair.generate();
    await ataWith(wallet.publicKey, 0);

    const { miniFanout, task } = await scheduledFanout({
      seed: "no-pre-task",
      shares: [shareOf(wallet.publicKey, 100)],
      preTask: null,
    });

    // schedule_task_v0 queued this one, so this is the declaration at that call site.
    const queued = await tuktukProgram.account.taskV0.fetch(task);
    expect(queued.freeTasks).to.equal(1);

    await warpTo(ctx, BigInt(queued.trigger.timestamp![0].toString()));
    await crank(task);

    const acc = await program.account.miniFanoutV0.fetch(miniFanout);
    // The fanout's own key is the sentinel for there being no next pre task, so the
    // second free task slot is not recorded and distribute_v0 stays runnable.
    expect(acc.nextPreTask.toBase58()).to.equal(miniFanout.toBase58());
    // One slot for the next distribution, and none for a pre task it will not queue.
    const next = await tuktukProgram.account.taskV0.fetch(acc.nextTask);
    expect(next.freeTasks).to.equal(1);

    // Runnable again next cycle, which is what the sentinel buys.
    await warpTo(ctx, BigInt(next.trigger.timestamp![0].toString()));
    await crank(acc.nextTask);
    const after = await program.account.miniFanoutV0.fetch(miniFanout);
    expect(after.nextPreTask.toBase58()).to.equal(miniFanout.toBase58());
  });

  it("pays a share member what it was owed once its account exists", async () => {
    const [wallet1, wallet2] = [Keypair.generate(), Keypair.generate()];
    const wallet1Ata = await ataWith(wallet1.publicKey, 0);

    const { miniFanout, task, preTask } = await scheduledFanout({
      seed: "settles-owed",
      shares: [shareOf(wallet1.publicKey, 50), shareOf(wallet2.publicKey, 50)],
    });

    const distribute = await reachDistribution(task, preTask);
    await distribute();

    const acc = await program.account.miniFanoutV0.fetch(miniFanout);
    expect(acc.shares[1].totalOwed.toNumber()).to.be.greaterThan(0);

    // Give wallet2 somewhere to receive, then reach the next distribution.
    const wallet2Ata = await ataWith(wallet2.publicKey, 0);
    const again = await reachDistribution(acc.nextTask, acc.nextPreTask);
    await again();

    const settled = await program.account.miniFanoutV0.fetch(miniFanout);
    expect(settled.shares[1].totalOwed.toNumber()).to.equal(0);

    // Settling comes off the top, so the whole pool goes to the member that was
    // behind and the two end on the even split the weights describe. The member
    // already paid receives nothing further, which is what stops the settlement
    // being a second payout of the same tokens.
    const fanoutAta = getAssociatedTokenAddressSync(mint, miniFanout, true);
    expect(Number(await tokenAmount(ctx, wallet1Ata))).to.equal(FANOUT_AMOUNT / 2);
    expect(Number(await tokenAmount(ctx, wallet2Ata))).to.equal(FANOUT_AMOUNT / 2);
    expect(Number(await tokenAmount(ctx, fanoutAta))).to.equal(0);
  });

  it("distributes when the share weights exceed a u32", async () => {
    const [wallet1, wallet2] = [Keypair.generate(), Keypair.generate()];
    const ata1 = await ataWith(wallet1.publicKey, 0);
    const ata2 = await ataWith(wallet2.publicKey, 0);

    // Two weights whose sum is wider than a u32, which is the width the running
    // total has to carry.
    const half = 0xffffffff;
    const { task, preTask } = await scheduledFanout({
      seed: "wide-weights",
      shares: [shareOf(wallet1.publicKey, half), shareOf(wallet2.publicKey, half)],
    });

    const distribute = await reachDistribution(task, preTask);
    await distribute();

    expect(Number(await tokenAmount(ctx, ata1))).to.equal(FANOUT_AMOUNT / 2);
    expect(Number(await tokenAmount(ctx, ata2))).to.equal(FANOUT_AMOUNT / 2);
  });

  it("distributes to 6 wallets in one transaction", async () => {
    const wallets = Array.from({ length: 6 }, () => Keypair.generate());
    const atas = [];
    for (const w of wallets) {
      atas.push(await ataWith(w.publicKey, 0));
    }

    const { miniFanout, task, preTask } = await scheduledFanout({
      seed: "six-wallets",
      shares: wallets.map((w) => shareOf(w.publicKey, 10)),
      funding: 600000000,
    });
    const fanoutAta = getAssociatedTokenAddressSync(mint, miniFanout, true);

    const distribute = await reachDistribution(task, preTask);
    await distribute();

    expect(Number(await tokenAmount(ctx, fanoutAta))).to.equal(0);
    for (const ata of atas) {
      expect(Number(await tokenAmount(ctx, ata))).to.equal(100000000);
    }
  });

  it("refuses to store a compiled pre task", async () => {
    expect(
      await programErrorLogs(
        program.methods
          .initializeMiniFanoutV0({
            seed: Buffer.from("compiled-pre-task", "utf-8"),
            shares: [shareOf(Keypair.generate().publicKey, 100)],
            schedule: HOURLY,
            preTask: { compiledV0: [memoPreTask as any] } as any,
          })
          .accounts({ payer: me, owner: me, taskQueue, rentRefund: me, mint })
          .rpc()
      )
    ).to.match(/Error Code: InvalidPreTask\. Error Number: 6011\./);
  });

  it("refuses to store a remote pre task that fetches another URL", async () => {
    const asset = assetOf("another-url");
    const storing = (seed: Buffer, url: string) =>
      programErrorLogs(
        program.methods
          .initializeMiniFanoutV0({
            seed,
            shares: [shareOf(Keypair.generate().publicKey, 100)],
            schedule: HOURLY,
            preTask: { remoteV0: { url, signer: ORACLE_SIGNER } },
          })
          .accounts({ payer: me, owner: me, taskQueue, rentRefund: me, mint })
          .rpc()
      );
    const refused = /Error Code: InvalidPreTask\. Error Number: 6011\./;

    // The route of another asset, the route that claims for a wallet, and another host.
    for (const url of [
      remotePreTask("another-asset").remoteV0.url,
      `${ORACLE_URL}/v1/tuktuk/wallet/${asset.toBase58()}`,
      `https://example.com/v1/tuktuk/asset/${asset.toBase58()}`,
    ]) {
      expect(await storing(asset.toBuffer(), url)).to.match(refused);
    }
    // A seed that is not an asset id has no route.
    expect(
      await storing(
        asset.toBuffer().subarray(0, 31),
        remotePreTask("another-url").remoteV0.url
      )
    ).to.match(refused);
  });

  it("queues no pre task for a stored compiled pre task", async () => {
    const wallet = Keypair.generate();
    const walletAta = await ataWith(wallet.publicKey, 0);

    const { miniFanout, task, preTask } = await scheduledFanout({
      seed: "stored-compiled",
      shares: [shareOf(wallet.publicKey, 100)],
    });

    // A fanout that stored a compiled pre task before the program refused them.
    await rewriteFanout(miniFanout, {
      preTask: { compiledV0: [memoPreTask] },
    });
    // The rewrite has to have taken, or the run below would be asserting nothing.
    const stored = await program.account.miniFanoutV0.fetch(miniFanout);
    expect(stored.preTask!.compiledV0![0].instructions.length).to.equal(1);

    const distribute = await reachDistribution(task, preTask);
    await distribute();

    expect(Number(await tokenAmount(ctx, walletAta))).to.equal(FANOUT_AMOUNT);
    const acc = await program.account.miniFanoutV0.fetch(miniFanout);
    // The fanout's own key says that there is no next pre task.
    expect(acc.nextPreTask.toBase58()).to.equal(miniFanout.toBase58());
    const next = await tuktukProgram.account.taskV0.fetch(acc.nextTask);
    expect(next.freeTasks).to.equal(1);
  });

  it("queues no pre task for a stored remote pre task that fetches another URL", async () => {
    const wallet = Keypair.generate();
    const walletAta = await ataWith(wallet.publicKey, 0);

    const { miniFanout, task, preTask } = await scheduledFanout({
      seed: "stored-other-url",
      shares: [shareOf(wallet.publicKey, 100)],
    });

    // A fanout that stored the oracle route that claims for a wallet before the program held
    // the URL to the route of the fanout's asset.
    const url = `${ORACLE_URL}/v1/tuktuk/wallet/${assetOf(
      "stored-other-url"
    ).toBase58()}`;
    await rewriteFanout(miniFanout, {
      preTask: { remoteV0: { url, signer: ORACLE_SIGNER } },
    });
    // The rewrite has to have taken, or the run below would be asserting nothing.
    const stored = await program.account.miniFanoutV0.fetch(miniFanout);
    expect(stored.preTask!.remoteV0!.url).to.equal(url);

    const distribute = await reachDistribution(task, preTask);
    await distribute();

    expect(Number(await tokenAmount(ctx, walletAta))).to.equal(FANOUT_AMOUNT);
    const acc = await program.account.miniFanoutV0.fetch(miniFanout);
    // The fanout's own key says that there is no next pre task.
    expect(acc.nextPreTask.toBase58()).to.equal(miniFanout.toBase58());
    const next = await tuktukProgram.account.taskV0.fetch(acc.nextTask);
    expect(next.freeTasks).to.equal(1);
  });

  it("queues no pre task for a stored remote pre task that the oracle does not sign", async () => {
    const wallet = Keypair.generate();
    const walletAta = await ataWith(wallet.publicKey, 0);

    const { miniFanout, task, preTask } = await scheduledFanout({
      seed: "stored-before",
      shares: [shareOf(wallet.publicKey, 100)],
    });

    // A fanout carrying a pre task no instruction would store: scheduled while it conformed,
    // then rewritten underneath with the oracle route and another signer.
    const signer = Keypair.generate().publicKey;
    await rewriteFanout(miniFanout, {
      preTask: {
        remoteV0: { ...remotePreTask("stored-before").remoteV0, signer },
      },
    });
    // The rewrite has to have taken, or the run below would be asserting nothing.
    const stored = await program.account.miniFanoutV0.fetch(miniFanout);
    expect(stored.preTask!.remoteV0!.signer.toBase58()).to.equal(
      signer.toBase58()
    );

    const distribute = await reachDistribution(task, preTask);
    await distribute();

    expect(Number(await tokenAmount(ctx, walletAta))).to.equal(FANOUT_AMOUNT);
    const acc = await program.account.miniFanoutV0.fetch(miniFanout);
    // The fanout's own key says that there is no next pre task.
    expect(acc.nextPreTask.toBase58()).to.equal(miniFanout.toBase58());
    const next = await tuktukProgram.account.taskV0.fetch(acc.nextTask);
    expect(next.freeTasks).to.equal(1);
  });

  it("refuses to distribute while the fanout sits below the rent minimum", async () => {
    const wallet = Keypair.generate();
    const walletAta = await ataWith(wallet.publicKey, 0);

    const { miniFanout, task, preTask } = await scheduledFanout({
      seed: "below-rent",
      shares: [shareOf(wallet.publicKey, 100)],
    });

    // A fanout funded before a Rent sysvar increase: the account exists, the program will
    // never write it into this state, and only bankrun can take its lamports away.
    const before = await ctx.banksClient.getAccount(miniFanout);
    const minimum = await provider.connection.getMinimumBalanceForRentExemption(
      before!.data.length
    );
    const setLamports = (lamports: number) =>
      ctx.setAccount(miniFanout, {
        lamports,
        data: before!.data,
        owner: new PublicKey(before!.owner),
        executable: before!.executable,
      });
    await setLamports(minimum - 1);

    const distribute = await reachDistribution(task, preTask);
    expect(await programErrorLogs(distribute())).to.match(
      /Error Code: BelowRentExempt\. Error Number: 6013\./
    );
    // Nothing committed: no payout, and the task is still queued rather than consumed.
    expect(Number(await tokenAmount(ctx, walletAta))).to.equal(0);
    expect(await tuktukProgram.account.taskV0.fetchNullable(task)).to.not.be
      .null;

    // Topped up, the same task runs and the fanout resumes without being rescheduled. The
    // memo only keeps this from being byte-identical to the transaction that just failed.
    await setLamports(before!.lamports);
    await send([
      ComputeBudgetProgram.setComputeUnitLimit({ units: 1400000 }),
      ...(await runTask({ program: tuktukProgram, task, crankTurner: me })),
      createMemoInstruction("topped up", []),
    ]);
    expect(Number(await tokenAmount(ctx, walletAta))).to.equal(FANOUT_AMOUNT);
  });

  it("refuses to distribute when the schedule has no future time", async () => {
    const wallet = Keypair.generate();
    const walletAta = await ataWith(wallet.publicKey, 0);
    // The only time of the schedule is the last second of this year, so once the clock reaches
    // it the distribution that runs then has no next time to queue. clockwork-cron finds no time
    // in a later year whose month is before the current month, so the year stays this one.
    const { unixTimestamp } = await ctx.banksClient.getClock();
    const year = new Date(Number(unixTimestamp) * 1000).getUTCFullYear();
    const { task, preTask } = await scheduledFanout({
      seed: "no-future-time",
      shares: [shareOf(wallet.publicKey, 100)],
      schedule: `59 59 23 31 12 * ${year}`,
    });

    const distribute = await reachDistribution(task, preTask);
    expect(await programErrorLogs(distribute())).to.match(
      /Error Code: InvalidSchedule\. Error Number: 6003\./
    );
    expect(Number(await tokenAmount(ctx, walletAta))).to.equal(0);
  });

  it("refuses a second distribution before the next scheduled time", async () => {
    const wallet = Keypair.generate();
    const walletAta = await ataWith(wallet.publicKey, 0);
    const { miniFanout, task } = await scheduledFanout({
      seed: "one-per-period",
      shares: [shareOf(wallet.publicKey, 100)],
      preTask: null,
    });
    const queued = await tuktukProgram.account.taskV0.fetch(task);
    const trigger = Number(queued.trigger.timestamp![0].toString());
    await warpTo(ctx, BigInt(trigger));
    await crank(task);
    expect(Number(await tokenAmount(ctx, walletAta))).to.equal(FANOUT_AMOUNT);

    // HOURLY has one time in each hour, so the next time is one hour after the trigger.
    const acc = await program.account.miniFanoutV0.fetch(miniFanout);
    expect(acc.nextDistributionAt.toNumber()).to.equal(trigger + 3600);

    // More tokens arrive, and the next task is due now and not at its trigger.
    await ataWith(miniFanout, FANOUT_AMOUNT, true);
    await requeueNow(acc.nextTask);

    expect(await programErrorLogs(crank(acc.nextTask))).to.match(
      /Error Code: TaskNotDue\. Error Number: 6005\./
    );
    expect(Number(await tokenAmount(ctx, walletAta))).to.equal(FANOUT_AMOUNT);
  });

  it("ignores a stored next distribution time that is after the next scheduled time", async () => {
    const wallet = Keypair.generate();
    const walletAta = await ataWith(wallet.publicKey, 0);
    const { miniFanout, task } = await scheduledFanout({
      seed: "stale-next-time",
      shares: [shareOf(wallet.publicKey, 100)],
      preTask: null,
    });

    // Old bytes where the field now sits. No run of the fanout writes a time this late.
    const stale = new anchor.BN("9223372036854775807");
    await rewriteFanout(miniFanout, { nextDistributionAt: stale });
    const stored = await program.account.miniFanoutV0.fetch(miniFanout);
    expect(stored.nextDistributionAt.toString()).to.equal(stale.toString());

    const queued = await tuktukProgram.account.taskV0.fetch(task);
    const trigger = Number(queued.trigger.timestamp![0].toString());
    await warpTo(ctx, BigInt(trigger));
    await crank(task);

    expect(Number(await tokenAmount(ctx, walletAta))).to.equal(FANOUT_AMOUNT);
    // HOURLY has one time in each hour, so the next time is one hour after the trigger.
    const acc = await program.account.miniFanoutV0.fetch(miniFanout);
    expect(acc.nextDistributionAt.toNumber()).to.equal(trigger + 3600);
  });

  it("holds a fanout moved to an earlier schedule to the next time of that schedule", async () => {
    const wallet = Keypair.generate();
    const walletAta = await ataWith(wallet.publicKey, 0);
    const { miniFanout, task } = await scheduledFanout({
      seed: "earlier-schedule",
      shares: [shareOf(wallet.publicKey, 100)],
      preTask: null,
      schedule: "0 0 0 * * *",
    });
    const queued = await tuktukProgram.account.taskV0.fetch(task);
    const trigger = Number(queued.trigger.timestamp![0].toString());
    await warpTo(ctx, BigInt(trigger));
    await crank(task);
    expect(Number(await tokenAmount(ctx, walletAta))).to.equal(FANOUT_AMOUNT);

    // The daily time is midnight, which is also a time of HOURLY. So the next time of the new
    // schedule is one hour after the trigger, and the next time of the old one is a day after.
    await rescheduleViaUpdate(miniFanout, [], HOURLY);

    // More tokens arrive, and the next task is due now and not at its trigger.
    const acc = await program.account.miniFanoutV0.fetch(miniFanout);
    await ataWith(miniFanout, FANOUT_AMOUNT, true);
    await requeueNow(acc.nextTask);
    expect(await programErrorLogs(crank(acc.nextTask))).to.match(
      /Error Code: TaskNotDue\. Error Number: 6005\./
    );
    expect(Number(await tokenAmount(ctx, walletAta))).to.equal(FANOUT_AMOUNT);

    // The memo only keeps this from being byte-identical to the transaction that just failed.
    await warpTo(ctx, BigInt(trigger + 3600));
    await send([
      ComputeBudgetProgram.setComputeUnitLimit({ units: 1400000 }),
      ...(await runTask({
        program: tuktukProgram,
        task: acc.nextTask,
        crankTurner: me,
      })),
      createMemoInstruction("new schedule time", []),
    ]);
    expect(Number(await tokenAmount(ctx, walletAta))).to.equal(
      2 * FANOUT_AMOUNT
    );
  });

  it("charges the fanout one crank reward for each task a distribution queues", async () => {
    const wallet = Keypair.generate();
    await ataWith(wallet.publicKey, 0);
    const lamportsOf = async (address: PublicKey) =>
      Number((await ctx.banksClient.getAccount(address))!.lamports);

    // The min crank reward of this task queue is 1 lamport.
    const alone = await scheduledFanout({
      seed: "one-crank-reward",
      shares: [shareOf(wallet.publicKey, 100)],
      preTask: null,
    });
    const { trigger } = await tuktukProgram.account.taskV0.fetch(alone.task);
    await warpTo(ctx, BigInt(trigger.timestamp![0].toString()));
    const aloneBefore = await lamportsOf(alone.miniFanout);
    await crank(alone.task);
    expect(aloneBefore - (await lamportsOf(alone.miniFanout))).to.equal(1);

    const paired = await scheduledFanout({
      seed: "two-crank-rewards",
      shares: [shareOf(wallet.publicKey, 100)],
    });
    const distribute = await reachDistribution(paired.task, paired.preTask);
    const pairedBefore = await lamportsOf(paired.miniFanout);
    await distribute();
    expect(pairedBefore - (await lamportsOf(paired.miniFanout))).to.equal(2);
  });

  it("refuses a recipient account that is not the token account of the share member", async () => {
    const wallet = Keypair.generate();
    const { miniFanout, task } = await scheduledFanout({
      seed: "not-the-ata",
      shares: [shareOf(wallet.publicKey, 100)],
      preTask: null,
    });

    // The same distribution with an empty account in the place of the member's token account.
    const walletAta = getAssociatedTokenAddressSync(mint, wallet.publicKey);
    const other = Keypair.generate().publicKey;
    await requeueNow(task, (own) => {
      const compiled = own.transaction.compiledV0[0];
      expect(compiled.accounts.map((a: PublicKey) => a.toBase58())).to.include(
        walletAta.toBase58()
      );
      return {
        transaction: {
          compiledV0: [
            {
              ...compiled,
              accounts: compiled.accounts.map((a: PublicKey) =>
                a.equals(walletAta) ? other : a
              ),
            },
          ],
        },
        freeTasks: own.freeTasks,
      };
    });

    expect(await programErrorLogs(crank(task))).to.match(
      /Error Code: InvalidRecipient\. Error Number: 6016\./
    );
    const acc = await program.account.miniFanoutV0.fetch(miniFanout);
    expect(acc.shares[0].totalOwed.toNumber()).to.equal(0);
  });

  it("refuses free task accounts that the task run did not pass", async () => {
    const wallet = Keypair.generate();
    const { miniFanout, task } = await scheduledFanout({
      seed: "own-free-task",
      shares: [shareOf(wallet.publicKey, 100)],
      preTask: null,
    });

    // The same distribution with one more writable account after the recipient. The account
    // sits where the fanout reads its next task, before the free task that tuktuk passes.
    const extra = Keypair.generate().publicKey;
    await requeueNow(task, (own) => {
      const compiled = own.transaction.compiledV0[0];
      const at = compiled.numRwSigners + compiled.numRoSigners + compiled.numRw;
      const shifted = (index: number) => (index >= at ? index + 1 : index);
      return {
        transaction: {
          compiledV0: [
            {
              ...compiled,
              numRw: compiled.numRw + 1,
              accounts: [
                ...compiled.accounts.slice(0, at),
                extra,
                ...compiled.accounts.slice(at),
              ],
              instructions: compiled.instructions.map((ix: any) => ({
                ...ix,
                programIdIndex: shifted(ix.programIdIndex),
                accounts: Buffer.from([
                  ...Array.from(ix.accounts as Buffer, shifted),
                  at,
                ]),
              })),
            },
          ],
        },
        freeTasks: 1,
      };
    });

    expect(await programErrorLogs(crank(task))).to.match(
      /Error Code: InvalidCpiContext\. Error Number: 6010\./
    );
    const acc = await program.account.miniFanoutV0.fetch(miniFanout);
    expect(acc.nextTask.toBase58()).to.equal(task.toBase58());
  });

  it("resizes a fanout that has no room for the next distribution time", async () => {
    const wallet = Keypair.generate();
    const walletAta = await ataWith(wallet.publicKey, 0);
    const { miniFanout, task } = await scheduledFanout({
      seed: "no-room",
      shares: [shareOf(wallet.publicKey, 100)],
      preTask: null,
    });

    // The account as it was before the field existed, with no spare bytes: it ends where the
    // pre task ends, and it holds the rent minimum of that length.
    const before = await ctx.banksClient.getAccount(miniFanout);
    const encoded = await program.coder.accounts.encode(
      "miniFanoutV0",
      await program.account.miniFanoutV0.fetch(miniFanout)
    );
    const short = encoded.subarray(0, encoded.length - 8);
    const rentOf = (length: number) =>
      provider.connection.getMinimumBalanceForRentExemption(length);
    ctx.setAccount(miniFanout, {
      lamports: await rentOf(short.length),
      data: short,
      owner: new PublicKey(before!.owner),
      executable: before!.executable,
    });

    const queued = await tuktukProgram.account.taskV0.fetch(task);
    await warpTo(ctx, BigInt(queued.trigger.timestamp![0].toString()));
    expect(await programErrorLogs(crank(task))).to.match(
      /Error Code: AccountDidNotDeserialize\. Error Number: 3003\./
    );

    // Any payer can resize. `me` pays the transaction fee, so the payer's lamports move only
    // by the rent of the added bytes.
    const payer = Keypair.generate();
    await send([
      SystemProgram.transfer({
        fromPubkey: me,
        toPubkey: payer.publicKey,
        lamports: 1000000000,
      }),
    ]);
    await program.methods
      .resizeMiniFanoutV0()
      .accounts({ payer: payer.publicKey, miniFanout })
      .signers([payer])
      .rpc();

    const resized = await ctx.banksClient.getAccount(miniFanout);
    expect(resized!.data.length).to.equal(short.length + 8);
    expect(Number(resized!.lamports)).to.equal(await rentOf(short.length + 8));
    const paid = await ctx.banksClient.getAccount(payer.publicKey);
    expect(Number(paid!.lamports)).to.equal(
      1000000000 -
        ((await rentOf(short.length + 8)) - (await rentOf(short.length)))
    );
    const acc = await program.account.miniFanoutV0.fetch(miniFanout);
    expect(acc.nextDistributionAt.toNumber()).to.equal(0);

    // A fanout that loads is left as it is.
    await program.methods
      .resizeMiniFanoutV0()
      .accounts({ payer: me, miniFanout })
      .rpc();
    expect((await readAccount(ctx, miniFanout))!.length).to.equal(
      short.length + 8
    );

    // The same task runs. The transfer gives the fanout its crank reward back, and it keeps
    // this from being byte-identical to the transaction that just failed.
    await send([
      ComputeBudgetProgram.setComputeUnitLimit({ units: 1400000 }),
      SystemProgram.transfer({
        fromPubkey: me,
        toPubkey: miniFanout,
        lamports: 1000000000,
      }),
      ...(await runTask({ program: tuktukProgram, task, crankTurner: me })),
    ]);
    expect(Number(await tokenAmount(ctx, walletAta))).to.equal(FANOUT_AMOUNT);
  });

  it("clears a stale next pre task when it reschedules", async () => {
    const wallet = Keypair.generate();
    await ataWith(wallet.publicKey, 0);
    const { miniFanout } = await scheduledFanout({
      seed: "clears-stale",
      shares: [shareOf(wallet.publicKey, 100)],
      preTask: null,
    });

    // Plant a key no instruction writes: a fanout holding a claim on a slot it does not
    // own is the state this clears, and only a direct rewrite can produce it.
    const stale = Keypair.generate().publicKey;
    await plantNextPreTask(miniFanout, stale);
    expect(
      (await program.account.miniFanoutV0.fetch(miniFanout)).nextPreTask.toBase58()
    ).to.equal(stale.toBase58());

    await rescheduleViaUpdate(miniFanout);

    const after = await program.account.miniFanoutV0.fetch(miniFanout);
    expect(after.nextPreTask.toBase58()).to.equal(miniFanout.toBase58());

    // The queued transaction carries the `next_pre_task` `get_task_ix` read, and
    // `distribute_v0` checks it against the stored one, so running the task is what
    // says the two agree.
    const queued = await tuktukProgram.account.taskV0.fetch(after.nextTask);
    await warpTo(ctx, BigInt(queued.trigger.timestamp![0].toString()));
    await crank(after.nextTask);
    expect(
      (await program.account.miniFanoutV0.fetch(miniFanout)).nextPreTask.toBase58()
    ).to.equal(miniFanout.toBase58());
  });

  it("clears a stale next pre task when a delegate changes", async () => {
    const wallet = Keypair.generate();
    await ataWith(wallet.publicKey, 0);
    const { miniFanout } = await scheduledFanout({
      seed: "clears-stale-delegate",
      shares: [shareOf(wallet.publicKey, 100)],
      preTask: null,
    });

    const stale = Keypair.generate().publicKey;
    await plantNextPreTask(miniFanout, stale);

    const { taskBitmap, capacity } =
      await tuktukProgram.account.taskQueueV0.fetch(taskQueue);
    const [newPreTaskId, newTaskId] = nextAvailableTaskIds(
      taskBitmap,
      2,
      true,
      capacity
    );
    await program.methods
      .updateWalletDelegateV0({
        newTaskId,
        newPreTaskId,
        delegate: Keypair.generate().publicKey,
        index: 0,
      })
      .preInstructions([
        ComputeBudgetProgram.setComputeUnitLimit({ units: 1400000 }),
      ])
      .accounts({
        payer: me,
        wallet: wallet.publicKey,
        miniFanout,
        newTask: taskKey(taskQueue, newTaskId)[0],
        newPreTask: taskKey(taskQueue, newPreTaskId)[0],
      })
      .signers([wallet])
      .rpc();

    expect(
      (await program.account.miniFanoutV0.fetch(miniFanout)).nextPreTask.toBase58()
    ).to.equal(miniFanout.toBase58());
  });

  it("clears a stale next pre task whose account is not empty", async () => {
    const wallet = Keypair.generate();
    await ataWith(wallet.publicKey, 0);
    const { miniFanout } = await scheduledFanout({
      seed: "stuck-nonempty",
      shares: [shareOf(wallet.publicKey, 100)],
      preTask: null,
    });

    // Plant a key whose account is live and is not a task: the shape a recorded free task
    // slot takes once something else occupies that id. A fanout with no pre task never
    // owned the slot, so it must neither close what is there nor be trapped by it.
    await plantNextPreTask(miniFanout, taskQueue);
    const queueBefore = await readAccount(ctx, taskQueue);

    await rescheduleViaUpdate(miniFanout);

    // Repaired, and the account that was sitting in the slot is still there.
    expect(
      (await program.account.miniFanoutV0.fetch(miniFanout)).nextPreTask.toBase58()
    ).to.equal(miniFanout.toBase58());
    expect((await readAccount(ctx, taskQueue))!.length).to.equal(queueBefore!.length);
  });

  it("changes a delegate on a fanout with nothing scheduled", async () => {
    const wallet = Keypair.generate();
    await ataWith(wallet.publicKey, 0);
    // No scheduleTaskV0, so next_task is still the sentinel initialize wrote.
    const {
      pubkeys: { miniFanout },
    } = await program.methods
      .initializeMiniFanoutV0({
        seed: Buffer.from("unscheduled-delegate", "utf-8"),
        shares: [shareOf(wallet.publicKey, 100)],
        schedule: HOURLY,
        preTask: null,
      })
      .accounts({ payer: me, owner: me, taskQueue, rentRefund: me, mint })
      .rpcAndKeys();
    await send([
      SystemProgram.transfer({
        fromPubkey: me,
        toPubkey: miniFanout!,
        lamports: 1000000000,
      }),
    ]);

    const { taskBitmap, capacity } =
      await tuktukProgram.account.taskQueueV0.fetch(taskQueue);
    const [newPreTaskId, newTaskId] = nextAvailableTaskIds(
      taskBitmap,
      2,
      true,
      capacity
    );
    const delegate = Keypair.generate().publicKey;
    await program.methods
      .updateWalletDelegateV0({ newTaskId, newPreTaskId, delegate, index: 0 })
      .preInstructions([
        ComputeBudgetProgram.setComputeUnitLimit({ units: 1400000 }),
      ])
      .accounts({
        payer: me,
        wallet: wallet.publicKey,
        miniFanout: miniFanout!,
        newTask: taskKey(taskQueue, newTaskId)[0],
        newPreTask: taskKey(taskQueue, newPreTaskId)[0],
      })
      .signers([wallet])
      .rpc();

    const acc = await program.account.miniFanoutV0.fetch(miniFanout!);
    expect(acc.shares[0].delegate.toBase58()).to.equal(delegate.toBase58());
  });

  describe("changing a delegate on a scheduled fanout", () => {
    const lamportsOf = async (address: PublicKey) =>
      Number((await ctx.banksClient.getAccount(address))!.lamports);

    /**
     * What tuktuk holds in a task, and so what a dequeue refunds: rent exemption for the task's
     * size, and the crank reward the task records.
     */
    const lamportsHeldBy = async (task: PublicKey) => {
      const data = (await readAccount(ctx, task))!;
      const { crankReward } = tuktukProgram.coder.accounts.decode("taskV0", data);
      return (
        (await provider.connection.getMinimumBalanceForRentExemption(
          data.length
        )) + Number(crankReward.toString())
      );
    };

    /** update_wallet_delegate_v0 on the next free task ids, with `payer` paying for the new task. */
    async function changeDelegate(
      miniFanout: PublicKey,
      wallet: Keypair,
      payer?: Keypair,
      remainingAccounts: AccountMeta[] = []
    ) {
      const { taskBitmap, capacity } =
        await tuktukProgram.account.taskQueueV0.fetch(taskQueue);
      const [newPreTaskId, newTaskId] = nextAvailableTaskIds(
        taskBitmap,
        2,
        true,
        capacity
      );
      const delegate = Keypair.generate().publicKey;
      await program.methods
        .updateWalletDelegateV0({ newTaskId, newPreTaskId, delegate, index: 0 })
        .preInstructions([
          ComputeBudgetProgram.setComputeUnitLimit({ units: 1400000 }),
        ])
        .accounts({
          payer: payer?.publicKey ?? me,
          wallet: wallet.publicKey,
          miniFanout,
          newTask: taskKey(taskQueue, newTaskId)[0],
          newPreTask: taskKey(taskQueue, newPreTaskId)[0],
        })
        .remainingAccounts(remainingAccounts)
        .signers(payer ? [wallet, payer] : [wallet])
        .rpc();
      return { delegate, newTask: taskKey(taskQueue, newTaskId)[0] };
    }

    it("refunds the task's rent to the payer that queued it", async () => {
      const wallet = Keypair.generate();
      // `me` pays the transaction fees, so the payer's lamports move only by task rent.
      const payer = Keypair.generate();
      await send([
        SystemProgram.transfer({
          fromPubkey: me,
          toPubkey: payer.publicKey,
          lamports: 1_000_000_000,
        }),
      ]);
      const { miniFanout, task } = await scheduledFanout({
        seed: "delegate-refunds-payer",
        shares: [shareOf(wallet.publicKey, 100)],
        preTask: null,
        payer,
      });
      expect((await taskRentRefundOf(miniFanout)).toBase58()).to.equal(
        payer.publicKey.toBase58()
      );
      const taskLamports = await lamportsHeldBy(task);
      expect(await lamportsOf(task)).to.equal(taskLamports);
      const before = await lamportsOf(payer.publicKey);

      const { delegate, newTask } = await changeDelegate(
        miniFanout,
        wallet,
        payer
      );

      expect(await readAccount(ctx, task)).to.equal(null);
      const acc = await program.account.miniFanoutV0.fetch(miniFanout);
      expect(acc.shares[0].delegate.toBase58()).to.equal(delegate.toBase58());
      expect(acc.nextTask.toBase58()).to.equal(newTask.toBase58());
      // The payer got the old task's lamports back and funded the new task.
      const newTaskLamports = await lamportsOf(newTask);
      expect(newTaskLamports).to.equal(await lamportsHeldBy(newTask));
      expect(await lamportsOf(payer.publicKey)).to.equal(
        before + taskLamports - newTaskLamports
      );
    });

    it("refunds a task that a run returned to the task queue", async () => {
      const wallet = Keypair.generate();
      await ataWith(wallet.publicKey, 0);
      const { miniFanout, task } = await scheduledFanout({
        seed: "delegate-refunds-queue",
        shares: [shareOf(wallet.publicKey, 100)],
        preTask: null,
      });
      const queued = await tuktukProgram.account.taskV0.fetch(task);
      await warpTo(ctx, BigInt(queued.trigger.timestamp![0].toString()));
      await crank(task);

      const { nextTask } = await program.account.miniFanoutV0.fetch(miniFanout);
      expect((await taskRentRefundOf(miniFanout)).toBase58()).to.equal(
        taskQueue.toBase58(),
        "the run should have returned a task that refunds to the task queue"
      );
      const taskLamports = await lamportsHeldBy(nextTask);
      expect(await lamportsOf(nextTask)).to.equal(taskLamports);
      const before = await lamportsOf(taskQueue);

      const { delegate, newTask } = await changeDelegate(miniFanout, wallet);

      expect(await readAccount(ctx, nextTask)).to.equal(null);
      const acc = await program.account.miniFanoutV0.fetch(miniFanout);
      expect(acc.shares[0].delegate.toBase58()).to.equal(delegate.toBase58());
      expect(acc.nextTask.toBase58()).to.equal(newTask.toBase58());
      expect(await lamportsOf(newTask)).to.equal(await lamportsHeldBy(newTask));
      expect(await lamportsOf(taskQueue)).to.equal(before + taskLamports);
    });

    describe("with a task whose rent refund is no account of the instruction", () => {
      /** A scheduled fanout whose task another payer queued, so that payer is its rent refund. */
      async function fanoutOfAnotherPayer(seed: string) {
        const wallet = Keypair.generate();
        const payer = Keypair.generate();
        await send([
          SystemProgram.transfer({
            fromPubkey: me,
            toPubkey: payer.publicKey,
            lamports: 1_000_000_000,
          }),
        ]);
        const { miniFanout, task } = await scheduledFanout({
          seed,
          shares: [shareOf(wallet.publicKey, 100)],
          preTask: null,
          payer,
        });
        return {
          miniFanout,
          task,
          wallet,
          rentRefund: payer.publicKey,
          taskLamports: await lamportsHeldBy(task),
          before: await lamportsOf(payer.publicKey),
        };
      }

      it("refunds the task to a writable remaining account", async () => {
        const { miniFanout, task, wallet, rentRefund, taskLamports, before } =
          await fanoutOfAnotherPayer("delegate-remaining");

        await changeDelegate(miniFanout, wallet, undefined, [
          rentRefundMeta(rentRefund),
        ]);

        expect(await readAccount(ctx, task)).to.equal(null);
        expect(await lamportsOf(rentRefund)).to.equal(before + taskLamports);
      });

      it("refuses when the rent refund is not passed", async () => {
        const { miniFanout, task, wallet } = await fanoutOfAnotherPayer(
          "delegate-missing"
        );

        expect(
          await programErrorLogs(changeDelegate(miniFanout, wallet))
        ).to.match(RENT_REFUND_MISSING);
        expect(await readAccount(ctx, task)).to.not.equal(null);
      });

      it("refuses a rent refund passed as a read-only remaining account", async () => {
        const { miniFanout, task, wallet, rentRefund } =
          await fanoutOfAnotherPayer("delegate-read-only");

        expect(
          await programErrorLogs(
            changeDelegate(miniFanout, wallet, undefined, [
              rentRefundMeta(rentRefund, false),
            ])
          )
        ).to.match(RENT_REFUND_NOT_WRITABLE);
        expect(await readAccount(ctx, task)).to.not.equal(null);
      });
    });
  });

  describe("a task at the recorded address whose transaction does not name the fanout", () => {
    /**
     * A scheduled fanout with a memo task at the address it records. The transaction of that task
     * does not name the fanout.
     */
    async function fanoutWithMemoTask(seed: string, wallet: PublicKey) {
      const { miniFanout, task } = await scheduledFanout({
        seed,
        shares: [shareOf(wallet, 100)],
        preTask: null,
      });
      const own = await tuktukProgram.account.taskV0.fetch(task);
      // The task that schedule_task_v0 queued names the fanout.
      expect(
        own.transaction.compiledV0![0].accounts.map((a) => a.toBase58())
      ).to.include(miniFanout.toBase58());
      const taskQueueAuthority = taskQueueAuthorityKey(taskQueue, me)[0];
      await tuktukProgram.methods
        .dequeueTaskV0()
        .accounts({
          queueAuthority: me,
          rentRefund: own.rentRefund,
          taskQueueAuthority,
          taskQueue,
          task,
        })
        .rpc();
      const { transaction, remainingAccounts } = compileTransaction(
        [createMemoInstruction("memo", [])],
        []
      );
      await tuktukProgram.methods
        .queueTaskV0({
          id: own.id,
          trigger: { now: {} },
          transaction: { compiledV0: [transaction] },
          crankReward: null,
          freeTasks: 0,
          description: "memo",
        })
        .accounts({
          payer: me,
          queueAuthority: me,
          taskQueueAuthority,
          taskQueue,
          task,
        })
        .remainingAccounts(remainingAccounts)
        .rpc();
      const { nextTask } = await program.account.miniFanoutV0.fetch(miniFanout);
      expect(nextTask.toBase58()).to.equal(task.toBase58());
      return { miniFanout, task, queued: (await readAccount(ctx, task))! };
    }

    it("stays queued when a delegate changes", async () => {
      const wallet = Keypair.generate();
      const { miniFanout, task, queued } = await fanoutWithMemoTask(
        "memo-delegate",
        wallet.publicKey
      );
      const { taskBitmap, capacity } =
        await tuktukProgram.account.taskQueueV0.fetch(taskQueue);
      const [newPreTaskId, newTaskId] = nextAvailableTaskIds(
        taskBitmap,
        2,
        true,
        capacity
      );
      const newTask = taskKey(taskQueue, newTaskId)[0];

      await program.methods
        .updateWalletDelegateV0({
          newTaskId,
          newPreTaskId,
          delegate: Keypair.generate().publicKey,
          index: 0,
        })
        .preInstructions([
          ComputeBudgetProgram.setComputeUnitLimit({ units: 1400000 }),
        ])
        .accounts({
          payer: me,
          wallet: wallet.publicKey,
          miniFanout,
          newTask,
          newPreTask: taskKey(taskQueue, newPreTaskId)[0],
        })
        .signers([wallet])
        .rpc();

      expect(await readAccount(ctx, task)).to.deep.equal(queued);
      const acc = await program.account.miniFanoutV0.fetch(miniFanout);
      expect(acc.nextTask.toBase58()).to.equal(newTask.toBase58());
    });

    it("stays queued when the fanout is updated", async () => {
      const { miniFanout, task, queued } = await fanoutWithMemoTask(
        "memo-update",
        Keypair.generate().publicKey
      );

      await rescheduleViaUpdate(miniFanout);

      expect(await readAccount(ctx, task)).to.deep.equal(queued);
      const acc = await program.account.miniFanoutV0.fetch(miniFanout);
      expect(acc.nextTask.toBase58()).to.not.equal(task.toBase58());
    });

    it("stays queued when the fanout is closed", async () => {
      const { miniFanout, task, queued } = await fanoutWithMemoTask(
        "memo-close",
        Keypair.generate().publicKey
      );

      await program.methods
        .closeMiniFanoutV0()
        .accounts({ miniFanout, taskRentRefund: me })
        .rpc();

      expect(await readAccount(ctx, task)).to.deep.equal(queued);
      expect(await readAccount(ctx, miniFanout)).to.equal(null);
    });
  });

  describe("a fanout with a pre task after one distribution", () => {
    /** A fanout that ran one distribution, and the two tasks that the run returned. */
    async function distributedFanout(seed: string) {
      const { miniFanout, task, preTask } = await scheduledFanout({
        seed,
        shares: [shareOf(Keypair.generate().publicKey, 100)],
      });
      const distribute = await reachDistribution(task, preTask);
      await distribute();
      const { nextTask, nextPreTask } =
        await program.account.miniFanoutV0.fetch(miniFanout);
      return { miniFanout, nextTask, nextPreTask };
    }

    it("dequeues both returned tasks when the fanout is updated", async () => {
      const { miniFanout, nextTask, nextPreTask } =
        await distributedFanout("distributed-update");

      await rescheduleViaUpdate(miniFanout);

      expect(await readAccount(ctx, nextTask)).to.equal(null);
      expect(await readAccount(ctx, nextPreTask)).to.equal(null);
    });

    it("dequeues both returned tasks when the fanout is closed", async () => {
      const { miniFanout, nextTask, nextPreTask } =
        await distributedFanout("distributed-close");

      await program.methods
        .closeMiniFanoutV0()
        .accounts({ miniFanout, taskRentRefund: me })
        .rpc();

      expect(await readAccount(ctx, nextTask)).to.equal(null);
      expect(await readAccount(ctx, nextPreTask)).to.equal(null);
      expect(await readAccount(ctx, miniFanout)).to.equal(null);
    });
  });

  describe("a task at the recorded pre task address", () => {
    // Each shape a pre task takes, beside a different transaction of the same shape.
    const shapes = [
      {
        shape: "remote",
        preTask: remotePreTask,
        other: remotePreTask("another-asset"),
        otherAccounts: [],
      },
    ];

    const transactionOf = async (task: PublicKey) =>
      JSON.stringify((await tuktukProgram.account.taskV0.fetch(task)).transaction);

    const storedPreTaskOf = async (miniFanout: PublicKey) =>
      JSON.stringify(
        (await program.account.miniFanoutV0.fetch(miniFanout)).preTask
      );

    /** A scheduled fanout that stores `preTask` of its seed, with its own pre task queued. */
    async function fanoutWithPreTask(
      seed: string,
      preTask: (seed: string) => any
    ) {
      const { miniFanout, preTask: task } = await scheduledFanout({
        seed,
        shares: [shareOf(Keypair.generate().publicKey, 100)],
        preTask: preTask(seed),
      });
      // The queued pre task equals the pre task the fanout stores.
      expect(await transactionOf(task)).to.equal(
        await storedPreTaskOf(miniFanout)
      );
      return { miniFanout, task };
    }

    /**
     * The same fanout with a task at the recorded pre task address whose transaction differs from
     * the pre task the fanout stores.
     */
    async function fanoutWithDifferentPreTask(
      seed: string,
      { preTask, other, otherAccounts }: (typeof shapes)[number]
    ) {
      const { miniFanout, task } = await fanoutWithPreTask(seed, preTask);
      const own = await tuktukProgram.account.taskV0.fetch(task);
      const taskQueueAuthority = taskQueueAuthorityKey(taskQueue, me)[0];
      await tuktukProgram.methods
        .dequeueTaskV0()
        .accounts({
          queueAuthority: me,
          rentRefund: own.rentRefund,
          taskQueueAuthority,
          taskQueue,
          task,
        })
        .rpc();
      await tuktukProgram.methods
        .queueTaskV0({
          id: own.id,
          trigger: { now: {} },
          transaction: other as any,
          crankReward: null,
          freeTasks: 0,
          description: "memo",
        })
        .accounts({
          payer: me,
          queueAuthority: me,
          taskQueueAuthority,
          taskQueue,
          task,
        })
        .remainingAccounts(otherAccounts)
        .rpc();
      const { nextPreTask } = await program.account.miniFanoutV0.fetch(
        miniFanout
      );
      expect(nextPreTask.toBase58()).to.equal(task.toBase58());
      expect(await transactionOf(task)).to.not.equal(
        await storedPreTaskOf(miniFanout)
      );
      return { miniFanout, task, queued: (await readAccount(ctx, task))! };
    }

    const close = async (
      miniFanout: PublicKey,
      remainingAccounts: AccountMeta[] = []
    ) =>
      program.methods
        .closeMiniFanoutV0()
        .accounts({ miniFanout, taskRentRefund: me })
        .remainingAccounts(remainingAccounts)
        .rpc();

    describe("with a rent refund that is no account of the instruction", () => {
      const lamportsOf = async (address: PublicKey) =>
        Number((await ctx.banksClient.getAccount(address))!.lamports);

      /**
       * A scheduled fanout whose next task another payer queued. The next task refunds to that
       * payer.
       */
      async function fanoutWithNextTaskOfAnotherPayer(seed: string) {
        const payer = Keypair.generate();
        await send([
          SystemProgram.transfer({
            fromPubkey: me,
            toPubkey: payer.publicKey,
            lamports: 1000000000,
          }),
        ]);
        const { miniFanout, task } = await scheduledFanout({
          seed,
          shares: [shareOf(Keypair.generate().publicKey, 100)],
          preTask: null,
          payer,
        });
        return {
          miniFanout,
          task,
          rentRefund: payer.publicKey,
          refunded: await lamportsOf(payer.publicKey),
        };
      }

      /**
       * A scheduled fanout whose pre task another payer queued, with the transaction the fanout
       * stores. The next task refunds to the wallet and the pre task refunds to that payer.
       */
      async function fanoutWithPreTaskOfAnotherPayer(seed: string) {
        const payer = Keypair.generate();
        await send([
          SystemProgram.transfer({
            fromPubkey: me,
            toPubkey: payer.publicKey,
            lamports: 1000000000,
          }),
        ]);
        const { miniFanout, task } = await fanoutWithPreTask(
          seed,
          remotePreTask
        );
        const own = await tuktukProgram.account.taskV0.fetch(task);
        const taskQueueAuthority = taskQueueAuthorityKey(taskQueue, me)[0];
        await tuktukProgram.methods
          .dequeueTaskV0()
          .accounts({
            queueAuthority: me,
            rentRefund: own.rentRefund,
            taskQueueAuthority,
            taskQueue,
            task,
          })
          .rpc();
        await tuktukProgram.methods
          .queueTaskV0({
            id: own.id,
            trigger: own.trigger,
            transaction: own.transaction,
            crankReward: null,
            freeTasks: 0,
            description: own.description,
          })
          .accounts({
            payer: payer.publicKey,
            queueAuthority: me,
            taskQueueAuthority,
            taskQueue,
            task,
          })
          .signers([payer])
          .rpc();
        expect(await transactionOf(task)).to.equal(
          await storedPreTaskOf(miniFanout)
        );
        const { rentRefund } = await tuktukProgram.account.taskV0.fetch(task);
        expect(rentRefund.toBase58()).to.equal(payer.publicKey.toBase58());
        expect((await taskRentRefundOf(miniFanout)).toBase58()).to.equal(
          me.toBase58()
        );
        return {
          miniFanout,
          task,
          rentRefund: payer.publicKey,
          refunded: await lamportsOf(payer.publicKey),
        };
      }

      const tasks = [
        { name: "next task", seed: "next", fanout: fanoutWithNextTaskOfAnotherPayer },
        { name: "pre task", seed: "pre", fanout: fanoutWithPreTaskOfAnotherPayer },
      ];
      const instructions = [
        { name: "updated", seed: "update", run: rescheduleViaUpdate },
        { name: "closed", seed: "close", run: close },
      ];

      for (const { name: taskName, seed: taskSeed, fanout } of tasks) {
        for (const { name, seed, run } of instructions) {
          it(`refunds the ${taskName} to a writable remaining account when the fanout is ${name}`, async () => {
            const { miniFanout, task, rentRefund, refunded } = await fanout(
              `${taskSeed}-${seed}-remaining`
            );

            await run(miniFanout, [rentRefundMeta(rentRefund)]);

            expect(await readAccount(ctx, task)).to.equal(null);
            expect(await lamportsOf(rentRefund)).to.be.greaterThan(refunded);
          });

          it(`refuses when the rent refund of the ${taskName} is not passed and the fanout is ${name}`, async () => {
            const { miniFanout, task } = await fanout(
              `${taskSeed}-${seed}-missing`
            );

            expect(await programErrorLogs(run(miniFanout))).to.match(
              RENT_REFUND_MISSING
            );
            expect(await readAccount(ctx, task)).to.not.equal(null);
          });

          it(`refuses a read-only rent refund of the ${taskName} when the fanout is ${name}`, async () => {
            const { miniFanout, task, rentRefund } = await fanout(
              `${taskSeed}-${seed}-read-only`
            );

            expect(
              await programErrorLogs(
                run(miniFanout, [rentRefundMeta(rentRefund, false)])
              )
            ).to.match(RENT_REFUND_NOT_WRITABLE);
            expect(await readAccount(ctx, task)).to.not.equal(null);
          });
        }
      }
    });

    for (const each of shapes) {
      const { shape, preTask } = each;

      describe(`on a fanout with a ${shape} pre task`, () => {
        it("dequeues the pre task it stores when the fanout is updated", async () => {
          const { miniFanout, task } = await fanoutWithPreTask(
            `${shape}-own-update`,
            preTask
          );

          await rescheduleViaUpdate(miniFanout);

          expect(await readAccount(ctx, task)).to.equal(null);
        });

        it("dequeues the pre task it stores when the fanout is closed", async () => {
          const { miniFanout, task } = await fanoutWithPreTask(
            `${shape}-own-close`,
            preTask
          );

          await close(miniFanout);

          expect(await readAccount(ctx, task)).to.equal(null);
          expect(await readAccount(ctx, miniFanout)).to.equal(null);
        });

        it("leaves a task with a different transaction queued when the fanout is updated", async () => {
          const { miniFanout, task, queued } = await fanoutWithDifferentPreTask(
            `${shape}-other-update`,
            each
          );

          await rescheduleViaUpdate(miniFanout);

          expect(await readAccount(ctx, task)).to.deep.equal(queued);
          // The fanout queued a new pre task at another id.
          const acc = await program.account.miniFanoutV0.fetch(miniFanout);
          expect(acc.nextPreTask.toBase58()).to.not.equal(task.toBase58());
          expect(await transactionOf(acc.nextPreTask)).to.equal(
            await storedPreTaskOf(miniFanout)
          );
        });

        it("leaves a task with a different transaction queued when the fanout is closed", async () => {
          const { miniFanout, task, queued } = await fanoutWithDifferentPreTask(
            `${shape}-other-close`,
            each
          );

          await close(miniFanout);

          expect(await readAccount(ctx, task)).to.deep.equal(queued);
          expect(await readAccount(ctx, miniFanout)).to.equal(null);
        });
      });
    }
  });

  it("leaves a task larger than the decode limit queued when the fanout is updated", async () => {
    const { miniFanout, task, preTask } = await scheduledFanout({
      seed: "large-update",
      shares: Array.from({ length: 5 }, () =>
        shareOf(Keypair.generate().publicKey, 100)
      ),
    });
    // A compiled transaction with 90 account keys, no instructions and no signer seeds. It is
    // written onto the task directly.
    const largeTransaction = Buffer.concat([
      Buffer.from([0, 0, 0, 0, 90, 0, 0, 0]),
      Buffer.alloc(32 * 90, 7),
      Buffer.alloc(8),
    ]);
    const queued: Buffer[] = [];
    for (const address of [task, preTask]) {
      const own = (await readAccount(ctx, address))!;
      const transaction = tuktukProgram.coder.types.encode(
        "transactionSourceV0",
        tuktukProgram.coder.accounts.decode("taskV0", own).transaction
      );
      const at = own.indexOf(transaction);
      expect(at).to.be.greaterThan(-1);
      const large = Buffer.concat([
        own.subarray(0, at),
        largeTransaction,
        own.subarray(at + transaction.length),
      ]);
      expect(large.length).to.be.greaterThan(2048);
      await overwriteAccountData(ctx, address, large);
      queued.push(large);
    }

    await rescheduleViaUpdate(miniFanout);

    expect(await readAccount(ctx, task)).to.deep.equal(queued[0]);
    expect(await readAccount(ctx, preTask)).to.deep.equal(queued[1]);
    const acc = await program.account.miniFanoutV0.fetch(miniFanout);
    expect(acc.nextTask.toBase58()).to.not.equal(task.toBase58());
    expect(acc.nextPreTask.toBase58()).to.not.equal(preTask.toBase58());
  });

  it("rewrites an account the programs would not produce", async () => {
    // The capability the localnet suites lack, checked directly: a guard that only fires on
    // data a program refuses to write is unreachable without it.
    const original = await readAccount(ctx, taskQueue);
    expect(original).to.not.be.null;

    const scrambled = Buffer.from(original!);
    scrambled[scrambled.length - 1] ^= 0xff;
    await overwriteAccountData(ctx, taskQueue, scrambled);

    const readBack = await readAccount(ctx, taskQueue);
    expect(readBack!.equals(scrambled)).to.be.true;
    expect(readBack!.equals(original!)).to.be.false;

    // Owner and executable survive the rewrite, or later instructions fail for the wrong reason.
    const account = await ctx.banksClient.getAccount(taskQueue);
    expect(new PublicKey(account!.owner).toBase58()).to.equal(
      TUKTUK.toBase58()
    );

    await overwriteAccountData(ctx, taskQueue, original!);
    expect((await readAccount(ctx, taskQueue))!.equals(original!)).to.be.true;
  });
});
