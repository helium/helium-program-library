import {
  AddressLookupTableAccount,
  Connection,
  Keypair,
  PublicKey,
  SendOptions,
  SystemProgram,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";
import { expect } from "chai";
import { before, describe, it } from "mocha";

type SubmissionModule =
  typeof import("../../src/lib/utils/transaction-submission");

const WELCOME_PACK_PROGRAM = new PublicKey(
  "we1cGnTxTkDP9Sk49dw1d3T7ik7V2NfnY4qDGCDHXfC",
);
const payer = Keypair.generate().publicKey;
const accountInTable = Keypair.generate().publicKey;
const lookupTable = new AddressLookupTableAccount({
  key: Keypair.generate().publicKey,
  state: {
    deactivationSlot: BigInt("18446744073709551615"),
    lastExtendedSlot: 0,
    lastExtendedSlotStartIndex: 0,
    addresses: [accountInTable],
  },
});

const serialize = (instruction: TransactionInstruction): string =>
  Buffer.from(
    new VersionedTransaction(
      new TransactionMessage({
        payerKey: payer,
        recentBlockhash: Keypair.generate().publicKey.toBase58(),
        instructions: [instruction],
      }).compileToV0Message([lookupTable]),
    ).serialize(),
  ).toString("base64");

/** A connection that records the options of every send. */
const recordingConnection = () => {
  const sent: Array<SendOptions | undefined> = [];
  const connection = {
    sendRawTransaction: async (_raw: Uint8Array, options?: SendOptions) => {
      sent.push(options);
      return "signature";
    },
  } as unknown as Connection;
  return { connection, sent };
};

describe("submitSingleTransaction", () => {
  let submitSingleTransaction: SubmissionModule["submitSingleTransaction"];

  before(async () => {
    // Every server variable the env schema requires without a default.
    process.env.PG_USER = "test";
    process.env.PG_NAME = "test";
    process.env.PG_HOST = "localhost";
    process.env.PG_PORT = "5432";
    process.env.JUPITER_API_KEY = "test";
    ({ submitSingleTransaction } =
      await import("../../src/lib/utils/transaction-submission"));
  });

  it("simulates a welcome-pack transaction before it is sent", async () => {
    const { connection, sent } = recordingConnection();
    const welcomePackCall = new TransactionInstruction({
      programId: WELCOME_PACK_PROGRAM,
      // Read through the lookup table, so not every key is in the message.
      keys: [{ pubkey: accountInTable, isSigner: false, isWritable: true }],
      data: Buffer.from([1, 2, 3]),
    });

    await submitSingleTransaction(connection, serialize(welcomePackCall));

    expect(sent).to.deep.equal([{ skipPreflight: false }]);
  });

  it("sends any other transaction without a simulation", async () => {
    const { connection, sent } = recordingConnection();
    const transfer = SystemProgram.transfer({
      fromPubkey: payer,
      toPubkey: accountInTable,
      lamports: 1,
    });

    await submitSingleTransaction(connection, serialize(transfer));

    expect(sent).to.deep.equal([{ skipPreflight: true }]);
  });
});
