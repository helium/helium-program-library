import { ORPCError } from "@orpc/server";
import type { VersionedTransaction } from "@solana/web3.js";

/**
 * The fee payer signs every migration transaction. Each one must also need the
 * source wallet's signature, so no part of the migration is complete with the
 * fee payer's signature alone.
 */
export const requireSourceSigner = (
  txs: VersionedTransaction[],
  sourceWallet: string
): void => {
  for (const tx of txs) {
    const requiredSigners = tx.message.staticAccountKeys
      .slice(0, tx.message.header.numRequiredSignatures)
      .map((key) => key.toBase58());
    if (!requiredSigners.includes(sourceWallet)) {
      throw new ORPCError("INTERNAL_SERVER_ERROR", {
        message: "Refusing to sign a transaction without the source signer",
      });
    }
  }
};
