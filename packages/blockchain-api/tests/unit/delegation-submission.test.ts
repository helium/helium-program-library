import { expect } from "chai";
import { describe, it } from "mocha";
import { Keypair } from "@solana/web3.js";
import {
  blockingEpochMessage,
  changedPositionMints,
  delegationSubmitsInParallel,
  epochBlockingDelegation,
} from "../../src/server/api/routers/governance/procedures/helpers/delegation-submission";

describe("delegationSubmitsInParallel", () => {
  it("is sequential when a position changes sub-DAO and starts its claim bot", () => {
    expect(
      delegationSubmitsInParallel({
        hasClaimTransactions: false,
        positions: [
          { delegation: "extend", taskId: 3 },
          { delegation: "change", taskId: 4 },
        ],
      }),
    ).to.eq(false);
  });

  it("is sequential when a position delegates for the first time and starts its claim bot", () => {
    expect(
      delegationSubmitsInParallel({
        hasClaimTransactions: false,
        positions: [
          { delegation: "extend", taskId: 3 },
          { delegation: "delegate", taskId: 4 },
        ],
      }),
    ).to.eq(false);
  });

  it("stays parallel when no position delegates or changes sub-DAO", () => {
    expect(
      delegationSubmitsInParallel({
        hasClaimTransactions: false,
        positions: [
          { delegation: "extend", taskId: 4 },
          { delegation: null, taskId: 5 },
        ],
      }),
    ).to.eq(true);
  });

  it("stays parallel when a position delegates or changes sub-DAO without a claim bot start", () => {
    expect(
      delegationSubmitsInParallel({
        hasClaimTransactions: false,
        positions: [
          { delegation: "delegate", taskId: null },
          { delegation: "change", taskId: null },
        ],
      }),
    ).to.eq(true);
  });

  it("stays sequential when the batch holds claim transactions", () => {
    expect(
      delegationSubmitsInParallel({
        hasClaimTransactions: true,
        positions: [{ delegation: "extend", taskId: null }],
      }),
    ).to.eq(false);
  });
});

describe("epochBlockingDelegation", () => {
  const changed = Keypair.generate().publicKey;
  const closed = Keypair.generate().publicKey;
  const untouched = Keypair.generate().publicKey;

  it("blocks a change whose required epoch is not issued", () => {
    expect(
      epochBlockingDelegation({
        unclaimableEpochs: [{ positionMint: changed, epoch: 20 }],
        changedMints: [changed],
        closedMints: [],
      }),
    ).to.deep.eq({ positionMint: changed, epoch: 20 });
  });

  it("blocks a close whose required epoch is not issued", () => {
    expect(
      epochBlockingDelegation({
        unclaimableEpochs: [{ positionMint: closed, epoch: 21 }],
        changedMints: [],
        closedMints: [closed],
      }),
    ).to.deep.eq({ positionMint: closed, epoch: 21 });
  });

  it("ignores an unissued epoch of a position that neither changes nor closes", () => {
    expect(
      epochBlockingDelegation({
        unclaimableEpochs: [{ positionMint: untouched, epoch: 22 }],
        changedMints: [changed],
        closedMints: [closed],
      }),
    ).to.eq(undefined);
  });
});

describe("blockingEpochMessage", () => {
  it("says an epoch with no delegation rewards can never be claimed", () => {
    expect(
      blockingEpochMessage({ epoch: 23, reason: "no delegation rewards" }),
    ).to.eq(
      "Epoch 23 has no delegation rewards to claim, so the delegation cannot change or close.",
    );
  });

  it("says an unissued epoch can be claimed after it is issued", () => {
    expect(blockingEpochMessage({ epoch: 24, reason: "unissued" })).to.eq(
      "Rewards for epoch 24 have not been issued yet. Try delegating again after they are issued.",
    );
  });

  it("says an undelegate is blocked for good by an epoch with no delegation rewards", () => {
    expect(
      blockingEpochMessage({
        epoch: 25,
        reason: "no delegation rewards",
        action: "undelegate",
      }),
    ).to.eq(
      "Epoch 25 has no delegation rewards to claim, so the position cannot be undelegated.",
    );
  });

  it("asks to undelegate again after an unissued epoch is issued", () => {
    expect(
      blockingEpochMessage({ epoch: 26, reason: "unissued", action: "undelegate" }),
    ).to.eq(
      "Rewards for epoch 26 have not been issued yet. Try undelegating again after they are issued.",
    );
  });
});

describe("changedPositionMints", () => {
  it("names only the positions whose delegation changes", () => {
    const changed = Keypair.generate().publicKey;
    const unchanged = Keypair.generate().publicKey;

    expect(
      changedPositionMints([
        { needsChange: true, positionMintPubkey: changed },
        { needsChange: false, positionMintPubkey: unchanged },
      ]),
    ).to.deep.eq([changed]);
  });
});
