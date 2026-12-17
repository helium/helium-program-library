import { type TransactionSigning } from "@helium/spl-utils";
import {
  AddressLookupTableAccount,
  PublicKey,
  TransactionInstruction,
} from "@solana/web3.js";
import { type BubblegumLeafInstructions } from "./bubblegum-leaf-instructions";
import { fitsOneTransaction } from "./fits-one-transaction";

export type DelegateFirstPlan =
  | { kind: "emit"; instructions: TransactionInstruction[] }
  | { kind: "manual"; reason: string };

/**
 * The indivisible group for a hotspot whose leaf delegate is not the source.
 * The lazy distributor verifies the leaf with its owner as the delegate, so
 * the source first takes the delegate role. The tree's change log holds that
 * leaf change, so the destination update and the transfer keep the root and
 * the proof, and name the new delegate. The batcher throws on a group that
 * fits no transaction, so a group that is too large is not emitted: the
 * hotspot is left for manual migration.
 */
export const planDelegateFirstGroup = ({
  leaf,
  leafDelegate,
  source,
  destinationUpdate,
  newLeafOwner,
  feePayer,
  addressLookupTables,
  signing,
}: {
  leaf: BubblegumLeafInstructions;
  leafDelegate: PublicKey;
  source: PublicKey;
  destinationUpdate: TransactionInstruction;
  newLeafOwner: PublicKey;
  feePayer: PublicKey;
  addressLookupTables: AddressLookupTableAccount[];
  signing: TransactionSigning;
}): DelegateFirstPlan => {
  const instructions = [
    leaf.delegate({
      previousLeafDelegate: leafDelegate,
      newLeafDelegate: source,
    }),
    destinationUpdate,
    leaf.transfer({ leafDelegate: source, newLeafOwner }),
  ];
  return fitsOneTransaction({
    instructions,
    feePayer,
    addressLookupTables,
    signing,
  })
    ? { kind: "emit", instructions }
    : {
        kind: "manual",
        reason: `${leafDelegate.toBase58()} is the leaf delegate, not the source wallet. The delegate change, the rewards destination change and the transfer do not fit in one transaction.`,
      };
};
