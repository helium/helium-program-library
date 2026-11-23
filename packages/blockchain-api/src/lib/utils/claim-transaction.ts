import { ORPCError } from "@orpc/server";
import { PACKET_DATA_SIZE, VersionedTransaction } from "@solana/web3.js";
import { wireSize } from "@/lib/utils/build-transaction";

/**
 * A claim transaction must fit one packet, or no validator takes it. It fits
 * only while the lookup table holds the fixed accounts a claim names, so a
 * transaction over the limit is refused here and never returned for signing.
 * The refusal is an error the caller is shown.
 */
export const assertClaimTransactionFits = (tx: VersionedTransaction): void => {
  const size = wireSize(tx);
  if (size > PACKET_DATA_SIZE) {
    throw new ORPCError("BAD_REQUEST", {
      message: `Claim transaction is ${size} bytes, over the ${PACKET_DATA_SIZE} byte packet limit. The lookup table must hold the fixed accounts of a welcome pack claim.`,
    });
  }
};
