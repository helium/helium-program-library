import { PrivyCredentials } from "./credentials";
import { axiosHeaderHttp, HeaderHttp } from "./express";
import { solanaWallets } from "./privy";

/**
 * The World wallet a --commit run sends one owner's assets to. Unlike the
 * dry-run lookup, this creates the Privy user or its Solana wallet when they
 * do not exist. No retries: the next run picks up what this one left.
 */

const PRIVY_API = "https://api.privy.io/v1";

export type DestinationStep = "lookup" | "create-user" | "create-wallet";

export type Destination =
  | { kind: "ok"; wallet: string; created: "user" | "wallet" | null }
  /** World would pick a wallet we cannot be sure of. */
  | { kind: "manual"; reason: "multiple-solana-wallets" }
  /** Our credentials were refused. The run must stop. */
  | { kind: "auth"; status: number }
  /** Privy rate limited us. The run must stop. */
  | { kind: "rate-limited" }
  | { kind: "error"; step: DestinationStep; status: number };

const headersOf = ({ appId, appSecret }: PrivyCredentials) => ({
  "Content-Type": "application/json",
  Authorization: `Basic ${Buffer.from(`${appId}:${appSecret}`).toString(
    "base64"
  )}`,
  "privy-app-id": appId,
});

const failure = (step: DestinationStep, status: number): Destination => {
  if (status === 401 || status === 403) return { kind: "auth", status };
  if (status === 429) return { kind: "rate-limited" };
  return { kind: "error", step, status };
};

/** The one Solana wallet of a user Privy returned, or why there is none. */
const walletOf = (
  user: unknown,
  step: DestinationStep,
  status: number,
  created: "user" | "wallet" | null
): Destination => {
  const wallets = solanaWallets(user);
  if (wallets.length > 1)
    return { kind: "manual", reason: "multiple-solana-wallets" };
  if (wallets.length === 0) return { kind: "error", step, status };
  return { kind: "ok", wallet: wallets[0], created };
};

type Lookup =
  | { kind: "found"; user: { id?: string } }
  | { kind: "none" }
  | { kind: "failed"; result: Destination };

const lookup = async (
  http: HeaderHttp,
  headers: Record<string, string>,
  email: string
): Promise<Lookup> => {
  const r = await http.post(
    `${PRIVY_API}/users/email/address`,
    { address: email },
    headers
  );
  if (r.status === 404) return { kind: "none" };
  if (r.status !== 200)
    return { kind: "failed", result: failure("lookup", r.status) };
  return { kind: "found", user: (r.data ?? {}) as { id?: string } };
};

export const ensureDestination = async (
  http: HeaderHttp,
  creds: PrivyCredentials,
  rawEmail: string
): Promise<Destination> => {
  const email = rawEmail.trim().toLowerCase();
  const headers = headersOf(creds);

  let found = await lookup(http, headers, email);
  if (found.kind === "failed") return found.result;

  if (found.kind === "none") {
    const r = await http.post(
      `${PRIVY_API}/users`,
      {
        linked_accounts: [{ type: "email", address: email }],
        wallets: [{ chain_type: "solana" }],
      },
      headers
    );
    if (r.status === 200 || r.status === 201)
      return walletOf(r.data, "create-user", r.status, "user");
    if (r.status !== 400 && r.status !== 409 && r.status !== 422)
      return failure("create-user", r.status);
    // Privy does not document its duplicate-email error. Someone may have
    // signed up since the lookup: look again before giving up.
    found = await lookup(http, headers, email);
    if (found.kind === "failed") return found.result;
    if (found.kind === "none") return failure("create-user", r.status);
  }

  const existing = walletOf(found.user, "lookup", 200, null);
  if (existing.kind !== "error") return existing;

  const id = found.user.id;
  if (!id) return { kind: "error", step: "lookup", status: 200 };
  const r = await http.post(
    `${PRIVY_API}/users/${encodeURIComponent(id)}/wallets`,
    { wallets: [{ chain_type: "solana" }] },
    headers
  );
  if (r.status !== 200 && r.status !== 201)
    return failure("create-wallet", r.status);
  return walletOf(r.data, "create-wallet", r.status, "wallet");
};

/** ensureDestination over real HTTP. */
export const privyDestination =
  (creds: PrivyCredentials, http: HeaderHttp = axiosHeaderHttp) =>
  (email: string) =>
    ensureDestination(http, creds, email);
