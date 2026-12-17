import {
  PublicKey,
  TransactionInstruction,
  type AccountInfo,
} from "@solana/web3.js";

export const MPL_CORE_PROGRAM_ID = new PublicKey(
  "CoREENxT6tW1HoK8ypY1SxRMZTcVPm7R94rH4PZNhX7d"
);

// The account layout of an MPL Core AssetV1: a key byte, the owner, then the
// update authority, which is a tag byte and, for a collection, its address.
const ASSET_V1_KEY = 1;
const OWNER_OFFSET = 1;
const UPDATE_AUTHORITY_OFFSET = 33;
const UPDATE_AUTHORITY_COLLECTION = 2;

// TransferV1, with no compression proof.
const TRANSFER_V1_DATA = Buffer.from([14, 0]);

interface CoreAsset {
  owner: PublicKey;
  collection: PublicKey | null;
}

const parseCoreAsset = (
  account: AccountInfo<Buffer> | null
): CoreAsset | null => {
  if (!account?.owner.equals(MPL_CORE_PROGRAM_ID)) return null;
  const { data } = account;
  if (data[0] !== ASSET_V1_KEY || data.length <= UPDATE_AUTHORITY_OFFSET)
    return null;
  const key = (offset: number) =>
    new PublicKey(data.subarray(offset, offset + 32));
  const inCollection =
    data[UPDATE_AUTHORITY_OFFSET] === UPDATE_AUTHORITY_COLLECTION;
  if (inCollection && data.length < UPDATE_AUTHORITY_OFFSET + 33) return null;
  return {
    owner: key(OWNER_OFFSET),
    collection: inCollection ? key(UPDATE_AUTHORITY_OFFSET + 1) : null,
  };
};

export interface CoreAssetTransferPlan {
  /** The TransferV1 instruction, or null when the asset does not move. */
  instruction: TransactionInstruction | null;
  warning?: string;
  /** Why the asset does not move. A retry cannot move it either. */
  manualReason?: string;
}

/**
 * Decides how one MPL Core asset moves to the destination wallet, from its
 * account as it is on chain. The source signs as the owner and the fee payer
 * pays. The program refuses the transfer of a frozen asset and of an asset
 * that a plugin locks; `transferFails` asks the cluster whether it would.
 */
export const planCoreAssetTransfer = async ({
  asset,
  account,
  feePayer,
  source,
  destination,
  transferFails,
}: {
  asset: PublicKey;
  account: AccountInfo<Buffer> | null;
  feePayer: PublicKey;
  source: PublicKey;
  destination: PublicKey;
  transferFails: (instruction: TransactionInstruction) => Promise<boolean>;
}): Promise<CoreAssetTransferPlan> => {
  const skip = (reason: string): CoreAssetTransferPlan => ({
    instruction: null,
    warning: `Skipping asset ${asset.toBase58()}: ${reason}`,
    manualReason: reason,
  });

  const parsed = parseCoreAsset(account);
  if (!parsed) return skip("not an MPL Core asset");
  if (!parsed.owner.equals(source))
    return skip("the source wallet does not own it");

  // The program reads its own address as "no account" in an optional place.
  const none = {
    pubkey: MPL_CORE_PROGRAM_ID,
    isSigner: false,
    isWritable: false,
  };
  const instruction = new TransactionInstruction({
    programId: MPL_CORE_PROGRAM_ID,
    keys: [
      { pubkey: asset, isSigner: false, isWritable: true },
      parsed.collection
        ? { pubkey: parsed.collection, isSigner: false, isWritable: false }
        : none,
      { pubkey: feePayer, isSigner: true, isWritable: true },
      { pubkey: source, isSigner: true, isWritable: false },
      { pubkey: destination, isSigner: false, isWritable: false },
      // The system program and the log wrapper: not needed.
      none,
      none,
    ],
    data: TRANSFER_V1_DATA,
  });

  return (await transferFails(instruction))
    ? skip("it is frozen or locked by a plugin and cannot be transferred")
    : { instruction };
};
