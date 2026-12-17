import { PublicKey, VersionedTransaction } from "@solana/web3.js";
import axios from "axios";
import { SOL_MINT } from "./classify";
import {
  movableCoreAssets,
  movableSolLamports,
  movableTokens,
} from "./movable";
import { WalletOverview } from "./overview";

/**
 * The calls to the deployed migrate endpoint: the base URL the run accepts,
 * the HTTP, the request the run sends and the errors the endpoint returns.
 */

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

export type HttpResponse = { status: number; data: unknown };

/** The HTTP the endpoint calls need. Tests inject a fake. */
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
  c: { owner: string; overview: WalletOverview; moveMints: Set<string> },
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
