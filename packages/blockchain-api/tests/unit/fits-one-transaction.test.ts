import { type TransactionSigning } from "@helium/spl-utils";
import {
  AddressLookupTableAccount,
  Keypair,
  PublicKey,
  TransactionInstruction,
} from "@solana/web3.js";
import { expect } from "chai";
import { before, describe, it } from "mocha";

/**
 * Type-only, so naming the module here does not import it: it reads the
 * server environment when it loads.
 */
type FitsOneTransactionModule =
  typeof import("../../src/server/api/routers/migration/procedures/helpers/fits-one-transaction");

const key = () => Keypair.generate().publicKey;
const feePayer = key();
const wallet = key();
const signing: TransactionSigning = {
  feePayer: "keypair",
  coSigners: ["wallet"],
};

const SOME_PROGRAM = key();
const instructionOf = (accounts: PublicKey[]) =>
  new TransactionInstruction({
    programId: SOME_PROGRAM,
    keys: [
      { pubkey: wallet, isSigner: true, isWritable: false },
      ...accounts.map((pubkey) => ({
        pubkey,
        isSigner: false,
        isWritable: false,
      })),
    ],
    data: Buffer.alloc(0),
  });

describe("fitsOneTransaction", () => {
  let fitsOneTransaction: FitsOneTransactionModule["fitsOneTransaction"];

  before(async () => {
    // Every server variable the env schema requires without a default.
    process.env.PG_USER = "test";
    process.env.PG_NAME = "test";
    process.env.PG_HOST = "localhost";
    process.env.PG_PORT = "5432";
    process.env.JUPITER_API_KEY = "test";
    process.env.NO_PG = "true";
    ({ fitsOneTransaction } =
      await import("../../src/server/api/routers/migration/procedures/helpers/fits-one-transaction"));
  });

  it("fits a group that is within the packet limit", () => {
    // 2 signatures and 3 + 20 + 2 keys: about 1 000 bytes
    expect(
      fitsOneTransaction({
        instructions: [instructionOf(Array.from({ length: 20 }, key))],
        feePayer,
        addressLookupTables: [],
        signing,
      })
    ).to.be.true;
  });

  it("does not fit a group that is over the packet limit", () => {
    // 2 signatures and 3 + 40 + 2 keys: more than 1 600 bytes
    expect(
      fitsOneTransaction({
        instructions: [instructionOf(Array.from({ length: 40 }, key))],
        feePayer,
        addressLookupTables: [],
        signing,
      })
    ).to.be.false;
  });

  it("counts the instructions of the group together", () => {
    const half = () => instructionOf(Array.from({ length: 20 }, key));
    expect(
      fitsOneTransaction({
        instructions: [half(), half()],
        feePayer,
        addressLookupTables: [],
        signing,
      })
    ).to.be.false;
  });

  it("fits a group whose accounts are in the lookup table", () => {
    const accounts = Array.from({ length: 40 }, key);
    expect(
      fitsOneTransaction({
        instructions: [instructionOf(accounts)],
        feePayer,
        addressLookupTables: [
          new AddressLookupTableAccount({
            key: key(),
            state: {
              deactivationSlot: BigInt("18446744073709551615"),
              lastExtendedSlot: 0,
              lastExtendedSlotStartIndex: 0,
              authority: undefined,
              addresses: accounts,
            },
          }),
        ],
        signing,
      })
    ).to.be.true;
  });
});
