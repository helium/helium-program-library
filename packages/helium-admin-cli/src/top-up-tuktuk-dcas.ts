import * as anchor from "@anchor-lang/core";
import { chunks } from "@helium/spl-utils";
import { init as initTuktukDca } from "@helium/tuktuk-dca-sdk";
import { init as initTuktuk } from "@helium/tuktuk-sdk";
import { SystemProgram, TransactionInstruction } from "@solana/web3.js";
import os from "os";
import yargs from "yargs/yargs";
import { sendInstructionsOrSquadsV4 } from "./utils";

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

  // A DCA pays its task queue one minimum crank reward for each later order it schedules, out
  // of the lamports it holds above rent exemption. The task queued now already carries the
  // current order's reward, so each open DCA needs one reward per remaining order after it.
  const dcas = await tuktukDcaProgram.account.dcaV0.all();
  const rewardByQueue = new Map<string, number>();
  const instructions: TransactionInstruction[] = [];
  for (const { publicKey: dca, account } of dcas) {
    const queue = account.taskQueue.toBase58();
    if (!rewardByQueue.has(queue)) {
      const { minCrankReward } = await tuktukProgram.account.taskQueueV0.fetch(
        account.taskQueue
      );
      rewardByQueue.set(queue, minCrankReward.toNumber());
    }
    const info = (await provider.connection.getAccountInfo(dca))!;
    const spare =
      info.lamports -
      (await provider.connection.getMinimumBalanceForRentExemption(
        info.data.length
      ));
    const shortfall =
      Math.max(account.numOrders - 1, 0) * rewardByQueue.get(queue)! - spare;
    console.log(
      `${dca.toBase58()}: ${account.numOrders} orders, ${spare} spare lamports, ${Math.max(shortfall, 0)} to send`
    );
    if (shortfall > 0) {
      instructions.push(
        SystemProgram.transfer({
          fromPubkey: provider.wallet.publicKey,
          toPubkey: dca,
          lamports: shortfall,
        })
      );
    }
  }

  if (!argv.commit) {
    console.log(
      `Dry run: ${instructions.length} of ${dcas.length} DCAs need lamports. Re-run with --commit to send`
    );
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
