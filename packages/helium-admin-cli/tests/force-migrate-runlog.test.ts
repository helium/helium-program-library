import { expect } from "chai";
import { RunLog } from "../src/force-migrate/runlog";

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
      outcome: "failed",
      reason: "lookup failed for a.b@x.com today",
    });
    expect(m.lines[0]).not.to.include("@");
    expect(JSON.parse(m.lines[0]).reason).to.equal(
      "lookup failed for [redacted] today"
    );
  });

  it("redacts an email inside a string in an array", () => {
    const m = memory();
    const log = new RunLog("run.jsonl", "run-1", m.write, fixed);
    log.append({
      event: "bundle",
      owner: "Src",
      destination: "Dst",
      call: 1,
      txs: 1,
      outcome: "landed",
      signatures: ["sig for a@b.com"],
      hasMore: false,
    });
    expect(m.lines[0]).not.to.include("@");
    expect(JSON.parse(m.lines[0]).signatures).to.deep.equal([
      "sig for [redacted]",
    ]);
  });

  it("keeps the line valid JSON when an email sits inside quotes", () => {
    const m = memory();
    const log = new RunLog("run.jsonl", "run-1", m.write, fixed);
    log.append({
      event: "wallet",
      owner: "Src",
      outcome: "failed",
      reason: 'unexpected: {"email":"a@b.com"}',
    });
    expect(m.lines[0]).not.to.include("@");
    expect(JSON.parse(m.lines[0]).reason).to.equal(
      'unexpected: {"email":"[redacted]"}'
    );
  });

  it("carries the bundle id of a bundle event", () => {
    const m = memory();
    const log = new RunLog("run.jsonl", "run-1", m.write, fixed);
    log.append({
      event: "bundle",
      owner: "Src",
      destination: "Dst",
      call: 1,
      txs: 2,
      outcome: "landed",
      signatures: ["s1", "s2"],
      bundleId: "b-1",
      hasMore: false,
    });
    expect(JSON.parse(m.lines[0]).bundleId).to.equal("b-1");
  });
});
