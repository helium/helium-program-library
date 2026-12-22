import { sleep } from "@helium/spl-utils";
import axios, { AxiosError } from "axios";
import { toEmail } from "./input";

/**
 * What Privy holds for one email. Read only: the lookup never creates a user
 * or a wallet.
 *
 * - existing: a Privy user with a Solana wallet. The client uses the first.
 * - no-wallet: a Privy user without a Solana wallet.
 * - new: no Privy user. The migration would create one.
 * - unknown: no credentials, or the lookup failed.
 */
export type PrivyResult =
  | { kind: "existing"; wallet: string; solanaWallets: number }
  | { kind: "no-wallet" }
  | { kind: "new" }
  | { kind: "unknown"; reason: string };

export type PrivyLookup = (email: string) => Promise<PrivyResult>;

export const PRIVY_API = "https://api.privy.io/v1";
const ATTEMPTS = 4;
const RETRY_DELAY_MS = 1000;

/**
 * Reads a Privy user object's embedded Solana wallets, in link order. The
 * World app migrates to the first embedded wallet. A linked external wallet
 * (Phantom and the like) is not one of them.
 */
export const solanaWallets = (user: any): string[] =>
  (user?.linked_accounts ?? [])
    .filter(
      (a: any) =>
        a.type === "wallet" &&
        a.chain_type === "solana" &&
        a.wallet_client_type === "privy"
    )
    .map((a: any) => a.address as string);

export const privyResult = (user: any): PrivyResult => {
  const wallets = solanaWallets(user);
  return wallets.length === 0
    ? { kind: "no-wallet" }
    : { kind: "existing", wallet: wallets[0], solanaWallets: wallets.length };
};

/**
 * Privy REST lookup by email (POST /v1/users/email/address). A 404 means no
 * user. A 429 or 5xx runs again with backoff.
 */
export const privyRestLookup =
  (appId: string, appSecret: string): PrivyLookup =>
  async (email) => {
    for (let attempt = 1; ; attempt++) {
      try {
        const { data } = await axios.post(
          `${PRIVY_API}/users/email/address`,
          { address: email },
          {
            auth: { username: appId, password: appSecret },
            headers: { "privy-app-id": appId },
          }
        );
        return privyResult(data);
      } catch (e) {
        const status = (e as AxiosError).response?.status;
        if (status === 404) return { kind: "new" };
        const retry = status === 429 || (status ?? 500) >= 500;
        if (!retry || attempt >= ATTEMPTS) {
          return {
            kind: "unknown",
            reason: status ? `HTTP ${status}` : (e as Error).message,
          };
        }
        await sleep(RETRY_DELAY_MS * 2 ** (attempt - 1));
      }
    }
  };

/** Without credentials every email is unknown. */
export const noPrivyLookup: PrivyLookup = () =>
  Promise.resolve({ kind: "unknown", reason: "no Privy credentials" });

/** One lookup per email, lowercased, as the client signs in with it. */
export class PrivyCache {
  private readonly results = new Map<string, Promise<PrivyResult>>();

  constructor(private readonly lookup: PrivyLookup) {}

  get(email: string): Promise<PrivyResult> {
    const key = toEmail(email);
    let result = this.results.get(key);
    if (!result) this.results.set(key, (result = this.lookup(key)));
    return result;
  }
}
