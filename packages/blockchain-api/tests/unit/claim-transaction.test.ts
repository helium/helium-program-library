import { ORPCError } from "@orpc/server";
import {
  Keypair,
  PublicKey,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";
import { expect } from "chai";
import { before, describe, it } from "mocha";

/**
 * Type-only, so naming the module here does not import it: it reads a
 * validated env at load, which only exists once `before` has set one up.
 */
type ClaimTransactionModule =
  typeof import("../../src/lib/utils/claim-transaction");

/**
 * A v0 transaction with one signature, no lookup table, and one instruction
 * that names `accounts` accounts and carries `dataBytes` of data. On the wire
 * it takes 170 + 33 * accounts + 1 + dataBytes bytes while `accounts` and
 * `dataBytes` are each under 128:
 *
 *   1 + 64             signature count and the one signature
 *   1 + 3              version prefix and header
 *   1 + 32 * (2 + a)   key count, then the payer, the program and the accounts
 *   32                 recent blockhash
 *   1                  instruction count
 *   1 + 1 + a + 1 + d  program index, account indexes and data, each sized
 *   1                  lookup count
 */
const transactionOf = (
  accounts: number,
  dataBytes: number,
): VersionedTransaction =>
  new VersionedTransaction(
    new TransactionMessage({
      payerKey: Keypair.generate().publicKey,
      recentBlockhash: PublicKey.default.toBase58(),
      instructions: [
        new TransactionInstruction({
          programId: Keypair.generate().publicKey,
          keys: Array.from({ length: accounts }, () => ({
            pubkey: Keypair.generate().publicKey,
            isSigner: false,
            isWritable: false,
          })),
          data: Buffer.alloc(dataBytes),
        }),
      ],
    }).compileToV0Message(),
  );

describe("assertClaimTransactionFits", () => {
  let assertClaimTransactionFits: ClaimTransactionModule["assertClaimTransactionFits"];

  before(async () => {
    // Every server variable the env schema requires without a default.
    process.env.PG_USER = "test";
    process.env.PG_NAME = "test";
    process.env.PG_HOST = "localhost";
    process.env.PG_PORT = "5432";
    process.env.JUPITER_API_KEY = "test";
    process.env.NO_PG = "true";
    ({ assertClaimTransactionFits } =
      await import("../../src/lib/utils/claim-transaction"));
  });

  it("accepts a transaction of exactly one packet", () => {
    // 170 + 33 * 30 + 1 + 71 = 1232
    const tx = transactionOf(30, 71);

    expect(tx.serialize().length).to.eq(1232);
    expect(() => assertClaimTransactionFits(tx)).to.not.throw();
  });

  it("refuses a transaction one byte over a packet, and names its size", () => {
    // 170 + 33 * 30 + 1 + 72 = 1233
    expect(() => assertClaimTransactionFits(transactionOf(30, 72))).to.throw(
      /1233 bytes.*1232/,
    );
  });

  it("refuses a transaction too large to serialize, and names its size", () => {
    // 170 + 33 * 40 + 1 + 0 = 1491
    expect(() => assertClaimTransactionFits(transactionOf(40, 0))).to.throw(
      /1491 bytes.*1232/,
    );
  });

  it("refuses with an error the caller is shown", () => {
    expect(() => assertClaimTransactionFits(transactionOf(30, 72)))
      .to.throw(ORPCError, /lookup table must hold/)
      .that.includes({ code: "BAD_REQUEST", status: 400 });
  });
});
