import { BN } from "@anchor-lang/core";
import { EPOCH_LENGTH } from "@helium/helium-sub-daos-sdk";

// Last epoch claim_rewards_v1 pays for a delegated position.
// claim_rewards_v1 fails EpochNotOver for the current epoch, so the last
// claimable epoch is the one before it, or the decay epoch if earlier.
// claim_rewards_v1 pays nothing for epochs at or past the delegation's
// expiration; the epoch containing expiration_ts - 1 still pays.
export const lastClaimableEpoch = ({
  currentEpoch,
  decayedEpoch,
  expirationTs,
}: {
  currentEpoch: BN;
  // The epoch of lockup end_ts when the lockup has decayed; null otherwise.
  decayedEpoch: BN | null;
  // The delegated position's expiration; zero means none.
  expirationTs: BN;
}): BN => {
  const beforeCurrent = currentEpoch.sub(new BN(1));
  const uncapped = decayedEpoch
    ? BN.min(decayedEpoch, beforeCurrent)
    : beforeCurrent;
  return expirationTs.isZero()
    ? uncapped
    : BN.min(uncapped, expirationTs.sub(new BN(1)).div(new BN(EPOCH_LENGTH)));
};
