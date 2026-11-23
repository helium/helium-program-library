import { Keypair, PublicKey } from "@solana/web3.js";
import { expect } from "chai";
import Fastify from "fastify";
import { MigrateSimulationError } from "../src/ledger";
import {
  ATTESTATION,
  registerLedgerMigrate,
  trustProxyHops,
} from "../src/ledgerMigrateRoute";
import { LedgerMigrateStore } from "../src/ledgerMigrateStore";

describe("POST /ledger/migrate", () => {
  const feePayer = Keypair.generate().publicKey;
  const from = Keypair.generate().publicKey;
  const to = Keypair.generate().publicKey;

  type Row = {
    from: PublicKey;
    clientIp: string;
    feePayerLamports: bigint;
    signatures: string[];
    lastValidBlockHeight: number;
  };

  /**
   * Holds every recorded request as if it were made in the last 24 hours and
   * its transactions can still land.
   */
  const stubStore = () => {
    const rows: Row[] = [];
    const usage = async (from: PublicKey, clientIp: string) => ({
      walletRequests: rows.filter((row) => row.from.equals(from)).length,
      feePayerLamports: rows.reduce(
        (sum, row) => sum + row.feePayerLamports,
        BigInt(0)
      ),
      clientPending: rows.filter((row) => row.clientIp === clientIp).length,
    });
    const store: LedgerMigrateStore = {
      usage,
      recordRequest: async ({ refusal, ...row }) => {
        const reason = refusal(await usage(row.from, row.clientIp));
        if (!reason) {
          rows.push(row);
        }
        return reason;
      },
    };
    return { rows, store };
  };

  const setup = ({
    feePayerLamports = BigInt(0),
    maxRequestsPerWallet = 5,
    maxPendingPerClient = 100,
    proxyHops = 0,
    build,
  }: {
    // Proxies between the client and the service.
    proxyHops?: number;
    feePayerLamports?: bigint;
    maxRequestsPerWallet?: number;
    maxPendingPerClient?: number;
    // Runs while the transactions build, with the recorded requests.
    build?: (rows: Row[]) => Promise<void>;
  } = {}) => {
    const calls: [PublicKey, PublicKey][] = [];
    const { rows, store } = stubStore();
    const server = Fastify({ trustProxy: trustProxyHops(proxyHops) });
    registerLedgerMigrate(server, {
      feePayer,
      getMigrateTransactions: async (f, t) => {
        calls.push([f, t]);
        await build?.(rows);
        return {
          transactions: [],
          feePayerLamports,
          signatures: ["signature-1", "signature-2"],
          lastValidBlockHeight: 1234,
        };
      },
      store,
      maxRequestsPerWallet,
      maxPendingPerClient,
      dailyFeePayerLamports: BigInt(1_000_000_000),
    });
    return { server, calls, rows };
  };

  const post = (
    server: ReturnType<typeof Fastify>,
    body: object,
    remoteAddress = "10.0.0.1"
  ) =>
    server.inject({
      method: "POST",
      url: "/ledger/migrate",
      payload: body,
      remoteAddress,
    });

  it("refuses to register without a real fee payer", () => {
    expect(() =>
      registerLedgerMigrate(Fastify(), {
        feePayer: PublicKey.default,
        getMigrateTransactions: async () => ({
          transactions: [],
          feePayerLamports: BigInt(0),
          signatures: [],
          lastValidBlockHeight: 0,
        }),
        store: stubStore().store,
        maxRequestsPerWallet: 5,
        maxPendingPerClient: 3,
        dailyFeePayerLamports: BigInt(1_000_000_000),
      })
    ).to.throw(/feePayer/);
  });

  it("builds transactions for a valid request", async () => {
    const { server, calls } = setup();
    const res = await post(server, {
      from: from.toBase58(),
      to: to.toBase58(),
      attestation: ATTESTATION,
    });
    expect(res.statusCode).to.equal(200);
    expect(res.json()).to.deep.equal([]);
    expect(calls).to.have.length(1);
    expect(calls[0][0].equals(from)).to.equal(true);
    expect(calls[0][1].equals(to)).to.equal(true);
  });

  it("rejects a wrong attestation before building anything", async () => {
    const { server, calls } = setup();
    const res = await post(server, {
      from: from.toBase58(),
      to: to.toBase58(),
      attestation: "nope",
    });
    expect(res.statusCode).to.equal(400);
    expect(res.json().error).to.equal("Invalid attestation");
    expect(calls).to.have.length(0);
  });

  it("rejects the fee payer as source before building anything", async () => {
    const { server, calls } = setup();
    const res = await post(server, {
      from: feePayer.toBase58(),
      to: to.toBase58(),
      attestation: ATTESTATION,
    });
    expect(res.statusCode).to.equal(400);
    expect(res.json().error).to.equal("Invalid source wallet");
    expect(calls).to.have.length(0);
  });

  it("rejects the fee payer as destination before building anything", async () => {
    const { server, calls } = setup();
    const res = await post(server, {
      from: from.toBase58(),
      to: feePayer.toBase58(),
      attestation: ATTESTATION,
    });
    expect(res.statusCode).to.equal(400);
    expect(res.json().error).to.equal("Invalid destination wallet");
    expect(calls).to.have.length(0);
  });

  const request = (source: PublicKey) => ({
    from: source.toBase58(),
    to: to.toBase58(),
    attestation: ATTESTATION,
  });

  it("refuses a sixth migration for one source wallet in a day before building anything", async () => {
    const { server, calls, rows } = setup();
    for (let i = 0; i < 5; i++) {
      expect((await post(server, request(from))).statusCode).to.equal(200);
    }

    const res = await post(server, request(from));

    expect(res.statusCode).to.equal(429);
    expect(res.json().error).to.equal(
      "Too many migrations for this wallet today"
    );
    expect(rows).to.have.length(5);
    expect(calls).to.have.length(5);
    // Another source wallet is still served.
    expect(
      (await post(server, request(Keypair.generate().publicKey))).statusCode
    ).to.equal(200);
  });

  it("records the client address and what tells whether the transactions landed", async () => {
    const { server, rows } = setup({ feePayerLamports: BigInt(7000) });

    await post(server, request(from), "10.0.0.7");

    expect(rows).to.have.length(1);
    expect(rows[0].from.equals(from)).to.equal(true);
    expect(rows[0]).to.include({
      clientIp: "10.0.0.7",
      feePayerLamports: BigInt(7000),
      lastValidBlockHeight: 1234,
    });
    expect(rows[0].signatures).to.deep.equal(["signature-1", "signature-2"]);
  });

  // The addresses a request names, nearest proxy last, and the address that
  // connects to the service.
  const forwarded = (server: ReturnType<typeof Fastify>) =>
    server.inject({
      method: "POST",
      url: "/ledger/migrate",
      payload: request(from),
      remoteAddress: "10.0.0.1",
      headers: { "x-forwarded-for": "198.51.100.1, 203.0.113.5" },
    });

  it("takes the client address that the one trusted proxy reports", async () => {
    const { server, rows } = setup({ proxyHops: 1 });

    await forwarded(server);

    expect(rows[0].clientIp).to.equal("203.0.113.5");
  });

  it("takes the client address that the second of two trusted proxies reports", async () => {
    const { server, rows } = setup({ proxyHops: 2 });

    await forwarded(server);

    expect(rows[0].clientIp).to.equal("198.51.100.1");
  });

  it("takes the connecting address as the client when no proxy is trusted", async () => {
    const { server, rows } = setup({ proxyHops: 0 });

    await forwarded(server);

    expect(rows[0].clientIp).to.equal("10.0.0.1");
  });

  it("refuses a fourth pending migration from one client before building anything", async () => {
    const { server, calls, rows } = setup({ maxPendingPerClient: 3 });
    const postFrom = (remoteAddress: string) =>
      post(server, request(Keypair.generate().publicKey), remoteAddress);
    for (let i = 0; i < 3; i++) {
      expect((await postFrom("10.0.0.1")).statusCode).to.equal(200);
    }

    const res = await postFrom("10.0.0.1");

    expect(res.statusCode).to.equal(429);
    expect(res.json().error).to.equal(
      "Too many pending migrations for this client"
    );
    expect(rows).to.have.length(3);
    expect(calls).to.have.length(3);
    // Another client is still served.
    expect((await postFrom("10.0.0.2")).statusCode).to.equal(200);
  });

  it("refuses every request when the wallet limit is 0", async () => {
    const { server, calls, rows } = setup({ maxRequestsPerWallet: 0 });

    const res = await post(server, request(from));

    expect(res.statusCode).to.equal(429);
    expect(res.json().error).to.equal(
      "Too many migrations for this wallet today"
    );
    expect(calls).to.have.length(0);
    expect(rows).to.have.length(0);
  });

  it("refuses a migration that would pass the day's fee payer budget", async () => {
    // Two requests use 800M of the 1B lamport budget; a third would pass it.
    const { server, rows } = setup({ feePayerLamports: BigInt(400_000_000) });
    expect(
      (await post(server, request(Keypair.generate().publicKey))).statusCode
    ).to.equal(200);
    expect(
      (await post(server, request(Keypair.generate().publicKey))).statusCode
    ).to.equal(200);

    const res = await post(server, request(Keypair.generate().publicKey));

    expect(res.statusCode).to.equal(429);
    expect(res.json().error).to.equal("Daily migration budget is spent");
    expect(rows).to.have.length(2);
  });

  it("refuses a migration once the day's fee payer budget is spent before building anything", async () => {
    // Two requests use all of the 1B lamport budget.
    const { server, calls, rows } = setup({
      feePayerLamports: BigInt(500_000_000),
    });
    expect(
      (await post(server, request(Keypair.generate().publicKey))).statusCode
    ).to.equal(200);
    expect(
      (await post(server, request(Keypair.generate().publicKey))).statusCode
    ).to.equal(200);

    const res = await post(server, request(Keypair.generate().publicKey));

    expect(res.statusCode).to.equal(429);
    expect(res.json().error).to.equal("Daily migration budget is spent");
    expect(rows).to.have.length(2);
    expect(calls).to.have.length(2);
  });

  it("refuses a migration when the wallet reaches its limit while the transactions build", async () => {
    let building = 0;
    const { server, rows } = setup({
      // The fifth build ends after another request for the wallet is recorded.
      build: async (recorded) => {
        if (++building === 5) {
          recorded.push({
            from,
            clientIp: "10.0.0.9",
            feePayerLamports: BigInt(0),
            signatures: [],
            lastValidBlockHeight: 1234,
          });
        }
      },
    });
    for (let i = 0; i < 4; i++) {
      expect((await post(server, request(from))).statusCode).to.equal(200);
    }

    const res = await post(server, request(from));

    expect(res.statusCode).to.equal(429);
    expect(res.json().error).to.equal(
      "Too many migrations for this wallet today"
    );
    expect(rows).to.have.length(5);
  });

  it("refuses with the simulation log when a transaction fails simulation", async () => {
    const { server, rows } = setup({
      build: async () => {
        throw new MigrateSimulationError(
          "Simulation failed: Program log: Error: insufficient funds"
        );
      },
    });

    const res = await post(server, request(from));

    expect(res.statusCode).to.equal(400);
    expect(res.json().error).to.equal(
      "Simulation failed: Program log: Error: insufficient funds"
    );
    expect(rows).to.have.length(0);
  });
});
