import { Program } from "@anchor-lang/core";
import { HplCrons } from "@helium/idls/lib/types/hpl_crons";
import { init as initTuktuk } from "@helium/tuktuk-sdk";
import { AccountMeta, PublicKey } from "@solana/web3.js";
import { relinquishTaskKey } from "./pdas";

/** The largest task account hpl-crons decodes. */
const MAX_TASK_LEN = 2048;

export type RelinquishTaskQueueing =
  | { kind: "queue"; remainingAccounts: AccountMeta[] }
  | { kind: "taskQueued" };

/**
 * How to queue the relinquish task of `marker` on `task`. hpl-crons records one task per marker.
 * It refuses a new task while the recorded task account is a tuktuk-owned TaskV0 of at most
 * MAX_TASK_LEN bytes whose compiled transaction names the relinquish_task PDA of `marker`. It needs the recorded task as a remaining
 * account when that task is not `task`.
 */
export const relinquishTaskQueueing = async (
  program: Program<HplCrons>,
  tuktukProgram: Awaited<ReturnType<typeof initTuktuk>>,
  marker: PublicKey,
  task: PublicKey
): Promise<RelinquishTaskQueueing> => {
  const relinquishTask = relinquishTaskKey(marker, program.programId)[0];
  const recorded =
    await program.account.relinquishTaskV0.fetchNullable(relinquishTask);
  if (!recorded) {
    return { kind: "queue", remainingAccounts: [] };
  }
  const recordedTask = await program.provider.connection.getAccountInfo(
    recorded.task
  );
  if (
    recordedTask &&
    recordedTask.owner.equals(tuktukProgram.programId) &&
    recordedTask.data.length > 0 &&
    recordedTask.data.length <= MAX_TASK_LEN &&
    compiledAccounts(tuktukProgram, recordedTask.data).some((account) =>
      account.equals(relinquishTask)
    )
  ) {
    return { kind: "taskQueued" };
  }
  return {
    kind: "queue",
    remainingAccounts: recorded.task.equals(task)
      ? []
      : [{ pubkey: recorded.task, isWritable: false, isSigner: false }],
  };
};

/** The accounts of the compiled transaction in `data`, or none when `data` is not a TaskV0. */
const compiledAccounts = (
  tuktukProgram: Awaited<ReturnType<typeof initTuktuk>>,
  data: Buffer
): PublicKey[] => {
  try {
    const decoded = tuktukProgram.coder.accounts.decode("taskV0", data);
    return decoded.transaction.compiledV0?.[0]?.accounts ?? [];
  } catch {
    return [];
  }
};
