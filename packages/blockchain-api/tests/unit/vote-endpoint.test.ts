import { Server } from "http";
import { existsSync, readFileSync } from "fs";
import { resolve } from "path";
import { deflateSync } from "zlib";
import { Program } from "@anchor-lang/core";
import {
  delegatedPositionKey,
  PROGRAM_ID as HSD_PROGRAM_ID,
} from "@helium/helium-sub-daos-sdk";
import {
  PROGRAM_ID as HPL_CRONS_PROGRAM_ID,
  relinquishTaskKey,
} from "@helium/hpl-crons-sdk";
import {
  PROGRAM_ID as PROXY_PROGRAM_ID,
  proxyAssignmentKey,
} from "@helium/nft-proxy-sdk";
import {
  organizationKey,
  PROGRAM_ID as ORGANIZATION_PROGRAM_ID,
  proposalKey as organizationProposalKey,
} from "@helium/organization-sdk";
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
  SystemProgram,
  VersionedTransaction,
} from "@solana/web3.js";
import { call, ORPCError } from "@orpc/server";
import BN from "bn.js";
import { expect } from "chai";
import { after, before, beforeEach, describe, it } from "mocha";
import { isForeignProposal } from "../../src/server/api/routers/governance/procedures/helpers/proposal-namespace";
import { forgetServerModules } from "../e2e/helpers/server";
import { startStubRpc, withContext } from "./helpers/stub-rpc";

/**
 * Type-only, so naming the handler here does not import it: the module reads a
 * validated env at load, which only exists once `before` has set one up.
 */
type VoteModule =
  typeof import("../../src/server/api/routers/governance/procedures/voting/vote");
type RelinquishVoteModule =
  typeof import("../../src/server/api/routers/governance/procedures/voting/relinquish-vote");
type RelinquishPositionVotesModule =
  typeof import("../../src/server/api/routers/governance/procedures/voting/relinquish-position-votes");
type AssignModule =
  typeof import("../../src/server/api/routers/governance/procedures/proxy/assign");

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
  organization: resolve(REPO, "packages/spl-utils/src/idl/organization.json"),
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
/** The namespace of the proposal. */
const NAMESPACE = Keypair.generate().publicKey;
const ORGANIZATION = Keypair.generate().publicKey;
const RENT_REFUND = Keypair.generate().publicKey;
/** The task a relinquish task recorded for the marker on an earlier vote. */
const STORED_TASK = Keypair.generate().publicKey;
/** The proxy the wallet assigns its position to. */
const PROXY_KEY = Keypair.generate().publicKey;
/** The organization whose proposals a proxy assignment propagates votes on. */
const HELIUM_ORGANIZATION = organizationKey("Helium")[0];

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

describe("POST /governance voting endpoints", () => {
  let vote: VoteModule["vote"];
  let relinquishVote: RelinquishVoteModule["relinquishVote"];
  let relinquishPositionVotes: RelinquishPositionVotesModule["relinquishPositionVotes"];
  let assign: AssignModule["assign"];
  let vsrIdlJson: string;
  let vsr: Program<any>;
  let hplCrons: Program<any>;
  let tuktuk: Program<any>;
  let proposal: Program<any>;
  let stateController: Program<any>;
  let proxy: Program<any>;
  let organization: Program<any>;
  // The on-chain IDL accounts every case keeps.
  let idlAddresses: Set<string>;

  /** A voting proposal and a task queue with free slots. */
  const setUpProposal = async () => {
    set(
      PROPOSAL,
      PROPOSAL_PROGRAM_ID,
      await encodeAccount(proposal, "proposalV0", {
        state: { voting: { startTs: new BN(NOW - DAY) } },
        namespace: NAMESPACE,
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
        numActiveVotes: 1,
      })
    );
    set(
      getAssociatedTokenAddressSync(POSITION_MINT, WALLET, true),
      TOKEN_PROGRAM_ID,
      Buffer.alloc(165)
    );
  };

  /** The registrar, accepting proposals in `proposalNamespace`. */
  const setUpRegistrar = async (proposalNamespace = PublicKey.default) =>
    set(
      REGISTRAR,
      VSR_PROGRAM_ID,
      await encodeAccount(vsr, "registrar", {
        proxyConfig: PROXY_CONFIG,
        proposalNamespace,
      })
    );

  /** The voter stake registry as its IDL read before the namespace field. */
  const vsrWithoutNamespace = () => {
    const idl = JSON.parse(vsrIdlJson);
    const registrarType = idl.types.find((t: any) => t.name === "Registrar");
    registrarType.type.fields = registrarType.type.fields.filter(
      (field: any) => field.name !== "proposal_namespace"
    );
    return new Program<any>(idl, vsr.provider);
  };

  /** The wallet's vote for choice 0 on `proposalKey`. */
  const setUpVote = async (proposalKey: PublicKey) =>
    set(
      voteMarkerKey(POSITION_MINT, proposalKey)[0],
      VSR_PROGRAM_ID,
      await encodeAccount(vsr, "voteMarkerV0", {
        voter: WALLET,
        registrar: REGISTRAR,
        proposal: proposalKey,
        mint: POSITION_MINT,
        choices: [0],
        rentRefund: RENT_REFUND,
      })
    );

  /** An organization whose only proposal, at `orgProposal`, is the voting one. */
  const setUpOrganizationProposal = async (orgProposal: PublicKey) => {
    set(
      ORGANIZATION,
      ORGANIZATION_PROGRAM_ID,
      await encodeAccount(organization, "organizationV0", { numProposals: 1 })
    );
    set(
      orgProposal,
      PROPOSAL_PROGRAM_ID,
      accounts.get(PROPOSAL.toBase58())!.data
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
    await setUpRegistrar();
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

  const relinquishYes = () =>
    call(relinquishVote, {
      walletAddress: WALLET.toBase58(),
      proposalKey: PROPOSAL.toBase58(),
      positionMints: [POSITION_MINT.toBase58()],
      choice: 0,
    });

  const relinquishAllVotes = () =>
    call(relinquishPositionVotes, {
      walletAddress: WALLET.toBase58(),
      positionMint: POSITION_MINT.toBase58(),
      organization: ORGANIZATION.toBase58(),
    });

  /** The voter stake registry instructions across the returned transactions. */
  const vsrInstructions = (result: {
    transactionData: { transactions: { serializedTransaction: string }[] };
  }) =>
    result.transactionData.transactions.flatMap(({ serializedTransaction }) => {
      const { message } = VersionedTransaction.deserialize(
        Buffer.from(serializedTransaction, "base64")
      );
      const keys = message.staticAccountKeys;
      return message.compiledInstructions
        .filter((ix) => keys[ix.programIdIndex].equals(VSR_PROGRAM_ID))
        .map((ix) => {
          const discriminator = Buffer.from(ix.data.subarray(0, 8));
          const idlIx = vsr.idl.instructions.find((i: any) =>
            discriminator.equals(Buffer.from(i.discriminator))
          )!;
          return {
            name: idlIx.name,
            accounts: Object.fromEntries(
              idlIx.accounts.map((account: any, j: number) => [
                account.name,
                keys[ix.accountKeyIndexes[j]].toBase58(),
              ])
            ),
          };
        });
    });

  /** The relinquish of the position's vote on `proposalKey` that skips the proposal. */
  const foreignRelinquish = (proposalKey: PublicKey) => ({
    name: "relinquishForeignVoteV0",
    accounts: {
      registrar: REGISTRAR.toBase58(),
      position: POSITION.toBase58(),
      mint: POSITION_MINT.toBase58(),
      tokenAccount: getAssociatedTokenAddressSync(
        POSITION_MINT,
        WALLET,
        true
      ).toBase58(),
      owner: WALLET.toBase58(),
      marker: voteMarkerKey(POSITION_MINT, proposalKey)[0].toBase58(),
      proposal: proposalKey.toBase58(),
      rentRefund: RENT_REFUND.toBase58(),
      systemProgram: SystemProgram.programId.toBase58(),
    },
  });

  /** The writable and signer flags of each account of the first VSR instruction. */
  const vsrAccountFlags = (result: {
    transactionData: { transactions: { serializedTransaction: string }[] };
  }) => {
    const { message } = VersionedTransaction.deserialize(
      Buffer.from(
        result.transactionData.transactions[0].serializedTransaction,
        "base64"
      )
    );
    const keys = message.staticAccountKeys;
    const ix = message.compiledInstructions.find((i) =>
      keys[i.programIdIndex].equals(VSR_PROGRAM_ID)
    )!;
    const idlIx = vsr.idl.instructions.find((i: any) =>
      Buffer.from(ix.data.subarray(0, 8)).equals(Buffer.from(i.discriminator))
    )!;
    return Object.fromEntries(
      idlIx.accounts.map((account: any, j: number) => [
        account.name,
        {
          isWritable: message.isAccountWritable(ix.accountKeyIndexes[j]),
          isSigner: message.isAccountSigner(ix.accountKeyIndexes[j]),
        },
      ])
    );
  };

  /** The markers of the proxy-vote tasks the returned transactions queue. */
  const queuedProxyVoteMarkers = (result: {
    transactionData: { transactions: { serializedTransaction: string }[] };
  }) =>
    result.transactionData.transactions.flatMap(({ serializedTransaction }) => {
      const { message } = VersionedTransaction.deserialize(
        Buffer.from(serializedTransaction, "base64")
      );
      const keys = message.staticAccountKeys;
      const idlIx = hplCrons.idl.instructions.find(
        (i: any) => i.name === "queueProxyVoteV0"
      )!;
      const markerIndex = idlIx.accounts.findIndex(
        (account: any) => account.name === "marker"
      );
      return message.compiledInstructions
        .filter(
          (ix) =>
            keys[ix.programIdIndex].equals(HPL_CRONS_PROGRAM_ID) &&
            Buffer.from(ix.data.subarray(0, 8)).equals(
              Buffer.from(idlIx.discriminator)
            )
        )
        .map((ix) => keys[ix.accountKeyIndexes[markerIndex]].toBase58());
    });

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
    vsrIdlJson = idlJson.vsr;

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
    organization = program(idlJson.organization);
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
    ({ relinquishVote } =
      await import("../../src/server/api/routers/governance/procedures/voting/relinquish-vote"));
    ({ relinquishPositionVotes } =
      await import("../../src/server/api/routers/governance/procedures/voting/relinquish-position-votes"));
    ({ assign } =
      await import("../../src/server/api/routers/governance/procedures/proxy/assign"));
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

    beforeEach(async () => {
      await setUpOwnedPosition();
      await setUpRegistrar();
    });

    it("names no extra account when the marker has no relinquish task", async () => {
      const result = await voteYes();

      expect(relinquishInstructions(result)).to.deep.eq([
        { name: "queueRelinquishExpiredVoteMarkerV1", remaining: [] },
      ]);
    });

    it("names a recorded task that left the queue as a read-only account", async () => {
      await recordRelinquishTask(marker);

      const result = await voteYes();

      expect(relinquishInstructions(result)).to.deep.eq([
        {
          name: "queueRelinquishExpiredVoteMarkerV1",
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
        { name: "queueRelinquishExpiredProxyVoteMarkerV1", remaining: [] },
      ]);
    });

    it("names a recorded task that left the queue as a read-only account", async () => {
      await recordRelinquishTask(marker);

      const result = await voteYes();

      expect(relinquishInstructions(result)).to.deep.eq([
        {
          name: "queueRelinquishExpiredProxyVoteMarkerV1",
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

  describe("when the registrar accepts another proposal namespace", () => {
    const otherNamespace = Keypair.generate().publicKey;

    it("refuses a vote from a position the wallet holds", async () => {
      await setUpOwnedPosition();
      await setUpRegistrar(otherNamespace);

      const error = await voteYes().catch((e) => e);

      expect(error).to.be.instanceOf(ORPCError);
      expect((error as ORPCError<string, unknown>).code).to.eq("BAD_REQUEST");
      expect((error as Error).message).to.eq(
        `Position ${POSITION_MINT.toBase58()} cannot vote on proposal ${PROPOSAL.toBase58()}: its registrar only accepts proposals in namespace ${otherNamespace.toBase58()}`
      );
    });

    it("refuses a vote from a position proxied to the wallet", async () => {
      await setUpProxiedPosition();
      await setUpRegistrar(otherNamespace);

      const error = await voteYes().catch((e) => e);

      expect(error).to.be.instanceOf(ORPCError);
      expect((error as ORPCError<string, unknown>).code).to.eq("BAD_REQUEST");
      expect((error as Error).message).to.eq(
        `Position ${POSITION_MINT.toBase58()} cannot vote on proposal ${PROPOSAL.toBase58()}: its registrar only accepts proposals in namespace ${otherNamespace.toBase58()}`
      );
    });

    it("relinquishes a vote without the proposal", async () => {
      await setUpOwnedPosition();
      await setUpRegistrar(otherNamespace);
      await setUpVote(PROPOSAL);

      const result = await relinquishYes();

      expect(vsrInstructions(result)).to.deep.eq([foreignRelinquish(PROPOSAL)]);
      expect(
        result.transactionData.transactions.map(
          ({ metadata }) => metadata?.description
        )
      ).to.deep.eq([
        `Relinquish every choice on proposal ${PROPOSAL.toBase58()}`,
      ]);
    });

    it("marks the accounts of a relinquish without the proposal", async () => {
      await setUpOwnedPosition();
      await setUpRegistrar(otherNamespace);
      await setUpVote(PROPOSAL);

      const result = await relinquishYes();

      expect(vsrAccountFlags(result)).to.deep.eq({
        registrar: { isWritable: true, isSigner: false },
        position: { isWritable: true, isSigner: false },
        mint: { isWritable: false, isSigner: false },
        tokenAccount: { isWritable: false, isSigner: false },
        // The owner also pays the fee, which makes it writable.
        owner: { isWritable: true, isSigner: true },
        marker: { isWritable: true, isSigner: false },
        proposal: { isWritable: false, isSigner: false },
        rentRefund: { isWritable: true, isSigner: false },
        systemProgram: { isWritable: false, isSigner: false },
      });
    });

    it("relinquishes the wallet's proxy vote for a position proxied to it", async () => {
      await setUpProxiedPosition();
      await setUpRegistrar(otherNamespace);
      set(
        proxyVoteMarkerKey(WALLET, PROPOSAL)[0],
        VSR_PROGRAM_ID,
        await encodeAccount(vsr, "proxyMarkerV0", {
          voter: WALLET,
          proposal: PROPOSAL,
          choices: [0],
        })
      );

      const result = await relinquishYes();

      expect(vsrInstructions(result)).to.deep.eq([
        {
          name: "proxiedRelinquishVoteV1",
          accounts: {
            marker: proxyVoteMarkerKey(WALLET, PROPOSAL)[0].toBase58(),
            voter: WALLET.toBase58(),
            proposal: PROPOSAL.toBase58(),
            systemProgram: SystemProgram.programId.toBase58(),
          },
        },
      ]);
    });

    it("relinquishes every vote of a position without the proposal", async () => {
      const orgProposal = organizationProposalKey(ORGANIZATION, 0)[0];
      await setUpOwnedPosition();
      await setUpRegistrar(otherNamespace);
      await setUpOrganizationProposal(orgProposal);
      await setUpVote(orgProposal);

      const result = await relinquishAllVotes();

      expect(vsrInstructions(result)).to.deep.eq([
        foreignRelinquish(orgProposal),
      ]);
    });
  });

  describe("when the registrar accepts the proposal namespace", () => {
    beforeEach(async () => {
      await setUpOwnedPosition();
      await setUpRegistrar(NAMESPACE);
    });

    it("relinquishes a vote through the proposal", async () => {
      await setUpVote(PROPOSAL);

      const result = await relinquishYes();

      expect(vsrInstructions(result).map(({ name }) => name)).to.deep.eq([
        "relinquishVoteV1",
      ]);
    });

    it("relinquishes every vote of a position through the proposal", async () => {
      const orgProposal = organizationProposalKey(ORGANIZATION, 0)[0];
      await setUpOrganizationProposal(orgProposal);
      await setUpVote(orgProposal);

      const result = await relinquishAllVotes();

      expect(vsrInstructions(result).map(({ name }) => name)).to.deep.eq([
        "relinquishVoteV1",
      ]);
    });
  });

  describe("when the position's registrar is missing", () => {
    beforeEach(setUpOwnedPosition);

    it("refuses a vote", async () => {
      const error = await voteYes().catch((e) => e);

      expect(error).to.be.instanceOf(ORPCError);
      expect((error as ORPCError<string, unknown>).code).to.eq("NOT_FOUND");
      expect((error as Error).message).to.eq(
        `Registrar ${REGISTRAR.toBase58()} of position ${POSITION_MINT.toBase58()} not found`
      );
    });

    it("refuses a relinquish", async () => {
      await setUpVote(PROPOSAL);

      const error = await relinquishYes().catch((e) => e);

      expect(error).to.be.instanceOf(ORPCError);
      expect((error as ORPCError<string, unknown>).code).to.eq("NOT_FOUND");
      expect((error as Error).message).to.eq(
        `Registrar ${REGISTRAR.toBase58()} of position ${POSITION_MINT.toBase58()} not found`
      );
    });
  });

  describe("when the task queue has no free slot", () => {
    beforeEach(async () =>
      set(
        TASK_QUEUE,
        TUKTUK_PROGRAM_ID,
        await encodeAccount(tuktuk, "taskQueueV0", {
          capacity: 16,
          taskBitmap: Buffer.alloc(2, 0xff),
        })
      )
    );

    it("refuses a vote", async () => {
      await setUpOwnedPosition();
      await setUpRegistrar();

      const error = await voteYes().catch((e) => e);

      expect(error).to.be.instanceOf(ORPCError);
      expect((error as ORPCError<string, unknown>).code).to.eq("BAD_REQUEST");
      expect((error as Error).message).to.eq(
        "The automation task queue does not have enough free slots. Try again later."
      );
    });

    it("refuses to relinquish the wallet's proxy vote", async () => {
      await setUpProxiedPosition();
      set(
        proxyVoteMarkerKey(WALLET, PROPOSAL)[0],
        VSR_PROGRAM_ID,
        await encodeAccount(vsr, "proxyMarkerV0", {
          voter: WALLET,
          proposal: PROPOSAL,
          choices: [0],
        })
      );

      const error = await relinquishYes().catch((e) => e);

      expect(error).to.be.instanceOf(ORPCError);
      expect((error as ORPCError<string, unknown>).code).to.eq("BAD_REQUEST");
      expect((error as Error).message).to.eq(
        "The automation task queue does not have enough free slots. Try again later."
      );
    });
  });

  describe("when the wallet assigns a delegated position to a proxy", () => {
    const sameNamespaceProposal = organizationProposalKey(
      HELIUM_ORGANIZATION,
      0
    )[0];
    const otherNamespaceProposal = organizationProposalKey(
      HELIUM_ORGANIZATION,
      1
    )[0];

    beforeEach(async () => {
      await setUpOwnedPosition();
      await setUpRegistrar(NAMESPACE);
      set(delegatedPositionKey(POSITION)[0], HSD_PROGRAM_ID, Buffer.alloc(8));
      set(
        HELIUM_ORGANIZATION,
        ORGANIZATION_PROGRAM_ID,
        await encodeAccount(organization, "organizationV0", { numProposals: 2 })
      );
      set(
        sameNamespaceProposal,
        PROPOSAL_PROGRAM_ID,
        accounts.get(PROPOSAL.toBase58())!.data
      );
      set(
        otherNamespaceProposal,
        PROPOSAL_PROGRAM_ID,
        await encodeAccount(proposal, "proposalV0", {
          state: { voting: { startTs: new BN(NOW - DAY) } },
          namespace: Keypair.generate().publicKey,
        })
      );
      for (const proposalKey of [sameNamespaceProposal, otherNamespaceProposal]) {
        set(
          proxyVoteMarkerKey(PROXY_KEY, proposalKey)[0],
          VSR_PROGRAM_ID,
          await encodeAccount(vsr, "proxyMarkerV0", {
            voter: PROXY_KEY,
            proposal: proposalKey,
            choices: [0],
          })
        );
      }
    });

    it("queues the proxy's vote only on the proposal the registrar accepts", async () => {
      const result = await call(assign, {
        walletAddress: WALLET.toBase58(),
        positionMints: [POSITION_MINT.toBase58()],
        proxyKey: PROXY_KEY.toBase58(),
        expirationTime: NOW + DAY,
      });

      expect(queuedProxyVoteMarkers(result)).to.deep.eq([
        proxyVoteMarkerKey(PROXY_KEY, sameNamespaceProposal)[0].toBase58(),
      ]);
    });
  });

  describe("for a registrar written before the namespace field", () => {
    beforeEach(async () => {
      await setUpOwnedPosition();
      // initialize_registrar_v0 allocates 60 spare bytes past the struct, and
      // resize_to_fit pads 64. A registrar update_registrar_namespace_v0 never
      // touched ends in those zeroed spare bytes, where the field now lies.
      set(
        REGISTRAR,
        VSR_PROGRAM_ID,
        Buffer.concat([
          await encodeAccount(vsrWithoutNamespace(), "registrar", {
            proxyConfig: PROXY_CONFIG,
          }),
          Buffer.alloc(60),
        ])
      );
    });

    it("votes through the proposal", async () => {
      const result = await voteYes();

      expect(vsrInstructions(result).map(({ name }) => name)).to.deep.eq([
        "voteV0",
      ]);
    });

    it("relinquishes a vote through the proposal", async () => {
      await setUpVote(PROPOSAL);

      const result = await relinquishYes();

      expect(vsrInstructions(result).map(({ name }) => name)).to.deep.eq([
        "relinquishVoteV1",
      ]);
    });
  });

  describe("isForeignProposal", () => {
    const otherNamespace = Keypair.generate().publicKey;

    /** The registrar, encoded and decoded with `program`'s IDL. */
    const decodeRegistrar = async (
      program: Program<any>,
      fields: Record<string, unknown>
    ) =>
      program.coder.accounts.decode(
        "registrar",
        await encodeAccount(program, "registrar", fields)
      );

    it("treats a registrar decoded without the namespace field as unset", async () => {
      const registrar = await decodeRegistrar(vsrWithoutNamespace(), {});

      expect(registrar).not.to.have.property("proposalNamespace");
      expect(isForeignProposal(registrar, { namespace: NAMESPACE })).to.eq(
        false
      );
    });

    it("treats a zeroed namespace as unset", async () => {
      const registrar = await decodeRegistrar(vsr, {
        proposalNamespace: new PublicKey(Buffer.alloc(32)),
      });

      expect(isForeignProposal(registrar, { namespace: NAMESPACE })).to.eq(
        false
      );
    });

    it("accepts a proposal in the namespace", async () => {
      const registrar = await decodeRegistrar(vsr, {
        proposalNamespace: NAMESPACE,
      });

      expect(isForeignProposal(registrar, { namespace: NAMESPACE })).to.eq(
        false
      );
    });

    it("rejects a proposal in another namespace", async () => {
      const registrar = await decodeRegistrar(vsr, {
        proposalNamespace: otherNamespace,
      });

      expect(isForeignProposal(registrar, { namespace: NAMESPACE })).to.eq(
        true
      );
    });
  });
});
