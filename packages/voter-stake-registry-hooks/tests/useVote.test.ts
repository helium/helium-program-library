import { AnchorProvider, BN, Program } from "@anchor-lang/core";
import {
  PROGRAM_ID as HPL_CRONS_PROGRAM_ID,
  relinquishTaskKey,
  TASK_QUEUE_ID,
} from "@helium/hpl-crons-sdk";
import { PROGRAM_ID as TUKTUK_PROGRAM_ID } from "@helium/tuktuk-sdk";
import {
  init as vsrInit,
  positionKey,
  proxyVoteMarkerKey,
  voteMarkerKey,
  PROGRAM_ID as VSR_PROGRAM_ID,
} from "@helium/voter-stake-registry-sdk";
import { PROGRAM_ID as PROPOSAL_PROGRAM_ID } from "@helium/proposal-sdk";
import { Connection, PublicKey, TransactionInstruction } from "@solana/web3.js";
import { expect } from "chai";
import { existsSync, readFileSync } from "fs";
import { resolve } from "path";
import { deflateSync } from "zlib";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { newKey } from "./helpers/chainFixture";

const REPO = resolve(__dirname, "../../..");
const IDLS = {
  vsr: resolve(REPO, "target/idl/voter_stake_registry.json"),
  hplCrons: resolve(REPO, "target/idl/hpl_crons.json"),
  tuktuk: resolve(
    REPO,
    "packages/tuktuk-dca-service/tests/fixtures/tuktuk.json"
  ),
  proposal: resolve(REPO, "packages/spl-utils/src/idl/proposal.json"),
};

const PROPOSAL = newKey();
const PROPOSAL_CONFIG = newKey();
const POSITION_MINT = newKey();
const POSITION = positionKey(POSITION_MINT)[0];
/** The task a relinquish task recorded for the marker on an earlier vote. */
const STORED_TASK = newKey();

type IdlType = string | Record<string, any>;

/**
 * A zero value for every field of an IDL type, so a test spells out only the
 * fields the hook reads.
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
  if ("option" in type) return null;
  if ("array" in type) {
    const [inner, len] = type.array;
    return Array.from({ length: len }, () => defaultValue(types, inner));
  }
  const def = types.find((t) => t.name === type.defined.name).type;
  if (def.kind === "enum") return { [def.variants[0].name]: {} };
  return Object.fromEntries(
    def.fields.map((field: any) => [
      field.name,
      defaultValue(types, field.type),
    ])
  );
};

const encodeAccount = (
  program: Program<any>,
  name: string,
  fields: Record<string, unknown>
): Promise<Buffer> =>
  program.coder.accounts.encode(name, {
    ...defaultValue(program.idl.types!, { defined: { name } }),
    ...fields,
  });

/** Accounts on the stub chain, by address. */
let chain: Map<string, { owner: PublicKey; data: Buffer }>;

const set = (address: PublicKey, owner: PublicKey, data: Buffer) =>
  chain.set(address.toBase58(), { owner, data });

// Anchor reads the IDL of a foreign account's owner from this account to
// resolve accounts from it.
const setIdlAccount = async (programId: PublicKey, idl: string) => {
  const json = deflateSync(Buffer.from(idl));
  const len = Buffer.alloc(4);
  len.writeUInt32LE(json.length);
  const base = PublicKey.findProgramAddressSync([], programId)[0];
  set(
    await PublicKey.createWithSeed(base, "anchor:idl", programId),
    programId,
    Buffer.concat([Buffer.alloc(8 + 32), len, json])
  );
};

const accountInfo = (key: PublicKey) => {
  const account = chain.get(key.toBase58());
  return account
    ? {
        ...account,
        lamports: 1_000_000,
        executable: false,
        rentEpoch: 0,
      }
    : null;
};

// Serves `chain` to every Connection. Returns a function that restores the
// real Connection.
const stubConnection = () => {
  const originals = {
    getAccountInfo: Connection.prototype.getAccountInfo,
    getAccountInfoAndContext: Connection.prototype.getAccountInfoAndContext,
    getMultipleAccountsInfo: Connection.prototype.getMultipleAccountsInfo,
  };
  Connection.prototype.getAccountInfo = async (key: PublicKey) =>
    accountInfo(key);
  Connection.prototype.getAccountInfoAndContext = async (key: PublicKey) => ({
    context: { slot: 0 },
    value: accountInfo(key),
  });
  Connection.prototype.getMultipleAccountsInfo = async (keys: PublicKey[]) =>
    keys.map(accountInfo);
  return () => Object.assign(Connection.prototype, originals);
};

// Loads `target` fresh, with the modules in `stubs` (absolute path to exports)
// replaced, then puts the module cache back.
const loadWithStubs = (target: string, stubs: Record<string, unknown>) => {
  const paths = [target, ...Object.keys(stubs)];
  const saved = new Map(paths.map((path) => [path, require.cache[path]]));
  delete require.cache[target];
  for (const [path, exports] of Object.entries(stubs)) {
    require.cache[path] = {
      id: path,
      filename: path,
      loaded: true,
      exports,
    } as NodeModule;
  }
  try {
    return require(target);
  } finally {
    for (const [path, mod] of saved) {
      if (mod) require.cache[path] = mod;
      else delete require.cache[path];
    }
  }
};

// Runs the hook in one server render and returns what it returned.
const renderHook = <T>(hook: () => T): T => {
  let result: T | undefined;
  const Probe = () => {
    result = hook();
    return null;
  };
  renderToString(createElement(Probe));
  return result!;
};

describe("useVote queues the marker's relinquish task", () => {
  let provider: AnchorProvider;
  let vsr: Program<any>;
  let hplCrons: Program<any>;
  let tuktuk: Program<any>;
  let proposal: Program<any>;
  let restoreConnection: () => void;

  before(async () => {
    for (const path of Object.values(IDLS)) {
      if (!existsSync(path)) {
        throw new Error(
          `${path} is missing. Run \`anchor build\` at the repo root first.`
        );
      }
    }
    provider = new AnchorProvider(
      new Connection("http://127.0.0.1:1"),
      {
        publicKey: newKey(),
        signTransaction: async (tx: any) => tx,
        signAllTransactions: async (txs: any) => txs,
      },
      {}
    );
    const program = (path: string) =>
      new Program<any>(JSON.parse(readFileSync(path, "utf8")), provider);
    vsr = await vsrInit(
      provider,
      VSR_PROGRAM_ID,
      JSON.parse(readFileSync(IDLS.vsr, "utf8"))
    );
    hplCrons = program(IDLS.hplCrons);
    tuktuk = program(IDLS.tuktuk);
    proposal = program(IDLS.proposal);
  });

  beforeEach(async () => {
    restoreConnection = stubConnection();
    chain = new Map();
    await setIdlAccount(
      PROPOSAL_PROGRAM_ID,
      readFileSync(IDLS.proposal, "utf8")
    );
    set(
      TASK_QUEUE_ID,
      TUKTUK_PROGRAM_ID,
      await tuktuk.coder.accounts.encode("taskQueueV0", {
        tuktukConfig: PublicKey.default,
        id: 0,
        updateAuthority: PublicKey.default,
        reserved: PublicKey.default,
        minCrankReward: new BN(0),
        uncollectedProtocolFees: new BN(0),
        capacity: 16,
        createdAt: new BN(0),
        updatedAt: new BN(0),
        bumpSeed: 0,
        taskBitmap: Buffer.alloc(2),
        name: "",
        lookupTables: [],
        numQueueAuthorities: 0,
        staleTaskAge: 0,
      })
    );
  });

  afterEach(() => restoreConnection());

  /** The relinquish task hpl-crons recorded for `marker` on an earlier vote. */
  const recordRelinquishTask = async (marker: PublicKey) =>
    set(
      relinquishTaskKey(marker)[0],
      HPL_CRONS_PROGRAM_ID,
      await hplCrons.coder.accounts.encode("relinquishTaskV0", {
        marker,
        rentRefund: PublicKey.default,
        bumpSeed: 0,
        task: STORED_TASK,
      })
    );

  /** The recorded task, still queued to relinquish `marker`. */
  const queueRecordedTask = async (marker: PublicKey) =>
    set(
      STORED_TASK,
      TUKTUK_PROGRAM_ID,
      await encodeAccount(tuktuk, "taskV0", {
        trigger: { now: {} },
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

  /** Votes with one position, proxied to the wallet or held by it. */
  const voteYes = async (position: { isProxiedToMe: boolean }) => {
    const { useVote } = loadWithStubs(require.resolve("../src/hooks/useVote"), {
      [require.resolve("@helium/modular-governance-hooks")]: {
        useProposal: () => ({ info: { maxChoicesPerVoter: 1, choices: [{}] } }),
      },
      [require.resolve("@helium/helium-react-hooks")]: {
        useSolanaUnixNow: () => undefined,
      },
      [require.resolve("@helium/voter-stake-registry-sdk")]: {
        ...require("@helium/voter-stake-registry-sdk"),
        init: async () => vsr,
      },
      [require.resolve("@helium/helium-sub-daos-sdk")]: {
        ...require("@helium/helium-sub-daos-sdk"),
        init: async () => ({}),
      },
      [require.resolve("@helium/hpl-crons-sdk")]: {
        ...require("@helium/hpl-crons-sdk"),
        init: async () => hplCrons,
      },
      [require.resolve("@helium/tuktuk-sdk")]: {
        ...require("@helium/tuktuk-sdk"),
        init: async () => tuktuk,
      },
      [require.resolve("../src/contexts/heliumVsrContext")]: {
        useHeliumVsrState: () => ({ provider, registrar: undefined }),
      },
      [require.resolve("../src/hooks/useProxyVoteMarker")]: {
        useProxyVoteMarker: () => ({ info: undefined }),
      },
      [require.resolve("../src/hooks/useSortedPositions")]: {
        useSortedPositions: () => [
          { ...position, index: 0, mint: POSITION_MINT, pubkey: POSITION },
        ],
      },
      [require.resolve("../src/hooks/useVoteMarkers")]: {
        useVoteMarkers: () => ({ accounts: [{}] }),
      },
      [require.resolve("../src/hooks/useProposalEndTs")]: {
        useProposalEndTs: () => new BN(1),
      },
    });
    const { vote } = renderHook(() => useVote(PROPOSAL));
    let instructions: TransactionInstruction[] = [];
    await vote({
      choice: 0,
      onInstructions: async (groups: TransactionInstruction[][]) => {
        instructions = groups.flat();
      },
    });
    return instructions;
  };

  /** Each relinquish instruction, with the accounts it names past its IDL's. */
  const relinquishInstructions = (instructions: TransactionInstruction[]) =>
    instructions
      .filter((ix) => ix.programId.equals(HPL_CRONS_PROGRAM_ID))
      .map((ix) => {
        const idlIx = hplCrons.idl.instructions.find((i: any) =>
          ix.data.subarray(0, 8).equals(Buffer.from(i.discriminator))
        )!;
        return {
          name: idlIx.name,
          remaining: ix.keys
            .slice(idlIx.accounts.length)
            .map(({ pubkey, isWritable }) => ({
              pubkey: pubkey.toBase58(),
              isWritable,
            })),
        };
      })
      .filter(({ name }) => name.startsWith("queueRelinquish"));

  describe("for a position the wallet holds", () => {
    const owned = { isProxiedToMe: false };
    const marker = voteMarkerKey(POSITION_MINT, PROPOSAL)[0];

    // The accounts vote_v0 resolves its other accounts from.
    beforeEach(async () => {
      set(
        POSITION,
        VSR_PROGRAM_ID,
        await encodeAccount(vsr, "positionV0", {
          registrar: newKey(),
          mint: POSITION_MINT,
        })
      );
      set(
        PROPOSAL,
        PROPOSAL_PROGRAM_ID,
        await encodeAccount(proposal, "proposalV0", {
          proposalConfig: PROPOSAL_CONFIG,
        })
      );
      set(
        PROPOSAL_CONFIG,
        PROPOSAL_PROGRAM_ID,
        await encodeAccount(proposal, "proposalConfigV0", {
          stateController: newKey(),
          onVoteHook: newKey(),
        })
      );
    });

    it("names no extra account when the marker has no relinquish task", async () => {
      expect(relinquishInstructions(await voteYes(owned))).to.deep.eq([
        { name: "queueRelinquishExpiredVoteMarkerV1", remaining: [] },
      ]);
    });

    it("names a recorded task that left the queue as a read-only account", async () => {
      await recordRelinquishTask(marker);

      expect(relinquishInstructions(await voteYes(owned))).to.deep.eq([
        {
          name: "queueRelinquishExpiredVoteMarkerV1",
          remaining: [{ pubkey: STORED_TASK.toBase58(), isWritable: false }],
        },
      ]);
    });

    it("votes without queueing while the recorded task is still queued", async () => {
      await recordRelinquishTask(marker);
      await queueRecordedTask(marker);

      const instructions = await voteYes(owned);

      expect(relinquishInstructions(instructions)).to.deep.eq([]);
      expect(
        instructions.filter((ix) => ix.programId.equals(vsr.programId))
      ).to.have.length(1);
    });
  });

  describe("for a position proxied to the wallet", () => {
    const proxied = { isProxiedToMe: true };
    const marker = () =>
      proxyVoteMarkerKey(provider.wallet.publicKey, PROPOSAL)[0];

    it("names no extra account when the marker has no relinquish task", async () => {
      expect(relinquishInstructions(await voteYes(proxied))).to.deep.eq([
        { name: "queueRelinquishExpiredProxyVoteMarkerV1", remaining: [] },
      ]);
    });

    it("names a recorded task that left the queue as a read-only account", async () => {
      await recordRelinquishTask(marker());

      expect(relinquishInstructions(await voteYes(proxied))).to.deep.eq([
        {
          name: "queueRelinquishExpiredProxyVoteMarkerV1",
          remaining: [{ pubkey: STORED_TASK.toBase58(), isWritable: false }],
        },
      ]);
    });

    it("votes without queueing while the recorded task is still queued", async () => {
      await recordRelinquishTask(marker());
      await queueRecordedTask(marker());

      const instructions = await voteYes(proxied);

      expect(relinquishInstructions(instructions)).to.deep.eq([]);
      expect(
        instructions.filter((ix) => ix.programId.equals(vsr.programId))
      ).to.have.length(1);
    });
  });
});
