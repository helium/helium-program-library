import { EPOCH_LENGTH } from "@helium/helium-sub-daos-sdk";
import { expect } from "chai";
import { SkippedEpoch } from "../src/utils/claimWindow";
import { formPositionClaims } from "../src/utils/formPositionClaims";
import {
  claimableEpochs,
  lastClaimedEpoch,
  setUpDelegation,
  stubChain,
  testProvider,
} from "./helpers/chainFixture";

describe("formPositionClaims", () => {
  let restoreChain: () => void;
  beforeEach(() => {
    restoreChain = stubChain();
  });
  afterEach(() => {
    restoreChain();
  });

  it("forms claims up to the registrar clock", async () => {
    const { position } = setUpDelegation({ hasRewards: true });
    const claims = await formPositionClaims({
      provider: testProvider(),
      positions: [position],
      hsdProgramId: undefined as any,
    });
    expect(claims.flat()).to.have.length(claimableEpochs.length);
  });

  it("forms claims for a position without hasRewards", async () => {
    const { position } = setUpDelegation({ hasRewards: false, timeOffset: 0 });
    const claims = await formPositionClaims({
      provider: testProvider(),
      positions: [position],
      hsdProgramId: undefined as any,
    });
    expect(claims.flat()).to.have.length(claimableEpochs.length);
  });

  it("forms claims for epochs with no delegation rewards", async () => {
    const { position } = setUpDelegation({ delegationRewardsIssued: 0 });
    const claims = await formPositionClaims({
      provider: testProvider(),
      positions: [position],
      hsdProgramId: undefined as any,
    });
    expect(claims.flat()).to.have.length(claimableEpochs.length);
  });

  it("stops claims at the last epoch before the delegation expires", async () => {
    // Expires at the start of epoch lastClaimedEpoch + 3, so epoch(expiration - 1)
    // is lastClaimedEpoch + 2: only lastClaimedEpoch + 1 and + 2 pay rewards.
    const { position } = setUpDelegation({
      expirationTs: (lastClaimedEpoch + 3) * EPOCH_LENGTH,
    });
    const claims = await formPositionClaims({
      provider: testProvider(),
      positions: [position],
      hsdProgramId: undefined as any,
    });
    expect(claims.flat()).to.have.length(2);
  });

  it("reports the epochs it leaves unclaimed", async () => {
    const { position } = setUpDelegation({ unissuedEpoch: claimableEpochs[1] });
    const reported: SkippedEpoch[] = [];
    await formPositionClaims({
      provider: testProvider(),
      positions: [position],
      hsdProgramId: undefined as any,
      onSkippedEpochs: (skippedPosition, skipped) => {
        expect(skippedPosition).to.equal(position);
        reported.push(...skipped);
      },
    });
    expect(reported).to.deep.equal([
      { epoch: claimableEpochs[1], reason: "unissued" },
    ]);
  });
});
