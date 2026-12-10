import { init as initTuktuk, taskKey } from "@helium/tuktuk-sdk";
import { Commitment, PublicKey } from "@solana/web3.js";
import BN from "bn.js";
import { TASK_QUEUE_ID } from "./constants";

type TuktukProgram = Awaited<ReturnType<typeof initTuktuk>>;
type TaskV0 = Awaited<ReturnType<TuktukProgram["account"]["taskV0"]["fetch"]>>;

export type RemoteTaskCheck =
  | { ok: true; task: TaskV0 }
  | { ok: false; status: 400 | 404 | 409 | 503; reason: string };

/**
 * Checks that a request for a remote transaction comes from the task it names. A service that
 * signs remote transactions calls this before it signs: tuktuk does not bind the signature to the
 * URL a task stores, so this check is the only one that does.
 */
export async function verifyRemoteTask(
  tuktukProgram: TuktukProgram,
  args: {
    task: PublicKey;
    // From the request body.
    taskQueue: PublicKey;
    // From the request body.
    taskQueuedAt: BN;
    allowedQueues: PublicKey[];
    // The key this service signs with.
    expectedSigner: PublicKey;
    // The path and query of this request, built from its parsed parameters and not from the raw URL.
    expectedPathAndQuery: string;
    allowedOrigins: string[];
    commitment?: Commitment;
    retryWindowSecs?: number;
    // Defaults to the current time. Tests set it.
    nowSecs?: number;
  }
): Promise<RemoteTaskCheck> {
  const {
    task,
    taskQueue,
    taskQueuedAt,
    allowedQueues,
    expectedSigner,
    expectedPathAndQuery,
    allowedOrigins,
    commitment = "confirmed",
    retryWindowSecs = 60,
    nowSecs = Date.now() / 1000,
  } = args;
  if (!allowedQueues.some((queue) => queue.equals(taskQueue))) {
    return { ok: false, status: 400, reason: "Task queue is not allowed" };
  }

  const stored = await tuktukProgram.account.taskV0.fetchNullable(
    task,
    commitment
  );
  if (!stored) {
    // The crank turner can ask before this node has the task. It tries again after a 503.
    return taskQueuedAt.gt(new BN(Math.floor(nowSecs - retryWindowSecs)))
      ? { ok: false, status: 503, reason: "Task not found yet" }
      : { ok: false, status: 404, reason: "Task not found" };
  }
  // The stored task must live at the key of its own queue and id.
  if (
    !taskKey(stored.taskQueue, stored.id, tuktukProgram.programId)[0].equals(
      task
    )
  ) {
    return {
      ok: false,
      status: 400,
      reason: "Task key is not the key of its queue and id",
    };
  }
  if (!stored.taskQueue.equals(taskQueue)) {
    return { ok: false, status: 400, reason: "Task is not on this task queue" };
  }
  // A task id is used again after the task closes. The queued time tells the two tasks apart.
  if (!stored.queuedAt.eq(taskQueuedAt)) {
    return {
      ok: false,
      status: 409,
      reason: "Task queued time does not match",
    };
  }

  const remote = stored.transaction.remoteV0;
  if (!remote) {
    return { ok: false, status: 400, reason: "Task is not a remote task" };
  }
  if (!remote.signer.equals(expectedSigner)) {
    return { ok: false, status: 400, reason: "Task names another signer" };
  }

  let url: URL;
  try {
    url = new URL(remote.url);
  } catch {
    return { ok: false, status: 400, reason: "Task URL is not valid" };
  }
  if (!allowedOrigins.includes(url.origin)) {
    return { ok: false, status: 400, reason: "Task URL origin is not allowed" };
  }
  if (url.pathname + url.search !== expectedPathAndQuery) {
    return { ok: false, status: 400, reason: "Task URL is not this request" };
  }

  return { ok: true, task: stored };
}

/** The task queues in a comma-separated `envValue`, or the Helium task queue when it has none. */
export function allowedTaskQueues(envValue?: string): PublicKey[] {
  const queues = (envValue || "")
    .split(",")
    .map((queue) => queue.trim())
    .filter(Boolean)
    .map((queue) => new PublicKey(queue));
  return queues.length > 0 ? queues : [TASK_QUEUE_ID];
}

/** The URL origins in a comma-separated `envValue`. Throws when an entry is not an http or https URL. */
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
