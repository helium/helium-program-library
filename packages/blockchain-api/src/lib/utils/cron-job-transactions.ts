import { init as initCron } from "@helium/cron-sdk";
import { Connection, PublicKey } from "@solana/web3.js";

export type CronProgram = Awaited<ReturnType<typeof initCron>>;
type CronJobTransaction = Awaited<
  ReturnType<CronProgram["account"]["cronJobTransactionV0"]["fetch"]>
>;
/** The transaction accounts of one cron job, as `cronJobTransactions` reads them. */
export type CronJobTransactions = {
  pubkey: PublicKey;
  lamports: number;
  tx: CronJobTransaction;
}[];

// CronJobTransactionV0: 8-byte discriminator, then id (u32), then cron_job.
const CRON_JOB_TRANSACTION_CRON_JOB_OFFSET = 8 + 4;

/**
 * Every transaction account of a cron job, sorted by id, in one read. The
 * transaction count is not read from the cron job: the cron's owner sets it,
 * so a read of one key per id has no bound.
 */
export const cronJobTransactions = async (
  connection: Connection,
  cronProgram: CronProgram,
  cronJob: PublicKey
): Promise<CronJobTransactions> =>
  (
    await connection.getProgramAccounts(cronProgram.programId, {
      filters: [
        {
          memcmp: cronProgram.coder.accounts.memcmp("cronJobTransactionV0"),
        },
        {
          memcmp: {
            offset: CRON_JOB_TRANSACTION_CRON_JOB_OFFSET,
            bytes: cronJob.toBase58(),
          },
        },
      ],
    })
  )
    .map(({ pubkey, account }) => ({
      pubkey,
      lamports: account.lamports,
      tx: cronProgram.coder.accounts.decode<CronJobTransaction>(
        "cronJobTransactionV0",
        account.data
      ),
    }))
    .sort((a, b) => a.tx.id - b.tx.id);
