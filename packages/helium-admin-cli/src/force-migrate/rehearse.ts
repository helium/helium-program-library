import {
  AddressLookupTableAccount,
  Connection,
  PublicKey,
  VersionedTransaction,
} from "@solana/web3.js";
import {
  EndpointError,
  errorOf,
  HttpResponse,
  isRateLimited,
  migrateRequest,
  MigrateResponse,
  RateLimited,
  shapeOf,
} from "./calibrate";
import {
  Assessment,
  decode,
  leftovers,
  ManualHotspot,
  pending,
} from "./commit";
import { vetTx } from "./express";
import { mintsToMove, movableSolLamports } from "./fees";
import { PrivyResult } from "./privy";
import { checkRecipients, lookupTableKeys } from "./recipients";
import { csvLine } from "./report";
import { redact, short } from "./send";

/**
 * The --rehearse run. It asks the migrate endpoint for the transactions of a
 * wallet, runs the checks of --commit on them, and simulates them. It signs
 * nothing, sends nothing and writes nothing to Privy. A wallet without a
 * World wallet is rehearsed to a stand-in key that is made for the call and
 * then dropped.
 *
 * Every dependency is an argument: tests run all of it against fakes.
 */

/** The result of simulateTransaction for one transaction. */
export type Simulation = {
  err: unknown;
  logs: string[] | null;
  unitsConsumed?: number;
};

export type RehearseDeps = {
  /** The pinned fee payer. Never taken from a response. */
  feePayer: PublicKey;
  /** Below the endpoint's limit of 30 calls per pair per hour. */
  maxCallsPerWallet: number;
  minUsd: number;
  /** Rent-exempt minimum of a 0-byte account. Read once per run. */
  zeroByteRentLamports: number;
  /** A fresh public key with no account behind it. Never kept. */
  standIn(): PublicKey;
  /** Throws RateLimited. */
  entityKeys(owner: string): Promise<string[] | EndpointError>;
  lamports(key: PublicKey): Promise<number>;
  /** The mints the destination has an associated token account for. */
  destinationMints(destination: PublicKey): Promise<string[]>;
  migrate(body: unknown): Promise<HttpResponse>;
  /** A lookup table as it is on chain, or null when there is none. */
  lookupTable(key: PublicKey): Promise<AddressLookupTableAccount | null>;
  /** Simulates without signature checks. Sends nothing. */
  simulate(tx: VersionedTransaction): Promise<Simulation>;
  pacer: { take(): Promise<void> };
};

/** One wallet as the dry run read it, and the Privy lookup of its email. */
export type RehearseWallet = {
  line: number;
  owner: PublicKey;
  assessment: Assessment;
  privy: PrivyResult | undefined;
};

export type RehearseDestination =
  | { kind: "privy"; wallet: string }
  | { kind: "stand-in" };

/**
 * How the rehearsal of one wallet ended.
 *
 * - clean: every transaction passed the checks and the simulation.
 * - warnings: as clean, and the endpoint gave warnings or manual hotspots.
 * - fault: a transaction failed the vet or the recipient check.
 * - simulation-failed: a transaction failed its simulation.
 * - error: a request or a read failed, or the response was not usable.
 * - skipped: the run stopped, or the wallet reached the call cap.
 * - no-call: the wallet has no work for the endpoint.
 */
export type RehearseOutcome =
  | "clean"
  | "warnings"
  | "fault"
  | "simulation-failed"
  | "error"
  | "skipped"
  | "no-call";

/** The first transaction of a wallet that failed its simulation. */
export type SimulationFailure = {
  /** The position among the wallet's transactions, from 1. */
  tx: number;
  error: string;
  /** The last log lines. API keys are redacted. */
  logs: string[];
};

export type RehearseRow = {
  line: number;
  owner: string;
  destination: RehearseDestination;
  outcome: RehearseOutcome;
  reason: string | null;
  calls: number;
  txs: number;
  computeUnits: number;
  /** The sum of estimatedSolFee over the calls. */
  feeLamports: number;
  warnings: string[];
  manualHotspots: ManualHotspot[];
  /** Vet failures and recipient refusals. */
  faults: string[];
  simulation: SimulationFailure | null;
  /**
   * Transactions that failed their simulation after the first failure. A
   * simulation does not keep the effects of the transactions before it, so
   * these depend on an earlier transaction and are not faults.
   */
  dependentTxs: number;
};

/** --rehearse runs alone. Null when the flags are right. */
export const rehearseFlagsFault = (flags: {
  rehearse: boolean;
  commit: boolean;
  calibrate: number;
}): string | null =>
  flags.rehearse && (flags.commit || flags.calibrate > 0)
    ? "--rehearse does not mix with --commit or --calibrate."
    : null;

/**
 * The live simulation. No signature is checked, so the Magic wallet does not
 * sign, and the blockhash is replaced, so an old one does not fail the run.
 */
export const rpcSimulate =
  (connection: Connection) =>
  async (tx: VersionedTransaction): Promise<Simulation> => {
    const { value } = await connection.simulateTransaction(tx, {
      sigVerify: false,
      replaceRecentBlockhash: true,
      commitment: "confirmed",
    });
    return {
      err: value.err,
      logs: value.logs,
      unitsConsumed: value.unitsConsumed,
    };
  };

/** Shared by all workers. Set once; the first reason wins. */
export class RehearseStop {
  reason: string | null = null;

  stop(reason: string) {
    if (this.reason === null) this.reason = reason;
  }
}

const LOG_TAIL_LINES = 8;
const LINE_MAX = 200;

/** The work lists of a migrate body. The wallets are pinned apart. */
const workLists = (body: Record<string, unknown>) =>
  JSON.stringify([body.hotspots, body.tokens, body.coreAssets]);

/**
 * Rehearses one Magic wallet. Checks the stop flag only before a call: once a
 * call is made, its transactions are checked and simulated.
 */
export const rehearseWallet = async (
  deps: RehearseDeps,
  stop: RehearseStop,
  wallet: RehearseWallet
): Promise<RehearseRow> => {
  const owner = wallet.owner;
  const ownerStr = owner.toBase58();
  const { assessment } = wallet;
  const { overview, classification } = assessment;
  const privy = wallet.privy?.kind === "existing" ? wallet.privy.wallet : null;

  let calls = 0;
  let txs = 0;
  let computeUnits = 0;
  let feeLamports = 0;
  const warnings = new Set<string>();
  const manualHotspots = new Map<string, string>();
  const faults = new Set<string>();
  let simulation: SimulationFailure | null = null;
  let dependentTxs = 0;
  const row = (
    outcome: RehearseOutcome,
    reason: string | null
  ): RehearseRow => ({
    line: wallet.line,
    owner: ownerStr,
    destination: privy
      ? { kind: "privy", wallet: privy }
      : { kind: "stand-in" },
    outcome,
    reason,
    calls,
    txs,
    computeUnits,
    feeLamports,
    warnings: [...warnings],
    manualHotspots: [...manualHotspots].map(([entityKey, reason]) => ({
      entityKey,
      reason,
    })),
    faults: [...faults],
    simulation,
    dependentTxs,
  });
  /** The wallet ran to the end of its calls. */
  const finished = (reason: string | null = null) =>
    row(
      faults.size > 0
        ? "fault"
        : simulation
          ? "simulation-failed"
          : warnings.size > 0 || manualHotspots.size > 0
            ? "warnings"
            : "clean",
      reason
    );
  const noCall = (solBelowRent = false) =>
    row(
      "no-call",
      leftovers(overview, classification, solBelowRent) ?? "nothing to move"
    );

  if (stop.reason) return row("skipped", "stopped");
  if (!pending(assessment, deps.minUsd)) return noCall();
  if (privy === ownerStr) return row("no-call", "destination is the source");

  // A stand-in is a fresh key: it holds no lamports and no token accounts.
  const destination = privy ? new PublicKey(privy) : deps.standIn();
  const destStr = destination.toBase58();
  let destLamports = 0;
  let destinationMints: string[] = [];
  if (privy) {
    try {
      destLamports = await deps.lamports(destination);
    } catch (e) {
      return row("error", `destination balance: ${short(e)}`);
    }
    try {
      destinationMints = await deps.destinationMints(destination);
    } catch (e) {
      return row("error", `destination token accounts: ${short(e)}`);
    }
  }
  // SOL that would leave a new destination below rent cannot move.
  const solMovable =
    destLamports + movableSolLamports(overview) >= deps.zeroByteRentLamports;
  if (!pending(assessment, deps.minUsd, solMovable)) return noCall(!solMovable);

  let keys: string[] = [];
  if (
    overview.welcomePacks.length > 0 ||
    overview.assets.some((a) => a.hotspot)
  ) {
    let fetched: string[] | EndpointError;
    try {
      fetched = await deps.entityKeys(ownerStr);
    } catch (e) {
      if (e instanceof RateLimited) {
        stop.stop("rate-limited");
        return row("skipped", "rate-limited");
      }
      return row("error", `hotspots: ${short(e)}`);
    }
    if (!Array.isArray(fetched))
      return row("error", `hotspots ${fetched.code}`);
    keys = fetched;
  }

  const moveMints = mintsToMove(classification);
  let body: Record<string, unknown> = migrateRequest(
    {
      owner: ownerStr,
      overview,
      moveMints,
      shape: shapeOf(overview, moveMints),
    },
    keys,
    destination,
    solMovable
  );
  for (;;) {
    if (stop.reason) return row("skipped", "stopped");
    if (calls >= deps.maxCallsPerWallet) return row("skipped", "call cap");
    await deps.pacer.take();
    if (stop.reason) return row("skipped", "stopped");

    let r: HttpResponse;
    try {
      r = await deps.migrate(body);
    } catch (e) {
      return row("error", `migrate: ${short(e)}`);
    }
    calls += 1;
    if (isRateLimited(r)) {
      stop.stop("rate-limited");
      return row("skipped", "rate-limited");
    }
    if (r.status !== 200) return row("error", `migrate ${errorOf(r).code}`);
    const data = r.data as MigrateResponse;
    const decoded = decode(data);
    if (decoded.kind === "bad")
      return row("error", `response: ${decoded.reason}`);
    feeLamports += Number(data.estimatedSolFee?.amount ?? 0);
    for (const w of decoded.warnings) warnings.add(w);
    for (const h of decoded.manualHotspots)
      manualHotspots.set(h.entityKey, h.reason);

    if (decoded.txs.length > 0) {
      for (const tx of decoded.txs) {
        const vet = vetTx(tx, deps.feePayer, owner);
        if (vet) faults.add(`vet ${vet}`);
      }
      // Every instruction must pay an account of this migration.
      const tables: AddressLookupTableAccount[] = [];
      let missing: PublicKey | null = null;
      for (const key of lookupTableKeys(decoded.txs)) {
        let table: AddressLookupTableAccount | null;
        try {
          table = await deps.lookupTable(key);
        } catch (e) {
          return row("error", `lookup table: ${short(e)}`);
        }
        if (table) tables.push(table);
        else missing ??= key;
      }
      if (missing)
        faults.add(`recipient: lookup table ${missing.toBase58()} not found`);
      else {
        const recipients = checkRecipients(decoded.txs, {
          source: owner,
          destination,
          feePayer: deps.feePayer,
          tables,
          splits: overview.splits,
          destinationMints,
          rewardDestinations: overview.rewardDestinations,
        });
        if (recipients.kind === "refused")
          faults.add(`recipient: ${recipients.reason}`);
      }
      for (const tx of decoded.txs) {
        let sim: Simulation;
        try {
          sim = await deps.simulate(tx);
        } catch (e) {
          return row("error", `simulate: ${short(e)}`);
        }
        txs += 1;
        computeUnits += sim.unitsConsumed ?? 0;
        if (sim.err === null || sim.err === undefined) continue;
        if (simulation) dependentTxs += 1;
        else
          simulation = {
            tx: txs,
            error: redact(JSON.stringify(sim.err)).slice(0, LINE_MAX),
            logs: (sim.logs ?? [])
              .slice(-LOG_TAIL_LINES)
              .map((l) => redact(l).slice(0, LINE_MAX)),
          };
      }
    }

    if (data.hasMore !== true || data.nextParams === undefined)
      return finished();
    // Never trust the wallets of a response.
    const next: Record<string, unknown> = {
      ...data.nextParams,
      sourceWallet: ownerStr,
      destinationWallet: destStr,
    };
    // Positions and the cron teardown come from chain state on every call.
    // Nothing lands here, so the endpoint offers them again without end.
    if (workLists(next) === workLists(body))
      return finished("more work needs landed transactions");
    body = next;
  }
};

export const REHEARSE_HEADER = csvLine([
  "line",
  "magic_wallet",
  "destination",
  "destination_wallet",
  "outcome",
  "reason",
  "calls",
  "txs",
  "compute_units",
  "fee_lamports",
  "warnings",
  "manual_hotspots",
  "faults",
  "simulation_tx",
  "simulation_error",
  "simulation_logs",
  "dependent_txs",
]);

/** One line of rehearse.csv. A stand-in key is not written. */
export const rehearseCsvLine = (row: RehearseRow): string =>
  csvLine([
    row.line,
    row.owner,
    row.destination.kind,
    row.destination.kind === "privy" ? row.destination.wallet : "",
    row.outcome,
    row.reason ?? "",
    row.calls,
    row.txs,
    row.computeUnits,
    row.feeLamports,
    row.warnings.join(" | "),
    row.manualHotspots.map((h) => `${h.entityKey}: ${h.reason}`).join(" | "),
    row.faults.join(" | "),
    row.simulation ? `${row.simulation.tx} of ${row.txs}` : "",
    row.simulation?.error ?? "",
    row.simulation?.logs.join(" | ") ?? "",
    row.dependentTxs,
  ]);

/** The program failure in the logs, or the error when the logs have none. */
const simulationReason = (failure: SimulationFailure): string =>
  [...failure.logs].reverse().find((l) => / failed: /.test(l)) ?? failure.error;

const count = (map: Map<string, number>, key: string) =>
  map.set(key, (map.get(key) ?? 0) + 1);

const table = (title: string, counts: Map<string, number>): string =>
  counts.size === 0
    ? "None.\n"
    : [
        `| ${title} | Wallets |`,
        "| --- | ---: |",
        ...[...counts]
          .sort((a, b) => b[1] - a[1])
          .map(([k, n]) => `| ${k.replace(/\|/g, "\\|")} | ${n} |`),
        "",
      ].join("\n");

/** Totals over every rehearsed wallet, for the section in summary.md. */
export class RehearseSummary {
  private outcomes: Record<RehearseOutcome, number> = {
    clean: 0,
    warnings: 0,
    fault: 0,
    "simulation-failed": 0,
    error: 0,
    skipped: 0,
    "no-call": 0,
  };
  private privy = 0;
  private standIn = 0;
  private calls = 0;
  private txs = 0;
  private computeUnits = 0;
  private feeLamports = 0;
  private dependentTxs = 0;
  private simulationReasons = new Map<string, number>();
  private faults = new Map<string, number>();
  private stops = new Map<string, number>();

  add(row: RehearseRow) {
    this.outcomes[row.outcome] += 1;
    if (row.calls > 0) {
      if (row.destination.kind === "privy") this.privy += 1;
      else this.standIn += 1;
    }
    this.calls += row.calls;
    this.txs += row.txs;
    this.computeUnits += row.computeUnits;
    this.feeLamports += row.feeLamports;
    this.dependentTxs += row.dependentTxs;
    if (row.simulation)
      count(this.simulationReasons, simulationReason(row.simulation));
    for (const f of row.faults) count(this.faults, f);
    if (row.outcome === "error" || row.outcome === "skipped")
      count(this.stops, row.reason ?? row.outcome);
  }

  render(): string {
    return `## Rehearse

The migrate endpoint built the transactions of each wallet. The run checked and simulated them. It signed nothing and sent nothing.

${table("Outcome", new Map(Object.entries(this.outcomes)))}
Destinations of the wallets with a call: ${
      this.privy
    } existing World wallets, ${this.standIn} stand-in keys.

Calls: ${this.calls}. Transactions: ${this.txs}. Compute units: ${
      this.computeUnits
    }. Total fee (estimatedSolFee): ${(this.feeLamports / 1e9).toFixed(9)} SOL.

${
  this.dependentTxs
} transactions failed after an earlier failure of the same wallet (depends on earlier tx). They are not counted as faults.

A simulation does not keep the effects of the transactions before it: a first failure after tx 1 can depend on an earlier transaction. Nothing lands, so a wallet that needs more than one call can have its positions and its cron teardown counted more than once.

### Simulation failures

${table("Reason", this.simulationReasons)}
### Faults (vet and recipient check)

${table("Fault", this.faults)}
### Errors and skipped wallets

${table("Reason", this.stops)}`;
  }
}
