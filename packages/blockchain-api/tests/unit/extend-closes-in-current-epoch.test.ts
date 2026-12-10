import { EPOCH_LENGTH } from "@helium/helium-sub-daos-sdk";
import BN from "bn.js";
import { expect } from "chai";
import { describe, it } from "mocha";
import { extendClosesInCurrentEpoch } from "../../src/server/api/routers/governance/procedures/helpers/delegation-accounts";

const at = (epoch: number, offset = 0) =>
  new BN(epoch).mul(new BN(EPOCH_LENGTH)).add(new BN(offset));

describe("extendClosesInCurrentEpoch", () => {
  it("refuses when the delegation closes this epoch and the new expiration is later", () => {
    expect(
      extendClosesInCurrentEpoch({
        expirationTs: at(100, 500),
        newExpirationTs: at(130),
        now: at(100, 10),
      })
    ).to.eq(true);
  });

  it("allows when the delegation closes in a later epoch", () => {
    expect(
      extendClosesInCurrentEpoch({
        expirationTs: at(101, 500),
        newExpirationTs: at(130),
        now: at(100, 10),
      })
    ).to.eq(false);
  });

  it("allows when the new expiration stays in the same closing epoch", () => {
    expect(
      extendClosesInCurrentEpoch({
        expirationTs: at(100, 500),
        newExpirationTs: at(100, 900),
        now: at(100, 10),
      })
    ).to.eq(false);
  });

  it("allows an expiration on the next epoch's first second", () => {
    expect(
      extendClosesInCurrentEpoch({
        expirationTs: at(101),
        newExpirationTs: at(130),
        now: at(100, EPOCH_LENGTH - 1),
      })
    ).to.eq(false);
  });
});
