import { AnchorProvider, BN, Program, Wallet } from "@anchor-lang/core";
import { init as initHplCrons } from "@helium/hpl-crons-sdk";
import { organizationKey } from "@helium/organization-sdk";
import { taskKey } from "@helium/tuktuk-sdk";
import { Tuktuk } from "@helium/tuktuk-idls/lib/types/tuktuk";
import {
  init as initVsr,
  PROGRAM_ID as VSR_PROGRAM_ID,
  voteMarkerKey,
} from "@helium/voter-stake-registry-sdk";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import { expect } from "chai";
import { createHash } from "crypto";
import Fastify, { FastifyInstance } from "fastify";
import { readFileSync } from "fs";
import path from "path";
import { Sequelize } from "sequelize";
import { sign } from "tweetnacl";
import { registerProxyVote, urlOrigins } from "../src/proxyVoteRoute";
import {
  applySchema,
  seedPosition,
  seedProxyAssignment,
  startTestDb,
  truncateAll,
} from "./helpers/db";

const HNT_REGISTRAR = "BMnWRWZrWqb6JMKznaDqNxWaWAHoaTzVabM6Qwyh3WKz";
const HELIUM_PROXY_CONFIG = "ADWefNt1foP9YJamZFjcUwuMUanw29bEhtsHBEbfKpWZ";
const ORIGIN = "https://helium-vote-service.web.helium.io";
const THIRTY_DAYS = 30 * 24 * 60 * 60;
const MAX_COUNTS = 3;
const MIN_CRANK_REWARD = 5000;

const key = () => Keypair.generate().publicKey;
const readIdl = (file: string) => JSON.parse(readFileSync(file, "utf8"));
const discriminator = (name: string) =>
  createHash("sha256").update(`global:${name}`).digest().subarray(0, 8);
const COUNT_PROXY_VOTE = discriminator("count_proxy_vote_v0");
const REQUEUE_RELINQUISH = discriminator(
  "requeue_relinquish_expired_vote_marker_v0"
);

describe("POST /v1/proposals/:proposal/proxy-vote/:wallet", () => {
  let stopDb: () => Promise<void>;
  let sequelize: Sequelize;
  let server: FastifyInstance;
  let tuktukProgram: Program<Tuktuk>;
  let hplCronsProgramId: PublicKey;

  const keypair = Keypair.generate();
  const taskQueue = key();
  const TASK_ID = 7;
  const task = taskKey(taskQueue, TASK_ID)[0];
  const proxy = key();
  const proposal = key();
  const mint = key();

  // Chain state the route reads, reset before each test.
  let storedTask: any;
  let proxyChoices: number[];
  let proposalAccount: any;
  let proposalConfig: any;
  let voteOffsetSecs: number;
  let voteMarkers: Map<
    string,
    { choices: number[]; proxyIndex?: number } | Error
  >;

  const pathFor = (p: PublicKey, wallet: PublicKey) =>
    `/v1/proposals/${p.toBase58()}/proxy-vote/${wallet.toBase58()}`;
  const remoteTask = (changes: Record<string, unknown> = {}) => ({
    taskQueue,
    id: TASK_ID,
    queuedAt: new BN(Math.floor(Date.now() / 1000) - 120),
    transaction: {
      remoteV0: {
        url: `${ORIGIN}${pathFor(proposal, proxy)}`,
        signer: keypair.publicKey,
      },
    },
    ...changes,
  });
  const post = (
    body: Record<string, string> = {},
    urlPath = pathFor(proposal, proxy)
  ) =>
    server.inject({
      method: "POST",
      url: urlPath,
      payload: {
        task: task.toBase58(),
        task_queue: taskQueue.toBase58(),
        task_queued_at: storedTask
          ? storedTask.queuedAt.toString()
          : String(Math.floor(Date.now() / 1000) - 120),
        ...body,
      },
    });
  // The instructions of a signed response, each with its program id.
  const instructionsOf = (body: any) => {
    const remote = tuktukProgram.coder.accounts.decode(
      "remoteTaskTransactionV0",
      Buffer.from(body.transaction, "base64")
    );
    return remote.transaction.instructions.map((ix: any) => ({
      programId: new PublicKey(
        body.remaining_accounts[ix.programIdIndex].pubkey
      ),
      data: Buffer.from(ix.data),
    }));
  };
  const withDiscriminator = (body: any, disc: Buffer) =>
    instructionsOf(body).filter((ix: any) =>
      ix.data.subarray(0, 8).equals(disc)
    );

  before(async function () {
    this.timeout(60000);
    stopDb = await startTestDb();
    sequelize = new Sequelize({
      host: process.env.PGHOST,
      port: Number(process.env.PGPORT),
      username: process.env.PGUSER,
      password: process.env.PGPASSWORD,
      database: process.env.PGDATABASE,
      dialect: "postgres",
      logging: false,
    });
    await applySchema(sequelize);

    // No RPC call is made: every account read below is stubbed and every
    // account the instructions need is given.
    const provider = new AnchorProvider(
      new Connection("http://127.0.0.1:1"),
      new Wallet(Keypair.generate()),
      {}
    );
    const repoRoot = path.join(__dirname, "..", "..", "..");
    // The tuktuk IDL as mainnet serves it (0.2.13).
    tuktukProgram = new Program<Tuktuk>(
      readIdl(
        path.join(
          repoRoot,
          "packages/tuktuk-dca-service/tests/fixtures/tuktuk.json"
        )
      ),
      provider
    );
    const voterStakeRegistryProgram = await initVsr(
      provider,
      undefined,
      readIdl(path.join(repoRoot, "target/idl/voter_stake_registry.json"))
    );
    const hplCronsProgram = await initHplCrons(
      provider,
      undefined,
      readIdl(path.join(repoRoot, "target/idl/hpl_crons.json"))
    );
    hplCronsProgramId = hplCronsProgram.programId;

    (tuktukProgram.account.taskV0 as any).fetchNullable = async (
      k: PublicKey
    ) => (storedTask && k.equals(task) ? storedTask : null);
    (tuktukProgram.account.taskQueueV0 as any).fetch = async () => ({
      minCrankReward: new BN(MIN_CRANK_REWARD),
    });
    (voterStakeRegistryProgram.account.proxyMarkerV0 as any).fetch =
      async () => ({ choices: proxyChoices });
    (voterStakeRegistryProgram.account.voteMarkerV0 as any).fetchNullable =
      async (k: PublicKey) => {
        const marker = voteMarkers.get(k.toBase58());
        if (marker instanceof Error) throw marker;
        return marker ?? null;
      };
    const proposalProgram = {
      account: {
        proposalV0: { fetch: async () => proposalAccount },
        proposalConfigV0: { fetch: async () => proposalConfig },
      },
    } as any;
    const stateControllerProgram = {
      account: {
        resolutionSettingsV0: {
          fetch: async () => ({
            settings: {
              nodes: [{ offsetFromStartTs: { offset: new BN(voteOffsetSecs) } }],
            },
          }),
        },
      },
    } as any;

    server = Fastify();
    registerProxyVote(server, {
      getPrograms: async () => ({
        tuktukProgram,
        proposalProgram,
        voterStakeRegistryProgram,
        hplCronsProgram,
        stateControllerProgram,
      }),
      keypair,
      sequelize,
      allowedQueues: [taskQueue],
      allowedOrigins: [ORIGIN],
      maxVotingPeriodSecs: THIRTY_DAYS,
      maxProxyCountsPerPosition: MAX_COUNTS,
    });
    await server.ready();
  });

  after(async () => {
    await server?.close();
    await sequelize?.close();
    await stopDb?.();
  });

  beforeEach(async () => {
    await truncateAll(sequelize);
    storedTask = remoteTask();
    proxyChoices = [0];
    proposalAccount = {
      namespace: organizationKey("Helium")[0],
      proposalConfig: key(),
      state: { voting: { startTs: new BN(Math.floor(Date.now() / 1000)) } },
    };
    proposalConfig = {
      voteController: new PublicKey(HNT_REGISTRAR),
      stateController: key(),
      onVoteHook: key(),
    };
    voteOffsetSecs = 3 * 24 * 60 * 60;
    voteMarkers = new Map();
    // One position the proxy holds, with no vote yet.
    await seedPosition(sequelize, {
      address: key().toBase58(),
      mint: mint.toBase58(),
      registrar: HNT_REGISTRAR,
    });
    await seedProxyAssignment(sequelize, {
      address: key().toBase58(),
      voter: proxy.toBase58(),
      index: 1,
      asset: mint.toBase58(),
      proxyConfig: HELIUM_PROXY_CONFIG,
    });
  });

  it("refuses a task that does not exist and signs nothing", async () => {
    storedTask = null;

    const res = await post();

    expect(res.statusCode).to.equal(404);
    expect(res.json()).to.not.have.property("signature");
  });

  it("refuses a task queue that is not allowed", async () => {
    const otherQueue = key();
    storedTask = remoteTask({ taskQueue: otherQueue });

    const res = await post({ task_queue: otherQueue.toBase58() });

    expect(res.statusCode).to.equal(400);
    expect(res.json()).to.not.have.property("signature");
  });

  it("refuses a task_queued_at that is not the stored one", async () => {
    const res = await post({
      task_queued_at: storedTask.queuedAt.subn(1).toString(),
    });

    expect(res.statusCode).to.equal(409);
    expect(res.json()).to.not.have.property("signature");
  });

  it("refuses a request for another proposal than the task URL names", async () => {
    const res = await post({}, pathFor(key(), proxy));

    expect(res.statusCode).to.equal(400);
    expect(res.json()).to.not.have.property("signature");
  });

  it("refuses a proposal outside the Helium organizations", async () => {
    proposalAccount.namespace = key();

    const res = await post();

    expect(res.statusCode).to.equal(400);
    expect(res.json()).to.not.have.property("signature");
  });

  it("refuses a proposal whose votes are not counted by the HNT registrar", async () => {
    proposalConfig.voteController = key();

    const res = await post();

    expect(res.statusCode).to.equal(400);
    expect(res.json()).to.not.have.property("signature");
  });

  it("refuses a proposal that is neither voting nor resolved", async () => {
    proposalAccount.state = { cancelled: {} };

    const res = await post();

    expect(res.statusCode).to.equal(400);
    expect(res.json()).to.not.have.property("signature");
  });

  it("queues the clean-up at the proposal end when it is near", async () => {
    const res = await post();

    const cleanups = withDiscriminator(res.json(), REQUEUE_RELINQUISH);
    expect(cleanups).to.have.length(1);
    expect(cleanups[0].programId.toBase58()).to.equal(
      hplCronsProgramId.toBase58()
    );
    expect(Number(cleanups[0].data.readBigInt64LE(8))).to.equal(
      proposalAccount.state.voting.startTs.toNumber() + 3 * 24 * 60 * 60
    );
  });

  it("queues the clean-up no later than the maximum voting period", async () => {
    voteOffsetSecs = 10 * 365 * 24 * 60 * 60;
    const before = Math.floor(Date.now() / 1000);

    const res = await post();

    const after = Math.ceil(Date.now() / 1000);
    const cleanups = withDiscriminator(res.json(), REQUEUE_RELINQUISH);
    expect(cleanups).to.have.length(1);
    expect(Number(cleanups[0].data.readBigInt64LE(8))).to.be.within(
      before + THIRTY_DAYS,
      after + THIRTY_DAYS
    );
  });

  it("queues no clean-up for a vote marker that already exists", async () => {
    voteMarkers.set(voteMarkerKey(mint, proposal)[0].toBase58(), {
      choices: [1],
    });

    const res = await post();

    expect(res.statusCode).to.equal(200);
    expect(withDiscriminator(res.json(), COUNT_PROXY_VOTE)).to.have.length(1);
    expect(withDiscriminator(res.json(), REQUEUE_RELINQUISH)).to.have.length(
      0
    );
  });

  it("stops counting a position after the maximum number of counts", async () => {
    const counted: number[] = [];
    for (let i = 0; i <= MAX_COUNTS; i++) {
      // The proxy changes its vote before each request.
      proxyChoices = [i % 2];

      const res = await post();

      expect(res.statusCode).to.equal(200);
      counted.push(withDiscriminator(res.json(), COUNT_PROXY_VOTE).length);
      // The count lands.
      voteMarkers.set(voteMarkerKey(mint, proposal)[0].toBase58(), {
        choices: proxyChoices,
      });
    }

    expect(counted).to.deep.equal([1, 1, 1, 0]);
  });

  it("does not count again a vote the position owner withdrew", async () => {
    const first = await post();
    expect(withDiscriminator(first.json(), COUNT_PROXY_VOTE)).to.have.length(1);
    // The count lands, then the owner relinquishes the vote.
    voteMarkers.set(voteMarkerKey(mint, proposal)[0].toBase58(), {
      choices: [],
      proxyIndex: 0,
    });

    const res = await post();

    expect(res.statusCode).to.equal(200);
    expect(withDiscriminator(res.json(), COUNT_PROXY_VOTE)).to.have.length(0);
  });

  it("counts again, with its clean-up, a vote whose count did not land", async () => {
    await post();

    const res = await post();

    expect(res.statusCode).to.equal(200);
    expect(withDiscriminator(res.json(), COUNT_PROXY_VOTE)).to.have.length(1);
    expect(withDiscriminator(res.json(), REQUEUE_RELINQUISH)).to.have.length(
      1
    );
  });

  it("counts again a vote the proxy withdrew and then cast again", async () => {
    const first = await post();
    expect(withDiscriminator(first.json(), COUNT_PROXY_VOTE)).to.have.length(1);
    // The count lands, then the proxy relinquishes the vote. The marker keeps
    // the proxy index of the assignment.
    voteMarkers.set(voteMarkerKey(mint, proposal)[0].toBase58(), {
      choices: [],
      proxyIndex: 1,
    });

    const res = await post();

    expect(res.statusCode).to.equal(200);
    expect(withDiscriminator(res.json(), COUNT_PROXY_VOTE)).to.have.length(1);
  });

  const storedCount = async () =>
    (
      (await sequelize.query(
        "SELECT count FROM proxy_vote_counts WHERE mint = :mint",
        { replacements: { mint: mint.toBase58() } }
      )) as any[]
    )[0][0]?.count;

  it("serves again, with no new count, a vote whose count did not land", async () => {
    for (let i = 0; i <= MAX_COUNTS; i++) {
      const res = await post();
      expect(res.statusCode).to.equal(200);
      expect(withDiscriminator(res.json(), COUNT_PROXY_VOTE)).to.have.length(1);
    }
    expect(await storedCount()).to.equal(1);
  });

  it("serves again the last vote change at the cap while it has not landed", async () => {
    for (let i = 0; i < MAX_COUNTS; i++) {
      proxyChoices = [i % 2];
      const res = await post();
      expect(withDiscriminator(res.json(), COUNT_PROXY_VOTE)).to.have.length(1);
      if (i < MAX_COUNTS - 1) {
        voteMarkers.set(voteMarkerKey(mint, proposal)[0].toBase58(), {
          choices: proxyChoices,
        });
      }
    }
    const res = await post();
    expect(res.statusCode).to.equal(200);
    expect(withDiscriminator(res.json(), COUNT_PROXY_VOTE)).to.have.length(1);
    expect(await storedCount()).to.equal(MAX_COUNTS);
  });

  it("signs nothing when a vote marker cannot be read", async () => {
    voteMarkers.set(
      voteMarkerKey(mint, proposal)[0].toBase58(),
      new Error("read failed")
    );

    const res = await post();

    expect(res.statusCode).to.equal(503);
    expect(res.json()).to.not.have.property("signature");
  });

  it("signs a count for a position the proxy has not voted", async () => {
    const res = await post();

    expect(res.statusCode).to.equal(200);
    const body = res.json();
    expect(
      sign.detached.verify(
        Buffer.from(body.transaction, "base64"),
        Buffer.from(body.signature, "base64"),
        keypair.publicKey.toBytes()
      )
    ).to.equal(true);
    const counts = withDiscriminator(body, COUNT_PROXY_VOTE);
    expect(counts).to.have.length(1);
    expect(counts[0].programId.toBase58()).to.equal(VSR_PROGRAM_ID.toBase58());
  });
});

describe("urlOrigins", () => {
  it("reads the origin of each entry in a comma-separated list", () => {
    expect(
      urlOrigins(" https://a.example/v1 , ,http://b.example:8080", "ORIGINS")
    ).to.deep.equal(["https://a.example", "http://b.example:8080"]);
  });

  it("refuses an entry without an http or https scheme", () => {
    expect(() => urlOrigins("a.example", "ORIGINS")).to.throw("ORIGINS");
    expect(() => urlOrigins("ftp://a.example", "ORIGINS")).to.throw("ORIGINS");
  });
});
