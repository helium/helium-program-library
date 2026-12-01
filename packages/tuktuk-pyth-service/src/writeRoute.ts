import { BN, Program } from "@anchor-lang/core";
import { init as initHplCrons, verifyRemoteTask } from "@helium/hpl-crons-sdk";
import { truthy } from "@helium/spl-utils";
import { Tuktuk } from "@helium/tuktuk-idls/lib/types/tuktuk";
import {
  compileTransaction,
  customSignerKey,
  RemoteTaskTransactionV0,
} from "@helium/tuktuk-sdk";
import { HermesClient } from "@pythnetwork/hermes-client";
import { PythSolanaReceiver } from "@pythnetwork/pyth-solana-receiver";
import {
  Connection,
  Keypair,
  PublicKey,
  TransactionInstruction,
} from "@solana/web3.js";
import { FastifyInstance } from "fastify";
import { sign } from "tweetnacl";
import type { PythPriceUpdate } from "./model";

export type WriteDeps = {
  keypair: Keypair;
  // Price accounts this service writes.
  priceAccounts: PublicKey[];
  allowedQueues: PublicKey[];
  // Origins of the task URLs. An empty list refuses every task.
  allowedOrigins: string[];
  getTuktukProgram: () => Promise<Program<Tuktuk>>;
  getHplCronsProgram: () => ReturnType<typeof initHplCrons>;
  connection: Pick<Connection, "getAccountInfo">;
  makePythReceiver: (payer: PublicKey) => PythSolanaReceiver;
  hermes: Pick<HermesClient, "getLatestPriceUpdates">;
  priceUpdates: typeof PythPriceUpdate;
  encodedVaaSeeds: (feedId: number[] | Uint8Array) => Buffer[];
  // Builds every instruction of the update from the base64 price update.
  generateAllVaaInstructions: (
    priceUpdate: string,
    feedId: number[],
    priceUpdateId: string,
    taskQueue: PublicKey,
    pythProgram: PythSolanaReceiver,
  ) => Promise<{
    allInstructions: {
      instruction: TransactionInstruction;
      accountsSize: number;
    }[];
    encodedVaaAddress: PublicKey;
  }>;
};

const MAX_SERIALIZED_LENGTH = 702;

const MEMO_PROGRAM_ID = new PublicKey(
  "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr",
);

// Offsets within an EncodedVaa account: 8-byte anchor discriminator, then
// Header { status: u8, write_authority: Pubkey, version: u8 }.
const ENCODED_VAA_STATUS_OFFSET = 8;
const ENCODED_VAA_STATUS_WRITING = 1;
const ENCODED_VAA_STATUS_VERIFIED = 2;

// A continuation task is queued by the same transaction that just advanced the
// VAA account (ReturnPythTaskV0 runs alongside InitEncodedVaa), so an RPC read
// taken moments after the task was queued can lag behind that write.
const STALE_READ_WINDOW_SECS = 60;
// Account reads through this RPC have been observed >10s stale; poll well past
// that so a lagging read can't fake a missing account within the tick budget.
const PREFLIGHT_POLL_TIMEOUT_MS = 30_000;
const PREFLIGHT_POLL_INTERVAL_MS = 1_000;

async function sendMemoResponse(
  reply: any,
  task: PublicKey,
  taskQueuedAt: BN,
  tuktukProgram: Program<Tuktuk>,
  message: string,
  keypair: Keypair,
) {
  const memoInstruction = new TransactionInstruction({
    keys: [],
    programId: MEMO_PROGRAM_ID,
    data: Buffer.from(message, "utf8"),
  });

  const { transaction, remainingAccounts } = await compileTransaction(
    [memoInstruction],
    [],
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
    remoteTx,
  );

  reply.status(200).send({
    transaction: serialized.toString("base64"),
    signature: Buffer.from(
      sign.detached(Uint8Array.from(serialized), keypair.secretKey),
    ).toString("base64"),
    remaining_accounts: remainingAccounts.map((acc) => ({
      pubkey: acc.pubkey.toBase58(),
      is_signer: acc.isSigner,
      is_writable: acc.isWritable,
    })),
  });
}

async function processVaaInstructions(
  deps: WriteDeps,
  request: any,
  reply: any,
  // From the verified task.
  {
    task,
    taskQueue,
    taskQueuedAt,
  }: { task: PublicKey; taskQueue: PublicKey; taskQueuedAt: BN },
  priceUpdateId: string,
  feedId: number[],
  index: number = 0,
) {
  const tuktukProgram = await deps.getTuktukProgram();
  const [payer, payerBump] = customSignerKey(taskQueue, [
    Buffer.from("pyth-payer"),
  ]);
  const hplCronsProgram = await deps.getHplCronsProgram();

  const pythProgram: PythSolanaReceiver = deps.makePythReceiver(payer);

  const [tuktukEncodedVaa, bump] = customSignerKey(
    taskQueue,
    deps.encodedVaaSeeds(feedId),
  );

  // Get price update data
  const priceUpdateModel = await deps.priceUpdates.findByPk(priceUpdateId);
  if (!priceUpdateModel) {
    throw new Error(
      `Price update not found for price update id: ${priceUpdateId}`,
    );
  }
  // Generate all instructions
  const { allInstructions, encodedVaaAddress } =
    await deps.generateAllVaaInstructions(
      priceUpdateModel.priceUpdate,
      feedId,
      priceUpdateId,
      taskQueue,
      pythProgram,
    );
  // A step past the last instruction has nothing to write.
  if (index >= allInstructions.length) {
    return reply.status(400).send({ message: "Step out of range" });
  }

  // Continuation pre-flight: if the encoded VAA account is gone, or another
  // chain has moved it out of Writing, our remaining instructions are a
  // foregone failure — bail with a no-op memo tx so tuktuk doesn't burn
  // retries. Our RPC has been observed lagging >10s on account reads, so a
  // wrong *status* is trusted only once the task is older than the stale-read
  // window; before that it is logged and left to the turner's simulation.
  if (index > 0) {
    const onlyPriceUpdateLeft = index === allInstructions.length - 1;
    const queuedAgoSecs =
      Math.floor(Date.now() / 1000) - taskQueuedAt.toNumber();

    let accountInfo = await deps.connection.getAccountInfo(tuktukEncodedVaa);

    // A missing account can also be a stale read that predates the chain's own
    // create (the continuation task is queued by the same transaction). If the
    // task was queued moments ago, re-poll before concluding it's gone.
    if (!accountInfo) {
      if (queuedAgoSecs < STALE_READ_WINDOW_SECS) {
        const deadline = Date.now() + PREFLIGHT_POLL_TIMEOUT_MS;
        while (!accountInfo && Date.now() < deadline) {
          await new Promise((resolve) =>
            setTimeout(resolve, PREFLIGHT_POLL_INTERVAL_MS),
          );
          // Poll at 'processed' — we only need existence, and it shaves the
          // confirmation lag off the stale-read wait.
          accountInfo = await deps.connection.getAccountInfo(
            tuktukEncodedVaa,
            "processed",
          );
        }
      }
    }

    if (!accountInfo) {
      return sendMemoResponse(
        reply,
        task,
        taskQueuedAt,
        tuktukProgram,
        `pyth: encoded VAA ${tuktukEncodedVaa.toBase58()} no longer exists; another chain consumed it`,
        deps.keypair,
      );
    }

    const status = accountInfo.data[ENCODED_VAA_STATUS_OFFSET];
    if (!onlyPriceUpdateLeft && status !== ENCODED_VAA_STATUS_WRITING) {
      const statusName =
        status === ENCODED_VAA_STATUS_VERIFIED
          ? "Verified"
          : `status=${status}`;
      // Past the stale-read window the status is real: a newer chain re-used
      // this feed's account, and these writes can never land.
      if (queuedAgoSecs >= STALE_READ_WINDOW_SECS) {
        return sendMemoResponse(
          reply,
          task,
          taskQueuedAt,
          tuktukProgram,
          `pyth: encoded VAA ${tuktukEncodedVaa.toBase58()} reads ${statusName}, not Writing; another chain re-used it`,
          deps.keypair,
        );
      }
      // Serve the writes anyway: our RPC has been observed lagging >10s on
      // account reads, while the crank turner simulates against its own RPC
      // with a fresh view. If the state is genuinely wrong the sim fails and
      // the turner retries; bailing here on a stale read costs the whole tick.
      request.log.warn(
        `pyth: encoded VAA ${tuktukEncodedVaa.toBase58()} reads ${statusName}, not Writing; serving writes and deferring to turner simulation`,
      );
    }
  }

  // Try to fit as many instructions as possible in this batch
  let currentIndex = index;
  let hasMoreInstructions = true;

  const instructions: {
    instruction: TransactionInstruction;
    accountsSize: number;
  }[] = [];
  while (currentIndex < allInstructions.length && hasMoreInstructions) {
    const currentInstruction = allInstructions[currentIndex];

    // Map the encoded VAA address for VAA-related instructions
    const mappedInstruction = {
      programId: currentInstruction.instruction.programId,
      keys: currentInstruction.instruction.keys.map((key) =>
        key.pubkey.equals(encodedVaaAddress)
          ? {
              isSigner: true,
              isWritable: true,
              pubkey: tuktukEncodedVaa,
            }
          : key,
      ),
      data: currentInstruction.instruction.data,
    };

    const testInstructions = [
      ...instructions,
      {
        instruction: mappedInstruction,
        accountsSize: currentInstruction.accountsSize,
      },
    ];

    // Determine if we need to requeue
    const nextIndex = currentIndex + 1;
    const isLastInstruction = nextIndex >= allInstructions.length;

    let requeueInstruction: TransactionInstruction | null = null;
    if (!isLastInstruction) {
      requeueInstruction = await hplCronsProgram.methods
        .returnPythTaskV1({
          index: nextIndex,
          // If next time we're at the last instruction, we don't need to requeue
          freeTasks: nextIndex + 1 >= allInstructions.length ? 0 : 1,
        })
        .accountsPartial({
          task: task,
          taskQueue: taskQueue,
          payer: payer,
        })
        .instruction();
    }

    // Test serialization with potential requeue instruction
    const finalTestInstructions = requeueInstruction
      ? [
          ...testInstructions,
          { instruction: requeueInstruction, accountsSize: 0 },
        ]
      : testInstructions;

    const allAccounts = finalTestInstructions
      .map((i) => i.instruction.keys)
      .flat();
    const bumpBuffer = Buffer.alloc(1);
    bumpBuffer.writeUint8(bump);
    const payerBumpBuffer = Buffer.alloc(1);
    payerBumpBuffer.writeUint8(payerBump);

    const { transaction, remainingAccounts } = await compileTransaction(
      finalTestInstructions.map((i) => i.instruction),
      [
        allAccounts.some(
          (acc) => acc.pubkey.equals(tuktukEncodedVaa) && acc.isSigner,
        )
          ? [...deps.encodedVaaSeeds(feedId), bumpBuffer]
          : undefined,
        allAccounts.some((acc) => acc.pubkey.equals(payer) && acc.isSigner)
          ? [Buffer.from("pyth-payer"), payerBumpBuffer]
          : undefined,
      ].filter(truthy),
    );

    const testRemoteTx = new RemoteTaskTransactionV0({
      task,
      taskQueuedAt,
      transaction: {
        ...transaction,
        accounts: remainingAccounts.map((acc) => acc.pubkey),
      },
    });

    // There's more accounts in the first bit
    let testSerialized: Buffer = Buffer.alloc(MAX_SERIALIZED_LENGTH + 1);
    try {
      testSerialized = await RemoteTaskTransactionV0.serialize(
        tuktukProgram.coder.accounts,
        testRemoteTx,
      );
    } catch (error) {
      // Overflow, most likely
    }

    const len =
      testSerialized.length +
      testInstructions.reduce((acc, i) => acc + i.accountsSize, 0);

    // Check if it fits within the limit
    if (len <= MAX_SERIALIZED_LENGTH) {
      instructions.push({
        instruction: mappedInstruction,
        accountsSize: currentInstruction.accountsSize,
      });
      currentIndex++;
    } else {
      // A step that fits no transaction by itself can never be served, so the
      // chain ends here.
      if (instructions.length === 0) {
        return sendMemoResponse(
          reply,
          task,
          taskQueuedAt,
          tuktukProgram,
          `pyth: step ${currentIndex} of ${allInstructions.length} does not fit in one transaction`,
          deps.keypair,
        );
      }
      const isLastInstruction = currentIndex >= allInstructions.length;
      if (!isLastInstruction) {
        instructions.push({
          instruction: await hplCronsProgram.methods
            .returnPythTaskV1({
              index: currentIndex,
              freeTasks: currentIndex + 1 >= allInstructions.length ? 0 : 1,
            })
            .accountsPartial({
              task: task,
              taskQueue: taskQueue,
              payer: payer,
            })
            .instruction(),
          accountsSize: 0,
        });
      }
      // If we can't fit this instruction, stop here and requeue
      hasMoreInstructions = false;
    }
  }

  // Final transaction compilation and response
  const bumpBuffer = Buffer.alloc(1);
  bumpBuffer.writeUint8(bump);
  const payerBumpBuffer = Buffer.alloc(1);
  payerBumpBuffer.writeUint8(payerBump);

  const allAccounts = instructions.map((i) => i.instruction.keys).flat();
  const { transaction, remainingAccounts } = await compileTransaction(
    instructions.map((i) => i.instruction),
    [
      allAccounts.some(
        (acc) => acc.pubkey.equals(tuktukEncodedVaa) && acc.isSigner,
      )
        ? [...deps.encodedVaaSeeds(feedId), bumpBuffer]
        : undefined,
      allAccounts.some((acc) => acc.pubkey.equals(payer) && acc.isSigner)
        ? [Buffer.from("pyth-payer"), payerBumpBuffer]
        : undefined,
    ].filter(truthy),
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
    remoteTx,
  );

  const resp = {
    transaction: serialized.toString("base64"),
    signature: Buffer.from(
      sign.detached(Uint8Array.from(serialized), deps.keypair.secretKey),
    ).toString("base64"),
    remaining_accounts: remainingAccounts.map((acc) => ({
      pubkey: acc.pubkey.toBase58(),
      is_signer: acc.isSigner,
      is_writable: acc.isWritable,
    })),
  };
  reply.status(200).send(resp);
}

// The URL origins in a comma-separated envValue. Throws when an entry is not
// an http or https URL.
export const urlOrigins = (
  envValue: string | undefined,
  source: string,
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
          `${source} entry "${origin}" needs an http or https scheme`,
        );
      }
      return url.origin;
    });

// Registered separately from index.ts so the route can be exercised with
// fastify.inject() in a unit test; index.ts reads the keypair at import time.
export const registerWrite = (server: FastifyInstance, deps: WriteDeps) => {
  server.post<{
    Body: { task_queue: string; task: string; task_queued_at: string };
    Params: { priceUpdateId: string };
    Querystring: { i?: string };
  }>("/v1/write/:priceUpdateId", async (request, reply) => {
    const priceUpdateId = request.params.priceUpdateId;
    if (!deps.priceAccounts.some((a) => a.toBase58() === priceUpdateId)) {
      return reply.status(400).send({ message: "Price account not allowed" });
    }
    const step = request.query.i ?? "0";
    if (!/^\d+$/.test(step)) {
      return reply.status(400).send({ message: "Invalid step" });
    }
    const index = parseInt(step, 10);
    // Sign only for a live RemoteV0 task of this service that names this
    // price account and this step.
    const check = await verifyRemoteTask(await deps.getTuktukProgram(), {
      task: new PublicKey(request.body.task),
      taskQueue: new PublicKey(request.body.task_queue),
      taskQueuedAt: new BN(request.body.task_queued_at),
      allowedQueues: deps.allowedQueues,
      expectedSigner: deps.keypair.publicKey,
      expectedPathAndQuery: `/v1/write/${priceUpdateId}${index > 0 ? `?i=${index}` : ""}`,
      allowedOrigins: deps.allowedOrigins,
    });
    if (!check.ok) {
      return reply.status(check.status).send({ message: check.reason });
    }
    const taskQueue = check.task.taskQueue;
    const [payer, payerBump] = customSignerKey(taskQueue, [
      Buffer.from("pyth-payer"),
    ]);
    const pythProgram: PythSolanaReceiver = deps.makePythReceiver(payer);
    const priceUpdate = await pythProgram.receiver.account.priceUpdateV2.fetch(
      new PublicKey(priceUpdateId),
    );
    const feedId = priceUpdate.priceMessage.feedId;
    async function getData() {
      const priceUpdates = await deps.hermes.getLatestPriceUpdates(
        [Buffer.from(feedId).toString("hex")],
        { encoding: "base64" },
      );
      const priceUpdateData = priceUpdates.binary.data[0];
      return priceUpdateData;
    }

    const existingUpdate = await deps.priceUpdates.findByPk(priceUpdateId);
    if (existingUpdate) {
      // Refetch on the first attempt when the cached VAA is older than 30s. Stale
      // VAAs can reference a rotated guardian set, which fails on-chain with
      // GuardianSetExpired. Continuation indices reuse whatever VAA we started with.
      if (
        index === 0 &&
        existingUpdate.updatedAt < new Date(Date.now() - 1000 * 30)
      ) {
        await deps.priceUpdates.update(
          {
            priceUpdate: await getData(),
          },
          { where: { priceUpdateId } },
        );
      }
    } else {
      await deps.priceUpdates.create({
        priceUpdateId,
        priceUpdate: await getData(),
      });
    }

    await processVaaInstructions(
      deps,
      request,
      reply,
      {
        task: new PublicKey(request.body.task),
        taskQueue,
        taskQueuedAt: new BN(request.body.task_queued_at),
      },
      priceUpdateId,
      feedId,
      index,
    );
  });
};
