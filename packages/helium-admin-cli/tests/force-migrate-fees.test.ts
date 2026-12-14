import { HNT_MINT, IOT_MINT } from "@helium/spl-utils";
import { Keypair } from "@solana/web3.js";
import { expect } from "chai";
import { Classification } from "../src/force-migrate/classify";
import {
  ASSUMPTIONS,
  ATA_SPACE,
  emptyTally,
  FeeInputs,
  FeeRun,
  feeTotals,
  linearRent,
  miniFanoutDistTaskSpace,
  miniFanoutPreTaskSpace,
  miniFanoutSpace,
  mintsToMove,
  walletCost,
} from "../src/force-migrate/fees";
import {
  DasAssetHolding,
  Lamports,
  preTaskUrl,
  SplitHolding,
  TokenHolding,
  WalletOverview,
} from "../src/force-migrate/overview";

const key = () => Keypair.generate().publicKey.toBase58();
const HNT = HNT_MINT.toBase58();
const IOT = IOT_MINT.toBase58();
const OLD_ATA = 2_039_280;

// 1,000 lamports per byte over a 1,000 lamport base: easy to read.
const rent = linearRent(1_000, 1_000 + 1_000 * ATA_SPACE);
const ATA = rent(ATA_SPACE);
const inputs: FeeInputs = { rent, crankRewardLamports: 7 };

const token = (
  mint: string,
  over: Partial<TokenHolding> = {}
): TokenHolding => ({
  address: key(),
  mint,
  program: "spl-token",
  amount: "100",
  decimals: 6,
  frozen: false,
  lamports: OLD_ATA as Lamports,
  associated: true,
  ...over,
});

const hotspot = (id = key()): DasAssetHolding => ({
  id,
  interface: "V1_NFT",
  compressed: true,
  frozen: false,
  name: null,
  collection: null,
  collectionName: null,
  hotspot: true,
});

const wallet = (over: Partial<WalletOverview> = {}): WalletOverview => ({
  lamports: 0 as Lamports,
  tokens: [],
  assets: [],
  positions: [],
  welcomePacks: [],
  splits: [],
  ...over,
});

const split = (
  owner: string,
  asset: string,
  over: Partial<SplitHolding> = {}
): SplitHolding => ({
  asset,
  fanout: key(),
  owner,
  rentRefund: key(),
  lamports: 5_000_000 as Lamports,
  tokenAccountLamports: OLD_ATA as Lamports,
  tokenAmount: "0",
  numShares: 2,
  scheduleLen: 10,
  preTaskUrl: null,
  ...over,
});

const classification = (
  status: Classification["status"] = "happy-path"
): Classification => ({
  status,
  usd: { sol: 0, happyPath: 0, other: 0, total: 0 },
  hotspots: 0,
  positions: 0,
  welcomePacks: 0,
  heliumNfts: 0,
  spamNfts: 0,
  signals: [],
  unpricedMints: [],
});

const moveAll = new Set([HNT, IOT]);

describe("walletCost", () => {
  it("gives the rent surplus only to the first wallet per email and mint", () => {
    const atas = new Set<string>();
    const first = walletCost(
      key(),
      wallet({ tokens: [token(HNT)] }),
      moveAll,
      atas,
      inputs
    );
    const second = walletCost(
      key(),
      wallet({ tokens: [token(HNT)] }),
      moveAll,
      atas,
      inputs
    );
    expect(first.rentCreated).to.equal(ATA);
    expect(first.rentRefunded).to.equal(OLD_ATA);
    expect(first.firstTokenGroups).to.equal(1);
    expect(second.rentCreated).to.equal(0);
    expect(second.rentRefunded).to.equal(0);
    expect(second.tokenGroups).to.equal(1);
  });

  it("moves only classic, associated, unfrozen, nonzero, listed tokens", () => {
    const t = walletCost(
      key(),
      wallet({
        tokens: [
          token(HNT, { frozen: true }),
          token(HNT, { associated: false }),
          token(IOT, { program: "token-2022" }),
          token(IOT, { amount: "0" }),
          token(key()),
        ],
      }),
      moveAll,
      new Set(),
      inputs
    );
    expect(t.tokenGroups).to.equal(0);
    expect(t.txs).to.equal(0);
  });

  it("funds the destination ATA of every position", () => {
    const mint = key();
    const t = walletCost(
      key(),
      wallet({
        tokens: [token(mint, { amount: "1" })],
        positions: [
          {
            position: key(),
            mint,
            registrar: key(),
            amountDepositedNative: "1",
          },
        ],
      }),
      new Set([mint]),
      new Set(),
      inputs
    );
    expect(t.tokenGroups).to.equal(0);
    expect(t.positions).to.equal(1);
    expect(t.rentCreated).to.equal(ATA);
    expect(t.rentRefunded).to.equal(OLD_ATA);
  });

  it("recreates a split at the fee payer's cost and carries a matching pre task", () => {
    const owner = key();
    const asset = key();
    const url = preTaskUrl(asset);
    const t = walletCost(
      owner,
      wallet({
        lamports: 10_000_000 as Lamports,
        assets: [hotspot(asset)],
        splits: [split(owner, asset, { preTaskUrl: url })],
      }),
      moveAll,
      new Set(),
      inputs
    );
    const len = Buffer.byteLength(url);
    expect(t.splits).to.equal(1);
    expect(t.splitFanoutRent).to.equal(
      rent(
        miniFanoutSpace({ numShares: 2, scheduleLen: 10, preTaskUrlLen: len })
      ) + ATA
    );
    expect(t.splitTaskRent).to.equal(
      rent(miniFanoutDistTaskSpace(2)) + rent(miniFanoutPreTaskSpace(len))
    );
    expect(t.splitFunding).to.equal(ASSUMPTIONS.fanoutFundingLamports);
    expect(t.splitCrankRewards).to.equal(14);
    expect(t.thirdPartyRefunds).to.equal(5_000_000 + OLD_ATA);
    expect(t.sourceTopUps).to.equal(0);
  });

  it("queues no pre task when the old one points elsewhere", () => {
    const owner = key();
    const asset = key();
    const t = walletCost(
      owner,
      wallet({
        lamports: 10_000_000 as Lamports,
        assets: [hotspot(asset)],
        splits: [split(owner, asset, { preTaskUrl: "https://elsewhere" })],
      }),
      moveAll,
      new Set(),
      inputs
    );
    expect(t.splitTaskRent).to.equal(rent(miniFanoutDistTaskSpace(2)));
    expect(t.splitCrankRewards).to.equal(7);
  });

  it("strands old rent and fanout HNT on the source and adds a second pass", () => {
    const owner = key();
    const asset = key();
    const t = walletCost(
      owner,
      wallet({
        lamports: 10_000_000 as Lamports,
        assets: [hotspot(asset)],
        splits: [split(owner, asset, { rentRefund: owner, tokenAmount: "5" })],
      }),
      moveAll,
      new Set(),
      inputs
    );
    expect(t.strandedOnSource).to.equal(5_000_000 + OLD_ATA);
    expect(t.secondPasses).to.equal(1);
  });

  it("skips a split the Magic wallet does not own", () => {
    const asset = key();
    const t = walletCost(
      key(),
      wallet({ assets: [hotspot(asset)], splits: [split(key(), asset)] }),
      moveAll,
      new Set(),
      inputs
    );
    expect(t.splitsNotOwned).to.equal(1);
    expect(t.splitFunding).to.equal(0);
    expect(t.txs).to.equal(0);
  });

  it("tops up a source that cannot pay the fanout-close HNT ATA", () => {
    const owner = key();
    const asset = key();
    const t = walletCost(
      owner,
      wallet({ assets: [hotspot(asset)], splits: [split(owner, asset)] }),
      moveAll,
      new Set(),
      inputs
    );
    expect(t.sourceTopUps).to.equal(1);
    expect(t.sourceTopUpLamports).to.equal(ATA + rent(0));
  });

  it("keeps a split's three transactions in one call", () => {
    const owner = key();
    const asset = key();
    const t = walletCost(
      owner,
      wallet({
        lamports: 10_000_000 as Lamports,
        tokens: [token(HNT), token(IOT)],
        assets: [hotspot(asset), hotspot()],
        splits: [split(owner, asset)],
      }),
      moveAll,
      new Set(),
      inputs
    );
    // 1 token tx (2 tokens + SOL) + 1 plain hotspot, then the split in its own call.
    expect(t.txs).to.equal(5);
    expect(t.calls).to.equal(2);
    expect(t.tippedCalls).to.equal(2);
  });
});

describe("mintsToMove", () => {
  it("adds legacy promo NFTs only when the scenario moves them", () => {
    const promo: DasAssetHolding = {
      ...hotspot(),
      hotspot: false,
      compressed: false,
      collection: "goosB1rE3VAPERQXC5AChjCsQrmYyga42M799xPMPT4",
    };
    const overview = wallet({ assets: [promo] });
    expect(
      mintsToMove(overview, classification(), { movePromoNfts: false }).has(
        promo.id
      )
    ).to.equal(false);
    expect(
      mintsToMove(overview, classification(), { movePromoNfts: true }).has(
        promo.id
      )
    ).to.equal(true);
  });
});

describe("feeTotals", () => {
  it("nets the rent surplus against what the fee payer spends", () => {
    const t = {
      ...emptyTally(),
      txs: 3,
      tippedCalls: 1,
      computeUnits: 1_000_000,
      rentCreated: ATA,
      rentRefunded: OLD_ATA,
      splitFunding: 10,
    };
    const f = feeTotals(t, 1_000);
    expect(f.signatures).to.equal(4 * 10_000);
    expect(f.priority).to.equal(1_000);
    expect(f.tips).to.equal(10_000);
    expect(f.rentSurplus).to.equal(OLD_ATA - ATA);
    expect(f.net).to.equal(40_000 + 1_000 + 10_000 + 10 - (OLD_ATA - ATA));
  });

  it("caps the priority price", () => {
    const t = { ...emptyTally(), computeUnits: 1_000_000 };
    expect(feeTotals(t, 1e12).priority).to.equal(
      ASSUMPTIONS.maxPriorityMicroLamports
    );
  });
});

describe("linearRent", () => {
  it("matches the runtime formula", () => {
    const perByte = 6_960;
    const r = linearRent(128 * perByte, (128 + ATA_SPACE) * perByte);
    expect(r(1000)).to.equal(1128 * perByte);
  });
});

describe("FeeRun", () => {
  it("skips already-migrated wallets and flags a partial run", () => {
    const run = new FeeRun(inputs);
    run.add(
      "a@x",
      key(),
      wallet({ tokens: [token(HNT)] }),
      classification("already-migrated")
    );
    const md = run.render({
      priority: { base: 1, stress: 2 },
      solUsd: 100,
      limited: true,
    });
    expect(md).to.contain("Partial run");
    expect(md).to.contain("0 wallets");
  });
});
