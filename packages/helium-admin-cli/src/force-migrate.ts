import * as anchor from "@anchor-lang/core";
import { init as initCron } from "@helium/cron-sdk";
import { entityCreatorKey } from "@helium/helium-entity-manager-sdk";
import { daoKey } from "@helium/helium-sub-daos-sdk";
import { TASK_QUEUE_ID } from "@helium/hpl-crons-sdk";
import { init as initLazyDistributor } from "@helium/lazy-distributor-sdk";
import { init as initMiniFanout } from "@helium/mini-fanout-sdk";
import { init as initTuktuk } from "@helium/tuktuk-sdk";
import { chunks, HNT_MINT, sleep } from "@helium/spl-utils";
import { init as initVsr } from "@helium/voter-stake-registry-sdk";
import { init as initWelcomePack } from "@helium/welcome-pack-sdk";
import {
  getAssociatedTokenAddressSync,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import {
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
} from "@solana/web3.js";
import axios from "axios";
import fs from "fs";
import path from "path";
import yargs from "yargs/yargs";
import {
  Classification,
  classifyWallet,
  mintsToPrice,
  SOL_MINT,
} from "./force-migrate/classify";
import {
  axiosHttp,
  CalibrationRow,
  calibrateWallet,
  CommitApiUrl,
  commitApiUrl,
  DEFAULT_API_URL,
  fetchEntityKeys,
  MAX_CALIBRATE,
  RateLimited,
  renderCalibration,
  Sampler,
} from "./force-migrate/calibrate";
import {
  CommitDeps,
  dryRunReading,
  Pacer,
  unpricedMovable,
  runCommit,
  StopFlag,
  commitPreflight,
} from "./force-migrate/commit";
import { privyDestination } from "./force-migrate/destination";
import {
  REHEARSE_HEADER,
  rehearseCsvLine,
  RehearseDeps,
  rehearseFlagsFault,
  RehearseStop,
  RehearseSummary,
  rehearseWallet,
  RehearseWallet,
  rpcSimulate,
} from "./force-migrate/rehearse";
import { axiosHeaderHttp, ExpressClient } from "./force-migrate/express";
import { RunLog } from "./force-migrate/runlog";
import {
  DEFAULT_JITO_URL,
  DEFAULT_SEND_OPTIONS,
  rpcChain,
} from "./force-migrate/send";
import {
  ASSUMPTIONS,
  ATA_SPACE,
  FeeInputs,
  FeeRun,
  linearRent,
  mintsToMove,
  movableSolLamports,
  PriorityPrices,
  Rent,
} from "./force-migrate/fees";
import { MagicWalletRow, parseMagicWalletCsv } from "./force-migrate/input";
import {
  CommitCredentials,
  parseCommitCredentials,
  readPrivyCredentials,
} from "./force-migrate/credentials";
import { isInsideGitWorkTree } from "./force-migrate/out-dir";
import {
  fetchWalletOverview,
  OverviewContext,
  WalletOverview,
} from "./force-migrate/overview";
import {
  jupiterPriceFetcher,
  PriceCache,
  Prices,
} from "./force-migrate/prices";
import {
  noPrivyLookup,
  PrivyCache,
  PrivyResult,
  privyRestLookup,
} from "./force-migrate/privy";
import {
  csvLine,
  EDGE_CASES_HEADER,
  edgeCaseCsvLine,
  ReportRow,
  RunSummary,
} from "./force-migrate/report";

type WalletReport = {
  line: number;
  email: string;
  magicWallet: string;
  columns: Record<string, string>;
} & ({ overview: WalletOverview } | { error: string });

const READ_ATTEMPTS = 3;
const READ_RETRY_DELAY_MS = 2000;

/** Reads one Magic wallet. A failed read, usually a rate limit, runs again. */
const reportWallet = async (
  ctx: OverviewContext,
  { line, email, magicWallet, columns }: MagicWalletRow
): Promise<WalletReport> => {
  const base = { line, email, magicWallet: magicWallet.toBase58(), columns };
  for (let attempt = 1; ; attempt++) {
    try {
      return { ...base, overview: await fetchWalletOverview(ctx, magicWallet) };
    } catch (e) {
      if (attempt >= READ_ATTEMPTS) {
        return { ...base, error: e instanceof Error ? e.message : String(e) };
      }
      await sleep(READ_RETRY_DELAY_MS * attempt);
    }
  }
};

/** Rent by size from two live reads, checked against a third. */
const liveRent = async (connection: Connection): Promise<Rent> => {
  const [zero, ata, probe] = await Promise.all(
    [0, ATA_SPACE, 1000].map((n) =>
      connection.getMinimumBalanceForRentExemption(n)
    )
  );
  const rent = linearRent(zero, ata);
  if (rent(1000) !== probe) {
    throw new Error(
      `Rent is not linear: ${rent(1000)} != ${probe} lamports for 1000 bytes`
    );
  }
  return rent;
};

/** Mints of the SPL Token and Token-2022 accounts a World wallet holds. */
const worldWalletMints = async (
  connection: Connection,
  wallet: string
): Promise<string[]> => {
  const owner = new PublicKey(wallet);
  const held = await Promise.all(
    [TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID].map(async (programId) => {
      const { value } = await connection.getParsedTokenAccountsByOwner(owner, {
        programId,
      });
      // Only the derived ATA is the destination; another account of the mint
      // is not.
      return value
        .map(({ pubkey, account }) => ({
          pubkey,
          mint: new PublicKey(account.data.parsed.info.mint),
        }))
        .filter(({ pubkey, mint }) =>
          pubkey.equals(
            getAssociatedTokenAddressSync(mint, owner, true, programId)
          )
        )
        .map(({ mint }) => mint.toBase58());
    })
  );
  return held.flat();
};

/** Accounts a migrate transaction writes or calls, for the fee estimate. */
const PRIORITY_ACCOUNTS = [
  "BGUMAp9Gq7iTEuizy4pqaxsTyUCBK68MDfK752saRPUY",
  "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
  TASK_QUEUE_ID.toBase58(),
];

/** One Helius estimate per run: recommended for base, High for stress. */
const livePriority = async (url: string): Promise<PriorityPrices> => {
  const estimate = async (options: object): Promise<number> => {
    const { data } = await axios.post(url, {
      jsonrpc: "2.0",
      id: "force-migrate",
      method: "getPriorityFeeEstimate",
      params: [{ accountKeys: PRIORITY_ACCOUNTS, options }],
    });
    if (data.error) throw new Error(`Priority fee: ${data.error.message}`);
    return Math.min(
      Math.ceil(data.result.priorityFeeEstimate),
      ASSUMPTIONS.maxPriorityMicroLamports
    );
  };
  const [base, stress] = await Promise.all([
    estimate({ recommended: true, evaluateEmptySlotAsZero: true }),
    estimate({ priorityLevel: "High", evaluateEmptySlotAsZero: true }),
  ]);
  return { base, stress };
};

/** The live dependencies of --rehearse. Not one of them signs or sends. */
const rehearseDeps = (a: {
  connection: Connection;
  feePayer: PublicKey;
  apiUrl: CommitApiUrl;
  minUsd: number;
  zeroByteRentLamports: number;
  callsPerHour: number;
  maxCallsPerWallet: number;
}): RehearseDeps => ({
  feePayer: a.feePayer,
  maxCallsPerWallet: a.maxCallsPerWallet,
  minUsd: a.minUsd,
  zeroByteRentLamports: a.zeroByteRentLamports,
  standIn: () => Keypair.generate().publicKey,
  entityKeys: (owner) => fetchEntityKeys(axiosHttp, a.apiUrl, owner),
  lamports: (key) => a.connection.getBalance(key),
  destinationMints: (destination) =>
    worldWalletMints(a.connection, destination.toBase58()),
  migrate: (body) => axiosHttp.post(`${a.apiUrl}/migration/migrate`, body),
  lookupTable: (key) =>
    a.connection.getAddressLookupTable(key).then((r) => r.value),
  simulate: rpcSimulate(a.connection),
  pacer: new Pacer(a.callsPerHour, Date.now, sleep),
});

export async function run(args: any = process.argv) {
  const yarg = yargs(args).options({
    url: {
      alias: "u",
      type: "string",
      describe: "Mainnet RPC URL with DAS support",
      demandOption: true,
    },
    input: {
      type: "string",
      describe:
        "CSV with an email column and a magic_wallet_addresses column (';'-separated)",
      demandOption: true,
    },
    out: {
      type: "string",
      describe: "Report directory. Must be outside any git repository",
      demandOption: true,
    },
    minUsd: {
      type: "number",
      describe:
        "A holding below this USD value has no value. 0 counts any value above zero",
      default: 0,
    },
    edgeUsd: {
      type: "number",
      describe:
        "An off-path token below this USD value, or without a price, is dust: it is ignored and stays in the Magic wallet",
      default: 1,
    },
    minLiquidity: {
      type: "number",
      describe: "Ignore a Jupiter price whose liquidity is below this USD",
      default: 1000,
    },
    jupiterUrl: {
      type: "string",
      describe: "Jupiter API base URL. Set JUPITER_API_KEY to send a key",
      default: process.env.JUPITER_API_URL || "https://lite-api.jup.ag",
    },
    limit: {
      type: "number",
      describe: "Read only the first N Magic wallets, for a smoke run",
    },
    concurrency: {
      type: "number",
      describe:
        "Magic wallets read in parallel; with --rehearse, also rehearsed in parallel; with --commit, emails migrated in parallel. Default 20, or 5 with --commit",
    },
    calibrate: {
      type: "number",
      describe: `After the dry run, build up to N sampled wallets (at most ${MAX_CALIBRATE}) on the migrate endpoint and report model drift. Nothing is submitted`,
      default: 0,
    },
    apiUrl: {
      type: "string",
      describe:
        "blockchain-api base URL for --calibrate, --rehearse and --commit. --rehearse and --commit take only the origin of the default",
      default: DEFAULT_API_URL,
    },
    commit: {
      type: "boolean",
      describe:
        "Migrate: sign each Magic wallet's migrate txs through Express and send them. Needs the credentials in the environment. Before the run, confirm that ORACLE_SIGNER and HPL_CRONS_TASK_QUEUE in the prod env of the endpoint are the values this CLI checks",
      default: false,
    },
    rehearse: {
      type: "boolean",
      describe:
        "After the read of each wallet that has work, ask the migrate endpoint for its transactions, run the checks of --commit on them and simulate them. Nothing is signed or sent, and Privy is only read. A wallet without a World wallet is rehearsed to a stand-in key. Needs --feePayer. Does not mix with --commit or --calibrate",
      default: false,
    },
    feePayer: {
      type: "string",
      describe:
        "With --commit or --rehearse: the fee payer the migrate endpoint must use. With --commit, a tx with any other fee payer is not signed",
    },
    minFeePayerSol: {
      type: "number",
      describe: "With --commit: stop when the fee payer holds less than this",
      default: 1,
    },
    callsPerHour: {
      type: "number",
      describe:
        "With --commit or --rehearse: migrate calls an hour across all workers. Keep it below the endpoint's per-IP limit",
      default: 55,
    },
    maxCallsPerWallet: {
      type: "number",
      describe:
        "With --commit or --rehearse: migrate calls per wallet per run. Keep it below the endpoint's per-pair limit of 30",
      default: 25,
    },
    jitoUrl: {
      type: "string",
      describe: "With --commit: Jito block engine URL",
      default: DEFAULT_JITO_URL,
    },
  });
  yarg.check((a) => {
    const positive = (v: unknown) => Number.isInteger(v) && (v as number) >= 1;
    if (a.concurrency !== undefined && !positive(a.concurrency)) {
      throw new Error("--concurrency takes a whole number of 1 or more.");
    }
    if (a.limit !== undefined && !positive(a.limit)) {
      throw new Error("--limit takes a whole number of 1 or more.");
    }
    return true;
  });
  const argv = await yarg.argv;

  const rehearseFault = rehearseFlagsFault(argv);
  if (rehearseFault) {
    console.error(rehearseFault);
    process.exit(1);
  }
  let credentials: CommitCredentials | null = null;
  let feePayer: PublicKey | null = null;
  let apiUrl: CommitApiUrl | null = null;
  if (argv.commit) {
    // The credentials are the gate: the package is public, so a key check
    // would stop no one.
    const parsedCredentials = parseCommitCredentials(process.env);
    if (parsedCredentials.kind === "missing") {
      console.error(
        `--commit needs credentials:\n${parsedCredentials.problems.join("\n")}`
      );
      process.exit(1);
    }
    credentials = parsedCredentials.credentials;
  }
  if (argv.commit || argv.rehearse) {
    const flag = argv.commit ? "--commit" : "--rehearse";
    try {
      feePayer = new PublicKey(argv.feePayer ?? "");
    } catch {
      console.error(
        `${flag} needs --feePayer, the migrate endpoint's fee payer.`
      );
      process.exit(1);
    }
    // The run signs what this host builds: no other origin. A rehearsal
    // takes the same lock, so it rehearses the host of the real run.
    apiUrl = commitApiUrl(argv.apiUrl);
    if (!apiUrl) {
      console.error(
        `${flag} takes only an --apiUrl on ${new URL(DEFAULT_API_URL).origin}.`
      );
      process.exit(1);
    }
    if (argv.calibrate > 0) {
      console.error("--commit and --calibrate do not mix.");
      process.exit(1);
    }
    if (
      !(argv.callsPerHour > 0) ||
      !Number.isInteger(argv.maxCallsPerWallet) ||
      argv.maxCallsPerWallet < 1 ||
      argv.maxCallsPerWallet >= 30
    ) {
      console.error(
        "--callsPerHour must be above 0 and --maxCallsPerWallet from 1 to 29."
      );
      process.exit(1);
    }
  }
  const concurrency = argv.concurrency ?? (argv.commit ? 5 : 20);

  if (
    !Number.isInteger(argv.calibrate) ||
    argv.calibrate < 0 ||
    argv.calibrate > MAX_CALIBRATE
  ) {
    console.error(
      `--calibrate takes a whole number from 0 to ${MAX_CALIBRATE}.`
    );
    process.exit(1);
  }

  const outDir = path.resolve(argv.out);
  if (isInsideGitWorkTree(outDir)) {
    console.error(
      `${outDir} is inside a git work tree. The report holds emails and wallet addresses: pick a directory outside any repository.`
    );
    process.exit(1);
  }
  fs.mkdirSync(outDir, { recursive: true, mode: 0o700 });

  const parsed = parseMagicWalletCsv(fs.readFileSync(argv.input, "utf8"));
  const rejected = parsed.rejected;
  const rows =
    argv.limit === undefined ? parsed.rows : parsed.rows.slice(0, argv.limit);
  fs.writeFileSync(
    path.join(outDir, "rejected.csv"),
    csvLine(["line", "reason"]) +
      rejected.map((r) => csvLine([r.line, r.reason])).join(""),
    { mode: 0o600 }
  );

  // Reads only: the provider's wallet never signs.
  const provider = new anchor.AnchorProvider(
    new Connection(argv.url, "confirmed"),
    new anchor.Wallet(Keypair.generate()),
    { commitment: "confirmed" }
  );
  const ctx: OverviewContext = {
    connection: provider.connection,
    dasUrl: argv.url,
    vsrProgram: await initVsr(provider),
    welcomePackProgram: await initWelcomePack(provider),
    lazyDistributorProgram: await initLazyDistributor(provider),
    miniFanoutProgram: await initMiniFanout(provider),
    cronProgram: await initCron(provider),
    hotspotCreator: entityCreatorKey(daoKey(HNT_MINT)[0])[0],
  };

  const prices = new PriceCache(
    jupiterPriceFetcher(argv.jupiterUrl, process.env.JUPITER_API_KEY),
    argv.minLiquidity
  );

  if (credentials && feePayer && apiUrl) {
    await commit({
      credentials,
      feePayer,
      ctx,
      prices,
      rows,
      concurrency,
      outDir,
      apiUrl,
      jitoUrl: argv.jitoUrl,
      minUsd: argv.minUsd,
      edgeUsd: argv.edgeUsd,
      minFeePayerLamports: Math.round(argv.minFeePayerSol * LAMPORTS_PER_SOL),
      callsPerHour: argv.callsPerHour,
      maxCallsPerWallet: argv.maxCallsPerWallet,
      limited: argv.limit !== undefined,
    });
    return;
  }
  const tuktukProgram = await initTuktuk(provider);
  const [rent, priority, taskQueue] = await Promise.all([
    liveRent(provider.connection),
    livePriority(argv.url),
    tuktukProgram.account.taskQueueV0.fetch(TASK_QUEUE_ID),
  ]);
  const feeInputs: FeeInputs = {
    rent,
    crankRewardLamports: taskQueue.minCrankReward.toNumber(),
  };
  const fees = new FeeRun(feeInputs);
  const sampler = new Sampler(argv.calibrate);
  const privyCredentials = readPrivyCredentials(process.env);
  if (!privyCredentials) {
    console.error(
      "PRIVY_APP_ID or PRIVY_APP_SECRET is not set: every World wallet is assumed new."
    );
  }
  const privy = new PrivyCache(
    privyCredentials
      ? privyRestLookup(privyCredentials.appId, privyCredentials.appSecret)
      : noPrivyLookup
  );
  /**
   * The Privy result of each email. It records the World wallet ATAs with
   * the fee run once, before any Magic wallet of that email is costed.
   */
  const destinations = new Map<string, Promise<PrivyResult>>();
  const destinationOf = (email: string): Promise<PrivyResult> => {
    let pending = destinations.get(email);
    if (!pending) {
      pending = (async () => {
        const result = await privy.get(email);
        let atas: string[] = [];
        if (result.kind === "existing") {
          try {
            atas = await worldWalletMints(provider.connection, result.wallet);
          } catch (e) {
            console.error(`World wallet read failed; assuming no ATAs: ${e}`);
          }
        }
        fees.destination(email, result, atas);
        return result;
      })();
      destinations.set(email, pending);
    }
    return pending;
  };
  const classifyForDryRun = (
    overview: WalletOverview,
    known: Prices,
    solBelowRent: boolean
  ): { classification: Classification; leftovers?: string } => {
    try {
      const reading = dryRunReading(
        overview,
        known,
        { minUsd: argv.minUsd, edgeUsd: argv.edgeUsd },
        solBelowRent
      );
      return {
        classification: reading.classification,
        leftovers: reading.leftovers ?? undefined,
      };
    } catch (e) {
      console.error(e instanceof Error ? e.message : String(e));
      process.exit(1);
    }
  };
  const rehearsal =
    argv.rehearse && feePayer && apiUrl
      ? {
          deps: rehearseDeps({
            connection: provider.connection,
            feePayer,
            apiUrl,
            minUsd: argv.minUsd,
            zeroByteRentLamports: rent(0),
            callsPerHour: argv.callsPerHour,
            maxCallsPerWallet: argv.maxCallsPerWallet,
          }),
          stop: new RehearseStop(),
          summary: new RehearseSummary(),
          out: fs.createWriteStream(path.join(outDir, "rehearse.csv"), {
            mode: 0o600,
          }),
        }
      : null;
  rehearsal?.out.write(REHEARSE_HEADER);
  let solUsd = 0;
  const summary = new RunSummary();
  const out = fs.createWriteStream(path.join(outDir, "wallets.jsonl"), {
    mode: 0o600,
  });
  const edgeCases = fs.createWriteStream(path.join(outDir, "edge-cases.csv"), {
    mode: 0o600,
  });
  edgeCases.write(EDGE_CASES_HEADER);
  let done = 0;
  for (const batch of chunks(rows, concurrency)) {
    const reports = await Promise.all(batch.map((r) => reportWallet(ctx, r)));
    // Before any fee: destination() must see an email before its wallets.
    const privyResults = new Map(
      await Promise.all(
        [...new Set(reports.map((r) => r.email))].map(
          async (e) => [e, await destinationOf(e)] as const
        )
      )
    );
    const known = await prices.load(
      reports.flatMap((r) => ("overview" in r ? mintsToPrice(r.overview) : []))
    );
    solUsd = known.get(SOL_MINT)?.usd ?? solUsd;
    const toRehearse: RehearseWallet[] = [];
    for (const report of reports) {
      const privyResult = privyResults.get(report.email);
      const row: ReportRow =
        "overview" in report
          ? {
              ...report,
              privy: privyResult,
              // Only an existing World wallet can hold rent already.
              ...classifyForDryRun(
                report.overview,
                known,
                privyResult?.kind !== "existing" &&
                  movableSolLamports(report.overview) < rent(0)
              ),
            }
          : { ...report, privy: privyResult };
      summary.add(row);
      if ("overview" in report && "classification" in row) {
        fees.add(
          row.email,
          row.magicWallet,
          report.overview,
          row.classification
        );
        if (
          row.classification.status !== "already-migrated" &&
          row.classification.status !== "manual"
        ) {
          sampler.offer(
            row.magicWallet,
            report.overview,
            mintsToMove(row.classification)
          );
        }
      }
      if (
        "classification" in row &&
        row.classification.status === "edge-case"
      ) {
        edgeCases.write(edgeCaseCsvLine(row));
      }
      out.write(JSON.stringify(row) + "\n");
      if (
        rehearsal &&
        "overview" in report &&
        "classification" in row &&
        row.classification.status !== "already-migrated"
      ) {
        toRehearse.push({
          line: report.line,
          owner: new PublicKey(report.magicWallet),
          // The wallet as the commit run assesses it.
          assessment: {
            overview: report.overview,
            classification: classifyWallet(report.overview, known, {
              minUsd: argv.minUsd,
              edgeUsd: argv.edgeUsd,
            }),
            unpriced: unpricedMovable(report.overview, known),
          },
          privy: privyResult,
        });
      }
    }
    if (rehearsal) {
      const rehearsed = await Promise.all(
        toRehearse.map((w) => rehearseWallet(rehearsal.deps, rehearsal.stop, w))
      );
      for (const r of rehearsed) {
        rehearsal.out.write(rehearseCsvLine(r));
        rehearsal.summary.add(r);
      }
    }
    done += reports.length;
    console.error(
      `${done}/${rows.length} Magic wallets read, ${summary.errors} failed`
    );
  }
  await Promise.all(
    [out, edgeCases, ...(rehearsal ? [rehearsal.out] : [])].map(
      (s) => new Promise((resolve) => s.end(resolve))
    )
  );
  fs.writeFileSync(
    path.join(outDir, "summary.md"),
    summary.render({
      input: path.resolve(argv.input),
      minUsd: argv.minUsd,
      edgeUsd: argv.edgeUsd,
      minLiquidity: argv.minLiquidity,
    }) + (rehearsal ? `\n${rehearsal.summary.render()}` : ""),
    { mode: 0o600 }
  );
  fs.writeFileSync(
    path.join(outDir, "fees.md"),
    fees.render({
      priority,
      solUsd,
      limited: argv.limit !== undefined,
    }),
    { mode: 0o600 }
  );

  if (argv.calibrate > 0) {
    await calibrate(
      sampler,
      argv.calibrate,
      argv.apiUrl.replace(/\/+$/, ""),
      feeInputs,
      priority.base,
      outDir
    );
  }

  if (rehearsal?.stop.reason) {
    console.error(`The rehearsal stopped early: ${rehearsal.stop.reason}.`);
  }
  console.log(
    `Read ${done} Magic wallets (${summary.errors} failed, ${summary.byStatus["edge-case"]} edge cases), rejected ${rejected.length} input rows. Report: ${outDir}`
  );
}

/**
 * Builds the sampled wallets on the migrate endpoint, one at a time, and
 * writes calibration.md and calibration.jsonl. The endpoint signs what it
 * builds with the endpoint's fee payer: only derived numbers are kept.
 */
const calibrate = async (
  sampler: Sampler,
  requested: number,
  apiUrl: string,
  inputs: FeeInputs,
  basePrice: number,
  outDir: string
): Promise<void> => {
  const rows: CalibrationRow[] = [];
  let rateLimited = false;
  const picked = sampler.pick();
  for (const candidate of picked) {
    try {
      rows.push(
        await calibrateWallet(
          axiosHttp,
          apiUrl,
          candidate,
          inputs,
          Keypair.generate().publicKey
        )
      );
    } catch (e) {
      if (e instanceof RateLimited) {
        rateLimited = true;
        console.error(
          "The migrate endpoint rate-limited the calibration. Stopping."
        );
        break;
      }
      rows.push({
        owner: candidate.owner,
        shape: candidate.shape,
        model: { calls: [], txs: 0, computeUnits: 0 },
        error: {
          status: 0,
          code: "CLIENT",
          message: String(e instanceof Error ? e.message : e).slice(0, 300),
        },
      });
    }
    console.error(`${rows.length}/${picked.length} wallets calibrated`);
  }
  fs.writeFileSync(
    path.join(outDir, "calibration.jsonl"),
    rows.map((r) => JSON.stringify(r) + "\n").join(""),
    { mode: 0o600 }
  );
  fs.writeFileSync(
    path.join(outDir, "calibration.md"),
    renderCalibration({ rows, rateLimited, requested, apiUrl, basePrice }),
    { mode: 0o600 }
  );
};

type CommitArgs = {
  credentials: CommitCredentials;
  feePayer: PublicKey;
  ctx: OverviewContext;
  prices: PriceCache;
  rows: MagicWalletRow[];
  concurrency: number;
  outDir: string;
  apiUrl: CommitApiUrl;
  jitoUrl: string;
  minUsd: number;
  edgeUsd: number;
  minFeePayerLamports: number;
  callsPerHour: number;
  maxCallsPerWallet: number;
  limited: boolean;
};

/**
 * The --commit run. Appends to runlog.jsonl and manual.csv in the report
 * directory, so every run adds to the same record. Ctrl-C stops new work;
 * calls already sent run to an outcome first.
 */
const commit = async (a: CommitArgs): Promise<void> => {
  const chain = rpcChain(a.ctx.connection, a.jitoUrl);
  const fault = await commitPreflight(chain, a.feePayer, a.minFeePayerLamports);
  if (fault) {
    console.error(fault);
    process.exit(1);
  }

  const runId = new Date().toISOString();
  const log = new RunLog(path.join(a.outDir, "runlog.jsonl"), runId);
  const manualPath = path.join(a.outDir, "manual.csv");
  if (!fs.existsSync(manualPath))
    fs.writeFileSync(
      manualPath,
      csvLine(["run", "line", "magic_wallet", "reason"]),
      { mode: 0o600 }
    );

  const express = new ExpressClient(a.credentials.express, axiosHeaderHttp);
  const deps: CommitDeps = {
    feePayer: a.feePayer,
    minFeePayerLamports: a.minFeePayerLamports,
    maxCallsPerWallet: a.maxCallsPerWallet,
    minUsd: a.minUsd,
    zeroByteRentLamports:
      await a.ctx.connection.getMinimumBalanceForRentExemption(0),
    assess: async (owner) => {
      const overview = await fetchWalletOverview(a.ctx, owner);
      const known = await a.prices.load(mintsToPrice(overview));
      return {
        overview,
        classification: classifyWallet(overview, known, {
          minUsd: a.minUsd,
          edgeUsd: a.edgeUsd,
        }),
        unpriced: unpricedMovable(overview, known),
      };
    },
    destination: privyDestination(a.credentials.privy, axiosHeaderHttp),
    express: {
      session: (email, expected) => express.session(email, expected),
      signTx: (session, tx) => express.signTx(session, tx),
    },
    entityKeys: (owner) => fetchEntityKeys(axiosHttp, a.apiUrl, owner),
    destinationMints: (destination) =>
      worldWalletMints(a.ctx.connection, destination.toBase58()),
    migrate: (body) => axiosHttp.post(`${a.apiUrl}/migration/migrate`, body),
    lookupTable: (key) =>
      a.ctx.connection.getAddressLookupTable(key).then((r) => r.value),
    chain,
    sendOptions: DEFAULT_SEND_OPTIONS,
    pacer: new Pacer(a.callsPerHour, Date.now, sleep),
    log,
    manual: (m) =>
      fs.appendFileSync(
        manualPath,
        csvLine([runId, m.line, m.owner, m.reason]),
        { mode: 0o600 }
      ),
    settleMs: 5_000,
    settleReads: 3,
    sleep,
  };

  const stop = new StopFlag();
  const onSigint = () => {
    console.error("Stopping: calls already sent finish first.");
    stop.stop("interrupted", log);
  };
  process.on("SIGINT", onSigint);
  log.append({
    event: "start",
    apiUrl: a.apiUrl,
    feePayer: a.feePayer.toBase58(),
    concurrency: a.concurrency,
    limit: a.limited ? a.rows.length : null,
    wallets: a.rows.length,
  });
  const counts = await runCommit(deps, a.rows, a.concurrency, stop, (done) =>
    console.error(`${done}/${a.rows.length} Magic wallets done`)
  );
  process.off("SIGINT", onSigint);
  log.append({ event: "end", counts });
  console.log(
    `${Object.entries(counts)
      .map(([k, n]) => `${k} ${n}`)
      .join(
        ", "
      )}${stop.reason ? ` (stopped: ${stop.reason})` : ""}. Log: ${a.outDir}`
  );
};
