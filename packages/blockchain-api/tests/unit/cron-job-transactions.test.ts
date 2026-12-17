import { Program, Provider } from "@anchor-lang/core";
import { PROGRAM_ID as CRON_PROGRAM_ID } from "@helium/cron-sdk";
import { Keypair } from "@solana/web3.js";
import { expect } from "chai";
import { describe, it } from "mocha";
import { cronJobTransactions } from "../../src/lib/utils/cron-job-transactions";
import {
  CRON_JOB_TRANSACTION_DISCRIMINATOR,
  cronChain,
  cronIdl,
  storedCronAccount,
} from "./helpers/cron-transactions";

const OTHER_ACCOUNT_DISCRIMINATOR = [1, 2, 3, 4, 5, 6, 7, 8];

describe("cronJobTransactions", () => {
  const cronJob = Keypair.generate().publicKey;
  const otherCronJob = Keypair.generate().publicKey;
  const cronTx = (id: number, of = cronJob, lamports = 100) =>
    storedCronAccount(CRON_JOB_TRANSACTION_DISCRIMINATOR, id, of, lamports);

  it("reads the transactions of one cron in one call, sorted by id", async () => {
    const third = cronTx(7, cronJob, 300);
    const first = cronTx(0, cronJob, 100);
    const second = cronTx(2, cronJob, 200);
    const { connection, programAccountReads } = cronChain([
      third,
      cronTx(1, otherCronJob, 400),
      first,
      // Another account kind with the cron's key at the same offset.
      storedCronAccount(OTHER_ACCOUNT_DISCRIMINATOR, 3, cronJob, 500),
      second,
    ]);
    const cronProgram = new Program(cronIdl, { connection } as Provider);

    const txs = await cronJobTransactions(
      connection,
      cronProgram as never,
      cronJob
    );

    expect(
      txs.map(({ pubkey, lamports, tx }) => ({
        pubkey: pubkey.toBase58(),
        lamports,
        id: tx.id,
        cronJob: tx.cronJob.toBase58(),
      }))
    ).to.deep.eq([
      {
        pubkey: first.pubkey.toBase58(),
        lamports: 100,
        id: 0,
        cronJob: cronJob.toBase58(),
      },
      {
        pubkey: second.pubkey.toBase58(),
        lamports: 200,
        id: 2,
        cronJob: cronJob.toBase58(),
      },
      {
        pubkey: third.pubkey.toBase58(),
        lamports: 300,
        id: 7,
        cronJob: cronJob.toBase58(),
      },
    ]);
    expect(programAccountReads.map((id) => id.toBase58())).to.deep.eq([
      CRON_PROGRAM_ID.toBase58(),
    ]);
  });

  it("returns no transactions for a cron that has none", async () => {
    const { connection } = cronChain([cronTx(0, otherCronJob)]);
    const cronProgram = new Program(cronIdl, { connection } as Provider);

    expect(
      await cronJobTransactions(connection, cronProgram as never, cronJob)
    ).to.deep.eq([]);
  });
});
