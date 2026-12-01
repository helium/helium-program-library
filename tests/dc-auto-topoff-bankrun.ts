import * as anchor from "@anchor-lang/core";
import { Program } from "@anchor-lang/core";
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
import {
  AccountLayout,
  AccountState,
  createAssociatedTokenAccountIdempotentInstruction,
  createInitializeMint2Instruction,
  createMintToInstruction,
  getAssociatedTokenAddressSync,
  MINT_SIZE,
  MintLayout,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import {
  AccountMeta,
  ComputeBudgetProgram,
  Keypair,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";
import { BankrunProvider } from "anchor-bankrun";
import { ProgramTestContext } from "solana-bankrun";
import { expect } from "chai";
import { sign } from "tweetnacl";
import { autoTopOffKey, queueAuthorityKey } from "../packages/dc-auto-top-sdk/src";
import {
  dcaKey,
  queueAuthorityKey as dcaQueueAuthorityKey,
} from "../packages/tuktuk-dca-sdk/src/pdas";
import { DcAutoTop } from "../target/types/dc_auto_top";
import { TuktukDca } from "../target/types/tuktuk_dca";
import {
  ensureCloned,
  ensureDumped,
  overwriteAccountData,
  readAccount,
  startBankrun,
  usePinnedProgram,
  warpTo,
} from "./utils/bankrun";
import { DCA_TEST_SIGNER, DCA_TEST_URL } from "./utils/dca-test-server";
import { expectAnchorError } from "./utils/expectAnchorError";
import { expectDeprecated } from "./utils/deprecated";

const DC_AUTO_TOP = new PublicKey(
  "topqqzQZroCyRrgyM5zVq6xkFDVnfF13iixSjajydgU"
);
const TUKTUK = new PublicKey("tuktukUrfhXT6ZT77QTU8RQtvgL967uRuVagWF57zVA");
const TUKTUK_DCA = new PublicKey(
  "tdcam4m5U74pEZQrsQ7fVAav4AUXXc6z8fkhvExfRVN"
);
const TUKTUK_CONFIG = tuktukConfigKey()[0];
const TUKTUK_IDL = new PublicKey(
  "GkUxZMcw2RbwZ64VL3MvBtYNV8zim3y7UfzabFTybAUJ"
);
// The pro-receiver feeds dc-auto-top accepts. Cloned rather than faked so the staleness and
// verification-level constraints see the real shape.
const HNT_PRICE_FEED = new PublicKey(
  "He5mhwVQQNvjFxqjEjFDb7enJWFwFJ7Rq7zknqBz89A5"
);
const USDC_PRICE_FEED = new PublicKey(
  "6HAuqASbHEh4w4REJEUUUCginTLfj1kwCh215ZLtMkrT"
);
const DATA_CREDITS_PROGRAM = new PublicKey(
  "credMBJhYFzfn7NxBMdU4aUqFggAjgztaCcv2Fo6fPT"
);
const CIRCUIT_BREAKER_PROGRAM = new PublicKey(
  "circAbx64bbsscPbQzZAUvuXpHqrCe6fLMzc2uKXz9g"
);
// The DC leg parses the dao, the delegated data credits and its escrow, and each has_one ties
// the next to the one before. Cloned as a set so they agree, the way they do on chain.
const DAO = new PublicKey("BQ3MCuTT5zVBhNfQ4SjMh3NPVhFy73MPV8rjfq5d1zie");
const DELEGATED_DATA_CREDITS = new PublicKey(
  "6KCixqdRqQ1c85y6HK1f2q5EmxyiZnfM1fnG6xRHgLg8"
);
const ESCROW_ACCOUNT = new PublicKey(
  "38ZMM7WVJdUx4FxUyezuCrtLmhDv5bwDcMzJESVMSRoT"
);
const DC_MINT = new PublicKey("dcuc8Amr83Wz27ZkQ2K9NS6r8zRpf1J6cvArEBDZDmm");
const MAINNET_HNT_MINT = new PublicKey(
  "hntyVP6YFm1Hg25TN9WGLqM12b8TQmcknKrdu1oxWux"
);
const DATA_CREDITS = new PublicKey(
  "D1LbvrJQ9K2WbGPMbM3Fnrf5PSsDH1TDpjqJdHuvs81n"
);
const SUB_DAO = new PublicKey("Gm9xDCJawDEKDrrQW6haw94gABaYzQwCq4ZQU8h8bd22");
const CIRCUIT_BREAKER = new PublicKey(
  "sZgXQVqAv9atfSuwNJnHgSf4tqsos6kRajANmBaBmSx"
);
// The only authority close_legacy_auto_top_off_v1 accepts.
const LEGACY_AUTHORITY = new PublicKey(
  "89oNwxpAssUhCHcMYd5zNrqGcGtW5kdPTfazTnNnRqst"
);

const RENT_REFUND_MISSING =
  "Error Code: RentRefundAccountMissing. Error Number: 6013.";
const RENT_REFUND_NOT_WRITABLE =
  "Error Code: RentRefundAccountNotWritable. Error Number: 6014.";
// The same two errors of tuktuk-dca, which a close_dca_v0 reaches by CPI.
const DCA_RENT_REFUND_MISSING =
  "Error Code: RentRefundAccountMissing. Error Number: 6010.";
const DCA_RENT_REFUND_NOT_WRITABLE =
  "Error Code: RentRefundAccountNotWritable. Error Number: 6011.";
const DCA_INVALID_CPI_CONTEXT =
  "Error Code: InvalidCpiContext. Error Number: 6000.";
const DCA_INVALID_SIGNER = "Error Code: InvalidDcaSigner. Error Number: 6006.";
const DCA_INVALID_URL = "Error Code: InvalidDcaUrl. Error Number: 6007.";
const LEGS = [
  { leg: "DC", field: "nextTask" },
  { leg: "HNT", field: "nextHntTask" },
] as const;

/** A fixed-width byte array field, as the IDL declares it. */
const padded = (text: string, width: number) => {
  const buf = Buffer.alloc(width);
  Buffer.from(text).copy(buf);
  return [...buf];
};

describe("dc-auto-topoff under bankrun", () => {
  let ctx: ProgramTestContext;
  let provider: BankrunProvider;
  let program: Program<DcAutoTop>;
  let tuktukDcaProgram: Program<TuktukDca>;
  let tuktukProgram: Program<Tuktuk>;
  let me: PublicKey;
  let taskQueue: PublicKey;
  let hntMint: PublicKey;
  let dcaMint: PublicKey;
  // A second authority on the same queue, standing in for the other programs that hold one on
  // the production queue. What it queues is its own: it picks the id, and so the address, and it
  // picks the transaction the task carries.
  let otherAuthority: Keypair;

  const queueAuthority = queueAuthorityKey()[0];

  const lamportsOf = async (address: PublicKey) =>
    Number((await ctx.banksClient.getAccount(address))!.lamports);

  const send = (instructions: anchor.web3.TransactionInstruction[]) =>
    provider.sendAndConfirm(new Transaction().add(...instructions));

  // spl-utils' createMint/createAtaAndMint are the obvious reuse here and do not work under
  // bankrun: their existence check calls connection.getAccountInfo, which BankrunConnectionProxy
  // throws from rather than returning null for a missing account. The idempotent instruction
  // needs no such check, which is why mini-fanout-bankrun.ts builds these locally too.
  async function createMint(decimals: number): Promise<PublicKey> {
    const kp = Keypair.generate();
    const lamports =
      await provider.connection.getMinimumBalanceForRentExemption(MINT_SIZE);
    await provider.sendAndConfirm(
      new Transaction().add(
        SystemProgram.createAccount({
          fromPubkey: me,
          newAccountPubkey: kp.publicKey,
          space: MINT_SIZE,
          lamports,
          programId: TOKEN_PROGRAM_ID,
        }),
        createInitializeMint2Instruction(kp.publicKey, decimals, me, me)
      ),
      [kp]
    );
    return kp.publicKey;
  }

  async function ataWith(mint: PublicKey, owner: PublicKey, amount: bigint) {
    const ata = getAssociatedTokenAddressSync(mint, owner, true);
    const instructions = [
      createAssociatedTokenAccountIdempotentInstruction(me, ata, owner, mint),
    ];
    if (amount > 0n) {
      instructions.push(createMintToInstruction(mint, ata, me, amount));
    }
    await send(instructions);
    return ata;
  }

  before(async () => {
    usePinnedProgram("tuktuk");
    ensureDumped("data_credits", DATA_CREDITS_PROGRAM);
    ensureDumped("circuit_breaker", CIRCUIT_BREAKER_PROGRAM);
    ctx = await startBankrun(
      [
        { name: "dc_auto_top", programId: DC_AUTO_TOP },
        { name: "tuktuk", programId: TUKTUK },
        { name: "tuktuk_dca", programId: TUKTUK_DCA },
        { name: "data_credits", programId: DATA_CREDITS_PROGRAM },
        { name: "circuit_breaker", programId: CIRCUIT_BREAKER_PROGRAM },
      ],
      [
        ensureCloned("tuktuk_config", TUKTUK_CONFIG),
        ensureCloned("tuktuk_idl", TUKTUK_IDL),
        ensureCloned("hnt_price_feed", HNT_PRICE_FEED),
        ensureCloned("usdc_price_feed", USDC_PRICE_FEED),
        ensureCloned("dao", DAO),
        ensureCloned("hnt_mint", MAINNET_HNT_MINT),
        ensureCloned("delegated_data_credits", DELEGATED_DATA_CREDITS),
        ensureCloned("dc_escrow", ESCROW_ACCOUNT),
        ensureCloned("data_credits", DATA_CREDITS),
        ensureCloned("dc_mint", DC_MINT),
      ]
    );
    provider = new BankrunProvider(ctx);
    program = new Program<DcAutoTop>(
      require("../target/idl/dc_auto_top.json"),
      provider
    );
    tuktukDcaProgram = new Program<TuktukDca>(
      require("../target/idl/tuktuk_dca.json"),
      provider
    );
    tuktukProgram = await initTuktuk(provider);
    me = provider.wallet.publicKey;

    hntMint = await createMint(8);
    dcaMint = await createMint(6);

    const name = "bankrun-dcauto";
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

    otherAuthority = Keypair.generate();
    await tuktukProgram.methods
      .addQueueAuthorityV0()
      .accounts({
        payer: me,
        queueAuthority: otherAuthority.publicKey,
        taskQueue,
      })
      .rpc();
    // tuktuk-dca dequeues a DCA's task under its own queue authority, so that one has to be on
    // the queue as well for close_dca_v0 to reach it.
    await tuktukProgram.methods
      .addQueueAuthorityV0()
      .accounts({
        payer: me,
        queueAuthority: dcaQueueAuthorityKey()[0],
        taskQueue,
      })
      .rpc();
  });

  /** Asserts the run failed, and failed for the named reason rather than any other. */
  async function expectError(name: string, run: Promise<unknown>) {
    let failure: string | null = null;
    try {
      await run;
    } catch (e: any) {
      failure = [e.message, e.toString(), ...(e.logs ?? [])].join("\n");
    }
    expect(failure, `expected ${name}, but the run succeeded`).to.not.equal(
      null
    );
    expect(failure, `expected ${name}, got: ${failure}`).to.contain(name);
  }

  /**
   * An AutoTopOffV0 written straight to the ledger, holding `spendableLamports` above its own
   * rent exemption. HNT sits below hnt_threshold so the run wants a DCA.
   */
  async function autoTopOffWith(
    spendableLamports: number,
    swapPayerLamports = 0,
    dcaMintFunding = 1_000_000_000n,
    overrides: Record<string, unknown> & {
      dcaUrl?: string;
      dcaSigner?: PublicKey;
    } = {}
  ) {
    // The url is stored padded and the signer as a key, so both are applied by hand below
    // rather than spread with the other field overrides.
    const { dcaUrl, dcaSigner, ...fieldOverrides } = overrides;
    // Set rather than transfer, and set it every time: the payer is one PDA shared by every
    // scenario, and rent_needed is measured against its balance, so a leftover balance from
    // an earlier test silently turns the shortfall case into the funded one.
    const [swapPayer] = customSignerKey(taskQueue, [
      Buffer.from("dca_swap_payer"),
    ]);
    ctx.setAccount(swapPayer, {
      lamports: swapPayerLamports,
      data: Buffer.alloc(0),
      owner: SystemProgram.programId,
      executable: false,
    });
    // Seeds the top off, so it cannot come from `overrides` after the fact.
    const delegatedDataCredits =
      (overrides.delegatedDataCredits as PublicKey) ??
      Keypair.generate().publicKey;
    const [autoTopOff, bump] = autoTopOffKey(delegatedDataCredits, me);
    const hntAccount = await ataWith(hntMint, autoTopOff, 10_00000000n);
    const dcaMintAccount = await ataWith(dcaMint, autoTopOff, dcaMintFunding);

    // Encoded by the program's own coder rather than by hand: AutoTopOffV0 is self-padded,
    // so borsh and its repr(C) layout agree, and a second copy of the layout here would be
    // one `state.rs` does not pin.
    const data = await program.coder.accounts.encode("autoTopOffV0", {
      authority: me,
      dataCredits: PublicKey.default,
      taskQueue,
      subDao: PublicKey.default,
      // next_task/next_hnt_task pointing at the account itself is the "nothing scheduled"
      // sentinel schedule_task_v0 requires.
      nextTask: autoTopOff,
      nextHntTask: autoTopOff,
      delegatedDataCredits,
      dcMint: PublicKey.default,
      hntMint,
      dao: PublicKey.default,
      hntPriceOracle: HNT_PRICE_FEED,
      hntAccount,
      dcAccount: PublicKey.default,
      escrowAccount: PublicKey.default,
      circuitBreaker: PublicKey.default,
      bump,
      queueAuthorityBump: queueAuthorityKey()[1],
      dcaIndex: 0,
      reserved: [0, 0, 0, 0],
      threshold: new anchor.BN(0),
      schedule: padded("0 0 16 * * *", 128),
      dcaUrl: padded(dcaUrl ?? DCA_TEST_URL, 128),
      dcaSigner: dcaSigner ?? DCA_TEST_SIGNER.publicKey,
      // 30 HNT wanted against 10 held, bought 250 units at a time.
      hntThreshold: new anchor.BN(30_00000000),
      dcaMint,
      dcaMintAccount,
      dcaSwapAmount: new anchor.BN(250_000000),
      dcaIntervalSeconds: new anchor.BN(300),
      dcaInputPriceOracle: USDC_PRICE_FEED,
      // What initialize_auto_top_off_v0 records: the index 0 address seeded with the DC mint,
      // where no DCA lives.
      dca: dcaKey(
        autoTopOff,
        (fieldOverrides.dcMint as PublicKey) ?? PublicKey.default,
        (fieldOverrides.hntMint as PublicKey) ?? hntMint,
        0
      )[0],
      // Nothing is scheduled yet; schedule_task_v0 below records both times.
      nextTaskTime: new anchor.BN(0),
      nextHntTaskTime: new anchor.BN(0),
      ...fieldOverrides,
    });

    const rentExempt =
      await provider.connection.getMinimumBalanceForRentExemption(data.length);
    ctx.setAccount(autoTopOff, {
      lamports: rentExempt + spendableLamports,
      data,
      owner: DC_AUTO_TOP,
      executable: false,
    });

    const { taskId, hntTaskId } = await scheduleBothLegs(autoTopOff);

    return {
      autoTopOff,
      taskId,
      hntTaskId,
      hntTask: taskKey(taskQueue, hntTaskId)[0],
    };
  }

  /** Queues both legs on the next free task ids with schedule_task_v0, paid for by `payer`. */
  async function scheduleBothLegs(autoTopOff: PublicKey, payer?: Keypair) {
    const { taskBitmap, capacity } =
      await tuktukProgram.account.taskQueueV0.fetch(taskQueue);
    const [taskId, hntTaskId] = nextAvailableTaskIds(
      taskBitmap,
      2,
      false,
      capacity
    );
    await program.methods
      .scheduleTaskV0({ taskId, hntTaskId })
      .preInstructions([
        ComputeBudgetProgram.setComputeUnitLimit({ units: 1400000 }),
      ])
      .accounts({
        payer: payer?.publicKey ?? me,
        autoTopOff,
        task: taskKey(taskQueue, taskId)[0],
        hntTask: taskKey(taskQueue, hntTaskId)[0],
      })
      .signers(payer ? [payer] : [])
      .rpc();
    return { taskId, hntTaskId };
  }

  // dequeue_task_v0 refunds to the task's own rent_refund, which is the payer for a task
  // queue_task_v0 created and the queue itself for one a run returned. A leg that was already
  // dequeued has no task to read, and the instructions that dequeue skip it, so any address does.
  // Read through banksClient: anchor's fetchNullable goes through BankrunConnectionProxy,
  // which throws on a missing account rather than returning null.
  const refundFor = async (task: PublicKey) => {
    const data = await readAccount(ctx, task);
    return data && data.length > 0
      ? (tuktukProgram.coder.accounts.decode("taskV0", data)
          .rentRefund as PublicKey)
      : me;
  };

  const rentRefundMeta = (
    pubkey: PublicKey,
    isWritable = true
  ): AccountMeta => ({ pubkey, isWritable, isSigner: false });

  /**
   * Writes `rentRefund` onto the task. Tuktuk gives a task the payer that queued it or the task
   * queue, so any other rent refund is written straight to the ledger.
   */
  const nameRentRefund = async (task: PublicKey, rentRefund: PublicKey) =>
    overwriteAccountData(
      ctx,
      task,
      await tuktukProgram.coder.accounts.encode("taskV0", {
        ...(await tuktukProgram.account.taskV0.fetch(task)),
        rentRefund,
      })
    );

  /**
   * Frees both task addresses the top off recorded, leaving `next_task` / `next_hnt_task`
   * naming addresses no task occupies. A `schedule` is stored by the same update. Given
   * `remainingAccounts`, the update names `me` as both task rent refunds, so any other rent
   * refund has to come from the remaining accounts.
   */
  async function dequeueBothLegs(
    autoTopOff: PublicKey,
    schedule: string | null = null,
    remainingAccounts?: AccountMeta[]
  ) {
    const state = await program.account.autoTopOffV0.fetch(autoTopOff);
    await program.methods
      .updateAutoTopOffV0({
        schedule,
        threshold: null,
        hntThreshold: null,
        dcaSwapAmount: null,
        dcaIntervalSeconds: null,
        dcaInputPriceOracle: null,
      })
      .accounts({
        authority: me,
        payer: me,
        autoTopOff,
        taskQueue,
        nextTask: state.nextTask,
        nextHntTask: state.nextHntTask,
        taskRentRefund: remainingAccounts ? me : await refundFor(state.nextTask),
        hntTaskRentRefund: remainingAccounts
          ? me
          : await refundFor(state.nextHntTask),
        // The mint is not being changed, so the leg keeps the one it has.
        dcaMint: null,
        dcaMintAccount: null,
        currentDcaMintAccount: null,
      })
      .remainingAccounts(remainingAccounts ?? [])
      .rpc();
  }

  /**
   * Frees both task addresses and puts them back in the fields, leaving the top off naming
   * addresses no task occupies. That is the state a run leaves behind: it records the free
   * task it was handed, and the slot is reusable the moment that task is gone.
   */
  async function freeRecordedLegs(autoTopOff: PublicKey) {
    const { nextTask, nextHntTask } =
      await program.account.autoTopOffV0.fetch(autoTopOff);
    await dequeueBothLegs(autoTopOff);
    const state = await program.account.autoTopOffV0.fetch(autoTopOff);
    await overwriteAccountData(
      ctx,
      autoTopOff,
      await program.coder.accounts.encode("autoTopOffV0", {
        ...state,
        nextTask,
        nextHntTask,
      }),
    );
  }

  /**
   * Puts a task of the other authority's own making at `taskId`, carrying a top_off_hnt_v0 call
   * whose accounts this caller chose.
   */
  async function queueTopOffAt({
    autoTopOff,
    taskId,
    destination,
    swapPayerSeed = "dca_swap_payer",
    extraAccount,
  }: {
    autoTopOff: PublicKey;
    taskId: number;
    destination?: PublicKey;
    swapPayerSeed?: string;
    extraAccount?: PublicKey;
  }) {
    const seed = Buffer.from(swapPayerSeed);
    const [swapPayer, bump] = customSignerKey(taskQueue, [seed]);
    const state = await program.account.autoTopOffV0.fetch(autoTopOff);
    const dca = dcaKey(autoTopOff, dcaMint, hntMint, state.dcaIndex)[0];
    const instruction = await program.methods
      .topOffHntV0()
      .accounts({
        autoTopOff,
        taskQueue,
        hntAccount: state.hntAccount,
        hntMint,
        dcaMint,
        dcaMintAccount: state.dcaMintAccount,
        dcaInputPriceOracle: USDC_PRICE_FEED,
        hntPriceOracle: HNT_PRICE_FEED,
        dca,
        dcaInputAccount: getAssociatedTokenAddressSync(dcaMint, dca, true),
        dcaDestinationTokenAccount: destination ?? state.hntAccount,
        dcaCustomSigner: swapPayer,
      })
      .remainingAccounts(
        extraAccount
          ? [{ pubkey: extraAccount, isSigner: false, isWritable: false }]
          : []
      )
      .instruction();
    // compileTransaction leaves the account list out of the transaction; queue_task_v0 folds the
    // remaining accounts into it, which is what keeps the queued task inside a transaction size.
    const { transaction, remainingAccounts } = compileTransaction(
      [instruction],
      [[seed, Buffer.from([bump])]]
    );
    await tuktukProgram.methods
      .queueTaskV0({
        id: taskId,
        trigger: { now: {} },
        transaction: { compiledV0: [transaction] },
        crankReward: null,
        freeTasks: 2,
        description: "second hnt topoff",
      })
      .accounts({
        payer: me,
        queueAuthority: otherAuthority.publicKey,
        taskQueueAuthority: taskQueueAuthorityKey(
          taskQueue,
          otherAuthority.publicKey
        )[0],
        taskQueue,
        task: taskKey(taskQueue, taskId)[0],
      })
      .remainingAccounts(
        remainingAccounts.map((account) => ({
          ...account,
          isSigner: false,
          isWritable: false,
        }))
      )
      .signers([otherAuthority])
      .rpc();
    return taskKey(taskQueue, taskId)[0];
  }

  /**
   * Queues a memo task at each id. The transaction of a memo task names no top off.
   */
  async function queueMemoTasksAt(taskIds: number[]) {
    const { transaction, remainingAccounts } = compileTransaction(
      [createMemoInstruction("memo", [])],
      []
    );
    for (const id of taskIds) {
      await tuktukProgram.methods
        .queueTaskV0({
          id,
          trigger: { now: {} },
          transaction: { compiledV0: [transaction] },
          crankReward: null,
          freeTasks: 0,
          description: "memo",
        })
        .accounts({
          payer: me,
          queueAuthority: otherAuthority.publicKey,
          taskQueueAuthority: taskQueueAuthorityKey(
            taskQueue,
            otherAuthority.publicKey
          )[0],
          taskQueue,
          task: taskKey(taskQueue, id)[0],
        })
        .remainingAccounts(remainingAccounts)
        .signers([otherAuthority])
        .rpc();
    }
  }

  /**
   * Queues a memo task at each address the top off records. Returns those addresses.
   */
  async function memoTasksAtRecordedLegs(autoTopOff: PublicKey) {
    const { nextTask, nextHntTask } =
      await program.account.autoTopOffV0.fetch(autoTopOff);
    const own = await Promise.all(
      [nextTask, nextHntTask].map((task) =>
        tuktukProgram.account.taskV0.fetch(task)
      )
    );
    for (const task of own) {
      // Each task that schedule_task_v0 queued names the top off.
      expect(
        task.transaction.compiledV0![0].accounts.map((a) => a.toBase58())
      ).to.include(autoTopOff.toBase58());
    }
    await freeRecordedLegs(autoTopOff);
    await queueMemoTasksAt(own.map((task) => task.id));
    return { nextTask, nextHntTask };
  }

  // Every transaction in one bankrun context carries the same blockhash, so two cranks of the
  // same task address would sign identically and the second would be refused as already
  // processed. Counting the limit down keeps each one its own transaction, well above the
  // ~250k any run consumes.
  let crankBudget = 1400000;
  const crank = async (
    task: PublicKey,
    fetcher?: Parameters<typeof runTask>[0]["fetcher"]
  ) =>
    send([
      ComputeBudgetProgram.setComputeUnitLimit({ units: crankBudget-- }),
      ...(await runTask({
        program: tuktukProgram,
        task,
        crankTurner: me,
        fetcher,
      })),
    ]);

  const tokenBalance = async (account: PublicKey) =>
    AccountLayout.decode((await readAccount(ctx, account))!).amount;

  /** The DCA the HNT leg opened at `index`, decoded through tuktuk-dca's own IDL. */
  const dcaAt = async (autoTopOff: PublicKey, index: number) => {
    const dcaProgram = new anchor.Program(
      require("../target/idl/tuktuk_dca.json"),
      provider,
    );
    return dcaProgram.account.dcaV0.fetch(
      dcaKey(autoTopOff, dcaMint, hntMint, index)[0],
    ) as Promise<{ initialNumOrders: number; numOrders: number }>;
  };

  /**
   * The HNT one order buys, from the two feeds the leg reads and at the leg's own decimals.
   * Derived rather than assumed so a fixture can name a gap in whole orders.
   */
  async function hntPerOrder(swapAmount: anchor.BN): Promise<anchor.BN> {
    const { PythSolanaReceiver } =
      await import("@pythnetwork/pyth-solana-receiver");
    const receiver = new PythSolanaReceiver({
      connection: provider.connection,
      wallet: provider.wallet as anchor.Wallet,
    }).receiver;
    const decode = async (feed: PublicKey) =>
      receiver.coder.accounts.decode(
        "priceUpdateV2",
        (await readAccount(ctx, feed))!,
      ).priceMessage;
    const input = await decode(USDC_PRICE_FEED);
    const output = await decode(HNT_PRICE_FEED);
    const expoDiff = input.exponent - output.exponent;
    const scale = new anchor.BN(10).pow(new anchor.BN(Math.abs(expoDiff)));
    const product = swapAmount.mul(input.price);
    let perOrder: anchor.BN;
    if (expoDiff > 0) {
      perOrder = product.mul(scale).div(output.price);
    } else if (expoDiff < 0) {
      perOrder = product.div(output.price).div(scale);
    } else {
      perOrder = product.div(output.price);
    }
    // The DCA mint has 6 decimals against HNT's 8.
    return perOrder.muln(100);
  }

  it("fails the deprecated legacy close instruction with Deprecated", async () => {
    await expectDeprecated(provider, program.programId, "close_legacy_auto_top_off", 9);
  });

  // The control for the test below. Identical fixture but funded, so it establishes that
  // everything other than the rent shortfall is satisfied -- without it, "no DCA was created"
  // would pass just as well for a fixture that never reached the DCA at all.
  it("creates the DCA when it can fund the rent", async () => {
    // The swap payer must hold its own rent exemption on top of what the DCA consumes:
    // dc-auto-top sizes the DCA by dca_url.len() that tuktuk-dca does not allocate, so the
    // payer keeps that difference and a 0-data account below 890,880 lamports fails the
    // runtime's rent check. Production keeps it funded; the fixture has to as well.
    const { autoTopOff, hntTask } = await autoTopOffWith(50_000_000, 1_000_000_000);

    const task = await tuktukProgram.account.taskV0.fetch(hntTask);
    await warpTo(ctx, BigInt(task.trigger.timestamp![0].toString()) + 1n);
    const before = await program.account.autoTopOffV0.fetch(autoTopOff);
    await crank(hntTask);

    const after = await program.account.autoTopOffV0.fetch(autoTopOff);
    expect(
      after.nextHntTaskTime.toNumber(),
      "the leg should now be due at the slot after the one it just ran"
    ).to.be.greaterThan(before.nextHntTaskTime.toNumber());
    expect(after.dcaIndex).to.equal(1, "the slot should advance once per DCA");
    expect(after.dca.toBase58()).to.equal(
      dcaKey(autoTopOff, dcaMint, hntMint, 0)[0].toBase58(),
      "dca should name the DCA just created, not a slot that has since closed"
    );
    expect(
      await readAccount(ctx, dcaKey(autoTopOff, dcaMint, hntMint, 0)[0]),
      "the DCA should have been created in slot 0"
    ).to.not.equal(null);
  });

  describe("closing a DCA the refill leg created", () => {
    let autoTopOff: PublicKey;
    let dca: PublicKey;
    let dcaMintAccount: PublicKey;
    let closeAccounts: Record<string, PublicKey>;
    let dcaQueuedAt: anchor.BN;

    /** The DCA's task is gone: run, dequeued, or closed as stale. Its address stays on the DCA. */
    const emptyTheTask = () =>
      ctx.setAccount(closeAccounts.nextTask, {
        lamports: 0,
        data: Buffer.alloc(0),
        owner: SystemProgram.programId,
        executable: false,
      });

    beforeEach(async () => {
      const created = await autoTopOffWith(50_000_000, 1_000_000_000);
      autoTopOff = created.autoTopOff;
      const task = await tuktukProgram.account.taskV0.fetch(created.hntTask);
      await warpTo(ctx, BigInt(task.trigger.timestamp![0].toString()) + 1n);
      await crank(created.hntTask);

      dca = dcaKey(autoTopOff, dcaMint, hntMint, 0)[0];
      dcaMintAccount = getAssociatedTokenAddressSync(dcaMint, autoTopOff, true);
      const dcaAcc = await tuktukDcaProgram.account.dcaV0.fetch(dca);
      dcaQueuedAt = dcaAcc.queuedAt;

      const dcaQueueAuthority = dcaQueueAuthorityKey()[0];
      closeAccounts = {
        authority: me,
        autoTopOff,
        dca,
        dcaMint,
        dcaInputAccount: getAssociatedTokenAddressSync(dcaMint, dca, true),
        dcaMintAccount,
        queueAuthority: dcaQueueAuthority,
        taskQueueAuthority: taskQueueAuthorityKey(
          taskQueue,
          dcaQueueAuthority
        )[0],
        rentRefund: dcaAcc.rentRefund,
        taskQueue,
        nextTask: dcaAcc.nextTask,
      };
    });

    it("returns the unspent input and closes the DCA", async () => {
      emptyTheTask();
      const held = await tokenBalance(dcaMintAccount);
      const inDca = await tokenBalance(closeAccounts.dcaInputAccount);
      expect(Number(inDca)).to.be.greaterThan(
        0,
        "the DCA should be holding input"
      );

      await program.methods
        .closeDcaV0()
        .accountsPartial(closeAccounts)
        .rpc();

      expect((await tokenBalance(dcaMintAccount)).toString()).to.equal(
        (held + inDca).toString()
      );
      expect(await readAccount(ctx, dca)).to.equal(null);
    });

    /**
     * The closes parse the dao and its HNT mint and close the HNT and DC accounts, so point the
     * top off at real ones. The DCA leg is done with the test HNT mint by then.
     */
    async function makeClosable() {
      const state = await program.account.autoTopOffV0.fetch(autoTopOff);
      const info = (await provider.connection.getAccountInfo(autoTopOff))!;
      const data = await program.coder.accounts.encode("autoTopOffV0", {
        ...state,
        dataCredits: DATA_CREDITS,
        subDao: SUB_DAO,
        dao: DAO,
        dcMint: DC_MINT,
        hntMint: MAINNET_HNT_MINT,
        hntAccount: await ataWith(MAINNET_HNT_MINT, autoTopOff, 0n),
        escrowAccount: ESCROW_ACCOUNT,
        circuitBreaker: CIRCUIT_BREAKER,
        dcAccount: await ataWith(await createMint(0), autoTopOff, 0n),
      });
      ctx.setAccount(autoTopOff, { ...info, data });
    }

    const closeTheTopOff = () =>
      program.methods
        .closeAutoTopOffV1()
        .accounts({ autoTopOff, rentRefund: me, hntMint: MAINNET_HNT_MINT, dca })
        .rpc();

    it("refuses to close the top off while its DCA is open", async () => {
      await makeClosable();

      await expectError("DcaStillOpen", closeTheTopOff());
      await expectError(
        "DcaRequiresV1",
        program.methods
          .closeAutoTopOffV0()
          .accounts({ autoTopOff, rentRefund: me, hntMint: MAINNET_HNT_MINT })
          .rpc()
      );
      expect(await readAccount(ctx, autoTopOff)).to.not.equal(null);
    });

    it("closes the top off once its DCA is closed", async () => {
      emptyTheTask();
      await program.methods.closeDcaV0().accountsPartial(closeAccounts).rpc();
      await makeClosable();

      await closeTheTopOff();

      expect(await readAccount(ctx, autoTopOff)).to.equal(null);
    });

    it("refunds the DCA's task to the task queue with no remaining account", async () => {
      expect((await refundFor(closeAccounts.nextTask)).toBase58()).to.equal(
        taskQueue.toBase58()
      );
      const taskLamports = await lamportsOf(closeAccounts.nextTask);
      const queueBefore = await lamportsOf(taskQueue);

      await program.methods.closeDcaV0().accountsPartial(closeAccounts).rpc();

      expect(await readAccount(ctx, closeAccounts.nextTask)).to.equal(null);
      expect(await readAccount(ctx, dca)).to.equal(null);
      expect(await lamportsOf(taskQueue)).to.equal(queueBefore + taskLamports);
    });

    describe("with a task whose rent refund is no account of the instruction", () => {
      let rentRefund: PublicKey;

      const close = (remainingAccounts: AccountMeta[]) =>
        program.methods
          .closeDcaV0()
          .accountsPartial(closeAccounts)
          .remainingAccounts(remainingAccounts)
          .rpc();

      beforeEach(async () => {
        rentRefund = Keypair.generate().publicKey;
        await nameRentRefund(closeAccounts.nextTask, rentRefund);
      });

      it("refunds the task to a writable remaining account", async () => {
        const taskLamports = await lamportsOf(closeAccounts.nextTask);

        await close([rentRefundMeta(rentRefund)]);

        expect(await readAccount(ctx, closeAccounts.nextTask)).to.equal(null);
        expect(await readAccount(ctx, dca)).to.equal(null);
        expect(await lamportsOf(rentRefund)).to.equal(taskLamports);
      });

      it("fails when the rent refund is not passed", async () => {
        await expectError(DCA_RENT_REFUND_MISSING, close([]));
        expect(await readAccount(ctx, dca)).to.not.equal(null);
      });

      it("fails when the rent refund is a read-only remaining account", async () => {
        await expectError(
          DCA_RENT_REFUND_NOT_WRITABLE,
          close([rentRefundMeta(rentRefund, false)])
        );
        expect(await readAccount(ctx, dca)).to.not.equal(null);
      });
    });

    it("keeps a task that this DCA did not queue", async () => {
      // A task id is reusable once the task that held it is gone, so the address alone does
      // not say the task belongs to this DCA; `queued_at` does.
      const task = await tuktukProgram.account.taskV0.fetch(
        closeAccounts.nextTask
      );
      await overwriteAccountData(
        ctx,
        closeAccounts.nextTask,
        await tuktukProgram.coder.accounts.encode("taskV0", {
          ...task,
          queuedAt: dcaQueuedAt.addn(1),
        })
      );

      await program.methods.closeDcaV0().accountsPartial(closeAccounts).rpc();

      expect(
        await readAccount(ctx, closeAccounts.nextTask),
        "the other DCA's task should still be queued"
      ).to.not.equal(null);
      expect(await readAccount(ctx, dca), "the DCA should be closed").to.equal(
        null
      );
    });

    it("keeps a queued task that the DCA's signer does not sign", async () => {
      const task = await tuktukProgram.account.taskV0.fetch(
        closeAccounts.nextTask
      );
      const foreign = await tuktukProgram.coder.accounts.encode("taskV0", {
        ...task,
        transaction: {
          remoteV0: {
            ...task.transaction.remoteV0!,
            signer: Keypair.generate().publicKey,
          },
        },
      });
      await overwriteAccountData(ctx, closeAccounts.nextTask, foreign);

      await program.methods.closeDcaV0().accountsPartial(closeAccounts).rpc();

      expect(
        await readAccount(ctx, closeAccounts.nextTask),
        "the other task should still be queued"
      ).to.deep.equal(foreign);
      expect(await readAccount(ctx, dca), "the DCA should be closed").to.equal(
        null
      );
    });

    it("leaves a task larger than the decode limit queued", async () => {
      // A compiled transaction with 90 account keys, no instructions and no signer seeds. It is
      // written onto the task directly.
      const largeTransaction = Buffer.concat([
        Buffer.from([0, 0, 0, 0, 90, 0, 0, 0]),
        Buffer.alloc(32 * 90, 7),
        Buffer.alloc(8),
      ]);
      const own = (await readAccount(ctx, closeAccounts.nextTask))!;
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
      await overwriteAccountData(ctx, closeAccounts.nextTask, large);

      await program.methods.closeDcaV0().accountsPartial(closeAccounts).rpc();

      expect(await readAccount(ctx, closeAccounts.nextTask)).to.deep.equal(
        large
      );
      expect(await readAccount(ctx, dca), "the DCA should be closed").to.equal(
        null
      );
    });

    it("refuses a signer that is not the top off's authority", async () => {
      const stranger = Keypair.generate();
      await expectAnchorError(
        provider.sendAndConfirm(
          new Transaction().add(
            await program.methods
              .closeDcaV0()
              .accountsPartial({ ...closeAccounts, authority: stranger.publicKey })
              .instruction()
          ),
          [stranger]
        ),
        "ConstraintHasOne"
      );
    });

    it("refuses a token destination other than the top off's own", async () => {
      const stranger = Keypair.generate().publicKey;
      const strangerAccount = await ataWith(dcaMint, stranger, 0n);
      await expectAnchorError(
        program.methods
          .closeDcaV0()
          .accountsPartial({ ...closeAccounts, dcaMintAccount: strangerAccount })
          .rpc(),
        "ConstraintHasOne"
      );
    });
  });

  describe("refusing a lend from any task but the DCA service's", () => {
    let dca: PublicKey;
    let dcaTask: PublicKey;
    let strangerAccount: PublicKey;

    beforeEach(async () => {
      const { autoTopOff, hntTask } = await autoTopOffWith(
        50_000_000,
        1_000_000_000
      );
      const leg = await tuktukProgram.account.taskV0.fetch(hntTask);
      await warpTo(ctx, BigInt(leg.trigger.timestamp![0].toString()) + 1n);
      await crank(hntTask);
      dca = dcaKey(autoTopOff, dcaMint, hntMint, 0)[0];
      dcaTask = (await tuktukDcaProgram.account.dcaV0.fetch(dca)).nextTask;
      strangerAccount = await ataWith(
        dcaMint,
        Keypair.generate().publicKey,
        0n
      );
    });

    /**
     * Frees the recorded address and lets the other authority queue `transaction` there. The
     * clock does not move, so the new task carries the `queued_at` the DCA recorded.
     */
    const reoccupy = async (
      transaction: anchor.IdlTypes<Tuktuk>["transactionSourceV0"],
      remainingAccounts: AccountMeta[] = []
    ) => {
      const own = await tuktukProgram.account.taskV0.fetch(dcaTask);
      const accounts = {
        queueAuthority: otherAuthority.publicKey,
        taskQueueAuthority: taskQueueAuthorityKey(
          taskQueue,
          otherAuthority.publicKey
        )[0],
        taskQueue,
        task: dcaTask,
      };
      await tuktukProgram.methods
        .dequeueTaskV0()
        .accounts({ ...accounts, rentRefund: own.rentRefund })
        .signers([otherAuthority])
        .rpc();
      await tuktukProgram.methods
        .queueTaskV0({
          id: own.id,
          trigger: { now: {} },
          transaction,
          crankReward: null,
          freeTasks: 0,
          description: "second dca task",
        })
        .accounts({ payer: me, ...accounts })
        .remainingAccounts(
          remainingAccounts.map((account) => ({
            ...account,
            isSigner: false,
            isWritable: false,
          }))
        )
        .signers([otherAuthority])
        .rpc();
    };

    const lendTo = (lendDestination: PublicKey) =>
      tuktukDcaProgram.methods
        .lendV0()
        .accounts({ dca, lendDestination })
        .instruction();

    /** Answers a remote task's fetch with `instructions` signed by `signer`, in place of its url. */
    const signedBy =
      (
        signer: Keypair,
        instructions: TransactionInstruction[]
      ): NonNullable<Parameters<typeof runTask>[0]["fetcher"]> =>
      async ({ task, taskQueuedAt }) => {
        const { transaction, remainingAccounts } = compileTransaction(
          instructions,
          []
        );
        const remoteTaskTransaction = await RemoteTaskTransactionV0.serialize(
          tuktukProgram.coder.accounts,
          new RemoteTaskTransactionV0({
            task,
            taskQueuedAt,
            transaction: {
              ...transaction,
              accounts: remainingAccounts.map((account) => account.pubkey),
            },
          })
        );
        return {
          remoteTaskTransaction,
          remainingAccounts,
          signature: Buffer.from(
            sign.detached(
              Uint8Array.from(remoteTaskTransaction),
              signer.secretKey
            )
          ),
        };
      };

    it("refuses a lend from a compiled task at the DCA's task slot", async () => {
      const { transaction, remainingAccounts } = compileTransaction(
        [await lendTo(strangerAccount)],
        []
      );
      await reoccupy({ compiledV0: [transaction] }, remainingAccounts);

      await expectError(DCA_INVALID_CPI_CONTEXT, crank(dcaTask));
    });

    it("refuses a remote task signed by another key", async () => {
      const otherSigner = Keypair.generate();
      await reoccupy({
        remoteV0: {
          url: `${DCA_TEST_URL}/${dca.toBase58()}`,
          signer: otherSigner.publicKey,
        },
      });

      await expectError(
        DCA_INVALID_SIGNER,
        crank(dcaTask, signedBy(otherSigner, [await lendTo(strangerAccount)]))
      );
    });

    it("refuses a lend from a remote task at another DCA's url", async () => {
      const otherDca = Keypair.generate().publicKey;
      await reoccupy({
        remoteV0: {
          url: `${DCA_TEST_URL}/${otherDca.toBase58()}`,
          signer: DCA_TEST_SIGNER.publicKey,
        },
      });

      await expectError(
        DCA_INVALID_URL,
        crank(
          dcaTask,
          signedBy(DCA_TEST_SIGNER, [await lendTo(strangerAccount)])
        )
      );
    });
  });

  it("skips the DCA rather than reverting when the USDC is short", async () => {
    // initialize_dca_nested_v0 moves the whole run's USDC up front, so a short balance fails
    // the transfer, fails the CPI, and reverts the run -- which never reschedules. The DCA is
    // sized against a 20 HNT gap, so a single unit of dca_mint cannot cover any of it.
    const { autoTopOff, hntTask } = await autoTopOffWith(50_000_000, 1_000_000_000, 1n);

    const task = await tuktukProgram.account.taskV0.fetch(hntTask);
    await warpTo(ctx, BigInt(task.trigger.timestamp![0].toString()) + 1n);
    const before = await lamportsOf(autoTopOff);
    await crank(hntTask);

    // The reward was debited for two tasks because a DCA was wanted; one task was returned,
    // so exactly one min_crank_reward (1 in this queue) should have left the account.
    expect(await lamportsOf(autoTopOff)).to.equal(
      before - 1,
      "the unused task's crank reward should have been returned"
    );

    const after = await program.account.autoTopOffV0.fetch(autoTopOff);
    expect(after.nextHntTask.toBase58()).to.not.equal(
      autoTopOff.toBase58(),
      "leg should have rescheduled itself rather than stopping"
    );
    expect(after.dcaIndex).to.equal(
      0,
      "no DCA was created, so the slot should not advance"
    );
    expect(
      await readAccount(ctx, dcaKey(autoTopOff, dcaMint, hntMint, 0)[0]),
      "no DCA account should exist"
    ).to.equal(null);
  });

  // A stored dca_signer or dca_url that does not name the pinned DCA service fails the CPI
  // into tuktuk-dca, which reverts the run.
  async function expectDcaRejected(
    pin: { dcaUrl?: string; dcaSigner?: PublicKey },
    errorName: string
  ) {
    const { hntTask } = await autoTopOffWith(
      50_000_000,
      1_000_000_000,
      1_000_000_000n,
      pin
    );
    const task = await tuktukProgram.account.taskV0.fetch(hntTask);
    await warpTo(ctx, BigInt(task.trigger.timestamp![0].toString()) + 1n);
    await expectAnchorError(crank(hntTask), errorName);
  }

  it("refuses a DCA whose signer is not the pinned one", async () => {
    await expectDcaRejected(
      { dcaSigner: Keypair.generate().publicKey },
      "InvalidDcaSigner"
    );
  });

  it("refuses a DCA whose url only shares the pinned prefix", async () => {
    await expectDcaRejected(
      { dcaUrl: `${DCA_TEST_URL}.other.example` },
      "InvalidDcaUrl"
    );
  });

  it("skips the DCA rather than debiting past rent exemption", async () => {
    // A DCA refunds its rent when it drains and closes, so this only bites once one has been
    // abandoned and the replacement has to find rent again. Debiting anyway fails the run,
    // and a failed run never reschedules, so the leg would stop for want of ~0.008 SOL.
    // 1000 lamports covers the crank reward (2) and nothing near the DCA's rent.
    const { autoTopOff, hntTask } = await autoTopOffWith(1000);

    const task = await tuktukProgram.account.taskV0.fetch(hntTask);
    await warpTo(ctx, BigInt(task.trigger.timestamp![0].toString()) + 1n);
    await crank(hntTask);

    const after = await program.account.autoTopOffV0.fetch(autoTopOff);
    expect(after.nextHntTask.toBase58()).to.not.equal(
      autoTopOff.toBase58(),
      "leg should have rescheduled itself rather than stopping"
    );
    expect(after.dcaIndex).to.equal(
      0,
      "no DCA was created, so the slot should not advance"
    );
    expect(
      await readAccount(ctx, dcaKey(autoTopOff, dcaMint, hntMint, 0)[0]),
      "no DCA account should exist"
    ).to.equal(null);
  });

  describe("a second task at the address the HNT leg recorded", () => {
    /**
     * Frees the recorded address and lets the other authority put its own task there, so the
     * only thing the run has going for it is that the address matches.
     */
    async function reoccupy(
      options: { destination?: PublicKey; swapPayerSeed?: string } = {}
    ) {
      const { autoTopOff, hntTaskId } = await autoTopOffWith(
        50_000_000,
        1_000_000_000
      );
      const { nextHntTaskTime } = await program.account.autoTopOffV0.fetch(
        autoTopOff
      );
      await freeRecordedLegs(autoTopOff);
      const task = await queueTopOffAt({ autoTopOff, taskId: hntTaskId, ...options });
      return { autoTopOff, task, dueAt: BigInt(nextHntTaskTime.toString()) };
    }

    it("does not run before the leg is due", async () => {
      // Every other account is the one the top off itself would have named, so the time is the
      // only thing left to reject it on.
      const { task } = await reoccupy();
      await expectError("TaskNotDue", crank(task));
    });

    it("does not send the DCA output anywhere but the top off's HNT account", async () => {
      const destination = await ataWith(hntMint, Keypair.generate().publicKey, 0n);
      const { task, dueAt } = await reoccupy({ destination });
      await warpTo(ctx, dueAt + 1n);
      await expectError("InvalidDcaDestination", crank(task));
    });

    it("does not pay DCA rent to a signer other than the queue's swap payer", async () => {
      const { task, dueAt } = await reoccupy({ swapPayerSeed: "other_payer" });
      await warpTo(ctx, dueAt + 1n);
      await expectError("ConstraintSeeds", crank(task));
    });

    it("does not record a next task that is not the free task tuktuk was given", async () => {
      // The extra account lands ahead of the free tasks tuktuk appends, so remaining_accounts[0]
      // is a live account rather than the free task this run's own ids name.
      const { autoTopOff, hntTaskId } = await autoTopOffWith(
        50_000_000,
        1_000_000_000
      );
      const { nextHntTaskTime } = await program.account.autoTopOffV0.fetch(
        autoTopOff
      );
      await freeRecordedLegs(autoTopOff);
      const task = await queueTopOffAt({
        autoTopOff,
        taskId: hntTaskId,
        extraAccount: autoTopOff,
      });
      await warpTo(ctx, BigInt(nextHntTaskTime.toString()) + 1n);
      await expectError("InvalidFreeTask", crank(task));
    });
  });

  describe("sizing the refill", () => {
    const swapAmount = new anchor.BN(250_000000);

    /**
     * A top off whose gap is exactly `orders` orders wide, so the order count the leg derives
     * from the gap is that number and any smaller count is a cap the leg applied.
     */
    async function gapOf(
      orders: number,
      overrides: Record<string, unknown> = {},
      dcaMintFunding = 1_000_000_000n,
      swapPayerLamports = 1_000_000_000,
    ) {
      const perOrder = await hntPerOrder(swapAmount);
      return autoTopOffWith(50_000_000, swapPayerLamports, dcaMintFunding, {
        dcaSwapAmount: swapAmount,
        // The fixture funds the HNT account with 10 HNT.
        hntThreshold: new anchor.BN(10_00000000).add(perOrder.muln(orders)),
        ...overrides,
      });
    }

    it("buys the orders the balance covers rather than skipping the refill", async () => {
      // Daily, so the slot is 86400 seconds and at a 300 second interval leaves room for far
      // more than ten orders: the balance is the only cap that can bind here.
      const affordable = 3;
      const { autoTopOff, hntTask } = await gapOf(
        10,
        {},
        BigInt(swapAmount.muln(affordable).toString()),
      );
      const state = await program.account.autoTopOffV0.fetch(autoTopOff);
      const before = await tokenBalance(state.dcaMintAccount);

      const task = await tuktukProgram.account.taskV0.fetch(hntTask);
      await warpTo(ctx, BigInt(task.trigger.timestamp![0].toString()) + 1n);
      await crank(hntTask);

      const dca = await dcaAt(autoTopOff, 0);
      expect(dca.initialNumOrders).to.equal(
        affordable,
        "the DCA should carry every order the balance covers",
      );
      expect(
        (before - (await tokenBalance(state.dcaMintAccount))).toString(),
      ).to.equal(
        swapAmount.muln(affordable).toString(),
        "the DCA should have taken one swap amount per order",
      );
    });

    it("buys no more orders than come due before the next run", async () => {
      // Hourly, so the slot the leg is about to schedule is 3600 seconds wide.
      const { autoTopOff, hntTask } = await gapOf(
        10,
        { schedule: padded("0 0 * * * *", 128) },
        BigInt(swapAmount.muln(10).toString()),
      );
      const task = await tuktukProgram.account.taskV0.fetch(hntTask);
      // 1500 seconds short of the next slot, against a 300 second order interval.
      await warpTo(
        ctx,
        BigInt(task.trigger.timestamp![0].toString()) + 3600n - 1500n,
      );
      await crank(hntTask);

      const dca = await dcaAt(autoTopOff, 0);
      expect(dca.initialNumOrders).to.equal(
        5,
        "1500 seconds at 300 per order is five orders",
      );
    });

    it("still buys the order that fires now when the interval outlasts the slot", async () => {
      // Hourly again, but a 7200 second order interval is wider than the 1500 seconds left in
      // the slot, so only the order that fires straight away comes due before the next run.
      const { autoTopOff, hntTask } = await gapOf(
        10,
        {
          schedule: padded("0 0 * * * *", 128),
          dcaIntervalSeconds: new anchor.BN(7200),
        },
        BigInt(swapAmount.muln(10).toString()),
      );
      const task = await tuktukProgram.account.taskV0.fetch(hntTask);
      await warpTo(
        ctx,
        BigInt(task.trigger.timestamp![0].toString()) + 3600n - 1500n,
      );
      await crank(hntTask);

      const dca = await dcaAt(autoTopOff, 0);
      expect(dca.initialNumOrders).to.equal(
        1,
        "the first order fires now, so one order always fits the slot",
      );
    });

    it("buys no more orders than a DCA may hold", async () => {
      // Daily, and a 60 second interval leaves room for 1440 orders, so neither the slot nor
      // the balance caps a gap that is 1001 orders wide.
      const { autoTopOff, hntTask } = await gapOf(
        1001,
        { dcaIntervalSeconds: new anchor.BN(60) },
        BigInt(swapAmount.muln(1001).toString()),
      );
      const task = await tuktukProgram.account.taskV0.fetch(hntTask);
      await warpTo(ctx, BigInt(task.trigger.timestamp![0].toString()) + 1n);
      await crank(hntTask);

      const dca = await dcaAt(autoTopOff, 0);
      expect(dca.initialNumOrders).to.equal(
        1000,
        "a DCA holds at most 1000 orders",
      );
    });

    it("pays a crank reward for each order after the first", async () => {
      const setMinCrankReward = (lamports: number) =>
        tuktukProgram.methods
          .updateTaskQueueV0({
            minCrankReward: new anchor.BN(lamports),
            capacity: null,
            lookupTables: null,
            updateAuthority: null,
            staleTaskAge: null,
          })
          .accountsPartial({ payer: me, updateAuthority: me, taskQueue })
          .rpc();

      /** What a run that opens a DCA of `orders` orders takes from the top off. */
      const spentOn = async (orders: number) => {
        // The swap payer holds less than the DCA's rent, so the top off pays the difference.
        // It is below its own rent exemption before and after the run, which is the one state
        // the runtime lets its balance fall in.
        const { autoTopOff, hntTask } = await gapOf(
          orders,
          {},
          BigInt(swapAmount.muln(orders).toString()),
          500_000,
        );
        const task = await tuktukProgram.account.taskV0.fetch(hntTask);
        await warpTo(ctx, BigInt(task.trigger.timestamp![0].toString()) + 1n);
        const before = await lamportsOf(autoTopOff);
        await crank(hntTask);
        expect((await dcaAt(autoTopOff, 0)).initialNumOrders).to.equal(orders);
        return before - (await lamportsOf(autoTopOff));
      };

      // More than a lamport, so a reward paid per order differs from a count of orders.
      const reward = 7;
      await setMinCrankReward(reward);
      try {
        const oneOrder = await spentOn(1);
        const fourOrders = await spentOn(4);
        expect(fourOrders - oneOrder).to.equal(
          3 * reward,
          "three further orders are three further crank rewards",
        );
      } finally {
        await setMinCrankReward(1);
      }
    });

    it("never leaves the swap payer below its own rent exemption", async () => {
      // A first run measures the DCA's size, so the second can set the payer to one lamport
      // short of its rent exemption past what a one-order DCA takes.
      const measured = await gapOf(1);
      const measuredTask = await tuktukProgram.account.taskV0.fetch(
        measured.hntTask
      );
      await warpTo(
        ctx,
        BigInt(measuredTask.trigger.timestamp![0].toString()) + 1n
      );
      await crank(measured.hntTask);
      const dcaSize = (await readAccount(
        ctx,
        dcaKey(measured.autoTopOff, dcaMint, hntMint, 0)[0]
      ))!.length;
      const rentOf = (bytes: number) =>
        provider.connection.getMinimumBalanceForRentExemption(bytes);
      const r0 = await rentOf(0);
      // One order, so the DCA holds no crank rewards.
      const totalRent = (await rentOf(dcaSize)) + (await rentOf(165));

      const { autoTopOff, hntTask } = await gapOf(
        1,
        {},
        1_000_000_000n,
        totalRent + r0 - 1
      );
      const task = await tuktukProgram.account.taskV0.fetch(hntTask);
      await warpTo(ctx, BigInt(task.trigger.timestamp![0].toString()) + 1n);
      await crank(hntTask);

      expect((await dcaAt(autoTopOff, 0)).initialNumOrders).to.equal(1);
      const [swapPayer] = customSignerKey(taskQueue, [
        Buffer.from("dca_swap_payer"),
      ]);
      const left = await lamportsOf(swapPayer);
      expect(
        left === 0 || left >= r0,
        `the swap payer holds ${left}, below its rent exemption of ${r0}`
      ).to.equal(true);
    });

    it("buys the orders the SOL pays crank rewards for rather than skipping", async () => {
      const setMinCrankReward = (lamports: number) =>
        tuktukProgram.methods
          .updateTaskQueueV0({
            minCrankReward: new anchor.BN(lamports),
            capacity: null,
            lookupTables: null,
            updateAuthority: null,
            staleTaskAge: null,
          })
          .accountsPartial({ payer: me, updateAuthority: me, taskQueue })
          .rpc();

      // A reward far above the DCA's rents, so the count does not hang on their exact size.
      // The run pays two rewards for its own tasks out of 5.5, which leaves 3.5 for the DCA:
      // its rents and the rewards of three orders after the first.
      const reward = 100_000_000;
      await setMinCrankReward(reward);
      try {
        // The balance buys all ten orders, so only the SOL can cap the count.
        const { autoTopOff, hntTask } = await gapOf(
          10,
          {},
          BigInt(swapAmount.muln(10).toString()),
          0
        );
        const rentExempt =
          await provider.connection.getMinimumBalanceForRentExemption(
            (await readAccount(ctx, autoTopOff))!.length
          );
        const before = await ctx.banksClient.getAccount(autoTopOff);
        ctx.setAccount(autoTopOff, {
          lamports: rentExempt + 5.5 * reward,
          data: before!.data,
          owner: new PublicKey(before!.owner),
          executable: before!.executable,
        });

        const task = await tuktukProgram.account.taskV0.fetch(hntTask);
        await warpTo(ctx, BigInt(task.trigger.timestamp![0].toString()) + 1n);
        await crank(hntTask);

        expect((await dcaAt(autoTopOff, 0)).initialNumOrders).to.equal(
          4,
          "the DCA should carry the orders the SOL pays crank rewards for"
        );
      } finally {
        await setMinCrankReward(1);
      }
    });

    it("raises an interval below the DCA minimum to it", async () => {
      // An interval of 0 written straight to the account, as no instruction would store it.
      const { autoTopOff, hntTask } = await gapOf(2, {
        dcaIntervalSeconds: new anchor.BN(0),
      });
      const task = await tuktukProgram.account.taskV0.fetch(hntTask);
      await warpTo(ctx, BigInt(task.trigger.timestamp![0].toString()) + 1n);
      await crank(hntTask);

      const dca = (await dcaAt(autoTopOff, 0)) as unknown as {
        intervalSeconds: anchor.BN;
      };
      // MIN_INTERVAL_SECONDS of a TESTING build.
      expect(dca.intervalSeconds.toNumber()).to.equal(1);
    });
  });

  describe("an hourly schedule set a quarter hour before midnight UTC", () => {
    it("schedules the next run for midnight", async () => {
      // A fixed mid-month day, so the result does not depend on where earlier tests left the
      // clock. The suite's clock is put back afterwards for the tests that follow.
      // 2026-09-14 23:45:00 UTC, and the midnight that follows it.
      const quarterToMidnight = 1_789_429_500n;
      const midnight = 1_789_430_400n;
      const suiteClock = (await ctx.banksClient.getClock()).unixTimestamp;
      await warpTo(ctx, quarterToMidnight);
      try {
        const { autoTopOff } = await autoTopOffWith(50_000_000, 1_000_000_000);
        await dequeueBothLegs(autoTopOff, "0 0 * * * *");
        await scheduleBothLegs(autoTopOff);

        const scheduled = await program.account.autoTopOffV0.fetch(autoTopOff);
        expect(scheduled.nextTaskTime.toString()).to.equal(midnight.toString());
      } finally {
        await warpTo(ctx, suiteClock);
      }
    });
  });

  describe("an update that dequeues both legs", () => {
    it("leaves both legs unscheduled, so they can be scheduled again", async () => {
      const { autoTopOff } = await autoTopOffWith(50_000_000, 1_000_000_000);
      await dequeueBothLegs(autoTopOff);

      const after = await program.account.autoTopOffV0.fetch(autoTopOff);
      expect(after.nextTask.toBase58()).to.equal(
        autoTopOff.toBase58(),
        "the dequeued DC task should read as nothing scheduled",
      );
      expect(after.nextHntTask.toBase58()).to.equal(
        autoTopOff.toBase58(),
        "the dequeued HNT task should read as nothing scheduled",
      );

      const { taskId, hntTaskId } = await scheduleBothLegs(autoTopOff);

      const scheduled = await program.account.autoTopOffV0.fetch(autoTopOff);
      expect(scheduled.nextTask.toBase58()).to.equal(
        taskKey(taskQueue, taskId)[0].toBase58(),
      );
      expect(scheduled.nextHntTask.toBase58()).to.equal(
        taskKey(taskQueue, hntTaskId)[0].toBase58(),
      );
    });

    it("leaves tasks whose transaction does not name the top off queued", async () => {
      const { autoTopOff } = await autoTopOffWith(50_000_000, 1_000_000_000);
      const { nextTask, nextHntTask } = await memoTasksAtRecordedLegs(autoTopOff);
      const task = await readAccount(ctx, nextTask);
      const hntTask = await readAccount(ctx, nextHntTask);
      expect(task).to.not.equal(null);
      expect(hntTask).to.not.equal(null);

      await dequeueBothLegs(autoTopOff);

      expect(await readAccount(ctx, nextTask)).to.deep.equal(task);
      expect(await readAccount(ctx, nextHntTask)).to.deep.equal(hntTask);
      const after = await program.account.autoTopOffV0.fetch(autoTopOff);
      expect(after.nextTask.toBase58()).to.equal(autoTopOff.toBase58());
      expect(after.nextHntTask.toBase58()).to.equal(autoTopOff.toBase58());
    });

    for (const { leg, field } of LEGS) {
      describe(`with a ${leg} task whose rent refund is no account of the instruction`, () => {
        let autoTopOff: PublicKey;
        let task: PublicKey;
        let rentRefund: PublicKey;

        beforeEach(async () => {
          autoTopOff = (await autoTopOffWith(50_000_000, 1_000_000_000)).autoTopOff;
          task = (await program.account.autoTopOffV0.fetch(autoTopOff))[field];
          rentRefund = Keypair.generate().publicKey;
          await nameRentRefund(task, rentRefund);
        });

        it("refunds the task to a writable remaining account", async () => {
          const taskLamports = await lamportsOf(task);

          await dequeueBothLegs(autoTopOff, null, [rentRefundMeta(rentRefund)]);

          expect(await readAccount(ctx, task)).to.equal(null);
          expect(await lamportsOf(rentRefund)).to.equal(taskLamports);
        });

        it("fails when the rent refund is not passed", async () => {
          await expectError(RENT_REFUND_MISSING, dequeueBothLegs(autoTopOff, null, []));
          expect(await readAccount(ctx, task)).to.not.equal(null);
        });

        it("fails when the rent refund is a read-only remaining account", async () => {
          await expectError(
            RENT_REFUND_NOT_WRITABLE,
            dequeueBothLegs(autoTopOff, null, [rentRefundMeta(rentRefund, false)])
          );
          expect(await readAccount(ctx, task)).to.not.equal(null);
        });
      });
    }

    it("leaves the DCA mint alone when it is not passed", async () => {
      const { autoTopOff } = await autoTopOffWith(50_000_000, 1_000_000_000);
      const before = await program.account.autoTopOffV0.fetch(autoTopOff);
      await dequeueBothLegs(autoTopOff);

      const after = await program.account.autoTopOffV0.fetch(autoTopOff);
      expect(after.dcaMint.toBase58()).to.equal(before.dcaMint.toBase58());
      expect(after.dcaMintAccount.toBase58()).to.equal(
        before.dcaMintAccount.toBase58(),
      );
    });

    /** The update, with every argument and optional account the caller chooses. */
    async function update(
      autoTopOff: PublicKey,
      args: Record<string, unknown>,
      accounts: Record<string, unknown>,
    ) {
      const state = await program.account.autoTopOffV0.fetch(autoTopOff);
      await program.methods
        .updateAutoTopOffV0({
          schedule: null,
          threshold: null,
          hntThreshold: null,
          dcaSwapAmount: null,
          dcaIntervalSeconds: null,
          dcaInputPriceOracle: null,
          ...args,
        } as any)
        .accounts({
          authority: me,
          payer: me,
          autoTopOff,
          taskQueue,
          nextTask: state.nextTask,
          nextHntTask: state.nextHntTask,
          taskRentRefund: me,
          hntTaskRentRefund: me,
          dcaMint: null,
          dcaMintAccount: null,
          currentDcaMintAccount: null,
          ...accounts,
        })
        .rpc();
    }

    it("refuses an interval below the tuktuk-dca minimum", async () => {
      // The minimum of a TESTING build is one second.
      const { autoTopOff } = await autoTopOffWith(50_000_000, 1_000_000_000, 0n);
      await expectError(
        "InvalidDcaInterval",
        update(autoTopOff, { dcaIntervalSeconds: new anchor.BN(0) }, {}),
      );
    });

    it("refuses a mint without the account it is spent from", async () => {
      const { autoTopOff } = await autoTopOffWith(50_000_000, 1_000_000_000, 0n);
      const state = await program.account.autoTopOffV0.fetch(autoTopOff);
      await expectError(
        "IncompleteDcaMintChange",
        update(
          autoTopOff,
          {},
          {
            dcaMint: await createMint(6),
            dcaMintAccount: null,
            currentDcaMintAccount: state.dcaMintAccount,
          },
        ),
      );
    });

    it("refuses an account the top off does not own", async () => {
      const { autoTopOff } = await autoTopOffWith(50_000_000, 1_000_000_000, 0n);
      const state = await program.account.autoTopOffV0.fetch(autoTopOff);
      const newMint = await createMint(6);
      await expectError(
        "ConstraintTokenOwner",
        update(
          autoTopOff,
          {},
          {
            dcaMint: newMint,
            dcaMintAccount: await ataWith(newMint, me, 0n),
            currentDcaMintAccount: state.dcaMintAccount,
          },
        ),
      );
    });
  });

  describe("moving the DCA mint", () => {
    /** Points the leg at `newMint`, handing back the account it spends from today. */
    async function changeMintTo(autoTopOff: PublicKey, newMint: PublicKey) {
      const state = await program.account.autoTopOffV0.fetch(autoTopOff);
      await program.methods
        .updateAutoTopOffV0({
          schedule: null,
          threshold: null,
          hntThreshold: null,
          dcaSwapAmount: null,
          dcaIntervalSeconds: null,
          dcaInputPriceOracle: null,
        })
        .accounts({
          authority: me,
          payer: me,
          autoTopOff,
          taskQueue,
          nextTask: state.nextTask,
          nextHntTask: state.nextHntTask,
          taskRentRefund: me,
          hntTaskRentRefund: me,
          dcaMint: newMint,
          dcaMintAccount: getAssociatedTokenAddressSync(
            newMint,
            autoTopOff,
            true,
          ),
          currentDcaMintAccount: state.dcaMintAccount,
        })
        .rpc();
    }

    it("refuses while the account it spends from still holds a balance", async () => {
      const { autoTopOff } = await autoTopOffWith(
        50_000_000,
        1_000_000_000,
        1_000_000_000n,
      );
      await expectError(
        "DcaMintAccountNotEmpty",
        changeMintTo(autoTopOff, await createMint(6)),
      );
    });

    // The control for the test above: the same change, differing only in the balance left
    // behind, so the refusal there is the balance and not the rest of the fixture.
    it("moves both fields once that account is empty", async () => {
      const { autoTopOff } = await autoTopOffWith(
        50_000_000,
        1_000_000_000,
        0n,
      );
      const newMint = await createMint(6);
      await changeMintTo(autoTopOff, newMint);

      const after = await program.account.autoTopOffV0.fetch(autoTopOff);
      expect(after.dcaMint.toBase58()).to.equal(newMint.toBase58());
      expect(after.dcaMintAccount.toBase58()).to.equal(
        getAssociatedTokenAddressSync(newMint, autoTopOff, true).toBase58(),
      );
    });
  });

  describe("closing the top off", () => {
    /**
     * A top off close_auto_top_off_v1 accepts, with both legs queued by `payer`, or by `me`
     * without one. The close parses the dao and its HNT mint and closes the HNT and DC accounts,
     * so each is a real account.
     */
    async function closableAutoTopOff(payer?: Keypair, dcBalance = 0n) {
      const [autoTopOff] = autoTopOffKey(DELEGATED_DATA_CREDITS, me);
      const { autoTopOff: created } = await autoTopOffWith(
        50_000_000,
        1_000_000_000,
        1_000_000_000n,
        {
          delegatedDataCredits: DELEGATED_DATA_CREDITS,
          dataCredits: DATA_CREDITS,
          subDao: SUB_DAO,
          dao: DAO,
          dcMint: DC_MINT,
          hntMint: MAINNET_HNT_MINT,
          hntAccount: await ataWith(MAINNET_HNT_MINT, autoTopOff, 0n),
          escrowAccount: ESCROW_ACCOUNT,
          circuitBreaker: CIRCUIT_BREAKER,
          dcAccount: await ataWith(await createMint(0), autoTopOff, dcBalance),
        }
      );
      expect(created.toBase58()).to.equal(autoTopOff.toBase58());
      if (!payer) return autoTopOff;
      // The fixture queued both legs as `me`, which also pays for the close. Queue them again
      // as `payer`, so the refund lands on an account the close moves nothing else through.
      await send([
        SystemProgram.transfer({
          fromPubkey: me,
          toPubkey: payer.publicKey,
          lamports: 1_000_000_000,
        }),
      ]);
      await dequeueBothLegs(autoTopOff);
      await scheduleBothLegs(autoTopOff, payer);
      return autoTopOff;
    }

    /**
     * What tuktuk holds in a task, and so what a dequeue refunds: rent exemption for the task's
     * size, and its crank reward, which is this queue's min_crank_reward of 1.
     */
    const lamportsHeldBy = async (task: PublicKey) =>
      (await provider.connection.getMinimumBalanceForRentExemption(
        (await readAccount(ctx, task))!.length
      )) + 1;

    const closeTopOff = async (
      autoTopOff: PublicKey,
      remainingAccounts: AccountMeta[] = []
    ) =>
      program.methods
        .closeAutoTopOffV1()
        .accounts({
          autoTopOff,
          rentRefund: me,
          hntMint: MAINNET_HNT_MINT,
          dca: (await program.account.autoTopOffV0.fetch(autoTopOff)).dca,
        })
        .remainingAccounts(remainingAccounts)
        .rpc();

    describe("with the deprecated close_auto_top_off_v0", () => {
      const closeTopOffV0 = (autoTopOff: PublicKey) =>
        program.methods
          .closeAutoTopOffV0()
          .accounts({
            autoTopOff,
            rentRefund: me,
            hntMint: MAINNET_HNT_MINT,
          })
          .rpc();

      it("closes a top off whose DC account is empty", async () => {
        const autoTopOff = await closableAutoTopOff();
        const { nextTask, nextHntTask, dcAccount } =
          await program.account.autoTopOffV0.fetch(autoTopOff);

        await closeTopOffV0(autoTopOff);

        expect(await readAccount(ctx, nextTask)).to.equal(null);
        expect(await readAccount(ctx, nextHntTask)).to.equal(null);
        expect(await readAccount(ctx, dcAccount)).to.equal(null);
        expect(await readAccount(ctx, autoTopOff)).to.equal(null);
      });

      it("fails with DcBalanceRequiresV1 when the DC account holds a balance", async () => {
        const autoTopOff = await closableAutoTopOff(undefined, 1n);

        await expectError("DcBalanceRequiresV1", closeTopOffV0(autoTopOff));
        expect(await readAccount(ctx, autoTopOff)).to.not.equal(null);
      });
    });

    it("refunds tasks the authority queued with no remaining account", async () => {
      const autoTopOff = await closableAutoTopOff();
      const { nextTask, nextHntTask } =
        await program.account.autoTopOffV0.fetch(autoTopOff);
      expect((await refundFor(nextTask)).toBase58()).to.equal(me.toBase58());
      expect((await refundFor(nextHntTask)).toBase58()).to.equal(me.toBase58());

      await closeTopOff(autoTopOff);

      expect(await readAccount(ctx, nextTask)).to.equal(null);
      expect(await readAccount(ctx, nextHntTask)).to.equal(null);
      expect(await readAccount(ctx, autoTopOff)).to.equal(null);
    });

    it("refunds each task's rent to the payer that queued it", async () => {
      const payer = Keypair.generate();
      const autoTopOff = await closableAutoTopOff(payer);
      const { nextTask, nextHntTask } =
        await program.account.autoTopOffV0.fetch(autoTopOff);
      const taskRentRefund = await refundFor(nextTask);
      const hntTaskRentRefund = await refundFor(nextHntTask);
      expect(taskRentRefund.toBase58()).to.equal(payer.publicKey.toBase58());
      expect(hntTaskRentRefund.toBase58()).to.equal(
        payer.publicKey.toBase58()
      );
      const taskLamports = await lamportsHeldBy(nextTask);
      const hntTaskLamports = await lamportsHeldBy(nextHntTask);
      expect(await lamportsOf(nextTask)).to.equal(taskLamports);
      expect(await lamportsOf(nextHntTask)).to.equal(hntTaskLamports);
      const before = await lamportsOf(payer.publicKey);

      await closeTopOff(autoTopOff, [rentRefundMeta(payer.publicKey)]);

      expect(await readAccount(ctx, nextTask)).to.equal(null);
      expect(await readAccount(ctx, nextHntTask)).to.equal(null);
      expect(await readAccount(ctx, autoTopOff)).to.equal(null);
      expect(await lamportsOf(payer.publicKey)).to.equal(
        before + taskLamports + hntTaskLamports
      );
    });

    it("refunds a task that a run returned to the task queue", async () => {
      const payer = Keypair.generate();
      const autoTopOff = await closableAutoTopOff(payer);
      const due = await program.account.autoTopOffV0.fetch(autoTopOff);
      await warpTo(ctx, BigInt(due.nextTaskTime.toString()) + 1n);
      await crank(due.nextTask);

      const { nextTask, nextHntTask } =
        await program.account.autoTopOffV0.fetch(autoTopOff);
      const taskRentRefund = await refundFor(nextTask);
      const hntTaskRentRefund = await refundFor(nextHntTask);
      expect(taskRentRefund.toBase58()).to.equal(
        taskQueue.toBase58(),
        "the run should have returned a DC task that refunds to the task queue"
      );
      expect(hntTaskRentRefund.toBase58()).to.equal(
        payer.publicKey.toBase58()
      );
      const taskLamports = await lamportsHeldBy(nextTask);
      const hntTaskLamports = await lamportsHeldBy(nextHntTask);
      expect(await lamportsOf(nextTask)).to.equal(taskLamports);
      expect(await lamportsOf(nextHntTask)).to.equal(hntTaskLamports);
      const queueBefore = await lamportsOf(taskQueue);
      const payerBefore = await lamportsOf(payer.publicKey);

      await closeTopOff(autoTopOff, [rentRefundMeta(payer.publicKey)]);

      expect(await readAccount(ctx, nextTask)).to.equal(null);
      expect(await readAccount(ctx, nextHntTask)).to.equal(null);
      expect(await readAccount(ctx, autoTopOff)).to.equal(null);
      expect(await lamportsOf(taskQueue)).to.equal(queueBefore + taskLamports);
      expect(await lamportsOf(payer.publicKey)).to.equal(
        payerBefore + hntTaskLamports
      );
    });

    it("leaves tasks whose transaction does not name the top off queued", async () => {
      const autoTopOff = await closableAutoTopOff(Keypair.generate());
      const { nextTask, nextHntTask } = await memoTasksAtRecordedLegs(autoTopOff);
      const task = await readAccount(ctx, nextTask);
      const hntTask = await readAccount(ctx, nextHntTask);
      expect(task).to.not.equal(null);
      expect(hntTask).to.not.equal(null);

      await closeTopOff(autoTopOff);

      expect(await readAccount(ctx, nextTask)).to.deep.equal(task);
      expect(await readAccount(ctx, nextHntTask)).to.deep.equal(hntTask);
      expect(await readAccount(ctx, autoTopOff)).to.equal(null);
    });

    for (const { leg, field } of LEGS) {
      describe(`with a ${leg} task whose rent refund is no account of the instruction`, () => {
        let autoTopOff: PublicKey;
        let task: PublicKey;
        let rentRefund: PublicKey;

        beforeEach(async () => {
          autoTopOff = await closableAutoTopOff();
          task = (await program.account.autoTopOffV0.fetch(autoTopOff))[field];
          rentRefund = Keypair.generate().publicKey;
          await nameRentRefund(task, rentRefund);
        });

        it("refunds the task to a writable remaining account", async () => {
          const taskLamports = await lamportsOf(task);

          await closeTopOff(autoTopOff, [rentRefundMeta(rentRefund)]);

          expect(await readAccount(ctx, task)).to.equal(null);
          expect(await lamportsOf(rentRefund)).to.equal(taskLamports);
        });

        it("fails when the rent refund is not passed", async () => {
          await expectError(RENT_REFUND_MISSING, closeTopOff(autoTopOff, []));
          expect(await readAccount(ctx, task)).to.not.equal(null);
        });

        it("fails when the rent refund is a read-only remaining account", async () => {
          await expectError(
            RENT_REFUND_NOT_WRITABLE,
            closeTopOff(autoTopOff, [rentRefundMeta(rentRefund, false)])
          );
          expect(await readAccount(ctx, task)).to.not.equal(null);
        });
      });
    }

    it("burns the DC a legacy auto topoff holds when it closes", async () => {
      const delegatedDataCredits = Keypair.generate().publicKey;
      const [autoTopOff] = autoTopOffKey(
        delegatedDataCredits,
        LEGACY_AUTHORITY
      );
      // A legacy top off is not an AutoTopOffV0, and its close never parses it.
      ctx.setAccount(autoTopOff, {
        lamports: 10_000_000,
        data: Buffer.alloc(200),
        owner: DC_AUTO_TOP,
        executable: false,
      });
      ctx.setAccount(LEGACY_AUTHORITY, {
        lamports: 1_000_000_000,
        data: Buffer.alloc(0),
        owner: SystemProgram.programId,
        executable: false,
      });
      await ataWith(MAINNET_HNT_MINT, autoTopOff, 0n);
      await ataWith(MAINNET_HNT_MINT, LEGACY_AUTHORITY, 0n);
      // DC is minted against burned HNT and held frozen. Written rather than minted, so the
      // balance is this test's own number.
      const dcAccount = await ataWith(DC_MINT, autoTopOff, 0n);
      const held = Buffer.alloc(AccountLayout.span);
      AccountLayout.encode(
        {
          ...AccountLayout.decode((await readAccount(ctx, dcAccount))!),
          amount: 500n,
          state: AccountState.Frozen,
        },
        held
      );
      await overwriteAccountData(ctx, dcAccount, held);
      const { supply } = MintLayout.decode((await readAccount(ctx, DC_MINT))!);

      // The authority is a fixed address with no keypair here. bankrun does not verify
      // signatures, so the transaction goes in unsigned.
      const { result, meta } = await ctx.banksClient.tryProcessTransaction(
        new VersionedTransaction(
          new TransactionMessage({
            payerKey: LEGACY_AUTHORITY,
            recentBlockhash: (await ctx.banksClient.getLatestBlockhash())![0],
            instructions: [
              await program.methods
                .closeLegacyAutoTopOffV1()
                .accounts({ delegatedDataCredits, dcAccount, dcMint: DC_MINT })
                .instruction(),
            ],
          }).compileToV0Message()
        )
      );

      expect(result, meta?.logMessages.join("\n")).to.equal(null);
      expect(await readAccount(ctx, dcAccount)).to.equal(null);
      expect(await readAccount(ctx, autoTopOff)).to.equal(null);
      expect(MintLayout.decode((await readAccount(ctx, DC_MINT))!).supply).to.equal(
        supply - 500n
      );
    });
  });

  it("runs the DC leg on its own schedule, not on the address alone", async () => {
    const { autoTopOff, taskId } = await autoTopOffWith(
      50_000_000,
      1_000_000_000,
      1_000_000_000n,
      {
        delegatedDataCredits: DELEGATED_DATA_CREDITS,
        dataCredits: DATA_CREDITS,
        subDao: SUB_DAO,
        dao: DAO,
        dcMint: DC_MINT,
        hntMint: MAINNET_HNT_MINT,
        escrowAccount: ESCROW_ACCOUNT,
        circuitBreaker: CIRCUIT_BREAKER,
        dcAccount: Keypair.generate().publicKey,
      }
    );

    /** The DC top off call the leg's own task carries, as schedule_task_v0 compiles it. */
    const dcTopOffIx = async (state: any) =>
      program.methods
        .topOffDcV0()
        .accounts({
          autoTopOff,
          taskQueue,
          delegatedDataCredits: DELEGATED_DATA_CREDITS,
          dataCredits: DATA_CREDITS,
          dcMint: DC_MINT,
          hntMint: MAINNET_HNT_MINT,
          dao: DAO,
          subDao: SUB_DAO,
          fromAccount: state.dcAccount,
          fromHntAccount: state.hntAccount,
          hntAccount: state.hntAccount,
          hntPriceOracle: HNT_PRICE_FEED,
          escrowAccount: ESCROW_ACCOUNT,
          circuitBreaker: CIRCUIT_BREAKER,
        })
        .instruction();

    /** Puts the other authority's own task at `id`, carrying that same call. */
    const queueDcTopOffAt = async (id: number) => {
      const state = await program.account.autoTopOffV0.fetch(autoTopOff);
      const { transaction, remainingAccounts } = compileTransaction(
        [await dcTopOffIx(state)],
        []
      );
      await tuktukProgram.methods
        .queueTaskV0({
          id,
          trigger: { now: {} },
          transaction: { compiledV0: [transaction] },
          crankReward: null,
          freeTasks: 1,
          description: "second dc topoff",
        })
        .accounts({
          payer: me,
          queueAuthority: otherAuthority.publicKey,
          taskQueueAuthority: taskQueueAuthorityKey(
            taskQueue,
            otherAuthority.publicKey
          )[0],
          taskQueue,
          task: taskKey(taskQueue, id)[0],
        })
        .remainingAccounts(
          remainingAccounts.map((account) => ({
            ...account,
            isSigner: false,
            isWritable: false,
          }))
        )
        .signers([otherAuthority])
        .rpc();
      return taskKey(taskQueue, id)[0];
    };

    // Before its time, the recorded address buys a second task nothing.
    await freeRecordedLegs(autoTopOff);
    await expectError("TaskNotDue", crank(await queueDcTopOffAt(taskId)));

    // At its time the leg runs, and the run moves the leg on to the next slot.
    const due = await program.account.autoTopOffV0.fetch(autoTopOff);
    await warpTo(ctx, BigInt(due.nextTaskTime.toString()) + 1n);
    await crank(taskKey(taskQueue, taskId)[0]);
    const after = await program.account.autoTopOffV0.fetch(autoTopOff);
    expect(
      after.nextTaskTime.toNumber(),
      "the leg should now be due at the slot after the one it just ran"
    ).to.be.greaterThan(due.nextTaskTime.toNumber());

    // So a second task at the address the run just recorded is early in its turn.
    const rescheduled = await tuktukProgram.account.taskV0.fetch(after.nextTask);
    await freeRecordedLegs(autoTopOff);
    await expectError("TaskNotDue", crank(await queueDcTopOffAt(rescheduled.id)));
  });
});
