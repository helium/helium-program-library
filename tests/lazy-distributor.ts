import * as anchor from "@anchor-lang/core";
import { Program } from "@anchor-lang/core";
import { ThresholdType } from "@helium/circuit-breaker-sdk";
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
  createAtaAndMint,
  createMint,
  createMintInstructions,
  sendInstructions,
} from "@helium/spl-utils";
import { Tuktuk } from "@helium/tuktuk-idls/lib/types/tuktuk";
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
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import {
  AddressLookupTableProgram,
  ComputeBudgetProgram,
  Ed25519Program,
  Keypair,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";
import { assert, expect } from "chai";
import { sign } from "tweetnacl";
import {
  PROGRAM_ID as HEM_PID,
  init as initHeliumEntityManager,
  keyToAssetKey,
} from "../packages/helium-entity-manager-sdk/src";
import {
  distributeCompressionRewards,
  init,
  initializeCompressionRecipient,
  recipientKey,
  updateCompressionDestination,
} from "../packages/lazy-distributor-sdk/src";
import { PROGRAM_ID } from "../packages/lazy-distributor-sdk/src/constants";
import {
  init as initRewards,
  PROGRAM_ID as REWARDS_PID,
} from "../packages/rewards-oracle-sdk/src";
import {
  PROGRAM_ID as VSR_PID,
  init as vsrInit,
} from "../packages/voter-stake-registry-sdk/src";
import { LazyDistributor } from "../target/types/lazy_distributor";
import { RewardsOracle } from "../target/types/rewards_oracle";
import { createCompressionNft } from "./utils/compression";
import { initTestDao } from "./utils/daos";
import { ensureLDIdl, initTestDataCredits } from "./utils/fixtures";
import { createNft } from "./utils/nft";
import { MerkleTree, MerkleTreeProof } from "@solana/spl-account-compression";
import { loadKeypair } from "./utils/solana";
import { initVsr } from "./utils/vsr";

describe("lazy-distributor", () => {
  // Configure the client to use the local cluster.
  anchor.setProvider(anchor.AnchorProvider.local("http://127.0.0.1:8899"));

  const provider = anchor.getProvider() as anchor.AnchorProvider;
  const me = provider.wallet.publicKey;
  let program: Program<LazyDistributor>;
  let wallet: Keypair;
  let rewardsMint: PublicKey;

  before(async () => {
    await ensureLDIdl();
  });

  beforeEach(async () => {
    program = await init(
      provider,
      PROGRAM_ID,
      anchor.workspace.LazyDistributor.idl
    );

    wallet = await loadKeypair(process.env.ANCHOR_WALLET!);

    rewardsMint = await createMint(provider, 6, me, me);
  });

  it("initializes a lazy distributor", async () => {
    const method = await program.methods
      .initializeLazyDistributorV0({
        authority: me,
        oracles: [
          {
            oracle: me,
            url: "https://some-url/",
          },
        ],
        windowConfig: {
          windowSizeSeconds: new anchor.BN(10),
          thresholdType: ThresholdType.Absolute as never,
          threshold: new anchor.BN(1000000000),
        },
        approver: null,
      })
      .accountsPartial({
        rewardsMint,
      });

    const { lazyDistributor } = await method.pubkeys();
    await method.rpc({ skipPreflight: true });
    const lazyDistributorAcc = await program.account.lazyDistributorV0.fetch(
      lazyDistributor!
    );
    expect(lazyDistributorAcc?.authority.toBase58()).to.eq(me.toBase58());
    // @ts-ignore
    expect(lazyDistributorAcc?.oracles[0].oracle.toBase58()).to.eq(
      me.toBase58()
    );
    // @ts-ignore
    expect(lazyDistributorAcc?.oracles[0].url).to.eq("https://some-url/");
  });

  describe("with lazy distributor", () => {
    let mint: PublicKey;
    let lazyDistributor: PublicKey;
    let asset: PublicKey;
    let merkle: Keypair;
    let merkleTree: MerkleTree;
    let creatorHash: Buffer;
    let dataHash: Buffer;

    beforeEach(async () => {
      merkle = Keypair.generate();
      const { mintKey } = await createNft(provider, me);

      mint = mintKey;

      ({ asset, merkleTree, creatorHash, dataHash } =
        await createCompressionNft({
          provider,
          recipient: me,
          merkle,
        }));

      const method = await program.methods
        .initializeLazyDistributorV0({
          authority: me,
          oracles: [
            {
              oracle: me,
              url: "https://some-url/",
            },
          ],
          windowConfig: {
            windowSizeSeconds: new anchor.BN(10),
            thresholdType: ThresholdType.Absolute as never,
            threshold: new anchor.BN(1000000000),
          },
          approver: null,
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
    });

    it("initializes a recipient", async () => {
      const method = await program.methods
        .initializeRecipientV0()
        .accountsPartial({
          lazyDistributor,
          mint,
        });
      await method.rpc({ skipPreflight: true });
      const recipient = (await method.pubkeys()).recipient!;
      const recipientAcc = await program.account.recipientV0.fetch(recipient);

      expect(recipientAcc?.asset.toBase58()).to.eq(mint.toBase58());
      expect(recipientAcc?.lazyDistributor.toBase58()).to.eq(
        lazyDistributor.toBase58()
      );
      // @ts-ignore
      expect(recipientAcc?.currentRewards[0]).to.be.null;
      // @ts-ignore
      expect(recipientAcc?.currentRewards.length).to.eq(1);
      expect(recipientAcc?.totalRewards.toNumber()).to.eq(0);
    });

    it("initializes a recipient from compression", async () => {
      const proof = merkleTree.getProof(0);
      const method = await initializeCompressionRecipient({
        program,
        assetId: asset,
        lazyDistributor,
        getAssetFn: async () => {
          return {
            ownership: { owner: me },
            compression: {
              leafId: 0,
              dataHash,
              creatorHash,
            },
          } as Asset;
        },
        getAssetProofFn: async () => {
          return {
            root: new PublicKey(proof.root),
            proof: proof.proof.map((p) => new PublicKey(p)),
            nodeIndex: 0,
            leaf: new PublicKey(proof.leaf),
            treeId: merkle.publicKey,
          };
        },
      });
      await method.rpc({ skipPreflight: true });
      const recipient = (await method.pubkeys()).recipient!;
      const recipientAcc = await program.account.recipientV0.fetch(recipient);

      expect(recipientAcc?.asset.toBase58()).to.eq(asset.toBase58());
      expect(recipientAcc?.lazyDistributor.toBase58()).to.eq(
        lazyDistributor.toBase58()
      );
      // @ts-ignore
      expect(recipientAcc?.currentRewards[0]).to.be.null;
      // @ts-ignore
      expect(recipientAcc?.currentRewards.length).to.eq(1);
      expect(recipientAcc?.totalRewards.toNumber()).to.eq(0);
    });

    describe("with compression recipient", () => {
      let recipient: PublicKey;
      beforeEach(async () => {
        const proof = merkleTree.getProof(0);
        const method = await initializeCompressionRecipient({
          program,
          assetId: asset,
          lazyDistributor,
          getAssetFn: async () => {
            return {
              ownership: { owner: me },
              compression: {
                leafId: 0,
                dataHash,
                creatorHash,
              },
            } as Asset;
          },
          getAssetProofFn: async () => {
            return {
              root: new PublicKey(proof.root),
              proof: proof.proof.map((p) => new PublicKey(p)),
              nodeIndex: 0,
              leaf: new PublicKey(proof.leaf),
              treeId: merkle.publicKey,
            };
          },
        });
        await method.rpc({ skipPreflight: true });

        recipient = (await method.pubkeys()).recipient!;
      });

      it("allows the oracle to set current rewards", async () => {
        await program.methods
          .setCurrentRewardsV0({
            currentRewards: new anchor.BN("5000000"),
            oracleIndex: 0,
          })
          .accountsPartial({
            lazyDistributor,
            recipient,
          })
          .rpc({ skipPreflight: true });
        const recipientAcc = await program.account.recipientV0.fetch(recipient);
        // @ts-ignore
        expect(recipientAcc?.currentRewards.length).to.eq(1);

        // @ts-ignore
        expect(recipientAcc?.currentRewards[0].toNumber()).to.eq(5000000);
      });

      it("allows the oracle to set current rewards with a SetCurrentRewardsTransactionV0", async () => {
        const coder = program.coder.accounts;
        const setCurrentRewardsTransaction = {
          lazyDistributor,
          asset,
          currentRewards: new anchor.BN("5000000"),
          oracleIndex: 0,
        };
        const setCurrentRewardsTransactionBytes = await coder.encode(
          "setCurrentRewardsTransactionV0",
          setCurrentRewardsTransaction
        );
        const signature = Buffer.from(
          sign.detached(
            Uint8Array.from(setCurrentRewardsTransactionBytes),
            wallet.secretKey
          )
        );
        const method = program.methods
          .setCurrentRewardsV1({
            currentRewards: new anchor.BN("5000000"),
            oracleIndex: 0,
          })
          .preInstructions([
            Ed25519Program.createInstructionWithPublicKey({
              publicKey: me.toBytes(),
              message: setCurrentRewardsTransactionBytes,
              signature,
            }),
          ])
          .accountsPartial({
            lazyDistributor,
            recipient,
          });
        await method.rpc({ skipPreflight: true });
      });

      it("allows distributing current rewards", async () => {
        await program.methods
          .setCurrentRewardsV0({
            currentRewards: new anchor.BN("5000000"),
            oracleIndex: 0,
          })
          .accountsPartial({
            lazyDistributor,
            recipient,
          })
          .rpc({ skipPreflight: true });

        const proof = merkleTree.getProof(0);
        const getAssetFn = async () =>
          ({
            ownership: { owner: me },
            compression: { leafId: 0, creatorHash, dataHash },
          } as Asset);
        const getAssetProofFn = async () => {
          return {
            root: new PublicKey(proof.root),
            proof: proof.proof.map((p) => new PublicKey(p)),
            nodeIndex: 0,
            leaf: new PublicKey(proof.leaf),
            treeId: merkle.publicKey,
          };
        };
        const method = await distributeCompressionRewards({
          program,
          assetId: asset,
          lazyDistributor,
          getAssetFn,
          getAssetProofFn,
        });

        await method.rpc({ skipPreflight: true });
        const destination = (await method.pubkeys()).common!
          .destinationAccount!;

        const balance = await provider.connection.getTokenAccountBalance(
          destination
        );
        expect(balance.value.uiAmount).to.eq(5);

        // ensure dist same amount does nothing
        await program.methods
          .setCurrentRewardsV0({
            currentRewards: new anchor.BN("5000000"),
            oracleIndex: 0,
          })
          .accountsPartial({
            lazyDistributor,
            recipient,
          })
          .rpc({ skipPreflight: true });
        await (
          await distributeCompressionRewards({
            program,
            assetId: asset,
            lazyDistributor,
            getAssetFn,
            getAssetProofFn,
          })
        ).rpc({ skipPreflight: true });
        const balance2 = await provider.connection.getTokenAccountBalance(
          destination
        );
        expect(balance2.value.uiAmount).to.eq(5);
      });

      describe("with custom destination", () => {
        const destinationWallet = Keypair.generate();
        let proof: MerkleTreeProof;
        let getAssetFn: any;
        let getAssetProofFn: any;
        beforeEach(async () => {
          proof = merkleTree.getProof(0);
          getAssetFn = async () =>
            ({
              ownership: { owner: me },
              compression: { leafId: 0, creatorHash, dataHash },
            } as Asset);
          getAssetProofFn = async () => {
            return {
              root: new PublicKey(proof.root),
              proof: proof.proof.map((p) => new PublicKey(p)),
              nodeIndex: 0,
              leaf: new PublicKey(proof.leaf),
              treeId: merkle.publicKey,
            };
          };
          (
            await updateCompressionDestination({
              program,
              assetId: asset,
              lazyDistributor,
              destination: destinationWallet.publicKey,
              getAssetFn,
              getAssetProofFn,
            })
          ).rpc({ skipPreflight: true });
        });

        it("allows distributing current rewards", async () => {
          await program.methods
            .setCurrentRewardsV0({
              currentRewards: new anchor.BN("5000000"),
              oracleIndex: 0,
            })
            .accountsPartial({
              lazyDistributor,
              recipient,
            })
            .rpc({ skipPreflight: true });

          const method = await program.methods
            .distributeCustomDestinationV0()
            .accountsPartial({
              common: {
                recipient,
                lazyDistributor,
                rewardsMint,
                owner: destinationWallet.publicKey,
              },
            });

          await method.rpc({ skipPreflight: true });
          const destination = getAssociatedTokenAddressSync(
            rewardsMint,
            destinationWallet.publicKey
          );

          const balance = await provider.connection.getTokenAccountBalance(
            destination
          );
          expect(balance.value.uiAmount).to.eq(5);

          // Make sure dist again doesn't increase balance
          await program.methods
            .setCurrentRewardsV0({
              currentRewards: new anchor.BN("5000000"),
              oracleIndex: 0,
            })
            .accountsPartial({
              lazyDistributor,
              recipient,
            })
            .rpc({ skipPreflight: true });
          await program.methods
            .distributeCustomDestinationV0()
            .accountsPartial({
              common: {
                recipient,
                lazyDistributor,
                rewardsMint,
                owner: destinationWallet.publicKey,
              },
            })
            .rpc({ skipPreflight: true });
          const balance2 = await provider.connection.getTokenAccountBalance(
            destination
          );
          expect(balance2.value.uiAmount).to.eq(5);
        });
      });
    });

    describe("with recipient", () => {
      let recipient: PublicKey;
      beforeEach(async () => {
        const method = await program.methods
          .initializeRecipientV0()
          .accountsPartial({
            lazyDistributor,
            mint,
          });
        await method.rpc({ skipPreflight: true });

        recipient = (await method.pubkeys()).recipient!;
      });

      it("allows the oracle to set current rewards", async () => {
        await program.methods
          .setCurrentRewardsV0({
            currentRewards: new anchor.BN("5000000"),
            oracleIndex: 0,
          })
          .accountsPartial({
            lazyDistributor,
            recipient,
          })
          .rpc({ skipPreflight: true });
        const recipientAcc = await program.account.recipientV0.fetch(recipient);
        // @ts-ignore
        expect(recipientAcc?.currentRewards.length).to.eq(1);

        // @ts-ignore
        expect(recipientAcc?.currentRewards[0].toNumber()).to.eq(5000000);
      });

      it("allows distributing current rewards", async () => {
        await program.methods
          .setCurrentRewardsV0({
            currentRewards: new anchor.BN("5000000"),
            oracleIndex: 0,
          })
          .accountsPartial({
            lazyDistributor,
            recipient,
          })
          .rpc({ skipPreflight: true });
        const method = await program.methods
          .distributeRewardsV0()
          .accountsPartial({
            common: { recipient, lazyDistributor, rewardsMint },
          });
        await method.rpc({ skipPreflight: true });
        // @ts-ignore
        const destination = (await method.pubkeys()).common.destinationAccount!;

        const balance = await provider.connection.getTokenAccountBalance(
          destination
        );
        expect(balance.value.uiAmount).to.eq(5);

        // ensure dist same amount does nothing
        await program.methods
          .setCurrentRewardsV0({
            currentRewards: new anchor.BN("5000000"),
            oracleIndex: 0,
          })
          .accountsPartial({
            lazyDistributor,
            recipient,
          })
          .rpc({ skipPreflight: true });
        await program.methods
          .distributeRewardsV0()
          .accountsPartial({
            common: { recipient, lazyDistributor, rewardsMint },
          })
          .rpc({ skipPreflight: true });
        const balance2 = await provider.connection.getTokenAccountBalance(
          destination
        );
        expect(balance2.value.uiAmount).to.eq(5);
      });

      describe("with custom destination", () => {
        const destinationWallet = Keypair.generate();
        beforeEach(async () => {
          await program.methods
            .updateDestinationV0()
            .accountsPartial({
              recipient,
              destination: destinationWallet.publicKey,
            })
            .rpc({ skipPreflight: true });
        });

        it("allows distributing current rewards", async () => {
          await program.methods
            .setCurrentRewardsV0({
              currentRewards: new anchor.BN("5000000"),
              oracleIndex: 0,
            })
            .accountsPartial({
              lazyDistributor,
              recipient,
            })
            .rpc({ skipPreflight: true });
          const method = await program.methods
            .distributeCustomDestinationV0()
            .accountsPartial({
              common: {
                recipient,
                lazyDistributor,
                rewardsMint,
                owner: destinationWallet.publicKey,
              },
            });
          await method.rpc({ skipPreflight: true });
          // @ts-ignore
          const destination = getAssociatedTokenAddressSync(
            rewardsMint,
            destinationWallet.publicKey
          );

          const balance = await provider.connection.getTokenAccountBalance(
            destination
          );
          expect(balance.value.uiAmount).to.eq(5);

          // ensure dist same amount does nothing
          await program.methods
            .setCurrentRewardsV0({
              currentRewards: new anchor.BN("5000000"),
              oracleIndex: 0,
            })
            .accountsPartial({
              lazyDistributor,
              recipient,
            })
            .rpc({ skipPreflight: true });
          await program.methods
            .distributeCustomDestinationV0()
            .accountsPartial({
              common: {
                recipient,
                lazyDistributor,
                rewardsMint,
                owner: destinationWallet.publicKey,
              },
            })
            .rpc({ skipPreflight: true });
          const balance2 = await provider.connection.getTokenAccountBalance(
            destination
          );
          expect(balance2.value.uiAmount).to.eq(5);
        });
      });
    });

    // tuktuk verifies the oracle-signed payload against the task it is running only for RemoteV0
    // tasks. set_current_rewards_v1 requires that running task, passed as a remaining account, to
    // be a RemoteV0 task signed by the oracle, so a payload cannot be reused under any other task.
    describe("with a tuktuk remote task", () => {
      const taskQueueName = `ld-${Math.random().toString(36).substring(2, 15)}`;
      const payerSeed = Buffer.from("ld_test", "utf-8");

      let tuktukProgram: Program<Tuktuk>;
      let rewardsProgram: Program<RewardsOracle>;
      let taskQueue: PublicKey;
      let taskPayer: PublicKey;
      let taskPayerSeeds: Buffer[];
      let recipientA: PublicKey;
      let recipientB: PublicKey;
      // The not-emitted entity of the DAO that the rewards oracle accepts, and its key to asset.
      let notEmittedAsset: PublicKey;
      let notEmittedKeyToAsset: PublicKey;
      let nextTaskId = 0;

      const taskMeta = (task: PublicKey) => ({
        pubkey: task,
        isSigner: false,
        isWritable: false,
      });

      const initRecipient = async (nftMint: PublicKey) => {
        const method = program.methods.initializeRecipientV0().accountsPartial({
          lazyDistributor,
          mint: nftMint,
        });
        await method.rpc({ skipPreflight: true });
        return (await method.pubkeys()).recipient!;
      };

      const queueRemoteTask = async () => {
        const id = nextTaskId++;
        const task = taskKey(taskQueue, id)[0];
        await tuktukProgram.methods
          .queueTaskV0({
            id,
            trigger: { now: {} },
            crankReward: null,
            freeTasks: 0,
            transaction: {
              remoteV0: { url: "https://example.com/rewards", signer: me },
            },
            description: "set current rewards",
          })
          .accountsPartial({ task, taskQueue })
          .rpc({ skipPreflight: true });
        const { queuedAt } = await tuktukProgram.account.taskV0.fetch(task);
        return { task, queuedAt };
      };

      // Signs the way the oracle server does: compile the instructions into a transaction, then
      // sign the hash tuktuk recomputes from the task it is running.
      const signTask = async (
        task: PublicKey,
        taskQueuedAt: anchor.BN,
        ixs: TransactionInstruction[]
      ) => {
        const { transaction, remainingAccounts } = compileTransaction(ixs, [
          taskPayerSeeds,
        ]);
        const remoteTaskTransaction = await RemoteTaskTransactionV0.serialize(
          tuktukProgram.coder.accounts,
          new RemoteTaskTransactionV0({
            task,
            taskQueuedAt,
            transaction: {
              ...transaction,
              accounts: remainingAccounts.map((acc) => acc.pubkey),
            },
          })
        );
        return {
          remoteTaskTransaction,
          remainingAccounts,
          signature: Buffer.from(
            sign.detached(
              Uint8Array.from(remoteTaskTransaction),
              wallet.secretKey
            )
          ),
        };
      };

      // Signs set_current_rewards_v1 itself, not the rewards oracle wrapper the server signs.
      const signRewardTask = async (
        task: PublicKey,
        taskQueuedAt: anchor.BN,
        recipient: PublicKey,
        currentRewards: anchor.BN
      ) => {
        const ix = await program.methods
          .setCurrentRewardsV1({ currentRewards, oracleIndex: 0 })
          .accountsPartial({
            lazyDistributor,
            recipient,
            payer: taskPayer,
          })
          .remainingAccounts([taskMeta(task)])
          .instruction();
        return signTask(task, taskQueuedAt, [ix]);
      };

      // Runs `task` with the transaction in `signed`. The oracle's set and distribute instructions
      // do not fit together in a transaction without a lookup table.
      const runSignedTask = async (
        task: PublicKey,
        signed: Awaited<ReturnType<typeof signTask>>
      ) => {
        const ixs = [
          ComputeBudgetProgram.setComputeUnitLimit({ units: 400000 }),
          ...(await runTask({
            program: tuktukProgram,
            task,
            crankTurner: me,
            fetcher: async () => signed,
          })),
        ];
        const addresses = [
          ...new Map(
            ixs
              .flatMap((ix) => ix.keys)
              .filter((key) => !key.isSigner)
              .map((key) => [key.pubkey.toBase58(), key.pubkey])
          ).values(),
        ];
        const [createIx, lookupTable] =
          AddressLookupTableProgram.createLookupTable({
            authority: me,
            payer: me,
            recentSlot: await provider.connection.getSlot("finalized"),
          });
        await sendInstructions(provider, [createIx]);
        for (let i = 0; i < addresses.length; i += 20) {
          await sendInstructions(provider, [
            AddressLookupTableProgram.extendLookupTable({
              lookupTable,
              authority: me,
              payer: me,
              addresses: addresses.slice(i, i + 20),
            }),
          ]);
        }
        // A lookup table serves its addresses only in a slot after the one that extended it.
        const extendSlot = await provider.connection.getSlot();
        while ((await provider.connection.getSlot()) <= extendSlot) {
          await new Promise((resolve) => setTimeout(resolve, 200));
        }
        const lookupTableAccount = (
          await provider.connection.getAddressLookupTable(lookupTable)
        ).value!;
        await provider.sendAndConfirm(
          new VersionedTransaction(
            new TransactionMessage({
              payerKey: me,
              recentBlockhash: (await provider.connection.getLatestBlockhash())
                .blockhash,
              instructions: ixs,
            }).compileToV0Message([lookupTableAccount])
          )
        );
      };

      // A compiled task queued by someone else. tuktuk runs whatever instruction it was queued
      // with, here a much larger reward for a recipient the oracle never signed for, preceded by
      // an oracle signature that was issued for a different task.
      const replayUnderOwnTask = async (
        signed: Awaited<ReturnType<typeof signRewardTask>>,
        task: PublicKey | null
      ) => {
        const id = nextTaskId++;
        const ownTask = taskKey(taskQueue, id)[0];
        const ix = await program.methods
          .setCurrentRewardsV1({
            currentRewards: new anchor.BN("100000000000"),
            oracleIndex: 0,
          })
          .accountsPartial({
            lazyDistributor,
            recipient: recipientB,
            payer: taskPayer,
          })
          .remainingAccounts(task ? [taskMeta(task)] : [])
          .instruction();
        const { transaction, remainingAccounts } = compileTransaction(
          [ix],
          [taskPayerSeeds]
        );
        await tuktukProgram.methods
          .queueTaskV0({
            id,
            trigger: { now: {} },
            crankReward: null,
            freeTasks: 0,
            transaction: { compiledV0: [transaction] },
            description: "replayed rewards",
          })
          .accountsPartial({ task: ownTask, taskQueue })
          .remainingAccounts(remainingAccounts)
          .rpc({ skipPreflight: true });

        const tx = new Transaction();
        tx.add(
          ComputeBudgetProgram.setComputeUnitLimit({ units: 400000 }),
          Ed25519Program.createInstructionWithPublicKey({
            publicKey: me.toBytes(),
            message: signed.remoteTaskTransaction,
            signature: signed.signature,
          }),
          ...(await runTask({
            program: tuktukProgram,
            task: ownTask,
            crankTurner: me,
          }))
        );
        try {
          await provider.sendAndConfirm(tx);
        } catch (e: any) {
          return [e.message, ...(e.logs || [])].join("\n");
        }
        return null;
      };

      const expectRejectedWith = (logs: string | null, errorName: string) => {
        expect(logs, "expected the replay to be rejected on chain").to.be.a(
          "string"
        );
        expect(logs).to.include(errorName);
      };

      before(async () => {
        tuktukProgram = await initTuktuk(provider);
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

        const [payer, bump] = customSignerKey(taskQueue, [payerSeed]);
        const bumpBuffer = Buffer.alloc(1);
        bumpBuffer.writeUint8(bump);
        taskPayer = payer;
        taskPayerSeeds = [payerSeed, bumpBuffer];
        // The task's transaction is signed for by a tuktuk custom signer, which pays the
        // recipient's rent the way the distributor oracle's claim payer does.
        await sendInstructions(provider, [
          SystemProgram.transfer({
            fromPubkey: me,
            toPubkey: taskPayer,
            lamports: 1000000000,
          }),
        ]);

        // The rewards oracle test build accepts only key to assets from the DAO of this fixed HNT
        // mint. The DAO takes the mint authority, so a ledger gets the DAO once, in the shape that
        // tests/distributor-oracle.ts gives it.
        rewardsProgram = await initRewards(
          provider,
          REWARDS_PID,
          anchor.workspace.RewardsOracle.idl
        );
        const hntMintKeypair = loadKeypair(
          __dirname + "/keypairs/hnt-mint-test.json"
        );
        const hntMint = hntMintKeypair.publicKey;
        const dao = daoKey(hntMint)[0];
        if (!(await provider.connection.getAccountInfo(dao))) {
          await createMint(provider, 8, me, me, hntMintKeypair);
          const { registrar } = await initVsr(
            await vsrInit(
              provider,
              VSR_PID,
              anchor.workspace.VoterStakeRegistry.idl
            ),
            await initNftProxy(provider),
            provider,
            me,
            hntMint,
            dao,
            1,
            3
          );
          const { dcMint } = await initTestDataCredits(
            await initDataCredits(
              provider,
              DC_PID,
              anchor.workspace.DataCredits.idl
            ),
            provider,
            undefined,
            hntMint
          );
          await initTestDao(
            await initHeliumSubDaos(
              provider,
              HSD_PID,
              anchor.workspace.HeliumSubDaos.idl
            ),
            provider,
            1,
            me,
            dcMint,
            hntMint,
            registrar
          );
        }

        // The not-emitted entity is an NFT with a key to asset, which is all the wrapper needs. A
        // DAO has only one.
        const hemProgram = await initHeliumEntityManager(
          provider,
          HEM_PID,
          anchor.workspace.HeliumEntityManager.idl
        );
        notEmittedKeyToAsset = keyToAssetKey(dao, "not_emitted", "utf-8")[0];
        const issued = await hemProgram.account.keyToAssetV0.fetchNullable(
          notEmittedKeyToAsset
        );
        if (issued) {
          notEmittedAsset = issued.asset;
        } else {
          const notEmittedMint = Keypair.generate();
          await hemProgram.methods
            .issueNotEmittedEntityV0()
            .preInstructions(
              await createMintInstructions(provider, 0, me, me, notEmittedMint)
            )
            .accountsPartial({ dao, mint: notEmittedMint.publicKey })
            .signers([notEmittedMint])
            .rpc({ skipPreflight: true });
          notEmittedAsset = notEmittedMint.publicKey;
        }
      });

      beforeEach(async () => {
        recipientA = await initRecipient(mint);
        const { mintKey } = await createNft(provider, me);
        recipientB = await initRecipient(mintKey);
      });

      // The signed transaction must carry the rewards oracle's set_current_rewards_wrapper_v2
      // instruction. tests/distributor-oracle.ts sets rewards through that wrapper.
      it("rejects a signed task that sets rewards outside the rewards oracle wrapper", async () => {
        const { task, queuedAt } = await queueRemoteTask();
        const signed = await signRewardTask(
          task,
          queuedAt,
          recipientA,
          new anchor.BN("5000000")
        );

        const tx = new Transaction();
        tx.add(
          ComputeBudgetProgram.setComputeUnitLimit({ units: 400000 }),
          ...(await runTask({
            program: tuktukProgram,
            task,
            crankTurner: me,
            fetcher: async () => signed,
          }))
        );
        let logs: string | null = null;
        try {
          await provider.sendAndConfirm(tx);
        } catch (e: any) {
          logs = [e.message, ...(e.logs || [])].join("\n");
        }

        expectRejectedWith(logs, "RemoteRewardNotSigned");
        const recipientAcc =
          await program.account.recipientV0.fetch(recipientA);
        expect(recipientAcc.currentRewards[0]).to.be.null;
      });

      it("sets rewards that the oracle signed through the rewards oracle wrapper", async () => {
        const recipient = await initRecipient(notEmittedAsset);
        const { task, queuedAt } = await queueRemoteTask();
        const ix = await rewardsProgram.methods
          .setCurrentRewardsWrapperV2({
            currentRewards: new anchor.BN("5000000"),
            oracleIndex: 0,
          })
          .accountsPartial({
            lazyDistributor,
            recipient,
            keyToAsset: notEmittedKeyToAsset,
            payer: taskPayer,
            lazyDistributorProgram: PROGRAM_ID,
          })
          .remainingAccounts([taskMeta(task)])
          .instruction();

        await runSignedTask(task, await signTask(task, queuedAt, [ix]));

        const recipientAcc = await program.account.recipientV0.fetch(recipient);
        expect(recipientAcc.currentRewards[0]?.toString()).to.eq("5000000");
      });

      // The oracle's claim for a compressed hotspot holds distribute_compression_rewards_v0, whose
      // data ends with the Merkle root and the leaf index. Those last ten bytes read as an oracle
      // index and an amount. The oracle did not sign them as a reward, so they must not let
      // set_current_rewards_v1 write that amount.
      it("rejects a reward that only the end of a signed distribute instruction names", async () => {
        // tuktuk hashes the signer flag of each account in the task, and the crank turner signs
        // the transaction. So the hotspot owner is another wallet, as it is for the oracle.
        const owner = Keypair.generate().publicKey;
        const hotspot = await createCompressionNft({
          provider,
          recipient: owner,
        });
        const proof = hotspot.merkleTree.getProof(0);
        const proofAccounts = proof.proof.map((node) => ({
          pubkey: new PublicKey(node),
          isSigner: false,
          isWritable: false,
        }));
        const leaf = {
          dataHash: [...hotspot.dataHash],
          creatorHash: [...hotspot.creatorHash],
          index: 0,
        };
        const recipient = recipientKey(lazyDistributor, hotspot.asset)[0];
        await program.methods
          .initializeCompressionRecipientV0({ ...leaf, root: [...proof.root] })
          .accountsPartial({
            lazyDistributor,
            recipient,
            merkleTree: hotspot.merkle.publicKey,
            owner,
            delegate: owner,
          })
          .remainingAccounts(proofAccounts)
          .rpc({ skipPreflight: true });

        // Bytes 26 and 27 of the root are where the oracle index would be. One root in 65536 has
        // zeros there, which name oracle 0. The test writes the zeros and does not search for one.
        const root = Buffer.from(proof.root);
        root.fill(0, 26, 28);
        const distributeIx = await program.methods
          .distributeCompressionRewardsV0({ ...leaf, root: [...root] })
          .accountsPartial({
            merkleTree: hotspot.merkle.publicKey,
            common: { payer: taskPayer, lazyDistributor, recipient, owner },
          })
          .remainingAccounts(proofAccounts)
          .instruction();
        const currentRewards = new anchor.BN(
          distributeIx.data.subarray(-8),
          "le"
        );

        const { task, queuedAt } = await queueRemoteTask();
        const setIx = await program.methods
          .setCurrentRewardsV1({ currentRewards, oracleIndex: 0 })
          .accountsPartial({
            lazyDistributor,
            recipient,
            payer: taskPayer,
          })
          .remainingAccounts([taskMeta(task)])
          .instruction();
        // One more byte, so that the end of this instruction does not name the reward also.
        setIx.data = Buffer.concat([setIx.data, Buffer.from([0xff])]);
        const signed = await signTask(task, queuedAt, [setIx, distributeIx]);

        let logs: string | null = null;
        try {
          await runSignedTask(task, signed);
        } catch (e: any) {
          logs = [e.message, ...(e.logs || [])].join("\n");
        }

        expectRejectedWith(logs, "RemoteRewardNotSigned");
        const recipientAcc = await program.account.recipientV0.fetch(recipient);
        expect(recipientAcc.currentRewards[0]).to.be.null;
      });

      it("rejects a signed payload replayed with no task", async () => {
        const { task, queuedAt } = await queueRemoteTask();
        const signed = await signRewardTask(
          task,
          queuedAt,
          recipientA,
          new anchor.BN("5000000")
        );

        expectRejectedWith(
          await replayUnderOwnTask(signed, null),
          "TaskMismatch"
        );
        const recipientAcc =
          await program.account.recipientV0.fetch(recipientB);
        expect(recipientAcc.currentRewards[0]).to.be.null;
      });

      it("rejects a signed payload replayed under a compiled task", async () => {
        const { task, queuedAt } = await queueRemoteTask();
        const signed = await signRewardTask(
          task,
          queuedAt,
          recipientA,
          new anchor.BN("5000000")
        );
        const ownTask = taskKey(taskQueue, nextTaskId)[0];

        expectRejectedWith(
          await replayUnderOwnTask(signed, ownTask),
          "NotRemoteTaskFromSigner"
        );
        const recipientAcc =
          await program.account.recipientV0.fetch(recipientB);
        expect(recipientAcc.currentRewards[0]).to.be.null;
      });

      it("rejects a signed payload replayed against the task it was signed for", async () => {
        const { task, queuedAt } = await queueRemoteTask();
        const signed = await signRewardTask(
          task,
          queuedAt,
          recipientA,
          new anchor.BN("5000000")
        );

        expectRejectedWith(
          await replayUnderOwnTask(signed, task),
          "TaskMismatch"
        );
        const recipientAcc =
          await program.account.recipientV0.fetch(recipientB);
        expect(recipientAcc.currentRewards[0]).to.be.null;
      });
    });

    it("updates lazy distributor", async () => {
      await program.methods
        .updateLazyDistributorV0({
          authority: PublicKey.default,
          oracles: [
            {
              oracle: PublicKey.default,
              url: "https://some-other-url",
            },
          ],
          approver: null,
        })
        .accountsPartial({
          rewardsMint,
        })
        .rpc();

      const ld = await program.account.lazyDistributorV0.fetch(lazyDistributor);
      assert.isTrue(PublicKey.default.equals(ld.authority));
      assert.isTrue(ld.oracles.length == 1);
      assert.equal(ld.oracles[0].url, "https://some-other-url");
      assert.isTrue(PublicKey.default.equals(ld.oracles[0].oracle));
    });
  });

  describe("multiple oracles", () => {
    const oracle1 = Keypair.generate();
    const oracle2 = Keypair.generate();
    const oracle3 = Keypair.generate();

    let mint: PublicKey;
    let lazyDistributor: PublicKey;
    let recipient: PublicKey;

    beforeEach(async () => {
      const { mintKey } = await createNft(provider, me);
      mint = mintKey;
      const method = await program.methods
        .initializeLazyDistributorV0({
          authority: me,
          oracles: [
            {
              oracle: oracle1.publicKey,
              url: "https://some-url/",
            },
            {
              oracle: oracle2.publicKey,
              url: "https://some-url/",
            },
            {
              oracle: oracle3.publicKey,
              url: "https://some-url/",
            },
          ],
          windowConfig: {
            windowSizeSeconds: new anchor.BN(10),
            thresholdType: ThresholdType.Absolute as never,
            threshold: new anchor.BN(1000000000),
          },
          approver: null,
        })
        .accountsPartial({
          rewardsMint,
        });

      lazyDistributor = (await method.pubkeys()).lazyDistributor!;
      const pubkeys = await method.pubkeys();
      await method.rpc({ skipPreflight: true });
      await createAtaAndMint(
        provider,
        pubkeys.rewardsMint!,
        1000000000000,
        pubkeys.lazyDistributor
      );

      const method2 = await program.methods
        .initializeRecipientV0()
        .accountsPartial({
          lazyDistributor,
          mint,
        });
      await method2.rpc({ skipPreflight: true });
      recipient = (await method2.pubkeys()).recipient!;
    });

    it("distributes the median amount", async () => {
      // Set rewards to the index. oracle1 says 0, 2 says 1, etc
      const setRewardsInstructions = (
        await Promise.all(
          [oracle1, oracle2, oracle3].map(async (oracle, index) => {
            return await program.methods
              .setCurrentRewardsV0({
                currentRewards: new anchor.BN(index * 1000000),
                oracleIndex: index,
              })
              .accountsPartial({
                lazyDistributor,
                recipient,
                oracle: oracle.publicKey,
              })
              .instruction();
          })
        )
      ).flat();

      // Distribute rewards
      const {
        instruction: distributeInstruction,
        pubkeys: { common },
      } = await program.methods
        .distributeRewardsV0()
        .accountsPartial({
          common: { recipient, lazyDistributor, rewardsMint },
        })
        .prepare();
      const destination = common?.destinationAccount;

      // Run the full set oracle pricing, distribute rewards, all at once
      await sendInstructions(
        provider,
        [...setRewardsInstructions, distributeInstruction],
        [oracle1, oracle2, oracle3]
      );

      // Median of 0, 1, 2 should be 1
      const balance = await provider.connection.getTokenAccountBalance(
        destination!
      );
      expect(balance.value.uiAmount).to.eq(1);
    });
  });
});
