import {
  prependPlaceholderComputeBudgetIxs,
  toVersionedTx,
  type TransactionSigning,
} from "@helium/spl-utils";
import {
  AddressLookupTableAccount,
  PublicKey,
  TransactionInstruction,
} from "@solana/web3.js";
import { transactionOverPacketLimit } from "@/lib/utils/build-transaction";

/**
 * Whether an indivisible instruction group fits one migration transaction.
 * The batcher throws on a group that fits no transaction, so a caller checks
 * a group that can be too large before it adds the group. The size is that of
 * the batcher's probe: v0, the compute budget instructions, the lookup tables.
 */
export const fitsOneTransaction = ({
  instructions,
  feePayer,
  addressLookupTables,
  signing,
}: {
  instructions: TransactionInstruction[];
  feePayer: PublicKey;
  addressLookupTables: AddressLookupTableAccount[];
  signing: TransactionSigning;
}): boolean =>
  !transactionOverPacketLimit([
    toVersionedTx({
      instructions: prependPlaceholderComputeBudgetIxs(instructions, {
        signing,
      }),
      feePayer,
      // Any blockhash has the same size.
      recentBlockhash: PublicKey.default.toBase58(),
      addressLookupTables,
      version: 0,
    }),
  ]);
