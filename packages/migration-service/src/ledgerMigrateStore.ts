import { Connection, PublicKey } from "@solana/web3.js";
import { Pool } from "pg";

// A request of the last 24 hours counts while its transactions can still land,
// and after one of them landed. A request whose transactions all expired or
// failed does not count.
export type LedgerMigrateUsage = {
  // Requests that count for this source wallet.
  walletRequests: number;
  // Fee payer lamports of all requests that count.
  feePayerLamports: bigint;
  // Requests from this client address whose transactions can still land.
  clientPending: number;
};

export type LedgerMigrateStore = {
  // The usage a request from `from` and `clientIp` counts against.
  usage: (from: PublicKey, clientIp: string) => Promise<LedgerMigrateUsage>;
  // Records the request unless `refusal` returns a reason, and returns that
  // reason. Reading the usage and recording the request are one step, so
  // parallel requests cannot all pass the same limit.
  recordRequest: (request: {
    from: PublicKey;
    clientIp: string;
    feePayerLamports: bigint;
    // The fee payer signature of each transaction of the request.
    signatures: string[];
    // The last block height the transactions can land at.
    lastValidBlockHeight: number;
    refusal: (usage: LedgerMigrateUsage) => string | undefined;
  }) => Promise<string | undefined>;
};

// The chain reads the store needs to tell which requests landed.
export type LedgerMigrateChain = Pick<
  Connection,
  "getBlockHeight" | "getSignatureStatuses"
>;

// Signatures one getSignatureStatuses call accepts.
const SIGNATURE_STATUS_BATCH = 256;

// Blocks after its last valid block height that an expired request is still
// looked up, so a node that reports a landed transaction late does not make
// the request free.
const SETTLE_MARGIN_BLOCKS = 150;

export const createLedgerMigrateTable = async (pool: Pool) => {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS ledger_migrate_requests (
      id serial PRIMARY KEY,
      from_wallet text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      fee_payer_lamports bigint NOT NULL
    )
  `);
  // last_valid_block_height is NULL for a request recorded before these columns
  // existed, and for one found expired with no landed transaction.
  await pool.query(`
    ALTER TABLE ledger_migrate_requests
      ADD COLUMN IF NOT EXISTS signatures text[],
      ADD COLUMN IF NOT EXISTS last_valid_block_height bigint,
      ADD COLUMN IF NOT EXISTS client_ip text,
      ADD COLUMN IF NOT EXISTS landed boolean NOT NULL DEFAULT false
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS ledger_migrate_requests_created_at
    ON ledger_migrate_requests (created_at)
  `);
};

const readUsage = async (
  db: Pick<Pool, "query">,
  from: PublicKey,
  clientIp: string,
  blockHeight: number
): Promise<LedgerMigrateUsage> => {
  const {
    rows: [usage],
  } = await db.query(
    `SELECT
      count(*) FILTER (WHERE from_wallet = $1) AS wallet_requests,
      COALESCE(sum(fee_payer_lamports), 0) AS fee_payer_lamports,
      count(*) FILTER (
        WHERE client_ip = $2 AND last_valid_block_height >= $3
      ) AS client_pending
    FROM ledger_migrate_requests
    WHERE created_at > now() - interval '24 hours'
      AND (landed OR last_valid_block_height >= $3)`,
    [from.toBase58(), clientIp, blockHeight]
  );
  return {
    walletRequests: Number(usage.wallet_requests),
    feePayerLamports: BigInt(usage.fee_payer_lamports),
    clientPending: Number(usage.client_pending),
  };
};

// Marks each expired request with a landed transaction. A request that is
// still not landed after the margin gets no more lookups.
const settleExpired = async (
  db: Pick<Pool, "query">,
  chain: LedgerMigrateChain,
  blockHeight: number
) => {
  const { rows: expired } = await db.query(
    `SELECT id, signatures FROM ledger_migrate_requests
    WHERE NOT landed AND last_valid_block_height < $1
      AND created_at > now() - interval '24 hours'`,
    [blockHeight]
  );
  const lookups: { id: number; signature: string }[] = expired.flatMap(
    ({ id, signatures }) =>
      (signatures as string[]).map((signature) => ({ id, signature }))
  );
  const landed = new Set<number>();
  for (let i = 0; i < lookups.length; i += SIGNATURE_STATUS_BATCH) {
    const batch = lookups.slice(i, i + SIGNATURE_STATUS_BATCH);
    const { value: statuses } = await chain.getSignatureStatuses(
      batch.map(({ signature }) => signature),
      { searchTransactionHistory: true }
    );
    statuses.forEach((status, j) => {
      if (status && !status.err) landed.add(batch[j].id);
    });
  }
  await db.query(
    "UPDATE ledger_migrate_requests SET landed = true WHERE id = ANY($1)",
    [[...landed]]
  );
  await db.query(
    `UPDATE ledger_migrate_requests SET last_valid_block_height = NULL
    WHERE NOT landed AND last_valid_block_height < $1`,
    [blockHeight - SETTLE_MARGIN_BLOCKS]
  );
};

export const pgLedgerMigrateStore = (
  pool: Pool,
  chain: LedgerMigrateChain
): LedgerMigrateStore => ({
  usage: async (from, clientIp) =>
    readUsage(pool, from, clientIp, await chain.getBlockHeight("confirmed")),
  recordRequest: async ({
    from,
    clientIp,
    feePayerLamports,
    signatures,
    lastValidBlockHeight,
    refusal,
  }) => {
    const blockHeight = await chain.getBlockHeight("confirmed");
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtext('ledger_migrate_requests'))"
      );
      await settleExpired(client, chain, blockHeight);
      const reason = refusal(
        await readUsage(client, from, clientIp, blockHeight)
      );
      if (!reason) {
        await client.query(
          `INSERT INTO ledger_migrate_requests
            (from_wallet, fee_payer_lamports, signatures, last_valid_block_height, client_ip)
          VALUES ($1, $2, $3, $4, $5)`,
          [
            from.toBase58(),
            feePayerLamports.toString(),
            signatures,
            lastValidBlockHeight,
            clientIp,
          ]
        );
        await client.query(
          "DELETE FROM ledger_migrate_requests WHERE created_at < now() - interval '7 days'"
        );
      }
      await client.query("COMMIT");
      return reason;
    } catch (e) {
      await client.query("ROLLBACK");
      throw e;
    } finally {
      client.release();
    }
  },
});
