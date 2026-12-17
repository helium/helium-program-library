import { PublicKey, VersionedTransaction } from "@solana/web3.js";
import axios from "axios";
import { SOL_MINT } from "./classify";
import {
  ASSUMPTIONS,
  endpointView,
  EndpointView,
  FeeInputs,
  movableCoreAssets,
  movableSolLamports,
  movableTokens,
} from "./fees";
import { WalletOverview } from "./overview";

/**
 * Calibration: send a sample of wallets to the deployed migrate endpoint and
 * compare what it builds with the local model. The endpoint only builds and
 * signs; nothing here submits. The signed transactions never leave this
 * module: only numbers derived from them do.
 */

export const MAX_CALIBRATE = 50;

export const DEFAULT_API_URL = "https://blockchain-api.web.helium.io/api/v1";

/** A blockchain-api base URL on the origin of DEFAULT_API_URL. */
export type CommitApiUrl = string & { readonly __brand: "CommitApiUrl" };

/**
 * The base URL the commit run can use, or null. The run signs what this host
 * builds, so it takes the origin of DEFAULT_API_URL and no other. The result
 * is built from the parsed URL: no user info, query or trailing slash.
 */
export const commitApiUrl = (raw: string): CommitApiUrl | null => {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.origin !== new URL(DEFAULT_API_URL).origin) return null;
  return `${url.origin}${url.pathname}`.replace(/\/+$/, "") as CommitApiUrl;
};

/** What a wallet holds that drives the migrate shape, most complex first. */
export type Shape =
  | "split"
  | "welcome-pack"
  | "position"
  | "hotspot"
  | "tokens"
  | "sol-only";

const SHAPES: Shape[] = [
  "split",
  "welcome-pack",
  "position",
  "hotspot",
  "tokens",
  "sol-only",
];

export const shapeOf = (
  overview: WalletOverview,
  moveMints: Set<string>
): Shape => {
  if (overview.splits.length > 0) return "split";
  if (overview.welcomePacks.length > 0) return "welcome-pack";
  if (overview.positions.length > 0) return "position";
  if (overview.assets.some((a) => a.hotspot)) return "hotspot";
  if (movableTokens(overview, moveMints).length > 0) return "tokens";
  return "sol-only";
};

export type Candidate = {
  owner: string;
  overview: WalletOverview;
  moveMints: Set<string>;
  shape: Shape;
};

/**
 * Keeps up to n candidates per shape while the run streams, then picks n
 * round-robin across shapes in input order, so rare shapes get a turn.
 */
export class Sampler {
  private readonly buckets = new Map<Shape, Candidate[]>(
    SHAPES.map((s) => [s, []])
  );

  constructor(private readonly n: number) {}

  offer(owner: string, overview: WalletOverview, moveMints: Set<string>) {
    if (this.n <= 0) return;
    const shape = shapeOf(overview, moveMints);
    const bucket = this.buckets.get(shape)!;
    if (bucket.length < this.n)
      bucket.push({ owner, overview, moveMints, shape });
  }

  pick(): Candidate[] {
    const picked: Candidate[] = [];
    for (let i = 0; picked.length < this.n; i++) {
      let any = false;
      for (const shape of SHAPES) {
        const c = this.buckets.get(shape)![i];
        if (!c) continue;
        any = true;
        if (picked.length < this.n) picked.push(c);
      }
      if (!any) break;
    }
    return picked;
  }
}

export type HttpResponse = { status: number; data: unknown };

/** The HTTP the calibration needs. Tests inject a fake. */
export type Http = {
  get(url: string): Promise<HttpResponse>;
  post(url: string, body: unknown): Promise<HttpResponse>;
};

export const axiosHttp: Http = {
  get: async (url) => {
    const r = await axios.get(url, {
      validateStatus: () => true,
      timeout: 120_000,
    });
    return { status: r.status, data: r.data };
  },
  post: async (url, body) => {
    const r = await axios.post(url, body, {
      validateStatus: () => true,
      timeout: 120_000,
    });
    return { status: r.status, data: r.data };
  },
};

const COMPUTE_BUDGET = "ComputeBudget111111111111111111111111111111";

export type DecodedTx = {
  signatures: number;
  computeUnitLimit: number | null;
  /** Micro-lamports per CU. */
  computeUnitPrice: number | null;
};

/** Reads the signer count and ComputeBudget settings of one transaction. */
export const decodeTx = (base64: string): DecodedTx => {
  const tx = VersionedTransaction.deserialize(Buffer.from(base64, "base64"));
  const keys = tx.message.staticAccountKeys;
  let computeUnitLimit: number | null = null;
  let computeUnitPrice: number | null = null;
  for (const ix of tx.message.compiledInstructions) {
    if (keys[ix.programIdIndex]?.toBase58() !== COMPUTE_BUDGET) continue;
    const data = Buffer.from(ix.data);
    if (data[0] === 2 && data.length >= 5)
      computeUnitLimit = data.readUInt32LE(1);
    if (data[0] === 3 && data.length >= 9)
      computeUnitPrice = Number(data.readBigUInt64LE(1));
  }
  return {
    signatures: tx.message.header.numRequiredSignatures,
    computeUnitLimit,
    computeUnitPrice,
  };
};

/** What one migrate response built, as numbers only. */
export type EndpointResult = {
  /** Migrate transactions, tip not counted. */
  txs: number;
  tip: boolean;
  hasMore: boolean;
  /** Sum of CU limits over the migrate transactions. */
  computeUnits: number;
  /** Highest CU price over the migrate transactions. */
  computeUnitPrice: number;
  signaturesPerTx: number[];
  /** estimatedSolFee, lamports. */
  fee: number;
  hotspotsSent: number;
  tokensSent: number;
  /** From nextParams: what the first call did not include. */
  hotspotsLeft: number;
  tokensLeft: number;
  warnings: string[];
};

export type MigrateResponse = {
  transactionData: {
    transactions: {
      serializedTransaction: string;
      metadata?: { type?: string };
    }[];
  };
  estimatedSolFee: { amount: string };
  warnings?: string[];
  /** Hotspots left for a manual migration. Parsed by the commit run. */
  manualHotspots?: unknown;
  /**
   * Tokens and MPL Core assets the endpoint skipped and a retry cannot move.
   * Parsed by the commit run.
   */
  manualAssets?: unknown;
  hasMore?: boolean;
  nextParams?: { hotspots?: unknown[]; tokens?: unknown[] } & Record<
    string,
    unknown
  >;
};

/** Reduces a migrate response to numbers. The signed bytes are dropped here. */
export const summarizeResponse = (
  data: MigrateResponse,
  sent: { hotspots: number; tokens: number }
): EndpointResult => {
  let txs = 0;
  let tip = false;
  let computeUnits = 0;
  let computeUnitPrice = 0;
  const signaturesPerTx: number[] = [];
  for (const t of data.transactionData.transactions) {
    const decoded = decodeTx(t.serializedTransaction);
    signaturesPerTx.push(decoded.signatures);
    if (t.metadata?.type === "jito_tip") {
      tip = true;
      continue;
    }
    txs++;
    computeUnits += decoded.computeUnitLimit ?? 0;
    computeUnitPrice = Math.max(
      computeUnitPrice,
      decoded.computeUnitPrice ?? 0
    );
  }
  return {
    txs,
    tip,
    hasMore: data.hasMore === true,
    computeUnits,
    computeUnitPrice,
    signaturesPerTx,
    fee: Number(data.estimatedSolFee.amount),
    hotspotsSent: sent.hotspots,
    tokensSent: sent.tokens,
    hotspotsLeft: data.nextParams?.hotspots?.length ?? 0,
    tokensLeft: data.nextParams?.tokens?.length ?? 0,
    warnings: data.warnings ?? [],
  };
};

export class RateLimited extends Error {}

export type EndpointError = { status: number; code: string; message: string };

export const errorOf = (r: HttpResponse): EndpointError => {
  const d = (r.data ?? {}) as { code?: unknown; message?: unknown };
  return {
    status: r.status,
    code: typeof d.code === "string" ? d.code : `HTTP_${r.status}`,
    message: typeof d.message === "string" ? d.message.slice(0, 300) : "",
  };
};

export const isRateLimited = (r: HttpResponse) =>
  r.status === 429 || errorOf(r).code === "RATE_LIMITED";

/** Entity keys of the wallet's hotspots, owned or in a welcome pack. */
export const fetchEntityKeys = async (
  http: Http,
  apiUrl: string,
  owner: string
): Promise<string[] | EndpointError> => {
  const r = await http.get(
    `${apiUrl}/migration/hotspots?walletAddress=${encodeURIComponent(owner)}`
  );
  if (isRateLimited(r)) throw new RateLimited();
  if (r.status !== 200) return errorOf(r);
  const { hotspots } = r.data as { hotspots: { entityKey: string }[] };
  return hotspots.map((h) => h.entityKey);
};

/** The most tokens and the most Core assets the endpoint takes in one call. */
export const MAX_REQUEST_ENTRIES = 100;

/**
 * The migrate request the force migration would send for a wallet. It sends
 * at most MAX_REQUEST_ENTRIES tokens and Core assets: the rest stay pending
 * and go on a later call. SOL in an account that carries data (a nonce
 * account) cannot move. `skip` holds the mints and asset addresses the
 * endpoint listed as manual.
 */
export const migrateRequest = (
  c: Candidate,
  entityKeys: string[],
  destination: PublicKey,
  sol = true,
  skip: ReadonlySet<string> = new Set()
) => {
  const solEntry =
    sol && !c.overview.solLocked && movableSolLamports(c.overview) > 0;
  const tokens = movableTokens(c.overview, c.moveMints)
    .filter((tk) => !skip.has(tk.mint))
    .slice(0, MAX_REQUEST_ENTRIES - (solEntry ? 1 : 0))
    .map((tk) => ({
      mint: tk.mint,
      amount: tk.amount,
    }));
  if (solEntry)
    tokens.push({ mint: SOL_MINT, amount: String(c.overview.lamports) });
  return {
    sourceWallet: c.owner,
    destinationWallet: destination.toBase58(),
    hotspots: entityKeys,
    tokens,
    coreAssets: movableCoreAssets(c.overview)
      .map((a) => a.id)
      .filter((id) => !skip.has(id))
      .slice(0, MAX_REQUEST_ENTRIES),
  };
};

export type CalibrationRow = {
  owner: string;
  shape: Shape;
  model: EndpointView;
  endpoint?: EndpointResult;
  error?: EndpointError;
};

/**
 * Builds one wallet's migrate call on the endpoint and pairs it with the
 * model. The destination is a fresh key, so the model assumes no ATAs.
 * Throws RateLimited: the caller stops there.
 */
export const calibrateWallet = async (
  http: Http,
  apiUrl: string,
  c: Candidate,
  inputs: FeeInputs,
  destination: PublicKey
): Promise<CalibrationRow> => {
  const model = endpointView(c.owner, c.overview, c.moveMints, inputs);
  const row: CalibrationRow = { owner: c.owner, shape: c.shape, model };
  const hasHotspots =
    c.overview.welcomePacks.length > 0 ||
    c.overview.assets.some((a) => a.hotspot);
  let entityKeys: string[] = [];
  if (hasHotspots) {
    const keys = await fetchEntityKeys(http, apiUrl, c.owner);
    if (!Array.isArray(keys)) return { ...row, error: keys };
    entityKeys = keys;
  }
  const body = migrateRequest(c, entityKeys, destination);
  const r = await http.post(`${apiUrl}/migration/migrate`, body);
  if (isRateLimited(r)) throw new RateLimited();
  if (r.status !== 200) return { ...row, error: errorOf(r) };
  return {
    ...row,
    endpoint: summarizeResponse(r.data as MigrateResponse, {
      hotspots: entityKeys.length,
      tokens: body.tokens.length,
    }),
  };
};

/** Model fee for the endpoint's first call, at the endpoint's CU price. */
export const modelFee = (model: EndpointView, microLamportsPerCu: number) => {
  const first = model.calls[0] ?? 0;
  const tip = first > 1 ? 1 : 0;
  const cu = model.calls.length <= 1 ? model.computeUnits : 0;
  return (
    (first + tip) *
      ASSUMPTIONS.signaturesPerTx *
      ASSUMPTIONS.lamportsPerSignature +
    Math.ceil((cu * microLamportsPerCu) / 1e6)
  );
};

/** One call on both sides: totals compare like for like. */
export const comparable = (row: CalibrationRow): boolean =>
  !!row.endpoint && !row.endpoint.hasMore && row.model.calls.length <= 1;

/** (endpoint - model) / model, or null when the model is zero. */
export const drift = (model: number, endpoint: number): number | null =>
  model === 0 ? null : (endpoint - model) / model;

const pct = (d: number | null) =>
  d === null ? "n/a" : `${d >= 0 ? "+" : ""}${(d * 100).toFixed(1)}%`;

const median = (xs: number[]) => {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

const maxAbs = (xs: number[]) =>
  xs.length === 0
    ? null
    : xs.reduce((a, b) => (Math.abs(b) > Math.abs(a) ? b : a));

export type CalibrationRun = {
  rows: CalibrationRow[];
  /** The endpoint rate-limited us: the rows stop there. */
  rateLimited: boolean;
  requested: number;
  apiUrl: string;
  /** Model base priority price, micro-lamports per CU. */
  basePrice: number;
};

/**
 * Both sides fill the first call to the cap. Its tx count matches whatever
 * the model packs, so the row says nothing about the shape.
 */
export const capped = (row: CalibrationRow): boolean =>
  !!row.endpoint &&
  row.endpoint.hasMore &&
  row.endpoint.txs === ASSUMPTIONS.maxTxsPerCall &&
  row.model.calls.length > 1 &&
  row.model.calls[0] === ASSUMPTIONS.maxTxsPerCall;

export const renderCalibration = (run: CalibrationRun): string => {
  const built = run.rows.filter((r) => r.endpoint);
  const errors = run.rows.filter((r) => r.error);
  const both = built.filter(comparable);
  const shaped = built.filter((r) => !capped(r));
  const cappedRows = built.length - shaped.length;
  const firstCallMatch = shaped.filter(
    (r) => (r.model.calls[0] ?? 0) === r.endpoint!.txs
  ).length;
  const tipMatch = shaped.filter(
    (r) => (r.model.calls[0] ?? 0) > 1 === r.endpoint!.tip
  ).length;
  const hasMoreMatch = shaped.filter(
    (r) => r.model.calls.length > 1 === r.endpoint!.hasMore
  ).length;
  const sigs = built.flatMap((r) => r.endpoint!.signaturesPerTx);
  const sigsOff = sigs.filter((s) => s !== ASSUMPTIONS.signaturesPerTx).length;
  const cuDrift = both
    .map((r) => drift(r.model.computeUnits, r.endpoint!.computeUnits))
    .filter((d): d is number => d !== null);
  const feeDrift = both
    .map((r) =>
      drift(modelFee(r.model, r.endpoint!.computeUnitPrice), r.endpoint!.fee)
    )
    .filter((d): d is number => d !== null);
  const prices = built.map((r) => r.endpoint!.computeUnitPrice);
  const priceDrift = drift(run.basePrice, median(prices) ?? 0);

  const lines = [
    "# Calibration against the migrate endpoint",
    "",
    `Endpoint: ${run.apiUrl}. Requested ${run.requested} wallets, built ${built.length}, failed ${errors.length}.`,
    run.rateLimited
      ? "**The endpoint rate-limited the run. The rows stop there; no retry.**"
      : "",
    "",
    "The deployed endpoint can differ from this branch. It reads splits from its database, not the chain.",
    "Each wallet goes to a fresh throwaway destination, so the model assumes the destination has no ATAs.",
    "The model view leaves out what the endpoint does not build: source top-ups and the second pass.",
    "Nothing was submitted. The signed transactions were not stored.",
    "",
    "## Shape",
    "",
    cappedRows > 0
      ? `${cappedRows} ${cappedRows === 1 ? "wallet fills" : "wallets fill"} the first call to ${ASSUMPTIONS.maxTxsPerCall} transactions on both sides. Their shape matches by construction, so the first three checks leave them out. The wallet table shows what their first call included.`
      : "",
    "",
    "| Check | Match |",
    "| --- | --- |",
    `| Transactions in the first call | ${firstCallMatch}/${shaped.length} |`,
    `| Jito tip in the first call | ${tipMatch}/${shaped.length} |`,
    `| More calls needed (hasMore) | ${hasMoreMatch}/${shaped.length} |`,
    `| Signatures per transaction = ${ASSUMPTIONS.signaturesPerTx} | ${
      sigs.length - sigsOff
    }/${sigs.length} |`,
    "",
    "## Drift, (endpoint - model) / model",
    "",
    `Over ${both.length} wallets that need one call on both sides. The fee uses the endpoint's CU price, so it measures transactions and compute units only. It leaves out the Jito tip itself and rent.`,
    "",
    "| Measure | Median | Largest |",
    "| --- | --- | --- |",
    `| Compute units (CU limit) | ${pct(median(cuDrift))} | ${pct(
      maxAbs(cuDrift)
    )} |`,
    `| Fee (estimatedSolFee) | ${pct(median(feeDrift))} | ${pct(
      maxAbs(feeDrift)
    )} |`,
    `| CU price vs model base ${run.basePrice} µL/CU | ${pct(
      priceDrift
    )} (median ${median(prices) ?? "n/a"}) | |`,
    "",
    "## Wallets",
    "",
    "Fee and CU compare only for one call on both sides. First call: hotspots and tokens the endpoint put in its first call, of those sent.",
    "",
    "| Wallet | Shape | Txs model/endpoint | Tip | hasMore | First call | CU model/endpoint | Fee model/endpoint | Warnings | Error |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    ...run.rows.map((r) => {
      const e = r.endpoint;
      const m = r.model;
      return `| ${r.owner} | ${r.shape} | ${m.calls[0] ?? 0}/${
        e?.txs ?? "-"
      } | ${e ? (e.tip ? "yes" : "no") : "-"} | ${
        e ? (e.hasMore ? `yes${capped(r) ? ", capped" : ""}` : "no") : "-"
      } | ${
        e
          ? `hotspots ${e.hotspotsSent - e.hotspotsLeft}/${
              e.hotspotsSent
            }, tokens ${e.tokensSent - e.tokensLeft}/${e.tokensSent}`
          : "-"
      } | ${
        comparable(r)
          ? `${m.computeUnits}/${e!.computeUnits}`
          : `- (model ${m.calls.length} calls)`
      } | ${
        comparable(r) ? `${modelFee(m, e!.computeUnitPrice)}/${e!.fee}` : "-"
      } | ${e?.warnings.length ?? 0} | ${
        r.error ? `${r.error.code} ${r.error.message}`.replace(/\|/g, "/") : ""
      } |`;
    }),
    "",
  ];
  const warnings = built.flatMap((r) => r.endpoint!.warnings);
  if (warnings.length > 0) {
    const counts = new Map<string, number>();
    for (const w of warnings) counts.set(w, (counts.get(w) ?? 0) + 1);
    lines.push("## Endpoint warnings", "");
    for (const [w, n] of counts) lines.push(`- ${n}× ${w}`);
    lines.push("");
  }
  return lines.filter((l, i, a) => !(l === "" && a[i - 1] === "")).join("\n");
};
