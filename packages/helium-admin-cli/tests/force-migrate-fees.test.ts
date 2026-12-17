import { HNT_MINT, IOT_MINT } from "@helium/spl-utils";
import { Keypair } from "@solana/web3.js";
import { expect } from "chai";
import { Classification } from "../src/force-migrate/classify";
import {
  addTally,
  ASSUMPTIONS,
  ATA_SPACE,
  TOKEN_2022_ATA_SPACE,
  emptyTally,
  FeeInputs,
  FeeRun,
  COMPUTE_UNITS,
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
  EntityCronHolding,
  lamports,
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
  lamports: lamports(OLD_ATA),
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
  leafDelegate: null,
});

const wallet = (over: Partial<WalletOverview> = {}): WalletOverview => ({
  lamports: lamports(0),
  tokens: [],
  assets: [],
  positions: [],
  welcomePacks: [],
  splits: [],
  rewardDestinations: [],
  automation: { cron: null, claimPayerLamports: lamports(0) },
  delegationBots: [],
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
  lamports: lamports(5_000_000),
  tokenAccountLamports: lamports(OLD_ATA),
  tokenAmount: "0",
  numShares: 2,
  shares: [],
  schedule: "0 30 * * *",
  preTaskUrl: null,
  preTaskSigner: null,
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
  destinationsSelf: 0,
  destinationsOther: 0,
  walletCron: false,
  claimPayerStranded: lamports(0),
  claimPayerOrphaned: lamports(0),
  delegationBots: 0,
  signals: [],
  unpricedMints: [],
});

const moveAll = new Set([HNT, IOT]);

const cron = (over: Partial<EntityCronHolding> = {}): EntityCronHolding => ({
  cronJob: key(),
  removedFromQueue: false,
  schedule: "0 0 * * * *",
  claims: { wallet: 9, entity: 0, other: 0 },
  refundLamports: lamports(3_000_000),
  ...over,
});

describe("walletCost", () => {
  it("packs plain hotspots three to a transaction", () => {
    const owner = key();
    const one = walletCost(
      owner,
      wallet({ assets: [hotspot(key())] }),
      moveAll,
      new Set(),
      inputs
    );
    const four = walletCost(
      owner,
      wallet({ assets: [key(), key(), key(), key()].map(hotspot) }),
      moveAll,
      new Set(),
      inputs
    );
    expect(four.txs).to.equal(one.txs + 1);
  });

  it("resets only a destination on the Magic wallet", () => {
    const owner = key();
    const [a, b, c] = [key(), key(), key()];
    const plain = walletCost(
      owner,
      wallet({ assets: [hotspot(a)] }),
      moveAll,
      new Set(),
      inputs
    );
    const t = walletCost(
      owner,
      wallet({
        assets: [hotspot(a), hotspot(b), hotspot(c)],
        rewardDestinations: [
          { asset: a, destination: owner, kind: "self" },
          { asset: b, destination: key(), kind: "other" },
        ],
      }),
      moveAll,
      new Set(),
      inputs
    );
    expect(t.destinationResetsSelf).to.equal(1);
    expect(t.destinationsKept).to.equal(1);
    // Three plain hotspots share one transaction.
    expect(t.txs).to.equal(plain.txs);
    const resetTx = Math.ceil(
      (COMPUTE_UNITS.computeBudget +
        COMPUTE_UNITS.bubblegumTransfer +
        COMPUTE_UNITS.updateCompressionDestination) *
        ASSUMPTIONS.computeScaleUp
    );
    expect(t.computeUnits).to.equal(resetTx + 2 * plain.computeUnits);
  });

  it("adds the delegate change for a self destination under another leaf delegate", () => {
    const owner = key();
    const [a, b] = [key(), key()];
    const cost = (assets: DasAssetHolding[], kind: "self" | "other" = "self") =>
      walletCost(
        owner,
        wallet({
          assets,
          rewardDestinations: assets.map(({ id }) => ({
            asset: id,
            destination: kind === "self" ? owner : key(),
            kind,
          })),
        }),
        moveAll,
        new Set(),
        inputs
      );
    const delegated = (id: string, leafDelegate = key()) => ({
      ...hotspot(id),
      leafDelegate,
    });
    const reset = cost([hotspot(a)]);
    const t = cost([delegated(a)]);
    expect(t.txs).to.equal(1);
    expect(t.computeUnits).to.equal(
      Math.ceil(
        (COMPUTE_UNITS.computeBudget +
          COMPUTE_UNITS.bubblegumDelegate +
          COMPUTE_UNITS.updateCompressionDestination +
          COMPUTE_UNITS.bubblegumTransfer) *
          ASSUMPTIONS.computeScaleUp
      )
    );
    // The delegate change, the reset and the transfer fill a transaction.
    expect(cost([hotspot(a), delegated(b)]).txs).to.equal(2);
    expect(cost([delegated(a), delegated(b)]).txs).to.equal(2);
    // The source as the leaf delegate, or a destination that stays: no
    // delegate change.
    expect(cost([delegated(a, owner)])).to.deep.equal(reset);
    expect(cost([delegated(a)], "other")).to.deep.equal(
      cost([hotspot(a)], "other")
    );
  });

  it("tears a cron down in the migrate call, after the transfers", () => {
    const owner = key();
    const t = walletCost(
      owner,
      wallet({
        lamports: lamports(1_000_000),
        automation: { cron: cron(), claimPayerLamports: lamports(40_000) },
      }),
      moveAll,
      new Set(),
      inputs
    );
    expect(t.cronsTornDown).to.equal(1);
    expect(t.cronsLeft).to.equal(0);
    expect(t.cronWalletClaims).to.equal(9);
    expect(t.cronRefunds).to.equal(3_000_000);
    expect(t.claimPayerStranded).to.equal(40_000);
    // The SOL move, then 9 removals at 8 per tx with the close in the last
    // one: 3 txs in one call.
    expect(t.calls).to.equal(1);
    expect(t.txs).to.equal(3);
    expect(t.tippedCalls).to.equal(1);
    expect(t.secondPasses).to.equal(0);
    expect(t.strandedOnSource).to.equal(0);
  });

  it("moves no SOL for a cron's rent: it goes to the destination", () => {
    const t = walletCost(
      key(),
      wallet({
        automation: { cron: cron(), claimPayerLamports: lamports(0) },
      }),
      moveAll,
      new Set(),
      inputs
    );
    // No SOL in the wallet: the two teardown transactions are the whole call.
    expect(t.calls).to.equal(1);
    expect(t.txs).to.equal(2);
    const tx = (instructions: number) =>
      Math.ceil(
        (COMPUTE_UNITS.computeBudget + instructions) *
          ASSUMPTIONS.computeScaleUp
      );
    expect(t.computeUnits).to.equal(
      tx(8 * COMPUTE_UNITS.removeEntityFromCron) +
        tx(
          COMPUTE_UNITS.removeEntityFromCron +
            COMPUTE_UNITS.closeEntityClaimCron
        )
    );
  });

  it("leaves a cron that claims only by hotspot running", () => {
    const owner = key();
    const t = walletCost(
      owner,
      wallet({
        automation: {
          cron: cron({ claims: { wallet: 0, entity: 4, other: 0 } }),
          claimPayerLamports: lamports(40_000),
        },
      }),
      moveAll,
      new Set(),
      inputs
    );
    expect(t.cronsTornDown).to.equal(0);
    expect(t.cronsLeft).to.equal(1);
    expect(t.cronEntityClaims).to.equal(4);
    expect(t.cronRefunds).to.equal(0);
    expect(t.cronRentLeft).to.equal(3_000_000);
    expect(t.claimPayerStranded).to.equal(0);
    expect(t.txs).to.equal(0);
  });

  it("keeps claim_payer SOL with no cron apart from torn-down crons", () => {
    const owner = key();
    const t = walletCost(
      owner,
      wallet({
        automation: { cron: null, claimPayerLamports: lamports(40_000) },
      }),
      moveAll,
      new Set(),
      inputs
    );
    expect(t.cronsTornDown).to.equal(0);
    expect(t.claimPayerStranded).to.equal(0);
    expect(t.claimPayerOrphaned).to.equal(40_000);
  });

  it("leaves delegation bots running and notes rent bound for the source", () => {
    const owner = key();
    const t = walletCost(
      owner,
      wallet({
        delegationBots: [
          {
            position: key(),
            bot: key(),
            rentRefund: owner,
            lamports: lamports(9),
          },
          {
            position: key(),
            bot: key(),
            rentRefund: key(),
            lamports: lamports(5),
          },
        ],
      }),
      moveAll,
      new Set(),
      inputs
    );
    expect(t.delegationBots).to.equal(2);
    expect(t.delegationBotRentOnSource).to.equal(9);
    expect(t.txs).to.equal(0);
  });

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

  it("moves a Token-2022 token account as a classic one", () => {
    const t = walletCost(
      key(),
      wallet({ tokens: [token(IOT, { program: "token-2022" })] }),
      moveAll,
      new Set(),
      inputs
    );
    expect(t.tokenGroups).to.equal(1);
    expect(t.rentCreated).to.equal(rent(TOKEN_2022_ATA_SPACE));
  });

  it("moves only associated, unfrozen, nonzero, listed tokens", () => {
    const t = walletCost(
      key(),
      wallet({
        tokens: [
          token(HNT, { frozen: true }),
          token(HNT, { associated: false }),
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
        lamports: lamports(10_000_000),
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
        lamports: lamports(10_000_000),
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
        lamports: lamports(10_000_000),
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

  it("adds the delegate change to the last transaction of a split", () => {
    const owner = key();
    const asset = key();
    const cost = (leafDelegate: string | null) =>
      walletCost(
        owner,
        wallet({
          lamports: lamports(10_000_000),
          assets: [{ ...hotspot(asset), leafDelegate }],
          splits: [split(owner, asset)],
        }),
        moveAll,
        new Set(),
        inputs
      );
    const plain = cost(null);
    const t = cost(key());
    const lastTx = (extra: number) =>
      Math.ceil(
        (COMPUTE_UNITS.computeBudget +
          COMPUTE_UNITS.updateCompressionDestination +
          COMPUTE_UNITS.bubblegumTransfer +
          extra) *
          ASSUMPTIONS.computeScaleUp
      );
    expect(t.computeUnits - plain.computeUnits).to.equal(
      lastTx(COMPUTE_UNITS.bubblegumDelegate) - lastTx(0)
    );
    expect({ ...t, computeUnits: 0 }).to.deep.equal({
      ...plain,
      computeUnits: 0,
    });
    expect(cost(owner)).to.deep.equal(plain);
  });

  it("keeps a split's three transactions in one call", () => {
    const owner = key();
    const asset = key();
    const t = walletCost(
      owner,
      wallet({
        lamports: lamports(10_000_000),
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

describe("addTally", () => {
  it("adds every count, the stranded claim_payer SOL too", () => {
    const into = {
      ...emptyTally(),
      txs: 1,
      claimPayerStranded: lamports(5),
    };
    addTally(into, {
      ...emptyTally(),
      txs: 2,
      claimPayerStranded: lamports(7),
    });
    expect(into.txs).to.equal(3);
    expect(into.claimPayerStranded).to.equal(12);
    expect({ ...into, txs: 0, claimPayerStranded: 0 }).to.deep.equal(
      emptyTally()
    );
  });
});

describe("mintsToMove", () => {
  it("lists happy-path mints and valued tokens only", () => {
    const mints = mintsToMove(classification());
    expect(mints.has(HNT_MINT.toBase58())).to.equal(true);
    expect(mints.has("goosB1rE3VAPERQXC5AChjCsQrmYyga42M799xPMPT4")).to.equal(
      false
    );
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

  it("needs no ATA rent where the World wallet already has the ATA", () => {
    const md = (atas: string[]) => {
      const run = new FeeRun(inputs);
      run.destination(
        "a@x",
        { kind: "existing", wallet: key(), solanaWallets: 2 },
        atas
      );
      run.add("a@x", key(), wallet({ tokens: [token(HNT)] }), classification());
      return run.render({
        priority: { base: 1, stress: 2 },
        solUsd: 100,
        limited: false,
      });
    };
    expect(md([HNT])).to.contain("Destination ATAs created (0 token");
    expect(md([])).to.contain("Destination ATAs created (1 token");
    expect(md([HNT])).to.contain(
      "1 exist (1 with more than one Solana wallet)"
    );
  });
});

describe("FeeRun wording", () => {
  it("points at --calibrate for the unmeasured costs", () => {
    const run = new FeeRun(inputs);
    run.add("a@x", key(), wallet({ tokens: [token(HNT)] }), classification());
    const md = run.render({
      priority: { base: 1, stress: 2 },
      solUsd: 100,
      limited: false,
    });
    expect(md).to.contain("`--calibrate` measures");
    expect(md).not.to.contain("Iteration 5");
  });

  it("says the endpoint tears a cron down and pays its rent to the World wallet", () => {
    const run = new FeeRun(inputs);
    run.add(
      "a@x",
      key(),
      wallet({
        automation: { cron: cron(), claimPayerLamports: lamports(0) },
      }),
      classification()
    );
    const md = run.render({
      priority: { base: 1, stress: 2 },
      solUsd: 100,
      limited: false,
    });
    expect(md).to.contain(
      "| Teardown rent to World wallets (user SOL) | 0.003"
    );
    expect(md).to.match(/torn\s+down in the migrate call/);
    expect(md).not.to.match(/before the\s+migrate call/);
    expect(md).not.to.contain("back to Magic wallets (user SOL, moved)");
  });
});
