import fs from "fs";
import { SendOutcome } from "./send";

/**
 * The --commit record: append-only JSONL, one line per migrate call and one
 * per wallet outcome. Each line is written synchronously before the run goes
 * on, so a crash loses at most the line in flight. No emails and no tx bytes.
 */

export type WalletOutcome =
  | "migrated"
  | "already-migrated"
  /** Needs a person: see reason. */
  | "manual"
  /** Left for the next run: see reason. */
  | "skipped"
  | "failed";

export type RunEvent =
  | {
      event: "start";
      apiUrl: string;
      feePayer: string;
      concurrency: number;
      limit: number | null;
      wallets: number;
    }
  | {
      event: "bundle";
      owner: string;
      destination: string;
      /** 1 for the first migrate call of the wallet, then 2, 3 … */
      call: number;
      txs: number;
      outcome: SendOutcome["kind"];
      signatures: string[];
      error?: string;
      hasMore: boolean;
    }
  | {
      event: "wallet";
      owner: string;
      outcome: WalletOutcome;
      destination?: string;
      reason?: string;
    }
  | { event: "stop"; reason: string }
  | { event: "end"; counts: Record<string, number> };

const EMAIL_LIKE = /[^\s"]*@[^\s"]*/g;

type Write = (path: string, data: string) => void;

export class RunLog {
  private readonly path: string;
  private readonly run: string;
  private readonly write: Write;
  private readonly now: () => Date;

  constructor(
    path: string,
    run: string,
    write: Write = fs.appendFileSync,
    now: () => Date = () => new Date()
  ) {
    this.path = path;
    this.run = run;
    this.write = write;
    this.now = now;
  }

  append(event: RunEvent): void {
    const line = JSON.stringify({
      ts: this.now().toISOString(),
      run: this.run,
      ...event,
    }).replace(EMAIL_LIKE, "[redacted]");
    this.write(this.path, `${line}\n`);
  }
}

export type RunLogSummary = {
  /** The last outcome of each owner. */
  wallets: Record<string, number>;
  bundles: Record<string, number>;
  /** Lines that do not parse, such as one cut off by a crash. */
  unreadable: number;
};

export const summarizeRunLog = (text: string): RunLogSummary => {
  const last = new Map<string, string>();
  const bundles: Record<string, number> = {};
  let unreadable = 0;
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    let e: { event?: string; owner?: string; outcome?: string };
    try {
      e = JSON.parse(line);
    } catch {
      unreadable += 1;
      continue;
    }
    if (e.event === "bundle" && e.outcome)
      bundles[e.outcome] = (bundles[e.outcome] ?? 0) + 1;
    if (e.event === "wallet" && e.owner && e.outcome)
      last.set(e.owner, e.outcome);
  }
  const wallets: Record<string, number> = {};
  for (const outcome of last.values())
    wallets[outcome] = (wallets[outcome] ?? 0) + 1;
  return { wallets, bundles, unreadable };
};
