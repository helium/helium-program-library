import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { Connection, PublicKey } from "@solana/web3.js";

/**
 * Whether closing a fanout of `mint` creates the owner's token account for
 * that mint. closeMiniFanoutV0 creates it, with the owner as payer, when it
 * does not exist. A token transfer in the same call closes the owner's account
 * for its mint before any fanout close runs.
 */
export const fanoutCloseCreatesTokenAccount = async (
  connection: Pick<Connection, "getAccountInfo">,
  {
    mint,
    owner,
    transferredMints,
  }: { mint: PublicKey; owner: PublicKey; transferredMints: string[] },
): Promise<boolean> =>
  transferredMints.includes(mint.toBase58()) ||
  !(await connection.getAccountInfo(
    getAssociatedTokenAddressSync(mint, owner, true),
  ));

/**
 * Whether the source wallet can pay `rentLamports` for a fanout close, after
 * the `reservedLamports` that earlier closes in the call take. The payment
 * must leave the wallet empty or with at least `minWalletLamports`, the
 * rent-exempt minimum of a wallet. The cluster refuses a balance between the
 * two. A SOL transfer in the call runs before the closes and leaves only the
 * rent they take, so the lower bound does not apply to it.
 */
export const sourceCanPayFanoutCloseRent = ({
  sourceLamports,
  reservedLamports,
  rentLamports,
  minWalletLamports,
  solTransfer,
}: {
  sourceLamports: bigint;
  reservedLamports: bigint;
  rentLamports: bigint;
  minWalletLamports: bigint;
  solTransfer: "none" | "requested";
}): boolean => {
  const leftover = sourceLamports - reservedLamports - rentLamports;
  return (
    leftover >= BigInt(0) &&
    (solTransfer === "requested" ||
      leftover === BigInt(0) ||
      leftover >= minWalletLamports)
  );
};
