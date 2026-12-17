import {
  AccountState,
  ExtensionType,
  getAssociatedTokenAddressSync,
  getDefaultAccountState,
  getExtensionTypes,
  getPausableConfig,
  getTransferFeeAmount,
  getTransferHook,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  unpackAccount,
  unpackMint,
  type Account,
  type Mint,
} from "@solana/spl-token";
import {
  PublicKey,
  type AccountInfo,
  type TransactionInstruction,
} from "@solana/web3.js";
import { tokenTransferGroup } from "./token-transfer-group";

export interface TokenTransferPlan {
  /** The instructions that move the token, or null when it does not move. */
  group: TransactionInstruction[] | null;
  warning?: string;
  /**
   * Why the token does not move, when a retry cannot move it either. The
   * caller lists the token for a manual migration.
   */
  manualReason?: string;
}

/**
 * The token program that owns a mint account: SPL Token or Token-2022. Null
 * when the account is missing or another program owns it.
 */
export const tokenProgramOf = (
  mintAccount: AccountInfo<Buffer> | null
): PublicKey | null =>
  [TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID].find((program) =>
    mintAccount?.owner.equals(program)
  ) ?? null;

const unpacked = <T>(unpack: () => T): T | null => {
  try {
    return unpack();
  } catch {
    return null;
  }
};

/** A plain transferChecked fails on these Token-2022 mints. */
const cannotTransferChecked = (mint: Mint): boolean => {
  const hook = getTransferHook(mint);
  return (
    (hook !== null && !hook.programId.equals(PublicKey.default)) ||
    getExtensionTypes(mint.tlvData).includes(ExtensionType.NonTransferable)
  );
};

/**
 * Token-2022 closes no account that holds withheld transfer fees. The fees
 * come from transfers into the account, and the owner cannot take them out,
 * but anyone can harvest them to the mint. A harvest before the close lets
 * the close go through.
 */
const holdsWithheldFees = (account: Account): boolean =>
  (getTransferFeeAmount(account)?.withheldAmount ?? BigInt(0)) > BigInt(0);

/**
 * Decides how one token moves, from the accounts as they are on chain. The
 * whole balance moves: a mint with a transfer fee takes its fee out of it, so
 * the destination receives less. The source token account closes.
 */
export const planTokenTransfer = ({
  feePayer,
  source,
  destination,
  mint,
  tokenProgram,
  mintAccount,
  sourceAccount,
  destinationAccount,
}: {
  feePayer: PublicKey;
  source: PublicKey;
  destination: PublicKey;
  mint: PublicKey;
  /** The owner of mintAccount. See tokenProgramOf. */
  tokenProgram: PublicKey;
  mintAccount: AccountInfo<Buffer>;
  /** The associated token accounts of the two wallets, null when missing. */
  sourceAccount: AccountInfo<Buffer> | null;
  destinationAccount: AccountInfo<Buffer> | null;
}): TokenTransferPlan => {
  const ata = (owner: PublicKey) =>
    getAssociatedTokenAddressSync(mint, owner, true, tokenProgram);
  const tokenAccount = (owner: PublicKey, info: AccountInfo<Buffer> | null) =>
    unpacked(() => unpackAccount(ata(owner), info, tokenProgram));

  const manualSkip = (reason: string): TokenTransferPlan => ({
    group: null,
    warning: `Skipping ${mint.toBase58()}: ${reason}`,
    manualReason: reason,
  });

  const mintInfo = unpacked(() => unpackMint(mint, mintAccount, tokenProgram));
  if (!mintInfo) {
    return {
      group: null,
      warning: `Skipping ${mint.toBase58()}: not a supported SPL token mint`,
    };
  }
  if (cannotTransferChecked(mintInfo)) {
    return manualSkip("the mint has a transfer hook or is non-transferable");
  }
  if (getPausableConfig(mintInfo)?.paused) {
    return manualSkip("the mint is paused and cannot be transferred");
  }

  const sourceInfo = tokenAccount(source, sourceAccount);
  if (!sourceInfo || sourceInfo.amount <= BigInt(0)) {
    return {
      group: null,
      warning: `Skipping ${mint.toBase58()}: no balance to migrate`,
    };
  }
  // Skip frozen token accounts (e.g. DC tokens are frozen by the data credits program)
  if (sourceInfo.isFrozen) {
    return manualSkip("token account is frozen and cannot be transferred");
  }

  const destinationInfo = tokenAccount(destination, destinationAccount);
  const destinationExists = destinationInfo?.owner.equals(destination) ?? false;
  if (destinationExists && destinationInfo?.isFrozen) {
    return manualSkip(
      "the destination token account is frozen and cannot receive it"
    );
  }
  if (
    !destinationExists &&
    getDefaultAccountState(mintInfo)?.state === AccountState.Frozen
  ) {
    return manualSkip(
      "the mint creates frozen token accounts, so the destination cannot receive it"
    );
  }

  return {
    group: tokenTransferGroup({
      feePayer,
      source,
      destination,
      mint,
      tokenProgram,
      amount: sourceInfo.amount,
      decimals: mintInfo.decimals,
      destinationTokenAccount: destinationExists ? "exists" : "missing",
      withheldFees: holdsWithheldFees(sourceInfo) ? "harvest" : "none",
    }),
  };
};
