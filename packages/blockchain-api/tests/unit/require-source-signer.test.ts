import {
  Keypair,
  PublicKey,
  SystemProgram,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";
import { ORPCError } from "@orpc/server";
import { expect } from "chai";
import { describe, it } from "mocha";
import { requireSourceSigner } from "../../src/server/api/routers/migration/procedures/helpers/require-source-signer";

const feePayer = Keypair.generate().publicKey;
const source = Keypair.generate().publicKey;

/** A v0 transaction the fee payer pays for, with `instructions`. */
const tx = (...instructions: TransactionInstruction[]) =>
  new VersionedTransaction(
    new TransactionMessage({
      payerKey: feePayer,
      recentBlockhash: PublicKey.default.toBase58(),
      instructions,
    }).compileToV0Message()
  );

/** A fee-payer-funded transfer that needs no other signature. */
const feePayerTransfer = () =>
  SystemProgram.transfer({
    fromPubkey: feePayer,
    toPubkey: Keypair.generate().publicKey,
    lamports: 1000,
  });

/** An instruction that names the source as a read-only signer. */
const sourceSigned = () =>
  new TransactionInstruction({
    programId: new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr"),
    keys: [{ pubkey: source, isSigner: true, isWritable: false }],
    data: Buffer.alloc(0),
  });

describe("requireSourceSigner", () => {
  it("accepts transactions that all need the source signature", () => {
    expect(() =>
      requireSourceSigner(
        [tx(sourceSigned()), tx(feePayerTransfer(), sourceSigned())],
        source.toBase58()
      )
    ).to.not.throw();
  });

  it("refuses a transaction the fee payer alone can sign", () => {
    const error = (() => {
      try {
        requireSourceSigner(
          [tx(sourceSigned()), tx(feePayerTransfer())],
          source.toBase58()
        );
      } catch (e) {
        return e;
      }
    })();

    expect(error).to.be.instanceOf(ORPCError);
    expect((error as ORPCError<string, unknown>).code).to.eq(
      "INTERNAL_SERVER_ERROR"
    );
    expect((error as ORPCError<string, unknown>).message).to.eq(
      "Refusing to sign a transaction without the source signer"
    );
  });

  it("refuses a transaction where the source is only a non-signer account", () => {
    const sourceAsAccount = SystemProgram.transfer({
      fromPubkey: feePayer,
      toPubkey: source,
      lamports: 1000,
    });

    expect(() =>
      requireSourceSigner([tx(sourceAsAccount)], source.toBase58())
    ).to.throw("Refusing to sign a transaction without the source signer");
  });
});
