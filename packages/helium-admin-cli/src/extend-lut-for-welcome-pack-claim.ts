import * as anchor from "@anchor-lang/core";
import {
  PROGRAM_ID as MINI_FANOUT_PROGRAM_ID,
  queueAuthorityKey,
} from "@helium/mini-fanout-sdk";
import { HELIUM_COMMON_LUT } from "@helium/spl-utils";
import { taskQueueAuthorityKey } from "@helium/tuktuk-sdk";
import { PROGRAM_ID as BUBBLEGUM_PROGRAM_ID } from "@metaplex-foundation/mpl-bubblegum";
import { SPL_NOOP_PROGRAM_ID } from "@solana/spl-account-compression";
import {
  AddressLookupTableProgram,
  Connection,
  PublicKey,
} from "@solana/web3.js";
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
    multisig: {
      type: "string",
      describe:
        "Address of the squads multisig whose vault is the authority. If not provided, your wallet must be the authority",
    },
    lookupTable: {
      type: "string",
      describe: "Address of the address lookup table",
      default: HELIUM_COMMON_LUT.toBase58(),
    },
    authority: {
      type: "string",
      describe:
        "Authority of the lookup table. Defaults to the authority the table records",
    },
    taskQueue: {
      type: "string",
      describe: "Task queue that welcome pack claims schedule on",
      default: "H39gEszvsi6AT4rYBiJTuZHJSF5hMHy6CKGTd7wzhsg7",
    },
    commit: {
      type: "boolean",
      describe: "Actually send the transaction. Otherwise dry-run",
      default: false,
    },
  });
  const argv = await yarg.argv;
  const connection = new Connection(argv.url, "confirmed");
  const lookupTable = new PublicKey(argv.lookupTable);
  const table = (await connection.getAddressLookupTable(lookupTable)).value;
  if (!table) {
    throw new Error(`Lookup table ${lookupTable.toBase58()} not found`);
  }

  // The accounts every welcome pack claim names and does not sign with.
  const queueAuthority = queueAuthorityKey()[0];
  const accounts = [
    queueAuthority,
    taskQueueAuthorityKey(new PublicKey(argv.taskQueue), queueAuthority)[0],
    SPL_NOOP_PROGRAM_ID,
    MINI_FANOUT_PROGRAM_ID,
    BUBBLEGUM_PROGRAM_ID,
  ];
  const held = new Set(table.state.addresses.map((a) => a.toBase58()));
  const missing = accounts.filter((a) => !held.has(a.toBase58()));
  if (missing.length === 0) {
    console.log(
      `Lookup table ${lookupTable.toBase58()} holds every account. Nothing to do.`
    );
    return;
  }

  console.log(`Missing from lookup table ${lookupTable.toBase58()}:`);
  missing.forEach((a) => console.log(`  ${a.toBase58()}`));

  const authority = argv.authority
    ? new PublicKey(argv.authority)
    : table.state.authority;
  if (!authority) {
    throw new Error(
      `Lookup table ${lookupTable.toBase58()} is frozen. It cannot be extended.`
    );
  }
  const instruction = AddressLookupTableProgram.extendLookupTable({
    payer: authority,
    authority,
    lookupTable,
    addresses: missing,
  });

  if (!argv.commit) {
    console.log(
      `Dry run: would add ${
        missing.length
      } addresses with authority ${authority.toBase58()}. Re-run with --commit to execute.`
    );
    return;
  }

  process.env.ANCHOR_WALLET = argv.wallet;
  process.env.ANCHOR_PROVIDER_URL = argv.url;
  anchor.setProvider(anchor.AnchorProvider.local(argv.url));
  const provider = anchor.getProvider() as anchor.AnchorProvider;
  if (!argv.multisig && !provider.wallet.publicKey.equals(authority)) {
    console.log(
      `Wallet ${provider.wallet.publicKey.toBase58()} is not the lookup table authority (${authority.toBase58()}). Aborting. Use the correct wallet.`
    );
    process.exit(1);
  }

  await sendInstructionsOrSquadsV4({
    provider,
    instructions: [instruction],
    multisig: argv.multisig ? new PublicKey(argv.multisig) : undefined,
  });
  console.log(
    `Added ${
      missing.length
    } addresses to lookup table ${lookupTable.toBase58()}`
  );
}
