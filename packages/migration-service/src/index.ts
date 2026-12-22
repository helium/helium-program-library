import { Program } from "@anchor-lang/core";
import cors from "@fastify/cors";
import Address from "@helium/address";
import { ED25519_KEY_TYPE } from "@helium/address/build/KeyTypes";
import { LazyTransactions } from "@helium/idls/lib/types/lazy_transactions";
import {
  blockKey,
  init,
  isExecuted,
  lazySignerKey,
  lazyTransactionsKey,
} from "@helium/lazy-transactions-sdk";
import {
  ComputeBudgetProgram,
  PublicKey,
  SystemProgram,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";
import AWS from "aws-sdk";
import Fastify, { FastifyInstance } from "fastify";
import { Pool } from "pg";
import { LAZY_TRANSACTIONS_NAME } from "./env";
import { getMigrateTransactions } from "./ledger";
import { provider, wallet } from "./solana";
import { decompress, decompressSigners, shouldThrottle } from "./utils";
import { registerLedgerMigrate } from "./ledgerMigrateRoute";
import { parsePage } from "./page";
import { registerTopWallets } from "./topWalletsRoute";
import {
  estimateComputeBudget,
  estimatePrioritizationFee,
  getAddressLookupTableAccounts,
  MAX_COMPUTE_UNITS,
  truthy,
} from "@helium/spl-utils";

export const chunks = <T>(array: T[], size: number): T[][] =>
  Array.apply(0, new Array(Math.ceil(array.length / size))).map((_, index) =>
    array.slice(index * size, (index + 1) * size)
  );

const host = process.env.PGHOST || "localhost";
const isRds = host.includes("rds.amazonaws.com");
const port = Number(process.env.PGPORT) || 5432;
const pool = new Pool({
  // Ends a query on the server when a client gives up waiting for it.
  statement_timeout: 30_000,
  // @ts-ignore
  password: async () => {
    let password = process.env.PGPASSWORD;
    if (isRds && !password) {
      const signer = new AWS.RDS.Signer({
        region: process.env.AWS_REGION,
        hostname: process.env.PGHOST,
        port,
        username: process.env.PGUSER,
      });
      password = await new Promise((resolve, reject) =>
        signer.getAuthToken({}, (err, token) => {
          if (err) {
            return reject(err);
          }
          resolve(token);
        })
      );
    }
    return password;
  },
});

const lazySigner = lazySignerKey(LAZY_TRANSACTIONS_NAME)[0];
const lazyTransactions = lazyTransactionsKey(LAZY_TRANSACTIONS_NAME)[0];
let program: Program<LazyTransactions>;

const server: FastifyInstance = Fastify({
  logger: true,
});
server.register(cors, {
  origin: "*",
});
server.get("/health", async () => {
  return { ok: true };
});

server.get<{ Params: { heliumWallet: string } }>(
  "/helium/:heliumWallet",
  async (request) => {
    const addr = Address.fromB58(request.params.heliumWallet);

    return { solanaAddress: new PublicKey(addr.publicKey).toBase58() };
  }
);

server.get<{ Params: { solanaWallet: string } }>(
  "/solana/:solanaWallet",
  async (request) => {
    const pkey = new PublicKey(request.params.solanaWallet);
    const heliumAddr = new Address(0, 0, ED25519_KEY_TYPE, pkey.toBytes());
    return { heliumAddress: heliumAddr.b58 };
  }
);

registerTopWallets(server, {
  topWallets: async ({ limit, offset }) => {
    const client = await pool.connect();
    try {
      return (
        await client.query(
          `SELECT wallet_transactions.wallet, count(*)
           FROM transactions
           JOIN wallet_transactions ON transactions.id = wallet_transactions.txid
           GROUP BY wallet_transactions.wallet
           ORDER BY count DESC, wallet_transactions.wallet
           LIMIT $1
           OFFSET $2
          `,
          [limit, offset]
        )
      ).rows.map((row) => ({ ...row, count: Number(row.count) }));
    } catch (e: any) {
      console.error(e);
      throw e;
    } finally {
      await client.release();
    }
  },
});

async function getTransactions(
  results: any[],
  luts: any[]
): Promise<Array<number[]>> {
  const recentBlockhash = (await provider.connection.getLatestBlockhash())
    .blockhash;

  console.log(`Found ${results.length} transactions to migrate}`);
  const lt = await program.account.lazyTransactionsV0.fetch(lazyTransactions);
  const executedTransactionsKey = lt.executedTransactions;
  const executed = (
    await provider.connection.getAccountInfo(executedTransactionsKey)
  )?.data.subarray(1)!;
  const lazyTxns = await program.account.lazyTransactionsV0.fetch(
    lazyTransactions
  );

  const lookupTableAccs = await getAddressLookupTableAccounts(
    provider.connection,
    luts.map((lut) => new PublicKey(lut))
  );

  // Cap concurrency: an unbounded Promise.all of simulations over hundreds of
  // pending migrations would 429 the RPC, degrading every throttled sim to
  // the ~1.8x precomputed fallback.
  const SIMULATE_CONCURRENCY = 10;
  // One fee estimate per request, seeded from the first tx's accounts — the
  // executeTransactionV0 txs differ only by block PDA, so the writable-account
  // fee median is effectively identical across them; per-tx estimates would
  // just be N extra RPC calls.
  let feeEstimate: Promise<number> | null = null;
  const buildExecuteTx = async ({
    proof,
    compiled,
    id,
    signers: signersRaw,
    compute,
  }: {
    id: number;
    compiled: Buffer;
    proof: string[];
    signers: Buffer;
    compute: number;
  }) => {
    const hasRun = isExecuted(executed, id);
    const compiledTx = decompress(compiled);
    const block = blockKey(lazyTransactions, id)[0];
    const signers = decompressSigners(signersRaw);

    if (!hasRun && compiledTx.instructions.length > 0) {
      const ix = await program.methods
        .executeTransactionV0({
          instructions: compiledTx.instructions,
          index: compiledTx.index,
          signerSeeds: signers,
        })
        .accountsStrict({
          payer: provider.wallet.publicKey,
          lazyTransactions,
          canopy: lazyTxns.canopy,
          lazySigner,
          block,
          systemProgram: SystemProgram.programId,
          executedTransactions: lt.executedTransactions,
        })
        .remainingAccounts([
          ...compiledTx.accounts,
          ...proof.map((p) => ({
            pubkey: new PublicKey(Buffer.from(p, "hex")),
            isWritable: false,
            isSigner: false,
          })),
        ])
        .instruction();

      // Precomputed `compute` over-requests (~1.8x median on sampled
      // mainnet executions) and never under-requests — simulate for an
      // accurate limit, falling back to the precomputed value: the
      // static CU table has no lazy_transactions entry, so its 1.4M cap
      // would be worse.
      const [budget, microLamports] = await Promise.all([
        estimateComputeBudget(
          provider.connection,
          new VersionedTransaction(
            new TransactionMessage({
              payerKey: provider.wallet.publicKey,
              recentBlockhash,
              instructions: [
                // Sim under the max limit, not the 200k runtime
                // default, so heavy txs still measure instead of
                // failing straight to the fallback.
                ComputeBudgetProgram.setComputeUnitLimit({
                  units: MAX_COMPUTE_UNITS,
                }),
                ix,
              ],
            }).compileToV0Message(lookupTableAccs.filter(truthy))
          )
        ),
        (feeEstimate ??= estimatePrioritizationFee(provider.connection, [ix])),
      ]);

      return {
        id,
        transaction: new TransactionMessage({
          payerKey: provider.wallet.publicKey,
          recentBlockhash,
          instructions: [
            ComputeBudgetProgram.setComputeUnitLimit({
              units: budget.simulated ? budget.computeUnits : compute,
            }),
            ComputeBudgetProgram.setComputeUnitPrice({
              microLamports,
            }),
            ix,
          ],
        }),
      };
    }
  };
  const mapped: (
    | { id: number; transaction: TransactionMessage }
    | undefined
  )[] = [];
  for (const batch of chunks(results, SIMULATE_CONCURRENCY)) {
    mapped.push(...(await Promise.all(batch.map(buildExecuteTx))));
  }
  const asExecuteTxs = mapped.filter(truthy);

  if (asExecuteTxs.length > 0) {
    return await Promise.all(
      asExecuteTxs.map((val) => {
        const { transaction: tx, id } = val;
        const ret = new VersionedTransaction(
          tx.compileToV0Message(lookupTableAccs.filter(truthy))
        );

        try {
          ret.sign([wallet]);
          return Buffer.from(ret.serialize()).toJSON().data;
        } catch (e: any) {
          console.error("Failed to serialize tx with id", id);
          PublicKey.prototype.toString = PublicKey.prototype.toBase58;
          console.error(ret);
          console.error(ret.message.addressTableLookups);
          throw e;
        }
      })
    );
  }

  return [];
}

registerLedgerMigrate(server, {
  feePayer: provider.wallet.publicKey,
  getMigrateTransactions: (from, to) =>
    getMigrateTransactions(provider, from, to),
});

server.get<{
  Querystring: { limit?: number; offset?: number };
  Params: { wallet: string };
}>("/migrate/:wallet", async (request, reply) => {
  if (shouldThrottle()) {
    reply.code(503).send();
  }

  const { wallet: userWallet } = request.params;
  const { limit, offset } = parsePage(request.query);
  const client = await pool.connect();

  try {
    const results = (
      await client.query(
        `SELECT transactions.*, transaction_proofs.proof FROM transactions
        JOIN wallet_transactions ON transactions.id = wallet_transactions.txid
        JOIN transaction_proofs ON transactions.id = transaction_proofs.id
        WHERE wallet_transactions.wallet = $1
        LIMIT $2
        OFFSET $3
        `,
        [userWallet, limit, offset]
      )
    ).rows;
    const luts = (
      await client.query("SELECT * FROM lookup_tables", [])
    ).rows.map((row) => row.pubkey);
    const transactions = await getTransactions(results, luts);
    return {
      transactions: transactions || [],
      count: Number(
        (
          await client.query(
            "SELECT count(*) FROM wallet_transactions WHERE wallet = $1",
            [userWallet]
          )
        ).rows[0].count
      ),
    };
  } catch (e: any) {
    console.error(e);
    throw e;
  } finally {
    await client.release();
  }
});

server.get<{
  Querystring: { limit?: number; offset?: number };
  Params: { hotspot: string };
}>("/migrate/hotspot/:hotspot", async (request, reply) => {
  const { hotspot } = request.params;
  const { limit, offset } = parsePage(request.query);
  const client = await pool.connect();

  try {
    const results = (
      await client.query(
        `SELECT transactions.*, transaction_proofs.proof FROM transactions
        JOIN hotspot_transactions ON transactions.id = hotspot_transactions.txid
        JOIN transaction_proofs ON transactions.id = transaction_proofs.id
        WHERE hotspot_transactions.hotspot = $1
        LIMIT $2
        OFFSET $3
        `,
        [hotspot, limit, offset]
      )
    ).rows;
    const luts = (
      await client.query("SELECT * FROM lookup_tables", [])
    ).rows.map((row) => row.pubkey);
    const transactions = await getTransactions(results, luts);
    return {
      transactions: transactions || [],
      count: Number(
        (
          await client.query(
            "SELECT count(*) FROM hotspot_transactions WHERE hotspot = $1",
            [hotspot]
          )
        ).rows[0].count
      ),
    };
  } catch (e: any) {
    console.error(e);
    throw e;
  } finally {
    await client.release();
  }
});

server.get<{
  Querystring: { limit?: number; offset?: number };
  Params: { hotspot: string };
}>("/migrate/hotspots", async (request, reply) => {
  const { limit, offset } = parsePage(request.query);
  const client = await pool.connect();

  try {
    const results = (
      await client.query(
        `SELECT transactions.*, transaction_proofs.proof FROM transactions
        JOIN hotspot_transactions ON transactions.id = hotspot_transactions.txid
        JOIN transaction_proofs ON transactions.id = transaction_proofs.id
        LIMIT $1
        OFFSET $2
        `,
        [limit, offset]
      )
    ).rows;
    const luts = (
      await client.query("SELECT * FROM lookup_tables", [])
    ).rows.map((row) => row.pubkey);
    const transactions = await getTransactions(results, luts);
    return {
      transactions: transactions || [],
      count: Number(
        (await client.query("SELECT count(*) FROM hotspot_transactions", []))
          .rows[0].count
      ),
    };
  } catch (e: any) {
    console.error(e);
    throw e;
  } finally {
    await client.release();
  }
});

server.get<{
  Querystring: { limit?: number; offset?: number };
}>("/migrate", async (request, reply) => {
  const { limit, offset } = parsePage(request.query);
  const client = await pool.connect();

  try {
    const results = (
      await client.query(
        // Page over ids alone, then join the wide rows for that page only.
        // Sorting full rows with proofs spilled GBs of temp files at deep
        // offsets.
        `SELECT transactions.*, transaction_proofs.proof
        FROM (
          SELECT transactions.id, transactions.is_router
          FROM transactions
          JOIN transaction_proofs ON transactions.id = transaction_proofs.id
          ORDER BY transactions.is_router DESC, transactions.id ASC
          LIMIT $1
          OFFSET $2
        ) page
        JOIN transactions ON transactions.id = page.id
        JOIN transaction_proofs ON transactions.id = transaction_proofs.id
        ORDER BY page.is_router DESC, page.id ASC
        `,
        [limit, offset]
      )
    ).rows;
    const luts = (
      await client.query("SELECT * FROM lookup_tables", [])
    ).rows.map((row) => row.pubkey);
    const transactions = await getTransactions(results, luts);
    return {
      transactions: transactions || [],
      count: Number(
        (await client.query("SELECT count(*) FROM transactions", [])).rows[0]
          .count
      ),
    };
  } catch (e: any) {
    console.error(e);
    throw e;
  } finally {
    await client.release();
  }
});

const start = async () => {
  try {
    program = await init(provider);
    await server.listen({ port: 8081, host: "0.0.0.0" });

    const address = server.server.address();
    const port = typeof address === "string" ? address : address?.port;
    console.log(`Running on 0.0.0.0:${port}`);
  } catch (err) {
    server.log.error(err);
    process.exit(1);
  }
};
start();
