import { expect } from "chai";
import { describe, it } from "mocha";
import { walletClaimCronTeardown } from "../../src/server/api/routers/migration/procedures/helpers/wallet-claim-cron-teardown";

const oracle = "https://hnt-rewards.oracle.helium.io";
const walletClaim = (id: number) => ({
  id,
  url: `${oracle}/v1/tuktuk/wallet/wallet1`,
});
const hotspotClaim = (id: number) => ({
  id,
  url: `${oracle}/v1/tuktuk/kta/keyToAsset${id}`,
});

describe("walletClaimCronTeardown", () => {
  it("closes a cron that holds only a wallet claim", () => {
    expect(walletClaimCronTeardown([walletClaim(0)])).to.deep.eq({
      removeFirst: [],
      removeWithClose: 0,
    });
  });

  it("leaves a cron that claims only by hotspot", () => {
    expect(walletClaimCronTeardown([hotspotClaim(0), hotspotClaim(1)])).to.eq(
      null,
    );
  });

  it("leaves a cron with no claims", () => {
    expect(walletClaimCronTeardown([])).to.eq(null);
  });

  it("does not read a transaction with no remote URL as a claim by wallet", () => {
    expect(walletClaimCronTeardown([{ id: 0, url: null }])).to.eq(null);
  });

  it("removes the hotspot claims before the claim by wallet", () => {
    expect(
      walletClaimCronTeardown([
        walletClaim(0),
        hotspotClaim(1),
        hotspotClaim(4),
      ]),
    ).to.deep.eq({ removeFirst: [1, 4], removeWithClose: 0 });
  });

  it("holds only the last claim by wallet for the close", () => {
    expect(
      walletClaimCronTeardown([
        walletClaim(0),
        hotspotClaim(1),
        walletClaim(2),
        { id: 3, url: null },
      ]),
    ).to.deep.eq({ removeFirst: [0, 1, 3], removeWithClose: 2 });
  });
});
