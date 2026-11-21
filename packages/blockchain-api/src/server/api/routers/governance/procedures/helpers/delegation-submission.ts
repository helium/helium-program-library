import type { PublicKey } from "@solana/web3.js";
import type { UnclaimableReason } from "./claimable-epochs";

/**
 * Whether the transactions of a delegate request can land in any order.
 *
 * `start_delegation_claim_bot_v1` reads `delegated_position` and binds it to the
 * sub-DAO it is given, and the route gives it the target sub-DAO. `delegateV0`
 * creates that account and `changeDelegationV0` moves it to the target sub-DAO,
 * so the start of a position must land after its delegate or its change.
 */
export const delegationSubmitsInParallel = ({
  hasClaimTransactions,
  positions,
}: {
  hasClaimTransactions: boolean;
  positions: {
    delegation: "delegate" | "change" | "extend" | null;
    /** The task id reserved for the start of the claim bot, or null with no start. */
    taskId: number | null;
  }[];
}): boolean =>
  !hasClaimTransactions &&
  !positions.some(
    (position) =>
      (position.delegation === "delegate" ||
        position.delegation === "change") &&
      position.taskId !== null,
  );

/**
 * The first unclaimable epoch of a position this request changes or closes.
 *
 * `changeDelegationV0` and `closeDelegationV0` both require every required
 * epoch claimed, so a change or close built while one is unclaimable fails
 * on-chain. The epoch is either not issued yet, or issued with no delegation
 * rewards and so never claimable.
 */
export const epochBlockingDelegation = <
  T extends { positionMint: PublicKey; epoch: number },
>({
  unclaimableEpochs,
  changedMints,
  closedMints,
}: {
  unclaimableEpochs: T[];
  changedMints: PublicKey[];
  closedMints: PublicKey[];
}): T | undefined => {
  const blockingMints = new Set(
    [...changedMints, ...closedMints].map((mint) => mint.toBase58()),
  );
  return unclaimableEpochs.find((u) =>
    blockingMints.has(u.positionMint.toBase58()),
  );
};

/** The mints of the positions whose delegation this request changes. */
export const changedPositionMints = (
  positionInfos: { needsChange: boolean; positionMintPubkey: PublicKey }[],
): PublicKey[] =>
  positionInfos
    .filter((info) => info.needsChange)
    .map((info) => info.positionMintPubkey);

/** The error message for an epoch that blocks a change or close. */
export const blockingEpochMessage = ({
  epoch,
  reason,
  action = "delegate",
}: {
  epoch: number;
  reason: UnclaimableReason;
  /** The request that the epoch blocks. */
  action?: "delegate" | "undelegate";
}): string => {
  switch (reason) {
    case "unissued":
      return `Rewards for epoch ${epoch} have not been issued yet. Try ${
        action === "undelegate" ? "undelegating" : "delegating"
      } again after they are issued.`;
    case "no delegation rewards":
      return action === "undelegate"
        ? `Epoch ${epoch} has no delegation rewards to claim, so the position cannot be undelegated.`
        : `Epoch ${epoch} has no delegation rewards to claim, so the delegation cannot change or close.`;
    default: {
      const unknownReason: never = reason;
      throw new Error(`Unknown unclaimable reason ${unknownReason}`);
    }
  }
};
