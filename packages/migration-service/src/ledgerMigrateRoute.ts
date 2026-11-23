import { PublicKey, VersionedTransaction } from "@solana/web3.js";
import { FastifyInstance } from "fastify";
import { MigrateSimulationError } from "./ledger";
import { LedgerMigrateStore, LedgerMigrateUsage } from "./ledgerMigrateStore";
import { validateMigrateWallets } from "./validate";

export const ATTESTATION =
  "I attest that both the source and destination wallets are owned and controlled by the same individual or entity, and that I have legal authority to perform this transaction on behalf of that individual or entity.";

// The Fastify `trustProxy` value for `hops` proxies between the client and this
// service. The client address is the one that the proxy `hops` back reports. A
// forwarded address from before that proxy is not trusted. Fastify trusts no
// forwarded address when it gets the number itself.
export const trustProxyHops =
  (hops: number) =>
  (_address: string, hop: number): boolean =>
    hop < hops;

// Registered separately from index.ts so the route can be exercised with
// fastify.inject() in a unit test; index.ts starts listening at import time.
export const registerLedgerMigrate = (
  server: FastifyInstance,
  deps: {
    feePayer: PublicKey;
    getMigrateTransactions: (
      from: PublicKey,
      to: PublicKey,
    ) => Promise<{
      transactions: VersionedTransaction[];
      feePayerLamports: bigint;
      // The fee payer signature of each transaction.
      signatures: string[];
      // The last block height the transactions can land at.
      lastValidBlockHeight: number;
    }>;
    store: LedgerMigrateStore;
    // Requests one source wallet may make in 24 hours.
    maxRequestsPerWallet: number;
    // Requests one client address may have pending at a time.
    maxPendingPerClient: number;
    // Fee payer lamports all requests together may spend in 24 hours.
    dailyFeePayerLamports: bigint;
  },
) => {
  // The guard below is only as good as the key it compares against, and that
  // key now arrives from the caller. An all-zero default would compare against
  // a key nobody holds and accept the request the guard exists to refuse.
  if (deps.feePayer.equals(PublicKey.default)) {
    throw new Error(
      "registerLedgerMigrate: feePayer must be the service wallet",
    );
  }
  server.post<{
    Body: { from: string; to: string; attestation: string };
  }>("/ledger/migrate", async (request, reply) => {
    const from = new PublicKey(request.body.from);
    const to = new PublicKey(request.body.to);
    if (request.body.attestation !== ATTESTATION) {
      return reply.code(400).send({ error: "Invalid attestation" });
    }
    const invalid = validateMigrateWallets(from, to, deps.feePayer);
    if (invalid) {
      return reply.code(400).send({ error: invalid });
    }

    // Why a request that costs the fee payer `feePayerLamports` is refused
    // at this usage, if it is.
    const refusal = (usage: LedgerMigrateUsage, feePayerLamports: bigint) => {
      if (usage.walletRequests >= deps.maxRequestsPerWallet) {
        return "Too many migrations for this wallet today";
      }
      if (usage.clientPending >= deps.maxPendingPerClient) {
        return "Too many pending migrations for this client";
      }
      if (
        usage.feePayerLamports >= deps.dailyFeePayerLamports ||
        usage.feePayerLamports + feePayerLamports > deps.dailyFeePayerLamports
      ) {
        return "Daily migration budget is spent";
      }
    };
    // A request already over a limit is refused before the build reads
    // anything. The cost is known only after the build, so the record below
    // checks again with it.
    const refusedEarly = refusal(
      await deps.store.usage(from, request.ip),
      BigInt(0),
    );
    if (refusedEarly) {
      return reply.code(429).send({ error: refusedEarly });
    }

    let built: Awaited<ReturnType<typeof deps.getMigrateTransactions>>;
    try {
      built = await deps.getMigrateTransactions(from, to);
    } catch (e) {
      if (e instanceof MigrateSimulationError) {
        return reply.code(400).send({ error: e.message });
      }
      throw e;
    }
    const refused = await deps.store.recordRequest({
      from,
      clientIp: request.ip,
      feePayerLamports: built.feePayerLamports,
      signatures: built.signatures,
      lastValidBlockHeight: built.lastValidBlockHeight,
      refusal: (usage) => refusal(usage, built.feePayerLamports),
    });
    if (refused) {
      return reply.code(429).send({ error: refused });
    }

    return built.transactions.map(
      (tx) => Buffer.from(tx.serialize()).toJSON().data,
    );
  });
};
