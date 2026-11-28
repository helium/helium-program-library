import * as anchor from "@anchor-lang/core";
import { BN, Program } from "@anchor-lang/core";
import {
  customSignerKey,
  init as initTuktuk,
  nextAvailableTaskIds,
  runTask,
  taskKey,
  taskQueueAuthorityKey,
  taskQueueKey,
  taskQueueNameMappingKey,
  tuktukConfigKey,
} from "@helium/tuktuk-sdk";
// @ts-ignore
import { createAtaAndMint, sendInstructions } from "@helium/spl-utils";
import { Tuktuk } from "@helium/tuktuk-idls/lib/types/tuktuk";
import { PythSolanaReceiver } from "@pythnetwork/pyth-solana-receiver";
import {
  createMint,
  getAccount,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import {
  ComputeBudgetProgram,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  Transaction,
} from "@solana/web3.js";
import { expect } from "chai";
import { FastifyInstance } from "fastify";
import {
  dcaKey,
  init,
  queueAuthorityKey,
} from "../packages/tuktuk-dca-sdk/src";
import { TuktukDca } from "../target/types/tuktuk_dca";
import {
  calculateExpectedOutput,
  createDcaServer,
  DCA_TEST_SIGNER,
  DCA_TEST_URL,
  runAllTasks as runAllTasksUtil,
  setDcaServerExtraCheckRepayAccount,
  setDcaServerRepayBps,
  setDcaServerSkipLend,
} from "./utils/dca-test-server";
import { expectAnchorError } from "./utils/expectAnchorError";
import { ensureTuktukDcaIdl } from "./utils/fixtures";
import { expectDeprecated } from "./utils/deprecated";

export const ANCHOR_PATH = "anchor";

// Pyth pro-receiver (rec2...) sponsored PriceUpdateV2 accounts, cloned from
// mainnet in Anchor.toml. These are PriceUpdateV2 accounts, not Hermes feed IDs.
export const USDC_PRICE_FEED = new PublicKey(
  "6HAuqASbHEh4w4REJEUUUCginTLfj1kwCh215ZLtMkrT",
); // USDC/USD
export const HNT_PRICE_FEED = new PublicKey(
  "He5mhwVQQNvjFxqjEjFDb7enJWFwFJ7Rq7zknqBz89A5",
); // HNT/USD

describe("tuktuk-dca", () => {
  anchor.setProvider(anchor.AnchorProvider.local("http://127.0.0.1:8899"));

  const provider = anchor.getProvider() as anchor.AnchorProvider;
  const me = provider.wallet.publicKey;

  let taskQueueName = `test-${Math.random().toString(36).substring(2, 15)}`;
  let program: Program<TuktukDca>;
  let tuktukProgram: Program<Tuktuk>;
  let usdcMint: PublicKey;
  let hntMint: PublicKey;
  const tuktukConfig: PublicKey = tuktukConfigKey()[0];
  const queueAuthority = queueAuthorityKey()[0];

  let taskQueue: PublicKey;
  let dcaServer: FastifyInstance;
  let dcaSigner: Keypair;

  before(async () => {
    await ensureTuktukDcaIdl();
    program = await init(provider);
    tuktukProgram = await initTuktuk(provider);

    // DCA signer will also be the swap source for simplicity
    dcaSigner = DCA_TEST_SIGNER;

    await sendInstructions(provider, [
      SystemProgram.transfer({
        fromPubkey: me,
        toPubkey: dcaSigner.publicKey,
        lamports: LAMPORTS_PER_SOL,
      }),
    ]);

    const config =
      await tuktukProgram.account.tuktukConfigV0.fetch(tuktukConfig);
    const nextTaskQueueId = config.nextTaskQueueId;
    taskQueue = taskQueueKey(tuktukConfig, nextTaskQueueId)[0];

    await tuktukProgram.methods
      .initializeTaskQueueV0({
        name: taskQueueName,
        // More than a lamport, so a reward paid per order differs from a count of orders.
        minCrankReward: new anchor.BN(7),
        capacity: 1000,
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
          taskQueueName,
        )[0],
      })
      .rpc({ skipPreflight: true });

    await tuktukProgram.methods
      .addQueueAuthorityV0()
      .accounts({
        taskQueue,
        payer: me,
        queueAuthority,
      })
      .rpc({ skipPreflight: true });

    // Create test mints
    usdcMint = await createMint(
      provider.connection,
      (provider.wallet as anchor.Wallet).payer,
      me,
      me,
      6, // USDC decimals
    );

    hntMint = await createMint(
      provider.connection,
      (provider.wallet as anchor.Wallet).payer,
      me,
      me,
      8, // HNT decimals
    );

    // Create PDA for swap source (similar to claim_payer in distributor-oracle)
    const [swapPayer] = customSignerKey(taskQueue, [
      Buffer.from("dca_swap_payer"),
    ]);

    // Fund the swap payer PDA
    await sendInstructions(provider, [
      SystemProgram.transfer({
        fromPubkey: me,
        toPubkey: swapPayer,
        lamports: LAMPORTS_PER_SOL,
      }),
    ]);

    // Create USDC ATA for swap payer (to receive input tokens)
    await createAtaAndMint(
      provider,
      usdcMint,
      new BN(0), // No initial USDC needed
      swapPayer,
    );

    // Mint HNT to the swap payer's ATA (to provide output tokens)
    await createAtaAndMint(
      provider,
      hntMint,
      // The suite swaps ~4,600 USDC in all. Its HNT output grows as the oracle
      // price falls: at $0.40 it needs ~11,400 HNT.
      new BN(100_000_00000000), // 100,000 HNT
      swapPayer,
    );

    console.log("Starting DCA server");
    dcaServer = await createDcaServer({
      program,
      provider,
      outputMint: hntMint,
      dcaSigner,
    });
    console.log("DCA server started");
  });

  after(async () => {
    if (dcaServer) {
      await dcaServer.close();
    }
  });

  it("fails check_repay_v0 with Deprecated", async () => {
    await expectDeprecated(provider, program.programId, "check_repay_v0", 9);
  });

  describe("the pinned remote task", () => {
    const rejectedIndex = 9;

    async function initializeWith(overrides: {
      dcaSigner?: PublicKey;
      dcaUrl?: string;
      slippageBpsFromOracle?: number;
      intervalSeconds?: number;
      numOrders?: number;
      swapAmountPerOrder?: number;
      instruction?: "initializeDcaV0" | "initializeDcaNestedV0";
    }) {
      const authority = Keypair.generate();
      await sendInstructions(provider, [
        SystemProgram.transfer({
          fromPubkey: me,
          toPubkey: authority.publicKey,
          lamports: LAMPORTS_PER_SOL,
        }),
      ]);
      const destinationWallet = Keypair.generate().publicKey;
      await createAtaAndMint(provider, hntMint, new BN(0), destinationWallet);
      const numOrders = overrides.numOrders ?? 1;
      const swapAmountPerOrder = new BN(overrides.swapAmountPerOrder ?? 1_000000);
      await createAtaAndMint(
        provider,
        usdcMint,
        swapAmountPerOrder.muln(numOrders),
        me,
      );

      const taskQueueAcc =
        await tuktukProgram.account.taskQueueV0.fetch(taskQueue);
      const [taskId] = nextAvailableTaskIds(
        taskQueueAcc.taskBitmap,
        1,
        false,
        taskQueueAcc.capacity,
      );

      const args = {
        index: rejectedIndex,
        numOrders,
        swapAmountPerOrder,
        intervalSeconds: new anchor.BN(overrides.intervalSeconds ?? 1),
        slippageBpsFromOracle: overrides.slippageBpsFromOracle ?? 0,
        taskId,
        dcaSigner: overrides.dcaSigner ?? DCA_TEST_SIGNER.publicKey,
        dcaUrl: overrides.dcaUrl ?? DCA_TEST_URL,
      };
      const accounts = {
        core: {
          rentPayer: me,
          dcaPayer: me,
          authority: authority.publicKey,
          inputMint: usdcMint,
          outputMint: hntMint,
          inputPriceOracle: USDC_PRICE_FEED,
          outputPriceOracle: HNT_PRICE_FEED,
          destinationTokenAccount: getAssociatedTokenAddressSync(
            hntMint,
            destinationWallet,
            true,
          ),
          taskQueue,
        },
        task: taskKey(taskQueue, taskId)[0],
      };

      return (
        overrides.instruction === "initializeDcaNestedV0"
          ? program.methods.initializeDcaNestedV0(args).accountsPartial(accounts)
          : program.methods.initializeDcaV0(args).accountsPartial({
              ...accounts,
              queueAuthority,
              taskQueueAuthority: taskQueueAuthorityKey(
                taskQueue,
                queueAuthority,
              )[0],
            })
      )
        .signers([authority])
        .rpc({ skipPreflight: false });
    }


    it("rejects a signer other than the pinned one", async () => {
      await expectAnchorError(
        initializeWith({ dcaSigner: Keypair.generate().publicKey }),
        "InvalidDcaSigner",
      );
    });

    it("rejects a url whose host only shares the pinned prefix", async () => {
      await expectAnchorError(
        initializeWith({ dcaUrl: `${DCA_TEST_URL}.other.example` }),
        "InvalidDcaUrl",
      );
    });

    it("rejects a url for another host", async () => {
      await expectAnchorError(
        initializeWith({ dcaUrl: "http://other.example/dca" }),
        "InvalidDcaUrl",
      );
    });

    it("rejects slippage of a whole 100%", async () => {
      await expectAnchorError(
        initializeWith({ slippageBpsFromOracle: 10000 }),
        "InvalidSlippage",
      );
    });

    it("refuses an interval below the minimum", async () => {
      await expectAnchorError(
        initializeWith({ intervalSeconds: 0 }),
        "InvalidInterval",
      );
    });

    it("refuses more orders than the maximum", async () => {
      await expectAnchorError(
        initializeWith({ numOrders: 1001 }),
        "InvalidNumOrders",
      );
    });

    it("refuses a swap amount below the minimum", async () => {
      await expectAnchorError(
        initializeWith({ swapAmountPerOrder: 0 }),
        "InvalidSwapAmount",
      );
    });

    it("refuses initialize_dca_nested_v0 at top level", async () => {
      await expectAnchorError(
        initializeWith({ instruction: "initializeDcaNestedV0" }),
        "InvalidCpiContext",
      );
    });
  });

  describe("with an initialized dca", () => {
    const dcaIndex = 0;
    let dca: PublicKey;
    let inputAccount: PublicKey;
    const destinationKeypair = Keypair.generate();
    let destinationWallet: PublicKey = destinationKeypair.publicKey;
    let destinationTokenAccount: PublicKey;
    let task: PublicKey;
    // Both overridden by the large-order suite below, which needs an order whose oracle
    // arithmetic does not fit in 64 bits.
    let numOrders = 4;
    let swapAmountPerOrder = new BN(235_000000); // 235 USDC per order
    const intervalSeconds = new anchor.BN(1);
    // Overridden by the shortfall suite below, which needs a floor the fake swap can miss.
    let slippageBps = 0; // 0% slippage, we know the output
    const crankTurner = Keypair.generate();
    // A fresh authority per test, so each one gets its own DCA at `dcaIndex` whether or not the
    // test before it left its DCA open.
    let dcaAuthority: Keypair;
    // Pays the DCA's rent and queues its task. The wallet does unless a suite below sets one.
    let rentPayer: Keypair | undefined;

    beforeEach(async () => {
      dcaAuthority = Keypair.generate();
      await sendInstructions(provider, [
        SystemProgram.transfer({
          fromPubkey: me,
          toPubkey: crankTurner.publicKey,
          lamports: LAMPORTS_PER_SOL,
        }),
        SystemProgram.transfer({
          fromPubkey: me,
          toPubkey: dcaAuthority.publicKey,
          lamports: LAMPORTS_PER_SOL,
        }),
      ]);
      dca = dcaKey(dcaAuthority.publicKey, usdcMint, hntMint, dcaIndex)[0];
      inputAccount = getAssociatedTokenAddressSync(usdcMint, dca, true);
      destinationTokenAccount = getAssociatedTokenAddressSync(
        hntMint,
        destinationWallet,
        true,
      );
      await createAtaAndMint(provider, hntMint, new BN(0), destinationWallet);

      const taskQueueAcc =
        await tuktukProgram.account.taskQueueV0.fetch(taskQueue);
      const [taskId] = nextAvailableTaskIds(
        taskQueueAcc.taskBitmap,
        1,
        false,
        taskQueueAcc.capacity,
      );
      task = taskKey(taskQueue, taskId)[0];

      // Mint USDC to the authority's account: swap_amount_per_order per order, numOrders of them
      const totalAmount = swapAmountPerOrder.muln(numOrders);
      await createAtaAndMint(provider, usdcMint, totalAmount, me);

      console.log("Initializing DCA", {
        crankTurner: crankTurner.publicKey.toBase58(),
        payer: me.toBase58(),
        authority: dcaAuthority.publicKey.toBase58(),
        inputMint: usdcMint.toBase58(),
        outputMint: hntMint.toBase58(),
        inputPriceOracle: USDC_PRICE_FEED.toBase58(),
        outputPriceOracle: HNT_PRICE_FEED.toBase58(),
        destinationWallet: destinationWallet.toBase58(),
        task: task.toBase58(),
        taskQueue: taskQueue.toBase58(),
        swapAmountPerOrder: swapAmountPerOrder.toString(),
      });
      // Initialize DCA
      await program.methods
        .initializeDcaV0({
          index: dcaIndex,
          numOrders,
          swapAmountPerOrder,
          intervalSeconds,
          slippageBpsFromOracle: slippageBps,
          taskId,
          dcaSigner: dcaSigner.publicKey,
          dcaUrl: DCA_TEST_URL,
        })
        .accountsPartial({
          core: {
            rentPayer: rentPayer?.publicKey ?? me,
            dcaPayer: me,
            authority: dcaAuthority.publicKey,
            inputMint: usdcMint,
            outputMint: hntMint,
            inputPriceOracle: USDC_PRICE_FEED,
            outputPriceOracle: HNT_PRICE_FEED,
            destinationTokenAccount,
            taskQueue,
          },
          task,
          queueAuthority: queueAuthorityKey()[0],
          taskQueueAuthority: taskQueueAuthorityKey(
            taskQueue,
            queueAuthorityKey()[0],
          )[0],
        })
        .signers(rentPayer ? [dcaAuthority, rentPayer] : [dcaAuthority])
        .rpc({ skipPreflight: true });

      console.log("DCA initialized", dca.toBase58());

      // Mint HNT to the DCA's destination wallet just to make sure it has some balance
      await createAtaAndMint(provider, hntMint, new BN(1), destinationWallet);
    });

    async function runAllTasks() {
      return runAllTasksUtil(provider, tuktukProgram, taskQueue, crankTurner);
    }

    /** The deepest `Program … invoke [n]` any program reached in this transaction. */
    async function maxCpiDepth(signature: string): Promise<number> {
      const tx = await provider.connection.getTransaction(signature, {
        maxSupportedTransactionVersion: 1,
        commitment: "confirmed",
      });
      const logs = tx?.meta?.logMessages ?? [];
      expect(logs.length, `no logs for ${signature}`).to.be.greaterThan(0);
      return Math.max(
        ...logs
          .filter((l) => l.includes(" invoke ["))
          .map((l) => Number(l.split("invoke [")[1].replace("]", ""))),
      );
    }

    it("executes a full DCA swap cycle through multiple runs", async () => {
      let dcaAccount = await program.account.dcaV0.fetch(dca);
      expect(dcaAccount.numOrders).to.equal(numOrders);
      expect(dcaAccount.isSwapping).to.eq(0);

      const swapAmountPerOrder = dcaAccount.swapAmountPerOrder; // 235 USDC per order
      const initialInputBalance = swapAmountPerOrder.muln(numOrders); // 940 USDC total
      console.log(
        `Fixed swap amount per order: ${swapAmountPerOrder.toString()} USDC`,
      );

      // Get initial payer balance (for rent refund verification)
      const initialPayerBalance = await provider.connection.getBalance(me);

      let currentInputBalance = initialInputBalance;
      let totalHntReceived = new BN(1); // Start with 1 bone from initial mint

      // Fetch price updates once (they should be stable for the test)
      const pythReceiver = new PythSolanaReceiver({
        connection: provider.connection,
        wallet: provider.wallet as anchor.Wallet,
      });

      const usdcPriceUpdate =
        await pythReceiver.receiver.account.priceUpdateV2.fetch(
          dcaAccount.inputPriceOracle,
        );
      const hntPriceUpdate =
        await pythReceiver.receiver.account.priceUpdateV2.fetch(
          dcaAccount.outputPriceOracle,
        );

      console.log(
        `USDC Price: ${usdcPriceUpdate.priceMessage.price.toString()} (expo: ${usdcPriceUpdate.priceMessage.exponent})`,
      );
      console.log(
        `HNT Price: ${hntPriceUpdate.priceMessage.price.toString()} (expo: ${hntPriceUpdate.priceMessage.exponent})`,
      );

      // Run through all 4 swaps
      for (let i = 0; i < numOrders; i++) {
        console.log(`\n=== DCA Swap ${i + 1}/${numOrders} ===`);

        dcaAccount = await program.account.dcaV0.fetch(dca);
        const ordersRemaining = dcaAccount.numOrders;

        // Calculate expected swap amount:
        // - For all but the last order: use the fixed swap_amount_per_order
        // - For the last order: use whatever is remaining (to handle rounding)
        const expectedSwapAmount =
          i === numOrders - 1 ? currentInputBalance : swapAmountPerOrder;
        console.log(
          `Expected swap amount: ${expectedSwapAmount.toString()} USDC`,
        );

        // Calculate expected HNT output
        const expectedHntOutput = calculateExpectedOutput(
          expectedSwapAmount,
          usdcPriceUpdate,
          hntPriceUpdate,
          6,
          8,
        );
        console.log(`Expected HNT output: ${expectedHntOutput.toString()}`);

        // Wait a bit for the task to be schedulable
        await new Promise((resolve) => setTimeout(resolve, 2000));

        // Run all tasks
        const runSignatures = await runAllTasks();

        // A DCA run spends CPI stack frames, and the runtime allows five. Here the wrapped
        // callee is the token program, which calls nothing further, so the run bottoms out at
        // three: run_task_v0, then swap_v0, then the token program. Mainnet spends two more,
        // because a Jupiter route is three frames deep on its own (Jupiter, the AMM, the token
        // program) where this stand-in is one -- which puts the real chain at the limit with
        // nothing to spare. A frame added anywhere on this side is therefore a frame the real
        // route does not have, so this number is pinned rather than bounded.
        // An empty list would make the loop below a no-op and the assertion vacuous.
        expect(
          runSignatures.length,
          "no task ran, so the depth assertion would assert nothing",
        ).to.be.greaterThan(0);
        for (const signature of runSignatures) {
          expect(
            await maxCpiDepth(signature),
            `CPI depth changed for ${signature}. Mainnet runs this chain two frames deeper, ` +
              `and the runtime limit is five, so any increase here overflows a real route.`,
          ).to.equal(3);
        }

        // Verify state after swap
        const dcaAccountNow = await program.account.dcaV0.fetchNullable(dca);
        if (dcaAccountNow) {
          expect(dcaAccountNow.isSwapping).to.eq(0);
          expect(dcaAccountNow.numOrders).to.equal(numOrders - (i + 1));
          expect(dcaAccountNow.preSwapDestinationBalance.toNumber()).to.equal(
            0,
          );
        }

        // Check balances
        const inputBalanceAfter = dcaAccountNow
          ? (await getAccount(provider.connection, inputAccount)).amount
          : new BN(0);
        const hntBalance = (
          await getAccount(provider.connection, destinationTokenAccount)
        ).amount;

        // Update tracking
        currentInputBalance = currentInputBalance.sub(expectedSwapAmount);
        totalHntReceived = totalHntReceived.add(expectedHntOutput);

        console.log(
          `Input balance after swap ${i + 1}: ${inputBalanceAfter.toString()}`,
        );
        console.log(
          `HNT balance after swap ${i + 1}: ${hntBalance.toString()}`,
        );
        console.log(
          `Expected input remaining: ${currentInputBalance.toString()}`,
        );
        console.log(`Expected total HNT: ${totalHntReceived.toString()}`);

        // Verify balances match expectations
        expect(inputBalanceAfter.toString()).to.equal(
          currentInputBalance.toString(),
        );
        expect(hntBalance.toString()).to.equal(totalHntReceived.toString());

        if (i === numOrders - 1) {
          console.log(`✅ Final swap complete - all USDC swapped!`);
          expect(inputBalanceAfter.toString()).to.equal("0");

          // Verify accounts are closed
          const dcaAccountInfo = await provider.connection.getAccountInfo(dca);
          const inputAccountInfo =
            await provider.connection.getAccountInfo(inputAccount);
          expect(dcaAccountInfo).to.be.null;
          expect(inputAccountInfo).to.be.null;
          console.log(`✅ DCA account and input account closed`);

          // Verify rent was refunded
          const finalPayerBalance = await provider.connection.getBalance(me);
          expect(finalPayerBalance).to.be.greaterThan(initialPayerBalance);
          console.log(
            `✅ Rent refunded to payer (initial: ${initialPayerBalance}, final: ${finalPayerBalance})`,
          );
        } else {
          console.log(
            `✅ Swap ${i + 1} complete, ${ordersRemaining - 1} orders remaining`,
          );
        }
      }

      console.log(`\n=== DCA Complete ===`);
      console.log(`Total USDC swapped: ${initialInputBalance.toString()}`);
      console.log(`Total HNT received: ${totalHntReceived.toString()}`);
    });

    it("closes a DCA", async () => {
      // Close DCA
      await program.methods
        .closeDcaV0()
        .accountsPartial({
          dca,
          authority: dcaAuthority.publicKey,
        })
        .signers([dcaAuthority])
        .rpc({ skipPreflight: true });

      // Verify DCA is closed
      const dcaAccount = await program.account.dcaV0.fetchNullable(dca);
      expect(dcaAccount).to.be.null;
    });

    const lamportsOf = (account: PublicKey) =>
      provider.connection.getBalance(account);

    // What tuktuk leaves in a task: the rent exemption for its data, and its crank reward.
    const lamportsHeldBy = async (taskAddress: PublicKey) => {
      const { data } = (await provider.connection.getAccountInfo(taskAddress))!;
      const { crankReward } = tuktukProgram.coder.accounts.decode(
        "taskV0",
        data,
      );
      return (
        (await provider.connection.getMinimumBalanceForRentExemption(
          data.length,
        )) + Number(crankReward.toString())
      );
    };

    const minCrankReward = async () =>
      (
        await tuktukProgram.account.taskQueueV0.fetch(taskQueue)
      ).minCrankReward.toNumber();

    const rentOf = async (account: PublicKey) =>
      provider.connection.getMinimumBalanceForRentExemption(
        (await provider.connection.getAccountInfo(account))!.data.length,
      );

    // The task the creation queues carries the first order's reward. Each later order's task
    // is paid for out of the DCA.
    it("funds the DCA with the crank rewards for later orders at creation", async () => {
      expect(await lamportsOf(dca)).to.equal(
        (await rentOf(dca)) + (numOrders - 1) * (await minCrankReward()),
      );
    });

    // Runs one task and nothing else, where runAllTasks also runs what other tests left queued.
    const runOnly = async (taskAddress: PublicKey) => {
      const runTaskIxs = await runTask({
        program: tuktukProgram,
        task: taskAddress,
        crankTurner: crankTurner.publicKey,
      });
      const tx = new Transaction().add(
        ComputeBudgetProgram.setComputeUnitLimit({ units: 1400000 }),
        ...runTaskIxs,
      );
      tx.recentBlockhash = (
        await provider.connection.getLatestBlockhash("confirmed")
      ).blockhash;
      tx.feePayer = crankTurner.publicKey;
      tx.sign(crankTurner);
      const signature = await provider.connection.sendRawTransaction(
        tx.serialize(),
      );
      await provider.connection.confirmTransaction(signature, "confirmed");
      return signature;
    };

    const setMinCrankReward = (lamports: number) =>
      tuktukProgram.methods
        .updateTaskQueueV0({
          minCrankReward: new BN(lamports),
          capacity: null,
          lookupTables: null,
          updateAuthority: null,
          staleTaskAge: null,
        })
        .accountsPartial({ payer: me, updateAuthority: me, taskQueue })
        .rpc();

    it("pays the next order's crank reward from the DCA", async () => {
      await new Promise((resolve) => setTimeout(resolve, 2000));
      await runOnly(task);
      // The second order runs from a task the first run returned. That task's rent moves on
      // to the task after it, and the reward of the task after it is what is left to pay.
      const { nextTask: secondTask } = await program.account.dcaV0.fetch(dca);
      const reward = await minCrankReward();
      const dcaBefore = await lamportsOf(dca);
      const queueBefore = await lamportsOf(taskQueue);

      await new Promise((resolve) => setTimeout(resolve, 2000));
      await runOnly(secondTask);

      const { nextTask: thirdTask } = await program.account.dcaV0.fetch(dca);
      expect(await lamportsOf(thirdTask)).to.equal(
        await lamportsHeldBy(thirdTask),
      );
      expect(await lamportsOf(dca)).to.equal(dcaBefore - reward);
      expect(await lamportsOf(taskQueue)).to.equal(queueBefore);
    });

    it("stops scheduling when the DCA cannot pay the next order", async () => {
      await new Promise((resolve) => setTimeout(resolve, 2000));
      const reward = await minCrankReward();
      const dcaBefore = await lamportsOf(dca);
      const held = dcaBefore - (await rentOf(dca));

      await setMinCrankReward(held + 1);
      try {
        await runOnly(task);
      } finally {
        await setMinCrankReward(reward);
      }

      // The order settled, and no task follows it: the DCA still names the task that ran.
      const dcaAccount = await program.account.dcaV0.fetch(dca);
      expect(dcaAccount.numOrders).to.equal(numOrders - 1);
      expect(dcaAccount.isSwapping).to.equal(0);
      expect(dcaAccount.nextTask.toBase58()).to.equal(task.toBase58());
      expect(await provider.connection.getAccountInfo(task)).to.equal(null);
      expect(await lamportsOf(dca)).to.equal(dcaBefore);

      await program.methods
        .closeDcaV0()
        .accountsPartial({
          dca,
          authority: dcaAuthority.publicKey,
        })
        .signers([dcaAuthority])
        .rpc({ skipPreflight: true });
      expect(await program.account.dcaV0.fetchNullable(dca)).to.equal(null);
    });

    describe("when the run lists another account ahead of the free task", () => {
      before(() => {
        setDcaServerExtraCheckRepayAccount(Keypair.generate().publicKey);
      });

      after(() => {
        setDcaServerExtraCheckRepayAccount(undefined);
      });

      it("refuses a next task key that is not the free task", async () => {
        await new Promise((resolve) => setTimeout(resolve, 2000));
        await expectAnchorError(runOnly(task), "InvalidCpiContext");
      });
    });

    // The wallet holds more lamports than a number carries exactly, so the payer here is a
    // keypair whose balance can be compared to the lamport.
    describe("with a rent payer other than the wallet", () => {
      before(async () => {
        rentPayer = Keypair.generate();
        await sendInstructions(provider, [
          SystemProgram.transfer({
            fromPubkey: me,
            toPubkey: rentPayer.publicKey,
            lamports: LAMPORTS_PER_SOL,
          }),
        ]);
      });

      after(() => {
        rentPayer = undefined;
      });

      it("refunds the task to the payer that queued it", async () => {
        const payer = rentPayer!.publicKey;
        const { rentRefund } = await tuktukProgram.account.taskV0.fetch(task);
        expect(rentRefund.toBase58()).to.equal(payer.toBase58());
        const taskLamports = await lamportsHeldBy(task);
        expect(await lamportsOf(task)).to.equal(taskLamports);
        // That payer is also the DCA's rent refund, so the close pays it the rent of the DCA
        // and of its input account as well.
        const closed =
          taskLamports +
          (await lamportsOf(dca)) +
          (await lamportsOf(inputAccount));
        const before = await lamportsOf(payer);
        const queueBefore = await lamportsOf(taskQueue);

        await program.methods
          .closeDcaV0()
          .accountsPartial({
            dca,
            authority: dcaAuthority.publicKey,
          })
          .signers([dcaAuthority])
          .rpc({ skipPreflight: true });

        expect(await provider.connection.getAccountInfo(task)).to.equal(null);
        expect(await program.account.dcaV0.fetchNullable(dca)).to.equal(null);
        expect(await lamportsOf(payer)).to.equal(before + closed);
        expect(await lamportsOf(taskQueue)).to.equal(queueBefore);
      });

      it("refunds unused crank funds on close", async () => {
        const payer = rentPayer!.publicKey;
        await new Promise((resolve) => setTimeout(resolve, 2000));
        await runOnly(task);
        // One order ran and paid for the task after it, so the rewards of the orders after
        // that one remain in the DCA.
        const unused = (numOrders - 2) * (await minCrankReward());
        const closed =
          (await rentOf(dca)) + unused + (await lamportsOf(inputAccount));
        const before = await lamportsOf(payer);

        await program.methods
          .closeDcaV0()
          .accountsPartial({
            dca,
            authority: dcaAuthority.publicKey,
          })
          .signers([dcaAuthority])
          .rpc({ skipPreflight: true });

        expect(await program.account.dcaV0.fetchNullable(dca)).to.equal(null);
        expect(await lamportsOf(payer)).to.equal(before + closed);
      });
    });

    it("refunds a task that a run returned to the task queue", async () => {
      await new Promise((resolve) => setTimeout(resolve, 2000));
      await runAllTasks();
      const { nextTask } = await program.account.dcaV0.fetch(dca);
      expect(nextTask.toBase58()).to.not.equal(task.toBase58());
      const { rentRefund } = await tuktukProgram.account.taskV0.fetch(nextTask);
      expect(rentRefund.toBase58()).to.equal(
        taskQueue.toBase58(),
        "the run should have returned a task that refunds to the task queue",
      );
      const taskLamports = await lamportsHeldBy(nextTask);
      expect(await lamportsOf(nextTask)).to.equal(taskLamports);
      const before = await lamportsOf(taskQueue);

      await program.methods
        .closeDcaV0()
        .accountsPartial({
          dca,
          authority: dcaAuthority.publicKey,
        })
        .signers([dcaAuthority])
        .rpc({ skipPreflight: true });

      expect(await provider.connection.getAccountInfo(nextTask)).to.equal(null);
      expect(await program.account.dcaV0.fetchNullable(dca)).to.equal(null);
      expect(await lamportsOf(taskQueue)).to.equal(before + taskLamports);
    });

    it("refuses a close that sends the input somewhere other than the authority's account", async () => {
      const stranger = Keypair.generate().publicKey;
      await createAtaAndMint(provider, usdcMint, new BN(0), stranger);

      await expectAnchorError(
        program.methods
          .closeDcaV0()
          .accountsPartial({
            dca,
            authority: dcaAuthority.publicKey,
            authorityInputAccount: getAssociatedTokenAddressSync(
              usdcMint,
              stranger,
              true,
            ),
          })
          .signers([dcaAuthority])
          .rpc(),
        "ConstraintTokenOwner",
      );
    });

    it("refuses a check_repay called outside the DCA's own task", async () => {
      await expectAnchorError(
        program.methods
          .checkRepayV1({})
          .accountsPartial({ dca })
          .rpc(),
        "InvalidCpiContext",
      );
    });

    // swap_v0 runs only as a CPI from the DCA's own run_task_v0, the same binding
    // check_repay_v1 carries. Called directly it must refuse on the binding, not on state.
    it("refuses a swap called outside a tuktuk task run", async () => {
      await expectAnchorError(
        program.methods
          .swapV0({ data: Buffer.from([]) })
          .accountsPartial({ dca })
          .rpc(),
        "InvalidCpiContext",
      );
    });

    // swap_v0 runs only in the window lend_v0 opens. The server leaves lend_v0 and
    // check_repay_v1 out of this run, so the swap is alone in the task and swap_v0's own guard
    // is the one that refuses it; with check_repay_v1 present its guard would refuse first.
    describe("when the swap runs without a lend", () => {
      before(() => {
        setDcaServerSkipLend(true);
      });

      after(() => {
        setDcaServerSkipLend(false);
      });

      it("refuses the swap", async () => {
        await new Promise((resolve) => setTimeout(resolve, 2000));
        // Sent raw rather than through runAllTasks, which reports a failed run without the
        // logs the error name is read from. The crank turner pays, as it does there.
        const runTaskIxs = await runTask({
          program: tuktukProgram,
          task,
          crankTurner: crankTurner.publicKey,
        });
        const tx = new Transaction().add(
          ComputeBudgetProgram.setComputeUnitLimit({ units: 1400000 }),
          ...runTaskIxs,
        );
        tx.recentBlockhash = (
          await provider.connection.getLatestBlockhash("confirmed")
        ).blockhash;
        tx.feePayer = crankTurner.publicKey;
        tx.sign(crankTurner);
        await expectAnchorError(
          provider.connection.sendRawTransaction(tx.serialize()),
          "LendNotCalled",
        );
      });
    });

    // swap_v0 forwards instruction data it does not interpret, so the callee is pinned by
    // address rather than taken from that data. A TESTING build pins a different program than
    // mainnet does, so the pin itself is what this asserts, not which program it names.
    it("refuses a swap against a program other than the pinned one", async () => {
      await expectAnchorError(
        program.methods
          .swapV0({ data: Buffer.from([]) })
          .accountsPartial({ dca, swapProgram: SystemProgram.programId })
          .rpc(),
        "ConstraintAddress",
      );
    });

    describe("when the swap repays less than fair value", () => {
      before(() => {
        slippageBps = 50;
        setDcaServerRepayBps(9900);
      });

      after(() => {
        slippageBps = 0;
        setDcaServerRepayBps(10000);
      });

      it("refuses the repayment", async () => {
        await new Promise((resolve) => setTimeout(resolve, 2000));
        // Sent raw rather than through runAllTasks, which reports a failed run without the
        // logs the error name is read from. The crank turner pays, as it does there.
        const runTaskIxs = await runTask({
          program: tuktukProgram,
          task,
          crankTurner: crankTurner.publicKey,
        });
        const tx = new Transaction().add(
          ComputeBudgetProgram.setComputeUnitLimit({ units: 1400000 }),
          ...runTaskIxs,
        );
        tx.recentBlockhash = (
          await provider.connection.getLatestBlockhash("confirmed")
        ).blockhash;
        tx.feePayer = crankTurner.publicKey;
        tx.sign(crankTurner);
        await expectAnchorError(
          provider.connection.sendRawTransaction(tx.serialize()),
          "SlippageExceeded",
        );
      });
    });

    describe("with an order too large for 64-bit intermediates", () => {
      before(() => {
        // 2,000 USDC. At an 8-decimal price and a scale of 2, the input amount times the
        // scale factor times the price passes 2^64, so the floor has to be computed wider.
        numOrders = 1;
        swapAmountPerOrder = new BN(2_000_000000);
      });

      after(() => {
        numOrders = 4;
        swapAmountPerOrder = new BN(235_000000);
      });

      it("prices the floor and settles the order", async () => {
        const before = (
          await getAccount(provider.connection, destinationTokenAccount)
        ).amount;
        await new Promise((resolve) => setTimeout(resolve, 2000));

        // This DCA's own task only, sent raw with the crank turner paying, so a run that
        // failed to price the floor surfaces here rather than in an unrelated task.
        const runTaskIxs = await runTask({
          program: tuktukProgram,
          task,
          crankTurner: crankTurner.publicKey,
        });
        const tx = new Transaction().add(
          ComputeBudgetProgram.setComputeUnitLimit({ units: 1400000 }),
          ...runTaskIxs,
        );
        tx.recentBlockhash = (
          await provider.connection.getLatestBlockhash("confirmed")
        ).blockhash;
        tx.feePayer = crankTurner.publicKey;
        tx.sign(crankTurner);
        const signature = await provider.connection.sendRawTransaction(
          tx.serialize(),
        );
        await provider.connection.confirmTransaction(signature, "confirmed");

        const after = (
          await getAccount(provider.connection, destinationTokenAccount)
        ).amount;
        expect(Number(after - before)).to.be.greaterThan(
          0,
          "the order should have settled",
        );
        expect(
          await program.account.dcaV0.fetchNullable(dca),
          "the only order ran, so the DCA should have closed",
        ).to.be.null;
      });
    });
  });
});
