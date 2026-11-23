import { Keypair, PublicKey, SignatureStatus } from "@solana/web3.js";
import { expect } from "chai";
import { Pool } from "pg";
import {
  createLedgerMigrateTable,
  LedgerMigrateUsage,
  pgLedgerMigrateStore,
} from "../src/ledgerMigrateStore";
import { startTestDb } from "./helpers/db";

describe("pgLedgerMigrateStore", () => {
  let pool: Pool;
  let stop: () => Promise<void>;

  // The chain as the store reads it.
  let blockHeight: number;
  let statuses: Record<string, SignatureStatus>;
  let lookups: string[][];
  const chain = {
    getBlockHeight: async () => blockHeight,
    getSignatureStatuses: async (signatures: string[]) => {
      lookups.push(signatures);
      return {
        context: { slot: 1 },
        value: signatures.map((signature) => statuses[signature] ?? null),
      };
    },
  };
  const landed: SignatureStatus = {
    slot: 1,
    confirmations: null,
    err: null,
    confirmationStatus: "finalized",
  };
  const failed: SignatureStatus = { ...landed, err: { InstructionError: [] } };

  before(async function () {
    this.timeout(120000);
    ({ pool, stop } = await startTestDb());
  });

  after(async function () {
    this.timeout(60000);
    await stop?.();
  });

  beforeEach(async () => {
    blockHeight = 900;
    statuses = {};
    lookups = [];
    await pool.query("DROP TABLE IF EXISTS ledger_migrate_requests");
    await createLedgerMigrateTable(pool);
  });

  const store = () => pgLedgerMigrateStore(pool, chain);

  let nextSignature = 0;
  // Records a request whose transactions can land in the next 100 blocks, and
  // returns the usage it was checked against.
  const record = async ({
    from = Keypair.generate().publicKey,
    clientIp = "10.0.0.1",
    feePayerLamports = BigInt(5000),
    signatures = [`signature-${nextSignature++}`],
  }: {
    from?: PublicKey;
    clientIp?: string;
    feePayerLamports?: bigint;
    signatures?: string[];
  } = {}) => {
    let checked: LedgerMigrateUsage | undefined;
    await store().recordRequest({
      from,
      clientIp,
      feePayerLamports,
      signatures,
      lastValidBlockHeight: blockHeight + 100,
      refusal: (usage) => {
        checked = usage;
        return undefined;
      },
    });
    return checked!;
  };

  it("counts a request while its transactions can still land", async () => {
    const from = Keypair.generate().publicKey;
    await record({ from, feePayerLamports: BigInt(7000) });

    blockHeight = 1000;

    expect(await store().usage(from, "10.0.0.1")).to.deep.equal({
      walletRequests: 1,
      feePayerLamports: BigInt(7000),
      clientPending: 1,
    });
    expect(lookups).to.deep.equal([]);
  });

  it("does not record a refused request", async () => {
    const from = Keypair.generate().publicKey;

    const reason = await store().recordRequest({
      from,
      clientIp: "10.0.0.1",
      feePayerLamports: BigInt(7000),
      signatures: ["a"],
      lastValidBlockHeight: 1000,
      refusal: () => "refused",
    });

    expect(reason).to.equal("refused");
    expect(await store().usage(from, "10.0.0.1")).to.deep.equal({
      walletRequests: 0,
      feePayerLamports: BigInt(0),
      clientPending: 0,
    });
  });

  it("stops counting an expired request that did not land", async () => {
    const from = Keypair.generate().publicKey;
    await record({ from, signatures: ["never-sent", "failed"] });
    statuses = { failed };

    blockHeight = 1001;

    const none = {
      walletRequests: 0,
      feePayerLamports: BigInt(0),
      clientPending: 0,
    };
    expect(await store().usage(from, "10.0.0.1")).to.deep.equal(none);
    // The next request of the wallet is checked against no usage.
    expect(await record({ from })).to.deep.equal(none);
    expect(lookups).to.deep.equal([["never-sent", "failed"]]);
  });

  it("counts an expired request that landed", async () => {
    const from = Keypair.generate().publicKey;
    await record({
      from,
      feePayerLamports: BigInt(7000),
      signatures: ["never-sent", "landed"],
    });
    statuses = { landed };

    blockHeight = 1001;

    // The request no longer holds a pending place of its client.
    const counted = {
      walletRequests: 1,
      feePayerLamports: BigInt(7000),
      clientPending: 0,
    };
    expect(await record({ from })).to.deep.equal(counted);
    expect(lookups).to.deep.equal([["never-sent", "landed"]]);
    // A landed request is not looked up again.
    await record();
    expect(lookups).to.have.length(1);
  });

  it("counts an expired request that the node reports as landed late", async () => {
    const from = Keypair.generate().publicKey;
    await record({ from, signatures: ["late"] });

    blockHeight = 1001;
    expect((await record()).walletRequests).to.equal(0);
    statuses = { late: landed };
    blockHeight = 1100;

    expect((await record({ from })).walletRequests).to.equal(1);
  });

  it("stops looking up an expired request that did not land", async () => {
    await record({ signatures: ["never-sent"] });

    // 151 blocks after the last block the request could land in.
    blockHeight = 1151;
    await record();
    expect(lookups).to.deep.equal([["never-sent"]]);

    blockHeight = 2000;
    await record();
    await record();
    expect(
      lookups.flat().filter((signature) => signature === "never-sent")
    ).to.have.length(1);
  });

  it("counts pending requests for each client address", async () => {
    await record({ clientIp: "10.0.0.1" });
    await record({ clientIp: "10.0.0.1" });
    await record({ clientIp: "10.0.0.2" });

    const pending = async (clientIp: string) =>
      (await store().usage(Keypair.generate().publicKey, clientIp))
        .clientPending;
    expect(await pending("10.0.0.1")).to.equal(2);
    expect(await pending("10.0.0.2")).to.equal(1);
    expect(await pending("10.0.0.3")).to.equal(0);
  });

  it("deletes requests older than 7 days when it records one", async () => {
    await record();
    await record();
    await pool.query(
      "UPDATE ledger_migrate_requests SET created_at = now() - interval '8 days' WHERE id = 1"
    );
    await pool.query(
      "UPDATE ledger_migrate_requests SET created_at = now() - interval '6 days' WHERE id = 2"
    );

    await record();

    const { rows } = await pool.query(
      "SELECT id FROM ledger_migrate_requests ORDER BY id"
    );
    expect(rows.map((row) => row.id)).to.deep.equal([2, 3]);
  });

  it("upgrades a table of the earlier shape", async () => {
    await pool.query("DROP TABLE ledger_migrate_requests");
    await pool.query(`
      CREATE TABLE ledger_migrate_requests (
        id serial PRIMARY KEY,
        from_wallet text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        fee_payer_lamports bigint NOT NULL
      )
    `);
    const from = Keypair.generate().publicKey;
    await pool.query(
      "INSERT INTO ledger_migrate_requests (from_wallet, fee_payer_lamports) VALUES ($1, 5000)",
      [from.toBase58()]
    );

    await createLedgerMigrateTable(pool);
    await record({ from, feePayerLamports: BigInt(7000) });

    // A request from before the upgrade has no block height, so it does not count.
    expect(await store().usage(from, "10.0.0.1")).to.deep.equal({
      walletRequests: 1,
      feePayerLamports: BigInt(7000),
      clientPending: 1,
    });
  });
});
