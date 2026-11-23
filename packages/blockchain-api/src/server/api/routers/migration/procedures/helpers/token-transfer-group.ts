import {
  createAssociatedTokenAccountIdempotentInstruction,
  createCloseAccountInstruction,
  createTransferCheckedInstruction,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import { PublicKey, TransactionInstruction } from "@solana/web3.js";

/**
 * The instructions that move the whole balance of one token to the destination
 * wallet and close the source token account. The fee payer pays to create a
 * missing destination token account and gets the rent of the closed source
 * account back. When the destination token account exists, the fee payer pays
 * for no account, so that rent goes to the destination wallet.
 */
export const tokenTransferGroup = ({
  feePayer,
  source,
  destination,
  mint,
  amount,
  decimals,
  destinationTokenAccount,
}: {
  feePayer: PublicKey;
  source: PublicKey;
  destination: PublicKey;
  mint: PublicKey;
  amount: bigint;
  decimals: number;
  destinationTokenAccount: "exists" | "missing";
}): TransactionInstruction[] => {
  const sourceAta = getAssociatedTokenAddressSync(mint, source, true);
  const destAta = getAssociatedTokenAddressSync(mint, destination, true);
  const transfer = createTransferCheckedInstruction(
    sourceAta,
    mint,
    destAta,
    source,
    amount,
    decimals,
  );

  return destinationTokenAccount === "exists"
    ? [transfer, createCloseAccountInstruction(sourceAta, destination, source)]
    : [
        createAssociatedTokenAccountIdempotentInstruction(
          feePayer,
          destAta,
          destination,
          mint,
        ),
        transfer,
        createCloseAccountInstruction(sourceAta, feePayer, source),
      ];
};
