import { expect } from "chai";
import { RunLog, summarizeRunLog } from "../src/force-migrate/runlog";

const memory = () => {
  const lines: string[] = [];
  return {
    lines,
    write: (_path: string, data: string) => {
      lines.push(data);
    },
  };
};

const fixed = () => new Date("2026-12-14T00:00:00Z");

describe("RunLog", () => {
  it("appends one JSON line per event with a time and the run id", () => {
    const m = memory();
    const log = new RunLog("run.jsonl", "run-1", m.write, fixed);
    log.append({
      event: "bundle",
      owner: "Src",
      destination: "Dst",
      call: 1,
      txs: 3,
      outcome: "landed",
      signatures: ["s1", "s2", "s3"],
      hasMore: false,
    });
    expect(m.lines).to.have.length(1);
    expect(m.lines[0].endsWith("\n")).to.equal(true);
    expect(JSON.parse(m.lines[0])).to.deep.equal({
      ts: "2026-12-14T00:00:00.000Z",
      run: "run-1",
      event: "bundle",
      owner: "Src",
      destination: "Dst",
      call: 1,
      txs: 3,
      outcome: "landed",
      signatures: ["s1", "s2", "s3"],
      hasMore: false,
    });
  });

  it("redacts anything that looks like an email", () => {
    const m = memory();
    const log = new RunLog("run.jsonl", "run-1", m.write, fixed);
    log.append({
      event: "wallet",
      owner: "Src",
      outcome: "error",
      reason: "lookup failed for a.b@x.com today",
    });
    expect(m.lines[0]).not.to.include("@");
    expect(JSON.parse(m.lines[0]).reason).to.equal(
      "lookup failed for [redacted] today"
    );
  });
});

describe("summarizeRunLog", () => {
  it("counts the last wallet outcome per owner and the landed bundles", () => {
    const text = [
      { event: "start", run: "r" },
      { event: "bundle", owner: "A", outcome: "landed" },
      { event: "bundle", owner: "A", outcome: "expired" },
      { event: "wallet", owner: "A", outcome: "failed" },
      { event: "wallet", owner: "B", outcome: "manual" },
      { event: "bundle", owner: "A", outcome: "landed" },
      { event: "wallet", owner: "A", outcome: "migrated" },
    ]
      .map((e) => JSON.stringify(e))
      .join("\n");
    expect(summarizeRunLog(`${text}\n{"truncated`)).to.deep.equal({
      wallets: { migrated: 1, manual: 1 },
      bundles: { landed: 2, expired: 1 },
      unreadable: 1,
    });
  });
});
