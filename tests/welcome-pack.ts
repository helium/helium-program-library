import * as anchor from "@anchor-lang/core";
import { Program } from "@anchor-lang/core";
import { Keypair as HeliumKeypair } from "@helium/crypto";
import { init as initHeliumSubDaos } from "@helium/helium-sub-daos-sdk";
import { init as initMiniFanout } from "@helium/mini-fanout-sdk";
import {
  createMint,
  sendInstructions,
  sleep,
  toBN,
} from "@helium/spl-utils";
import { Tuktuk } from "@helium/tuktuk-idls/lib/types/tuktuk";
import bs58 from "bs58";
import {
  init as initTuktuk,
  taskQueueAuthorityKey,
  taskQueueKey,
  taskQueueNameMappingKey,
  tuktukConfigKey,
} from "@helium/tuktuk-sdk";
import {
  AddressLookupTableProgram,
  ComputeBudgetProgram,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";
import { BN } from "bn.js";
import chai from "chai";
import chaiAsPromised from "chai-as-promised";
import { ThresholdType } from "../packages/circuit-breaker-sdk/src";
import {
  initializeCompressionRecipient,
  init as initLazyDistributor,
  lazyDistributorKey,
  recipientKey,
} from "../packages/lazy-distributor-sdk/src";
import {
  miniFanoutKey,
  queueAuthorityKey,
} from "../packages/mini-fanout-sdk/src";
import { oracleSignerKey } from "../packages/rewards-oracle-sdk/src";
import {
  claimApprovalSignature,
  claimWelcomePack,
  closeWelcomePack,
  initializeWelcomePack,
  init as initWelcomePack,
  welcomePackKey,
} from "../packages/welcome-pack-sdk/src";
import { HeliumSubDaos } from "../target/types/helium_sub_daos";
import { LazyDistributor } from "../target/types/lazy_distributor";
import { MiniFanout } from "../target/types/mini_fanout";
import { WelcomePack } from "../target/types/welcome_pack";
import { createMockCompression } from "./utils/compression";
import {
  dataOnlyConfigKey,
  init as initHeliumEntityManager,
} from "../packages/helium-entity-manager-sdk/src";
import { HeliumEntityManager } from "../target/types/helium_entity_manager";
import { initTestDao, initTestSubdao } from "./utils/daos";
import {
  ensureHEMIdl,
  ensureHSDIdl,
  ensureLDIdl,
  ensureMFIdl,
  ensureWPIdl,
} from "./utils/fixtures";
import {
  getConcurrentMerkleTreeAccountSize,
  MerkleTree,
  SPL_ACCOUNT_COMPRESSION_PROGRAM_ID,
} from "@solana/spl-account-compression";
import {
  computeCompressedNFTHash,
  getLeafAssetId,
} from "@metaplex-foundation/mpl-bubblegum";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { loadKeypair } from "./utils/solana";
import { ASSOCIATED_PROGRAM_ID } from "@anchor-lang/core/dist/cjs/utils/token";
import {
  BUBBLEGUM_PROGRAM_ID,
  NOOP_PROGRAM_ID,
} from "../packages/welcome-pack-sdk/src/functions/initializeWelcomePack";
import { expectDeprecated } from "./utils/deprecated";

chai.use(chaiAsPromised);
const { expect } = chai;

describe("welcome-pack", () => {
  anchor.setProvider(anchor.AnchorProvider.local("http://127.0.0.1:8899"));
  const provider = anchor.getProvider() as anchor.AnchorProvider;
  const me = provider.wallet.publicKey;
  const eccVerifier = loadKeypair(__dirname + "/keypairs/verifier-test.json");

  const oracle = Keypair.generate();
  let welcomePackProgram: Program<WelcomePack>;
  let tuktukProgram: Program<Tuktuk>;
  let hemProgram: Program<HeliumEntityManager>;
  let lazyDistributorProgram: Program<LazyDistributor>;
  let heliumSubDaosProgram: Program<HeliumSubDaos>;
  let miniFanoutProgram: Program<MiniFanout>;
  let dao: PublicKey;
  let hntMint: PublicKey;
  let dcMint: PublicKey;
  let collection: PublicKey;
  let merkle: PublicKey;
  let hotspot: PublicKey;
  let hotspotOwner: Keypair;
  let getAssetFn: any;
  let getAssetProofFn: any;
  let lazyDistributor: PublicKey;
  let rewardsMint: PublicKey;
  let taskQueue: PublicKey;
  let taskQueueName = `test-${Math.random().toString(36).substring(2, 15)}`;
  let ecc: string;

  before(async () => {
    await ensureLDIdl();
    await ensureWPIdl();
    await ensureHSDIdl();
    await ensureMFIdl();
    await ensureHEMIdl();
    heliumSubDaosProgram = await initHeliumSubDaos(provider);
    welcomePackProgram = await initWelcomePack(provider);
    miniFanoutProgram = await initMiniFanout(provider);
    lazyDistributorProgram = await initLazyDistributor(provider);
    hemProgram = await initHeliumEntityManager(provider);
    tuktukProgram = await initTuktuk(provider);
    const tuktukConfig = tuktukConfigKey()[0];
    const config = await tuktukProgram.account.tuktukConfigV0.fetch(
      tuktukConfig
    );
    const nextTaskQueueId = config.nextTaskQueueId;
    taskQueue = taskQueueKey(tuktukConfig, nextTaskQueueId)[0];

    await tuktukProgram.methods
      .initializeTaskQueueV0({
        name: taskQueueName,
        minCrankReward: new anchor.BN(1),
        capacity: 1000,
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
      .accounts({
        payer: me,
        queueAuthority: queueAuthorityKey()[0],
        taskQueue,
      })
      .rpc();
  });

  beforeEach(async () => {
    ecc = (await HeliumKeypair.makeRandom()).address.b58;
    // Set up DAO, SubDAO, mints, and a compressed hotspot NFT
    const mint = await createMint(provider, 8, me, me);
    hntMint = mint;
    dcMint = await createMint(provider, 0, me, me);
    const daoRes = await initTestDao(
      heliumSubDaosProgram,
      provider,
      100,
      me,
      dcMint,
      hntMint
    );
    dao = daoRes.dao;
    await initTestSubdao({
      hsdProgram: heliumSubDaosProgram,
      provider,
      authority: me,
      dao,
      numTokens: new BN(1000000000),
    });

    // Mint a compressed hotspot NFT
    hotspotOwner = Keypair.generate();
    const merkleKeypair = Keypair.generate();
    merkle = merkleKeypair.publicKey;
    const dataOnlyConfigK = dataOnlyConfigKey(dao)[0];
    collection = PublicKey.findProgramAddressSync(
      [Buffer.from("collection"), dataOnlyConfigK.toBuffer()],
      hemProgram.programId
    )[0];

    const [height, buffer, canopy] = [3, 8, 0];
    const space = getConcurrentMerkleTreeAccountSize(height, buffer, canopy);
    const cost = await provider.connection.getMinimumBalanceForRentExemption(
      space
    );
    await hemProgram.methods
      .initializeDataOnlyV0({
        authority: me,
        newTreeDepth: height,
        newTreeBufferSize: buffer,
        newTreeSpace: new BN(
          getConcurrentMerkleTreeAccountSize(height, buffer, canopy)
        ),
        newTreeFeeLamports: new BN((LAMPORTS_PER_SOL * 30) / 2 ** height),
        name: "DATAONLY",
        metadataUrl: "test",
      })
      .accountsPartial({
        dao,
        merkleTree: merkle,
      })
      .preInstructions([
        ComputeBudgetProgram.setComputeUnitLimit({ units: 350000 }),
        SystemProgram.createAccount({
          fromPubkey: provider.wallet.publicKey,
          newAccountPubkey: merkle,
          lamports: cost,
          space: space,
          programId: SPL_ACCOUNT_COMPRESSION_PROGRAM_ID,
        }),
      ])
      .signers([merkleKeypair])
      .rpc({ skipPreflight: true });
    await hemProgram.methods
      .issueDataOnlyEntityV0({
        entityKey: Buffer.from(bs58.decode(ecc)),
      })
      .preInstructions([
        ComputeBudgetProgram.setComputeUnitLimit({ units: 500000 }),
      ])
      .accountsPartial({
        recipient: hotspotOwner.publicKey,
        dao,
        eccVerifier: eccVerifier.publicKey,
      })
      .signers([eccVerifier])
      .rpc({ skipPreflight: true });

    const mock = await createMockCompression({
      collection,
      dao,
      merkle,
      ecc,
      hotspotOwner: hotspotOwner.publicKey,
    });
    hotspot = mock.hotspot;
    getAssetFn = mock.getAssetFn;
    getAssetProofFn = mock.getAssetProofFn;

    // Initialize Lazy Distributor and Recipient
    rewardsMint = hntMint;
    const [ldPda] = lazyDistributorKey(rewardsMint);
    lazyDistributor = ldPda;
    await lazyDistributorProgram.methods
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
      })
      .rpc({ skipPreflight: true });
    await (
      await initializeCompressionRecipient({
        program: lazyDistributorProgram,
        assetId: hotspot,
        lazyDistributor,
        owner: hotspotOwner.publicKey,
        payer: me,
        assetEndpoint: "https://some-url/",
        getAssetFn,
        getAssetProofFn,
      })
    ).rpc({ skipPreflight: true });
  });

  it("fails claim_welcome_pack_v0 with Deprecated", async () => {
    await expectDeprecated(provider, welcomePackProgram.programId, "claim_welcome_pack_v0", 20);
  });

  describe("with a welcome pack", () => {
    const rewardsSchedule = "* * * * * *";
    let welcomePack: PublicKey;
    let rentRefund = PublicKey.default;
    beforeEach(async () => {
      const rewardsSplit = [
        {
          wallet: me,
          share: { share: { amount: 50 } },
        },
        {
          wallet: PublicKey.default,
          share: { share: { amount: 50 } },
        },
      ];
      const solAmount = toBN(0.01, 9);
      welcomePack = welcomePackKey(hotspotOwner.publicKey, 0)[0];
      console.log("Inittting welcome pack");
      const {
        pubkeys: { welcomePack: welcomePackPda },
      } = await (
        await initializeWelcomePack({
          program: welcomePackProgram,
          assetId: hotspot,
          lazyDistributor,
          solAmount,
          rewardsSplit,
          rewardsSchedule,
          getAssetFn,
          getAssetProofFn,
          assetReturnAddress: hotspotOwner.publicKey,
          rentRefund,
          owner: hotspotOwner.publicKey,
          payer: me,
        })
      )
        .signers([hotspotOwner])
        .rpcAndKeys({ skipPreflight: true });
      welcomePack = welcomePackPda!;
      console.log("Welcome pack initialized");
    });

    // Builds a claim under `claimApprover` that carries a fresh approval from
    // the pack's owner. The approval names `approved`: by default, this pack
    // and the claim's own key.
    const buildClaim = (
      claimer: PublicKey,
      claimApprover: PublicKey,
      asset: { getAssetFn: any; getAssetProofFn: any },
      approved: { welcomePack: PublicKey; claimApprover: PublicKey } = {
        welcomePack,
        claimApprover,
      }
    ) => {
      const claimApproval = {
        ...approved,
        uniqueId: 0,
        expirationTimestamp: new BN(Math.floor(Date.now() / 1000) + 60),
      };
      return claimWelcomePack({
        program: welcomePackProgram,
        tuktukProgram,
        welcomePack,
        claimApprover,
        claimApproval,
        claimApprovalSignature: claimApprovalSignature(
          claimApproval,
          hotspotOwner
        ),
        claimer,
        taskQueue,
        ...asset,
      });
    };

    // The accounts of a claim fit a transaction only through a lookup table.
    const sendClaim = async (
      claimIx: TransactionInstruction,
      signers: Keypair[]
    ) => {
      const slot = await provider.connection.getSlot();
      const [lutIx, lut] = AddressLookupTableProgram.createLookupTable({
        authority: me,
        payer: me,
        recentSlot: slot,
      });
      await sendInstructions(provider, [
        lutIx,
        AddressLookupTableProgram.extendLookupTable({
          payer: me,
          authority: me,
          lookupTable: lut,
          addresses: [
            taskQueue,
            hntMint,
            ASSOCIATED_PROGRAM_ID,
            BUBBLEGUM_PROGRAM_ID,
            NOOP_PROGRAM_ID,
            miniFanoutProgram.programId,
            queueAuthorityKey()[0],
            taskQueueAuthorityKey(taskQueue, queueAuthorityKey()[0])[0],
          ],
        }),
      ]);
      // Wait for lut to activate
      await sleep(1000);
      const lookupTable = (await provider.connection.getAddressLookupTable(lut))
        .value!;
      const tx = new VersionedTransaction(
        new TransactionMessage({
          payerKey: me,
          recentBlockhash: (await provider.connection.getLatestBlockhash())
            .blockhash,
          instructions: [
            ComputeBudgetProgram.setComputeUnitLimit({ units: 1000000 }),
            claimIx,
          ],
        }).compileToV0Message([lookupTable])
      );
      try {
        await provider.sendAndConfirm(tx, signers);
      } catch (e: any) {
        // The program's error name is in the logs.
        throw new Error([e.message, ...(e.logs || [])].join("\n"));
      }
    };

    // The pack's cNFT, as the asset endpoint serves it.
    const packAsset = async () => {
      // TODO: Asset proof stuff
      const mock = await createMockCompression({
        collection,
        dao,
        merkle,
        ecc,
        hotspotOwner: welcomePack,
      });
      getAssetFn = mock.getAssetFn;
      getAssetProofFn = mock.getAssetProofFn;
      return mock;
    };

    const claimAs = async (claimer: Keypair) => {
      const claimApprover = Keypair.generate();
      await sendClaim(
        await (
          await buildClaim(
            claimer.publicKey,
            claimApprover.publicKey,
            await packAsset()
          )
        ).instruction(),
        [claimer, claimApprover]
      );
    };

    it("claims a welcome pack", async () => {
      const claimer = Keypair.generate();
      const miniFanout = miniFanoutKey(welcomePack, hotspot.toBuffer())[0];
      await claimAs(claimer);
      // Verify mini fanout was created
      const miniFanoutAccount =
        await miniFanoutProgram.account.miniFanoutV0.fetch(miniFanout);
      expect(miniFanoutAccount.schedule).to.equal(rewardsSchedule);
      expect(miniFanoutAccount.shares.length).to.equal(2);
      expect(miniFanoutAccount.shares[0].wallet.toBase58()).to.equal(
        me.toBase58()
      );
      expect(miniFanoutAccount.shares[0].share.share?.amount).to.equal(50);
      expect(miniFanoutAccount.shares[1].wallet.toBase58()).to.equal(
        claimer.publicKey.toBase58()
      );
      expect(miniFanoutAccount.shares[1].share.share?.amount).to.equal(50);

      // Verify rewards recipient set to the fanout
      const rewardsRecipient =
        await lazyDistributorProgram.account.recipientV0.fetch(
          recipientKey(lazyDistributor, hotspot)[0]
        );
      expect(rewardsRecipient.destination.toBase58()).to.equal(
        miniFanout.toBase58()
      );
    });

    it("refuses to claim a cNFT that is not the pack's asset", async () => {
      // A second hotspot in the pack's tree, owned by the pack.
      const otherEcc = (await HeliumKeypair.makeRandom()).address.b58;
      await hemProgram.methods
        .issueDataOnlyEntityV0({
          entityKey: Buffer.from(bs58.decode(otherEcc)),
        })
        .preInstructions([
          ComputeBudgetProgram.setComputeUnitLimit({ units: 500000 }),
        ])
        .accountsPartial({
          recipient: welcomePack,
          dao,
          eccVerifier: eccVerifier.publicKey,
        })
        .signers([eccVerifier])
        .rpc({ skipPreflight: true });
      const otherHotspot = await getLeafAssetId(merkle, new BN(1));
      const [packMock, otherMock] = await Promise.all(
        [ecc, otherEcc].map((ecc) =>
          createMockCompression({
            collection,
            dao,
            merkle,
            ecc,
            hotspotOwner: welcomePack,
          })
        )
      );
      const leaves = Array(2 ** 3).fill(Buffer.alloc(32));
      leaves[0] = computeCompressedNFTHash(
        hotspot,
        welcomePack,
        welcomePack,
        new BN(0),
        packMock.metadata
      );
      leaves[1] = computeCompressedNFTHash(
        otherHotspot,
        welcomePack,
        welcomePack,
        new BN(1),
        otherMock.metadata
      );
      const proof = new MerkleTree(leaves).getProof(1);
      const otherAsset = await otherMock.getAssetFn();
      const other = {
        getAssetFn: async () => ({
          ...otherAsset,
          id: otherHotspot,
          compression: { ...otherAsset.compression, leafId: 1 },
        }),
        getAssetProofFn: async () => ({
          root: new PublicKey(proof.root),
          proof: proof.proof.map((p) => new PublicKey(p)),
          nodeIndex: 1,
          leaf: new PublicKey(proof.leaf),
          treeId: merkle,
        }),
      };
      await (
        await initializeCompressionRecipient({
          program: lazyDistributorProgram,
          assetId: otherHotspot,
          lazyDistributor,
          payer: me,
          assetEndpoint: "https://some-url/",
          ...other,
        })
      ).rpc({ skipPreflight: true });

      const claimer = Keypair.generate();
      const claimApprover = Keypair.generate();
      const otherFanout = miniFanoutKey(
        welcomePack,
        otherHotspot.toBuffer()
      )[0];
      const claimIx = await (
        await buildClaim(claimer.publicKey, claimApprover.publicKey, other)
      )
        // Every account the claim derives from an asset names the second cNFT.
        .accountsPartial({
          recipient: recipientKey(lazyDistributor, otherHotspot)[0],
          rewardsRecipient: otherFanout,
          tokenAccount: getAssociatedTokenAddressSync(
            rewardsMint,
            otherFanout,
            true
          ),
        })
        .instruction();

      await expect(
        sendClaim(claimIx, [claimer, claimApprover])
      ).to.be.rejectedWith(/InvalidAsset/);
    });

    it("refuses a claim without the approved claim key", async () => {
      const claimer = Keypair.generate();
      const approvedKey = Keypair.generate();
      const otherKey = Keypair.generate();
      const claimIx = await (
        await buildClaim(
          claimer.publicKey,
          otherKey.publicKey,
          await packAsset(),
          {
            welcomePack,
            claimApprover: approvedKey.publicKey,
          }
        )
      ).instruction();

      await expect(sendClaim(claimIx, [claimer, otherKey])).to.be.rejectedWith(
        /InvalidClaimApprovalSignature/
      );
    });

    it("refuses a claim the approved claim key did not sign", async () => {
      const claimer = Keypair.generate();
      const claimApprover = Keypair.generate();
      const claimIx = await (
        await buildClaim(
          claimer.publicKey,
          claimApprover.publicKey,
          await packAsset()
        )
      ).instruction();
      // The approved key is named, but the transaction holds no signature from it.
      claimIx.keys = claimIx.keys.map((key) =>
        key.pubkey.equals(claimApprover.publicKey)
          ? { ...key, isSigner: false }
          : key
      );

      await expect(sendClaim(claimIx, [claimer])).to.be.rejectedWith(
        /AccountNotSigner/
      );
    });

    it("refuses an approval made for another pack", async () => {
      const claimer = Keypair.generate();
      const claimApprover = Keypair.generate();
      const claimIx = await (
        await buildClaim(
          claimer.publicKey,
          claimApprover.publicKey,
          await packAsset(),
          {
            // Any address other than this pack's.
            welcomePack: Keypair.generate().publicKey,
            claimApprover: claimApprover.publicKey,
          }
        )
      ).instruction();

      await expect(
        sendClaim(claimIx, [claimer, claimApprover])
      ).to.be.rejectedWith(/InvalidClaimApprovalSignature/);
    });

    describe("funded above its claim cost", () => {
      const rentRefundWallet = Keypair.generate();
      before(() => {
        rentRefund = rentRefundWallet.publicKey;
      });
      after(() => {
        rentRefund = PublicKey.default;
      });

      it("refunds the surplus to rent_refund on claim", async () => {
        // A pack whose init rent exceeded sol_amount + fanout cost, or that
        // resize_to_fit topped up, carries lamports beyond what the claim
        // spends. The refund runs after the bubblegum CPI; moving it back
        // ahead of that CPI fails with UnbalancedInstruction on mainnet.
        const extra = 1_234_567;
        await sendInstructions(provider, [
          SystemProgram.transfer({
            fromPubkey: me,
            toPubkey: welcomePack,
            lamports: extra,
          }),
        ]);
        const before = await provider.connection.getBalance(
          rentRefundWallet.publicKey
        );

        await claimAs(Keypair.generate());

        const after = await provider.connection.getBalance(
          rentRefundWallet.publicKey
        );
        // The pack's own init rent is below sol_amount + fanout cost here, so
        // the surplus is exactly the top-up.
        expect(after - before).to.equal(extra);
      });
    });

    it("closes a welcome pack", async () => {
      await (
        await closeWelcomePack({
          program: welcomePackProgram,
          welcomePack,
          assetEndpoint: "https://some-url/",
          getAssetFn,
          getAssetProofFn,
        })
      )
        .signers([hotspotOwner])
        .rpc({ skipPreflight: true });

      const welcomePackAccount =
        await welcomePackProgram.account.welcomePackV0.fetchNullable(
          welcomePack
        );
      expect(welcomePackAccount).to.be.null;

      const recipientAccount =
        await lazyDistributorProgram.account.recipientV0.fetch(
          recipientKey(lazyDistributor, hotspot)[0]
        );
      expect(recipientAccount.destination.toBase58()).to.equal(
        PublicKey.default.toBase58()
      );
    });
  });
});
