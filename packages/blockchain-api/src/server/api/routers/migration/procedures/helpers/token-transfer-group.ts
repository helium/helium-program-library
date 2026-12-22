import {
  createAssociatedTokenAccountIdempotentInstruction,
  createCloseAccountInstruction,
  createHarvestWithheldTokensToMintInstruction,
  createTransferCheckedInstruction,
  getAssociatedTokenAddressSync,
  TOKEN_2022_PROGRAM_ID,
} from "@solana/spl-token";
import { PublicKey, TransactionInstruction } from "@solana/web3.js";

/**
 * The instructions that move the whole balance of one token to the destination
 * wallet and close the source token account. The fee payer pays to create a
 * missing destination token account and gets the rent of the closed source
 * account back. When the destination token account exists, the fee payer pays
 * for no account, so that rent goes to the destination wallet. A Token-2022
 * source account that holds withheld transfer fees harvests them to the mint
 * right before the close, because the program closes no account that holds
 * them.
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
  withheldFees,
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
  withheldFees: "harvest" | "none";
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
  const close = (rentTo: PublicKey) => [
    ...(withheldFees === "harvest"
      ? [
          createHarvestWithheldTokensToMintInstruction(
            mint,
            [sourceAta],
            TOKEN_2022_PROGRAM_ID
          ),
        ]
      : []),
    createCloseAccountInstruction(sourceAta, rentTo, source, [], tokenProgram),
  ];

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
