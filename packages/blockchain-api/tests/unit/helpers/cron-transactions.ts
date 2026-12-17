import { Idl, utils } from "@anchor-lang/core";
import { PROGRAM_ID as CRON_PROGRAM_ID } from "@helium/cron-sdk";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";

// From the published cron IDL.
export const CRON_JOB_TRANSACTION_DISCRIMINATOR = [
  117, 255, 57, 94, 180, 229, 113, 39,
];

/**
 * The head of the cron IDL's transaction account: the fields the read filters
 * and sorts on.
 */
export const cronIdl = {
  address: CRON_PROGRAM_ID.toBase58(),
  metadata: { name: "cron", version: "0.0.0", spec: "0.1.0" },
  instructions: [],
  accounts: [
    {
      name: "CronJobTransactionV0",
      discriminator: CRON_JOB_TRANSACTION_DISCRIMINATOR,
    },
  ],
  types: [
    {
      name: "CronJobTransactionV0",
      type: {
        kind: "struct",
        fields: [
          { name: "id", type: "u32" },
          { name: "cron_job", type: "pubkey" },
        ],
      },
    },
  ],
} as Idl;

export type Stored = {
  pubkey: PublicKey;
  account: { data: Buffer; lamports: number; owner: PublicKey };
};

/** A cron program account: discriminator, id, then the cron job's key. */
export const storedCronAccount = (
  discriminator: number[],
  id: number,
  cronJob: PublicKey,
  lamports: number
): Stored => {
  const head = Buffer.alloc(12);
  Buffer.from(discriminator).copy(head);
  head.writeUInt32LE(id, 8);
  return {
    pubkey: Keypair.generate().publicKey,
    account: {
      data: Buffer.concat([head, cronJob.toBuffer()]),
      lamports,
      owner: CRON_PROGRAM_ID,
    },
  };
};

type Memcmp = { memcmp: { offset: number; bytes: string } };

/**
 * A connection that answers getProgramAccounts as an RPC node does, and serves
 * `others` by key. `programAccountReads` holds the program of each
 * getProgramAccounts call.
 */
export const cronChain = (programAccounts: Stored[], others: Stored[] = []) => {
  const programAccountReads: PublicKey[] = [];
  const byKey = new Map(
    others.map(({ pubkey, account }) => [pubkey.toBase58(), account])
  );
  const connection = {
    getProgramAccounts: async (
      programId: PublicKey,
      { filters }: { filters: Memcmp[] }
    ) => {
      programAccountReads.push(programId);
      return programAccounts.filter(({ account }) =>
        filters.every(({ memcmp: { offset, bytes } }) => {
          const want = utils.bytes.bs58.decode(bytes);
          return account.data
            .subarray(offset, offset + want.length)
            .equals(want);
        })
      );
    },
    getAccountInfo: async (key: PublicKey) => byKey.get(key.toBase58()) ?? null,
    getMultipleAccountsInfo: async (keys: PublicKey[]) =>
      keys.map((key) => byKey.get(key.toBase58()) ?? null),
  } as unknown as Connection;
  return { connection, programAccountReads };
};
