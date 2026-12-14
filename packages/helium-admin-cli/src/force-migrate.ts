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
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import axios from "axios";
import fs from "fs";
import os from "os";
import path from "path";
import yargs from "yargs/yargs";
import {
  classifyWallet,
  mintsToPrice,
  SOL_MINT,
} from "./force-migrate/classify";
import {
  axiosHttp,
  CalibrationRow,
  calibrateWallet,
  DEFAULT_API_URL,
  MAX_CALIBRATE,
  RateLimited,
  renderCalibration,
  Sampler,
} from "./force-migrate/calibrate";
import {
  ASSUMPTIONS,
  ATA_SPACE,
  FeeInputs,
  FeeRun,
  linearRent,
  mintsToMove,
  PriorityPrices,
  Rent,
} from "./force-migrate/fees";
import { MagicWalletRow, parseMagicWalletCsv } from "./force-migrate/input";
import { isInsideGitWorkTree } from "./force-migrate/out-dir";
import {
  fetchWalletOverview,
  OverviewContext,
  WalletOverview,
} from "./force-migrate/overview";
import { jupiterPriceFetcher, PriceCache } from "./force-migrate/prices";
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
import { loadKeypair } from "./utils";

/**
 * The key that pays for the force migration. Only it may run this command.
 * The package is public, so this stops mistakes, not people: the credentials
 * the migration needs are the real gate.
 *
 * Placeholder until the dedicated fee-payer key exists. The default key
 * matches no keypair, so the command refuses to run.
 */
const FORCE_MIGRATION_FEE_PAYER = PublicKey.default;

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

/** Mints of the classic SPL token accounts a World wallet holds. */
const worldWalletMints = async (
  connection: Connection,
  wallet: string
): Promise<string[]> => {
  const owner = new PublicKey(wallet);
  const { value } = await connection.getParsedTokenAccountsByOwner(owner, {
    programId: TOKEN_PROGRAM_ID,
  });
  // Only the derived ATA is the destination; another account of the mint is not.
  return value
    .map(({ pubkey, account }) => ({
      pubkey,
      mint: new PublicKey(account.data.parsed.info.mint),
    }))
    .filter(({ pubkey, mint }) =>
      pubkey.equals(getAssociatedTokenAddressSync(mint, owner, true))
    )
    .map(({ mint }) => mint.toBase58());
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

export async function run(args: any = process.argv) {
  const yarg = yargs(args).options({
    wallet: {
      alias: "k",
      describe: "Force-migration fee-payer keypair",
      default: `${os.homedir()}/.config/solana/id.json`,
    },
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
      describe: "A holding below this USD value has no value",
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
      describe: "Magic wallets read in parallel",
      default: 20,
    },
    calibrate: {
      type: "number",
      describe: `After the dry run, build up to N sampled wallets (at most ${MAX_CALIBRATE}) on the migrate endpoint and report model drift. Nothing is submitted`,
      default: 0,
    },
    apiUrl: {
      type: "string",
      describe: "blockchain-api base URL for --calibrate",
      default: DEFAULT_API_URL,
    },
    commit: {
      type: "boolean",
      describe: "Migrate. Not implemented: the command only does a dry run",
      default: false,
    },
  });
  const argv = await yarg.argv;

  if (argv.commit) {
    console.error("--commit is not implemented. Run without it for a dry run.");
    process.exit(1);
  }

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

  const signer = loadKeypair(argv.wallet).publicKey;
  if (!signer.equals(FORCE_MIGRATION_FEE_PAYER)) {
    console.error(
      `Wallet ${signer.toBase58()} is not the force-migration fee payer (${FORCE_MIGRATION_FEE_PAYER.toBase58()}). Aborting.`
    );
    process.exit(1);
  }

  const outDir = path.resolve(argv.out);
  fs.mkdirSync(outDir, { recursive: true });
  if (isInsideGitWorkTree(outDir)) {
    console.error(
      `${outDir} is inside a git work tree. The report holds emails and wallet addresses: pick a directory outside any repository.`
    );
    process.exit(1);
  }

  const parsed = parseMagicWalletCsv(fs.readFileSync(argv.input, "utf8"));
  const rejected = parsed.rejected;
  const rows =
    argv.limit === undefined ? parsed.rows : parsed.rows.slice(0, argv.limit);
  fs.writeFileSync(
    path.join(outDir, "rejected.csv"),
    csvLine(["line", "reason"]) +
      rejected.map((r) => csvLine([r.line, r.reason])).join("")
  );

  process.env.ANCHOR_WALLET = argv.wallet;
  process.env.ANCHOR_PROVIDER_URL = argv.url;
  anchor.setProvider(anchor.AnchorProvider.local(argv.url));
  const provider = anchor.getProvider() as anchor.AnchorProvider;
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
  const privyAppId = process.env.PRIVY_APP_ID;
  const privyAppSecret = process.env.PRIVY_APP_SECRET;
  if (!privyAppId || !privyAppSecret) {
    console.error(
      "PRIVY_APP_ID or PRIVY_APP_SECRET is not set: every World wallet is assumed new."
    );
  }
  const privy = new PrivyCache(
    privyAppId && privyAppSecret
      ? privyRestLookup(privyAppId, privyAppSecret)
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
  let solUsd = 0;
  const summary = new RunSummary();
  const out = fs.createWriteStream(path.join(outDir, "wallets.jsonl"));
  const edgeCases = fs.createWriteStream(path.join(outDir, "edge-cases.csv"));
  edgeCases.write(EDGE_CASES_HEADER);
  let done = 0;
  for (const batch of chunks(rows, argv.concurrency)) {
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
    for (const report of reports) {
      const privyResult = privyResults.get(report.email);
      const row: ReportRow =
        "overview" in report
          ? {
              ...report,
              privy: privyResult,
              classification: classifyWallet(report.overview, known, {
                minUsd: argv.minUsd,
              }),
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
        if (row.classification.status !== "already-migrated") {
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
    }
    done += reports.length;
    console.error(
      `${done}/${rows.length} Magic wallets read, ${summary.errors} failed`
    );
  }
  await Promise.all(
    [out, edgeCases].map((s) => new Promise((resolve) => s.end(resolve)))
  );
  fs.writeFileSync(
    path.join(outDir, "summary.md"),
    summary.render({
      input: path.resolve(argv.input),
      minUsd: argv.minUsd,
      minLiquidity: argv.minLiquidity,
    })
  );
  fs.writeFileSync(
    path.join(outDir, "fees.md"),
    fees.render({
      priority,
      solUsd,
      limited: argv.limit !== undefined,
    })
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

  console.log(
    `Read ${done} Magic wallets (${summary.errors} failed, ${summary.byStatus["edge-case"]} edge cases), rejected ${rejected.length} input rows. Report: ${outDir}`
  );
}

/**
 * Builds the sampled wallets on the migrate endpoint, one at a time, and
 * writes calibration.md and calibration.jsonl. The endpoint signs what it
 * builds with the production fee payer: only derived numbers are kept.
 */
async function calibrate(
  sampler: Sampler,
  requested: number,
  apiUrl: string,
  inputs: FeeInputs,
  basePrice: number,
  outDir: string
): Promise<void> {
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
    rows.map((r) => JSON.stringify(r) + "\n").join("")
  );
  fs.writeFileSync(
    path.join(outDir, "calibration.md"),
    renderCalibration({ rows, rateLimited, requested, apiUrl, basePrice })
  );
}
