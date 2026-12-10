import * as anchor from "@anchor-lang/core";
import { PROGRAM_ID as DC_AUTO_TOP_PROGRAM_ID } from "@helium/dc-auto-top-sdk";
import { TASK_QUEUE_ID } from "@helium/hpl-crons-sdk";
import { chunks } from "@helium/spl-utils";
import { init as initTuktukDca } from "@helium/tuktuk-dca-sdk";
import { init as initTuktuk } from "@helium/tuktuk-sdk";
import {
  AccountInfo,
  Connection,
  PublicKey,
  SystemProgram,
  TransactionInstruction,
} from "@solana/web3.js";
import os from "os";
import yargs from "yargs/yargs";
import { sendInstructionsOrSquadsV4 } from "./utils";

// MAX_NUM_ORDERS in programs/tuktuk-dca/src/instructions/mod.rs.
const MAX_NUM_ORDERS = 1000;

export type DcaTopUp =
  | { kind: "send"; lamports: anchor.BN }
  | { kind: "skip"; reason: string };

// A DCA pays its task queue one minimum crank reward for each later order it schedules, out
// of the lamports it holds above rent exemption. The task queued now already carries the
// current order's reward, so each open DCA needs one reward per remaining order after it.
// Only DCAs that dc-auto-top made on the Helium task queue get lamports.
export const dcaTopUp = ({
  taskQueue,
  authorityOwner,
  numOrders,
  spareLamports,
  minCrankReward,
}: {
  taskQueue: PublicKey;
  // The owner of the DCA authority account, or null when the account does not exist.
  authorityOwner: PublicKey | null;
  numOrders: number;
  spareLamports: anchor.BN;
  minCrankReward: anchor.BN;
}): DcaTopUp => {
  if (!taskQueue.equals(TASK_QUEUE_ID)) {
    return {
      kind: "skip",
      reason: `task queue is not ${TASK_QUEUE_ID.toBase58()}`,
    };
  }
  if (!authorityOwner?.equals(DC_AUTO_TOP_PROGRAM_ID)) {
    return { kind: "skip", reason: "authority is not a dc-auto-top account" };
  }
  if (numOrders > MAX_NUM_ORDERS) {
    return {
      kind: "skip",
      reason: `${numOrders} orders is above the limit of ${MAX_NUM_ORDERS}`,
    };
  }
  const shortfall = minCrankReward
    .muln(Math.max(numOrders - 1, 0))
    .sub(spareLamports);
  return {
    kind: "send",
    lamports: anchor.BN.max(shortfall, new anchor.BN(0)),
  };
};

const getAccountInfosInBatches = async (
  connection: Connection,
  keys: PublicKey[]
): Promise<(AccountInfo<Buffer> | null)[]> =>
  (
    await Promise.all(
      chunks(keys, 100).map((batch) =>
        connection.getMultipleAccountsInfo(batch)
      )
    )
  ).flat();

export async function run(args: any = process.argv) {
  const yarg = yargs(args).options({
    wallet: {
      alias: "k",
      describe: "Anchor wallet keypair",
      default: `${os.homedir()}/.config/solana/id.json`,
    },
    url: {
      alias: "u",
      default: "http://127.0.0.1:8899",
      describe: "The solana url",
    },
    commit: {
      type: "boolean",
      describe: "Actually send transactions. Otherwise dry-run",
      default: false,
    },
  });

  const argv = await yarg.argv;
  process.env.ANCHOR_WALLET = argv.wallet;
  process.env.ANCHOR_PROVIDER_URL = argv.url;
  anchor.setProvider(anchor.AnchorProvider.local(argv.url));

  const provider = anchor.getProvider() as anchor.AnchorProvider;
  const tuktukDcaProgram = await initTuktukDca(provider);
  const tuktukProgram = await initTuktuk(provider);

  const dcas = await tuktukDcaProgram.account.dcaV0.all();
  const { minCrankReward } =
    await tuktukProgram.account.taskQueueV0.fetch(TASK_QUEUE_ID);
  const [dcaInfos, authorityInfos] = await Promise.all([
    getAccountInfosInBatches(
      provider.connection,
      dcas.map(({ publicKey }) => publicKey)
    ),
    getAccountInfosInBatches(
      provider.connection,
      dcas.map(({ account }) => account.authority)
    ),
  ]);

  // DCA accounts share one size, so this is one rent call, not one per DCA.
  const sizes = [
    ...new Set(dcaInfos.flatMap((info) => (info ? [info.data.length] : []))),
  ];
  const rentBySize = new Map(
    await Promise.all(
      sizes.map(
        async (size) =>
          [
            size,
            await provider.connection.getMinimumBalanceForRentExemption(size),
          ] as const
      )
    )
  );

  const instructions: TransactionInstruction[] = [];
  let total = new anchor.BN(0);
  for (const [i, { publicKey: dca, account }] of dcas.entries()) {
    const info = dcaInfos[i];
    if (!info) {
      console.log(`${dca.toBase58()}: skipped, account closed during the scan`);
      continue;
    }
    const spareLamports = new anchor.BN(info.lamports).subn(
      rentBySize.get(info.data.length)!
    );
    const topUp = dcaTopUp({
      taskQueue: account.taskQueue,
      authorityOwner: authorityInfos[i]?.owner ?? null,
      numOrders: account.numOrders,
      spareLamports,
      minCrankReward,
    });
    if (topUp.kind === "skip") {
      console.log(`${dca.toBase58()}: skipped, ${topUp.reason}`);
      continue;
    }
    console.log(
      `${dca.toBase58()}: ${account.numOrders} orders, ${spareLamports.toString()} spare lamports, ${topUp.lamports.toString()} to send`
    );
    if (topUp.lamports.gtn(0)) {
      total = total.add(topUp.lamports);
      instructions.push(
        SystemProgram.transfer({
          fromPubkey: provider.wallet.publicKey,
          toPubkey: dca,
          lamports: BigInt(topUp.lamports.toString()),
        })
      );
    }
  }

  console.log(
    `${instructions.length} of ${dcas.length} DCAs need lamports, ${total.toString()} lamports in total`
  );
  if (!argv.commit) {
    console.log("Dry run. Re-run with --commit to send");
    return;
  }

  for (const chunk of chunks(instructions, 10)) {
    await sendInstructionsOrSquadsV4({
      provider,
      instructions: chunk,
      signers: [],
    });
  }
}
