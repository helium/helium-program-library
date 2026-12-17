import {
  createDelegateInstruction,
  createTransferInstruction,
} from "@metaplex-foundation/mpl-bubblegum";
import {
  SPL_ACCOUNT_COMPRESSION_PROGRAM_ID,
  SPL_NOOP_PROGRAM_ID,
} from "@solana/spl-account-compression";
import {
  type AccountMeta,
  PublicKey,
  TransactionInstruction,
} from "@solana/web3.js";

// mpl-bubblegum's createTransferInstruction marks leafOwner with isSigner: false,
// but the on-chain program requires the leaf owner or delegate to sign.
// Without this fix, the compiled transaction won't include the leaf owner as a
// required signer, so the client never asks the wallet to sign it.
const markLeafOwnerAsSigner = (
  ix: TransactionInstruction,
  leafOwner: PublicKey
): TransactionInstruction => {
  ix.keys = ix.keys.map((key) =>
    key.pubkey.equals(leafOwner) ? { ...key, isSigner: true } : key
  );
  return ix;
};

/**
 * The Bubblegum instructions on one hotspot leaf. Each one names the same
 * tree, leaf owner, proof and leaf data, and the leaf owner signs each one.
 */
export const bubblegumLeafInstructions = ({
  treeAuthority,
  leafOwner,
  merkleTree,
  proofAccounts,
  args,
}: {
  treeAuthority: PublicKey;
  leafOwner: PublicKey;
  merkleTree: PublicKey;
  proofAccounts: AccountMeta[];
  args: {
    root: number[];
    dataHash: number[];
    creatorHash: number[];
    index: number;
  };
}) => {
  const leafAccounts = {
    treeAuthority,
    leafOwner,
    merkleTree,
    logWrapper: SPL_NOOP_PROGRAM_ID,
    compressionProgram: SPL_ACCOUNT_COMPRESSION_PROGRAM_ID,
    anchorRemainingAccounts: proofAccounts,
  };
  const leafArgs = { ...args, nonce: args.index };
  return {
    delegate: (delegates: {
      previousLeafDelegate: PublicKey;
      newLeafDelegate: PublicKey;
    }): TransactionInstruction =>
      createDelegateInstruction({ ...leafAccounts, ...delegates }, leafArgs),
    transfer: (to: {
      leafDelegate: PublicKey;
      newLeafOwner: PublicKey;
    }): TransactionInstruction =>
      markLeafOwnerAsSigner(
        createTransferInstruction({ ...leafAccounts, ...to }, leafArgs),
        leafOwner
      ),
  };
};

export type BubblegumLeafInstructions = ReturnType<
  typeof bubblegumLeafInstructions
>;
