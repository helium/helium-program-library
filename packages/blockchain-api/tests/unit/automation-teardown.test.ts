import { existsSync, readFileSync } from "fs";
import { resolve } from "path";
import { Program, Provider } from "@anchor-lang/core";
import {
  cronJobKey,
  cronJobNameMappingKey,
  PROGRAM_ID as CRON_PROGRAM_ID,
} from "@helium/cron-sdk";
import {
  entityCronAuthorityKey,
  init as initHplCrons,
  PROGRAM_ID as HPL_CRONS_PROGRAM_ID,
} from "@helium/hpl-crons-sdk";
import { Keypair, PublicKey, SystemProgram } from "@solana/web3.js";
import { expect } from "chai";
import { after, before, describe, it } from "mocha";
import { cronJobTransactions } from "../../src/lib/utils/cron-job-transactions";
import { forgetServerModules } from "../e2e/helpers/server";
import {
  CRON_JOB_TRANSACTION_DISCRIMINATOR,
  cronChain,
  cronIdl,
  Stored,
  storedCronAccount,
} from "./helpers/cron-transactions";

/**
 * Type-only, so naming the module here does not import it: it reads a
 * validated env at load, which only exists once `before` has set one up.
 */
type HelpersModule =
  typeof import("../../src/server/api/routers/hotspots/procedures/automation-data-helpers");

const BUILT_HPL_CRONS_IDL = resolve(
  __dirname,
  "../../../../target/idl/hpl_crons.json"
);

// From the built hpl_crons IDL.
const REMOVE_ENTITY_FROM_CRON = [191, 93, 2, 172, 127, 3, 1, 16];
const CLOSE_ENTITY_CLAIM_CRON = [224, 5, 69, 48, 156, 173, 52, 119];

describe("entity-claim cron teardown", () => {
  let helpers: HelpersModule;
  let hplCronsIdl: unknown;

  const wallet = Keypair.generate().publicKey;
  const authority = entityCronAuthorityKey(wallet)[0];
  const cronJob = cronJobKey(authority, 0)[0];
  const nameMapping = cronJobNameMappingKey(authority, "entity_claim")[0];
  const otherCronJob = Keypair.generate().publicKey;
  const cronTx = (id: number, of = cronJob, lamports = 100) =>
    storedCronAccount(CRON_JOB_TRANSACTION_DISCRIMINATOR, id, of, lamports);
  const taskReturnAccount = (seed: string) =>
    PublicKey.findProgramAddressSync(
      [Buffer.from(seed), cronJob.toBuffer()],
      CRON_PROGRAM_ID
    )[0];
  const account = (
    pubkey: PublicKey,
    lamports: number,
    owner: PublicKey
  ): Stored => ({
    pubkey,
    account: { data: Buffer.alloc(0), lamports, owner },
  });

  before(async () => {
    if (!existsSync(BUILT_HPL_CRONS_IDL)) {
      throw new Error(
        `${BUILT_HPL_CRONS_IDL} is missing. Run \`anchor build -p hpl_crons\` at the repo root first.`
      );
    }
    hplCronsIdl = JSON.parse(readFileSync(BUILT_HPL_CRONS_IDL, "utf8"));
    process.env.PG_USER = "test";
    process.env.PG_NAME = "test";
    process.env.PG_HOST = "localhost";
    process.env.PG_PORT = "5432";
    process.env.JUPITER_API_KEY = "test";
    process.env.NO_PG = "true";
    forgetServerModules();
    helpers =
      await import("../../src/server/api/routers/hotspots/procedures/automation-data-helpers");
  });

  after(() => {
    forgetServerModules();
  });

  it("removes each live claim by its own id and account, then closes the cron", async () => {
    // Ids 1 and 3 to 6 were removed one by one.
    const live = [cronTx(7), cronTx(0), cronTx(2)];
    const { connection } = cronChain([...live, cronTx(1, otherCronJob)]);
    const provider = {
      connection,
      publicKey: wallet,
      wallet: { publicKey: wallet },
    } as unknown as Provider;
    const hplCronsProgram = await initHplCrons(
      provider as never,
      HPL_CRONS_PROGRAM_ID,
      hplCronsIdl as never
    );

    const instructions = await helpers.buildTeardownInstructions(
      hplCronsProgram,
      await cronJobTransactions(
        connection,
        new Program(cronIdl, provider) as never,
        cronJob
      ),
      cronJob,
      authority,
      wallet
    );

    const removals = instructions.slice(0, -1);
    expect(
      removals.map((ix) => ({
        discriminator: [...ix.data.subarray(0, 8)],
        index: ix.data.readUInt32LE(8),
      }))
    ).to.deep.eq(
      [0, 2, 7].map((index) => ({
        discriminator: REMOVE_ENTITY_FROM_CRON,
        index,
      }))
    );
    const removed = [live[1], live[2], live[0]];
    removals.forEach((ix, i) => {
      const keys = ix.keys.map((key) => key.pubkey.toBase58());
      expect(keys).to.include(removed[i].pubkey.toBase58());
      expect(keys).to.include(cronJob.toBase58());
    });
    const close = instructions[instructions.length - 1];
    expect([...close.data.subarray(0, 8)]).to.deep.eq(CLOSE_ENTITY_CLAIM_CRON);
    expect(close.keys.map((key) => key.pubkey.toBase58())).to.include(
      nameMapping.toBase58()
    );
  });

  it("counts the lamports of the live claims, the name mapping and the cron's task return accounts", async () => {
    const { connection, programAccountReads } = cronChain(
      [
        cronTx(0, cronJob, 100),
        cronTx(5, cronJob, 200),
        cronTx(0, otherCronJob, 4000),
      ],
      [
        account(nameMapping, 30, CRON_PROGRAM_ID),
        account(taskReturnAccount("task_return_account_1"), 7, CRON_PROGRAM_ID),
        // Not owned by the cron program: the close does not drain it.
        account(
          taskReturnAccount("task_return_account_2"),
          9000,
          SystemProgram.programId
        ),
      ]
    );

    const cronTxs = await cronJobTransactions(
      connection,
      new Program(cronIdl, { connection } as Provider) as never,
      cronJob
    );

    expect(
      await helpers.teardownAccountsRefundLamports(
        connection,
        cronTxs,
        cronJob,
        authority
      )
    ).to.eq(337);
    // The count uses the caller's read: it does not read the cron again.
    expect(programAccountReads).to.have.length(1);
  });
});
