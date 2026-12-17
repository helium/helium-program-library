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
 * for no account, so that rent goes to the destination wallet. A source token
 * account that is kept stays open, and nobody gets its rent.
 */
export const tokenTransferGroup = ({
  feePayer,
  source,
  destination,
  mint,
  tokenProgram,
  amount,
  decimals,
  destinationTokenAccount,
  sourceTokenAccount,
}: {
  feePayer: PublicKey;
  source: PublicKey;
  destination: PublicKey;
  mint: PublicKey;
  /** The program that owns the mint: SPL Token or Token-2022. */
  tokenProgram: PublicKey;
  amount: bigint;
  decimals: number;
  destinationTokenAccount: "exists" | "missing";
  sourceTokenAccount: "close" | "keep";
}): TransactionInstruction[] => {
  const sourceAta = getAssociatedTokenAddressSync(
    mint,
    source,
    true,
    tokenProgram
  );
  const destAta = getAssociatedTokenAddressSync(
    mint,
    destination,
    true,
    tokenProgram
  );
  const transfer = createTransferCheckedInstruction(
    sourceAta,
    mint,
    destAta,
    source,
    amount,
    decimals,
    [],
    tokenProgram
  );
  const close = (rentTo: PublicKey) =>
    sourceTokenAccount === "close"
      ? [
          createCloseAccountInstruction(
            sourceAta,
            rentTo,
            source,
            [],
            tokenProgram
          ),
        ]
      : [];

  return destinationTokenAccount === "exists"
    ? [transfer, ...close(destination)]
    : [
        createAssociatedTokenAccountIdempotentInstruction(
          feePayer,
          destAta,
          destination,
          mint,
          tokenProgram
        ),
        transfer,
        ...close(feePayer),
      ];
};
