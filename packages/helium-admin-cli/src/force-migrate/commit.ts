import { DC_MINT } from "@helium/spl-utils";
import {
  AddressLookupTableAccount,
  PublicKey,
  VersionedTransaction,
} from "@solana/web3.js";
import {
  EndpointError,
  errorOf,
  HttpResponse,
  isRateLimited,
  migrateRequest,
  MigrateResponse,
  RateLimited,
} from "./endpoint";
import {
  Classification,
  classifyWallet,
  ClassifyOptions,
  HAPPY_PATH_MINTS,
  ofValue,
  SOL_MINT,
} from "./classify";
import { Destination } from "./destination";
import { ExpressSession, SessionResult, SignFailure, vetTx } from "./express";
import {
  mintsToMove,
  movableCoreAssets,
  movableSolLamports,
  movableTokens,
  wrappedSolAccount,
} from "./movable";
import { MagicWalletRow } from "./input";
import { WalletOverview } from "./overview";
import { Prices } from "./prices";
import {
  carriesCronTeardown,
  checkRecipients,
  JITO_TIP_ACCOUNTS,
  lookupTableKeys,
} from "./recipients";
import { RunEvent, WalletOutcome } from "./runlog";
import {
  Chain,
  feePayerFunded,
  Route,
  sendAndConfirm,
  SendOptions,
  short,
} from "./send";

/**
 * The --commit run. The unit of work is one email: its Magic wallets go one
 * at a time to the one World wallet of that email. Each wallet is read, and
 * left alone when the migrate request would be empty. Otherwise the run
 * builds, vets, signs and sends migrate calls until the endpoint has no more,
 * then reads the wallet again to decide it is migrated.
 *
 * Every dependency is an argument: tests run all of it against fakes.
 */

export type Assessment = {
  overview: WalletOverview;
  classification: Classification;
  /** Movable happy-path mints held without a price. See unpricedMovable. */
  unpriced: string[];
};

export type Express = {
  session(email: string, expected: PublicKey): Promise<SessionResult>;
  signTx(
    session: ExpressSession,
    tx: VersionedTransaction
  ): Promise<SignFailure | null>;
};

export type ManualEntry = { line: number; owner: string; reason: string };

export type CommitDeps = {
  /** The pinned fee payer. Never taken from a response. */
  feePayer: PublicKey;
  minFeePayerLamports: number;
  /** Below the endpoint's limit of 30 calls per pair per hour. */
  maxCallsPerWallet: number;
  minUsd: number;
  /** Rent-exempt minimum of a 0-byte account. Read once per run. */
  zeroByteRentLamports: number;
  assess(owner: PublicKey): Promise<Assessment>;
  destination(email: string): Promise<Destination>;
  express: Express;
  /** Throws RateLimited. */
  entityKeys(owner: string): Promise<string[] | EndpointError>;
  /** The mints the destination has an associated token account for. */
  destinationMints(destination: PublicKey): Promise<string[]>;
  migrate(body: unknown): Promise<HttpResponse>;
  /** A lookup table as it is on chain, or null when there is none. */
  lookupTable(key: PublicKey): Promise<AddressLookupTableAccount | null>;
  chain: Chain;
  sendOptions: SendOptions;
  pacer: { take(): Promise<void> };
  log: { append(event: RunEvent): void };
  manual(entry: ManualEntry): void;
  /** Reads after the last call that still show work wait this long first. */
  settleMs: number;
  settleReads: number;
  sleep(ms: number): Promise<void>;
};

/** Shared by all workers. Set once; the first reason wins. */
export class StopFlag {
  reason: string | null = null;

  stop(reason: string, log: CommitDeps["log"]) {
    if (this.reason !== null) return;
    this.reason = reason;
    log.append({ event: "stop", reason });
  }
}

/** Spaces migrate calls across all workers: at most perHour an hour. */
export class Pacer {
  private next = 0;
  private readonly interval: number;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(
    perHour: number,
    now: () => number,
    sleep: (ms: number) => Promise<void>
  ) {
    this.interval = 3_600_000 / perHour;
    this.now = now;
    this.sleep = sleep;
  }

  async take(): Promise<void> {
    const t = this.now();
    const slot = Math.max(t, this.next);
    this.next = slot + this.interval;
    if (slot > t) await this.sleep(slot - t);
  }
}

/**
 * True when a migrate request for the wallet would move something of value.
 * Edge-case leftovers that the endpoint cannot move (NFTs that are not
 * MPL Core assets, token accounts that are frozen or not the wallet's ATA) do
 * not count: they go to the manual list.
 */
export const pendingWork = (
  overview: WalletOverview,
  c: Classification,
  minUsd: number,
  /** False when the SOL would leave the destination below rent. */
  solMovableArg = true
): boolean => {
  if (c.walletCron || c.hotspots > 0 || c.positions > 0 || c.welcomePacks > 0)
    return true;
  // The system program refuses a transfer from an account that carries data.
  const solMovable = solMovableArg && !overview.solLocked;
  if (solMovable && ofValue(c.usd.sol, minUsd)) return true;
  if (movableCoreAssets(overview).length > 0) return true;
  const wsol = wrappedSolAccount(overview);
  const movable = [
    ...movableTokens(overview, mintsToMove(c)),
    ...(solMovable && wsol && wsol.amount !== "0" ? [wsol] : []),
  ];
  if (movable.length === 0) return false;
  const valued = new Set(
    c.signals.flatMap((s) => (s.kind === "token" ? [s.mint] : []))
  );
  return (
    movable.some((t) => valued.has(t.mint)) ||
    (ofValue(c.usd.happyPath, minUsd) &&
      movable.some((t) => !valued.has(t.mint)))
  );
};

/**
 * The movable happy-path mints held without a price. Without a price they
 * would count as worth nothing, and a wallet that still holds them would read
 * as migrated, so the caller counts them as pending work. Throws when SOL is
 * held and has no price: every wallet depends on it.
 */
export const unpricedMovable = (
  overview: WalletOverview,
  prices: Prices
): string[] => {
  if (movableSolLamports(overview) > 0 && !prices.has(SOL_MINT))
    throw new Error("no SOL price");
  return movableTokens(overview, HAPPY_PATH_MINTS)
    .filter((t) => !prices.has(t.mint))
    .map((t) => t.mint);
};

/**
 * The dry run's classification, read as the commit run reads a wallet: a
 * movable happy-path token without a price makes it happy-path. Throws when
 * SOL is held and has no price.
 */
export const dryRunClassification = (
  overview: WalletOverview,
  prices: Prices,
  options: ClassifyOptions
): Classification => {
  let unpriced: string[];
  try {
    unpriced = unpricedMovable(overview, prices);
  } catch {
    throw new Error(
      "SOL has no price, so no wallet can be valued. Run again when the price source answers."
    );
  }
  const c = classifyWallet(overview, prices, options);
  return unpriced.length > 0 && c.status === "already-migrated"
    ? { ...c, status: "happy-path" }
    : c;
};

/**
 * The dry run's reading of a wallet, ended as the commit run ends it: the
 * leftovers the endpoint leaves behind, and status manual when they are the
 * only work. Throws as dryRunClassification does.
 */
export const dryRunReading = (
  overview: WalletOverview,
  prices: Prices,
  options: ClassifyOptions,
  /** The destination would be created and the SOL is below 0-byte rent. */
  solBelowRent = false
): { classification: Classification; leftovers: string | null } => {
  const c = dryRunClassification(overview, prices, options);
  const rest = leftovers(overview, c, solBelowRent);
  const onlyLeftovers =
    rest !== null &&
    c.status !== "edge-case" &&
    unpricedMovable(overview, prices).length === 0 &&
    !pendingWork(overview, c, options.minUsd, !solBelowRent);
  return {
    classification: onlyLeftovers ? { ...c, status: "manual" } : c,
    leftovers: rest,
  };
};

/** pendingWork, plus any movable happy-path token without a price. */
export const pending = (a: Assessment, minUsd: number, solMovable = true) =>
  a.unpriced.length > 0 ||
  pendingWork(a.overview, a.classification, minUsd, solMovable);

/** A hotspot the endpoint left out of its calls, for a manual migration. */
export type ManualHotspot = { entityKey: string; reason: string };

/**
 * A token (by mint) or an MPL Core asset (by asset address) the endpoint
 * skipped and that a retry cannot move.
 */
export type ManualAsset = {
  id: string;
  kind: "token" | "core";
  reason: string;
};

/**
 * The assessment without the tokens and Core assets the endpoint listed in
 * manualAssets: they are not work for this run.
 */
const withoutListed = (
  a: Assessment,
  listed: ReadonlyMap<string, ManualAsset>
): Assessment =>
  listed.size === 0
    ? a
    : {
        overview: {
          ...a.overview,
          tokens: a.overview.tokens.filter((t) => !listed.has(t.mint)),
          assets: a.overview.assets.filter((x) => !listed.has(x.id)),
        },
        classification: {
          ...a.classification,
          signals: a.classification.signals.filter(
            (s) => !listed.has(s.kind === "nft" ? s.id : s.mint)
          ),
        },
        unpriced: a.unpriced.filter((m) => !listed.has(m)),
      };

/** Edge-case signals and holdings the migrate endpoint leaves behind. */
export const leftovers = (
  overview: WalletOverview,
  c: Classification,
  solBelowRent = false,
  endpointManual: ManualHotspot[] = []
): string | null => {
  const movable = movableTokens(overview, mintsToMove(c));
  const moved = new Set(movable.map((t) => t.mint));
  const counts = new Map<string, number>();
  const add = (kind: string) => counts.set(kind, (counts.get(kind) ?? 0) + 1);
  const wsol = wrappedSolAccount(overview);
  const movedAccounts = new Set([
    ...movable.map((t) => t.address),
    ...(wsol ? [wsol.address] : []),
  ]);
  const positionMints = new Set(overview.positions.map((p) => p.mint));
  for (const t of overview.tokens) {
    if (t.amount === "0" || positionMints.has(t.mint)) continue;
    if (
      HAPPY_PATH_MINTS.has(t.mint) &&
      t.mint !== DC_MINT.toBase58() &&
      !movedAccounts.has(t.address)
    )
      add("happy-not-movable");
  }
  if (overview.solLocked && overview.lamports > 0) add("sol-in-nonce-account");
  else if (solBelowRent && overview.lamports > 0) add("sol-below-rent");
  const movedAssets = new Set(movableCoreAssets(overview).map((a) => a.id));
  for (const s of c.signals) {
    const kind =
      s.kind === "nft"
        ? movedAssets.has(s.id)
          ? null
          : "nft"
        : moved.has(s.mint)
          ? null
          : s.program === "spl-token"
            ? "spl-not-movable"
            : "token-2022-not-movable";
    if (kind) add(kind);
  }
  if (endpointManual.length > 0)
    counts.set("endpoint-manual", endpointManual.length);
  if (counts.size === 0) return null;
  return [
    `leftovers: ${[...counts].map(([k, n]) => `${n} ${k}`).join(", ")}`,
    ...endpointManual.map((h) => `${h.entityKey}: ${h.reason}`),
  ].join("; ");
};

type Result = { outcome: WalletOutcome; reason?: string; destination?: string };

/**
 * Nothing to move. A wallet that holds only SOL and happy-path dust is
 * skipped and says why. Ignored dust off the happy path does not count.
 */
const nothingToMove = (
  a: Assessment,
  minUsd: number,
  destination?: string
): Result => {
  const { usd } = a.classification;
  const total = usd.sol + usd.happyPath;
  return total > 0 && total < minUsd
    ? { outcome: "skipped", destination, reason: `below minUsd ($${minUsd})` }
    : { outcome: "already-migrated", destination };
};

export type Decoded =
  | {
      kind: "ok";
      txs: VersionedTransaction[];
      route: Route | null;
      warnings: string[];
      manualHotspots: ManualHotspot[];
      manualAssets: ManualAsset[];
    }
  | { kind: "bad"; reason: string };

/** The manualHotspots of a response. None when absent, null when malformed. */
const parseManualHotspots = (raw: unknown): ManualHotspot[] | null => {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) return null;
  const hotspots: ManualHotspot[] = [];
  for (const h of raw) {
    if (typeof h?.entityKey !== "string" || typeof h.reason !== "string")
      return null;
    hotspots.push({ entityKey: h.entityKey, reason: h.reason });
  }
  return hotspots;
};

/** The manualAssets of a response. None when absent, null when malformed. */
const parseManualAssets = (raw: unknown): ManualAsset[] | null => {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) return null;
  const assets: ManualAsset[] = [];
  for (const a of raw) {
    if (
      typeof a?.id !== "string" ||
      (a.kind !== "token" && a.kind !== "core") ||
      typeof a.reason !== "string"
    )
      return null;
    assets.push({ id: a.id, kind: a.kind, reason: a.reason });
  }
  return assets;
};

/** Decodes a response and picks its route from the tip metadata. */
export const decode = (data: MigrateResponse): Decoded => {
  const warnings = Array.isArray(data.warnings)
    ? data.warnings.filter((w) => typeof w === "string")
    : [];
  const manualHotspots = parseManualHotspots(data.manualHotspots);
  if (!manualHotspots) return { kind: "bad", reason: "manualHotspots" };
  const manualAssets = parseManualAssets(data.manualAssets);
  if (!manualAssets) return { kind: "bad", reason: "manualAssets" };
  const list = data.transactionData?.transactions ?? [];
  if (list.length === 0)
    return {
      kind: "ok",
      txs: [],
      route: null,
      warnings,
      manualHotspots,
      manualAssets,
    };
  const tips = list.filter((t) => t.metadata?.type === "jito_tip").length;
  if (tips > 1) return { kind: "bad", reason: "several tips" };
  if (tips === 1 && list.length === 1)
    return { kind: "bad", reason: "tip only" };
  if (tips === 0 && list.length > 1) return { kind: "bad", reason: "no tip" };
  try {
    const txs = list.map((t) =>
      VersionedTransaction.deserialize(
        Buffer.from(t.serializedTransaction, "base64")
      )
    );
    return {
      kind: "ok",
      txs,
      route: tips === 1 ? "bundle" : "rpc",
      warnings,
      manualHotspots,
      manualAssets,
    };
  } catch {
    return { kind: "bad", reason: "undecodable tx" };
  }
};

/** How a wallet ends without a usable answer from the endpoint. */
export type Halt =
  | { kind: "rate-limited" }
  | { kind: "failed"; reason: string };

/** SOL that would leave a new destination below rent cannot move. */
export const solCanMove = (
  destLamports: number,
  overview: WalletOverview,
  zeroByteRentLamports: number
): boolean =>
  destLamports + movableSolLamports(overview) >= zeroByteRentLamports;

export const holdsHotspots = ({ overview }: Assessment) =>
  overview.welcomePacks.length > 0 || overview.assets.some((a) => a.hotspot);

/** The entity keys of the source's hotspots. */
export const sourceHotspotKeys = async (
  entityKeys: CommitDeps["entityKeys"],
  owner: string
): Promise<{ kind: "ok"; keys: string[] } | Halt> => {
  let fetched: string[] | EndpointError;
  try {
    fetched = await entityKeys(owner);
  } catch (e) {
    if (e instanceof RateLimited) return { kind: "rate-limited" };
    return { kind: "failed", reason: `hotspots: ${short(e)}` };
  }
  return Array.isArray(fetched)
    ? { kind: "ok", keys: fetched }
    : { kind: "failed", reason: `hotspots ${fetched.code}` };
};

/** The first migrate request of a wallet, from what its reading can move. */
export const firstRequest = (
  { overview, classification }: Assessment,
  owner: string,
  keys: string[],
  destination: PublicKey,
  solMovable: boolean,
  skip?: ReadonlySet<string>
): Record<string, unknown> =>
  migrateRequest(
    {
      owner,
      overview,
      moveMints: mintsToMove(classification),
    },
    keys,
    destination,
    solMovable,
    skip
  );

/**
 * Why a wallet cannot make its call, or null once the pacer lets it through.
 * `call` counts from 1.
 */
export const callGate = async (
  stop: { reason: string | null },
  call: number,
  deps: Pick<CommitDeps, "maxCallsPerWallet" | "pacer">
): Promise<"stopped" | "call cap" | null> => {
  if (stop.reason) return "stopped";
  if (call > deps.maxCallsPerWallet) return "call cap";
  await deps.pacer.take();
  return stop.reason ? "stopped" : null;
};

/**
 * Reads the answer to a migrate call. `next` is the body of the next call
 * when the endpoint has more, with our wallets pinned: never trust the
 * wallets of a response.
 */
export const readAnswer = (
  r: HttpResponse,
  owner: string,
  destination: string
):
  | {
      kind: "ok";
      data: MigrateResponse;
      decoded: Extract<Decoded, { kind: "ok" }>;
      next: Record<string, unknown> | null;
    }
  | Halt => {
  if (isRateLimited(r)) return { kind: "rate-limited" };
  if (r.status !== 200)
    return { kind: "failed", reason: `migrate ${errorOf(r).code}` };
  const data = r.data as MigrateResponse;
  const decoded = decode(data);
  if (decoded.kind === "bad")
    return { kind: "failed", reason: `response: ${decoded.reason}` };
  const hasMore = data.hasMore === true && data.nextParams !== undefined;
  return {
    kind: "ok",
    data,
    decoded,
    next: hasMore
      ? {
          ...data.nextParams,
          sourceWallet: owner,
          destinationWallet: destination,
        }
      : null,
  };
};

/**
 * The recipient check of one call: every instruction must pay an account of
 * this migration. Reads the lookup tables of the transactions, then the
 * mints the destination has an associated token account for.
 */
export const callRecipients = async (
  deps: Pick<CommitDeps, "feePayer" | "lookupTable">,
  txs: VersionedTransaction[],
  w: {
    source: PublicKey;
    destination: PublicKey;
    overview: WalletOverview;
    destinationMints(): Promise<string[]>;
  }
): Promise<
  | { kind: "ok"; tables: AddressLookupTableAccount[] }
  | { kind: "refused"; reason: string }
  | { kind: "failed"; reason: string }
> => {
  const tables: AddressLookupTableAccount[] = [];
  for (const key of lookupTableKeys(txs)) {
    let table: AddressLookupTableAccount | null;
    try {
      table = await deps.lookupTable(key);
    } catch (e) {
      return { kind: "failed", reason: `lookup table: ${short(e)}` };
    }
    if (!table)
      return {
        kind: "refused",
        reason: `recipient: lookup table ${key.toBase58()} not found`,
      };
    tables.push(table);
  }
  let destinationMints: string[];
  try {
    destinationMints = await w.destinationMints();
  } catch (e) {
    return {
      kind: "failed",
      reason: `destination token accounts: ${short(e)}`,
    };
  }
  const recipients = checkRecipients(txs, {
    source: w.source,
    destination: w.destination,
    feePayer: deps.feePayer,
    tables,
    splits: w.overview.splits,
    destinationMints,
    rewardDestinations: w.overview.rewardDestinations,
  });
  return recipients.kind === "refused"
    ? { kind: "refused", reason: `recipient: ${recipients.reason}` }
    : { kind: "ok", tables };
};

/**
 * Migrates one Magic wallet. Checks the stop flag only before a build: once a
 * call is sent, it runs to an outcome.
 */
export const migrateWallet = async (
  deps: CommitDeps,
  stop: StopFlag,
  row: MagicWalletRow,
  destinationOf: (email: string) => Promise<Destination>
): Promise<Result> => {
  const owner = row.magicWallet;
  const ownerStr = owner.toBase58();
  const manual = (reason: string, destination?: string): Result => {
    deps.manual({ line: row.line, owner: ownerStr, reason });
    return { outcome: "manual", reason, destination };
  };

  /** The Express session cascade, for the first session and a renewal. */
  const opened = (
    s: SessionResult,
    destination?: string
  ): ExpressSession | Result => {
    if (s.kind === "auth") {
      stop.stop(`express auth at ${s.step}`, deps.log);
      return { outcome: "skipped", reason: "express auth", destination };
    }
    if (s.kind === "no-user" || s.kind === "wallet-mismatch")
      return manual(`express ${s.kind}`, destination);
    if (s.kind === "error")
      return {
        outcome: "failed",
        reason: `express ${s.step} ${s.status}`,
        destination,
      };
    return s.session;
  };

  if (stop.reason) return { outcome: "skipped", reason: "stopped" };
  let first: Assessment;
  try {
    first = await deps.assess(owner);
  } catch (e) {
    return { outcome: "failed", reason: `read: ${short(e)}` };
  }
  if (!pending(first, deps.minUsd)) {
    const rest = leftovers(first.overview, first.classification);
    return rest ? manual(rest) : nothingToMove(first, deps.minUsd);
  }

  // Express first: a row that Express sends to the manual list creates no
  // Privy user. A row whose only work is SOL below a new destination's rent
  // does create its Privy destination before it goes to the manual list.
  const firstSession = opened(await deps.express.session(row.email, owner));
  if ("outcome" in firstSession) return firstSession;
  let session = firstSession;

  if (stop.reason) return { outcome: "skipped", reason: "stopped" };
  const dest = await destinationOf(row.email);
  if (dest.kind === "auth" || dest.kind === "rate-limited") {
    stop.stop(`privy ${dest.kind}`, deps.log);
    return { outcome: "skipped", reason: `privy ${dest.kind}` };
  }
  if (dest.kind === "manual") return manual(dest.reason);
  if (dest.kind === "error")
    return { outcome: "failed", reason: `privy ${dest.step} ${dest.status}` };
  const destination = new PublicKey(dest.wallet);
  if (destination.equals(owner)) return manual("destination is the source");
  const destStr = destination.toBase58();

  // A landed call took down claim automation of the source. The endpoint
  // takes down all of it, also for the hotspots it leaves on the source.
  let cronTeardown = false;
  const withTeardownNote = (rest: string) =>
    cronTeardown
      ? `${rest}; auto-claim removed for hotspots left on the source`
      : rest;
  const fail = (reason: string): Result => ({
    outcome: "failed",
    reason: withTeardownNote(reason),
    destination: destStr,
  });
  const skip = (reason: string): Result => ({
    outcome: "skipped",
    reason,
    destination: destStr,
  });

  // SOL that would leave a new destination below rent cannot move.
  let destLamports: number;
  try {
    destLamports = await deps.chain.lamports(destination);
  } catch (e) {
    return fail(`destination balance: ${short(e)}`);
  }
  const solMovable = (a: Assessment) =>
    solCanMove(destLamports, a.overview, deps.zeroByteRentLamports);
  if (!pending(first, deps.minUsd, solMovable(first))) {
    const rest = leftovers(
      first.overview,
      first.classification,
      !solMovable(first)
    );
    return rest
      ? manual(rest, destStr)
      : nothingToMove(first, deps.minUsd, destStr);
  }

  const halted = (h: Halt): Result => {
    if (h.kind === "failed") return fail(h.reason);
    stop.stop("rate-limited", deps.log);
    return skip("rate-limited");
  };
  /** The entity keys of the source's hotspots, or how the wallet ends. */
  const hotspotKeys = async (): Promise<string[] | Result> => {
    const fetched = await sourceHotspotKeys(deps.entityKeys, ownerStr);
    return fetched.kind === "ok" ? fetched.keys : halted(fetched);
  };
  // What the endpoint said over all calls for the wallet: the hotspots it
  // left for a manual migration, by entity key, the tokens and Core assets it
  // skipped, by mint or asset address, and its warnings.
  const manualHotspots = new Map<string, string>();
  const manualAssets = new Map<string, ManualAsset>();
  const warnings = new Set<string>();
  /** The hotspots and assets the endpoint listed, for a manual row. */
  const listedEntries = (hotspotKeys?: string[]): ManualHotspot[] => [
    ...[...manualHotspots]
      .filter(([entityKey]) => !hotspotKeys || hotspotKeys.includes(entityKey))
      .map(([entityKey, reason]) => ({ entityKey, reason })),
    ...[...manualAssets.values()].map((a) => ({
      entityKey: a.id,
      reason: a.reason,
    })),
  ];

  // Round 2 picks up value that reached the source after round 1 built its
  // calls, such as rent refunded by a fanout close. It starts from a fresh
  // read.
  let current = first;
  let call = 0;
  for (let round = 1; ; round++) {
    let body: Record<string, unknown> | null = null;
    for (;;) {
      call += 1;
      const held = await callGate(stop, call, deps);
      if (held) return skip(held);

      if (body === null) {
        let keys: string[] = [];
        if (holdsHotspots(current)) {
          const fetched = await hotspotKeys();
          if (!Array.isArray(fetched)) return fetched;
          // The endpoint leaves these out again: do not ask for them twice.
          keys = fetched.filter((k) => !manualHotspots.has(k));
        }
        body = firstRequest(
          current,
          ownerStr,
          keys,
          destination,
          solMovable(current),
          // The endpoint skips these again: do not ask for them twice.
          new Set(manualAssets.keys())
        );
      }

      let r: HttpResponse;
      try {
        r = await deps.migrate(body);
      } catch (e) {
        return fail(`migrate: ${short(e)}`);
      }
      const answer = readAnswer(r, ownerStr, destStr);
      if (answer.kind !== "ok") return halted(answer);
      const { decoded, next } = answer;
      const hasMore = next !== null;
      for (const h of decoded.manualHotspots)
        manualHotspots.set(h.entityKey, h.reason);
      for (const a of decoded.manualAssets) manualAssets.set(a.id, a);
      for (const w of decoded.warnings) warnings.add(w);
      if (decoded.warnings.length > 0)
        deps.log.append({
          event: "warning",
          owner: ownerStr,
          destination: destStr,
          call,
          warnings: decoded.warnings,
        });

      if (decoded.txs.length > 0) {
        for (const tx of decoded.txs) {
          const vet = vetTx(tx, deps.feePayer, owner);
          if (vet) return manual(withTeardownNote(`vet ${vet}`), destStr);
        }
        const checked = await callRecipients(deps, decoded.txs, {
          source: owner,
          destination,
          overview: current.overview,
          destinationMints: () => deps.destinationMints(destination),
        });
        if (checked.kind === "failed") return fail(checked.reason);
        if (checked.kind === "refused")
          return manual(withTeardownNote(checked.reason), destStr);
        const { tables } = checked;
        if (
          !(await feePayerFunded(
            deps.chain,
            deps.feePayer,
            deps.minFeePayerLamports
          ))
        ) {
          stop.stop("fee payer below floor", deps.log);
          return skip("fee payer below floor");
        }
        for (const tx of decoded.txs) {
          let signed = await deps.express.signTx(session, tx);
          if (signed?.kind === "auth") {
            // A session can expire between paced calls: open a new one once.
            const again = opened(
              await deps.express.session(row.email, owner),
              destStr
            );
            if ("outcome" in again) return again;
            session = again;
            signed = await deps.express.signTx(session, tx);
          }
          if (signed?.kind === "auth") {
            stop.stop("express auth at sign", deps.log);
            return skip("express auth");
          }
          if (signed) return fail(`sign ${signed.kind}`);
        }
        const outcome = await sendAndConfirm(
          deps.chain,
          decoded.txs,
          decoded.route!,
          deps.sendOptions
        );
        deps.log.append({
          event: "bundle",
          owner: ownerStr,
          destination: destStr,
          call,
          txs: decoded.txs.length,
          outcome: outcome.kind,
          signatures: outcome.signatures,
          bundleId: outcome.bundleId,
          error:
            "error" in outcome
              ? outcome.error
              : "message" in outcome
                ? outcome.message
                : undefined,
          hasMore,
        });
        if (outcome.kind !== "landed") return fail(`send ${outcome.kind}`);
        cronTeardown ||= carriesCronTeardown(decoded.txs, tables);
      }

      if (!hasMore) break;
      // The endpoint lists what is left. Our wallets stay pinned.
      body = next;
    }

    // Indexers can lag the chain: read again a few times before calling it.
    for (let read = 1; ; read++) {
      let after: Assessment;
      try {
        after = await deps.assess(owner);
      } catch (e) {
        return fail(`final read: ${short(e)}`);
      }
      // A closed source ATA can refund its rent to the destination.
      try {
        destLamports = await deps.chain.lamports(destination);
      } catch (e) {
        return fail(`destination balance: ${short(e)}`);
      }
      if (!pending(after, deps.minUsd, solMovable(after))) {
        const rest = leftovers(
          after.overview,
          after.classification,
          !solMovable(after)
        );
        if (rest)
          deps.manual({ line: row.line, owner: ownerStr, reason: rest });
        return {
          outcome: "migrated",
          destination: destStr,
          reason: rest ?? undefined,
        };
      }
      if (holdsHotspots(after)) {
        const left = await hotspotKeys();
        if (!Array.isArray(left)) return left;
        const unlisted = left.filter((k) => !manualHotspots.has(k));
        if (unlisted.length > 0 || left.length === 0) {
          // A hotspot the endpoint did not list is not done. A new call in
          // this run would not move it: a later run takes it.
          if (read >= deps.settleReads) {
            const said = [...warnings].filter((w) =>
              unlisted.some((k) => w.includes(k))
            );
            return fail(
              said.length > 0
                ? `hotspot left on source: ${said.join(" ")}`
                : "hotspot left on source"
            );
          }
        } else {
          // Only hotspots for a manual migration are left: with no other
          // work, the wallet is as far as the endpoint takes it. More reads
          // do not change that, so the check runs on every read.
          const unlistedWork = withoutListed(after, manualAssets);
          const { overview, classification } = unlistedWork;
          const rest = leftovers(
            overview,
            classification,
            !solMovable(after),
            listedEntries(left)
          );
          const others = pending(
            {
              ...unlistedWork,
              classification: {
                ...classification,
                hotspots: 0,
                welcomePacks: 0,
              },
            },
            deps.minUsd,
            solMovable(after)
          );
          if (rest && !others) return manual(withTeardownNote(rest), destStr);
        }
      }
      if (read >= deps.settleReads) {
        if (round >= 2) {
          const entries = listedEntries();
          const listed = entries.map((e) => `${e.entityKey}: ${e.reason}`);
          // Only listed hotspots and listed assets are left: a hotspot the
          // endpoint did not list failed above.
          const unlistedWork = withoutListed(after, manualAssets);
          const rest =
            entries.length > 0 &&
            leftovers(
              unlistedWork.overview,
              unlistedWork.classification,
              !solMovable(after),
              entries
            );
          const others = pending(
            {
              ...unlistedWork,
              classification: {
                ...unlistedWork.classification,
                hotspots: 0,
                welcomePacks: 0,
              },
            },
            deps.minUsd,
            solMovable(after)
          );
          if (rest && !others) return manual(withTeardownNote(rest), destStr);
          if (rest)
            deps.manual({
              line: row.line,
              owner: ownerStr,
              reason: withTeardownNote(rest),
            });
          return fail(
            listed.length > 0
              ? `work left after the last call; manual: ${listed.join(", ")}`
              : "work left after the last call"
          );
        }
        current = after;
        break;
      }
      await deps.sleep(deps.settleMs);
    }
  }
};

/**
 * Why a run must not start: the tip accounts Jito has now are not the tip
 * accounts the recipient check takes. Null when the two sets are the same.
 */
export const tipAccountsFault = async (
  chain: Chain
): Promise<string | null> => {
  let live: string[];
  try {
    live = await chain.tipAccounts();
  } catch (e) {
    return `Jito tip accounts: ${short(e)}`;
  }
  const known = JITO_TIP_ACCOUNTS.map((k) => k.toBase58());
  const jitoOnly = live.filter((k) => !known.includes(k));
  const cliOnly = known.filter((k) => !live.includes(k));
  const list = (keys: string[]) => keys.join(", ") || "none";
  return jitoOnly.length === 0 && cliOnly.length === 0
    ? null
    : `Jito tip accounts differ from the CLI's list. Jito only: ${list(
        jitoOnly
      )}. CLI only: ${list(cliOnly)}.`;
};

/**
 * Why a --commit run must not start, in words for the operator. Null when the
 * tip accounts match and the fee payer holds the floor. It reads no wallet.
 */
export const commitPreflight = async (
  chain: Chain,
  feePayer: PublicKey,
  minFeePayerLamports: number
): Promise<string | null> => {
  const tipFault = await tipAccountsFault(chain);
  if (tipFault)
    return `${tipFault} The run does not start: a tip to an account that is not in the CLI's list sends the wallet to the manual list.`;
  if (!(await feePayerFunded(chain, feePayer, minFeePayerLamports)))
    return `Fee payer ${feePayer.toBase58()} holds less than the floor. Fund it first.`;
  return null;
};

/** Groups rows by email, in input order. */
export const groupByEmail = (rows: MagicWalletRow[]): MagicWalletRow[][] => {
  const groups = new Map<string, MagicWalletRow[]>();
  for (const row of rows) {
    const g = groups.get(row.email);
    if (g) g.push(row);
    else groups.set(row.email, [row]);
  }
  return [...groups.values()];
};

/**
 * Runs every email through `concurrency` workers. One destination lookup per
 * email per run, so a new World wallet is created at most once.
 */
export const runCommit = async (
  deps: CommitDeps,
  rows: MagicWalletRow[],
  concurrency: number,
  stop: StopFlag,
  onWallet: (done: number) => void = () => undefined
): Promise<Record<WalletOutcome, number>> => {
  const counts: Record<WalletOutcome, number> = {
    migrated: 0,
    "already-migrated": 0,
    manual: 0,
    skipped: 0,
    failed: 0,
  };
  const destinations = new Map<string, Promise<Destination>>();
  const destinationOf = (email: string) => {
    let d = destinations.get(email);
    if (!d) {
      d = deps
        .destination(email)
        .catch(
          (): Destination => ({ kind: "error", step: "lookup", status: 0 })
        );
      destinations.set(email, d);
    }
    return d;
  };

  const groups = groupByEmail(rows);
  let next = 0;
  let done = 0;
  const worker = async () => {
    while (next < groups.length) {
      const group = groups[next++];
      for (const row of group) {
        let result: Result;
        try {
          result = await migrateWallet(deps, stop, row, destinationOf);
        } catch (e) {
          result = { outcome: "failed", reason: `unexpected: ${short(e)}` };
        }
        counts[result.outcome] += 1;
        deps.log.append({
          event: "wallet",
          owner: row.magicWallet.toBase58(),
          outcome: result.outcome,
          destination: result.destination,
          reason: result.reason,
        });
        onWallet(++done);
      }
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(concurrency, groups.length) }, worker)
  );
  return counts;
};
