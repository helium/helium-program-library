import { Server } from "http";
import { existsSync, readFileSync } from "fs";
import { resolve } from "path";
import { deflateSync } from "zlib";
import type { Program } from "@anchor-lang/core";
import {
  daoEpochInfoKey,
  daoKey,
  delegatedPositionKey,
  EPOCH_LENGTH,
  init as initHsd,
  PROGRAM_ID as HSD_PROGRAM_ID,
  subDaoEpochInfoKey,
  subDaoKey,
} from "@helium/helium-sub-daos-sdk";
import { PROGRAM_ID as HPL_CRONS_PROGRAM_ID } from "@helium/hpl-crons-sdk";
import {
  init as initProxy,
  PROGRAM_ID as PROXY_PROGRAM_ID,
} from "@helium/nft-proxy-sdk";
import {
  HNT_MINT,
  IOT_MINT,
  MOBILE_MINT,
  useBackwardsCompatibleIdl,
} from "@helium/spl-utils";
import {
  init as initVsr,
  positionKey,
  PROGRAM_ID as VSR_PROGRAM_ID,
} from "@helium/voter-stake-registry-sdk";
import {
  getAssociatedTokenAddressSync,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import {
  Connection,
  Keypair,
  PublicKey,
  SYSVAR_CLOCK_PUBKEY,
  VersionedTransaction,
} from "@solana/web3.js";
import { call, ORPCError } from "@orpc/server";
import BN from "bn.js";
import { expect } from "chai";
import { after, before, describe, it } from "mocha";
import { forgetServerModules } from "../e2e/helpers/server";
import { startStubRpc, withContext } from "./helpers/stub-rpc";

/**
 * Type-only, so naming the handler here does not import it: the module reads a
 * validated env at load, which only exists once `before` has set one up.
 */
type DelegateModule =
  typeof import("../../src/server/api/routers/governance/procedures/delegation/delegate");

/**
 * The built IDLs the stub serves on chain. The checked-in fallback IDLs predate
 * change_delegation_v0, and hpl_crons has none.
 */
const BUILT_IDLS = {
  hsd: resolve(__dirname, "../../../../target/idl/helium_sub_daos.json"),
  vsr: resolve(__dirname, "../../../../target/idl/voter_stake_registry.json"),
  hplCrons: resolve(__dirname, "../../../../target/idl/hpl_crons.json"),
};

const DAY = 86400;
/** The cluster clock the stub reports. */
const NOW = 1_790_000_000;
const CURRENT_EPOCH = Math.floor(NOW / EPOCH_LENGTH);

const WALLET = Keypair.generate().publicKey;
const POSITION_MINT = Keypair.generate().publicKey;
const REGISTRAR = Keypair.generate().publicKey;
const PROXY_CONFIG = Keypair.generate().publicKey;
const POSITION = positionKey(POSITION_MINT)[0];
const DELEGATED_POSITION = delegatedPositionKey(POSITION)[0];
const DAO = daoKey(HNT_MINT)[0];
const IOT_SUB_DAO = subDaoKey(IOT_MINT)[0];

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

/** The lamports the stub reports for every wallet, set per case. */
let walletBalance = 0;

const clockData = (): Buffer => {
  const data = Buffer.alloc(40);
  data.writeBigInt64LE(BigInt(NOW), 32);
  return data;
};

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

/**
 * The RPC answers the delegate endpoint needs. Everything it does not answer —
 * simulation, priority-fee estimation — the build path already treats as
 * unavailable and falls back from.
 */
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
      return withContext(walletBalance);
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

describe("POST /positions/delegate/{subDaoMint} from another sub-DAO", () => {
  let delegate: DelegateModule["delegate"];
  let hsd: Program<any>;
  let vsr: Program<any>;
  let proxy: Program<any>;

  /**
   * One position on a cliff lockup, delegated to IOT with the given
   * expiration and last claimed epoch.
   */
  const setUpPosition = async ({
    expirationTs,
    lastClaimedEpoch,
  }: {
    expirationTs: number;
    lastClaimedEpoch: number;
  }) => {
    walletBalance = 1_000_000_000_000;
    const set = (address: PublicKey, owner: PublicKey, data: Buffer) =>
      accounts.set(address.toBase58(), { data, owner });

    set(
      POSITION,
      VSR_PROGRAM_ID,
      await encodeAccount(vsr, "positionV0", {
        registrar: REGISTRAR,
        mint: POSITION_MINT,
        lockup: {
          startTs: new BN(NOW - 30 * DAY),
          endTs: new BN(NOW + 365 * DAY),
          kind: { cliff: {} },
        },
        amountDepositedNative: new BN(1_000_000_000),
      })
    );
    set(
      REGISTRAR,
      VSR_PROGRAM_ID,
      await encodeAccount(vsr, "registrar", { proxyConfig: PROXY_CONFIG })
    );
    set(
      PROXY_CONFIG,
      PROXY_PROGRAM_ID,
      await encodeAccount(proxy, "proxyConfigV0", {
        seasons: [
          { start: new BN(NOW - 100 * DAY), end: new BN(NOW + 200 * DAY) },
        ],
      })
    );
    set(
      DELEGATED_POSITION,
      HSD_PROGRAM_ID,
      await encodeAccount(hsd, "delegatedPositionV0", {
        mint: POSITION_MINT,
        position: POSITION,
        subDao: IOT_SUB_DAO,
        lastClaimedEpoch: new BN(lastClaimedEpoch),
        expirationTs: new BN(expirationTs),
      })
    );
    for (const dntMint of [IOT_MINT, MOBILE_MINT]) {
      set(
        subDaoKey(dntMint)[0],
        HSD_PROGRAM_ID,
        await encodeAccount(hsd, "subDaoV0", { dao: DAO, dntMint })
      );
    }
    set(
      DAO,
      HSD_PROGRAM_ID,
      await encodeAccount(hsd, "daoV0", { hntMint: HNT_MINT })
    );
    // Ownership is the wallet holding the position NFT's token account.
    set(
      getAssociatedTokenAddressSync(POSITION_MINT, WALLET, true),
      TOKEN_PROGRAM_ID,
      Buffer.alloc(165)
    );
  };

  const delegateToMobile = () =>
    call(delegate, {
      walletAddress: WALLET.toBase58(),
      positionMints: [POSITION_MINT.toBase58()],
      subDaoMint: MOBILE_MINT.toBase58(),
      automationEnabled: false,
    });

  /** The helium-sub-daos instructions across every returned transaction, in order. */
  const hsdInstructionNames = (
    result: Awaited<ReturnType<typeof delegateToMobile>>
  ) =>
    result.transactionData.transactions.flatMap(({ serializedTransaction }) => {
      const { message } = VersionedTransaction.deserialize(
        Buffer.from(serializedTransaction, "base64")
      );
      const keys = message.staticAccountKeys;
      return message.compiledInstructions
        .filter((ix) => keys[ix.programIdIndex].equals(HSD_PROGRAM_ID))
        .map((ix) => {
          const discriminator = Buffer.from(ix.data.subarray(0, 8));
          return hsd.idl.instructions.find((i: any) =>
            discriminator.equals(Buffer.from(i.discriminator))
          )!.name;
        });
    });

  before(async () => {
    for (const path of Object.values(BUILT_IDLS)) {
      if (!existsSync(path)) {
        throw new Error(
          `${path} is missing. Run \`anchor build\` at the repo root first.`
        );
      }
    }
    const [hsdIdl, vsrIdl, hplCronsIdl] = [
      BUILT_IDLS.hsd,
      BUILT_IDLS.vsr,
      BUILT_IDLS.hplCrons,
    ].map((path) => readFileSync(path, "utf8"));

    process.env.PG_USER = "test";
    process.env.PG_NAME = "test";
    process.env.PG_HOST = "localhost";
    process.env.PG_PORT = "5432";
    process.env.JUPITER_API_KEY = "test";
    process.env.NO_PG = "true";
    const stub = await startStubRpc(rpcResult);
    server = stub.server;
    const { url } = stub;
    process.env.SOLANA_RPC_URL = url;

    // The test encodes with the same IDLs the server reads.
    const provider = { connection: new Connection(url) } as any;
    [hsd, vsr, proxy] = await Promise.all([
      initHsd(provider, HSD_PROGRAM_ID, JSON.parse(hsdIdl)),
      initVsr(provider, VSR_PROGRAM_ID, JSON.parse(vsrIdl)),
      initProxy(
        provider,
        PROXY_PROGRAM_ID,
        useBackwardsCompatibleIdl(PROXY_PROGRAM_ID, null)
      ),
    ]);

    for (const [programId, idlJson] of [
      [HSD_PROGRAM_ID, hsdIdl],
      [VSR_PROGRAM_ID, vsrIdl],
      [HPL_CRONS_PROGRAM_ID, hplCronsIdl],
    ] as const) {
      const idl = await idlAccount(programId, idlJson);
      accounts.set(idl.address.toBase58(), {
        data: idl.data,
        owner: programId,
      });
    }
    accounts.set(SYSVAR_CLOCK_PUBKEY.toBase58(), {
      data: clockData(),
      owner: new PublicKey("Sysvar1111111111111111111111111111111111111"),
    });

    // The env and the connection are cached per module load, so drop any
    // copy another file loaded against its own stub.
    forgetServerModules();
    ({ delegate } =
      await import("../../src/server/api/routers/governance/procedures/delegation/delegate"));
  });

  after(() => {
    forgetServerModules();
    server?.closeAllConnections?.();
    server?.close();
  });

  it("refuses a change while an epoch the change requires claimed is unissued", async () => {
    // Epoch CURRENT_EPOCH - 1 is unclaimed and has no epoch info.
    await setUpPosition({
      expirationTs: NOW + 30 * DAY,
      lastClaimedEpoch: CURRENT_EPOCH - 2,
    });

    const error = await delegateToMobile().catch((e) => e);

    expect(error).to.be.instanceOf(ORPCError);
    expect((error as ORPCError<string, unknown>).code).to.eq("BAD_REQUEST");
    expect((error as Error).message).to.eq(
      `Rewards for epoch ${CURRENT_EPOCH - 1} have not been issued yet. Try delegating again after they are issued.`
    );
  });

  it("closes an expired delegation and delegates afresh rather than changing it", async () => {
    // change_delegation_v0 requires expiration_ts > now. Every epoch close
    // requires is already claimed.
    await setUpPosition({
      expirationTs: NOW - 2 * DAY,
      lastClaimedEpoch: CURRENT_EPOCH - 1,
    });

    const result = await delegateToMobile();

    expect(hsdInstructionNames(result)).to.deep.eq([
      "closeDelegationV0",
      "delegateV0",
    ]);
  });

  it("closes a delegation expiring this second rather than changing it", async () => {
    await setUpPosition({
      expirationTs: NOW,
      lastClaimedEpoch: CURRENT_EPOCH - 1,
    });

    const result = await delegateToMobile();

    expect(hsdInstructionNames(result)).to.deep.eq([
      "closeDelegationV0",
      "delegateV0",
    ]);
  });

  it("claims each epoch of an expired delegation it moves once", async () => {
    // Expired two days ago, in epoch CURRENT_EPOCH - 2, so the claims stop
    // there: CURRENT_EPOCH - 3 and CURRENT_EPOCH - 2, both issued.
    await setUpPosition({
      expirationTs: NOW - 2 * DAY,
      lastClaimedEpoch: CURRENT_EPOCH - 4,
    });
    const issuedEpochs = [CURRENT_EPOCH - 3, CURRENT_EPOCH - 2];
    const epochInfoKeys = issuedEpochs.flatMap((epoch) => {
      const ts = new BN(epoch * EPOCH_LENGTH);
      return [
        subDaoEpochInfoKey(IOT_SUB_DAO, ts)[0],
        daoEpochInfoKey(DAO, ts)[0],
      ];
    });
    for (const [i, key] of epochInfoKeys.entries()) {
      accounts.set(key.toBase58(), {
        owner: HSD_PROGRAM_ID,
        data:
          i % 2 === 0
            ? await encodeAccount(hsd, "subDaoEpochInfoV0", {
                hntRewardsIssued: new BN(1),
                rewardsIssuedAt: new BN(1),
              })
            : await encodeAccount(hsd, "daoEpochInfoV0", {
                doneIssuingRewards: true,
                delegationRewardsIssued: new BN(1),
              }),
      });
    }

    try {
      const result = await delegateToMobile();

      expect(hsdInstructionNames(result)).to.deep.eq([
        "claimRewardsV1",
        "claimRewardsV1",
        "closeDelegationV0",
        "delegateV0",
      ]);
    } finally {
      for (const key of epochInfoKeys) accounts.delete(key.toBase58());
    }
  });
  it("refuses a change from a claim backlog whose first epoch is unissued", async () => {
    // 200 epochs behind is past the 128-epoch claim bitmap, so the claim is
    // partial. No epoch info exists, so CURRENT_EPOCH - 199 is never claimable
    // and no partial claim gets past it.
    await setUpPosition({
      expirationTs: NOW + 30 * DAY,
      lastClaimedEpoch: CURRENT_EPOCH - 200,
    });

    const error = await delegateToMobile().catch((e) => e);

    expect(error).to.be.instanceOf(ORPCError);
    expect((error as ORPCError<string, unknown>).code).to.eq("BAD_REQUEST");
    expect((error as Error).message).to.eq(
      `Rewards for epoch ${CURRENT_EPOCH - 199} have not been issued yet. Try delegating again after they are issued.`
    );
  });

  describe("the SOL a close-and-delegate needs", () => {
    // The stub prices every rent-exempt account at 1_000_000 lamports and
    // every transaction at 5000. No epoch info exists. One transaction:
    //   5000            fee
    // + 3 * 1_000_000   epoch infos: MOBILE current, MOBILE closing (the
    //                   season end, 200 days out; genesis end takes the
    //                   same one), IOT current, which close_delegation_v0
    //                   opens with init_if_needed
    // + 0               delegated position: the close refunds it first
    // + 1_000_000       the wallet's own rent-exempt minimum
    // = 4_005_000
    const required = 4_005_000;
    const setUpExpired = () =>
      setUpPosition({
        expirationTs: NOW - 2 * DAY,
        lastClaimedEpoch: CURRENT_EPOCH - 1,
      });

    it("refuses a wallet one lamport short", async () => {
      await setUpExpired();
      walletBalance = required - 1;

      const error = await delegateToMobile().catch((e) => e);

      expect(error).to.be.instanceOf(ORPCError);
      expect((error as ORPCError<string, unknown>).code).to.eq(
        "INSUFFICIENT_FUNDS"
      );
      expect((error as ORPCError<string, any>).data).to.deep.eq({
        required,
        available: required - 1,
      });
    });

    it("accepts a wallet holding exactly enough", async () => {
      await setUpExpired();
      walletBalance = required;

      const result = await delegateToMobile();

      expect(result.transactionData.transactions).to.have.length(1);
    });
  });
});
