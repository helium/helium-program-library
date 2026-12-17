import {
  HAPPY_PATH_MINTS,
  HELIUM_NFT_COLLECTIONS,
  Classification,
  SOL_MINT,
} from "./classify";
import { HNT_MINT } from "@helium/spl-utils";
import {
  DasAssetHolding,
  Lamports,
  lamports,
  preTaskUrl,
  TokenHolding,
  WalletOverview,
} from "./overview";
import { PrivyResult } from "./privy";

/**
 * Packing and compute assumptions. `--calibrate` measures them against the
 * migrate endpoint; fees.md prints them so a reader knows what they rest on.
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
  /**
   * Plain hotspot transfers per transaction. The endpoint packs them by size
   * into v0 transactions (1232 bytes), and each transfer carries its own
   * proof. Calibration saw 3 on 2 wallets.
   */
  hotspotsPerTx: 3,
  /**
   * Welcome-pack hotspots per transaction. The pack close and the transfer
   * are one group, so they share a transaction; two proofs fill it.
   */
  welcomePackHotspotsPerTx: 1,
  /**
   * Hotspots per transaction when the endpoint first makes the source the
   * leaf delegate. The delegate change, the destination reset and the
   * transfer are one group, and each carries a proof. An estimate.
   */
  delegatedHotspotsPerTx: 1,
  /** A split hotspot: close, create and transfer groups, one bundle. */
  txsPerSplitHotspot: 3,
  /** Lamports the endpoint sends to every new fanout (FANOUT_FUNDING_AMOUNT). */
  fanoutFundingLamports: 10_000_000,
  /**
   * remove_entity_from_cron_v0 calls per teardown transaction. An estimate:
   * the endpoint packs them by size.
   */
  cronRemovalsPerTx: 8,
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
  /** Bubblegum delegate with a proof. Not in the table: an estimate. */
  bubblegumDelegate: 50_000,
  closeWelcomePack: 123_949,
  closeMiniFanout: 47_983,
  initializeMiniFanout: 58_576,
  scheduleMiniFanoutTask: 160_736,
  updateCompressionDestination: 36_484,
  /** hpl-crons remove_entity_from_cron_v0. Not in the table: an estimate. */
  removeEntityFromCron: 20_000,
  /** hpl-crons close_entity_claim_cron_v0. Not in the table: an estimate. */
  closeEntityClaimCron: 40_000,
} as const;

const DEFAULT_KEY = "11111111111111111111111111111111";

/** ATA size in bytes. */
export const ATA_SPACE = 165;

/**
 * Token-2022 destination ATA size in bytes: the base account, the account
 * type byte and the TransferFeeAmount extension. An estimate.
 */
export const TOKEN_2022_ATA_SPACE = 182;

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
  /** Plain hotspots whose rewards go to the Magic wallet: reset in the move. */
  destinationResetsSelf: number;
  /** Plain hotspots whose rewards go to another wallet: kept as is. */
  destinationsKept: number;
  /** Crons with a claim by wallet, torn down in the migrate call. */
  cronsTornDown: number;
  /** Crons that claim only by hotspot: left running, they follow the hotspot. */
  cronsLeft: number;
  /** Cron transactions that claim by wallet: nothing after the move. */
  cronWalletClaims: number;
  /** Cron transactions that claim one hotspot: they follow the hotspot. */
  cronEntityClaims: number;
  /** Teardown rent. The endpoint sends it to the World wallet. */
  cronRefunds: Lamports;
  /** Rent of crons left running; a later close sends it to the Magic wallet. */
  cronRentLeft: Lamports;
  /** claim_payer SOL of torn-down crons: no instruction withdraws it. */
  claimPayerStranded: Lamports;
  /** claim_payer SOL with no cron: a cron closed before, the SOL stayed. */
  claimPayerOrphaned: Lamports;
  /** Delegation claim bots. They follow the position; left running. */
  delegationBots: number;
  /** Bot rent that a later close sends to the Magic wallet. */
  delegationBotRentOnSource: number;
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
  destinationResetsSelf: 0,
  destinationsKept: 0,
  cronsTornDown: 0,
  cronsLeft: 0,
  cronRentLeft: lamports(0),
  cronWalletClaims: 0,
  cronEntityClaims: 0,
  cronRefunds: lamports(0),
  claimPayerStranded: lamports(0),
  claimPayerOrphaned: lamports(0),
  delegationBots: 0,
  delegationBotRentOnSource: 0,
});

/** A sum of two counts is a count, and a sum of two Lamports is Lamports. */
export const addTally = (into: CostTally, from: CostTally): void => {
  const sums = into as Record<keyof CostTally, number>;
  for (const key of Object.keys(from) as (keyof CostTally)[])
    sums[key] += from[key];
};

/**
 * The mints a force migration lists for a wallet: happy-path tokens and any
 * token worth something, classic SPL or Token-2022. Promo and subscriber
 * NFTs stay.
 */
export const mintsToMove = (classification: Classification): Set<string> => {
  const mints = new Set(HAPPY_PATH_MINTS);
  for (const s of classification.signals) {
    if (s.kind === "token") mints.add(s.mint);
  }
  return mints;
};

/**
 * The token accounts a migrate call moves as tokens: classic SPL or
 * Token-2022, the owner's ATA, unfrozen, nonzero, not a position, not wrapped
 * SOL, and a listed mint. The endpoint keeps the first entry per mint and
 * moves SOL_MINT as native lamports, so a wrapped SOL entry would replace the
 * native amount: wrapped SOL moves with the SOL entry (wrappedSolAccount).
 */
export const movableTokens = (
  overview: WalletOverview,
  moveMints: ReadonlySet<string>
): TokenHolding[] => {
  const positionMints = new Set(overview.positions.map((p) => p.mint));
  return overview.tokens.filter(
    (tk) =>
      tk.associated &&
      !tk.frozen &&
      tk.amount !== "0" &&
      tk.mint !== SOL_MINT &&
      !positionMints.has(tk.mint) &&
      moveMints.has(tk.mint)
  );
};

/**
 * The wallet's wrapped SOL account. With a SOL entry, the endpoint closes it
 * to the source (unwraps it), so its lamports move as SOL.
 */
export const wrappedSolAccount = (
  overview: WalletOverview
): TokenHolding | undefined =>
  overview.tokens.find(
    (tk) =>
      tk.mint === SOL_MINT &&
      tk.program === "spl-token" &&
      tk.associated &&
      !tk.frozen
  );

/** The lamports a SOL entry can move: the native ones and the wrapped ones. */
export const movableSolLamports = (overview: WalletOverview): Lamports =>
  lamports(overview.lamports + (wrappedSolAccount(overview)?.lamports ?? 0));

/**
 * The MPL Core assets a migrate call moves: not a Helium asset, and not
 * frozen as DAS reads it. The endpoint has the last word: it skips an asset
 * that a plugin locks, with a warning.
 */
export const movableCoreAssets = (
  overview: WalletOverview
): DasAssetHolding[] =>
  overview.assets.filter(
    (a) =>
      a.interface === "MplCoreAsset" &&
      !a.hotspot &&
      !a.compressed &&
      !a.frozen &&
      !(a.collection && HELIUM_NFT_COLLECTIONS.has(a.collection))
  );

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
  inputs: FeeInputs
): CostTally =>
  walletPlan(owner, overview, moveMints, destinationAtas, inputs).tally;

/** The tally of one wallet, plus the shape of its migrate calls. */
export type WalletPlan = {
  tally: CostTally;
  /** Transactions per migrate call, tip not counted. No second pass. */
  migrateCalls: number[];
  /** Compute units of the second pass, part of tally.computeUnits. */
  secondPassComputeUnits: number;
};

/** walletCost, with the call shape the calibration compares. */
export const walletPlan = (
  owner: string,
  overview: WalletOverview,
  moveMints: Set<string>,
  destinationAtas: Set<string>,
  { rent, crankRewardLamports }: FeeInputs
): WalletPlan => {
  const t = emptyTally();
  t.wallets = 1;
  const ataRent = rent(ATA_SPACE);
  const token2022AtaRent = rent(TOKEN_2022_ATA_SPACE);
  const hnt = HNT_MINT.toBase58();

  const tokens = movableTokens(overview, moveMints);
  let tokenCu = 0;
  for (const tk of tokens) {
    t.tokenGroups++;
    tokenCu += COMPUTE_UNITS.tokenTransfer + COMPUTE_UNITS.tokenClose;
    if (!destinationAtas.has(tk.mint)) {
      destinationAtas.add(tk.mint);
      t.firstTokenGroups++;
      t.rentCreated += tk.program === "token-2022" ? token2022AtaRent : ataRent;
      t.rentRefunded += tk.lamports;
      tokenCu += COMPUTE_UNITS.ataCreate;
    }
  }
  // Automation: a cron with a claim by wallet gets nothing after the move.
  // The endpoint tears it down in the migrate call, after the transfers, and
  // sends its rent to the World wallet. A cron that claims only by hotspot
  // pays the destination or new owner, so it stays and keeps its claim_payer.
  const { cron, claimPayerLamports } = overview.automation;
  let teardownTxs = 0;
  if (cron) {
    t.cronWalletClaims += cron.claims.wallet;
    t.cronEntityClaims += cron.claims.entity;
  }
  if (!cron) {
    t.claimPayerOrphaned = lamports(t.claimPayerOrphaned + claimPayerLamports);
  } else if (cron.claims.wallet === 0) {
    t.cronsLeft++;
    t.cronRentLeft = lamports(t.cronRentLeft + cron.refundLamports);
  } else {
    t.claimPayerStranded = lamports(t.claimPayerStranded + claimPayerLamports);
  }
  if (cron && cron.claims.wallet > 0) {
    t.cronsTornDown++;
    t.cronRefunds = lamports(t.cronRefunds + cron.refundLamports);
    // One removal per live claim; the close goes with the last removal. The
    // transaction count is an estimate: the endpoint packs them by size.
    const live = cron.claims.wallet + cron.claims.entity + cron.claims.other;
    teardownTxs = Math.ceil(live / ASSUMPTIONS.cronRemovalsPerTx);
    for (let left = live; left > 0; left -= ASSUMPTIONS.cronRemovalsPerTx) {
      t.computeUnits += txCompute(
        COMPUTE_UNITS.removeEntityFromCron *
          Math.min(left, ASSUMPTIONS.cronRemovalsPerTx) +
          (left <= ASSUMPTIONS.cronRemovalsPerTx
            ? COMPUTE_UNITS.closeEntityClaimCron
            : 0)
      );
    }
  }
  for (const bot of overview.delegationBots) {
    t.delegationBots++;
    if (bot.rentRefund === owner) t.delegationBotRentOnSource += bot.lamports;
  }

  const solMoves = movableSolLamports(overview) > 0;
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
  const destinations = new Map(
    overview.rewardDestinations.map((d) => [d.asset, d])
  );
  // A hotspot in a welcome pack is not in the assets: the pack close makes
  // the source its leaf delegate.
  const leafDelegates = new Map(
    overview.assets.map((a) => [a.id, a.leafDelegate])
  );
  const splitRuns: number[] = [];
  let plainHotspots = 0;
  let packHotspots = 0;
  let delegatedHotspots = 0;
  for (const asset of hotspotAssets) {
    const pack = packs.get(asset);
    // The endpoint makes the source the leaf delegate before it sets the
    // rewards destination of a hotspot that another key is the delegate of.
    const delegated = (leafDelegates.get(asset) ?? owner) !== owner;
    if (pack) {
      t.welcomePackHotspots++;
      const refund = pack.rentRefund === DEFAULT_KEY ? owner : pack.rentRefund;
      if (refund === owner) t.strandedOnSource += pack.lamports;
      else t.thirdPartyRefunds += pack.lamports;
    } else t.hotspots++;
    const split = splits.get(asset);
    if (!split) {
      // A destination on the Magic wallet is reset in the transfer
      // transaction, so rewards go to the new owner. One on another wallet
      // was the user's choice and stays.
      const destination = destinations.get(asset);
      const reset = destination?.kind === "self";
      if (reset) t.destinationResetsSelf++;
      if (destination?.kind === "other") t.destinationsKept++;
      const transferCu =
        COMPUTE_UNITS.bubblegumTransfer +
        (reset ? COMPUTE_UNITS.updateCompressionDestination : 0);
      if (pack) {
        packHotspots++;
        t.computeUnits += txCompute(
          COMPUTE_UNITS.closeWelcomePack + transferCu
        );
      } else if (reset && delegated) {
        delegatedHotspots++;
        t.computeUnits += txCompute(
          COMPUTE_UNITS.bubblegumDelegate + transferCu
        );
      } else {
        plainHotspots++;
        t.computeUnits += txCompute(transferCu);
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
          scheduleLen: Buffer.byteLength(split.schedule),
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
        (delegated ? COMPUTE_UNITS.bubblegumDelegate : 0) +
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

  // Token, position, plain hotspot and teardown transactions fill a call one
  // by one. Only a split's transactions must share a bundle.
  const runs = [
    ...Array<number>(
      tokenTxs +
        positionTxs +
        Math.ceil(plainHotspots / ASSUMPTIONS.hotspotsPerTx) +
        Math.ceil(packHotspots / ASSUMPTIONS.welcomePackHotspotsPerTx) +
        Math.ceil(delegatedHotspots / ASSUMPTIONS.delegatedHotspotsPerTx)
    ).fill(1),
    ...splitRuns,
    ...Array<number>(teardownTxs).fill(1),
  ];
  const migrateCalls = packCalls(runs);
  t.txs = migrateCalls.reduce((a, b) => a + b, 0);
  t.calls = migrateCalls.length;
  t.tippedCalls = migrateCalls.filter((c) => c > 1).length;

  const strandedHnt = overview.splits.some(
    (s) => s.owner === owner && s.tokenAmount !== "0"
  );
  let secondPassComputeUnits = 0;
  if (t.strandedOnSource > 0 || strandedHnt) {
    t.secondPasses = 1;
    t.txs += 1;
    t.calls += 1;
    secondPassComputeUnits = txCompute(
      COMPUTE_UNITS.systemTransfer +
        (strandedHnt
          ? COMPUTE_UNITS.tokenTransfer + COMPUTE_UNITS.tokenClose
          : 0)
    );
    t.computeUnits += secondPassComputeUnits;
  }
  return { tally: t, migrateCalls, secondPassComputeUnits };
};

/** What the model says one deployed migrate run builds for a wallet. */
export type EndpointView = {
  /** Transactions per call, tip not counted. */
  calls: number[];
  txs: number;
  computeUnits: number;
};

/**
 * The model cut down to what the endpoint builds in its migrate calls: no
 * source top-up, no second pass, and a destination that has no ATAs yet.
 */
export const endpointView = (
  owner: string,
  overview: WalletOverview,
  moveMints: Set<string>,
  inputs: FeeInputs
): EndpointView => {
  const plan = walletPlan(owner, overview, moveMints, new Set(), inputs);
  return {
    calls: plan.migrateCalls,
    txs: plan.migrateCalls.reduce((a, b) => a + b, 0),
    computeUnits: plan.tally.computeUnits - plan.secondPassComputeUnits,
  };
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

type Run = {
  byStatus: Record<CostStatus, CostTally>;
  /** Destination ATAs per email, for the first-wallet rule. */
  destinationAtas: Map<string, Set<string>>;
};

/**
 * Fee totals over a run. Wallets of one email must arrive in the order the
 * migration will take them; the first one per mint gets the rent surplus.
 */
export class FeeRun {
  private readonly run: Run = {
    byStatus: { "happy-path": emptyTally(), "edge-case": emptyTally() },
    destinationAtas: new Map(),
  };
  /** Old fanout and welcome-pack rent by the third party it goes to. */
  readonly thirdParties = new Map<string, number>();
  /** Emails by Privy result. */
  readonly privy: Record<PrivyResult["kind"], number> = {
    existing: 0,
    "no-wallet": 0,
    new: 0,
    unknown: 0,
  };
  /** Emails with more than one Privy Solana wallet: the first one counts. */
  privyMultiWallet = 0;

  constructor(private readonly inputs: FeeInputs) {}

  /**
   * Records the World wallet of one email, before its Magic wallets. When it
   * exists, `atas` holds the mints of its associated token accounts: those
   * destination ATAs need no rent and refund no source ATA to us.
   */
  destination(email: string, result: PrivyResult, atas: string[]): void {
    this.privy[result.kind]++;
    if (result.kind === "existing" && result.solanaWallets > 1)
      this.privyMultiWallet++;
    this.run.destinationAtas.set(email, new Set(atas));
  }

  add(
    email: string,
    owner: string,
    overview: WalletOverview,
    classification: Classification
  ): void {
    if (
      classification.status === "already-migrated" ||
      classification.status === "manual"
    )
      return;
    const { run } = this;
    let atas = run.destinationAtas.get(email);
    if (!atas) run.destinationAtas.set(email, (atas = new Set()));
    addTally(
      run.byStatus[classification.status],
      walletCost(
        owner,
        overview,
        mintsToMove(classification),
        atas,
        this.inputs
      )
    );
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

    const totalsSection = (run: Run) => {
      const all = emptyTally();
      addTally(all, run.byStatus["happy-path"]);
      addTally(all, run.byStatus["edge-case"]);
      const block = (label: string, t: CostTally) => {
        const base = feeTotals(t, meta.priority.base);
        const stress = feeTotals(t, meta.priority.stress);
        const row = (k: string, b: number, s: number) =>
          `| ${k} | ${both(b)} | ${both(s)} |`;
        const same = (k: string, v: number) => row(k, v, v);
        return `### ${label}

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

| Rewards and automations | Count or SOL |
|---|---:|
| Hotspots paying the Magic wallet (destination reset) | ${t.destinationResetsSelf} |
| Hotspots paying another wallet (kept) | ${t.destinationsKept} |
| Crons with a claim by wallet (torn down) | ${t.cronsTornDown} |
| Crons that claim only by hotspot (left running) | ${t.cronsLeft} |
| Cron claims by wallet (claim nothing after the move) | ${t.cronWalletClaims} |
| Cron claims by hotspot (follow the hotspot) | ${t.cronEntityClaims} |
| Teardown rent to World wallets (user SOL) | ${both(t.cronRefunds)} |
| claim_payer SOL of torn-down crons (user SOL, no withdraw) | ${both(t.claimPayerStranded)} |
| claim_payer SOL with no cron (user SOL, stranded before the move) | ${both(t.claimPayerOrphaned)} |
| Rent of crons left running (a later close sends it to the Magic wallet) | ${both(t.cronRentLeft)} |
| Delegation claim bots (follow the position, left running) | ${t.delegationBots} |
| Bot rent a later close sends to a Magic wallet | ${both(t.delegationBotRentOnSource)} |
`;
      };
      return `## Totals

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

World wallets from Privy: ${this.privy.existing} exist (${
      this.privyMultiWallet
    } with more than one Solana wallet), ${
      this.privy["no-wallet"]
    } users have no Solana wallet, ${this.privy.new} have no user, ${
      this.privy.unknown
    } unknown. Only an existing World wallet's ATAs count as present; every
other destination is assumed new. Destinations are shared per email, so only
the first wallet per email and mint creates the destination ATA and gets the
source rent back. Later closes refund the destination wallet. Only happy-path
and edge-case wallets count; edge cases count their Helium holdings and
SPL Token and Token-2022 tokens of value. A Token-2022 destination ATA is
priced at 182 bytes, an estimate.

${totalsSection(this.run)}
## Old rent to third parties (top 10)

${
  third.length
    ? `| Recipient | SOL |\n|---|---:|\n${third.join("\n")}\n`
    : "None.\n"
}
## Assumptions

\`--calibrate\` measures these against the migrate endpoint.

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

Hotspot destinations: the migrate endpoint resets a split. A plain hotspot
that pays the Magic wallet gets an update_compression_destination in its
transfer transaction, so rewards go to the new owner. A destination on another
wallet was the user's choice and stays. A cron with a claim by wallet is torn
down in the migrate call, after the transfers, and its rent goes to the World
wallet. A cron that claims only by hotspot stays: a claim pays the hotspot's
destination or, with none, its owner, so it follows the move. Nothing is
recreated on the World wallet: the app prompts the user.

Not counted: the loaded-accounts data size, Helius or Jito outages, failed
bundles that land again, splits or destinations on hotspots the Magic wallet
does not own that pay it (finding them needs a full recipient scan; the
migration cannot change them), and recreating automations on the World wallet.
`;
  }
}
