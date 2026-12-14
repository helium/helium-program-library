import {
  HELIUM_NFT_COLLECTIONS,
  HAPPY_PATH_MINTS,
  Classification,
} from "./classify";
import { HNT_MINT } from "@helium/spl-utils";
import { preTaskUrl, WalletOverview } from "./overview";

/**
 * Packing and compute assumptions. Iteration 5 calibrates them against real
 * migrate calls; fees.md prints them so a reader knows what they rest on.
 */
export const ASSUMPTIONS = {
  /** Signatures on every migrate transaction: fee payer and source. */
  signaturesPerTx: 2,
  lamportsPerSignature: 5_000,
  /** Transactions the endpoint packs into one call (mainnet maxPackedTxs). */
  maxTxsPerCall: 4,
  /** Jito tip a call with more than one transaction adds, in its own tx. */
  jitoTipLamports: 10_000,
  /** Token groups (create, transfer, close) per transaction. */
  tokenGroupsPerTx: 3,
  /** Position transfers per transaction. */
  positionsPerTx: 2,
  /** A hotspot transfer carries a proof: one per transaction. */
  hotspotsPerTx: 1,
  /** A welcome-pack hotspot: the pack close and the transfer each carry a proof. */
  txsPerWelcomePackHotspot: 2,
  /** A split hotspot: close, create and transfer groups, one bundle. */
  txsPerSplitHotspot: 3,
  /** Lamports the endpoint sends to every new fanout (FANOUT_FUNDING_AMOUNT). */
  fanoutFundingLamports: 10_000_000,
  /** The endpoint simulates and asks for this much more compute. */
  computeScaleUp: 1.1,
  /** Priority price cap in micro-lamports per CU (MAX_PRIO_FEE). */
  maxPriorityMicroLamports: 2_500_000,
} as const;

/**
 * Compute units per instruction. Medians from spl-utils computeUnitTable
 * where it has them; the rest are estimates.
 */
export const COMPUTE_UNITS = {
  computeBudget: 450,
  ataCreate: 25_000,
  tokenTransfer: 6_000,
  tokenClose: 3_000,
  systemTransfer: 300,
  memo: 2_000,
  transferPosition: 67_083,
  /** Bubblegum transfer with a proof. Not in the table: an estimate. */
  bubblegumTransfer: 50_000,
  closeWelcomePack: 123_949,
  closeMiniFanout: 47_983,
  initializeMiniFanout: 58_576,
  scheduleMiniFanoutTask: 160_736,
  updateCompressionDestination: 36_484,
} as const;

const DEFAULT_KEY = "11111111111111111111111111111111";

/** ATA size in bytes. */
export const ATA_SPACE = 165;

const TUKTUK_TASK_BASE_SPACE = 8 + 216 + 4 + 28 + 60;

/** Port of blockchain-api balance-validation miniFanoutSpace. */
export const miniFanoutSpace = ({
  numShares,
  scheduleLen,
  preTaskUrlLen,
}: {
  numShares: number;
  scheduleLen: number;
  preTaskUrlLen: number;
}) =>
  8 +
  8 * 32 +
  1 +
  (4 + scheduleLen) +
  1 +
  (4 + numShares * 89) +
  (4 + 32) +
  1 +
  (1 + 4 + preTaskUrlLen + 32) +
  8 +
  60;

/** Port of blockchain-api balance-validation miniFanoutDistTaskSpace. */
export const miniFanoutDistTaskSpace = (numShares: number) =>
  TUKTUK_TASK_BASE_SPACE +
  4 +
  (3 + 1) +
  (4 + (7 + numShares) * 32) +
  (4 + (1 + 4 + (6 + numShares) + 4 + 8));

/** Port of blockchain-api balance-validation miniFanoutPreTaskSpace. */
export const miniFanoutPreTaskSpace = (preTaskUrlLen: number) =>
  TUKTUK_TASK_BASE_SPACE + 4 + 32 + 4 + preTaskUrlLen;

/** Rent-exempt minimum by account size, read live once per run. */
export type Rent = (space: number) => number;

/**
 * Rent is linear in account size, so two live reads give every size. The
 * caller checks a third size against it.
 */
export const linearRent =
  (zero: number, ata: number): Rent =>
  (space) =>
    zero + Math.floor(((ata - zero) * space) / ATA_SPACE);

export type FeeInputs = {
  rent: Rent;
  /** task_queue.min_crank_reward: paid per queued task, spent when it runs. */
  crankRewardLamports: number;
};

/** Lamport flows for one wallet, or a sum of wallets. */
export type CostTally = {
  wallets: number;
  txs: number;
  calls: number;
  /** Calls with more than one transaction, so a Jito tip. */
  tippedCalls: number;
  /** Compute units over every migrate tx, before the priority price. */
  computeUnits: number;
  /** Rent the fee payer puts into new destination ATAs. */
  rentCreated: number;
  /** Source ATA rent the closes send back to the fee payer. */
  rentRefunded: number;
  tokenGroups: number;
  /** Token groups that create the destination ATA. */
  firstTokenGroups: number;
  positions: number;
  hotspots: number;
  welcomePackHotspots: number;
  splits: number;
  /** New fanout plus its HNT ATA: back to the fee payer on a later close. */
  splitFanoutRent: number;
  /** Lamports sent to new fanouts. Spent on future distribution tasks. */
  splitFunding: number;
  /** Task rent the fee payer queues; refunded when the task runs. */
  splitTaskRent: number;
  /** Crank rewards on queued tasks. Spent. */
  splitCrankRewards: number;
  /** Splits whose fanout the Magic wallet does not own: the close fails. */
  splitsNotOwned: number;
  /**
   * Wallets with a split that cannot pay the HNT ATA rent the fanout close
   * charges the source. The endpoint skips those hotspots; we would fund it.
   */
  sourceTopUps: number;
  sourceTopUpLamports: number;
  /** Lamports refunded to the Magic wallet mid-bundle: a second pass moves them. */
  strandedOnSource: number;
  /** Wallets that need a second pass. */
  secondPasses: number;
  /** Old fanout and welcome-pack rent that goes to a third party. */
  thirdPartyRefunds: number;
};

export const emptyTally = (): CostTally => ({
  wallets: 0,
  txs: 0,
  calls: 0,
  tippedCalls: 0,
  computeUnits: 0,
  rentCreated: 0,
  rentRefunded: 0,
  tokenGroups: 0,
  firstTokenGroups: 0,
  positions: 0,
  hotspots: 0,
  welcomePackHotspots: 0,
  splits: 0,
  splitFanoutRent: 0,
  splitFunding: 0,
  splitTaskRent: 0,
  splitCrankRewards: 0,
  splitsNotOwned: 0,
  sourceTopUps: 0,
  sourceTopUpLamports: 0,
  strandedOnSource: 0,
  secondPasses: 0,
  thirdPartyRefunds: 0,
});

export const addTally = (into: CostTally, from: CostTally): void => {
  for (const key of Object.keys(into) as (keyof CostTally)[]) {
    into[key] += from[key];
  }
};

export type Scenario = {
  /** Move unfrozen legacy Helium Mobile promo NFTs as SPL tokens. */
  movePromoNfts: boolean;
};

/**
 * The mints a force migration lists for a wallet: happy-path tokens, any
 * classic SPL token worth something, and promo NFTs when the scenario says.
 */
export const mintsToMove = (
  overview: WalletOverview,
  classification: Classification,
  { movePromoNfts }: Scenario
): Set<string> => {
  const mints = new Set(HAPPY_PATH_MINTS);
  for (const s of classification.signals) {
    if (s.kind === "token" && s.program === "spl-token") mints.add(s.mint);
  }
  if (movePromoNfts) {
    for (const a of overview.assets) {
      if (
        !a.compressed &&
        a.collection &&
        HELIUM_NFT_COLLECTIONS.has(a.collection)
      )
        mints.add(a.id);
    }
  }
  return mints;
};

/**
 * Packs transaction runs into calls of at most maxTxsPerCall. A split's
 * three transactions share a bundle, so a run never straddles two calls.
 */
const packCalls = (runs: number[]): number[] => {
  const calls: number[] = [];
  let current = 0;
  for (const run of runs) {
    for (let left = run; left > 0; ) {
      const atomic = run <= ASSUMPTIONS.maxTxsPerCall && left === run;
      const room = ASSUMPTIONS.maxTxsPerCall - current;
      if (room === 0 || (atomic && run > room)) {
        calls.push(current);
        current = 0;
        continue;
      }
      const take = Math.min(left, room);
      current += take;
      left -= take;
    }
  }
  if (current > 0) calls.push(current);
  return calls;
};

const txCompute = (instructionCu: number) =>
  Math.ceil(
    (COMPUTE_UNITS.computeBudget + instructionCu) * ASSUMPTIONS.computeScaleUp
  );

/**
 * What migrating one Magic wallet (`owner`) costs, mirroring the migrate
 * endpoint.
 *
 * `destinationAtas` holds the mints whose destination ATA already exists
 * for this email. Wallets of one email share a destination, so only the
 * first wallet per mint creates it and gets the source rent back; a later
 * close refunds the destination wallet. The function adds the mints it
 * creates.
 */
export const walletCost = (
  owner: string,
  overview: WalletOverview,
  moveMints: Set<string>,
  destinationAtas: Set<string>,
  { rent, crankRewardLamports }: FeeInputs
): CostTally => {
  const t = emptyTally();
  t.wallets = 1;
  const ataRent = rent(ATA_SPACE);
  const positionMints = new Set(overview.positions.map((p) => p.mint));
  const hnt = HNT_MINT.toBase58();

  // Tokens: classic SPL, the owner's ATA, unfrozen, nonzero.
  const tokens = overview.tokens.filter(
    (tk) =>
      tk.program === "spl-token" &&
      tk.associated &&
      !tk.frozen &&
      tk.amount !== "0" &&
      !positionMints.has(tk.mint) &&
      moveMints.has(tk.mint)
  );
  let tokenCu = 0;
  for (const tk of tokens) {
    t.tokenGroups++;
    tokenCu += COMPUTE_UNITS.tokenTransfer + COMPUTE_UNITS.tokenClose;
    if (!destinationAtas.has(tk.mint)) {
      destinationAtas.add(tk.mint);
      t.firstTokenGroups++;
      t.rentCreated += ataRent;
      t.rentRefunded += tk.lamports;
      tokenCu += COMPUTE_UNITS.ataCreate;
    }
  }
  const solMoves = overview.lamports > 0;
  if (solMoves) tokenCu += COMPUTE_UNITS.systemTransfer;
  const tokenTxs = Math.ceil(
    (tokens.length + (solMoves ? 1 : 0)) / ASSUMPTIONS.tokenGroupsPerTx
  );
  if (tokenTxs > 0) t.computeUnits += tokenTxs * txCompute(tokenCu / tokenTxs);

  // Positions: the fee payer funds the destination ATA, the close refunds it.
  const positionTokens = new Map(overview.tokens.map((tk) => [tk.mint, tk]));
  for (const p of overview.positions) {
    t.positions++;
    t.rentCreated += ataRent;
    t.rentRefunded += positionTokens.get(p.mint)?.lamports ?? 0;
  }
  const positionTxs = Math.ceil(t.positions / ASSUMPTIONS.positionsPerTx);
  if (positionTxs > 0)
    t.computeUnits +=
      positionTxs *
      txCompute((COMPUTE_UNITS.transferPosition * t.positions) / positionTxs);

  // Hotspots: plain, in a welcome pack, or behind a split.
  const splits = new Map(overview.splits.map((s) => [s.asset, s]));
  const packs = new Map(overview.welcomePacks.map((w) => [w.asset, w]));
  const hotspotAssets = [
    ...overview.assets.filter((a) => a.hotspot).map((a) => a.id),
    ...overview.welcomePacks.map((w) => w.asset),
  ];
  const splitRuns: number[] = [];
  let plainTxs = 0;
  for (const asset of hotspotAssets) {
    const pack = packs.get(asset);
    if (pack) {
      t.welcomePackHotspots++;
      const refund = pack.rentRefund === DEFAULT_KEY ? owner : pack.rentRefund;
      if (refund === owner) t.strandedOnSource += pack.lamports;
      else t.thirdPartyRefunds += pack.lamports;
    } else t.hotspots++;
    const split = splits.get(asset);
    if (!split) {
      if (pack) {
        plainTxs += ASSUMPTIONS.txsPerWelcomePackHotspot;
        t.computeUnits +=
          txCompute(COMPUTE_UNITS.closeWelcomePack) +
          txCompute(COMPUTE_UNITS.bubblegumTransfer);
      } else {
        plainTxs += 1;
        t.computeUnits += txCompute(COMPUTE_UNITS.bubblegumTransfer);
      }
      continue;
    }
    t.splits++;
    if (split.owner !== owner) {
      t.splitsNotOwned++;
      continue;
    }
    splitRuns.push(ASSUMPTIONS.txsPerSplitHotspot);
    const old = split.lamports + split.tokenAccountLamports;
    if (split.rentRefund === owner) t.strandedOnSource += old;
    else t.thirdPartyRefunds += old;
    const carriesPreTask = split.preTaskUrl === preTaskUrl(asset);
    const preTaskUrlLen = carriesPreTask
      ? Buffer.byteLength(split.preTaskUrl!)
      : 0;
    t.splitFanoutRent +=
      rent(
        miniFanoutSpace({
          numShares: split.numShares,
          scheduleLen: split.scheduleLen,
          preTaskUrlLen,
        })
      ) + ataRent;
    t.splitFunding += ASSUMPTIONS.fanoutFundingLamports;
    const tasks = carriesPreTask ? 2 : 1;
    t.splitTaskRent +=
      rent(miniFanoutDistTaskSpace(split.numShares)) +
      (carriesPreTask ? rent(miniFanoutPreTaskSpace(preTaskUrlLen)) : 0);
    t.splitCrankRewards += tasks * crankRewardLamports;
    t.computeUnits +=
      txCompute(
        COMPUTE_UNITS.closeMiniFanout +
          (pack ? COMPUTE_UNITS.closeWelcomePack : 0)
      ) +
      txCompute(
        COMPUTE_UNITS.initializeMiniFanout +
          COMPUTE_UNITS.systemTransfer +
          COMPUTE_UNITS.scheduleMiniFanoutTask +
          COMPUTE_UNITS.memo
      ) +
      txCompute(
        COMPUTE_UNITS.updateCompressionDestination +
          COMPUTE_UNITS.bubblegumTransfer
      );
  }

  // The fanout close does init_if_needed on the source HNT ATA, paid by the
  // source. It is missing, or this call closes it while moving HNT.
  const closesFanout = splitRuns.length > 0;
  if (closesFanout) {
    const hntAta = overview.tokens.find(
      (tk) => tk.associated && tk.mint === hnt
    );
    const needsAta = !hntAta || tokens.some((tk) => tk.mint === hnt);
    if (needsAta && overview.lamports < ataRent + rent(0)) {
      t.sourceTopUps++;
      t.sourceTopUpLamports += ataRent + rent(0) - overview.lamports;
    }
  }

  const runs = [
    tokenTxs,
    positionTxs,
    ...Array<number>(plainTxs).fill(1),
    ...splitRuns,
  ].filter((r) => r > 0);
  const calls = packCalls(runs);
  t.txs = calls.reduce((a, b) => a + b, 0);
  t.calls = calls.length;
  t.tippedCalls = calls.filter((c) => c > 1).length;

  const strandedHnt = overview.splits.some(
    (s) => s.owner === owner && s.tokenAmount !== "0"
  );
  if (t.strandedOnSource > 0 || strandedHnt) {
    t.secondPasses = 1;
    t.txs += 1;
    t.calls += 1;
    t.computeUnits += txCompute(
      COMPUTE_UNITS.systemTransfer +
        (strandedHnt
          ? COMPUTE_UNITS.tokenTransfer + COMPUTE_UNITS.tokenClose
          : 0)
    );
  }
  return t;
};

/** Priority prices for one run, in micro-lamports per CU. */
export type PriorityPrices = { base: number; stress: number };

export type FeeTotals = {
  signatures: number;
  priority: number;
  tips: number;
  /** rentRefunded - rentCreated: what the ATA close/create pairs leave us. */
  rentSurplus: number;
  /** Lamports the fee payer spends and never gets back. */
  net: number;
  /** Lamports the fee payer must hold at the peak, refunds not counted. */
  outlay: number;
};

/** Turns a tally into lamports at one priority price. */
export const feeTotals = (
  t: CostTally,
  microLamportsPerCu: number
): FeeTotals => {
  const price = Math.min(
    microLamportsPerCu,
    ASSUMPTIONS.maxPriorityMicroLamports
  );
  const tipTxs = t.tippedCalls;
  const signatures =
    (t.txs + tipTxs) *
    ASSUMPTIONS.signaturesPerTx *
    ASSUMPTIONS.lamportsPerSignature;
  const priority = Math.ceil((t.computeUnits * price) / 1e6);
  const tips = tipTxs * ASSUMPTIONS.jitoTipLamports;
  const rentSurplus = t.rentRefunded - t.rentCreated;
  const spent =
    signatures +
    priority +
    tips +
    t.splitFunding +
    t.splitCrankRewards +
    t.sourceTopUpLamports;
  return {
    signatures,
    priority,
    tips,
    rentSurplus,
    net: spent - rentSurplus,
    outlay: spent + t.rentCreated + t.splitFanoutRent + t.splitTaskRent,
  };
};

type CostStatus = "happy-path" | "edge-case";

type ScenarioRun = {
  scenario: Scenario;
  byStatus: Record<CostStatus, CostTally>;
  /** Destination ATAs per email, for the first-wallet rule. */
  destinationAtas: Map<string, Set<string>>;
};

const SCENARIOS: { name: string; scenario: Scenario }[] = [
  { name: "Promo NFTs stay", scenario: { movePromoNfts: false } },
  { name: "Promo NFTs move", scenario: { movePromoNfts: true } },
];

/**
 * Fee totals over a run. Wallets of one email must arrive in the order the
 * migration will take them; the first one per mint gets the rent surplus.
 */
export class FeeRun {
  private readonly runs: ScenarioRun[] = SCENARIOS.map(({ scenario }) => ({
    scenario,
    byStatus: { "happy-path": emptyTally(), "edge-case": emptyTally() },
    destinationAtas: new Map(),
  }));
  /** Old fanout and welcome-pack rent by the third party it goes to. */
  readonly thirdParties = new Map<string, number>();

  constructor(private readonly inputs: FeeInputs) {}

  add(
    email: string,
    owner: string,
    overview: WalletOverview,
    classification: Classification
  ): void {
    if (classification.status === "already-migrated") return;
    for (const run of this.runs) {
      let atas = run.destinationAtas.get(email);
      if (!atas) run.destinationAtas.set(email, (atas = new Set()));
      addTally(
        run.byStatus[classification.status],
        walletCost(
          owner,
          overview,
          mintsToMove(overview, classification, run.scenario),
          atas,
          this.inputs
        )
      );
    }
    const credit = (to: string, lamports: number) => {
      if (to === owner || to === DEFAULT_KEY) return;
      this.thirdParties.set(to, (this.thirdParties.get(to) ?? 0) + lamports);
    };
    for (const w of overview.welcomePacks) credit(w.rentRefund, w.lamports);
    for (const s of overview.splits)
      if (s.owner === owner)
        credit(s.rentRefund, s.lamports + s.tokenAccountLamports);
  }

  render(meta: {
    priority: PriorityPrices;
    solUsd: number;
    limited: boolean;
  }): string {
    const { rent, crankRewardLamports } = this.inputs;
    const sol = (l: number) => (l / 1e9).toFixed(4);
    const usd = (l: number) => `$${((l / 1e9) * meta.solUsd).toFixed(2)}`;
    const both = (l: number) => `${sol(l)} (${usd(l)})`;

    const scenarioSection = (name: string, run: ScenarioRun) => {
      const all = emptyTally();
      addTally(all, run.byStatus["happy-path"]);
      addTally(all, run.byStatus["edge-case"]);
      const block = (label: string, t: CostTally) => {
        const base = feeTotals(t, meta.priority.base);
        const stress = feeTotals(t, meta.priority.stress);
        const row = (k: string, b: number, s: number) =>
          `| ${k} | ${both(b)} | ${both(s)} |`;
        const same = (k: string, v: number) => row(k, v, v);
        return `#### ${label}

${t.wallets} wallets, ${t.calls} calls, ${t.txs} transactions, ${t.tippedCalls} Jito tips, ${t.secondPasses} second passes.

| Cost (SOL) | Base | Stress |
|---|---:|---:|
${row("Signatures", base.signatures, stress.signatures)}
${row("Priority fees", base.priority, stress.priority)}
${row("Jito tips", base.tips, stress.tips)}
${same("Split funding (spent on future tasks)", t.splitFunding)}
${same("Crank rewards (spent)", t.splitCrankRewards)}
${same("Source top-ups for the fanout-close HNT ATA", t.sourceTopUpLamports)}
${same("Rent surplus from ATA close/create (credit)", -base.rentSurplus)}
${row("**Net spend**", base.net, stress.net)}
${row("Peak outlay (before refunds)", base.outlay, stress.outlay)}

| Rent flow (SOL) | Amount |
|---|---:|
| Destination ATAs created (${t.firstTokenGroups} token, ${t.positions} position) | ${both(t.rentCreated)} |
| Source ATA rent refunded to the fee payer | ${both(t.rentRefunded)} |
| New fanouts and fanout ATAs (back on a later close) | ${both(t.splitFanoutRent)} |
| Queued task rent (back when the task runs) | ${both(t.splitTaskRent)} |
| Refunded to Magic wallets mid-bundle (user SOL, second pass) | ${both(t.strandedOnSource)} |
| Old fanout and pack rent to third parties | ${both(t.thirdPartyRefunds)} |

| Holding | Count |
|---|---:|
| Token groups (first per email and mint) | ${t.tokenGroups} (${t.firstTokenGroups}) |
| Positions | ${t.positions} |
| Hotspots in the wallet | ${t.hotspots} |
| Hotspots in welcome packs | ${t.welcomePackHotspots} |
| Split hotspots | ${t.splits} |
| Splits the Magic wallet does not own (close fails) | ${t.splitsNotOwned} |
| Wallets needing a source top-up | ${t.sourceTopUps} |
`;
      };
      return `## ${name}

${block("All migrated wallets", all)}
${block("Happy path only", run.byStatus["happy-path"])}
${block("Edge cases (Helium holdings only)", run.byStatus["edge-case"])}`;
    };

    const third = [...this.thirdParties.entries()]
      .sort(([, a], [, b]) => b - a)
      .slice(0, 10)
      .map(([k, l]) => `| ${k} | ${both(l)} |`);

    return `# Force migration fees

Generated: ${new Date().toISOString()}
${
  meta.limited
    ? "\n**Partial run (--limit).** The input is ordered, so these totals do not scale to the full file. Run without --limit for real totals.\n"
    : ""
}
## Inputs

| Input | Value |
|---|---:|
| Rent, empty account | ${rent(0)} lamports |
| Rent, ATA (165 bytes) | ${rent(ATA_SPACE)} lamports |
| Crank reward per task | ${crankRewardLamports} lamports |
| Priority price, base (Helius recommended) | ${meta.priority.base} µlamports/CU |
| Priority price, stress (Helius High) | ${meta.priority.stress} µlamports/CU |
| SOL price | $${meta.solUsd.toFixed(2)} |

Each World wallet is assumed new. Destinations are shared per email, so only
the first wallet per email and mint creates the destination ATA and gets the
source rent back. Later closes refund the destination wallet. Only happy-path
and edge-case wallets count; edge cases count their Helium holdings and
classic SPL tokens of value.

${SCENARIOS.map((s, i) => scenarioSection(s.name, this.runs[i])).join("\n")}
## Old rent to third parties (top 10)

${
  third.length
    ? `| Recipient | SOL |\n|---|---:|\n${third.join("\n")}\n`
    : "None.\n"
}
## Assumptions

Iteration 5 calibrates these against real migrate calls.

| Assumption | Value |
|---|---:|
${Object.entries(ASSUMPTIONS)
  .map(([k, v]) => `| ${k} | ${v} |`)
  .join("\n")}

| Compute units | Value |
|---|---:|
${Object.entries(COMPUTE_UNITS)
  .map(([k, v]) => `| ${k} | ${v} |`)
  .join("\n")}

Not counted: the loaded-accounts data size, Helius or Jito outages, failed
bundles that land again, and destination accounts that already exist.
`;
  }
}
