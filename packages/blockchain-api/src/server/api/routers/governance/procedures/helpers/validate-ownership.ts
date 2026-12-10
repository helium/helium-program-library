import { AccountInfo, Connection, PublicKey } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";

export interface OwnershipValidationResult {
  isOwner: boolean;
  tokenAccount: PublicKey;
}

type OwnershipErrorHandler = {
  UNAUTHORIZED?: (opts: { message: string }) => unknown;
  BAD_REQUEST?: (opts: { message: string }) => unknown;
};

function throwOwnershipError(
  errors: OwnershipErrorHandler,
  message: string
): never {
  if (errors.UNAUTHORIZED) {
    throw errors.UNAUTHORIZED({ message });
  }
  if (errors.BAD_REQUEST) {
    throw errors.BAD_REQUEST({ message });
  }
  throw new Error(message);
}

export async function validatePositionOwnership(
  connection: Connection,
  positionMint: PublicKey,
  wallet: PublicKey
): Promise<OwnershipValidationResult> {
  const tokenAccount = getAssociatedTokenAddressSync(
    positionMint,
    wallet,
    true
  );
  const tokenAccountInfo = await connection.getAccountInfo(tokenAccount);
  return {
    isOwner: tokenAccountInfo !== null,
    tokenAccount,
  };
}

/**
 * Batched ownership check for many positions at once.
 *
 * Equivalent to calling {@link validatePositionOwnership} per mint, but issues
 * one `getMultipleAccounts` per 100 ATAs instead of one `getAccountInfo` per
 * position. For a wallet voting a large proxied set this turns N sequential
 * round-trips into ceil(N/100) batched ones. Returns `isOwner` and the token
 * account aligned by index with `positionMints`.
 */
export async function validatePositionOwnershipBatch(
  connection: Connection,
  positionMints: PublicKey[],
  wallet: PublicKey
): Promise<OwnershipValidationResult[]> {
  const tokenAccounts = positionMints.map((mint) =>
    getAssociatedTokenAddressSync(mint, wallet, true)
  );

  const CHUNK_SIZE = 100;
  const infos: (AccountInfo<Buffer> | null)[] = [];
  for (let i = 0; i < tokenAccounts.length; i += CHUNK_SIZE) {
    const chunk = tokenAccounts.slice(i, i + CHUNK_SIZE);
    infos.push(...(await connection.getMultipleAccountsInfo(chunk)));
  }

  return infos.map((info, i) => ({
    isOwner: info !== null,
    tokenAccount: tokenAccounts[i],
  }));
}

export async function requirePositionOwnership<T extends OwnershipErrorHandler>(
  connection: Connection,
  positionMint: PublicKey,
  wallet: PublicKey,
  errors: T
): Promise<PublicKey> {
  const { isOwner, tokenAccount } = await validatePositionOwnership(
    connection,
    positionMint,
    wallet
  );
  if (!isOwner) {
    throwOwnershipError(errors, "Wallet does not own the specified position");
  }
  return tokenAccount;
}

/**
 * The ownership rejection, for callers that already know the answer — a
 * {@link validatePositionOwnershipBatch} result, say. Keeps the message
 * identical to the per-position check.
 */
export function requireOwnedPosition<T extends OwnershipErrorHandler>(
  isOwner: boolean,
  positionIdentifier: string,
  errors: T
): void {
  if (!isOwner) {
    throwOwnershipError(
      errors,
      `Wallet does not own position ${positionIdentifier}`
    );
  }
}

export async function requirePositionOwnershipWithMessage<
  T extends OwnershipErrorHandler
>(
  connection: Connection,
  positionMint: PublicKey,
  wallet: PublicKey,
  positionIdentifier: string,
  errors: T
): Promise<PublicKey> {
  const { isOwner, tokenAccount } = await validatePositionOwnership(
    connection,
    positionMint,
    wallet
  );
  requireOwnedPosition(isOwner, positionIdentifier, errors);
  return tokenAccount;
}
