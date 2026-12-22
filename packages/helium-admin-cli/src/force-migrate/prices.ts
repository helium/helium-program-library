import { chunks, sleep } from "@helium/spl-utils";
import axios from "axios";

const JUPITER_IDS_LIMIT = 50;
const RATE_LIMIT_RETRIES = 8;
const RATE_LIMIT_BASE_MS = 1000;

/**
 * Jupiter's keyless limit is low, so a 429 or 5xx waits longer than
 * `withTransientRetry` does: Retry-After when sent, else 1 s doubling.
 * A run with missing prices would misclassify wallets, so it fails instead.
 */
const getWithBackoff = async <T>(call: () => Promise<T>): Promise<T> => {
  for (let retry = 0; ; retry++) {
    try {
      return await call();
    } catch (error) {
      const status = axios.isAxiosError(error)
        ? error.response?.status
        : undefined;
      const retryable = status === undefined || status === 429 || status >= 500;
      if (retry >= RATE_LIMIT_RETRIES || !retryable) {
        // A thrown AxiosError carries the request headers, API key included.
        throw new Error(
          `Jupiter price lookup failed: ${
            status ?? (error as { code?: string }).code ?? "unknown error"
          }`
        );
      }
      const after = Number(
        axios.isAxiosError(error) && error.response?.headers?.["retry-after"]
      );
      await sleep(
        after > 0 ? after * 1000 : RATE_LIMIT_BASE_MS * 2 ** Math.min(retry, 5)
      );
    }
  }
};

export type Price = {
  usd: number;
  /** Jupiter's liquidity estimate for the mint, in USD. */
  liquidity: number;
};

/** USD prices by mint. A mint that is absent has no usable price. */
export type Prices = ReadonlyMap<string, Price>;

export type PriceFetcher = (mints: string[]) => Promise<Map<string, Price>>;

/** Jupiter Price API v3, at most 50 mints per request. */
export const jupiterPriceFetcher =
  (apiUrl: string, apiKey?: string): PriceFetcher =>
  async (mints) => {
    const prices = new Map<string, Price>();
    for (const ids of chunks(mints, JUPITER_IDS_LIMIT)) {
      const { data } = await getWithBackoff(() =>
        axios.get(`${apiUrl}/price/v3`, {
          params: { ids: ids.join(",") },
          headers: apiKey ? { "x-api-key": apiKey } : {},
        })
      );
      for (const [mint, entry] of Object.entries<any>(data ?? {})) {
        if (typeof entry?.usdPrice !== "number" || !(entry.usdPrice > 0))
          continue;
        prices.set(mint, {
          usd: entry.usdPrice,
          liquidity: Number(entry.liquidity ?? 0),
        });
      }
    }
    return prices;
  };

/**
 * Asks for each mint until the price source returns it; a mint the response
 * leaves out is asked again on every load. A price below `minLiquidity` is dropped, because
 * a spam token can quote any price from an empty pool.
 */
export class PriceCache {
  private readonly prices = new Map<string, Price>();
  private readonly asked = new Set<string>();

  constructor(
    private readonly fetch: PriceFetcher,
    private readonly minLiquidity: number
  ) {}

  async load(mints: Iterable<string>): Promise<Prices> {
    const missing = [...new Set(mints)].filter((m) => !this.asked.has(m));
    if (missing.length > 0) {
      const fetched = await this.fetch(missing);
      for (const mint of missing) {
        const price = fetched.get(mint);
        // A mint the response left out is asked again on the next load.
        if (!price) continue;
        this.asked.add(mint);
        if (price.liquidity >= this.minLiquidity) this.prices.set(mint, price);
      }
    }
    return this.prices;
  }
}
