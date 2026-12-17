import { Classification, EdgeCaseSignal, WalletStatus } from "./classify";
import { Lamports, lamports } from "./overview";
import { PrivyResult } from "./privy";

export type ReportRow = {
  line: number;
  email: string;
  magicWallet: string;
  privy?: PrivyResult;
} & (
  | {
      classification: Classification;
      /** What the migrate endpoint would leave behind, as manual.csv words it. */
      leftovers?: string;
    }
  | { error: string }
);

/**
 * Quotes a CSV field when it needs it. A field that a spreadsheet would read
 * as a formula gets a leading apostrophe.
 */
export const csvField = (value: string | number): string => {
  let text = String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

export const csvLine = (fields: (string | number)[]): string =>
  fields.map(csvField).join(",") + "\n";

const usd = (n: number) => `$${n.toFixed(2)}`;

export const sol = (amount: Lamports) => `${(amount / 1e9).toFixed(9)} SOL`;

/** The total, the max and the median of the amounts, or null with none. */
const lamportSpread = (
  amounts: Lamports[]
): { total: Lamports; max: Lamports; median: Lamports } | null => {
  if (amounts.length === 0) return null;
  const sorted = [...amounts].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return {
    total: lamports(sorted.reduce((a, b) => a + b, 0)),
    max: sorted[sorted.length - 1],
    median:
      sorted.length % 2
        ? sorted[mid]
        : lamports((sorted[mid - 1] + sorted[mid]) / 2),
  };
};

const describeSignal = (s: EdgeCaseSignal): string =>
  s.kind === "token"
    ? `${s.program === "token-2022" ? "token-2022" : "token"} ${s.mint} ${usd(
        s.usd
      )}`
    : `nft ${s.interface} ${s.id}${s.name ? ` "${s.name}"` : ""}`;

export const EDGE_CASES_HEADER = csvLine([
  "line",
  "email",
  "magic_wallet",
  "total_usd",
  "other_usd",
  "hotspots",
  "positions",
  "claim_payer_lamports",
  "signals",
]);

export const edgeCaseCsvLine = (
  row: ReportRow & { classification: Classification }
): string =>
  csvLine([
    row.line,
    row.email,
    row.magicWallet,
    row.classification.usd.total.toFixed(2),
    row.classification.usd.other.toFixed(2),
    row.classification.hotspots,
    row.classification.positions,
    row.classification.claimPayerStranded,
    row.classification.signals.map(describeSignal).join("; "),
  ]);

const STATUS_RANK: Record<WalletStatus, number> = {
  "already-migrated": 0,
  "happy-path": 1,
  manual: 2,
  "edge-case": 3,
};

type MintTally = { holders: number; usd: number };

/** A zero count for every wallet status. */
const zeroByStatus = (): Record<WalletStatus, number> => ({
  "already-migrated": 0,
  "happy-path": 0,
  "edge-case": 0,
  manual: 0,
});

const tally = (map: Map<string, MintTally>, key: string, value = 0) => {
  const t = map.get(key) ?? { holders: 0, usd: 0 };
  t.holders++;
  t.usd += value;
  map.set(key, t);
};

/** Totals over every Magic wallet in a run, for summary.md. */
export class RunSummary {
  wallets = 0;
  errors = 0;
  readonly byStatus: Record<WalletStatus, number> = zeroByStatus();
  /** Wallets the migrate endpoint would leave holdings in. */
  withLeftovers = 0;
  readonly usd = { sol: 0, happyPath: 0, other: 0 };
  hotspots = 0;
  positions = 0;
  welcomePacks = 0;
  heliumNfts = 0;
  spamNfts = 0;
  destinationsSelf = 0;
  destinationsOther = 0;
  walletCrons = 0;
  /** claim_payer lamports per wallet that strands some. In no SOL total. */
  private readonly claimPayerStranded: Lamports[] = [];
  /** claim_payer lamports per wallet with no cron. In no SOL total. */
  private readonly claimPayerOrphaned: Lamports[] = [];
  delegationBots = 0;
  /** Worst status per email; an email with a failed wallet is in errorEmails. */
  private readonly emails = new Map<string, WalletStatus>();
  private readonly errorEmails = new Set<string>();
  private readonly edgeTokens = new Map<string, MintTally>();
  private readonly edgeCollections = new Map<string, MintTally>();
  private readonly unpriced = new Map<string, MintTally>();
  /** Wallets that hold an ignored off-path mint, and those mints. Counts only. */
  private dustWallets = 0;
  private readonly dustMints = new Set<string>();
  private readonly leftoverKinds = new Map<string, MintTally>();

  add(row: ReportRow): void {
    this.wallets++;
    if ("error" in row) {
      this.errors++;
      this.errorEmails.add(row.email);
      return;
    }
    const c = row.classification;
    this.byStatus[c.status]++;
    const seen = this.emails.get(row.email);
    if (seen === undefined || STATUS_RANK[c.status] > STATUS_RANK[seen]) {
      this.emails.set(row.email, c.status);
    }
    this.usd.sol += c.usd.sol;
    this.usd.happyPath += c.usd.happyPath;
    this.usd.other += c.usd.other;
    this.hotspots += c.hotspots;
    this.positions += c.positions;
    this.welcomePacks += c.welcomePacks;
    this.heliumNfts += c.heliumNfts;
    this.spamNfts += c.spamNfts;
    this.destinationsSelf += c.destinationsSelf;
    this.destinationsOther += c.destinationsOther;
    if (c.walletCron) this.walletCrons++;
    if (c.claimPayerStranded > 0)
      this.claimPayerStranded.push(c.claimPayerStranded);
    if (c.claimPayerOrphaned > 0)
      this.claimPayerOrphaned.push(c.claimPayerOrphaned);
    this.delegationBots += c.delegationBots;
    for (const s of c.status === "edge-case" ? c.signals : []) {
      if (s.kind === "token") tally(this.edgeTokens, s.mint, s.usd);
      else if (s.kind === "nft")
        tally(
          this.edgeCollections,
          s.collection
            ? `${s.collectionName ?? "(unnamed)"} ${s.collection}`
            : "(no collection)"
        );
    }
    for (const mint of c.unpricedMints) tally(this.unpriced, mint);
    if (c.dustMints.length > 0) this.dustWallets++;
    for (const mint of c.dustMints) this.dustMints.add(mint);
    if (row.leftovers) {
      this.withLeftovers++;
      for (const part of row.leftovers.replace(/^leftovers: /, "").split(", "))
        tally(this.leftoverKinds, part.replace(/^\d+ /, ""));
    }
  }

  render(meta: {
    input: string;
    minUsd: number;
    edgeUsd: number;
    minLiquidity: number;
  }) {
    const emailStatus = zeroByStatus();
    for (const s of this.emails.values()) emailStatus[s]++;
    const top = (map: Map<string, MintTally>, withUsd: boolean, n = 25) => {
      const rows = [...map.entries()]
        .sort(([, a], [, b]) => b.usd - a.usd || b.holders - a.holders)
        .slice(0, n)
        .map(([key, t]) =>
          withUsd
            ? `| ${key} | ${t.holders} | ${usd(t.usd)} |`
            : `| ${key} | ${t.holders} |`
        );
      if (rows.length === 0) return "None.\n";
      const head = withUsd
        ? "| Key | Wallets | USD |\n|---|---:|---:|"
        : "| Key | Wallets |\n|---|---:|";
      const more = map.size > n ? `\n\n${map.size - n} more not shown.` : "";
      return `${head}\n${rows.join("\n")}${more}\n`;
    };
    const stranded = lamportSpread(this.claimPayerStranded);
    const orphaned = lamportSpread(this.claimPayerOrphaned);
    return `# Force migration dry run

Input: ${meta.input}
Generated: ${new Date().toISOString()}
Value threshold: ${usd(meta.minUsd)}. Edge-case threshold: ${usd(
      meta.edgeUsd
    )}. Prices below ${usd(meta.minLiquidity)} liquidity are ignored.

## Magic wallets

| Status | Wallets |
|---|---:|
| Already migrated | ${this.byStatus["already-migrated"]} |
| Happy path | ${this.byStatus["happy-path"]} |
| Edge case | ${this.byStatus["edge-case"]} |
| Read failed | ${this.errors} |
| Manual (leftovers only) | ${this.byStatus.manual} |
| **Total** | **${this.wallets}** |

## Emails

An email takes the worst status of its Magic wallets.

| Status | Emails |
|---|---:|
| Already migrated | ${emailStatus["already-migrated"]} |
| Happy path | ${emailStatus["happy-path"]} |
| Edge case | ${emailStatus["edge-case"]} |
| With a failed read | ${this.errorEmails.size} |
| Manual (leftovers only) | ${emailStatus.manual} |

## Value held

| Holding | Amount |
|---|---:|
| SOL | ${usd(this.usd.sol)} |
| Happy-path tokens (movable) | ${usd(this.usd.happyPath)} |
| Other priced tokens | ${usd(this.usd.other)} |
| Hotspot NFTs | ${this.hotspots} |
| Voting positions | ${this.positions} |
| Welcome packs | ${this.welcomePacks} |
| Helium Mobile promo and subscriber NFTs (dead, left in the Magic wallet) | ${this.heliumNfts} |
| Spam compressed NFTs (ignored) | ${this.spamNfts} |

Ignored dust: ${this.dustWallets} wallets hold ${
      this.dustMints.size
    } mints off the happy path that are worth less than ${usd(
      meta.edgeUsd
    )} or have no price. They are not moved and not listed.

## Rewards and automations

| Item | Count |
|---|---:|
| Hotspots paying the Magic wallet (reset on move) | ${this.destinationsSelf} |
| Hotspots paying another wallet (kept) | ${this.destinationsOther} |
| Wallets with a wallet-claim cron (torn down) | ${this.walletCrons} |
| Delegation claim bots (follow the position) | ${this.delegationBots} |

Stranded claim_payer SOL (not returned by teardown): ${sol(
      stranded?.total ?? lamports(0)
    )} across ${this.claimPayerStranded.length} wallets.${
      stranded
        ? ` Max ${sol(stranded.max)}, median ${sol(stranded.median)}.`
        : ""
    }

Orphaned claim_payer SOL (no cron, stranded before the move): ${sol(
      orphaned?.total ?? lamports(0)
    )} across ${this.claimPayerOrphaned.length} wallets.

## Manual after move (leftovers)

${this.withLeftovers} wallets keep holdings the migrate endpoint cannot move. The commit run lists them in manual.csv.

${top(this.leftoverKinds, false)}
## Edge-case tokens

${top(this.edgeTokens, true)}
## Edge-case NFT collections

${top(this.edgeCollections, false)}
## Unpriced mints off the happy path

Treated as worthless.

${top(this.unpriced, false)}`;
  }
}
