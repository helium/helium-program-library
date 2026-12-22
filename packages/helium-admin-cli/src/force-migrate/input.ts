import { PublicKey } from "@solana/web3.js";
import { parse } from "csv-parse/sync";

const EMAIL_COLUMN = "email";
const WALLETS_COLUMN = "magic_wallet_addresses";
const WALLET_SEPARATOR = ";";

/** Lowercased and trimmed. Privy matches emails in lowercase. */
export type Email = string & { readonly __brand: "Email" };

export const toEmail = (raw: string): Email =>
  raw.trim().toLowerCase() as Email;

export type MagicWalletRow = {
  /** 1-based line in the input file, header included. */
  line: number;
  email: Email;
  magicWallet: PublicKey;
  /** Every input column other than the email and the wallet addresses. */
  columns: Record<string, string>;
};

export type RejectedRow = { line: number; reason: string };

const toPublicKey = (value: string): PublicKey | null => {
  try {
    return new PublicKey(value);
  } catch {
    return null;
  }
};

/**
 * Parses the Magic wallet list into one row per (email, Magic wallet). A
 * Magic wallet listed under several emails has no single World wallet to go
 * to, so all of its rows are rejected.
 */
export const parseMagicWalletCsv = (
  text: string
): { rows: MagicWalletRow[]; rejected: RejectedRow[] } => {
  const records: {
    record: Record<string, string>;
    info: { lines: number; invalid_field_length: number };
  }[] = parse(text, {
    columns: (header: string[]) => {
      for (const required of [EMAIL_COLUMN, WALLETS_COLUMN]) {
        if (!header.includes(required)) {
          throw new Error(`Input has no "${required}" column`);
        }
      }
      return header;
    },
    skip_empty_lines: true,
    trim: true,
    info: true,
    relax_column_count: true,
  });

  const candidates: MagicWalletRow[] = [];
  const rejected: RejectedRow[] = [];
  // csv-parse counts ragged records across the file, so a rise marks one.
  let raggedSoFar = 0;
  records.forEach(({ record, info }) => {
    // The file line, blank lines included.
    const line = info.lines;
    if (info.invalid_field_length > raggedSoFar) {
      raggedSoFar = info.invalid_field_length;
      rejected.push({ line, reason: "column-count" });
      return;
    }
    const {
      [EMAIL_COLUMN]: rawEmail,
      [WALLETS_COLUMN]: rawWallets,
      ...columns
    } = record;
    const email = toEmail(rawEmail);
    if (!email) {
      rejected.push({ line, reason: "no email" });
      return;
    }
    const addresses = rawWallets
      .split(WALLET_SEPARATOR)
      .map((a) => a.trim())
      .filter(Boolean);
    if (addresses.length === 0) {
      rejected.push({ line, reason: "no Magic wallet address" });
      return;
    }
    for (const address of addresses) {
      const magicWallet = toPublicKey(address);
      if (!magicWallet) {
        rejected.push({ line, reason: `not a public key: ${address}` });
        continue;
      }
      candidates.push({ line, email, magicWallet, columns });
    }
  });

  const emailsByWallet = new Map<string, Set<Email>>();
  for (const { magicWallet, email } of candidates) {
    const key = magicWallet.toBase58();
    emailsByWallet.set(key, (emailsByWallet.get(key) ?? new Set()).add(email));
  }
  const seen = new Set<string>();
  const rows: MagicWalletRow[] = [];
  for (const row of candidates) {
    const key = row.magicWallet.toBase58();
    if (emailsByWallet.get(key)!.size > 1) {
      rejected.push({
        line: row.line,
        reason: `Magic wallet ${key} is listed under several emails`,
      });
      continue;
    }
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push(row);
  }
  rejected.sort((x, y) => x.line - y.line);
  return { rows, rejected };
};
