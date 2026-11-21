import { Keypair, PublicKey } from "@solana/web3.js";
import { expect } from "chai";
import { QueryTypes, type Sequelize } from "sequelize";
import { DAO as dao } from "../src/constants";
import type { PgDatabase } from "../src/pgDatabase";
import { startTestDb } from "./helpers/db";

const newKey = () => Keypair.generate().publicKey;

describe("PgDatabase", () => {
  const lazyDistributor = newKey();
  const otherDao = newKey();
  let stopDb: () => Promise<void>;
  let sequelize: Sequelize;
  let db: PgDatabase;

  before(async function () {
    this.timeout(60000);
    // ../src/model builds its connection when it loads, so the Postgres must be up first.
    stopDb = await startTestDb();
    const model = await import("../src/model");
    ({ sequelize } = model);
    const { PgDatabase } = await import("../src/pgDatabase");
    // The claim job queries use neither program.
    db = new PgDatabase(undefined as any, undefined as any, lazyDistributor);

    // The sink services make these three tables in production. The models make the other two.
    await sequelize.query(`
      CREATE TABLE asset_owners (asset TEXT PRIMARY KEY, owner TEXT NOT NULL);
      CREATE TABLE key_to_assets (
        address TEXT PRIMARY KEY,
        dao TEXT NOT NULL,
        asset TEXT NOT NULL,
        entity_key BYTEA NOT NULL,
        encoded_entity_key TEXT UNIQUE
      );
      CREATE TABLE recipients (
        address TEXT PRIMARY KEY,
        lazy_distributor TEXT NOT NULL,
        asset TEXT NOT NULL,
        total_rewards NUMERIC NOT NULL,
        destination TEXT NOT NULL
      );
    `);
    await model.Reward.sync();
    await model.WalletClaimJob.sync();
  });

  after(async () => {
    if (sequelize) await sequelize.close();
    if (stopDb) await stopDb();
  });

  beforeEach(async () => {
    await sequelize.query(
      "TRUNCATE asset_owners, key_to_assets, recipients, reward_index, wallet_claim_jobs"
    );
  });

  /** Stores a hotspot of `hotspotDao` that has 10 pending rewards. Returns its key to asset. */
  const seedHotspot = async ({
    owner,
    hotspotDao,
    destination,
  }: {
    owner: PublicKey;
    hotspotDao: PublicKey;
    destination?: PublicKey;
  }): Promise<PublicKey> => {
    const keyToAsset = newKey();
    const asset = newKey().toBase58();
    const entityKey = newKey().toBase58();
    await sequelize.query(
      `
        INSERT INTO asset_owners (asset, owner) VALUES (:asset, :owner);
        INSERT INTO key_to_assets (address, dao, asset, entity_key, encoded_entity_key)
          VALUES (:keyToAsset, :dao, :asset, ''::bytea, :entityKey);
        INSERT INTO reward_index (address, rewards) VALUES (:entityKey, 10);
      `,
      {
        replacements: {
          asset,
          owner: owner.toBase58(),
          keyToAsset: keyToAsset.toBase58(),
          dao: hotspotDao.toBase58(),
          entityKey,
        },
      }
    );
    if (destination) {
      await sequelize.query(
        `
          INSERT INTO recipients (address, lazy_distributor, asset, total_rewards, destination)
            VALUES (:address, :lazyDistributor, :asset, 0, :destination)
        `,
        {
          replacements: {
            address: newKey().toBase58(),
            lazyDistributor: lazyDistributor.toBase58(),
            asset,
            destination: destination.toBase58(),
          },
        }
      );
    }
    return keyToAsset;
  };

  const keys = (entities: { keyToAsset: PublicKey }[]) =>
    entities.map((entity) => entity.keyToAsset.toBase58());

  const claimJobWallets = async (): Promise<string[]> =>
    (
      await sequelize.query<{ wallet: string }>(
        "SELECT wallet FROM wallet_claim_jobs ORDER BY wallet",
        { type: QueryTypes.SELECT }
      )
    ).map((row) => row.wallet);

  it("gives a wallet only the hotspots of the oracle's DAO", async () => {
    const owner = newKey();
    const ours = await seedHotspot({ owner, hotspotDao: dao });
    await seedHotspot({ owner, hotspotDao: otherDao });

    const { entities } = await db.getRewardableEntities(owner, 5);

    expect(keys(entities)).to.deep.equal([ours.toBase58()]);
  });

  it("gives a destination only the hotspots of the oracle's DAO", async () => {
    const destination = newKey();
    const ours = await seedHotspot({
      owner: newKey(),
      hotspotDao: dao,
      destination,
    });
    await seedHotspot({ owner: newKey(), hotspotDao: otherDao, destination });

    const { entities } = await db.getRewardableEntitiesByDestination(
      destination,
      5
    );

    expect(keys(entities)).to.deep.equal([ours.toBase58()]);
  });

  it("finds no key to asset of another DAO", async () => {
    const owner = newKey();
    const ours = await seedHotspot({ owner, hotspotDao: dao });
    const theirs = await seedHotspot({ owner, hotspotDao: otherDao });

    expect((await db.getKeyToAsset(ours, dao))?.address).to.equal(
      ours.toBase58()
    );
    expect(await db.getKeyToAsset(theirs, dao)).to.equal(null);
  });

  it("starts no claim job for a later batch of a wallet that has none", async () => {
    const owner = newKey();
    await seedHotspot({ owner, hotspotDao: dao });
    await seedHotspot({ owner, hotspotDao: dao });

    // With a limit of 1, the second hotspot is batch 1 of a job that starts here.
    const { entities } = await db.getRewardableEntities(owner, 1, 1, false);

    expect(keys(entities)).to.deep.equal([]);
    expect(await claimJobWallets()).to.deep.equal([]);
  });

  it("makes a second request for a wallet wait for the first one", async () => {
    const wallet = newKey();
    const otherWallet = newKey();
    // A lock on the job table stops each request after it has its wallet's lock.
    const tableLock = await sequelize.transaction();
    await sequelize.query(
      "LOCK TABLE wallet_claim_jobs IN ACCESS EXCLUSIVE MODE",
      { transaction: tableLock }
    );
    const waitingLocks = async (): Promise<string[]> =>
      (
        await sequelize.query<{ locktype: string }>(
          "SELECT locktype FROM pg_locks WHERE NOT granted ORDER BY locktype",
          { type: QueryTypes.SELECT, transaction: tableLock }
        )
      ).map((row) => row.locktype);

    const requests = Promise.all([
      db.getRewardableEntities(wallet, 5),
      db.getRewardableEntities(wallet, 5),
      db.getRewardableEntities(otherWallet, 5),
    ]);
    let waiting: string[] = [];
    try {
      const deadline = Date.now() + 10000;
      while (waiting.length < 3 && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 50));
        waiting = await waitingLocks();
      }
    } finally {
      await tableLock.commit();
    }
    await requests;

    // One request for `wallet` waits for the other. The request for `otherWallet` does not.
    expect(waiting).to.deep.equal(["advisory", "relation", "relation"]);
    expect(await claimJobWallets()).to.deep.equal(
      [wallet.toBase58(), otherWallet.toBase58()].sort()
    );
  });
});
