import { AnchorProvider, Program } from "@anchor-lang/core";
import {
  prependPlaceholderComputeBudgetIxs,
  WALLET_SIGNED,
} from "@helium/spl-utils";
import {
  Connection,
  Keypair,
  PACKET_DATA_SIZE,
  PublicKey,
  SystemProgram,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";
import BN from "bn.js";
import { expect } from "chai";
import { readFileSync } from "fs";
import { before, describe, it } from "mocha";
import { resolve } from "path";
import { toSixColumnCron } from "../../src/lib/utils/misc";
import {
  miniFanoutCreateFeeBudgetLamports,
  miniFanoutCreatePath,
  miniFanoutCreateTransactions,
  miniFanoutMatchesRequest,
} from "../../src/server/api/routers/reward-contract/procedures/helpers/mini-fanout-create";

/**
 * Type-only, so naming the module here does not import it: it reads a
 * validated env at load, which only exists once `before` has set one up.
 */
type BuildTransactionModule =
  typeof import("../../src/lib/utils/build-transaction");

/** The built IDLs, so the instructions carry their real encoding. */
const BUILT_IDLS = {
  miniFanout: resolve(__dirname, "../../../../target/idl/mini_fanout.json"),
  lazyDistributor: resolve(
    __dirname,
    "../../../../target/idl/lazy_distributor.json"
  ),
};

/** The most recipients the client schema lets one contract have. */
const MAX_RECIPIENTS = 6;
/**
 * Proof nodes that a mainnet hotspot sends past the canopy. Each extra node
 * adds 32 bytes to the second transaction.
 */
const PROOF_NODES = 3;
/** A schedule with a list in every column. The schema sets no length limit. */
const LONG_SCHEDULE = "15,45 0,6,12,18 1,15 1,4,7,10 1,2,3,4,5";
/** The devnet oracle host is the longer of the two. */
const PRE_TASK_URL = `https://hnt-rewards.oracle.test-helium.com/v1/tuktuk/asset/${Keypair.generate().publicKey.toBase58()}`;

describe("miniFanoutCreatePath", () => {
  const miniFanout = Keypair.generate().publicKey;

  it("creates when the fanout is not on chain", () => {
    expect(
      miniFanoutCreatePath({
        miniFanout,
        fanoutExists: false,
        destination: undefined,
      })
    ).to.eq("create");
  });

  it("resumes when the fanout is on chain and the hotspot has no recipient", () => {
    expect(
      miniFanoutCreatePath({
        miniFanout,
        fanoutExists: true,
        destination: undefined,
      })
    ).to.eq("resume");
  });

  it("resumes when the fanout is on chain and rewards go somewhere else", () => {
    expect(
      miniFanoutCreatePath({
        miniFanout,
        fanoutExists: true,
        destination: Keypair.generate().publicKey,
      })
    ).to.eq("resume");
  });

  it("reports the contract exists when rewards already go to the fanout", () => {
    expect(
      miniFanoutCreatePath({
        miniFanout,
        fanoutExists: true,
        destination: miniFanout,
      })
    ).to.eq("exists");
  });
});

describe("miniFanoutMatchesRequest", () => {
  const key = () => Keypair.generate().publicKey;
  const owner = key();
  const walletA = key();
  const walletB = key();
  const request = {
    owner,
    schedule: "0 30 9 * * *",
    shares: [
      { wallet: walletA, share: { fixed: { amount: new BN(5) } } },
      { wallet: walletB, share: { share: { amount: 100 } } },
    ],
  };
  // The decoded account holds equal values in new objects.
  const onChain = () => ({
    owner: new PublicKey(owner.toBytes()),
    schedule: "0 30 9 * * *",
    shares: [
      {
        wallet: new PublicKey(walletA.toBytes()),
        share: { fixed: { amount: new BN(5) } },
      },
      {
        wallet: new PublicKey(walletB.toBytes()),
        share: { share: { amount: 100 } },
      },
    ],
  });

  it("matches the fanout the request would create", () => {
    expect(miniFanoutMatchesRequest(onChain(), request)).to.be.true;
  });

  it("does not match a different share", () => {
    for (const shares of [
      [request.shares[0]],
      [
        { wallet: key(), share: request.shares[0].share },
        request.shares[1],
      ],
      [
        { wallet: walletA, share: { fixed: { amount: new BN(6) } } },
        request.shares[1],
      ],
      [
        { wallet: walletA, share: { share: { amount: 5 } } },
        request.shares[1],
      ],
      [...request.shares].reverse(),
    ]) {
      expect(miniFanoutMatchesRequest(onChain(), { ...request, shares })).to.be
        .false;
    }
  });

  it("does not match a different schedule", () => {
    expect(
      miniFanoutMatchesRequest(onChain(), {
        ...request,
        schedule: "0 30 10 * * *",
      })
    ).to.be.false;
  });

  it("does not match a different owner", () => {
    expect(miniFanoutMatchesRequest(onChain(), { ...request, owner: key() }))
      .to.be.false;
  });
});

describe("miniFanoutCreateFeeBudgetLamports", () => {
  const jitoTipLamports = 10_000;

  it("budgets one fee for each of the two transactions of a create", () => {
    expect(
      miniFanoutCreateFeeBudgetLamports({
        path: "create",
        cluster: "devnet",
        jitoTipLamports,
      })
    ).to.eq(100_000);
  });

  it("adds a tip transaction and its tip to a create on a Jito cluster", () => {
    expect(
      miniFanoutCreateFeeBudgetLamports({
        path: "create",
        cluster: "mainnet",
        jitoTipLamports,
      })
    ).to.eq(160_000);
  });

  it("budgets one fee and no tip for a resume", () => {
    for (const cluster of ["devnet", "mainnet"]) {
      expect(
        miniFanoutCreateFeeBudgetLamports({
          path: "resume",
          cluster,
          jitoTipLamports,
        })
      ).to.eq(50_000);
    }
  });
});

describe("miniFanoutCreateTransactions", () => {
  const key = () => Keypair.generate().publicKey;
  const signer = key();

  let wireSize: BuildTransactionModule["wireSize"];
  let transactionOverPacketLimit: BuildTransactionModule["transactionOverPacketLimit"];
  let initFanout: TransactionInstruction;
  let fundFanout: TransactionInstruction;
  let scheduleTask: TransactionInstruction;
  let recipientInit: TransactionInstruction;
  let setDestination: TransactionInstruction;

  before(async () => {
    // Every server variable the env schema requires without a default.
    process.env.PG_USER = "test";
    process.env.PG_NAME = "test";
    process.env.PG_HOST = "localhost";
    process.env.PG_PORT = "5432";
    process.env.JUPITER_API_KEY = "test";
    process.env.NO_PG = "true";
    ({ wireSize, transactionOverPacketLimit } =
      await import("../../src/lib/utils/build-transaction"));

    // No instruction below resolves an account, so nothing reaches the RPC.
    const provider = new AnchorProvider(
      new Connection("http://127.0.0.1:8899"),
      { publicKey: signer } as any,
      {}
    );
    const program = (idlPath: string) =>
      new Program<any>(JSON.parse(readFileSync(idlPath, "utf8")), provider);
    const miniFanoutProgram = program(BUILT_IDLS.miniFanout);
    const ldProgram = program(BUILT_IDLS.lazyDistributor);

    const asset = key();
    const miniFanout = key();
    const taskQueue = key();
    const queueAuthority = key();
    const recipient = key();
    const merkleTree = key();
    const compressionProgram = key();

    initFanout = await miniFanoutProgram.methods
      .initializeMiniFanoutV0({
        seed: asset.toBuffer(),
        // A fixed share is the larger of the two share encodings.
        shares: Array.from({ length: MAX_RECIPIENTS }, () => ({
          wallet: key(),
          share: { fixed: { amount: new BN(1) } },
        })),
        schedule: toSixColumnCron(LONG_SCHEDULE),
        preTask: { remoteV0: { url: PRE_TASK_URL, signer: key() } },
      })
      .accountsStrict({
        payer: signer,
        // A delegate that is not the signer adds one more key.
        owner: key(),
        namespace: signer,
        miniFanout,
        taskQueue,
        rentRefund: signer,
        mint: key(),
        tokenAccount: key(),
        queueAuthority,
        systemProgram: SystemProgram.programId,
        associatedTokenProgram: key(),
        tokenProgram: key(),
      })
      .instruction();
    fundFanout = SystemProgram.transfer({
      fromPubkey: signer,
      toPubkey: miniFanout,
      lamports: 1,
    });
    scheduleTask = await miniFanoutProgram.methods
      .scheduleTaskV0({ taskId: 0, preTaskId: 1 })
      .accountsStrict({
        payer: signer,
        miniFanout,
        nextTask: miniFanout,
        nextPreTask: miniFanout,
        queueAuthority,
        taskQueueAuthority: key(),
        taskQueue,
        task: key(),
        preTask: key(),
        tuktukProgram: key(),
        systemProgram: SystemProgram.programId,
      })
      .instruction();

    const proofArgs = {
      dataHash: Array(32).fill(1),
      creatorHash: Array(32).fill(1),
      root: Array(32).fill(1),
      index: 0,
    };
    const proof = Array.from({ length: PROOF_NODES }, () => ({
      pubkey: key(),
      isSigner: false,
      isWritable: false,
    }));
    recipientInit = await ldProgram.methods
      .initializeCompressionRecipientV0(proofArgs)
      .accountsStrict({
        payer: signer,
        lazyDistributor: key(),
        recipient,
        merkleTree,
        owner: signer,
        delegate: signer,
        compressionProgram,
        systemProgram: SystemProgram.programId,
      })
      .remainingAccounts(proof)
      .instruction();
    setDestination = await ldProgram.methods
      .updateCompressionDestinationV0(proofArgs)
      .accountsStrict({
        recipient,
        owner: signer,
        destination: miniFanout,
        merkleTree,
        compressionProgram,
      })
      .remainingAccounts(proof)
      .instruction();
  });

  it("sets up the fanout first and sends the rewards to it second", () => {
    expect(
      miniFanoutCreateTransactions({
        path: "create",
        initFanout,
        fundFanout,
        scheduleTask,
        recipientInit,
        setDestination,
      })
    ).to.deep.eq([
      [initFanout, fundFanout, scheduleTask],
      [recipientInit, setDestination],
    ]);
  });

  it("does not create a recipient the hotspot already has", () => {
    expect(
      miniFanoutCreateTransactions({
        path: "create",
        initFanout,
        fundFanout,
        scheduleTask,
        recipientInit: undefined,
        setDestination,
      })
    ).to.deep.eq([[initFanout, fundFanout, scheduleTask], [setDestination]]);
  });

  it("only sends the rewards to the fanout on a resume", () => {
    expect(
      miniFanoutCreateTransactions({
        path: "resume",
        recipientInit,
        setDestination,
      })
    ).to.deep.eq([[recipientInit, setDestination]]);
  });

  it("fits each transaction in a packet with the most recipients", () => {
    // No lookup table, so every size is an upper bound on what the API builds.
    const sizes = miniFanoutCreateTransactions({
      path: "create",
      initFanout,
      fundFanout,
      scheduleTask,
      recipientInit,
      setDestination,
    }).map((instructions) =>
      wireSize(
        new VersionedTransaction(
          new TransactionMessage({
            payerKey: signer,
            recentBlockhash: PublicKey.default.toBase58(),
            instructions: prependPlaceholderComputeBudgetIxs(instructions, {
              signing: WALLET_SIGNED,
            }),
          }).compileToV0Message()
        )
      )
    );

    expect(sizes).to.have.length(2);
    for (const size of sizes) expect(size).to.be.at.most(PACKET_DATA_SIZE);
  });

  describe("transactionOverPacketLimit", () => {
    const transactionOf = (accounts: number) =>
      new VersionedTransaction(
        new TransactionMessage({
          payerKey: signer,
          recentBlockhash: PublicKey.default.toBase58(),
          instructions: [
            new TransactionInstruction({
              programId: key(),
              keys: Array.from({ length: accounts }, () => ({
                pubkey: key(),
                isSigner: false,
                isWritable: false,
              })),
              data: Buffer.alloc(0),
            }),
          ],
        }).compileToV0Message()
      );

    it("finds none when every transaction fits", () => {
      expect(transactionOverPacketLimit([transactionOf(1), transactionOf(30)]))
        .to.be.undefined;
    });

    it("names the transaction that does not fit, and its size", () => {
      // 170 + 33 * 40 + 1 = 1491 bytes
      expect(
        transactionOverPacketLimit([transactionOf(1), transactionOf(40)])
      ).to.deep.eq({ index: 1, size: 1491 });
    });
  });
});
