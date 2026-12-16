import { type TransactionSigning } from "@helium/spl-utils";
import {
  PROGRAM_ID as BUBBLEGUM_PROGRAM_ID,
  delegateInstructionDiscriminator,
  transferInstructionDiscriminator,
} from "@metaplex-foundation/mpl-bubblegum";
import { Keypair, PublicKey, TransactionInstruction } from "@solana/web3.js";
import { expect } from "chai";
import { after, before, describe, it } from "mocha";

/**
 * Type-only, so naming the modules here does not import them: the planner
 * reads the server environment when it loads.
 */
type PlanModule =
  typeof import("../../src/server/api/routers/migration/procedures/helpers/plan-delegate-first-group");
type LeafModule =
  typeof import("../../src/server/api/routers/migration/procedures/helpers/bubblegum-leaf-instructions");

const key = () => Keypair.generate().publicKey;
const feePayer = key();
const source = key();
const destination = key();
const foreignDelegate = key();
const signing: TransactionSigning = {
  feePayer: "keypair",
  coSigners: ["wallet"],
};

const LAZY_DISTRIBUTOR_PROGRAM = key();
const bytes32 = () => Array.from({ length: 32 }, () => 7);
const discriminatorOf = (ix: TransactionInstruction) => [
  ...ix.data.subarray(0, 8),
];
const signs = (ix: TransactionInstruction, signer: PublicKey) =>
  ix.keys.some((k) => k.pubkey.equals(signer) && k.isSigner);

// Every server variable the env schema requires without a default.
const SERVER_ENV = {
  PG_USER: "test",
  PG_NAME: "test",
  PG_HOST: "localhost",
  PG_PORT: "5432",
  JUPITER_API_KEY: "test",
  NO_PG: "true",
};

describe("planDelegateFirstGroup", () => {
  let planDelegateFirstGroup: PlanModule["planDelegateFirstGroup"];
  let bubblegumLeafInstructions: LeafModule["bubblegumLeafInstructions"];

  let envBefore: [string, string | undefined][];

  before(async () => {
    envBefore = Object.keys(SERVER_ENV).map((name) => [
      name,
      process.env[name],
    ]);
    Object.assign(process.env, SERVER_ENV);
    ({ planDelegateFirstGroup } =
      await import("../../src/server/api/routers/migration/procedures/helpers/plan-delegate-first-group"));
    ({ bubblegumLeafInstructions } =
      await import("../../src/server/api/routers/migration/procedures/helpers/bubblegum-leaf-instructions"));
  });

  after(() => {
    for (const [name, value] of envBefore) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  /** A hotspot leaf whose proof needs `proofNodes` accounts in a transaction. */
  const planFor = (proofNodes: number) => {
    const merkleTree = key();
    const proofAccounts = Array.from({ length: proofNodes }, () => ({
      pubkey: key(),
      isSigner: false,
      isWritable: false,
    }));
    return planDelegateFirstGroup({
      leaf: bubblegumLeafInstructions({
        treeAuthority: key(),
        leafOwner: source,
        merkleTree,
        proofAccounts,
        args: {
          root: bytes32(),
          dataHash: bytes32(),
          creatorHash: bytes32(),
          index: 7,
        },
      }),
      leafDelegate: foreignDelegate,
      source,
      // The shape of the lazy distributor's updateCompressionDestinationV0
      destinationUpdate: new TransactionInstruction({
        programId: LAZY_DISTRIBUTOR_PROGRAM,
        keys: [
          { pubkey: key(), isSigner: false, isWritable: true },
          { pubkey: source, isSigner: true, isWritable: false },
          { pubkey: key(), isSigner: false, isWritable: false },
          { pubkey: merkleTree, isSigner: false, isWritable: false },
          ...proofAccounts,
        ],
        data: Buffer.alloc(108),
      }),
      newLeafOwner: destination,
      feePayer,
      addressLookupTables: [],
      signing,
    });
  };

  it("makes the source the leaf delegate, then updates the destination, then transfers with the source as leaf delegate", () => {
    const plan = planFor(3);

    if (plan.kind !== "emit") throw new Error(`Planned ${plan.kind}`);
    const [delegate, destinationUpdate, transfer] = plan.instructions;
    expect(plan.instructions).to.have.length(3);

    expect(delegate.programId.equals(BUBBLEGUM_PROGRAM_ID)).to.equal(true);
    expect(discriminatorOf(delegate)).to.deep.equal(
      delegateInstructionDiscriminator
    );
    // treeAuthority, leafOwner, previousLeafDelegate, newLeafDelegate
    expect(delegate.keys[1].pubkey.equals(source)).to.equal(true);
    expect(delegate.keys[2].pubkey.equals(foreignDelegate)).to.equal(true);
    expect(delegate.keys[3].pubkey.equals(source)).to.equal(true);
    expect(signs(delegate, source)).to.equal(true);

    expect(
      destinationUpdate.programId.equals(LAZY_DISTRIBUTOR_PROGRAM)
    ).to.equal(true);

    expect(transfer.programId.equals(BUBBLEGUM_PROGRAM_ID)).to.equal(true);
    expect(discriminatorOf(transfer)).to.deep.equal(
      transferInstructionDiscriminator
    );
    // treeAuthority, leafOwner, leafDelegate, newLeafOwner
    expect(transfer.keys[1].pubkey.equals(source)).to.equal(true);
    expect(transfer.keys[2].pubkey.equals(source)).to.equal(true);
    expect(transfer.keys[3].pubkey.equals(destination)).to.equal(true);
    expect(signs(transfer, source)).to.equal(true);
  });

  it("leaves the hotspot for manual migration when the group does not fit one transaction", () => {
    // 2 signatures and about 30 keys: over the 1 232-byte packet limit
    const plan = planFor(20);

    if (plan.kind !== "manual") throw new Error(`Planned ${plan.kind}`);
    expect(plan.reason).to.equal(
      `${foreignDelegate.toBase58()} is the leaf delegate, not the source wallet. The delegate change, the rewards destination change and the transfer do not fit in one transaction.`
    );
  });

  it("emits the group at the largest proof that fits, and not one node more", () => {
    const proofsThatFit = Array.from({ length: 30 }, (_, n) => n).filter(
      (proofNodes) => planFor(proofNodes).kind === "emit"
    );

    // The group is 1 005 bytes with no proof node. Each node adds 35 bytes:
    // its key, and one index in each of the three instructions. 6 nodes are
    // 1 215 bytes and 7 nodes are 1 250 bytes. The packet limit is 1 232.
    expect(proofsThatFit).to.deep.equal([0, 1, 2, 3, 4, 5, 6]);
  });
});
