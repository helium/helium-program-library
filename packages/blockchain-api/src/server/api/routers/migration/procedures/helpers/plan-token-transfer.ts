import {
  ExtensionType,
  getAssociatedTokenAddressSync,
  getExtensionTypes,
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
 * come from transfers into the account, and the owner cannot take them out.
 */
const holdsWithheldFees = (account: Account): boolean =>
  (getTransferFeeAmount(account)?.withheldAmount ?? BigInt(0)) > BigInt(0);

/**
 * Decides how one token moves, from the accounts as they are on chain. The
 * whole balance moves: a mint with a transfer fee takes its fee out of it, so
 * the destination receives less. The source token account closes unless the
 * token program would refuse the close.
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

  const mintInfo = unpacked(() => unpackMint(mint, mintAccount, tokenProgram));
  if (!mintInfo) {
    return {
      group: null,
      warning: `Skipping ${mint.toBase58()}: not a supported SPL token mint`,
    };
  }
  if (cannotTransferChecked(mintInfo)) {
    return {
      group: null,
      warning: `Skipping ${mint.toBase58()}: the mint has a transfer hook or is non-transferable`,
    };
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
    return {
      group: null,
      warning: `Skipping ${mint.toBase58()}: token account is frozen and cannot be transferred`,
    };
  }

  const keepSource = holdsWithheldFees(sourceInfo);
  return {
    group: tokenTransferGroup({
      feePayer,
      source,
      destination,
      mint,
      tokenProgram,
      amount: sourceInfo.amount,
      decimals: mintInfo.decimals,
      destinationTokenAccount: tokenAccount(
        destination,
        destinationAccount
      )?.owner.equals(destination)
        ? "exists"
        : "missing",
      sourceTokenAccount: keepSource ? "keep" : "close",
    }),
    ...(keepSource && {
      warning: `Left the source token account of ${mint.toBase58()} open: it holds withheld transfer fees and cannot be closed`,
    }),
  };
};
