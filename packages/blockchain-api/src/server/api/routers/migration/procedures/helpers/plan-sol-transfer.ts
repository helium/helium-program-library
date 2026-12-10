export interface SolTransferPlan {
  /** Lamports to transfer, or null when there is nothing to transfer. */
  lamports: bigint | null;
  warning?: string;
}

/**
 * Decides how much native SOL a migration can actually move. The client amount
 * is advisory: the app replays full amounts on retry, so a stale amount would
 * otherwise build a transfer that can only fail with `insufficient lamports`.
 * The fee payer signs and funds every transaction in the bundle, so the source
 * keeps back only `reservedLamports`: the rent it pays when a fanout close
 * creates its token account for the fanout's mint. The rest of its balance is
 * transferable. The source must end empty or with at least
 * `minWalletLamports`, so a request that would leave less than that moves the
 * whole transferable balance.
 */
export const planSolTransfer = (
  requestedLamports: bigint,
  liveBalanceLamports: bigint,
  reservedLamports: bigint = BigInt(0),
  minWalletLamports: bigint = BigInt(0),
): SolTransferPlan => {
  const transferableLamports = liveBalanceLamports - reservedLamports;
  const reserveNote =
    reservedLamports > BigInt(0)
      ? ` Kept ${reservedLamports} lamports for fanout close rent.`
      : "";

  if (transferableLamports <= BigInt(0)) {
    return {
      lamports: null,
      warning: `Skipping SOL transfer: no balance to migrate${reserveNote && `.${reserveNote}`}`,
    };
  }

  if (requestedLamports > transferableLamports) {
    return {
      lamports: transferableLamports,
      warning: `Reduced the SOL transfer to the wallet's live balance of ${transferableLamports} lamports (${requestedLamports} requested).${reserveNote}`,
    };
  }

  const leftoverLamports = transferableLamports - requestedLamports;
  if (leftoverLamports > BigInt(0) && leftoverLamports < minWalletLamports) {
    return {
      lamports: transferableLamports,
      warning: `Raised the SOL transfer to ${transferableLamports} lamports (${requestedLamports} requested): the source wallet cannot keep less than ${minWalletLamports} lamports.${reserveNote}`,
    };
  }

  return { lamports: requestedLamports };
};
