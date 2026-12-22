import {
  HAPPY_PATH_MINTS,
  HELIUM_NFT_COLLECTIONS,
  Classification,
  SOL_MINT,
} from "./classify";
import {
  DasAssetHolding,
  Lamports,
  lamports,
  TokenHolding,
  WalletOverview,
} from "./overview";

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
