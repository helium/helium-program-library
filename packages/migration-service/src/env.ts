import os from "os";

process.env.ANCHOR_WALLET =
  process.env.ANCHOR_WALLET || os.homedir() + "/.config/solana/id.json";

export const SOLANA_URL = process.env.SOLANA_URL || "http://127.0.0.1:8899";

export const LAZY_TRANSACTIONS_NAME = process.env.NAME || "helium";

export const MIGRATE_THROTTLE_PERCENTAGE =
  Number(process.env.MIGRATE_THROTTLE_PERCENTAGE) || 0;

// An unset variable gives `fallback`. A set one must be decimal digits only,
// so an empty value is refused and does not read as 0.
const nonNegativeInteger = (name: string, fallback: number) => {
  const value = process.env[name];
  if (value === undefined) return fallback;
  const parsed = Number(value);
  if (!/^[0-9]+$/.test(value) || !Number.isSafeInteger(parsed)) {
    throw new Error(`${name} must be an integer of 0 or more`);
  }
  return parsed;
};

// Requests one source wallet may make to /ledger/migrate in 24 hours. One
// request returns every transaction for the wallet, so the default of 5 is
// one migration and four more attempts after a failed or expired one. A value
// of 0 turns the route off.
export const LEDGER_MIGRATE_MAX_PER_DAY = nonNegativeInteger(
  "LEDGER_MIGRATE_MAX_PER_DAY",
  5
);

// Fee payer lamports all /ledger/migrate requests together may cost in 24
// hours. The default is 1 SOL (1_000_000_000 lamports). The cost counts the
// rent of every token account a request funds and none of the rent that comes
// back, so this is the most the fee payer can lose to this route in a day.
export const LEDGER_MIGRATE_DAILY_LAMPORTS = BigInt(
  nonNegativeInteger("LEDGER_MIGRATE_DAILY_LAMPORTS", 1_000_000_000)
);

// Requests one client address may have pending at a time. A request is pending
// while its transactions can still land.
export const LEDGER_MIGRATE_MAX_PENDING_PER_IP = nonNegativeInteger(
  "LEDGER_MIGRATE_MAX_PENDING_PER_IP",
  3
);

// Proxies between the client and this service. The client address is read
// from the forwarded header that many hops back. The default of 1 is the
// ingress.
export const TRUST_PROXY_HOPS = nonNegativeInteger("TRUST_PROXY_HOPS", 1);
