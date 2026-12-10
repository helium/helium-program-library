import { BN } from "@anchor-lang/core";
import { EPOCH_LENGTH } from "@helium/helium-sub-daos-sdk";
import { expect } from "chai";
import { lastClaimableEpoch } from "../src/utils/lastClaimableEpoch";

// EPOCH_LENGTH is one day.
const DAY = 24 * 60 * 60;
const current = 20_000;

describe("lastClaimableEpoch", () => {
  it("uses EPOCH_LENGTH of one day", () => {
    expect(EPOCH_LENGTH).to.eq(DAY);
  });

  it("is the epoch before the current one with no expiration", () => {
    expect(
      lastClaimableEpoch({
        currentEpoch: new BN(current),
        decayedEpoch: null,
        expirationTs: new BN(0),
      }).toNumber()
    ).to.eq(current - 1);
  });

  it("is the decay epoch when it is earlier", () => {
    expect(
      lastClaimableEpoch({
        currentEpoch: new BN(current),
        decayedEpoch: new BN(current - 5),
        expirationTs: new BN(0),
      }).toNumber()
    ).to.eq(current - 5);
  });

  it("stops at the epoch that holds expiration_ts - 1", () => {
    // Expiration at the start of epoch current - 3: the last paying epoch is
    // current - 4.
    expect(
      lastClaimableEpoch({
        currentEpoch: new BN(current),
        decayedEpoch: null,
        expirationTs: new BN((current - 3) * DAY),
      }).toNumber()
    ).to.eq(current - 4);
  });

  it("includes the epoch an expiration falls inside", () => {
    expect(
      lastClaimableEpoch({
        currentEpoch: new BN(current),
        decayedEpoch: null,
        expirationTs: new BN((current - 3) * DAY + 1),
      }).toNumber()
    ).to.eq(current - 3);
  });

  it("ignores an expiration after the current epoch", () => {
    expect(
      lastClaimableEpoch({
        currentEpoch: new BN(current),
        decayedEpoch: null,
        expirationTs: new BN((current + 10) * DAY),
      }).toNumber()
    ).to.eq(current - 1);
  });
});
