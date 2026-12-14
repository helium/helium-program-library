import * as anchor from "@anchor-lang/core";
import { entityCreatorKey } from "@helium/helium-entity-manager-sdk";
import { daoKey } from "@helium/helium-sub-daos-sdk";
import { chunks, HNT_MINT } from "@helium/spl-utils";
import { init as initVsr } from "@helium/voter-stake-registry-sdk";
import { init as initWelcomePack } from "@helium/welcome-pack-sdk";
import { PublicKey } from "@solana/web3.js";
import fs from "fs";
import os from "os";
import path from "path";
import yargs from "yargs/yargs";
import { MagicWalletRow, parseMagicWalletCsv } from "./force-migrate/input";
import { isInsideGitWorkTree } from "./force-migrate/out-dir";
import {
  fetchWalletOverview,
  OverviewContext,
  WalletOverview,
} from "./force-migrate/overview";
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

const reportWallet = async (
  ctx: OverviewContext,
  { line, email, magicWallet, columns }: MagicWalletRow
): Promise<WalletReport> => {
  const base = { line, email, magicWallet: magicWallet.toBase58(), columns };
  try {
    return { ...base, overview: await fetchWalletOverview(ctx, magicWallet) };
  } catch (e) {
    return { ...base, error: e instanceof Error ? e.message : String(e) };
  }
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
    concurrency: {
      type: "number",
      describe: "Magic wallets read in parallel",
      default: 20,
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

  const { rows, rejected } = parseMagicWalletCsv(
    fs.readFileSync(argv.input, "utf8")
  );
  fs.writeFileSync(
    path.join(outDir, "rejected.csv"),
    ["line,reason", ...rejected.map((r) => `${r.line},"${r.reason}"`)].join(
      "\n"
    ) + "\n"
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
    hotspotCreator: entityCreatorKey(daoKey(HNT_MINT)[0])[0],
  };

  const out = fs.createWriteStream(path.join(outDir, "wallets.jsonl"));
  let done = 0;
  let failed = 0;
  for (const batch of chunks(rows, argv.concurrency)) {
    const reports = await Promise.all(batch.map((r) => reportWallet(ctx, r)));
    for (const report of reports) {
      if ("error" in report) failed++;
      out.write(JSON.stringify(report) + "\n");
    }
    done += reports.length;
    console.error(
      `${done}/${rows.length} Magic wallets read, ${failed} failed`
    );
  }
  await new Promise((resolve) => out.end(resolve));

  console.log(
    `Read ${done} Magic wallets (${failed} failed), rejected ${rejected.length} input rows. Report: ${outDir}`
  );
}
