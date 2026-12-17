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
      /** The Jito bundle id, for a call sent as a bundle. */
      bundleId?: string;
      error?: string;
      hasMore: boolean;
    }
  | {
      /** What the migrate endpoint said it did not do in a call. */
      event: "warning";
      owner: string;
      destination: string;
      call: number;
      warnings: string[];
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

/** Redacts emails in every string value, so the line stays valid JSON. */
const redact = (value: unknown): unknown =>
  typeof value === "string"
    ? value.replace(EMAIL_LIKE, "[redacted]")
    : Array.isArray(value)
      ? value.map(redact)
      : value !== null && typeof value === "object"
        ? Object.fromEntries(
            Object.entries(value).map(([k, v]) => [k, redact(v)])
          )
        : value;

type Write = (path: string, data: string) => void;

export class RunLog {
  private readonly path: string;
  private readonly run: string;
  private readonly write: Write;
  private readonly now: () => Date;

  constructor(
    path: string,
    run: string,
    write: Write = (p, data) => fs.appendFileSync(p, data, { mode: 0o600 }),
    now: () => Date = () => new Date()
  ) {
    this.path = path;
    this.run = run;
    this.write = write;
    this.now = now;
  }

  append(event: RunEvent): void {
    const line = JSON.stringify(
      redact({ ts: this.now().toISOString(), run: this.run, ...event })
    );
    this.write(this.path, `${line}\n`);
  }
}
