import BN from "bn.js";
import { EPOCH_LENGTH } from "./constants";

export const delegatorRewardsPercent = (percent: number) => {
  return new BN(Math.floor(percent * Math.pow(10, 8)));
};

export const currentEpoch = (unixTime: BN): BN => {
  return new BN(Math.floor(unixTime.toNumber() / EPOCH_LENGTH));
};

// Same as to_claim_to_epoch in close_delegation_v0: close_delegation_v0 requires
// last_claimed_epoch at or above this epoch.
export const toClaimToEpoch = (
  currTs: number,
  lockupEndTs: number,
  isCliff: boolean,
  expirationTs: number
): number => {
  const epochAt = (unixTime: number) => Math.floor(unixTime / EPOCH_LENGTH);
  let toClaimToEpoch =
    lockupEndTs < currTs && isCliff
      ? epochAt(lockupEndTs) - 1
      : epochAt(currTs) - 1;
  if (expirationTs !== 0) {
    toClaimToEpoch = Math.min(toClaimToEpoch, epochAt(expirationTs - 1));
  }
  return toClaimToEpoch;
};

export const getLockupEffectiveEndTs = (lockup: {
  kind: any;
  endTs: BN;
}): BN => {
  const isConstant = (Object.keys(lockup.kind)[0] as string) === "constant";
  // max i64 for constant lockups
  return isConstant ? new BN(Number.MAX_SAFE_INTEGER - 1) : lockup.endTs;
};
