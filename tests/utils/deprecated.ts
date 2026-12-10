import { AnchorProvider } from "@anchor-lang/core";
import {
  Keypair,
  PublicKey,
  Transaction,
  TransactionInstruction,
} from "@solana/web3.js";
import { createHash } from "crypto";
import { expectAnchorError } from "./expectAnchorError";

// Sends a V0 instruction the way an old client built it: its discriminator, `numAccounts`
// accounts with the payer first, and leftover argument bytes. A stub must fail with Deprecated
// whatever accounts and data it gets.
export const expectDeprecated = async (
  provider: Pick<AnchorProvider, "sendAndConfirm" | "wallet">,
  programId: PublicKey,
  name: string,
  numAccounts: number
) => {
  const discriminator = createHash("sha256")
    .update(`global:${name}`)
    .digest()
    .subarray(0, 8);
  const keys = [
    { pubkey: provider.wallet.publicKey, isSigner: true, isWritable: true },
    ...Array.from({ length: numAccounts - 1 }, () => ({
      pubkey: Keypair.generate().publicKey,
      isSigner: false,
      isWritable: true,
    })),
  ];
  const ix = new TransactionInstruction({
    programId,
    keys,
    data: Buffer.concat([discriminator, Buffer.alloc(32)]),
  });
  await expectAnchorError(
    provider.sendAndConfirm(new Transaction().add(ix)),
    "Deprecated"
  );
};
