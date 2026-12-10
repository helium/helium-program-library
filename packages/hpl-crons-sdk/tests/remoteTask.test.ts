import { BN } from "@anchor-lang/core";
import { Keypair, PublicKey } from "@solana/web3.js";
import { expect } from "chai";
import { PROGRAM_ID as TUKTUK_PROGRAM_ID, taskKey } from "@helium/tuktuk-sdk";
import {
  allowedTaskQueues,
  TASK_QUEUE_ID,
  urlOrigins,
  verifyRemoteTask,
} from "../src";

const NOW_SECS = 1_800_000_000;
const QUEUED_AT = new BN(NOW_SECS - 5);
const ORIGIN = "https://hnt-rewards.oracle.helium.io";

describe("verifyRemoteTask", () => {
  const taskQueue = Keypair.generate().publicKey;
  const TASK_ID = 7;
  const task = taskKey(taskQueue, TASK_ID)[0];
  const signer = Keypair.generate().publicKey;
  const wallet = Keypair.generate().publicKey.toBase58();
  const pathAndQuery = `/v1/tuktuk/wallet/${wallet}`;

  // A task as tuktuk stores it, with `changes` applied.
  const storedTask = (changes: Record<string, unknown> = {}) => ({
    taskQueue,
    id: TASK_ID,
    queuedAt: QUEUED_AT,
    transaction: { remoteV0: { url: `${ORIGIN}${pathAndQuery}`, signer } },
    ...changes,
  });
  // A tuktuk program whose chain holds `stored` at `at` and nothing elsewhere.
  const programWith = (
    stored: ReturnType<typeof storedTask> | null,
    at: PublicKey = task
  ) =>
    ({
      programId: TUKTUK_PROGRAM_ID,
      account: {
        taskV0: {
          fetchNullable: async (key: PublicKey) =>
            key.equals(at) ? stored : null,
        },
      },
    }) as any;
  // A stored task whose URL is `url`.
  const storedTaskWithUrl = (url: string) =>
    storedTask({ transaction: { remoteV0: { url, signer } } });
  const verify = (
    stored: ReturnType<typeof storedTask> | null,
    changes: Partial<Parameters<typeof verifyRemoteTask>[1]> = {}
  ) =>
    verifyRemoteTask(programWith(stored), {
      task,
      taskQueue,
      taskQueuedAt: QUEUED_AT,
      allowedQueues: [taskQueue],
      expectedSigner: signer,
      expectedPathAndQuery: pathAndQuery,
      allowedOrigins: [ORIGIN],
      nowSecs: NOW_SECS,
      ...changes,
    });

  it("rejects a queue that is not allowed", async () => {
    const check = await verify(storedTask(), {
      allowedQueues: [Keypair.generate().publicKey],
    });

    expect(check).to.include({ ok: false, status: 400 });
  });

  it("returns 503 for a missing task inside the retry window", async () => {
    const check = await verify(null);

    expect(check).to.include({ ok: false, status: 503 });
  });

  it("returns 404 for a missing task after the retry window", async () => {
    const check = await verify(null, { nowSecs: NOW_SECS + 60 });

    expect(check).to.include({ ok: false, status: 404 });
  });

  it("rejects a task on another queue", async () => {
    const other = Keypair.generate().publicKey;
    const otherTask = taskKey(other, TASK_ID)[0];

    const check = await verifyRemoteTask(
      programWith(storedTask({ taskQueue: other }), otherTask),
      {
        task: otherTask,
        taskQueue,
        taskQueuedAt: QUEUED_AT,
        allowedQueues: [taskQueue],
        expectedSigner: signer,
        expectedPathAndQuery: pathAndQuery,
        allowedOrigins: [ORIGIN],
        nowSecs: NOW_SECS,
      }
    );

    expect(check).to.include({
      ok: false,
      status: 400,
      reason: "Task is not on this task queue",
    });
  });

  it("rejects a task key that is not the key of its stored queue and id", async () => {
    const check = await verify(storedTask({ id: TASK_ID + 1 }));

    expect(check).to.include({
      ok: false,
      status: 400,
      reason: "Task key is not the key of its queue and id",
    });
  });

  it("rejects a queued_at mismatch", async () => {
    const check = await verify(storedTask(), {
      taskQueuedAt: QUEUED_AT.subn(1),
    });

    expect(check).to.include({ ok: false, status: 409 });
  });

  it("rejects a task that holds a compiled transaction", async () => {
    const check = await verify(
      storedTask({ transaction: { compiledV0: [{}] } })
    );

    expect(check).to.include({ ok: false, status: 400 });
  });

  it("rejects a task signed by another key", async () => {
    const check = await verify(
      storedTask({
        transaction: {
          remoteV0: {
            url: `${ORIGIN}${pathAndQuery}`,
            signer: Keypair.generate().publicKey,
          },
        },
      })
    );

    expect(check).to.include({ ok: false, status: 400 });
  });

  it("rejects a stored URL with an origin that is not in the list", async () => {
    const check = await verify(
      storedTaskWithUrl(`https://example.com${pathAndQuery}`),
      { allowedOrigins: [ORIGIN, "https://other.example"] }
    );

    expect(check).to.include({
      ok: false,
      status: 400,
      reason: "Task URL origin is not allowed",
    });
  });

  it("rejects a stored URL for another wallet", async () => {
    const check = await verify(
      storedTaskWithUrl(
        `${ORIGIN}/v1/tuktuk/wallet/${Keypair.generate().publicKey.toBase58()}`
      )
    );

    expect(check).to.include({ ok: false, status: 400 });
  });

  it("rejects a stored URL with a batchNumber when the request has none", async () => {
    const check = await verify(
      storedTaskWithUrl(`${ORIGIN}${pathAndQuery}?batchNumber=1`)
    );

    expect(check).to.include({ ok: false, status: 400 });
  });

  it("rejects a stored URL that is not a URL", async () => {
    const check = await verify(storedTaskWithUrl(pathAndQuery));

    expect(check).to.include({ ok: false, status: 400 });
  });

  it("accepts the task that this request names and returns it", async () => {
    const stored = storedTask();

    const check = await verify(stored, { allowedOrigins: [ORIGIN] });

    expect(check).to.deep.equal({ ok: true, task: stored });
  });

  it("rejects every origin when the origin list is empty", async () => {
    const check = await verify(storedTask(), { allowedOrigins: [] });

    expect(check).to.include({
      ok: false,
      status: 400,
      reason: "Task URL origin is not allowed",
    });
  });
});

describe("allowedTaskQueues", () => {
  it("allows only the Helium task queue when no value is set", () => {
    expect(allowedTaskQueues().map((q) => q.toBase58())).to.deep.equal([
      TASK_QUEUE_ID.toBase58(),
    ]);
  });

  it("reads the queues from a comma-separated value", () => {
    const queues = [Keypair.generate().publicKey, Keypair.generate().publicKey];

    expect(
      allowedTaskQueues(queues.map((q) => q.toBase58()).join(", ")).map((q) =>
        q.toBase58()
      )
    ).to.deep.equal(queues.map((q) => q.toBase58()));
  });
});

describe("urlOrigins", () => {
  it("reads the origin of each entry in a comma-separated list", () => {
    expect(
      urlOrigins(" https://a.example/v1 , ,http://b.example:8080", "ORIGINS")
    ).to.deep.equal(["https://a.example", "http://b.example:8080"]);
  });

  it("reads no origin from an unset or blank value", () => {
    expect(urlOrigins(undefined, "ORIGINS")).to.deep.equal([]);
    expect(urlOrigins(" , ", "ORIGINS")).to.deep.equal([]);
  });

  it("refuses an entry without an http or https scheme", () => {
    expect(() => urlOrigins("a.example", "ORIGINS")).to.throw(
      'ORIGINS entry "a.example" needs an http or https scheme'
    );
    expect(() => urlOrigins("ftp://a.example", "ORIGINS")).to.throw(
      'ORIGINS entry "ftp://a.example" needs an http or https scheme'
    );
  });
});
