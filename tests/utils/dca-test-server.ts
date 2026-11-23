import * as anchor from "@anchor-lang/core";
import { Program, BN } from "@anchor-lang/core";
import {
  compileTransaction,
  RemoteTaskTransactionV0,
  customSignerKey,
  taskKey,
  init as initTuktuk,
  runTask,
} from "@helium/tuktuk-sdk";
import { Tuktuk } from "@helium/tuktuk-idls/lib/types/tuktuk";
import {
  createTransferInstruction,
  getAssociatedTokenAddressSync,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import {
  ComputeBudgetProgram,
  Keypair,
  PublicKey,
  TransactionInstruction,
} from "@solana/web3.js";
import { PythSolanaReceiver } from "@pythnetwork/pyth-solana-receiver";
import Fastify, { FastifyInstance } from "fastify";
import { sign } from "tweetnacl";
import { TuktukDca } from "../../target/types/tuktuk_dca";
import { sendInstructions } from "@helium/spl-utils";
import { dcaTaskBindingError } from "../../packages/tuktuk-dca-service/src/binding";
import { wrapRoute } from "../../packages/tuktuk-dca-service/src/wrap";

// tuktuk-dca pins the remote task's signer and url. A TESTING build pins them to these,
// so every suite that creates a DCA uses this keypair and serves from this url.
export const DCA_TEST_SIGNER = Keypair.fromSeed(Buffer.alloc(32, 1));
export const DCA_TEST_PORT = 8123;
export const DCA_TEST_URL = `http://localhost:${DCA_TEST_PORT}/dca`;

// Fair value of a swap in output minor units, matching check_repay_v0: the oracle price ratio
// is between whole tokens, so one signed power of ten carries both the Pyth exponent difference
// and the two mints' decimal difference.
function calculateExpectedOutput(
  swapAmount: BN,
  inputPriceUpdate: any,
  outputPriceUpdate: any,
  inputDecimals: number,
  outputDecimals: number
): BN {
  const inputPriceWithConf = inputPriceUpdate.priceMessage.price;
  const outputPriceWithConf = outputPriceUpdate.priceMessage.price;

  const scale =
    inputPriceUpdate.priceMessage.exponent -
    outputPriceUpdate.priceMessage.exponent +
    (outputDecimals - inputDecimals);
  const scaleFactor = new BN(10).pow(new BN(Math.abs(scale)));
  if (scale > 0) {
    return swapAmount
      .mul(scaleFactor)
      .mul(inputPriceWithConf)
      .div(outputPriceWithConf);
  }
  return swapAmount
    .mul(inputPriceWithConf)
    .div(outputPriceWithConf)
    .div(scaleFactor);
}

// Basis points of fair value the running server repays. 10000 is a fair swap; anything less
// is a swap the repay floor should refuse once slippage is tighter than the shortfall. The DCA
// url is pinned to one port, so a suite changes this rather than starting a second server.
let repayBps = 10000;

export function setDcaServerRepayBps(bps: number) {
  repayBps = bps;
}

// Whether the running server leaves `lend_v0` and `check_repay_v0` out of the run, so the swap
// runs on its own. swap_v0's own LendNotCalled guard is only reachable that way: with
// check_repay_v0 in the run, check_repay_v0's guard fires first and masks it.
let skipLend = false;

export function setDcaServerSkipLend(skip: boolean) {
  skipLend = skip;
}

// An account the running server lists after `check_repay_v0`'s own, so it reaches the
// instruction ahead of the free task tuktuk appends.
let extraCheckRepayAccount: PublicKey | undefined;

export const setDcaServerExtraCheckRepayAccount = (account?: PublicKey) => {
  extraCheckRepayAccount = account;
};

export interface DcaServerConfig {
  program: Program<TuktukDca>;
  provider: anchor.AnchorProvider;
  outputMint: PublicKey;
  dcaSigner: Keypair;
  port?: number;
}

export async function createDcaServer(
  config: DcaServerConfig
): Promise<FastifyInstance> {
  const {
    program,
    provider,
    outputMint,
    dcaSigner,
    port = DCA_TEST_PORT,
  } = config;

  const dcaServer = Fastify({ logger: false });

  dcaServer.post("/dca/:dcaKey", async (request: any, reply: any) => {
    try {
      const dca = new PublicKey(request.params.dcaKey);
      const task = new PublicKey(request.body.task);
      const taskQueue = new PublicKey(request.body.task_queue);
      const taskQueuedAt = new BN(request.body.task_queued_at);

      const dcaAccount = await program.account.dcaV0.fetch(dca);

      const bindingError = dcaTaskBindingError(
        { task, taskQueue, taskQueuedAt },
        dcaAccount
      );
      if (bindingError) {
        reply.status(400).send({ error: bindingError });
        return;
      }

      // Get swap payer PDA
      const [swapPayer, bump] = customSignerKey(dcaAccount.taskQueue, [
        Buffer.from("dca_swap_payer"),
      ]);
      const bumpBuffer = Buffer.alloc(1);
      bumpBuffer.writeUint8(bump);

      // Calculate swap amounts based on fixed swap_amount_per_order
      const inputAccountInfo = await provider.connection.getAccountInfo(
        dcaAccount.inputAccount
      );
      const inputBalance = new BN(inputAccountInfo!.data.slice(64, 72), "le");
      // For the last order, use whatever is remaining; otherwise use the fixed amount
      const swapAmount =
        dcaAccount.numOrders === 1
          ? inputBalance
          : dcaAccount.swapAmountPerOrder;

      // Fetch PriceUpdateV2 accounts using the Pyth SDK
      const pythReceiver = new PythSolanaReceiver({
        connection: provider.connection,
        wallet: provider.wallet as anchor.Wallet,
      });

      const inputPriceUpdate =
        await pythReceiver.receiver.account.priceUpdateV2.fetch(
          dcaAccount.inputPriceOracle
        );
      const outputPriceUpdate =
        await pythReceiver.receiver.account.priceUpdateV2.fetch(
          dcaAccount.outputPriceOracle
        );

      console.log(
        `Input Price: ${inputPriceUpdate.priceMessage.price.toString()} (expo: ${
          inputPriceUpdate.priceMessage.exponent
        })`
      );
      console.log(
        `Output Price: ${outputPriceUpdate.priceMessage.price.toString()} (expo: ${
          outputPriceUpdate.priceMessage.exponent
        })`
      );

      // Calculate expected output using shared function
      const expectedOutput = calculateExpectedOutput(
        swapAmount,
        inputPriceUpdate,
        outputPriceUpdate,
        dcaAccount.inputDecimals,
        dcaAccount.outputDecimals
      ).muln(repayBps).divn(10000);

      console.log(`Swap Amount (input): ${swapAmount.toString()}`);
      console.log(
        `Expected Output (oracle-based, with confidence): ${expectedOutput.toString()}`
      );

      // Lend instruction - this transfers input tokens from DCA to lend destination
      const swapPayerInputAccount = getAssociatedTokenAddressSync(
        dcaAccount.inputMint,
        swapPayer,
        true
      );
      const lendIx = await program.methods
        .lendV0()
        .accounts({
          dca,
          lendDestination: swapPayerInputAccount,
        })
        .instruction();

      // Transfer output tokens from swap payer to destination (simulating swap output)
      const swapSourceAccount = getAssociatedTokenAddressSync(
        outputMint,
        swapPayer,
        true
      );
      const destinationTokenAccount = getAssociatedTokenAddressSync(
        outputMint,
        dcaAccount.destinationWallet,
        true
      );

      const outputTransferIx = createTransferInstruction(
        swapSourceAccount,
        destinationTokenAccount,
        swapPayer,
        expectedOutput.toNumber()
      );

      // `GetAccountDataSize` (token instruction 21) sets return data: eight little-endian bytes,
      // the same shape as the out-amount a Jupiter route returns. It stands in for a swap program
      // that returns a value of its own, which is the case `swap_v0` exists to contain.
      const returnsDataIx = new TransactionInstruction({
        programId: TOKEN_PROGRAM_ID,
        keys: [{ pubkey: outputMint, isSigner: false, isWritable: false }],
        data: Buffer.from([21]),
      });


      const checkRepayIx = await program.methods
        .checkRepayV0({})
        .accounts({ dca, taskQueue: dcaAccount.taskQueue })
        .instruction();
      if (extraCheckRepayAccount) {
        checkRepayIx.keys.push({
          pubkey: extraCheckRepayAccount,
          isSigner: false,
          isWritable: false,
        });
      }

      // Built with the service's own `wrapRoute`, so this suite exercises the same pin-and-wrap
      // path the service runs rather than a copy of it. Both run through `swap_v0`, making the
      // token program a child of tuktuk-dca: return data a child set is ignored, where invoked
      // directly those eight bytes are read as a `RunTaskReturnV0` and fail the whole run.
      const instructions = skipLend
        ? await wrapRoute(program, dca, [returnsDataIx])
        : [
            lendIx,
            ...(await wrapRoute(program, dca, [
              outputTransferIx,
              returnsDataIx,
            ])),
            checkRepayIx,
          ];

      const { transaction, remainingAccounts } = await compileTransaction(
        instructions,
        [[Buffer.from("dca_swap_payer"), bumpBuffer]] // PDA seeds for swap payer
      );

      const remoteTx = new RemoteTaskTransactionV0({
        task,
        taskQueuedAt,
        transaction: {
          ...transaction,
          accounts: remainingAccounts.map((acc) => acc.pubkey),
        },
      });

      const tuktukProgram = await initTuktuk(provider);

      const serialized = await RemoteTaskTransactionV0.serialize(
        tuktukProgram.coder.accounts,
        remoteTx
      );

      reply.status(200).send({
        transaction: serialized.toString("base64"),
        signature: Buffer.from(
          sign.detached(Uint8Array.from(serialized), dcaSigner.secretKey)
        ).toString("base64"),
        remaining_accounts: remainingAccounts.map((acc) => ({
          pubkey: acc.pubkey.toBase58(),
          is_signer: acc.isSigner,
          is_writable: acc.isWritable,
        })),
      });
    } catch (err: any) {
      console.error(err);
      reply.status(500).send({ error: err.message });
    }
  });

  try {
    await dcaServer.listen({ port, host: "0.0.0.0" });
    console.log(`DCA server listening on port ${port}`);
    return dcaServer;
  } catch (err: any) {
    console.error(err);
    throw err;
  }
}

export async function runAllTasks(
  provider: anchor.AnchorProvider,
  tuktukProgram: Program<Tuktuk>,
  taskQueue: PublicKey,
  crankTurner: Keypair
) {
  const taskQueueAcc = await tuktukProgram.account.taskQueueV0.fetch(taskQueue);

  // Find all task IDs that need to be executed (have a 1 in the bitmap)
  const taskIds: number[] = [];
  for (let i = 0; i < taskQueueAcc.taskBitmap.length; i++) {
    const byte = taskQueueAcc.taskBitmap[i];
    for (let bit = 0; bit < 8; bit++) {
      if ((byte & (1 << bit)) !== 0) {
        taskIds.push(i * 8 + bit);
      }
    }
  }

  // Execute all tasks, returning each run's signature so a caller can read its logs.
  const signatures: string[] = [];
  for (const taskId of taskIds) {
    const task = taskKey(taskQueue, taskId)[0];
    const taskAcc = await tuktukProgram.account.taskV0.fetch(task);
    if (
      (taskAcc.trigger.timestamp?.[0]?.toNumber() || 0) >
        new Date().getTime() / 1000 ||
      taskAcc.transaction.remoteV0?.url?.includes(".helium.io")
    ) {
      continue;
    }
    console.log("Running task", taskId);

    const runTaskIxs = await runTask({
      program: tuktukProgram,
      task,
      crankTurner: crankTurner.publicKey,
    });
    signatures.push(
      await sendInstructions(
        provider,
        [
          ComputeBudgetProgram.setComputeUnitLimit({ units: 1400000 }),
          ...runTaskIxs,
        ],
        [crankTurner],
        crankTurner.publicKey
      )
    );
  }
  return signatures;
}

export { calculateExpectedOutput };
