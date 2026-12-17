import { PublicKey } from "@solana/web3.js";

/**
 * What a plain hotspot move does with the rewards destination. A destination
 * on the source wallet is reset to the default, so rewards follow the new
 * owner. Any other destination was the user's choice and stays. The lazy
 * distributor verifies the leaf with the owner as its delegate, so a leaf
 * with another delegate first gets the source wallet as its delegate.
 */
export const rewardsDestinationReset = ({
  destination,
  source,
  leafDelegate,
}: {
  destination: PublicKey | null;
  source: PublicKey;
  leafDelegate: PublicKey;
}): "keep" | "reset" | "delegate-then-reset" => {
  if (!destination?.equals(source)) return "keep";
  return leafDelegate.equals(source) ? "reset" : "delegate-then-reset";
};
