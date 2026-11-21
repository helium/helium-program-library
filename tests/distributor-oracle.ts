import * as anchor from "@anchor-lang/core";
import { BN, Program } from "@anchor-lang/core";
import { bs58 } from "@anchor-lang/core/dist/cjs/utils/bytes";
import Address from "@helium/address";
import { ThresholdType } from "@helium/circuit-breaker-sdk";
import { Keypair as HeliumKeypair } from "@helium/crypto";
import {
  PROGRAM_ID as DC_PID,
  init as initDataCredits,
} from "@helium/data-credits-sdk";
import {
  daoKey,
  PROGRAM_ID as HSD_PID,
  init as initHeliumSubDaos,
} from "@helium/helium-sub-daos-sdk";
import { init as initNftProxy } from "@helium/nft-proxy-sdk";
import {
  Asset,
  AssetProof,
  createAtaAndMint,
  createMint,
  getAsset,
  sendAndConfirmWithRetry,
  sendInstructions,
} from "@helium/spl-utils";
import {
  compileTransaction,
  customSignerKey,
  init as initTuktuk,
  RemoteTaskTransactionV0,
  runTask,
  taskKey,
  taskQueueKey,
  taskQueueNameMappingKey,
  tuktukConfigKey,
} from "@helium/tuktuk-sdk";
import { MEMO_PROGRAM_ID } from "@solana/spl-memo";
import {
  ACCOUNT_SIZE,
  getAssociatedTokenAddressSync,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import {
  AddressLookupTableProgram,
  ComputeBudgetProgram,
  Ed25519Program,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemInstruction,
  SystemProgram,
  Transaction,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";
import chai, { assert, expect } from "chai";
import chaiHttp from "chai-http";
import { sign } from "tweetnacl";
import fs from "fs";
import * as client from "../packages/distributor-oracle/src/client";
import { DNT } from "../packages/distributor-oracle/src/constants";
import {
  Database,
  KeyToAssetRecord,
  OracleServer,
  RewardableEntity,
} from "../packages/distributor-oracle/src/server";
import {
  decodeEntityKey,
  PROGRAM_ID as HEM_PID,
  init as initHeliumEntityManager,
  keyToAssetForAsset,
  keyToAssetKey,
} from "../packages/helium-entity-manager-sdk/src";
import { init as initHplCrons } from "../packages/hpl-crons-sdk/src";
import {
  distributeCompressionRewards,
  initializeCompressionRecipient,
  init as initLazy,
  PROGRAM_ID as LD_PID,
  updateCompressionDestination,
} from "../packages/lazy-distributor-sdk/src";
import {
  init as initRewards,
  oracleSignerKey,
  PROGRAM_ID as REWARDS_PID,
} from "../packages/rewards-oracle-sdk/src";
import {
  PROGRAM_ID as VSR_PID,
  init as vsrInit,
} from "../packages/voter-stake-registry-sdk/src";
import { HeliumEntityManager } from "../target/types/helium_entity_manager";
import { HeliumSubDaos } from "../target/types/helium_sub_daos";
import { LazyDistributor } from "../target/types/lazy_distributor";
import { RewardsOracle } from "../target/types/rewards_oracle";
import { createMockCompression } from "./utils/compression";
import { initTestDao, initTestSubdao } from "./utils/daos";
import {
  ensureHEMIdl,
  ensureHSDIdl,
  ensureLDIdl,
  initTestDataCredits,
  initTestMaker,
  initTestRewardableEntityConfig,
  initWorld,
} from "./utils/fixtures";
import { initVsr } from "./utils/vsr";

chai.use(chaiHttp);

export class DatabaseMock implements Database {
  dao: PublicKey;
  readonly hemProgram: Program<HeliumEntityManager>;
  readonly getAssetFn: (
    url: string,
    asset: PublicKey
  ) => Promise<Asset | undefined>;
  inMemHash: {
    totalClicks: number;
    lifetimeRewards: number;
    byHotspot: {
      [key: string]: {
        totalClicks: number;
        lifetimeRewards: number;
      };
    };
  };
  // The wallets that have a claim job.
  walletClaimJobs = new Set<string>();
  // The key to assets with rewards to claim, by wallet or destination. One with no entry has none.
  rewardableKeyToAssets: Record<string, PublicKey[]> = {};

  constructor(
    hemProgram: Program<HeliumEntityManager>,
    getAssetFn: (
      url: string,
      asset: PublicKey
    ) => Promise<Asset | undefined> = getAsset,
    dao: PublicKey
  ) {
    this.hemProgram = hemProgram;
    this.getAssetFn = getAssetFn;
    this.dao = dao;
    this.inMemHash = {
      totalClicks: 0,
      lifetimeRewards: 0,
      byHotspot: {},
    };
  }
  getRewardableEntitiesByDestination(
    destination: PublicKey,
    limit: number,
    batchNumber?: number,
    createIfMissing?: boolean
  ): Promise<{
    entities: Pick<RewardableEntity, "keyToAsset">[];
    nextBatchNumber: number;
  }> {
    return this.getRewardableEntities(
      destination,
      limit,
      batchNumber,
      createIfMissing
    );
  }
  async getRewardsByOwner(
    owner: string
  ): Promise<{ lifetime: string; pending: string }> {
    return { lifetime: "0", pending: "0" };
  }
  async getRewardsByDestination(
    destination: string
  ): Promise<{ lifetime: string; pending: string }> {
    return { lifetime: "0", pending: "0" };
  }

  // Serves one batch of the wallet's key to assets with rewards to claim.
  getRewardableEntities(
    wallet: anchor.web3.PublicKey,
    limit: number,
    batchNumber: number = 0,
    createIfMissing: boolean = true
  ): Promise<{
    entities: Pick<RewardableEntity, "keyToAsset">[];
    nextBatchNumber: number;
  }> {
    if (createIfMissing) {
      this.walletClaimJobs.add(wallet.toBase58());
    }
    const keyToAssets = this.rewardableKeyToAssets[wallet.toBase58()] ?? [];
    return Promise.resolve({
      entities: keyToAssets
        .slice(batchNumber * limit, (batchNumber + 1) * limit)
        .map((keyToAsset) => ({ keyToAsset })),
      nextBatchNumber: batchNumber + 1,
    });
  }

  async getTotalRewards() {
    return "0";
  }

  async getCurrentRewardsByEntity(entityKey: string): Promise<string> {
    const pubkey = Address.fromB58(entityKey);
    return Math.floor(
      (this.inMemHash.byHotspot[pubkey.b58]?.lifetimeRewards || 0) *
        Math.pow(10, 8)
    ).toString();
  }

  async getActiveDevices(): Promise<number> {
    return 0;
  }

  async getBulkRewards(entityKeys: string[]): Promise<Record<string, string>> {
    let _this = this;
    const res: Record<string, string> = entityKeys.reduce(
      (acc: Record<string, string>, key) => {
        const pubkey = Address.fromB58(key);
        acc[key] = Math.floor(
          (_this.inMemHash.byHotspot[pubkey.b58]?.lifetimeRewards || 0) *
            Math.pow(10, 8)
        ).toString();
        return acc;
      },
      {}
    );

    return res;
  }

  reset() {
    this.inMemHash = {
      totalClicks: 0,
      lifetimeRewards: 0,
      byHotspot: {},
    };
  }

  async getKeyToAsset(
    address: PublicKey,
    dao: PublicKey
  ): Promise<KeyToAssetRecord | null> {
    const keyToAsset =
      await this.hemProgram.account.keyToAssetV0.fetchNullable(address);
    if (!keyToAsset || !keyToAsset.dao.equals(dao)) {
      return null;
    }
    return {
      address: address.toBase58(),
      dao: keyToAsset.dao.toBase58(),
      asset: keyToAsset.asset.toBase58(),
      entityKey: keyToAsset.entityKey,
      encodedEntityKey: decodeEntityKey(
        keyToAsset.entityKey,
        keyToAsset.keySerialization
      )!,
    };
  }

  async getCurrentRewards(assetId: PublicKey) {
    const asset = await this.getAssetFn(
      // @ts-ignore
      this.hemProgram.provider.connection._rpcEndpoint,
      assetId
    );
    if (!asset) {
      console.error("No asset found", assetId.toBase58());
      return "0";
    }
    const kta = keyToAssetForAsset(asset, this.dao);
    const ktaAcc = await this.hemProgram.account.keyToAssetV0.fetch(kta);
    const eccCompact = decodeEntityKey(
      ktaAcc.entityKey,
      ktaAcc.keySerialization
    )!;
    try {
      return Math.floor(
        (this.inMemHash.byHotspot[eccCompact]?.lifetimeRewards || 0) *
          Math.pow(10, 8)
      ).toString();
    } catch (err) {
      console.error("Mint with error: ", asset.toString());
      console.error(err);
      return "0";
    }
  }

  async incrementHotspotRewards(hotspotKey: string) {
    this.inMemHash = {
      ...this.inMemHash,
      totalClicks: this.inMemHash.totalClicks + 1,
      byHotspot: {
        ...this.inMemHash.byHotspot,
        [hotspotKey]: {
          totalClicks:
            (this.inMemHash.byHotspot[hotspotKey]?.totalClicks || 0) + 1,
          lifetimeRewards:
            (this.inMemHash.byHotspot[hotspotKey]?.lifetimeRewards || 0) + 1,
        },
      },
    };
  }

  async endEpoch() {
    const rewardablePercentageByHotspot: { [key: string]: number } = {};
    const { totalClicks, byHotspot } = this.inMemHash;
    const clickRewardsDiff = totalClicks;
    const maxEpochRewards = +(process.env.EPOCH_MAX_REWARDS || 50);

    if (maxEpochRewards > 0) {
      for (const [key, value] of Object.entries(byHotspot)) {
        const diff = value.totalClicks;
        let awardedAmount =
          diff <= 0 ? 0 : (diff / clickRewardsDiff) * maxEpochRewards;

        rewardablePercentageByHotspot[key] = awardedAmount;

        this.inMemHash = {
          totalClicks: 0,
          lifetimeRewards: this.inMemHash.lifetimeRewards + awardedAmount,
          byHotspot: {
            ...this.inMemHash.byHotspot,
            [key]: {
              totalClicks: 0,
              lifetimeRewards:
                this.inMemHash.byHotspot[key].lifetimeRewards + awardedAmount,
            },
          },
        };
      }
    }

    return rewardablePercentageByHotspot;
  }
}

function loadKeypair(keypair: string): Keypair {
  return Keypair.fromSecretKey(
    new Uint8Array(JSON.parse(fs.readFileSync(keypair).toString()))
  );
}

describe("distributor-oracle", () => {
  anchor.setProvider(anchor.AnchorProvider.local("http://127.0.0.1:8899"));
  let tuktukProgram: any;
  let ldProgram: Program<LazyDistributor>;
  let rewardsProgram: Program<RewardsOracle>;
  let hemProgram: Program<HeliumEntityManager>;
  let hsdProgram: Program<HeliumSubDaos>;
  let oracleServer: OracleServer;
  const provider = anchor.getProvider() as anchor.AnchorProvider;
  const me = provider.wallet.publicKey;
  const oracle = Keypair.generate();
  let rewardsMint: PublicKey;
  let lazyDistributor: PublicKey;
  let recipient: PublicKey;
  let asset: PublicKey;
  // The owner of the hotspot that beforeEach issues.
  let hotspotOwner: Keypair;
  let daoK: PublicKey;
  let ecc: string;
  // The only task queue that the oracle signs for. beforeEach creates it.
  let taskQueue: PublicKey;
  const oracleOrigin = "https://oracle.test";
  let getAssetFn: () => Promise<Asset | undefined>;
  let getAssetProofFn: () => Promise<AssetProof | undefined>;
  // Whether beforeEach creates the hotspot's recipient. A suite that needs a hotspot without one
  // clears it in its `before` hook.
  let initRecipient = true;
  // Canopy depth of the maker tree that beforeEach mints the hotspot into.
  let canopyDepth = 0;

  before(async () => {
    await ensureLDIdl();
    await ensureHEMIdl();
    await ensureHSDIdl();

    // The rewards oracle test build accepts only key to assets from the DAO of this fixed HNT
    // mint. The DAO takes the mint authority, so the suite creates the DAO once. beforeEach adds
    // a sub DAO and a maker to it for each test.
    const hntMintKeypair = loadKeypair(
      __dirname + "/keypairs/hnt-mint-test.json"
    );
    const hntMint = hntMintKeypair.publicKey;
    daoK = daoKey(hntMint)[0];
    hsdProgram = await initHeliumSubDaos(
      provider,
      HSD_PID,
      anchor.workspace.HeliumSubDaos.idl
    );
    if (await provider.connection.getAccountInfo(daoK)) return;

    await createMint(provider, 8, me, me, hntMintKeypair);
    const dcProgram = await initDataCredits(
      provider,
      DC_PID,
      anchor.workspace.DataCredits.idl
    );
    const vsrProgram = await vsrInit(
      provider,
      VSR_PID,
      anchor.workspace.VoterStakeRegistry.idl
    );
    const nftProxyProgram = await initNftProxy(provider);
    const { registrar } = await initVsr(
      vsrProgram,
      nftProxyProgram,
      provider,
      me,
      hntMint,
      daoK,
      1,
      3
    );
    const { dcMint } = await initTestDataCredits(
      dcProgram,
      provider,
      undefined,
      hntMint
    );
    await initTestDao(hsdProgram, provider, 1, me, dcMint, hntMint, registrar);
  });

  beforeEach(async () => {
    tuktukProgram = await initTuktuk(provider);
    ldProgram = await initLazy(
      provider,
      LD_PID,
      anchor.workspace.LazyDistributor.idl
    );
    rewardsProgram = await initRewards(
      provider,
      REWARDS_PID,
      anchor.workspace.RewardsOracle.idl
    );
    hemProgram = await initHeliumEntityManager(
      provider,
      HEM_PID,
      anchor.workspace.HeliumEntityManager.idl
    );

    rewardsMint = await createMint(provider, 6, me, me);

    let method = await ldProgram.methods
      .initializeLazyDistributorV0({
        authority: me,
        oracles: [
          {
            oracle: oracle.publicKey,
            url: "https://some-url/",
          },
        ],
        windowConfig: {
          windowSizeSeconds: new anchor.BN(10),
          thresholdType: ThresholdType.Absolute as never,
          threshold: new anchor.BN(1000000000),
        },
        approver: oracleSignerKey()[0],
      })
      .accountsPartial({
        rewardsMint,
      });
    await method.rpc({ skipPreflight: true });

    const pubkeys = await method.pubkeys();
    lazyDistributor = pubkeys.lazyDistributor!;
    await createAtaAndMint(
      provider,
      pubkeys.rewardsMint!,
      1000000000000,
      pubkeys.lazyDistributor
    );

    const dao = daoK;
    const { subDao } = await initTestSubdao({
      hsdProgram,
      provider,
      authority: me,
      dao,
      epochRewards: 1,
    });
    const { rewardableEntityConfig } = await initTestRewardableEntityConfig(
      hemProgram,
      subDao
    );
    const { maker, makerKeypair, merkle, collection } = await initTestMaker(
      hemProgram,
      provider,
      rewardableEntityConfig,
      dao,
      canopyDepth
    );
    const eccVerifier = loadKeypair(__dirname + "/keypairs/verifier-test.json");
    ecc = (await HeliumKeypair.makeRandom()).address.b58;

    hotspotOwner = Keypair.generate();
    await hemProgram.methods
      .issueEntityV0({
        entityKey: Buffer.from(bs58.decode(ecc)),
      })
      .preInstructions([
        ComputeBudgetProgram.setComputeUnitLimit({ units: 500000 }),
      ])
      .accountsPartial({
        maker,
        recipient: hotspotOwner.publicKey,
        issuingAuthority: makerKeypair.publicKey,
        dao,
        eccVerifier: eccVerifier.publicKey,
      })
      .signers([makerKeypair, eccVerifier])
      .rpc({ skipPreflight: true });

    ({
      getAssetFn,
      getAssetProofFn,
      hotspot: asset,
    } = await createMockCompression({
      collection: collection,
      dao,
      merkle: merkle,
      ecc,
      hotspotOwner: hotspotOwner.publicKey,
    }));
    const recipientMethod = await initializeCompressionRecipient({
      program: ldProgram,
      assetId: asset,
      lazyDistributor,
      getAssetFn,
      getAssetProofFn,
    });

    if (initRecipient) {
      await recipientMethod.rpc({ skipPreflight: true });
    }
    recipient = (await recipientMethod.pubkeys()).recipient!;

    const taskQueueName = `do-${Math.random().toString(36).substring(2, 15)}`;
    const tuktukConfig = tuktukConfigKey()[0];
    const config =
      await tuktukProgram.account.tuktukConfigV0.fetch(tuktukConfig);
    taskQueue = taskQueueKey(tuktukConfig, config.nextTaskQueueId)[0];
    await tuktukProgram.methods
      .initializeTaskQueueV0({
        name: taskQueueName,
        minCrankReward: new anchor.BN(1),
        capacity: 100,
        lookupTables: [],
        staleTaskAge: 10000,
      })
      .accounts({
        tuktukConfig,
        payer: me,
        updateAuthority: me,
        taskQueue,
        taskQueueNameMapping: taskQueueNameMappingKey(
          tuktukConfig,
          taskQueueName
        )[0],
      })
      .rpc();
    await tuktukProgram.methods
      .addQueueAuthorityV0()
      .accounts({ payer: me, queueAuthority: me, taskQueue })
      .rpc();

    let db = new DatabaseMock(hemProgram, getAssetFn, dao);
    db.incrementHotspotRewards(ecc);
    oracleServer = new OracleServer(
      tuktukProgram,
      ldProgram,
      rewardsProgram,
      hemProgram,
      null,
      oracle,
      db,
      lazyDistributor,
      dao,
      // Reads `getAssetFn` on each call, so a test can replace the asset that the oracle gets.
      () => getAssetFn(),
      [taskQueue],
      [oracleOrigin]
    );
    await oracleServer.start();

    await sendInstructions(provider, [
      SystemProgram.transfer({
        fromPubkey: me,
        toPubkey: oracle.publicKey,
        lamports: LAMPORTS_PER_SOL,
      }),
    ]);
  });

  afterEach(async function () {
    if (oracleServer) await oracleServer.close();
  });

  const claimPayer = (owner: PublicKey) =>
    customSignerKey(taskQueue, [
      Buffer.from("claim_payer"),
      owner.toBuffer(),
    ])[0];
  // Queues a tuktuk task that gets its transaction from `pathAndQuery` on the oracle. Returns the
  // body that a crank turner sends with its request for that transaction.
  const queueRemoteTask = async (pathAndQuery: string) => {
    const task = taskKey(taskQueue, 0)[0];
    await tuktukProgram.methods
      .queueTaskV0({
        id: 0,
        trigger: { now: {} },
        crankReward: null,
        freeTasks: 0,
        transaction: {
          remoteV0: {
            url: `${oracleOrigin}${pathAndQuery}`,
            signer: oracle.publicKey,
          },
        },
        description: "claim rewards",
      })
      .accountsPartial({ task, taskQueue })
      // The oracle reads the task at this commitment.
      .rpc({ skipPreflight: true, commitment: "confirmed" });
    const { queuedAt } = await tuktukProgram.account.taskV0.fetch(task);
    return {
      task_queue: taskQueue.toBase58(),
      task: task.toBase58(),
      task_queued_at: queuedAt.toString(),
    };
  };
  // Sends the request that a crank turner sends for the task that names `pathAndQuery`.
  const requestTaskTransaction = async (pathAndQuery: string) =>
    chai
      .request(oracleServer.server)
      .post(pathAndQuery)
      .send(await queueRemoteTask(pathAndQuery));

  it("allows oracle to set current reward", async () => {
    const keyToAsset = keyToAssetKey(daoK, ecc)[0];
    await rewardsProgram.methods
      .setCurrentRewardsWrapperV1({
        currentRewards: new anchor.BN("5000000"),
        oracleIndex: 0,
      })
      .accountsPartial({
        lazyDistributor,
        recipient,
        keyToAsset,
        oracle: oracle.publicKey,
        lazyDistributorProgram: new PublicKey(
          "1azyuavdMyvsivtNxPoz6SucD18eDHeXzFCUPq5XU7w"
        ),
      })
      .signers([oracle])
      .rpc();

    const recipientAcc = await ldProgram.account.recipientV0.fetch(recipient);
    // @ts-ignore
    expect(recipientAcc?.currentRewards.length).to.eq(1);

    // @ts-ignore
    expect(recipientAcc?.currentRewards[0].toNumber()).to.eq(5000000);
  });

  // Anyone can create a DAO and issue a key to asset in it for an asset they own. The wrappers
  // must set rewards only for a key to asset of the Helium DAO, even when the oracle signs.
  it("refuses wrapper rewards for a key to asset outside the Helium DAO", async () => {
    const dcProgram = await initDataCredits(
      provider,
      DC_PID,
      anchor.workspace.DataCredits.idl
    );
    const {
      dao: { dao: otherDao },
      maker: { maker, makerKeypair, merkle, collection },
    } = await initWorld(provider, hemProgram, hsdProgram, dcProgram);
    const eccVerifier = loadKeypair(__dirname + "/keypairs/verifier-test.json");
    await hemProgram.methods
      .issueEntityV0({
        entityKey: Buffer.from(bs58.decode(ecc)),
      })
      .preInstructions([
        ComputeBudgetProgram.setComputeUnitLimit({ units: 500000 }),
      ])
      .accountsPartial({
        maker,
        recipient: me,
        issuingAuthority: makerKeypair.publicKey,
        dao: otherDao,
        eccVerifier: eccVerifier.publicKey,
      })
      .signers([makerKeypair, eccVerifier])
      .rpc({ skipPreflight: true });
    const otherCompression = await createMockCompression({
      collection,
      dao: otherDao,
      merkle,
      ecc,
      hotspotOwner: me,
    });
    const recipientMethod = await initializeCompressionRecipient({
      program: ldProgram,
      assetId: otherCompression.hotspot,
      lazyDistributor,
      getAssetFn: otherCompression.getAssetFn,
      getAssetProofFn: otherCompression.getAssetProofFn,
    });
    await recipientMethod.rpc({ skipPreflight: true });
    const otherRecipient = (await recipientMethod.pubkeys()).recipient!;

    const args = { currentRewards: new anchor.BN("5000000"), oracleIndex: 0 };
    const accounts = {
      lazyDistributor,
      recipient: otherRecipient,
      keyToAsset: keyToAssetKey(otherDao, ecc)[0],
      lazyDistributorProgram: LD_PID,
    };
    const wrappers = [
      rewardsProgram.methods
        .setCurrentRewardsWrapperV0({
          ...args,
          entityKey: Buffer.from(bs58.decode(ecc)),
        })
        .accountsPartial({ ...accounts, oracle: oracle.publicKey })
        .signers([oracle]),
      rewardsProgram.methods
        .setCurrentRewardsWrapperV1(args)
        .accountsPartial({ ...accounts, oracle: oracle.publicKey })
        .signers([oracle]),
      // No oracle message goes with this call. The DAO check must refuse it before the lazy
      // distributor looks for one.
      rewardsProgram.methods
        .setCurrentRewardsWrapperV2(args)
        .accountsPartial(accounts),
    ];
    const errorCodes: (string | undefined)[] = [];
    for (const wrapper of wrappers) {
      try {
        await wrapper.rpc();
        errorCodes.push("none");
      } catch (e: any) {
        errorCodes.push(e?.error?.errorCode?.code);
      }
    }

    expect(errorCodes).to.deep.eq(["InvalidDao", "InvalidDao", "InvalidDao"]);
    const recipientAcc =
      await ldProgram.account.recipientV0.fetch(otherRecipient);
    expect(recipientAcc.currentRewards[0]).to.eq(null);
  });

  it("should provide the current rewards for a hotspot", async () => {
    const res = await chai
      .request(oracleServer.server)
      .get("/?assetId=hdaoVTCqhfHHo75XdAMxBKdUqvq1i5bF23sisBqVgGR");

    assert.equal(res.status, 200);
    assert.typeOf(res.body, "object");
    assert.equal(
      res.body.currentRewards,
      await oracleServer.db.getCurrentRewards(asset)
    );
  });

  it("should bulk sign transactions", async () => {
    const unsigned = await client.formBulkTransactions({
      program: ldProgram,
      rewardsOracleProgram: rewardsProgram,
      getAssetBatchFn: async () => [(await getAssetFn())!],
      getAssetProofBatchFn: async () => ({
        [asset.toBase58()]: (await getAssetProofFn())!,
      }),
      rewards: [
        {
          oracleKey: oracle.publicKey,
          currentRewards: await oracleServer.db.getBulkRewards([ecc]),
        },
      ],
      assets: [asset],
      compressionAssetAccs: [(await getAssetFn())!],
      lazyDistributor,
      skipOracleSign: true,
    });
    const tx = await provider.wallet.signTransaction(unsigned[0]);
    const serializedTx = tx.serialize();

    const res = await chai
      .request(oracleServer.server)
      .post("/bulk-sign")
      .send({ transactions: [[...serializedTx]] });

    console.log(res.body);
    assert.hasAllKeys(res.body, ["transactions", "success"]);
    const signedTx = VersionedTransaction.deserialize(
      res.body.transactions[0].data
    );
    await sendAndConfirmWithRetry(
      provider.connection,
      Buffer.from(signedTx.serialize()),
      {
        skipPreflight: true,
      },
      "confirmed"
    );

    const recipientAcc = await ldProgram.account.recipientV0.fetch(recipient);
    assert.equal(
      recipientAcc.totalRewards.toNumber(),
      Number(await oracleServer.db.getCurrentRewards(asset))
    );
  });

  it("should sign and execute properly formed transactions", async () => {
    const unsigned = await client.formTransaction({
      program: ldProgram,
      rewardsOracleProgram: rewardsProgram,
      provider,
      getAssetFn,
      getAssetProofFn,
      rewards: [
        {
          oracleKey: oracle.publicKey,
          currentRewards: await oracleServer.db.getCurrentRewards(asset),
        },
      ],
      asset: asset,
      lazyDistributor,
      skipOracleSign: true,
    });
    const tx = await provider.wallet.signTransaction(unsigned);
    const serializedTx = tx.serialize();

    const res = await chai
      .request(oracleServer.server)
      .post("/")
      .send({ transaction: Buffer.from(serializedTx) });

    assert.hasAllKeys(res.body, ["transaction", "success"]);
    const signedTx = VersionedTransaction.deserialize(
      res.body.transaction.data
    );
    await sendAndConfirmWithRetry(
      provider.connection,
      Buffer.from(signedTx.serialize()),
      {
        skipPreflight: true,
      },
      "confirmed"
    );

    const recipientAcc = await ldProgram.account.recipientV0.fetch(recipient);
    assert.equal(
      recipientAcc.totalRewards.toNumber(),
      Number(await oracleServer.db.getCurrentRewards(asset))
    );
  });

  it("should set rewards with the v1 endpoint", async () => {
    const keyToAsset = keyToAssetKey(daoK, ecc)[0];
    const res = await chai
      .request(oracleServer.server)
      .post("/v1/sign")
      .send({ keyToAssetKeys: [keyToAsset.toBase58()] });

    assert.hasAllKeys(res.body, ["messages", "oracle"]);
    const { messages, oracle } = res.body;
    await rewardsProgram.methods
      .setCurrentRewardsWrapperV2({
        currentRewards: new anchor.BN("100000000"),
        oracleIndex: 0,
      })
      .accountsPartial({
        lazyDistributor,
        recipient,
        keyToAsset,
        lazyDistributorProgram: new PublicKey(
          "1azyuavdMyvsivtNxPoz6SucD18eDHeXzFCUPq5XU7w"
        ),
      })
      .preInstructions([
        Ed25519Program.createInstructionWithPublicKey({
          publicKey: new PublicKey(oracle).toBytes(),
          message: Buffer.from(messages[0].serialized, "base64"),
          signature: Buffer.from(messages[0].signature, "base64"),
        }),
      ])
      .rpc({ skipPreflight: true });

    const recipientAcc = await ldProgram.account.recipientV0.fetch(recipient);
    assert.equal(
      recipientAcc.currentRewards[0]?.toNumber(),
      Number(await oracleServer.db.getCurrentRewards(asset))
    );
  });

  // Anyone can create a DAO and issue a key to asset in it that names a real hotspot's entity key
  // next to an asset they own. The oracle must not sign that hotspot's rewards for that asset.
  // Issues such a key to asset for the hotspot's entity key and returns its address.
  const issueForeignKeyToAsset = async (): Promise<PublicKey> => {
    const dcProgram = await initDataCredits(
      provider,
      DC_PID,
      anchor.workspace.DataCredits.idl
    );
    const {
      dao: { dao: foreignDao },
      maker: { maker, makerKeypair },
    } = await initWorld(provider, hemProgram, hsdProgram, dcProgram);
    const eccVerifier = loadKeypair(__dirname + "/keypairs/verifier-test.json");
    await hemProgram.methods
      .issueEntityV0({
        entityKey: Buffer.from(bs58.decode(ecc)),
      })
      .preInstructions([
        ComputeBudgetProgram.setComputeUnitLimit({ units: 500000 }),
      ])
      .accountsPartial({
        maker,
        recipient: me,
        issuingAuthority: makerKeypair.publicKey,
        dao: foreignDao,
        eccVerifier: eccVerifier.publicKey,
      })
      .signers([makerKeypair, eccVerifier])
      .rpc({ skipPreflight: true });
    return keyToAssetKey(foreignDao, ecc)[0];
  };

  it("refuses to sign with the v1 endpoint for a key to asset outside its DAO", async () => {
    const foreignKeyToAsset = await issueForeignKeyToAsset();

    const res = await chai
      .request(oracleServer.server)
      .post("/v1/sign")
      .send({ keyToAssetKeys: [foreignKeyToAsset.toBase58()] });

    assert.equal(res.status, 400);
    assert.equal(res.body.message, "Key to asset is not from this DAO");
    assert.notProperty(res.body, "messages");
  });

  // Each block passes no origins, so the server reads ORACLE_URL_ORIGINS or the lazy distributor.
  const serverWithoutOrigins = (oracleKey: Keypair) =>
    new OracleServer(
      tuktukProgram,
      ldProgram,
      rewardsProgram,
      hemProgram,
      null,
      oracleKey,
      oracleServer.db,
      lazyDistributor,
      daoK,
      () => getAssetFn(),
      [taskQueue]
    );

  it("takes the URL origin from the lazy distributor without ORACLE_URL_ORIGINS", async () => {
    const envOrigins = process.env.ORACLE_URL_ORIGINS;
    delete process.env.ORACLE_URL_ORIGINS;
    try {
      const origins = await serverWithoutOrigins(oracle).resolveUrlOrigins();
      assert.deepEqual(origins, ["https://some-url"]);
    } finally {
      if (envOrigins !== undefined) process.env.ORACLE_URL_ORIGINS = envOrigins;
    }
  });

  it("refuses to start when the lazy distributor names another oracle key", async () => {
    const envOrigins = process.env.ORACLE_URL_ORIGINS;
    delete process.env.ORACLE_URL_ORIGINS;
    try {
      let error: Error | undefined;
      try {
        await serverWithoutOrigins(Keypair.generate()).resolveUrlOrigins();
      } catch (e) {
        error = e as Error;
      }
      expect(error?.message).to.include(
        "Set ORACLE_INDEX or ORACLE_URL_ORIGINS"
      );
    } finally {
      if (envOrigins !== undefined) process.env.ORACLE_URL_ORIGINS = envOrigins;
    }
  });

  it("refuses to start with an ORACLE_URL_ORIGINS entry that has no http scheme", () => {
    const envOrigins = process.env.ORACLE_URL_ORIGINS;
    process.env.ORACLE_URL_ORIGINS = "localhost:8080";
    try {
      expect(
        () =>
          new OracleServer(
            tuktukProgram,
            ldProgram,
            rewardsProgram,
            hemProgram,
            null,
            oracle,
            oracleServer.db,
            lazyDistributor,
            daoK,
            () => getAssetFn(),
            [taskQueue]
          )
      ).to.throw("Each origin needs an http or https scheme");
    } finally {
      if (envOrigins === undefined) delete process.env.ORACLE_URL_ORIGINS;
      else process.env.ORACLE_URL_ORIGINS = envOrigins;
    }
  });

  it("refuses to start with an ORACLE_URL_ORIGINS entry that does not parse as a URL", () => {
    const envOrigins = process.env.ORACLE_URL_ORIGINS;
    process.env.ORACLE_URL_ORIGINS = "oracle.example.com";
    try {
      expect(
        () =>
          new OracleServer(
            tuktukProgram,
            ldProgram,
            rewardsProgram,
            hemProgram,
            null,
            oracle,
            oracleServer.db,
            lazyDistributor,
            daoK,
            () => getAssetFn(),
            [taskQueue]
          )
      ).to.throw("Each origin needs an http or https scheme");
    } finally {
      if (envOrigins === undefined) delete process.env.ORACLE_URL_ORIGINS;
      else process.env.ORACLE_URL_ORIGINS = envOrigins;
    }
  });

  // The asset route signs a claim that the asset owner's claim payer funds. It must sign only for
  // the asset that the hotspot's key to asset names.
  describe("tuktuk asset route", () => {
    // The claim payer holds no SOL here, so a signed response carries only a memo that it signs.
    const requestClaim = (assetId: PublicKey) =>
      requestTaskTransaction(`/v1/tuktuk/asset/${assetId.toBase58()}`);

    let hotspotAsset: Asset;
    // Makes the oracle's asset API return the hotspot's asset with `changes` applied.
    const serveAsset = (changes: Partial<Asset>) => {
      const served = { ...hotspotAsset, ...changes };
      getAssetFn = async () => served;
      return served;
    };
    // The id and owner of an asset that the caller made.
    const callerAsset = () => ({
      id: Keypair.generate().publicKey,
      ownership: {
        ...hotspotAsset.ownership,
        owner: Keypair.generate().publicKey,
      },
    });

    beforeEach(async () => {
      hotspotAsset = (await getAssetFn())!;
    });

    const assetPath = () => `/v1/tuktuk/asset/${asset.toBase58()}`;
    const postClaim = (body: object) =>
      chai.request(oracleServer.server).post(assetPath()).send(body);

    it("refuses a task that does not exist", async () => {
      const res = await postClaim({
        task_queue: taskQueue.toBase58(),
        task: Keypair.generate().publicKey.toBase58(),
        task_queued_at: "1700000000",
      });

      assert.equal(res.status, 404);
      assert.equal(res.body.message, "Task not found");
      assert.notProperty(res.body, "signature");
    });

    it("refuses a task queue that is not allowed", async () => {
      const body = await queueRemoteTask(assetPath());

      const res = await postClaim({
        ...body,
        task_queue: Keypair.generate().publicKey.toBase58(),
      });

      assert.equal(res.status, 400);
      assert.equal(res.body.message, "Task queue is not allowed");
      assert.notProperty(res.body, "signature");
    });

    it("refuses a task queued time that does not match", async () => {
      const body = await queueRemoteTask(assetPath());

      const res = await postClaim({
        ...body,
        task_queued_at: new anchor.BN(body.task_queued_at).addn(1).toString(),
      });

      assert.equal(res.status, 409);
      assert.equal(res.body.message, "Task queued time does not match");
      assert.notProperty(res.body, "signature");
    });

    it("refuses a task whose URL names another asset", async () => {
      const body = await queueRemoteTask(
        `/v1/tuktuk/asset/${Keypair.generate().publicKey.toBase58()}`
      );

      const res = await postClaim(body);

      assert.equal(res.status, 400);
      assert.equal(res.body.message, "Task URL is not this request");
      assert.notProperty(res.body, "signature");
    });

    it("refuses every task before the URL origins are known", async () => {
      const envOrigins = process.env.ORACLE_URL_ORIGINS;
      delete process.env.ORACLE_URL_ORIGINS;
      try {
        const body = await queueRemoteTask(assetPath());
        // Not started, so the server has not read the origin from the lazy distributor yet.
        const res = await serverWithoutOrigins(oracle).app.inject({
          method: "POST",
          url: assetPath(),
          payload: body,
        });

        assert.equal(res.statusCode, 400);
        assert.equal(res.json().message, "Task URL origin is not allowed");
        assert.notProperty(res.json(), "signature");
      } finally {
        if (envOrigins !== undefined)
          process.env.ORACLE_URL_ORIGINS = envOrigins;
      }
    });

    it("refuses an asset whose first creator is not the DAO's entity creator", async () => {
      const [entityCreator, keyToAssetCreator] = hotspotAsset.creators;
      serveAsset({
        creators: [
          { ...entityCreator, address: Keypair.generate().publicKey },
          keyToAssetCreator,
        ],
      });

      const res = await requestClaim(asset);

      assert.equal(res.status, 400);
      assert.equal(
        res.body.message,
        "Asset is not from this DAO's entity creator"
      );
      assert.notProperty(res.body, "signature");
    });

    // An asset whose entity creator did not sign is refused.
    it("refuses an asset whose entity creator is not verified", async () => {
      const [entityCreator, keyToAssetCreator] = hotspotAsset.creators;
      serveAsset({
        creators: [{ ...entityCreator, verified: false }, keyToAssetCreator],
      });

      const res = await requestClaim(asset);

      assert.equal(res.status, 400);
      assert.equal(
        res.body.message,
        "Asset is not from this DAO's entity creator"
      );
      assert.notProperty(res.body, "signature");
    });

    // temp_standardize_entity writes the key to asset as an unverified second creator when the
    // asset did not have two creators.
    it("signs for a hotspot asset whose own KeyToAsset creator is not verified", async () => {
      const [entityCreator] = hotspotAsset.creators;
      const { ownership } = serveAsset({
        creators: [
          entityCreator,
          { address: keyToAssetKey(daoK, ecc)[0], verified: false, share: 0 },
        ],
      });

      const res = await requestClaim(asset);

      assert.equal(res.status, 200);
      assert.property(res.body, "signature");
      assert.include(
        res.body.remaining_accounts.map(
          ({ pubkey }: { pubkey: string }) => pubkey
        ),
        claimPayer(ownership.owner).toBase58()
      );
    });

    it("refuses an asset whose unverified KeyToAsset creator is another hotspot's", async () => {
      const otherEcc = (await HeliumKeypair.makeRandom()).address.b58;
      const otherKeyToAsset = keyToAssetKey(daoK, otherEcc)[0];
      const [entityCreator] = hotspotAsset.creators;
      const foreignAsset = serveAsset({
        ...callerAsset(),
        creators: [
          entityCreator,
          { address: otherKeyToAsset, verified: false, share: 0 },
        ],
      });
      oracleServer.db.getKeyToAsset = async () => ({
        address: otherKeyToAsset.toBase58(),
        dao: daoK.toBase58(),
        asset: Keypair.generate().publicKey.toBase58(),
        entityKey: Buffer.from(bs58.decode(otherEcc)),
        encodedEntityKey: otherEcc,
      });

      const res = await requestClaim(foreignAsset.id);

      assert.equal(res.status, 400);
      assert.equal(
        res.body.message,
        "Asset is not the asset of its key to asset"
      );
      assert.notProperty(res.body, "signature");
    });

    it("refuses a one-creator asset whose uri names another hotspot's entity key", async () => {
      const foreignAsset = serveAsset({
        ...callerAsset(),
        creators: [hotspotAsset.creators[0]],
        content: {
          ...hotspotAsset.content,
          json_uri: `https://entities.nft.helium.io/${ecc}`,
        },
      });

      const res = await requestClaim(foreignAsset.id);

      assert.equal(res.status, 400);
      assert.equal(
        res.body.message,
        "Asset is not the asset of its key to asset"
      );
      assert.notProperty(res.body, "signature");
    });

    it("refuses an asset that is not the KeyToAsset's asset", async () => {
      const foreignAsset = serveAsset(callerAsset());

      const res = await requestClaim(foreignAsset.id);

      assert.equal(res.status, 400);
      assert.equal(
        res.body.message,
        "Asset is not the asset of its key to asset"
      );
      assert.notProperty(res.body, "signature");
    });

    it("refuses a KeyToAsset from another DAO", async () => {
      const otherDao = Keypair.generate().publicKey;
      const foreignKeyToAsset = keyToAssetKey(otherDao, ecc)[0];
      const [entityCreator, keyToAssetCreator] = hotspotAsset.creators;
      serveAsset({
        creators: [
          entityCreator,
          { ...keyToAssetCreator, address: foreignKeyToAsset },
        ],
      });
      // A database that does not filter by DAO.
      oracleServer.db.getKeyToAsset = async () => ({
        address: foreignKeyToAsset.toBase58(),
        dao: otherDao.toBase58(),
        asset: asset.toBase58(),
        entityKey: Buffer.from(bs58.decode(ecc)),
        encodedEntityKey: ecc,
      });

      const res = await requestClaim(asset);

      assert.equal(res.status, 400);
      assert.equal(res.body.message, "Key to asset is not from this DAO");
      assert.notProperty(res.body, "signature");
    });

    it("signs for an asset whose entity key is utf8", async () => {
      const name = "Helium Mobile";
      const carrierKeyToAsset = keyToAssetKey(daoK, name, "utf8")[0];
      const [entityCreator, keyToAssetCreator] = hotspotAsset.creators;
      serveAsset({
        creators: [
          entityCreator,
          { ...keyToAssetCreator, address: carrierKeyToAsset },
        ],
      });
      oracleServer.db.getKeyToAsset = async () => ({
        address: carrierKeyToAsset.toBase58(),
        dao: daoK.toBase58(),
        asset: asset.toBase58(),
        entityKey: Buffer.from(name, "utf8"),
        encodedEntityKey: name,
      });

      const res = await requestClaim(asset);

      assert.equal(res.status, 200);
      assert.property(res.body, "signature");
    });

    it("signs for a one-creator hotspot asset", async () => {
      const { ownership } = serveAsset({
        creators: [hotspotAsset.creators[0]],
        content: {
          ...hotspotAsset.content,
          json_uri: `https://entities.nft.helium.io/${ecc}`,
        },
      });

      const res = await requestClaim(asset);

      assert.equal(res.status, 200);
      assert.property(res.body, "signature");
      assert.include(
        res.body.remaining_accounts.map(
          ({ pubkey }: { pubkey: string }) => pubkey
        ),
        claimPayer(ownership.owner).toBase58()
      );
    });

    it("signs for the hotspot's own asset", async () => {
      const { ownership } = hotspotAsset;

      const res = await requestClaim(asset);

      assert.equal(res.status, 200);
      assert.property(res.body, "signature");
      assert.include(
        res.body.remaining_accounts.map(
          ({ pubkey }: { pubkey: string }) => pubkey
        ),
        claimPayer(ownership.owner).toBase58()
      );
    });
  });

  // A crank turner names its task in the request body. A body that does not parse is the
  // caller's error.
  describe("tuktuk routes with a task body that does not parse", () => {
    const paths: Record<string, () => string> = {
      asset: () => `/v1/tuktuk/asset/${asset.toBase58()}`,
      kta: () => `/v1/tuktuk/kta/${keyToAssetKey(daoK, ecc)[0].toBase58()}`,
      wallet: () => `/v1/tuktuk/wallet/${me.toBase58()}`,
      destination: () => `/v1/tuktuk/destination/${me.toBase58()}`,
    };

    for (const [route, path] of Object.entries(paths)) {
      it(`answers 400 on the ${route} route`, async () => {
        const body = {
          task_queue: taskQueue.toBase58(),
          task: taskKey(taskQueue, 0)[0].toBase58(),
          task_queued_at: "1700000000",
        };

        for (const badBody of [
          { ...body, task_queue: "not a key" },
          { ...body, task: "not a key" },
          { ...body, task_queued_at: "not a number" },
        ]) {
          const res = await chai
            .request(oracleServer.server)
            .post(path())
            .send(badBody);

          assert.equal(res.status, 400, JSON.stringify(badBody));
          assert.equal(res.body.message, "Invalid task");
          assert.notProperty(res.body, "signature");
        }
      });
    }
  });

  // A path names an asset, a key to asset, or a wallet. One that is not a public key is the
  // caller's error, also when a task on chain names that path.
  describe("tuktuk routes with a path that does not name a public key", () => {
    const messages: Record<string, string> = {
      asset: "Invalid assetId",
      kta: "Invalid keyToAssetKey",
      wallet: "Invalid wallet",
      destination: "Invalid wallet",
    };

    for (const [route, message] of Object.entries(messages)) {
      it(`answers 400 on the ${route} route`, async () => {
        const res = await requestTaskTransaction(
          `/v1/tuktuk/${route}/not-a-key`
        );

        assert.equal(res.status, 400);
        assert.equal(res.body.message, message);
        assert.notProperty(res.body, "signature");
      });
    }
  });

  // Mainnet claims run set_current_rewards_wrapper_v2 under a tuktuk RemoteV0 task. The wrapper
  // has to forward that task to the lazy distributor behind the approver it signs for.
  describe("with a tuktuk remote task", () => {
    const payerSeed = Buffer.from("do_test", "utf-8");
    let taskPayer: PublicKey;
    let taskPayerSeeds: Buffer[];

    beforeEach(async () => {
      const [payer, bump] = customSignerKey(taskQueue, [payerSeed]);
      const bumpBuffer = Buffer.alloc(1);
      bumpBuffer.writeUint8(bump);
      taskPayer = payer;
      taskPayerSeeds = [payerSeed, bumpBuffer];
      await sendInstructions(provider, [
        SystemProgram.transfer({
          fromPubkey: me,
          toPubkey: taskPayer,
          lamports: LAMPORTS_PER_SOL,
        }),
      ]);
    });

    // A lookup table serves its addresses only in a slot after the one that extended it.
    const activeLookupTable = async (
      lut: PublicKey,
      addressCount: number,
      lastExtendSlot: number
    ) => {
      for (let attempt = 0; attempt < 30; attempt++) {
        const lutAccount = (
          await provider.connection.getAddressLookupTable(lut)
        ).value;
        if (
          lutAccount?.state.addresses.length === addressCount &&
          (await provider.connection.getSlot()) > lastExtendSlot
        ) {
          return lutAccount;
        }
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
      throw new Error(`Lookup table ${lut.toBase58()} did not activate`);
    };

    // Runs the oracle's KTA task for the compressed hotspot under tuktuk: set current rewards, then
    // distribute, after initializing the recipient when `initializeRecipient` is set. Returns the
    // rewards the task set.
    const runRewardsTask = async ({
      freeTasks,
      initializeRecipient,
    }: {
      freeTasks: number;
      initializeRecipient: boolean;
    }): Promise<anchor.BN> => {
      const keyToAsset = keyToAssetKey(daoK, ecc)[0];
      const task = taskKey(taskQueue, 0)[0];
      await tuktukProgram.methods
        .queueTaskV0({
          id: 0,
          trigger: { now: {} },
          crankReward: null,
          freeTasks,
          transaction: {
            remoteV0: {
              url: "https://example.com/rewards",
              signer: oracle.publicKey,
            },
          },
          description: "set current rewards",
        })
        .accountsPartial({ task, taskQueue })
        .rpc({ skipPreflight: true });
      const { queuedAt } = await tuktukProgram.account.taskV0.fetch(task);

      const currentRewards = new anchor.BN(
        await oracleServer.db.getCurrentRewards(asset)
      );
      const ix = await rewardsProgram.methods
        .setCurrentRewardsWrapperV2({ currentRewards, oracleIndex: 0 })
        .accountsPartial({
          lazyDistributor,
          recipient,
          keyToAsset,
          payer: taskPayer,
          lazyDistributorProgram: LD_PID,
        })
        .remainingAccounts([
          { pubkey: task, isSigner: false, isWritable: false },
        ])
        .instruction();
      // The oracle's KTA task distributes in the same task for compressed hotspots.
      const distributeIx = await (
        await distributeCompressionRewards({
          program: ldProgram,
          assetId: asset,
          lazyDistributor,
          payer: taskPayer,
          getAssetFn,
          getAssetProofFn,
        })
      ).instruction();
      const initializeRecipientIxs = initializeRecipient
        ? [
            await (
              await initializeCompressionRecipient({
                program: ldProgram,
                assetId: asset,
                lazyDistributor,
                payer: taskPayer,
                getAssetFn,
                getAssetProofFn,
              })
            ).instruction(),
          ]
        : [];
      const { transaction, remainingAccounts } = compileTransaction(
        [...initializeRecipientIxs, ix, distributeIx],
        [taskPayerSeeds]
      );
      const remoteTaskTransaction = await RemoteTaskTransactionV0.serialize(
        tuktukProgram.coder.accounts,
        new RemoteTaskTransactionV0({
          task,
          taskQueuedAt: queuedAt,
          transaction: {
            ...transaction,
            accounts: remainingAccounts.map((acc) => acc.pubkey),
          },
        })
      );
      const signature = Buffer.from(
        sign.detached(Uint8Array.from(remoteTaskTransaction), oracle.secretKey)
      );

      const runTaskIxs = [
        ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }),
        ...(await runTask({
          program: tuktukProgram,
          task,
          crankTurner: me,
          fetcher: async () => ({
            remoteTaskTransaction,
            remainingAccounts,
            signature,
          }),
        })),
      ];
      // Set and distribute together do not fit in a transaction without a lookup table.
      const lutAddresses = [
        ...new Map(
          runTaskIxs
            .flatMap((runIx) => [
              runIx.programId,
              ...runIx.keys.filter((k) => !k.isSigner).map((k) => k.pubkey),
            ])
            .map((key) => [key.toBase58(), key])
        ).values(),
      ];
      const [createLutIx, lut] = AddressLookupTableProgram.createLookupTable({
        authority: me,
        payer: me,
        recentSlot: await provider.connection.getSlot("finalized"),
      });
      await sendInstructions(provider, [createLutIx]);
      let lastExtendSignature = "";
      for (let i = 0; i < lutAddresses.length; i += 20) {
        lastExtendSignature = await sendInstructions(provider, [
          AddressLookupTableProgram.extendLookupTable({
            lookupTable: lut,
            authority: me,
            payer: me,
            addresses: lutAddresses.slice(i, i + 20),
          }),
        ]);
      }
      const lastExtendSlot = (
        await provider.connection.getSignatureStatus(lastExtendSignature)
      ).value!.slot;
      const lutAccount = await activeLookupTable(
        lut,
        lutAddresses.length,
        lastExtendSlot
      );
      const runTaskTx = await provider.wallet.signTransaction(
        new VersionedTransaction(
          new TransactionMessage({
            payerKey: me,
            recentBlockhash: (await provider.connection.getLatestBlockhash())
              .blockhash,
            instructions: runTaskIxs,
          }).compileToV0Message([lutAccount])
        )
      );
      await sendAndConfirmWithRetry(
        provider.connection,
        Buffer.from(runTaskTx.serialize()),
        { skipPreflight: true, maxRetries: 0 },
        "confirmed"
      );
      return currentRewards;
    };

    // tuktuk passes a task's free-task accounts to the wrapper after the task, so the lazy
    // distributor has to find the running task among them.
    for (const freeTasks of [0, 6]) {
      it(`sets and distributes rewards through the wrapper with the running task and ${freeTasks} free tasks`, async () => {
        const currentRewards = await runRewardsTask({
          freeTasks,
          initializeRecipient: false,
        });

        // Distributing clears current rewards and moves the median into total rewards.
        const recipientAcc =
          await ldProgram.account.recipientV0.fetch(recipient);
        assert.equal(
          recipientAcc.totalRewards.toString(),
          currentRewards.toString()
        );
        assert.isTrue(recipientAcc.currentRewards.every((r) => r === null));
      });
    }

    // The oracle signs a task's transaction only for a request that the task on chain names.
    const responseAccounts = (res: { body: any }): string[] =>
      res.body.remaining_accounts.map(
        ({ pubkey }: { pubkey: string }) => pubkey
      );
    // A wallet with no rewards to claim whose claim payer can pay the crank fee.
    const walletWithFundedClaimPayer = async () => {
      const wallet = Keypair.generate().publicKey;
      await sendInstructions(provider, [
        SystemProgram.transfer({
          fromPubkey: me,
          toPubkey: claimPayer(wallet),
          lamports: LAMPORTS_PER_SOL,
        }),
      ]);
      return wallet;
    };
    // The oracle's rewards mint is not on the local validator, so no test can create a rewards
    // account. This serves a token account at `address` to the oracle's account reads instead.
    const accountReadRestores: (() => void)[] = [];
    const serveTokenAccount = (address: PublicKey) => {
      const { connection } = provider;
      const getAccountInfo = connection.getAccountInfo;
      connection.getAccountInfo = async (key, ...rest) =>
        key.equals(address)
          ? {
              owner: TOKEN_PROGRAM_ID,
              data: Buffer.alloc(ACCOUNT_SIZE),
              lamports: LAMPORTS_PER_SOL,
              executable: false,
            }
          : getAccountInfo.call(connection, key, ...rest);
      accountReadRestores.push(() => {
        connection.getAccountInfo = getAccountInfo;
      });
    };
    afterEach(() => {
      while (accountReadRestores.length) accountReadRestores.pop()!();
    });
    // The instructions of the task transaction that a response carries, in the order they run.
    const responseInstructions = (res: {
      body: any;
    }): TransactionInstruction[] => {
      const keys = res.body.remaining_accounts.map(
        (account: {
          pubkey: string;
          is_signer: boolean;
          is_writable: boolean;
        }) => ({
          pubkey: new PublicKey(account.pubkey),
          isSigner: account.is_signer,
          isWritable: account.is_writable,
        })
      );
      const { transaction } = tuktukProgram.coder.accounts.decode(
        "remoteTaskTransactionV0",
        Buffer.from(res.body.transaction, "base64")
      );
      return transaction.instructions.map(
        (ix: { programIdIndex: number; accounts: Buffer; data: Buffer }) =>
          new TransactionInstruction({
            programId: keys[ix.programIdIndex].pubkey,
            keys: [...ix.accounts].map((index) => keys[index]),
            data: Buffer.from(ix.data),
          })
      );
    };

    it("refuses a kta claim whose task URL names another key to asset", async () => {
      const otherKeyToAsset = Keypair.generate().publicKey;
      const body = await queueRemoteTask(
        `/v1/tuktuk/kta/${otherKeyToAsset.toBase58()}`
      );

      const res = await chai
        .request(oracleServer.server)
        .post(`/v1/tuktuk/kta/${keyToAssetKey(daoK, ecc)[0].toBase58()}`)
        .send(body);

      assert.equal(res.status, 400);
      assert.equal(res.body.message, "Task URL is not this request");
      assert.notProperty(res.body, "signature");
    });

    it("refuses a kta claim for a key to asset outside its DAO", async () => {
      const foreignKeyToAsset = await issueForeignKeyToAsset();

      const res = await requestTaskTransaction(
        `/v1/tuktuk/kta/${foreignKeyToAsset.toBase58()}`
      );

      assert.equal(res.status, 404);
      assert.equal(res.body.message, "Key to asset not found");
      assert.notProperty(res.body, "signature");
    });

    it("refuses a task that does not exist", async () => {
      const res = await chai
        .request(oracleServer.server)
        .post(`/v1/tuktuk/kta/${keyToAssetKey(daoK, ecc)[0].toBase58()}`)
        .send({
          task_queue: taskQueue.toBase58(),
          task: Keypair.generate().publicKey.toBase58(),
          task_queued_at: "1700000000",
        });

      assert.equal(res.status, 404);
      assert.equal(res.body.message, "Task not found");
      assert.notProperty(res.body, "signature");
    });

    it("charges no crank fee when the wallet has nothing to claim", async () => {
      const wallet = await walletWithFundedClaimPayer();

      const res = await requestTaskTransaction(
        `/v1/tuktuk/wallet/${wallet.toBase58()}`
      );

      assert.equal(res.status, 200);
      assert.property(res.body, "signature");
      assert.notInclude(
        responseAccounts(res),
        SystemProgram.programId.toBase58()
      );
    });

    it("does not create a claim job for a batch past the end", async () => {
      const wallet = await walletWithFundedClaimPayer();

      const res = await requestTaskTransaction(
        `/v1/tuktuk/wallet/${wallet.toBase58()}?batchNumber=99`
      );

      assert.equal(res.status, 200);
      assert.property(res.body, "signature");
      assert.notInclude(
        responseAccounts(res),
        SystemProgram.programId.toBase58()
      );
      assert.isFalse(
        (oracleServer.db as DatabaseMock).walletClaimJobs.has(wallet.toBase58())
      );
    });

    it("refuses a wallet claim whose task URL names another wallet", async () => {
      const wallet = Keypair.generate().publicKey;
      const body = await queueRemoteTask(
        `/v1/tuktuk/wallet/${Keypair.generate().publicKey.toBase58()}`
      );

      const res = await chai
        .request(oracleServer.server)
        .post(`/v1/tuktuk/wallet/${wallet.toBase58()}`)
        .send(body);

      assert.equal(res.status, 400);
      assert.equal(res.body.message, "Task URL is not this request");
      assert.notProperty(res.body, "signature");
    });

    it("refuses a wallet claim for a task that does not exist", async () => {
      const res = await chai
        .request(oracleServer.server)
        .post(`/v1/tuktuk/wallet/${Keypair.generate().publicKey.toBase58()}`)
        .send({
          task_queue: taskQueue.toBase58(),
          task: Keypair.generate().publicKey.toBase58(),
          task_queued_at: "1700000000",
        });

      assert.equal(res.status, 404);
      assert.equal(res.body.message, "Task not found");
      assert.notProperty(res.body, "signature");
    });

    it("refuses a destination claim whose task URL names another wallet", async () => {
      const wallet = Keypair.generate().publicKey;
      const body = await queueRemoteTask(
        `/v1/tuktuk/destination/${Keypair.generate().publicKey.toBase58()}`
      );

      const res = await chai
        .request(oracleServer.server)
        .post(`/v1/tuktuk/destination/${wallet.toBase58()}`)
        .send(body);

      assert.equal(res.status, 400);
      assert.equal(res.body.message, "Task URL is not this request");
      assert.notProperty(res.body, "signature");
    });

    for (const route of ["wallet", "destination"]) {
      it(`refuses a ${route} claim whose batch number is not a non-negative integer`, async () => {
        const wallet = Keypair.generate().publicKey;

        for (const batchNumber of [
          "-1",
          "1.5",
          "abc",
          "99999999999999999999",
        ]) {
          const res = await chai
            .request(oracleServer.server)
            .post(
              `/v1/tuktuk/${route}/${wallet.toBase58()}?batchNumber=${batchNumber}`
            )
            .send({
              task_queue: taskQueue.toBase58(),
              task: taskKey(taskQueue, 0)[0].toBase58(),
              task_queued_at: "1700000000",
            });

          assert.equal(res.status, 400, batchNumber);
          assert.equal(res.body.message, "Invalid batchNumber");
          assert.notProperty(res.body, "signature");
        }
      });
    }

    // The oracle answers a wallet claim with the instructions that requeue each entity claim of
    // the batch, and then the wallet's next batch.
    describe("for a wallet claim", () => {
      beforeEach(async () => {
        oracleServer.hplCronsProgram = await initHplCrons(
          provider,
          anchor.workspace.HplCrons.programId,
          anchor.workspace.HplCrons.idl
        );
      });

      // Gives `wallet` `count` key to assets with rewards to claim.
      const giveRewardableEntities = (wallet: PublicKey, count: number) => {
        const keyToAssets = Array.from(
          { length: count },
          () => Keypair.generate().publicKey
        );
        (oracleServer.db as DatabaseMock).rewardableKeyToAssets[
          wallet.toBase58()
        ] = keyToAssets;
        return keyToAssets;
      };
      const decodeRequeue = (ix: TransactionInstruction) => {
        assert.equal(
          ix.programId.toBase58(),
          oracleServer.hplCronsProgram.programId.toBase58()
        );
        return oracleServer.hplCronsProgram.coder.instruction.decode(ix.data);
      };
      const assertOnlyMemo = (res: { body: any }, memo: string) => {
        const [memoIx, ...rest] = responseInstructions(res);
        assert.isEmpty(rest);
        assert.equal(memoIx.programId.toBase58(), MEMO_PROGRAM_ID.toBase58());
        assert.equal(memoIx.data.toString(), memo);
      };
      const minCrankReward = async (): Promise<anchor.BN> =>
        (await tuktukProgram.account.taskQueueV0.fetch(taskQueue))
          .minCrankReward;

      it("pays the crank fees, then requeues each entity claim, then the next batch", async () => {
        const wallet = await walletWithFundedClaimPayer();
        const keyToAssets = giveRewardableEntities(wallet, 2);

        const res = await requestTaskTransaction(
          `/v1/tuktuk/wallet/${wallet.toBase58()}`
        );

        assert.equal(res.status, 200);
        assert.property(res.body, "signature");
        const [feeIx, ...requeueIxs] = responseInstructions(res);
        const fee = SystemInstruction.decodeTransfer(feeIx);
        assert.equal(fee.fromPubkey.toBase58(), claimPayer(wallet).toBase58());
        assert.equal(
          fee.toPubkey.toBase58(),
          taskKey(taskQueue, 0)[0].toBase58()
        );
        // One crank reward for each entity claim and one for the next wallet claim.
        assert.equal(
          fee.lamports.toString(),
          (await minCrankReward()).muln(3).toString()
        );
        const requeues = requeueIxs.map(decodeRequeue);
        assert.deepEqual(
          requeues.map(({ name }) => name),
          [
            "requeueEntityClaimV1",
            "requeueEntityClaimV1",
            "requeueWalletClaimV0",
          ]
        );
        assert.deepEqual(
          requeueIxs.slice(0, 2).map((ix) => ix.keys[0].pubkey.toBase58()),
          keyToAssets.map((keyToAsset) => keyToAsset.toBase58())
        );
        assert.equal(requeues[2].data.args.batchNumber, 1);
      });

      it("signs only a memo when the claim payer cannot pay the crank fees", async () => {
        const wallet = Keypair.generate().publicKey;
        giveRewardableEntities(wallet, 2);

        const res = await requestTaskTransaction(
          `/v1/tuktuk/wallet/${wallet.toBase58()}`
        );

        assert.equal(res.status, 200);
        assert.property(res.body, "signature");
        assertOnlyMemo(
          res,
          "Finished claiming rewards due to insufficient balance"
        );
      });

      it("signs only a memo when the wallet has nothing to claim", async () => {
        const wallet = Keypair.generate().publicKey;

        const res = await requestTaskTransaction(
          `/v1/tuktuk/wallet/${wallet.toBase58()}`
        );

        assert.equal(res.status, 200);
        assert.property(res.body, "signature");
        assertOnlyMemo(res, "Finished claiming rewards");
      });

      it("answers a destination claim like a wallet claim", async () => {
        const destination = await walletWithFundedClaimPayer();
        const [keyToAsset] = giveRewardableEntities(destination, 1);

        const res = await requestTaskTransaction(
          `/v1/tuktuk/destination/${destination.toBase58()}`
        );

        assert.equal(res.status, 200);
        assert.property(res.body, "signature");
        const [feeIx, ...requeueIxs] = responseInstructions(res);
        assert.equal(
          SystemInstruction.decodeTransfer(feeIx).lamports.toString(),
          (await minCrankReward()).muln(2).toString()
        );
        assert.deepEqual(
          requeueIxs.map(decodeRequeue).map(({ name }) => name),
          ["requeueEntityClaimV1", "requeueWalletClaimV0"]
        );
        assert.equal(
          requeueIxs[0].keys[0].pubkey.toBase58(),
          keyToAsset.toBase58()
        );
      });

      // The claim of a hotspot whose destination is not its owner and has no rewards account
      // signs only a memo. The wallet claim does not queue it, so it pays no crank reward for it.
      describe("with a destination set on the hotspot's recipient", () => {
        const destination = Keypair.generate().publicKey;
        const memo = "Destination token account missing";
        const requeueNames = (ixs: TransactionInstruction[]) =>
          ixs
            .filter((ix) =>
              ix.programId.equals(oracleServer.hplCronsProgram.programId)
            )
            .map((ix) => decodeRequeue(ix).name);
        const memos = (ixs: TransactionInstruction[]) =>
          ixs
            .filter((ix) => ix.programId.equals(MEMO_PROGRAM_ID))
            .map((ix) => ix.data.toString());

        beforeEach(async () => {
          await (
            await updateCompressionDestination({
              program: ldProgram,
              assetId: asset,
              lazyDistributor,
              destination,
              getAssetFn,
              getAssetProofFn,
            })
          )
            .signers([hotspotOwner])
            .rpc({ skipPreflight: true });
        });

        it("charges no crank fee for an entity whose destination has no rewards account", async () => {
          const wallet = await walletWithFundedClaimPayer();
          const payingKeyToAsset = Keypair.generate().publicKey;
          (oracleServer.db as DatabaseMock).rewardableKeyToAssets[
            wallet.toBase58()
          ] = [keyToAssetKey(daoK, ecc)[0], payingKeyToAsset];

          const res = await requestTaskTransaction(
            `/v1/tuktuk/wallet/${wallet.toBase58()}`
          );

          assert.equal(res.status, 200);
          assert.property(res.body, "signature");
          const ixs = responseInstructions(res);
          // One crank reward for the entity claim that can pay out and one for the next wallet
          // claim.
          assert.equal(
            SystemInstruction.decodeTransfer(ixs[0]).lamports.toString(),
            (await minCrankReward()).muln(2).toString()
          );
          assert.deepEqual(requeueNames(ixs), [
            "requeueEntityClaimV1",
            "requeueWalletClaimV0",
          ]);
          assert.equal(
            ixs[1].keys[0].pubkey.toBase58(),
            payingKeyToAsset.toBase58()
          );
          assert.deepEqual(memos(ixs), [memo]);
          assert.lengthOf(ixs, 4);
        });

        it("charges the crank fee for an entity whose destination has a rewards account", async () => {
          const wallet = await walletWithFundedClaimPayer();
          serveTokenAccount(
            getAssociatedTokenAddressSync(DNT, destination, true)
          );
          const hotspotKeyToAsset = keyToAssetKey(daoK, ecc)[0];
          (oracleServer.db as DatabaseMock).rewardableKeyToAssets[
            wallet.toBase58()
          ] = [hotspotKeyToAsset];

          const res = await requestTaskTransaction(
            `/v1/tuktuk/wallet/${wallet.toBase58()}`
          );

          assert.equal(res.status, 200);
          const ixs = responseInstructions(res);
          assert.equal(
            SystemInstruction.decodeTransfer(ixs[0]).lamports.toString(),
            (await minCrankReward()).muln(2).toString()
          );
          assert.deepEqual(requeueNames(ixs), [
            "requeueEntityClaimV1",
            "requeueWalletClaimV0",
          ]);
          assert.equal(
            ixs[1].keys[0].pubkey.toBase58(),
            hotspotKeyToAsset.toBase58()
          );
          assert.isEmpty(memos(ixs));
        });
      });
    });

    // The local validator has no asset API to give the proof of a compressed hotspot. These
    // claims serve the hotspot as an asset with no compression, so the oracle needs no proof.
    describe("for a kta claim of a hotspot with no compression", () => {
      let owner: PublicKey;
      const requestKtaClaim = () =>
        requestTaskTransaction(
          `/v1/tuktuk/kta/${keyToAssetKey(daoK, ecc)[0].toBase58()}`
        );
      const fund = (account: PublicKey) =>
        sendInstructions(provider, [
          SystemProgram.transfer({
            fromPubkey: me,
            toPubkey: account,
            lamports: LAMPORTS_PER_SOL,
          }),
        ]);
      // Decodes an instruction of the rewards oracle or of the lazy distributor.
      const decode = (ix: TransactionInstruction) => {
        const program = ix.programId.equals(REWARDS_PID)
          ? rewardsProgram
          : ldProgram;
        assert.equal(ix.programId.toBase58(), program.programId.toBase58());
        return (
          program.coder.instruction as anchor.BorshInstructionCoder
        ).decode(ix.data) as { name: string; data: any };
      };
      const instructionNames = (res: { body: any }) =>
        responseInstructions(res).map((ix) => decode(ix).name);

      beforeEach(async () => {
        const hotspot = (await getAssetFn())!;
        owner = hotspot.ownership.owner;
        const served = {
          ...hotspot,
          compression: { ...hotspot.compression, compressed: false },
        };
        getAssetFn = async () => served;
      });

      it("signs the wrapper with the running task, then the distribute", async () => {
        await fund(claimPayer(owner));

        const res = await requestKtaClaim();

        assert.equal(res.status, 200);
        assert.isTrue(
          sign.detached.verify(
            Uint8Array.from(Buffer.from(res.body.transaction, "base64")),
            Uint8Array.from(Buffer.from(res.body.signature, "base64")),
            oracle.publicKey.toBytes()
          )
        );
        assert.deepEqual(instructionNames(res), [
          "setCurrentRewardsWrapperV2",
          "distributeRewardsV0",
        ]);
        const [setRewardsIx] = responseInstructions(res);
        assert.equal(
          decode(setRewardsIx).data.args.currentRewards.toString(),
          await oracleServer.db.getCurrentRewards(asset)
        );
        // The lazy distributor reads the running task after the wrapper's own accounts.
        assert.equal(
          setRewardsIx.keys[setRewardsIx.keys.length - 1].pubkey.toBase58(),
          taskKey(taskQueue, 0)[0].toBase58()
        );
      });

      it("asks the claim payer for no rent when the owner's rewards account exists", async () => {
        serveTokenAccount(getAssociatedTokenAddressSync(DNT, owner, true));

        const res = await requestKtaClaim();

        assert.equal(res.status, 200);
        assert.deepEqual(instructionNames(res), [
          "setCurrentRewardsWrapperV2",
          "distributeRewardsV0",
        ]);
      });

      describe("with a destination set on the recipient", () => {
        let restoreRecipients: () => void;
        // Serves the hotspot's recipient with `destination` set, as if its owner had set it.
        const withDestination = (destination: PublicKey) => {
          const recipients = oracleServer.ldProgram.account.recipientV0;
          const fetchNullable = recipients.fetchNullable;
          recipients.fetchNullable = async (address) => {
            const recipientAcc = await fetchNullable.call(recipients, address);
            return recipientAcc && { ...recipientAcc, destination };
          };
          restoreRecipients = () => {
            recipients.fetchNullable = fetchNullable;
          };
        };

        afterEach(() => restoreRecipients());

        it("signs only a memo when a destination that is not the owner has no rewards account", async () => {
          await fund(claimPayer(owner));
          withDestination(Keypair.generate().publicKey);

          const res = await requestKtaClaim();

          assert.equal(res.status, 200);
          assert.property(res.body, "signature");
          const [memoIx, ...rest] = responseInstructions(res);
          assert.isEmpty(rest);
          assert.equal(memoIx.programId.toBase58(), MEMO_PROGRAM_ID.toBase58());
          assert.equal(
            memoIx.data.toString(),
            "Destination token account missing"
          );
        });

        it("distributes to a destination that is not the owner when its rewards account exists", async () => {
          await fund(claimPayer(owner));
          const destination = Keypair.generate().publicKey;
          serveTokenAccount(
            getAssociatedTokenAddressSync(DNT, destination, true)
          );
          withDestination(destination);

          const res = await requestKtaClaim();

          assert.equal(res.status, 200);
          assert.deepEqual(instructionNames(res), [
            "setCurrentRewardsWrapperV2",
            "distributeCustomDestinationV0",
          ]);
        });

        it("distributes to the owner as destination when the owner has no rewards account", async () => {
          await fund(claimPayer(owner));
          withDestination(owner);

          const res = await requestKtaClaim();

          assert.equal(res.status, 200);
          assert.deepEqual(instructionNames(res), [
            "setCurrentRewardsWrapperV2",
            "distributeCustomDestinationV0",
          ]);
        });
      });

      it("refuses a key to asset with no encoded entity key", async () => {
        await fund(claimPayer(owner));
        const { db } = oracleServer;
        const getKeyToAsset = db.getKeyToAsset.bind(db);
        db.getKeyToAsset = async (address, dao) => {
          const keyToAsset = await getKeyToAsset(address, dao);
          return keyToAsset && { ...keyToAsset, encodedEntityKey: null };
        };

        const res = await requestKtaClaim();

        assert.equal(res.status, 404);
        assert.equal(res.body.message, "Entity key not found");
        assert.notProperty(res.body, "signature");
      });
    });

    // tuktuk also appends the free-task accounts after the proof that
    // initialize_compression_recipient_v0 verifies.
    describe("for a compressed hotspot without a recipient", () => {
      before(() => {
        initRecipient = false;
      });
      after(() => {
        initRecipient = true;
      });

      it("initializes the recipient, then sets and distributes rewards with 6 free tasks", async () => {
        assert.isNull(await provider.connection.getAccountInfo(recipient));

        const currentRewards = await runRewardsTask({
          freeTasks: 6,
          initializeRecipient: true,
        });

        const recipientAcc =
          await ldProgram.account.recipientV0.fetch(recipient);
        assert.equal(recipientAcc.asset.toBase58(), asset.toBase58());
        assert.equal(
          recipientAcc.lazyDistributor.toBase58(),
          lazyDistributor.toBase58()
        );
        assert.equal(
          recipientAcc.totalRewards.toString(),
          currentRewards.toString()
        );
        assert.isTrue(recipientAcc.currentRewards.every((r) => r === null));
      });
    });

    // The client sends max depth minus canopy depth proof nodes, so the lazy distributor has to
    // read the canopy from the tree account to find where the proof ends.
    describe("for a hotspot in a tree with a canopy", () => {
      before(() => {
        canopyDepth = 2;
      });
      after(() => {
        canopyDepth = 0;
      });

      it("sets and distributes rewards with 6 free tasks", async () => {
        const currentRewards = await runRewardsTask({
          freeTasks: 6,
          initializeRecipient: false,
        });

        const recipientAcc =
          await ldProgram.account.recipientV0.fetch(recipient);
        assert.equal(
          recipientAcc.totalRewards.toString(),
          currentRewards.toString()
        );
        assert.isTrue(recipientAcc.currentRewards.every((r) => r === null));
      });
    });
  });

  describe("Transaction validation tests", () => {
    it("doesn't sign if setRewards value is incorrect", async () => {
      const ix = await ldProgram.methods
        .setCurrentRewardsV0({
          currentRewards: new BN(
            (await oracleServer.db.getCurrentRewards(asset)) + 1000
          ),
          oracleIndex: 0,
        })
        .accountsPartial({
          lazyDistributor,
          recipient,
          oracle: oracle.publicKey,
        })
        .instruction();
      let tx = new Transaction();
      tx.add(ix);
      tx.recentBlockhash = (
        await provider.connection.getLatestBlockhash()
      ).blockhash;
      tx.feePayer = provider.wallet.publicKey;

      const serializedTx = tx.serialize({
        requireAllSignatures: false,
        verifySignatures: false,
      });

      const res = await chai
        .request(oracleServer.server)
        .post("/")
        .send({ transaction: serializedTx });

      assert.equal(Object.keys(res.body).length, 1);
      assert("error" in res.body);
    });

    it("doesn't sign if unauthorised instructions are included", async () => {
      const ix = await ldProgram.methods
        .setCurrentRewardsV0({
          currentRewards: new BN(
            await oracleServer.db.getCurrentRewards(asset)
          ),
          oracleIndex: 0,
        })
        .accountsPartial({
          lazyDistributor,
          recipient,
          oracle: oracle.publicKey,
        })
        .instruction();
      let tx = new Transaction();
      tx.add(ix);
      tx.add(
        SystemProgram.transfer({
          fromPubkey: oracle.publicKey,
          toPubkey: me,
          lamports: 100000000,
        })
      );
      tx.recentBlockhash = (
        await provider.connection.getLatestBlockhash()
      ).blockhash;
      tx.feePayer = provider.wallet.publicKey;

      const serializedTx = tx.serialize({
        requireAllSignatures: false,
        verifySignatures: false,
      });

      const res = await chai
        .request(oracleServer.server)
        .post("/")
        .send({ transaction: serializedTx });

      assert.equal(Object.keys(res.body).length, 1);
      assert("error" in res.body);
    });

    it("doesn't sign if oracle is set as the fee payer", async () => {
      const ix = await ldProgram.methods
        .setCurrentRewardsV0({
          currentRewards: new BN(
            await oracleServer.db.getCurrentRewards(asset)
          ),
          oracleIndex: 0,
        })
        .accountsPartial({
          lazyDistributor,
          recipient,
          oracle: oracle.publicKey,
        })
        .instruction();
      let tx = new Transaction();
      tx.add(ix);
      tx.recentBlockhash = (
        await provider.connection.getLatestBlockhash()
      ).blockhash;
      tx.feePayer = oracle.publicKey;

      const serializedTx = tx.serialize({
        requireAllSignatures: false,
        verifySignatures: false,
      });

      const res = await chai
        .request(oracleServer.server)
        .post("/")
        .send({ transaction: serializedTx });

      assert.equal(Object.keys(res.body).length, 1);
      assert("error" in res.body);
    });

    // The oracle signs the whole transaction. In a payer slot it would pay rent for the
    // caller's recipient or token account.
    const countAccounts = (accounts: readonly any[]): number =>
      accounts.reduce(
        (sum, account) =>
          sum + (account.accounts ? countAccounts(account.accounts) : 1),
        0
      );
    for (const name of [
      "distributeRewardsV0",
      "distributeCustomDestinationV0",
      "initializeRecipientV0",
    ]) {
      it(`doesn't sign if oracle is the ${name} payer`, async () => {
        const idlIx = ldProgram.idl.instructions.find((x) => x.name === name)!;
        const keys = Array.from(
          { length: countAccounts(idlIx.accounts) },
          (_, position) => ({
            pubkey:
              position === 0 ? oracle.publicKey : Keypair.generate().publicKey,
            isSigner: position === 0,
            isWritable: position === 0,
          })
        );
        const ix = new TransactionInstruction({
          programId: LD_PID,
          keys,
          data: ldProgram.coder.instruction.encode(name, {}),
        });
        let tx = new Transaction();
        tx.add(ix);
        tx.recentBlockhash = (
          await provider.connection.getLatestBlockhash()
        ).blockhash;
        tx.feePayer = provider.wallet.publicKey;

        const serializedTx = tx.serialize({
          requireAllSignatures: false,
          verifySignatures: false,
        });

        const res = await chai
          .request(oracleServer.server)
          .post("/")
          .send({ transaction: serializedTx });

        assert.equal(res.status, 400);
        assert.deepEqual(res.body, {
          error: "Cannot set this oracle as a payer or account",
        });
      });
    }

    const slotNames = (accounts: readonly any[]): string[] =>
      accounts.flatMap((account) =>
        account.accounts ? slotNames(account.accounts) : [account.name]
      );
    // Asks the oracle to sign one `name` instruction of `program`. The oracle key sits in each
    // slot of `oracleSlots`, and after the instruction's own accounts when `appendOracle` is set.
    // Each other account is a new key.
    const requestSignature = async ({
      program,
      name,
      args,
      oracleSlots,
      appendOracle = false,
    }: {
      program: Program<any>;
      name: string;
      args: object;
      oracleSlots: string[];
      appendOracle?: boolean;
    }) => {
      const oracleKey = {
        pubkey: oracle.publicKey,
        isSigner: true,
        isWritable: true,
      };
      const idlIx = program.idl.instructions.find(
        (ix: { name: string }) => ix.name === name
      )!;
      const keys = slotNames(idlIx.accounts).map((slot) =>
        oracleSlots.includes(slot)
          ? oracleKey
          : {
              pubkey: Keypair.generate().publicKey,
              isSigner: false,
              isWritable: false,
            }
      );
      const tx = new Transaction();
      tx.add(
        new TransactionInstruction({
          programId: program.programId,
          keys: appendOracle ? [...keys, oracleKey] : keys,
          data: program.coder.instruction.encode(name, args),
        })
      );
      tx.recentBlockhash = (
        await provider.connection.getLatestBlockhash()
      ).blockhash;
      tx.feePayer = provider.wallet.publicKey;

      return chai
        .request(oracleServer.server)
        .post("/")
        .send({
          transaction: tx.serialize({
            requireAllSignatures: false,
            verifySignatures: false,
          }),
        });
    };
    const assertRefused = (res: { status: number; body: any }) => {
      assert.equal(res.status, 400);
      assert.deepEqual(res.body, {
        error: "Cannot set this oracle as a payer or account",
      });
    };
    const setRewardsArgs = {
      args: { oracleIndex: 0, currentRewards: new BN(0) },
    };
    const requestCompressionRecipient = () =>
      requestSignature({
        program: ldProgram,
        name: "initializeCompressionRecipientV0",
        args: {
          args: {
            dataHash: Array(32).fill(0),
            creatorHash: Array(32).fill(0),
            root: Array(32).fill(0),
            index: 0,
          },
        },
        oracleSlots: ["payer"],
      });
    // Runs `request` with WILL_PAY_RECIPIENT set to `value`, or not set.
    const withWillPayRecipient = async <T>(
      value: string | undefined,
      request: () => Promise<T>
    ): Promise<T> => {
      const envValue = process.env.WILL_PAY_RECIPIENT;
      if (value === undefined) delete process.env.WILL_PAY_RECIPIENT;
      else process.env.WILL_PAY_RECIPIENT = value;
      try {
        return await request();
      } finally {
        if (envValue === undefined) delete process.env.WILL_PAY_RECIPIENT;
        else process.env.WILL_PAY_RECIPIENT = envValue;
      }
    };

    it("doesn't sign if oracle is the payer of the setCurrentRewardsV0 that it signs", async () => {
      assertRefused(
        await requestSignature({
          program: ldProgram,
          name: "setCurrentRewardsV0",
          args: setRewardsArgs,
          oracleSlots: ["payer", "oracle"],
        })
      );
    });

    it("doesn't sign if oracle is the distributeRewardsV0 owner", async () => {
      assertRefused(
        await requestSignature({
          program: ldProgram,
          name: "distributeRewardsV0",
          args: {},
          oracleSlots: ["owner"],
        })
      );
    });

    it("doesn't sign if oracle is an account after those of setCurrentRewardsWrapperV1", async () => {
      assertRefused(
        await requestSignature({
          program: rewardsProgram,
          name: "setCurrentRewardsWrapperV1",
          args: setRewardsArgs,
          oracleSlots: ["oracle"],
          appendOracle: true,
        })
      );
    });

    it("doesn't sign if oracle is the initializeCompressionRecipientV0 payer when WILL_PAY_RECIPIENT is not set", async () => {
      assertRefused(
        await withWillPayRecipient(undefined, requestCompressionRecipient)
      );
    });

    it("doesn't sign if oracle is the initializeCompressionRecipientV0 payer even when WILL_PAY_RECIPIENT is set", async () => {
      assertRefused(
        await withWillPayRecipient("true", requestCompressionRecipient)
      );
    });

    it("tells clients it never pays for recipients", async () => {
      const res = await withWillPayRecipient("true", () =>
        chai.request(oracleServer.server).get("/will-pay-recipient")
      );

      assert.equal(res.status, 200);
      assert.deepEqual(res.body, { willPay: false });
    });
  });
});
