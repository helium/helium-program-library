import { BN, Program } from "@anchor-lang/core";
import { HplCrons } from "@helium/idls/lib/types/hpl_crons";
import { AccountInfo, Keypair, PublicKey } from "@solana/web3.js";
import { expect } from "chai";
import { existsSync, readFileSync } from "fs";
import { resolve } from "path";
import { relinquishTaskQueueing } from "../src";

const HPL_CRONS_IDL = resolve(__dirname, "../../../target/idl/hpl_crons.json");
const TUKTUK_IDL = resolve(
  __dirname,
  "../../tuktuk-dca-service/tests/fixtures/tuktuk.json"
);

describe("relinquishTaskQueueing", () => {
  const marker = Keypair.generate().publicKey;
  const newTask = Keypair.generate().publicKey;
  const storedTask = Keypair.generate().publicKey;
  // The PDA hpl-crons derives from ["relinquish_task", marker].
  let relinquishTask: PublicKey;
  let program: Program<HplCrons>;
  let tuktuk: Program<any>;
  // What the stub chain holds at each address.
  let chain: Map<string, AccountInfo<Buffer>>;

  const holding = (data: Buffer, owner: PublicKey): AccountInfo<Buffer> => ({
    data,
    owner,
    lamports: 1_000_000,
    executable: false,
    rentEpoch: 0,
  });
  const storeRelinquishTask = async (task: PublicKey) =>
    chain.set(
      relinquishTask.toBase58(),
      holding(
        await program.coder.accounts.encode("relinquishTaskV0", {
          marker,
          rentRefund: Keypair.generate().publicKey,
          bumpSeed: 255,
          task,
        }),
        program.programId
      )
    );
  // A tuktuk task at `address` whose compiled transaction names `accounts`.
  const storeTuktukTask = async (
    address: PublicKey,
    accounts: PublicKey[],
    { owner = tuktuk.programId, length = 0 } = {}
  ) => {
    const data = await tuktuk.coder.accounts.encode("taskV0", {
      taskQueue: Keypair.generate().publicKey,
      rentAmount: new BN(0),
      crankReward: new BN(0),
      id: 0,
      trigger: { now: {} },
      rentRefund: Keypair.generate().publicKey,
      transaction: {
        compiledV0: [
          {
            numRwSigners: 0,
            numRoSigners: 0,
            numRw: 0,
            accounts,
            instructions: [],
            signerSeeds: [],
          },
        ],
      },
      queuedAt: new BN(0),
      bumpSeed: 255,
      freeTasks: 0,
      description: "",
    });
    chain.set(
      address.toBase58(),
      holding(
        Buffer.concat([data, Buffer.alloc(Math.max(0, length - data.length))]),
        owner
      )
    );
  };

  before(() => {
    for (const path of [HPL_CRONS_IDL, TUKTUK_IDL]) {
      if (!existsSync(path)) {
        throw new Error(
          `${path} is missing. Run \`anchor build\` at the repo root first.`
        );
      }
    }
    const accountInfo = (key: PublicKey) => chain.get(key.toBase58()) ?? null;
    const connection = {
      getAccountInfo: async (key: PublicKey) => accountInfo(key),
      getAccountInfoAndContext: async (key: PublicKey) => ({
        context: { slot: 1 },
        value: accountInfo(key),
      }),
    };
    program = new Program<HplCrons>(
      JSON.parse(readFileSync(HPL_CRONS_IDL, "utf8")),
      { connection } as any
    );
    tuktuk = new Program<any>(JSON.parse(readFileSync(TUKTUK_IDL, "utf8")), {
      connection,
    } as any);
    relinquishTask = PublicKey.findProgramAddressSync(
      [Buffer.from("relinquish_task"), marker.toBuffer()],
      program.programId
    )[0];
  });

  beforeEach(() => {
    chain = new Map();
  });

  const queueing = () =>
    relinquishTaskQueueing(program, tuktuk as any, marker, newTask);
  const queueWithStoredTask = {
    kind: "queue",
    remainingAccounts: [
      { pubkey: storedTask, isWritable: false, isSigner: false },
    ],
  };

  it("queues with no extra account when the marker has no relinquish task", async () => {
    expect(await queueing()).to.deep.equal({
      kind: "queue",
      remainingAccounts: [],
    });
  });

  it("queues with no extra account when the recorded task is the new task", async () => {
    await storeRelinquishTask(newTask);

    expect(await queueing()).to.deep.equal({
      kind: "queue",
      remainingAccounts: [],
    });
  });

  it("does not queue while the new task slot holds this marker's relinquish task", async () => {
    await storeRelinquishTask(newTask);
    await storeTuktukTask(newTask, [relinquishTask]);

    expect(await queueing()).to.deep.equal({ kind: "taskQueued" });
  });

  it("names a recorded task that left the queue as a read-only remaining account", async () => {
    await storeRelinquishTask(storedTask);

    expect(await queueing()).to.deep.equal(queueWithStoredTask);
  });

  it("treats a recorded task account with no data as gone", async () => {
    await storeRelinquishTask(storedTask);
    chain.set(
      storedTask.toBase58(),
      holding(Buffer.alloc(0), PublicKey.default)
    );

    expect(await queueing()).to.deep.equal(queueWithStoredTask);
  });

  it("does not queue while the recorded task names this marker's relinquish task", async () => {
    await storeRelinquishTask(storedTask);
    await storeTuktukTask(storedTask, [
      Keypair.generate().publicKey,
      relinquishTask,
    ]);

    expect(await queueing()).to.deep.equal({ kind: "taskQueued" });
  });

  it("queues when another task reuses the recorded task id", async () => {
    await storeRelinquishTask(storedTask);
    await storeTuktukTask(storedTask, [Keypair.generate().publicKey]);

    expect(await queueing()).to.deep.equal(queueWithStoredTask);
  });

  it("queues when a task naming this marker's relinquish task is larger than 2048 bytes", async () => {
    await storeRelinquishTask(storedTask);
    await storeTuktukTask(storedTask, [relinquishTask], { length: 2049 });

    expect(await queueing()).to.deep.equal(queueWithStoredTask);
  });

  it("decodes a task naming this marker's relinquish task at exactly 2048 bytes", async () => {
    await storeRelinquishTask(storedTask);
    await storeTuktukTask(storedTask, [relinquishTask], { length: 2048 });

    expect(await queueing()).to.deep.equal({ kind: "taskQueued" });
  });

  it("queues when a TaskV0 naming this marker's relinquish task is not owned by tuktuk", async () => {
    await storeRelinquishTask(storedTask);
    await storeTuktukTask(storedTask, [relinquishTask], {
      owner: Keypair.generate().publicKey,
    });

    expect(await queueing()).to.deep.equal(queueWithStoredTask);
  });

  it("queues when the recorded task account is not a tuktuk task", async () => {
    await storeRelinquishTask(storedTask);
    chain.set(
      storedTask.toBase58(),
      holding(Buffer.alloc(100, 1), Keypair.generate().publicKey)
    );

    expect(await queueing()).to.deep.equal(queueWithStoredTask);
  });
});
