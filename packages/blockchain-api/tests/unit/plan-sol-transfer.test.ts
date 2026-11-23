import { expect } from "chai";
import { describe, it } from "mocha";
import { planSolTransfer } from "../../src/server/api/routers/migration/procedures/helpers/plan-sol-transfer";

describe("planSolTransfer", () => {
  it("transfers the requested amount when the wallet can cover it", () => {
    expect(planSolTransfer(BigInt(1000), BigInt(5000))).to.deep.eq({
      lamports: BigInt(1000),
    });
  });

  it("transfers the whole balance when the request exceeds it", () => {
    const plan = planSolTransfer(BigInt(5000), BigInt(1200));
    expect(plan.lamports).to.eq(BigInt(1200));
    expect(plan.warning).to.contain("1200");
    expect(plan.warning).to.contain("5000");
  });

  it("transfers the whole balance when the request matches it exactly", () => {
    expect(planSolTransfer(BigInt(1200), BigInt(1200))).to.deep.eq({
      lamports: BigInt(1200),
    });
  });

  it("skips the transfer when the wallet is empty", () => {
    const plan = planSolTransfer(BigInt(5000), BigInt(0));
    expect(plan.lamports).to.eq(null);
    expect(plan.warning).to.contain("Skipping SOL transfer");
  });

  it("keeps the fanout close rent out of a full-balance transfer", () => {
    const plan = planSolTransfer(BigInt(5000), BigInt(5000), BigInt(2000));
    expect(plan.lamports).to.eq(BigInt(3000));
    expect(plan.warning).to.contain("3000");
    expect(plan.warning).to.contain(
      "Kept 2000 lamports for fanout close rent."
    );
  });

  it("transfers a request that leaves the fanout close rent in place", () => {
    expect(
      planSolTransfer(BigInt(1000), BigInt(5000), BigInt(2000))
    ).to.deep.eq({ lamports: BigInt(1000) });
  });

  it("moves the whole transferable balance when a request would leave less than the wallet minimum", () => {
    // Balance 10,000,000, one close at 2,039,280, wallet minimum 890,880.
    const plan = planSolTransfer(
      BigInt(7_500_000),
      BigInt(10_000_000),
      BigInt(2_039_280),
      BigInt(890_880)
    );
    expect(plan.lamports).to.eq(BigInt(7_960_720));
    expect(plan.warning).to.contain("7500000 requested");
  });

  it("keeps a request that leaves at least the wallet minimum", () => {
    expect(
      planSolTransfer(
        BigInt(7_000_000),
        BigInt(10_000_000),
        BigInt(2_039_280),
        BigInt(890_880)
      )
    ).to.deep.eq({ lamports: BigInt(7_000_000) });
  });

  it("skips the transfer when the balance only covers the fanout close rent", () => {
    const plan = planSolTransfer(BigInt(5000), BigInt(2000), BigInt(2000));
    expect(plan.lamports).to.eq(null);
    expect(plan.warning).to.contain("Skipping SOL transfer");
    expect(plan.warning).to.contain(
      "Kept 2000 lamports for fanout close rent."
    );
  });
});
