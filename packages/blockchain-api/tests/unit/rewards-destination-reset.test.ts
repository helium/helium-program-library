import { Keypair, PublicKey } from "@solana/web3.js";
import { expect } from "chai";
import { describe, it } from "mocha";
import { rewardsDestinationReset } from "../../src/server/api/routers/migration/procedures/helpers/rewards-destination-reset";

const source = Keypair.generate().publicKey;

describe("rewardsDestinationReset", () => {
  it("resets a destination that is the source wallet", () => {
    expect(
      rewardsDestinationReset({
        destination: source,
        source,
        leafDelegate: source,
      })
    ).to.eq("reset");
  });

  it("keeps the default destination", () => {
    expect(
      rewardsDestinationReset({
        destination: PublicKey.default,
        source,
        leafDelegate: source,
      })
    ).to.eq("keep");
  });

  it("keeps a destination that is another wallet", () => {
    expect(
      rewardsDestinationReset({
        destination: Keypair.generate().publicKey,
        source,
        leafDelegate: source,
      })
    ).to.eq("keep");
  });

  it("keeps a hotspot with no recipient", () => {
    expect(
      rewardsDestinationReset({
        destination: null,
        source,
        leafDelegate: source,
      })
    ).to.eq("keep");
  });

  it("makes the source wallet the leaf delegate before the reset when another wallet is the delegate", () => {
    expect(
      rewardsDestinationReset({
        destination: source,
        source,
        leafDelegate: Keypair.generate().publicKey,
      })
    ).to.eq("delegate-then-reset");
  });

  it("keeps the leaf delegate of a hotspot that needs no reset", () => {
    expect(
      rewardsDestinationReset({
        destination: PublicKey.default,
        source,
        leafDelegate: Keypair.generate().publicKey,
      })
    ).to.eq("keep");
  });
});
