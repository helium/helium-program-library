import {
  createCloseAccountInstruction,
  getAssociatedTokenAddressSync,
  NATIVE_MINT,
  TOKEN_PROGRAM_ID,
  unpackAccount,
} from "@solana/spl-token";
import {
  SystemProgram,
  type AccountInfo,
  type PublicKey,
  type TransactionInstruction,
} from "@solana/web3.js";

/**
 * The lamports the source gets when it closes its wrapped SOL token account:
 * the wrapped balance and the rent. Zero when there is no account, or when the
 * source cannot close it.
 */
export const wrappedSolLamports = (
  source: PublicKey,
  wrappedSolAccount: AccountInfo<Buffer> | null
): bigint => {
  if (!wrappedSolAccount?.owner.equals(TOKEN_PROGRAM_ID)) return BigInt(0);
  try {
    const { owner, closeAuthority } = unpackAccount(
      getAssociatedTokenAddressSync(NATIVE_MINT, source, true),
      wrappedSolAccount
    );
    return owner.equals(source) && (closeAuthority?.equals(source) ?? true)
      ? BigInt(wrappedSolAccount.lamports)
      : BigInt(0);
  } catch {
    return BigInt(0);
  }
};

/**
 * The system program refuses a transfer from an account that carries data,
 * such as a nonce account, so the source cannot send its SOL.
 */
export const sourceCannotSendSol = (
  sourceAccount: AccountInfo<Buffer> | null
): boolean => (sourceAccount?.data.length ?? 0) > 0;

/**
 * The instructions that move native SOL to the destination wallet. With a
 * wrapped SOL account, the source closes it to itself first, so the wrapped
 * SOL moves as SOL in the same transaction.
 */
export const solTransferGroup = ({
  source,
  destination,
  lamports,
  unwrap,
}: {
  source: PublicKey;
  destination: PublicKey;
  lamports: bigint;
  unwrap: "wrapped-sol-account" | "none";
}): TransactionInstruction[] => {
  const transfer = SystemProgram.transfer({
    fromPubkey: source,
    toPubkey: destination,
    lamports,
  });
  return unwrap === "wrapped-sol-account"
    ? [
        createCloseAccountInstruction(
          getAssociatedTokenAddressSync(NATIVE_MINT, source, true),
          source,
          source
        ),
        transfer,
      ]
    : [transfer];
};
