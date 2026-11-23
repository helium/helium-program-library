import * as anchor from "@anchor-lang/core";
import { organizationKey } from "@helium/organization-sdk";
import { HNT_MINT, IOT_MINT, MOBILE_MINT } from "@helium/spl-utils";
import { getRegistrarKey, init } from "@helium/voter-stake-registry-sdk";
import { PublicKey } from "@solana/web3.js";
import * as multisig from "@sqds/multisig";
import Squads, {
  DEFAULT_MULTISIG_PROGRAM_ID,
  getAuthorityPDA,
} from "@sqds/sdk";
import fs from "fs";
import os from "os";
import yargs from "yargs/yargs";
import { sendInstructionsOrSquads, sendInstructionsOrSquadsV4 } from "./utils";

// The proposal namespace of each Helium registrar: the organization that holds
// its proposals.
export const HELIUM_REGISTRAR_NAMESPACES = [
  { name: "HNT", mint: HNT_MINT, organization: "Helium" },
  { name: "IOT", mint: IOT_MINT, organization: "Helium IOT" },
  { name: "MOBILE", mint: MOBILE_MINT, organization: "Helium MOBILE" },
].map(({ name, mint, organization }) => ({
  name,
  registrar: getRegistrarKey(mint),
  proposalNamespace: organizationKey(organization)[0],
}));

// The v3 multisig acts through authority index 1, as the other v3 scripts do.
const SQUADS_V3_AUTHORITY_INDEX = 1;

export type SquadsProposalPath =
  | { version: "v3"; authorityIndex: number }
  | { version: "v4" };

// Returns the Squads version to propose through. The realm authority must be the
// authority of `multisig`, or the proposal can never execute.
export const squadsProposalPath = ({
  multisig: multisigKey,
  multisigOwner,
  realmAuthority,
}: {
  multisig: PublicKey;
  multisigOwner: PublicKey;
  realmAuthority: PublicKey;
}): SquadsProposalPath => {
  let path: SquadsProposalPath;
  let authority: PublicKey;
  if (multisigOwner.equals(DEFAULT_MULTISIG_PROGRAM_ID)) {
    path = { version: "v3", authorityIndex: SQUADS_V3_AUTHORITY_INDEX };
    [authority] = getAuthorityPDA(
      multisigKey,
      new anchor.BN(SQUADS_V3_AUTHORITY_INDEX),
      DEFAULT_MULTISIG_PROGRAM_ID
    );
  } else if (multisigOwner.equals(multisig.PROGRAM_ID)) {
    path = { version: "v4" };
    [authority] = multisig.getVaultPda({ multisigPda: multisigKey, index: 0 });
  } else {
    throw new Error(
      `${multisigKey.toBase58()} is not a Squads v3 or v4 multisig (owner ${multisigOwner.toBase58()})`
    );
  }
  if (!authority.equals(realmAuthority)) {
    throw new Error(
      `The authority of ${multisigKey.toBase58()} is ${authority.toBase58()}, not the realm authority ${realmAuthority.toBase58()}`
    );
  }
  return path;
};

// Returns the proposal namespace to set on `registrar`. With `unexpected:
// "refuse"`, the result is always the namespace of the Helium organization of
// that registrar.
export const proposalNamespaceToSet = ({
  registrar,
  requested,
  unexpected,
}: {
  registrar: PublicKey;
  requested: PublicKey | undefined;
  unexpected: "refuse" | "allow";
}): PublicKey => {
  const expected = HELIUM_REGISTRAR_NAMESPACES.find((r) =>
    r.registrar.equals(registrar)
  )?.proposalNamespace;
  const proposalNamespace = requested ?? expected;
  if (!proposalNamespace) {
    throw new Error(
      `Registrar ${registrar.toBase58()} has no expected namespace. Pass --proposalNamespace with --allowUnexpectedNamespace.`
    );
  }
  if (unexpected === "refuse" && !expected?.equals(proposalNamespace)) {
    throw new Error(
      `${proposalNamespace.toBase58()} is not the expected namespace of registrar ${registrar.toBase58()} (${
        expected ? expected.toBase58() : "none"
      }). Pass --allowUnexpectedNamespace to set it.`
    );
  }
  return proposalNamespace;
};

export const run = async (args: any = process.argv) => {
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
    registrar: {
      type: "string",
      required: true,
    },
    proposalNamespace: {
      type: "string",
      describe:
        "The proposal namespace to set. Defaults to the Helium organization of the registrar",
    },
    allowUnexpectedNamespace: {
      type: "boolean",
      default: false,
      describe:
        "Set a namespace that is not the Helium organization of the registrar. The default key makes the registrar accept every namespace",
    },
    multisig: {
      type: "string",
      describe:
        "Address of the squads multisig to be authority. If not provided, your wallet will be the authority",
    },
    idl: {
      type: "string",
      describe:
        "Path to a local IDL JSON to use instead of the on-chain IDL (use when the on-chain IDL is stale)",
    },
    dryRun: {
      type: "boolean",
      default: false,
      describe: "Print the instruction values and send nothing",
    },
  });

  const argv = await yarg.argv;
  const registrar = new PublicKey(argv.registrar);
  const proposalNamespace = proposalNamespaceToSet({
    registrar,
    requested: argv.proposalNamespace
      ? new PublicKey(argv.proposalNamespace)
      : undefined,
    unexpected: argv.allowUnexpectedNamespace ? "allow" : "refuse",
  });
  process.env.ANCHOR_WALLET = argv.wallet;
  process.env.ANCHOR_PROVIDER_URL = argv.url;
  anchor.setProvider(anchor.AnchorProvider.local(argv.url));
  const provider = anchor.getProvider() as anchor.AnchorProvider;
  const localIdl = argv.idl
    ? JSON.parse(fs.readFileSync(argv.idl, "utf8"))
    : undefined;
  const vsrProgram = await init(provider, undefined, localIdl);
  const registrarAcc = await vsrProgram.account.registrar.fetch(registrar);
  console.log("Setting the proposal namespace:", {
    registrar: registrar.toBase58(),
    realmAuthority: registrarAcc.realmAuthority.toBase58(),
    // An IDL older than the program does not decode this field.
    currentProposalNamespace: registrarAcc.proposalNamespace?.toBase58(),
    proposalNamespace: proposalNamespace.toBase58(),
  });
  const instructions = [
    await vsrProgram.methods
      .updateRegistrarNamespaceV0({ proposalNamespace })
      .accountsPartial({
        registrar,
        realmAuthority: registrarAcc.realmAuthority,
        // The realm authority pays for the registrar resize, so a multisig
        // proposal needs no second signer.
        payer: registrarAcc.realmAuthority,
      })
      .instruction(),
  ];
  if (argv.dryRun) {
    return;
  }

  if (!argv.multisig) {
    await sendInstructionsOrSquadsV4({ provider, instructions, signers: [] });
    return;
  }
  const multisigKey = new PublicKey(argv.multisig);
  const multisigAccount = await provider.connection.getAccountInfo(multisigKey);
  if (!multisigAccount) {
    throw new Error(`Multisig ${multisigKey.toBase58()} does not exist`);
  }
  const path = squadsProposalPath({
    multisig: multisigKey,
    multisigOwner: multisigAccount.owner,
    realmAuthority: registrarAcc.realmAuthority,
  });
  switch (path.version) {
    case "v3":
      await sendInstructionsOrSquads({
        provider,
        instructions,
        signers: [],
        multisig: multisigKey,
        authorityIndex: path.authorityIndex,
        executeTransaction: false,
        squads: new Squads({
          connection: provider.connection,
          wallet: provider.wallet as any,
        }),
      });
      break;
    case "v4":
      await sendInstructionsOrSquadsV4({
        provider,
        instructions,
        signers: [],
        multisig: multisigKey,
      });
      break;
    default: {
      const unreachable: never = path;
      throw new Error(`Unknown Squads path ${JSON.stringify(unreachable)}`);
    }
  }
};
