import { DC_MINT, HNT_MINT, IOT_MINT, MOBILE_MINT } from "@helium/spl-utils";
import { NATIVE_MINT } from "@solana/spl-token";
import { LAMPORTS_PER_SOL } from "@solana/web3.js";
import { Prices } from "./prices";
import {
  HELIUM_MOBILE_SUBSCRIBER_COLLECTION,
  Lamports,
  lamports,
  TokenHolding,
  TokenProgram,
  WalletOverview,
} from "./overview";

export const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const SOL_MINT = NATIVE_MINT.toBase58();

/**
 * Fungible mints on the Helium happy path. Wrapped SOL is listed so it gets a
 * price. A migrate call unwraps it, so it moves as SOL.
 */
export const HAPPY_PATH_MINTS: ReadonlySet<string> = new Set([
  SOL_MINT,
  HNT_MINT.toBase58(),
  IOT_MINT.toBase58(),
  MOBILE_MINT.toBase58(),
  DC_MINT.toBase58(),
  USDC_MINT,
]);

/**
 * Helium Mobile promotional and subscriber NFT collections. They are dead:
 * the migration leaves them in the Magic wallet. They are Helium holdings, so
 * they do not make a wallet an edge case, and they alone do not stop a wallet
 * from counting as already migrated.
 */
export const HELIUM_NFT_COLLECTIONS: ReadonlySet<string> = new Set([
  "98i8SnYksYseMvTsK5ji3gkBYUZtzgJN1pSuAzuF4ep8", // Mobile Madness
  "goosB1rE3VAPERQXC5AChjCsQrmYyga42M799xPMPT4", // Helium Mobile
  "3gE6oipJ6AqtNkRRqF4iPUQR7aqHPi6cDAC167pJrPi1", // Helium Mobile Pixel Collection
  HELIUM_MOBILE_SUBSCRIBER_COLLECTION,
]);

/**
 * manual: set only by the dry run, for a wallet whose only work is holdings
 * the migrate endpoint leaves behind. The commit run lists it as manual.
 */
export type WalletStatus =
  | "already-migrated"
  | "happy-path"
  | "edge-case"
  | "manual";

export type EdgeCaseSignal =
  | { kind: "token"; mint: string; program: TokenProgram; usd: number }
  | {
      kind: "nft";
      id: string;
      interface: string;
      name: string | null;
      collection: string | null;
      collectionName: string | null;
    };

export type UsdBreakdown = {
  sol: number;
  /** Movable happy-path tokens. Frozen DC is not movable and has no price. */
  happyPath: number;
  /** Priced tokens off the happy path, at any value. */
  other: number;
  total: number;
};

export type Classification = {
  status: WalletStatus;
  usd: UsdBreakdown;
  hotspots: number;
  positions: number;
  welcomePacks: number;
  /** NFTs from HELIUM_NFT_COLLECTIONS. */
  heliumNfts: number;
  /** Compressed NFTs that are not hotspots. Counted, never a signal. */
  spamNfts: number;
  /** Plain hotspots paying the Magic wallet itself. */
  destinationsSelf: number;
  /** Plain hotspots paying another wallet. Kept as is: the user chose it. */
  destinationsOther: number;
  /**
   * The wallet has a cron with a claim by wallet, queued or not. That claim
   * gets nothing after the move, so the migration tears the cron down.
   */
  walletCron: boolean;
  /**
   * Lamports in the claim_payer PDA of a wallet with walletCron. No
   * instruction withdraws them, so the teardown leaves them there. 0 with no
   * such cron.
   */
  claimPayerStranded: Lamports;
  /**
   * Lamports in the claim_payer PDA of a wallet with no cron: a cron closed
   * before, and the SOL stayed. 0 with a cron.
   */
  claimPayerOrphaned: Lamports;
  delegationBots: number;
  signals: EdgeCaseSignal[];
  /** Mints off the happy path that the wallet holds but that have no price. */
  unpricedMints: string[];
  /**
   * Mints off the happy path that are ignored: worth less than edgeUsd, or
   * without a price (the unpricedMints). Not a signal, not moved, not a
   * leftover.
   */
  dustMints: string[];
};

export type ClassifyOptions = {
  /** A holding below this USD value has no value. */
  minUsd: number;
  /**
   * An off-path token below this USD value is dust: it is ignored. Defaults
   * to minUsd.
   */
  edgeUsd?: number;
};

/** Worth something: above zero and at least minUsd. minUsd 0 means any value. */
export const ofValue = (usd: number, minUsd: number) =>
  usd > 0 && usd >= minUsd;

const tokenUsd = (t: TokenHolding, prices: Prices): number | undefined => {
  const price = prices.get(t.mint);
  return price && (Number(t.amount) / 10 ** t.decimals) * price.usd;
};

/** The mints a classification needs priced. */
export const mintsToPrice = (overview: WalletOverview): string[] => {
  const nonFungible = new Set([
    ...overview.assets.map((a) => a.id),
    ...overview.positions.map((p) => p.mint),
  ]);
  return [
    SOL_MINT,
    ...overview.tokens
      .filter((t) => t.amount !== "0" && !nonFungible.has(t.mint))
      .map((t) => t.mint),
  ];
};

/**
 * Sorts one Magic wallet into already migrated, happy path or edge case.
 *
 * Signals: a token off the happy path worth `minUsd` and `edgeUsd` or more,
 * and an uncompressed NFT that is neither a hotspot nor a voting position.
 * Compressed non-hotspot NFTs are airdrop spam in practice, so they are only
 * counted. A wallet is an edge case when it has a signal. A smaller or
 * unpriced token off the happy path is dust: it is ignored, and a wallet
 * that holds nothing else is already migrated.
 */
export const classifyWallet = (
  overview: WalletOverview,
  prices: Prices,
  { minUsd, edgeUsd = minUsd }: ClassifyOptions
): Classification => {
  const positionMints = new Set(overview.positions.map((p) => p.mint));
  const nftMints = new Set(overview.assets.map((a) => a.id));
  const solPrice = prices.get(SOL_MINT)?.usd ?? 0;

  const usd: UsdBreakdown = {
    sol: (overview.lamports / LAMPORTS_PER_SOL) * solPrice,
    happyPath: 0,
    other: 0,
    total: 0,
  };
  const signals: EdgeCaseSignal[] = [];
  const unpricedMints = new Set<string>();
  const dustMints = new Set<string>();
  let movableTokenOfValue = false;
  // A movable happy-path token of any value: the commit run sums them.
  let movableHappy = false;

  for (const token of overview.tokens) {
    if (token.amount === "0") continue;
    if (positionMints.has(token.mint) || nftMints.has(token.mint)) continue;
    const value = tokenUsd(token, prices);
    const happy = HAPPY_PATH_MINTS.has(token.mint);
    if (value === undefined) {
      if (!happy) {
        unpricedMints.add(token.mint);
        dustMints.add(token.mint);
      }
      continue;
    }
    if (happy) {
      if (!token.frozen) usd.happyPath += value;
    } else {
      usd.other += value;
      if (!ofValue(value, minUsd) || !ofValue(value, edgeUsd)) {
        dustMints.add(token.mint);
        continue;
      }
      signals.push({
        kind: "token",
        mint: token.mint,
        program: token.program,
        usd: value,
      });
    }
    if (happy && token.associated && !token.frozen) movableHappy = true;
    // The movableTokens predicate (movable.ts), and wrapped SOL, which moves
    // with the SOL entry: a non-happy-path token of value is a signal above,
    // so its mint is listed.
    if (token.associated && !token.frozen && ofValue(value, minUsd))
      movableTokenOfValue = true;
  }
  usd.total = usd.sol + usd.happyPath + usd.other;

  let hotspots = 0;
  let heliumNfts = 0;
  let spamNfts = 0;
  for (const asset of overview.assets) {
    if (asset.hotspot) hotspots++;
    else if (positionMints.has(asset.id)) continue;
    else if (asset.collection && HELIUM_NFT_COLLECTIONS.has(asset.collection))
      heliumNfts++;
    else if (asset.compressed) spamNfts++;
    else {
      signals.push({
        kind: "nft",
        id: asset.id,
        interface: asset.interface,
        name: asset.name,
        collection: asset.collection,
        collectionName: asset.collectionName,
      });
    }
  }

  const { cron } = overview.automation;
  // The endpoint's rule: it reads the claims, not the queue state.
  const walletCron = Boolean(cron && cron.claims.wallet > 0);

  // A wallet-claim cron needs a teardown. A cron that claims only by hotspot
  // keeps paying the hotspot's destination or new owner, so it stays.
  const hasValue =
    walletCron ||
    ofValue(usd.sol, minUsd) ||
    movableTokenOfValue ||
    (movableHappy && ofValue(usd.happyPath, minUsd)) ||
    hotspots > 0 ||
    overview.positions.length > 0 ||
    overview.welcomePacks.length > 0;

  return {
    status:
      signals.length > 0
        ? "edge-case"
        : hasValue
          ? "happy-path"
          : "already-migrated",
    usd,
    hotspots,
    positions: overview.positions.length,
    welcomePacks: overview.welcomePacks.length,
    heliumNfts,
    spamNfts,
    destinationsSelf: overview.rewardDestinations.filter(
      (d) => d.kind === "self"
    ).length,
    destinationsOther: overview.rewardDestinations.filter(
      (d) => d.kind === "other"
    ).length,
    walletCron,
    claimPayerStranded: walletCron
      ? overview.automation.claimPayerLamports
      : lamports(0),
    claimPayerOrphaned: cron
      ? lamports(0)
      : overview.automation.claimPayerLamports,
    delegationBots: overview.delegationBots.length,
    signals,
    unpricedMints: [...unpricedMints],
    dustMints: [...dustMints],
  };
};
