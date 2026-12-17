import { AccountInfo, Keypair, PublicKey } from "@solana/web3.js";
import { expect } from "chai";
import { describe, it } from "mocha";
import {
  MPL_CORE_PROGRAM_ID,
  planCoreAssetTransfer,
} from "../../src/server/api/routers/migration/procedures/helpers/core-asset-transfer";

const CORE = "CoREENxT6tW1HoK8ypY1SxRMZTcVPm7R94rH4PZNhX7d";

// A mainnet asset of the Wingnauts collection, as it is on chain.
const ASSET = new PublicKey("JE8VQqZBdz1527wRpGRbYDGXWby51Jc1CFaxwUhRrNcF");
const ASSET_OWNER = new PublicKey(
  "7yJDBhFmMN5BTfdG4wnDfvJTDzprypXWnCDf7P5chXyS"
);
const COLLECTION = "8Rkh8zZDprVkt652krE5C2iJUCxarEU49WZbwZj1YtEM";
const ASSET_DATA = Buffer.from(
  "0167921b3a7529924e9b75a62ba6125d4cd86b21de324b41909396766b231e7771026e5926904afe4c98ee860a5cd2c0160430b0bbcc8440338c9e421c8f5539bd4a0e00000057696e676e6175742023343930354500000068747470733a2f2f676174657761792e697279732e78797a2f325163755865646b6d4d3956376448503444775a454b617755547468456a5045786e75396b6f7351693476670003d00000000000000000f40101000000ea994d431d0f35930a340db492f0b21edb4c4607a844620b33d5aea3967bba15640004010000000002a70000000000000000000000",
  "hex"
);
// The Wingnauts collection account: a Core account, but not an asset.
const COLLECTION_DATA = Buffer.from(
  "05d13ccfae90ea2c4eca1cc57b89c6d90574d5b472c4e34169acaf4a9c81970a430f00000057696e676e617574732045726120494400000068747470733a2f2f676174657761792e697279732e78797a2f464a346d335061374b38556d44754c387268534a45463335507945466d784739464254616373664a616a73db0c0000da0c000003b60000000000000000f40101000000ea994d431d0f35930a340db492f0b21edb4c4607a844620b33d5aea3967bba156400040100000000028d0000000000000000000000",
  "hex"
);

const feePayer = Keypair.generate().publicKey;
const destination = Keypair.generate().publicKey;

const account = (
  data: Buffer,
  owner = MPL_CORE_PROGRAM_ID
): AccountInfo<Buffer> => ({
  owner,
  data,
  lamports: 3_000_000,
  executable: false,
});

/** The asset data with another update authority: no collection. */
const withoutCollection = (tag: 0 | 1) =>
  Buffer.concat([
    ASSET_DATA.subarray(0, 33),
    Buffer.from([tag]),
    tag === 1 ? ASSET_DATA.subarray(34, 66) : Buffer.alloc(0),
    ASSET_DATA.subarray(66),
  ]);

const plan = (over: {
  account?: AccountInfo<Buffer> | null;
  source?: PublicKey;
  transferFails?: boolean;
}) =>
  planCoreAssetTransfer({
    asset: ASSET,
    account: over.account === undefined ? account(ASSET_DATA) : over.account,
    feePayer,
    source: over.source ?? ASSET_OWNER,
    destination,
    transferFails: async () => over.transferFails ?? false,
  });

const metas = (ix: {
  keys: { pubkey: PublicKey; isSigner: boolean; isWritable: boolean }[];
}) =>
  ix.keys.map(
    (key) =>
      `${key.pubkey.toBase58()}${key.isSigner ? " signer" : ""}${
        key.isWritable ? " writable" : ""
      }`
  );

describe("planCoreAssetTransfer", () => {
  it("transfers an asset of a collection to the destination, with the collection account", async () => {
    const { instruction, warning } = await plan({});

    expect(warning).to.eq(undefined);
    expect(instruction!.programId.toBase58()).to.eq(CORE);
    // TransferV1, without a compression proof.
    expect([...instruction!.data]).to.deep.eq([14, 0]);
    expect(metas(instruction!)).to.deep.eq([
      `${ASSET.toBase58()} writable`,
      COLLECTION,
      `${feePayer.toBase58()} signer writable`,
      `${ASSET_OWNER.toBase58()} signer`,
      destination.toBase58(),
      CORE,
      CORE,
    ]);
  });

  it("puts the program in the place of the collection when the asset has none", async () => {
    for (const tag of [0, 1] as const) {
      const { instruction } = await plan({
        account: account(withoutCollection(tag)),
      });

      expect(metas(instruction!)[1]).to.eq(CORE);
      expect(metas(instruction!)[4]).to.eq(destination.toBase58());
    }
  });

  it("skips an account that is not a Core asset", async () => {
    const notAssets = [
      null,
      account(COLLECTION_DATA),
      account(ASSET_DATA, Keypair.generate().publicKey),
      account(ASSET_DATA.subarray(0, 20)),
    ];

    for (const notAsset of notAssets) {
      const { instruction, warning } = await plan({ account: notAsset });
      expect(instruction).to.eq(null);
      expect(warning).to.eq(
        `Skipping asset ${ASSET.toBase58()}: not an MPL Core asset`
      );
    }
  });

  it("skips an asset the source does not own", async () => {
    const { instruction, warning } = await plan({
      source: Keypair.generate().publicKey,
    });

    expect(instruction).to.eq(null);
    expect(warning).to.eq(
      `Skipping asset ${ASSET.toBase58()}: the source wallet does not own it`
    );
  });

  it("skips an asset whose transfer fails, as a frozen or locked asset does", async () => {
    const { instruction, warning } = await plan({ transferFails: true });

    expect(instruction).to.eq(null);
    expect(warning).to.eq(
      `Skipping asset ${ASSET.toBase58()}: it is frozen or locked by a plugin and cannot be transferred`
    );
  });

  it("gives every skip a reason for the manual list", async () => {
    const skips = await Promise.all([
      plan({ account: null }),
      plan({ source: Keypair.generate().publicKey }),
      plan({ transferFails: true }),
    ]);

    for (const { instruction, manualReason } of skips) {
      expect(instruction).to.eq(null);
      expect(manualReason).to.be.a("string").and.not.eq("");
    }
  });
});
