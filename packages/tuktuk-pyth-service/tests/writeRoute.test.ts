import { AnchorProvider, BN, Program, Wallet } from "@anchor-lang/core";
import { init as initHplCrons } from "@helium/hpl-crons-sdk";
import { Tuktuk } from "@helium/tuktuk-idls/lib/types/tuktuk";
import { taskKey } from "@helium/tuktuk-sdk";
import {
  Connection,
  Keypair,
  PublicKey,
  TransactionInstruction,
} from "@solana/web3.js";
import { expect } from "chai";
import Fastify, { FastifyInstance } from "fastify";
import { readFileSync } from "fs";
import path from "path";
import { sign } from "tweetnacl";
import { registerWrite, urlOrigins } from "../src/writeRoute";

const ORIGIN = "https://tuktuk-pyth-v2.web.helium.io";

const key = () => Keypair.generate().publicKey;
const readIdl = (file: string) => JSON.parse(readFileSync(file, "utf8"));

describe("POST /v1/write/:priceUpdateId", () => {
  let server: FastifyInstance;
  let tuktukProgram: Program<Tuktuk>;

  const keypair = Keypair.generate();
  const taskQueue = key();
  const TASK_ID = 3;
  const task = taskKey(taskQueue, TASK_ID)[0];
  const priceAccount = key();
  const feedId = Array.from({ length: 32 }, (_, i) => i);
  // Three small instructions: one transaction holds them all.
  const updateInstructions = [1, 2, 3].map(
    (n) =>
      new TransactionInstruction({
        programId: key(),
        keys: [],
        data: Buffer.from([n]),
      }),
  );

  // State the route reads, reset before each test.
  let storedTask: any;
  let calls: { hermes: number; db: number; priceAccount: number };
  let encodedVaa: { data: Buffer } | null;
  let vaaInstructions: TransactionInstruction[];

  const pathFor = (account: PublicKey, query = "") =>
    `/v1/write/${account.toBase58()}${query}`;
  const remoteTask = (changes: Record<string, unknown> = {}) => ({
    taskQueue,
    id: TASK_ID,
    queuedAt: new BN(Math.floor(Date.now() / 1000) - 120),
    transaction: {
      remoteV0: {
        url: `${ORIGIN}${pathFor(priceAccount)}`,
        signer: keypair.publicKey,
      },
    },
    ...changes,
  });
  // A continuation task as return_pyth_task_v1 stores it.
  const stepTask = (query: string) =>
    remoteTask({
      transaction: {
        remoteV0: {
          url: `${ORIGIN}${pathFor(priceAccount, query)}`,
          signer: keypair.publicKey,
        },
      },
    });

  const post = (urlPath: string, body: Record<string, string> = {}) =>
    server.inject({
      method: "POST",
      url: urlPath,
      payload: {
        task: task.toBase58(),
        task_queue: taskQueue.toBase58(),
        task_queued_at: storedTask
          ? storedTask.queuedAt.toString()
          : String(Math.floor(Date.now() / 1000) - 120),
        ...body,
      },
    });

  before(async () => {
    // No RPC call is made: every account read below is stubbed.
    const provider = new AnchorProvider(
      new Connection("http://127.0.0.1:1"),
      new Wallet(Keypair.generate()),
      {},
    );
    const repoRoot = path.join(__dirname, "..", "..", "..");
    // The tuktuk IDL as mainnet serves it (0.2.13).
    tuktukProgram = new Program<Tuktuk>(
      readIdl(
        path.join(
          repoRoot,
          "packages/tuktuk-dca-service/tests/fixtures/tuktuk.json",
        ),
      ),
      provider,
    );
    (tuktukProgram.account.taskV0 as any).fetchNullable = async (
      k: PublicKey,
    ) => (storedTask && k.equals(task) ? storedTask : null);
    const hplCronsProgram = initHplCrons(
      provider,
      undefined,
      readIdl(path.join(repoRoot, "target/idl/hpl_crons.json")),
    );

    const stored = new Map<string, any>();
    const priceUpdates = {
      findByPk: async (id: string) => {
        calls.db++;
        return stored.get(id) ?? null;
      },
      create: async (row: any) => {
        calls.db++;
        stored.set(row.priceUpdateId, { ...row, updatedAt: new Date() });
      },
      update: async (row: any, { where }: any) => {
        calls.db++;
        stored.set(where.priceUpdateId, {
          ...stored.get(where.priceUpdateId),
          ...row,
          updatedAt: new Date(),
        });
      },
    };

    server = Fastify();
    registerWrite(server, {
      keypair,
      priceAccounts: [priceAccount],
      allowedQueues: [taskQueue],
      allowedOrigins: [ORIGIN],
      getTuktukProgram: async () => tuktukProgram,
      getHplCronsProgram: () => hplCronsProgram,
      connection: { getAccountInfo: async () => encodedVaa as any },
      makePythReceiver: () =>
        ({
          receiver: {
            account: {
              priceUpdateV2: {
                fetch: async () => {
                  calls.priceAccount++;
                  return { priceMessage: { feedId } };
                },
              },
            },
          },
        }) as any,
      hermes: {
        getLatestPriceUpdates: async () => {
          calls.hermes++;
          return { binary: { data: ["AAAA"] } } as any;
        },
      },
      priceUpdates: priceUpdates as any,
      encodedVaaSeeds: (id) => [Buffer.from("vaa"), Buffer.from(id)],
      generateAllVaaInstructions: async () => ({
        allInstructions: vaaInstructions.map((instruction) => ({
          instruction,
          accountsSize: 0,
        })),
        encodedVaaAddress: key(),
      }),
    });
    await server.ready();
  });

  after(async () => {
    await server?.close();
  });

  beforeEach(() => {
    storedTask = remoteTask();
    calls = { hermes: 0, db: 0, priceAccount: 0 };
    encodedVaa = null;
    vaaInstructions = updateInstructions;
  });

  it("signs the first step of an allowed price account", async () => {
    const res = await post(pathFor(priceAccount));

    expect(res.statusCode).to.equal(200);
    const body = res.json();
    const serialized = Buffer.from(body.transaction, "base64");
    expect(
      sign.detached.verify(
        Uint8Array.from(serialized),
        Buffer.from(body.signature, "base64"),
        keypair.publicKey.toBytes(),
      ),
    ).to.equal(true);
    const remote = tuktukProgram.coder.accounts.decode(
      "remoteTaskTransactionV0",
      serialized,
    );
    expect(
      remote.transaction.instructions.map((ix: any) => [...ix.data]),
    ).to.deep.equal([[1], [2], [3]]);
  });

  it("signs the remaining steps of a continuation task", async () => {
    storedTask = stepTask("?i=1");
    // An encoded VAA account in the Writing state.
    encodedVaa = { data: Buffer.from([0, 0, 0, 0, 0, 0, 0, 0, 1]) };

    const res = await post(pathFor(priceAccount, "?i=1"));

    expect(res.statusCode).to.equal(200);
    const remote = tuktukProgram.coder.accounts.decode(
      "remoteTaskTransactionV0",
      Buffer.from(res.json().transaction, "base64"),
    );
    expect(
      remote.transaction.instructions.map((ix: any) => [...ix.data]),
    ).to.deep.equal([[2], [3]]);
  });

  it("refuses a price account that is not allowed before any read", async () => {
    const other = key();
    storedTask = remoteTask({
      transaction: {
        remoteV0: {
          url: `${ORIGIN}${pathFor(other)}`,
          signer: keypair.publicKey,
        },
      },
    });

    const res = await post(pathFor(other));

    expect(res.statusCode).to.equal(400);
    expect(res.json()).to.not.have.property("signature");
    expect(calls).to.deep.equal({ hermes: 0, db: 0, priceAccount: 0 });
  });

  it("refuses a task that does not exist and signs nothing", async () => {
    storedTask = null;

    const res = await post(pathFor(priceAccount));

    expect(res.statusCode).to.equal(404);
    expect(res.json()).to.not.have.property("signature");
    expect(calls).to.deep.equal({ hermes: 0, db: 0, priceAccount: 0 });
  });

  it("refuses a step the task does not name", async () => {
    storedTask = stepTask("?i=1");

    const res = await post(pathFor(priceAccount, "?i=2"));

    expect(res.statusCode).to.equal(400);
    expect(res.json()).to.not.have.property("signature");
  });

  it("refuses a negative step before any read", async () => {
    const res = await post(pathFor(priceAccount, "?i=-1"));

    expect(res.statusCode).to.equal(400);
    expect(res.json()).to.not.have.property("signature");
    expect(calls).to.deep.equal({ hermes: 0, db: 0, priceAccount: 0 });
  });

  it("refuses a step past the last instruction", async () => {
    storedTask = stepTask("?i=999");

    const res = await post(pathFor(priceAccount, "?i=999"));

    expect(res.statusCode).to.equal(400);
    expect(res.json()).to.not.have.property("signature");
  });

  // An encoded VAA account a newer chain has already moved to Verified.
  const verifiedVaa = () => ({
    data: Buffer.from([0, 0, 0, 0, 0, 0, 0, 0, 2]),
  });
  const decodeRemote = (res: any) =>
    tuktukProgram.coder.accounts.decode(
      "remoteTaskTransactionV0",
      Buffer.from(res.json().transaction, "base64"),
    );

  it("ends an old continuation with a memo when its encoded VAA is not Writing", async () => {
    // Queued 120 s ago: past the stale-read window, so the status is real.
    storedTask = stepTask("?i=1");
    encodedVaa = verifiedVaa();

    const res = await post(pathFor(priceAccount, "?i=1"));

    expect(res.statusCode).to.equal(200);
    const body = res.json();
    const remote = decodeRemote(res);
    expect(remote.transaction.instructions).to.have.length(1);
    const [memo] = remote.transaction.instructions;
    expect(body.remaining_accounts[memo.programIdIndex].pubkey).to.equal(
      "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr",
    );
    expect(Buffer.from(memo.data).toString("utf8")).to.contain(
      "reads Verified, not Writing",
    );
  });

  it("serves the writes of a recent continuation whose encoded VAA is not Writing", async () => {
    // Queued 10 s ago: inside the stale-read window, so the read may lag.
    storedTask = {
      ...stepTask("?i=1"),
      queuedAt: new BN(Math.floor(Date.now() / 1000) - 10),
    };
    encodedVaa = verifiedVaa();

    const res = await post(pathFor(priceAccount, "?i=1"));

    expect(res.statusCode).to.equal(200);
    expect(
      decodeRemote(res).transaction.instructions.map((ix: any) => [...ix.data]),
    ).to.deep.equal([[2], [3]]);
  });

  it("serves the price update when it is the only step left, whatever the status", async () => {
    storedTask = stepTask("?i=2");
    encodedVaa = verifiedVaa();

    const res = await post(pathFor(priceAccount, "?i=2"));

    expect(res.statusCode).to.equal(200);
    expect(
      decodeRemote(res).transaction.instructions.map((ix: any) => [...ix.data]),
    ).to.deep.equal([[3]]);
  });

  it("ends the chain with a memo when a step fits no transaction", async () => {
    // The second step is larger than a remote task transaction can be.
    vaaInstructions = [
      updateInstructions[0],
      new TransactionInstruction({
        programId: key(),
        keys: [],
        data: Buffer.alloc(800, 9),
      }),
    ];
    storedTask = stepTask("?i=1");
    // An encoded VAA account in the Writing state.
    encodedVaa = { data: Buffer.from([0, 0, 0, 0, 0, 0, 0, 0, 1]) };

    const res = await post(pathFor(priceAccount, "?i=1"));

    expect(res.statusCode).to.equal(200);
    const body = res.json();
    const remote = tuktukProgram.coder.accounts.decode(
      "remoteTaskTransactionV0",
      Buffer.from(body.transaction, "base64"),
    );
    expect(remote.transaction.instructions).to.have.length(1);
    const [memo] = remote.transaction.instructions;
    expect(body.remaining_accounts[memo.programIdIndex].pubkey).to.equal(
      "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr",
    );
    expect(Buffer.from(memo.data).toString("utf8")).to.contain("step 1");
  });

  it("refuses a task queue that is not allowed", async () => {
    const otherQueue = key();
    storedTask = remoteTask({ taskQueue: otherQueue });

    const res = await post(pathFor(priceAccount), {
      task_queue: otherQueue.toBase58(),
    });

    expect(res.statusCode).to.equal(400);
    expect(res.json()).to.not.have.property("signature");
  });
});

describe("urlOrigins", () => {
  it("reads the origin of each entry in a comma-separated list", () => {
    expect(
      urlOrigins(" https://a.example/v1 , ,http://b.example:8080", "ORIGINS"),
    ).to.deep.equal(["https://a.example", "http://b.example:8080"]);
  });

  it("refuses an entry without an http or https scheme", () => {
    expect(() => urlOrigins("a.example", "ORIGINS")).to.throw("ORIGINS");
    expect(() => urlOrigins("ftp://a.example", "ORIGINS")).to.throw("ORIGINS");
  });
});
