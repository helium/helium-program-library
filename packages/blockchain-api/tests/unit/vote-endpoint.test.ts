import { Server } from "http";
import { existsSync, readFileSync } from "fs";
import { resolve } from "path";
import { deflateSync } from "zlib";
import { Program } from "@anchor-lang/core";
import {
  PROGRAM_ID as HPL_CRONS_PROGRAM_ID,
  relinquishTaskKey,
} from "@helium/hpl-crons-sdk";
import {
  PROGRAM_ID as PROXY_PROGRAM_ID,
  proxyAssignmentKey,
} from "@helium/nft-proxy-sdk";
import { PROGRAM_ID as PROPOSAL_PROGRAM_ID } from "@helium/proposal-sdk";
import { useBackwardsCompatibleIdl } from "@helium/spl-utils";
import { PROGRAM_ID as STATE_CONTROLLER_PROGRAM_ID } from "@helium/state-controller-sdk";
import { PROGRAM_ID as TUKTUK_PROGRAM_ID } from "@helium/tuktuk-sdk";
import {
  positionKey,
  proxyVoteMarkerKey,
  PROGRAM_ID as VSR_PROGRAM_ID,
  voteMarkerKey,
} from "@helium/voter-stake-registry-sdk";
import {
  getAssociatedTokenAddressSync,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import {
  Connection,
  Keypair,
  PublicKey,
  VersionedTransaction,
} from "@solana/web3.js";
import { call } from "@orpc/server";
import BN from "bn.js";
import { expect } from "chai";
import { after, before, beforeEach, describe, it } from "mocha";
import { forgetServerModules } from "../e2e/helpers/server";
import { startStubRpc, withContext } from "./helpers/stub-rpc";

/**
 * Type-only, so naming the handler here does not import it: the module reads a
 * validated env at load, which only exists once `before` has set one up.
 */
type VoteModule =
  typeof import("../../src/server/api/routers/governance/procedures/voting/vote");

const REPO = resolve(__dirname, "../../../..");
/** The IDLs the stub serves on chain. */
const IDLS = {
  vsr: resolve(REPO, "target/idl/voter_stake_registry.json"),
  hplCrons: resolve(REPO, "target/idl/hpl_crons.json"),
  tuktuk: resolve(
    REPO,
    "packages/tuktuk-dca-service/tests/fixtures/tuktuk.json"
  ),
  proposal: resolve(REPO, "packages/spl-utils/src/idl/proposal.json"),
  stateController: resolve(
    REPO,
    "packages/spl-utils/src/idl/state_controller.json"
  ),
};

const DAY = 86400;
const NOW = 1_790_000_000;
/** The governance task queue the handler reads, at its default address. */
const TASK_QUEUE = new PublicKey(
  "H39gEszvsi6AT4rYBiJTuZHJSF5hMHy6CKGTd7wzhsg7"
);

const WALLET = Keypair.generate().publicKey;
const POSITION_MINT = Keypair.generate().publicKey;
const POSITION = positionKey(POSITION_MINT)[0];
const REGISTRAR = Keypair.generate().publicKey;
const PROXY_CONFIG = Keypair.generate().publicKey;
const PROPOSAL = Keypair.generate().publicKey;
const PROPOSAL_CONFIG = Keypair.generate().publicKey;
const RESOLUTION_SETTINGS = Keypair.generate().publicKey;
/** The task a relinquish task recorded for the marker on an earlier vote. */
const STORED_TASK = Keypair.generate().publicKey;

type IdlType = string | Record<string, any>;
type IdlField = { name: string; type: IdlType } | IdlType;

/**
 * A zero value for every field of an IDL type, so a test spells out only the
 * fields the handler reads.
 */
const defaultValue = (types: any[], type: IdlType): any => {
  if (typeof type === "string") {
    if (type === "bool") return false;
    if (type === "pubkey") return PublicKey.default;
    if (type === "string") return "";
    if (type === "bytes") return Buffer.alloc(0);
    return /64|128/.test(type) ? new BN(0) : 0;
  }
  if ("vec" in type) return [];
  if ("option" in type || "coption" in type) return null;
  if ("array" in type) {
    const [inner, len] = type.array;
    return Array.from({ length: len }, () => defaultValue(types, inner));
  }
  const name =
    typeof type.defined === "string" ? type.defined : type.defined.name;
  const def = types.find((t) => t.name === name).type;
  if (def.kind === "struct") return fieldDefaults(types, def.fields ?? []);
  if (def.kind === "enum") {
    const [variant] = def.variants;
    return { [variant.name]: fieldDefaults(types, variant.fields ?? []) };
  }
  return defaultValue(types, def.alias);
};

const fieldDefaults = (types: any[], fields: IdlField[]) =>
  Object.fromEntries(
    fields.map((field, i) =>
      typeof field === "object" && "name" in field
        ? [field.name, defaultValue(types, field.type)]
        : [`_${i}`, defaultValue(types, field as IdlType)]
    )
  );

const encodeAccount = (
  program: Program<any>,
  name: string,
  fields: Record<string, unknown>
): Promise<Buffer> =>
  program.coder.accounts.encode(name, {
    ...defaultValue(program.idl.types!, { defined: { name } }),
    ...fields,
  });

/** What the stub serves at each address, set per case. */
const accounts = new Map<string, { data: Buffer; owner: PublicKey }>();

const set = (address: PublicKey, owner: PublicKey, data: Buffer) =>
  accounts.set(address.toBase58(), { data, owner });

/** The on-chain IDL account Anchor's `Program.fetchIdl` reads. */
const idlAccount = async (programId: PublicKey, idlJson: string) => {
  const base = PublicKey.findProgramAddressSync([], programId)[0];
  const address = await PublicKey.createWithSeed(base, "anchor:idl", programId);
  const compressed = deflateSync(Buffer.from(idlJson));
  const len = Buffer.alloc(4);
  len.writeUInt32LE(compressed.length);
  return {
    address,
    data: Buffer.concat([Buffer.alloc(8), Buffer.alloc(32), len, compressed]),
  };
};

const accountJson = (address: string) => {
  const account = accounts.get(address);
  return account
    ? {
        data: [account.data.toString("base64"), "base64"],
        executable: false,
        lamports: 1_000_000_000,
        owner: account.owner.toBase58(),
        rentEpoch: 0,
        space: account.data.length,
      }
    : null;
};

const rpcResult = (method: string, params: any[]): unknown => {
  switch (method) {
    case "getAccountInfo":
      return withContext(accountJson(params[0]));
    case "getMultipleAccounts":
      return withContext((params[0] as string[]).map(accountJson));
    case "getLatestBlockhash":
      return withContext({
        blockhash: "11111111111111111111111111111111",
        lastValidBlockHeight: 1000,
      });
    case "getBalance":
      return withContext(1_000_000_000_000);
    case "getFeeForMessage":
      return withContext(5000);
    case "getMinimumBalanceForRentExemption":
      return 1_000_000;
    case "getRecentPrioritizationFees":
      return [];
    default:
      return undefined;
  }
};

let server: Server;

describe("POST /governance/vote queues the marker's relinquish task", () => {
  let vote: VoteModule["vote"];
  let vsr: Program<any>;
  let hplCrons: Program<any>;
  let tuktuk: Program<any>;
  let proposal: Program<any>;
  let stateController: Program<any>;
  let proxy: Program<any>;
  // The on-chain IDL accounts every case keeps.
  let idlAddresses: Set<string>;

  /** A voting proposal and a task queue with free slots. */
  const setUpProposal = async () => {
    set(
      PROPOSAL,
      PROPOSAL_PROGRAM_ID,
      await encodeAccount(proposal, "proposalV0", {
        state: { voting: { startTs: new BN(NOW - DAY) } },
        proposalConfig: PROPOSAL_CONFIG,
        maxChoicesPerVoter: 1,
        choices: [
          { weight: new BN(0), name: "yes", uri: null },
          { weight: new BN(0), name: "no", uri: null },
        ],
      })
    );
    set(
      PROPOSAL_CONFIG,
      PROPOSAL_PROGRAM_ID,
      await encodeAccount(proposal, "proposalConfigV0", {
        stateController: RESOLUTION_SETTINGS,
      })
    );
    set(
      RESOLUTION_SETTINGS,
      STATE_CONTROLLER_PROGRAM_ID,
      await encodeAccount(stateController, "resolutionSettingsV0", {
        settings: {
          nodes: [{ offsetFromStartTs: { offset: new BN(7 * DAY) } }],
        },
      })
    );
    set(
      TASK_QUEUE,
      TUKTUK_PROGRAM_ID,
      await encodeAccount(tuktuk, "taskQueueV0", {
        capacity: 16,
        taskBitmap: Buffer.alloc(2),
      })
    );
  };

  /** A position the wallet holds itself. */
  const setUpOwnedPosition = async () => {
    set(
      POSITION,
      VSR_PROGRAM_ID,
      await encodeAccount(vsr, "positionV0", {
        registrar: REGISTRAR,
        mint: POSITION_MINT,
      })
    );
    set(
      getAssociatedTokenAddressSync(POSITION_MINT, WALLET, true),
      TOKEN_PROGRAM_ID,
      Buffer.alloc(165)
    );
  };

  /** A position another wallet holds and proxies to the wallet. */
  const setUpProxiedPosition = async () => {
    set(
      POSITION,
      VSR_PROGRAM_ID,
      await encodeAccount(vsr, "positionV0", {
        registrar: REGISTRAR,
        mint: POSITION_MINT,
      })
    );
    set(
      REGISTRAR,
      VSR_PROGRAM_ID,
      await encodeAccount(vsr, "registrar", { proxyConfig: PROXY_CONFIG })
    );
    set(
      proxyAssignmentKey(PROXY_CONFIG, POSITION_MINT, WALLET)[0],
      PROXY_PROGRAM_ID,
      await encodeAccount(proxy, "proxyAssignmentV0", {
        proxyConfig: PROXY_CONFIG,
        asset: POSITION_MINT,
        voter: WALLET,
      })
    );
  };

  /** The relinquish task hpl-crons recorded for `marker` on an earlier vote. */
  const recordRelinquishTask = async (marker: PublicKey) =>
    set(
      relinquishTaskKey(marker)[0],
      HPL_CRONS_PROGRAM_ID,
      await encodeAccount(hplCrons, "relinquishTaskV0", {
        marker,
        task: STORED_TASK,
      })
    );

  /** The recorded task, still queued to relinquish `marker`. */
  const queueRecordedTask = async (marker: PublicKey) =>
    set(
      STORED_TASK,
      TUKTUK_PROGRAM_ID,
      await encodeAccount(tuktuk, "taskV0", {
        transaction: {
          compiledV0: [
            {
              ...defaultValue(tuktuk.idl.types!, {
                defined: { name: "compiledTransactionV0" },
              }),
              accounts: [relinquishTaskKey(marker)[0]],
            },
          ],
        },
      })
    );

  const voteYes = () =>
    call(vote, {
      walletAddress: WALLET.toBase58(),
      proposalKey: PROPOSAL.toBase58(),
      positionMints: [POSITION_MINT.toBase58()],
      choice: 0,
    });

  /**
   * Each relinquish instruction across the returned transactions, with the
   * accounts it names past the ones its IDL lists.
   */
  const relinquishInstructions = (
    result: Awaited<ReturnType<typeof voteYes>>
  ) =>
    result.transactionData.transactions.flatMap(({ serializedTransaction }) => {
      const { message } = VersionedTransaction.deserialize(
        Buffer.from(serializedTransaction, "base64")
      );
      const keys = message.staticAccountKeys;
      return message.compiledInstructions
        .filter((ix) => keys[ix.programIdIndex].equals(HPL_CRONS_PROGRAM_ID))
        .map((ix) => {
          const discriminator = Buffer.from(ix.data.subarray(0, 8));
          const idlIx = hplCrons.idl.instructions.find((i: any) =>
            discriminator.equals(Buffer.from(i.discriminator))
          )!;
          return {
            name: idlIx.name,
            remaining: ix.accountKeyIndexes
              .slice(idlIx.accounts.length)
              .map((index) => ({
                pubkey: keys[index].toBase58(),
                isWritable: message.isAccountWritable(index),
              })),
          };
        })
        .filter(({ name }) => name.startsWith("queueRelinquish"));
    });

  before(async () => {
    for (const path of Object.values(IDLS)) {
      if (!existsSync(path)) {
        throw new Error(
          `${path} is missing. Run \`anchor build\` at the repo root first.`
        );
      }
    }
    const idlJson = Object.fromEntries(
      Object.entries(IDLS).map(([name, path]) => [
        name,
        readFileSync(path, "utf8"),
      ])
    ) as Record<keyof typeof IDLS, string>;

    process.env.PG_USER = "test";
    process.env.PG_NAME = "test";
    process.env.PG_HOST = "localhost";
    process.env.PG_PORT = "5432";
    process.env.JUPITER_API_KEY = "test";
    process.env.NO_PG = "true";
    const stub = await startStubRpc(rpcResult);
    server = stub.server;
    process.env.SOLANA_RPC_URL = stub.url;

    // The test encodes with the same IDLs the server reads.
    const provider = { connection: new Connection(stub.url) } as any;
    const program = (json: string) =>
      new Program<any>(JSON.parse(json), provider);
    vsr = program(idlJson.vsr);
    hplCrons = program(idlJson.hplCrons);
    tuktuk = program(idlJson.tuktuk);
    proposal = program(idlJson.proposal);
    stateController = program(idlJson.stateController);
    proxy = new Program<any>(
      useBackwardsCompatibleIdl(PROXY_PROGRAM_ID, null),
      provider
    );

    for (const [programId, json] of [
      [VSR_PROGRAM_ID, idlJson.vsr],
      [HPL_CRONS_PROGRAM_ID, idlJson.hplCrons],
      [TUKTUK_PROGRAM_ID, idlJson.tuktuk],
      [PROPOSAL_PROGRAM_ID, idlJson.proposal],
      [STATE_CONTROLLER_PROGRAM_ID, idlJson.stateController],
    ] as const) {
      const idl = await idlAccount(programId, json);
      set(idl.address, programId, idl.data);
    }
    idlAddresses = new Set(accounts.keys());

    // The env and the connection are cached per module load, so drop any
    // copy another file loaded against its own stub.
    forgetServerModules();
    ({ vote } =
      await import("../../src/server/api/routers/governance/procedures/voting/vote"));
  });

  after(() => {
    forgetServerModules();
    server?.closeAllConnections?.();
    server?.close();
  });

  beforeEach(async () => {
    // Each case starts from the IDL accounts alone.
    for (const key of [...accounts.keys()]) {
      if (!idlAddresses.has(key)) accounts.delete(key);
    }
    await setUpProposal();
  });

  describe("for a position the wallet holds", () => {
    const marker = voteMarkerKey(POSITION_MINT, PROPOSAL)[0];

    beforeEach(setUpOwnedPosition);

    it("names no extra account when the marker has no relinquish task", async () => {
      const result = await voteYes();

      expect(relinquishInstructions(result)).to.deep.eq([
        { name: "queueRelinquishExpiredVoteMarkerV0", remaining: [] },
      ]);
    });

    it("names a recorded task that left the queue as a read-only account", async () => {
      await recordRelinquishTask(marker);

      const result = await voteYes();

      expect(relinquishInstructions(result)).to.deep.eq([
        {
          name: "queueRelinquishExpiredVoteMarkerV0",
          remaining: [{ pubkey: STORED_TASK.toBase58(), isWritable: false }],
        },
      ]);
    });

    it("votes without queueing while the recorded task is still queued", async () => {
      await recordRelinquishTask(marker);
      await queueRecordedTask(marker);

      const result = await voteYes();

      expect(relinquishInstructions(result)).to.deep.eq([]);
      expect(result.transactionData.transactions).to.have.length(1);
    });
  });

  describe("for a position proxied to the wallet", () => {
    const marker = proxyVoteMarkerKey(WALLET, PROPOSAL)[0];

    beforeEach(setUpProxiedPosition);

    it("names no extra account when the marker has no relinquish task", async () => {
      const result = await voteYes();

      expect(relinquishInstructions(result)).to.deep.eq([
        { name: "queueRelinquishExpiredProxyVoteMarkerV0", remaining: [] },
      ]);
    });

    it("names a recorded task that left the queue as a read-only account", async () => {
      await recordRelinquishTask(marker);

      const result = await voteYes();

      expect(relinquishInstructions(result)).to.deep.eq([
        {
          name: "queueRelinquishExpiredProxyVoteMarkerV0",
          remaining: [{ pubkey: STORED_TASK.toBase58(), isWritable: false }],
        },
      ]);
    });

    it("votes without queueing while the recorded task is still queued", async () => {
      await recordRelinquishTask(marker);
      await queueRecordedTask(marker);

      const result = await voteYes();

      expect(relinquishInstructions(result)).to.deep.eq([]);
      expect(result.transactionData.transactions).to.have.length(1);
    });
  });
});
