import { BN } from "@anchor-lang/core";
import { PROGRAM_ID as DC_AUTO_TOP_PROGRAM_ID } from "@helium/dc-auto-top-sdk";
import { TASK_QUEUE_ID } from "@helium/hpl-crons-sdk";
import { Keypair } from "@solana/web3.js";
import { expect } from "chai";
import { dcaTopUp } from "../src/top-up-tuktuk-dcas";

describe("dcaTopUp", () => {
  const fundable = {
    taskQueue: TASK_QUEUE_ID,
    authorityOwner: DC_AUTO_TOP_PROGRAM_ID,
    numOrders: 5,
    spareLamports: new BN(15_000),
    minCrankReward: new BN(10_000),
  };

  it("sends one crank reward per order after the queued one, less the spare lamports", () => {
    const topUp = dcaTopUp(fundable);

    expect(topUp.kind).to.equal("send");
    expect(topUp.kind === "send" && topUp.lamports.toString()).to.equal(
      "25000"
    );
  });

  it("sends nothing when the spare lamports cover the remaining orders", () => {
    const topUp = dcaTopUp({ ...fundable, spareLamports: new BN(40_000) });

    expect(topUp.kind === "send" && topUp.lamports.toString()).to.equal("0");
  });

  it("keeps amounts above the safe integer range exact", () => {
    const topUp = dcaTopUp({
      ...fundable,
      numOrders: 3,
      spareLamports: new BN(0),
      minCrankReward: new BN("9007199254740993"),
    });

    expect(topUp.kind === "send" && topUp.lamports.toString()).to.equal(
      "18014398509481986"
    );
  });

  it("skips a DCA on another task queue", () => {
    expect(
      dcaTopUp({ ...fundable, taskQueue: Keypair.generate().publicKey })
    ).to.deep.equal({
      kind: "skip",
      reason: `task queue is not ${TASK_QUEUE_ID.toBase58()}`,
    });
  });

  it("skips a DCA whose authority dc-auto-top does not own", () => {
    expect(
      dcaTopUp({ ...fundable, authorityOwner: Keypair.generate().publicKey })
    ).to.deep.equal({
      kind: "skip",
      reason: "authority is not a dc-auto-top account",
    });
    expect(dcaTopUp({ ...fundable, authorityOwner: null })).to.deep.equal({
      kind: "skip",
      reason: "authority is not a dc-auto-top account",
    });
  });

  it("skips a DCA with more orders than tuktuk-dca allows", () => {
    expect(dcaTopUp({ ...fundable, numOrders: 1001 })).to.deep.equal({
      kind: "skip",
      reason: "1001 orders is above the limit of 1000",
    });
    expect(dcaTopUp({ ...fundable, numOrders: 1000 }).kind).to.equal("send");
  });
});
