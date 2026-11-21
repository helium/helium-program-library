import {
  compileTransaction,
  customSignerKey,
  init as initTuktuk,
  RemoteTaskTransactionV0,
} from "@helium/tuktuk-sdk";
import dotenv from "dotenv";
import { sign } from "tweetnacl";
dotenv.config();
// @ts-ignore
import {
  AnchorProvider,
  BN,
  BorshInstructionCoder,
  getProvider,
  Instruction,
  Program,
  setProvider,
} from "@anchor-lang/core";
import cors from "@fastify/cors";
import { AccountFetchCache } from "@helium/account-fetch-cache";
import {
  decodeEntityKey,
  entityCreatorKey,
  init as initHeliumEntityManager,
  keyToAssetForAsset,
  keyToAssetKey,
} from "@helium/helium-entity-manager-sdk";
import {
  allowedTaskQueues,
  init as initHplCrons,
  verifyRemoteTask,
} from "@helium/hpl-crons-sdk";
import { HeliumEntityManager } from "@helium/idls/lib/types/helium_entity_manager";
import { LazyDistributor } from "@helium/idls/lib/types/lazy_distributor";
import { RewardsOracle } from "@helium/idls/lib/types/rewards_oracle";
import {
  distributeCompressionRewards,
  initializeCompressionRecipient,
  init as initLazy,
  lazyDistributorKey,
  PROGRAM_ID as LD_PID,
  recipientKey,
  recipientSpace,
} from "@helium/lazy-distributor-sdk";
import {
  init as initRewards,
  PROGRAM_ID as RO_PID,
} from "@helium/rewards-oracle-sdk";
import { Asset, getAsset, toNumber } from "@helium/spl-utils";
import { getLeafAssetId } from "@metaplex-foundation/mpl-bubblegum";
import { createMemoInstruction } from "@solana/spl-memo";
import { ACCOUNT_SIZE, getAssociatedTokenAddressSync } from "@solana/spl-token";
import {
  AddressLookupTableAccount,
  ComputeBudgetProgram,
  Keypair,
  MessageCompiledInstruction,
  PublicKey,
  SystemProgram,
  TransactionInstruction,
  VersionedTransaction,
} from "@solana/web3.js";
import Fastify, {
  FastifyInstance,
  FastifyReply,
  FastifyRequest,
} from "fastify";
import fs from "fs";
import {
  DAO,
  DNT,
  DESTINATION_ACCOUNT_MISSING_MEMO,
  MAX_CLAIMS_PER_TX,
} from "./constants";
import { tokenAccountExists } from "./tokenAccount";
import {
  Database,
  DeviceType,
  KeyToAssetRecord,
  RewardableEntity,
} from "./database";
import { register, totalRewardsGauge } from "./metrics";
import { Reward } from "./model";
import { PgDatabase } from "./pgDatabase";
export * from "./database";

type IdlAccountItem = { name: string; accounts?: IdlAccountItem[] };

/** The account names of an IDL instruction in the order of its account list, with groups flattened. */
function flatAccountNames(accounts: readonly IdlAccountItem[]): string[] {
  return accounts.flatMap((account) =>
    account.accounts ? flatAccountNames(account.accounts) : [account.name]
  );
}

/**
 * The account names in which `signTransaction` lets the oracle key appear, per instruction.
 * The oracle key is the signer of the set-rewards instructions. In every other slot it would
 * pay rent or sign for an account that is not its own.
 */
function oracleSlotsAllowed(instructionName: string): string[] {
  switch (instructionName) {
    case "setCurrentRewardsV0":
    case "setCurrentRewardsWrapperV0":
    case "setCurrentRewardsWrapperV1":
      return ["oracle"];
    default:
      return [];
  }
}

/**
 * The URL origins in a comma-separated `envValue`, or undefined when it is unset or empty.
 * Throws when an entry is not an http or https URL.
 */
function allowedUrlOrigins(
  envValue?: string,
  source = "ORACLE_URL_ORIGINS"
): string[] | undefined {
  const origins = (envValue || "")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean)
    .map((origin) => {
      const noSchemeError = new Error(
        `${source} entry "${origin}" has no http or https scheme. Each origin needs an http or https scheme.`
      );
      let url: URL;
      try {
        url = new URL(origin);
      } catch {
        throw noSchemeError;
      }
      if (url.protocol !== "http:" && url.protocol !== "https:") {
        throw noSchemeError;
      }
      return url.origin;
    });
  return origins.length > 0 ? origins : undefined;
}

/**
 * The batch that a wallet claim request names, and the query that names it in the task URL.
 * Undefined when `batchNumber` is not a non-negative integer.
 */
function parseBatch(
  // Fastify gives a string, or an array when the query has the key more than once.
  batchNumber?: unknown
): { number: number; query: string } | undefined {
  if (batchNumber === undefined) return { number: 0, query: "" };
  const number = Number(batchNumber);
  if (!/^\d+$/.test(String(batchNumber)) || !Number.isSafeInteger(number)) {
    return undefined;
  }
  return { number, query: `?batchNumber=${number}` };
}

/**
 * The task that a tuktuk request names in its body. Undefined when the body does not parse.
 */
function parseTask(body: {
  task_queue: string;
  task: string;
  task_queued_at: number;
}): { taskQueue: PublicKey; task: PublicKey; taskQueuedAt: BN } | undefined {
  try {
    return {
      taskQueue: new PublicKey(body.task_queue),
      task: new PublicKey(body.task),
      taskQueuedAt: new BN(body.task_queued_at),
    };
  } catch {
    return undefined;
  }
}

/** The public key that a path param names. Undefined when it names none. */
const parsePublicKey = (value: string): PublicKey | undefined => {
  try {
    return new PublicKey(value);
  } catch {
    return undefined;
  }
};

export class OracleServer {
  app: FastifyInstance;
  port = 8080;
  server: string | undefined;
  // Rent only changes at feature activation and the oracle set only by
  // admin action; refresh both hourly like blockchain-api.
  private ttlCache = new Map<
    string,
    { value: Promise<number>; expiresAt: number }
  >();

  constructor(
    // tuktuk is on a different version of anchor, so this has to be done.
    public tuktukProgram: any,
    public ldProgram: Program<LazyDistributor>,
    public roProgram: Program<RewardsOracle>,
    public hemProgram: Program<HeliumEntityManager>,
    public hplCronsProgram: any,
    private oracle: Keypair,
    public db: Database,
    readonly lazyDistributor: PublicKey,
    readonly dao: PublicKey = DAO,
    readonly getAssetFn: (
      url: string,
      asset: PublicKey
    ) => Promise<Asset | undefined> = getAsset,
    // The oracle signs tuktuk claims only for tasks on these task queues.
    readonly taskQueues: PublicKey[] = allowedTaskQueues(
      process.env.ORACLE_TASK_QUEUES
    ),
    // The URL of a tuktuk task must have one of these origins. When neither this nor
    // ORACLE_URL_ORIGINS gives any, start() takes the origin of this oracle's URL on the
    // lazy distributor.
    private urlOrigins: string[] | undefined = allowedUrlOrigins(
      process.env.ORACLE_URL_ORIGINS
    )
  ) {
    const server: FastifyInstance = Fastify({
      logger: true,
    });
    server.register(cors, {
      origin: "*",
    });
    server.get("/health", async () => {
      return { ok: true };
    });
    let lastCall = 0;
    async function getTotalRewards() {
      const currTs = new Date().valueOf();
      // Only update once every 10m
      if (currTs - lastCall > 10 * 60 * 1000) {
        console.log("Updating total rewards");
        const rewards = toNumber(new BN(await db.getTotalRewards()), 6);
        totalRewardsGauge.labels(DNT.toBase58()).set(Number(rewards));
        lastCall = currTs;
      }
    }
    server.get("/metrics", async (request, reply) => {
      await getTotalRewards();
      return register.metrics();
    });

    this.app = server;
    this.addRoutes();
  }

  /**
   * The origins a tuktuk task URL must have. Without a configured list, this is the origin of
   * the URL that the lazy distributor stores for this oracle, at ORACLE_INDEX (default 0).
   * Throws when that entry names another oracle key or its URL is not http or https.
   */
  public async resolveUrlOrigins(): Promise<string[]> {
    if (this.urlOrigins) return this.urlOrigins;
    const oracleIndex = process.env.ORACLE_INDEX
      ? parseInt(process.env.ORACLE_INDEX)
      : 0;
    const ld = await this.ldProgram.account.lazyDistributorV0.fetch(
      this.lazyDistributor
    );
    const entry = ld.oracles[oracleIndex];
    if (!entry || !entry.oracle.equals(this.oracle.publicKey)) {
      throw new Error(
        `Lazy distributor ${this.lazyDistributor.toBase58()} has no oracle ${this.oracle.publicKey.toBase58()} at index ${oracleIndex}. Set ORACLE_INDEX or ORACLE_URL_ORIGINS.`
      );
    }
    const origins = allowedUrlOrigins(
      entry.url,
      `Lazy distributor oracle ${oracleIndex} URL`
    );
    if (!origins) {
      throw new Error(
        `Lazy distributor ${this.lazyDistributor.toBase58()} has no URL for oracle index ${oracleIndex}. Set ORACLE_URL_ORIGINS.`
      );
    }
    this.urlOrigins = origins;
    return origins;
  }

  public async start() {
    const origins = await this.resolveUrlOrigins();
    console.log(`Signing tuktuk tasks with URL origins ${origins.join(", ")}`);
    this.server = await this.app.listen({
      port: this.port,
      host: "0.0.0.0",
    });
    console.log(`Oracle server listening on port ${this.port}`);
  }

  public async close() {
    await this.app.close();
  }

  private cachedHourly(
    key: string,
    load: () => Promise<number>
  ): Promise<number> {
    const now = Date.now();
    const hit = this.ttlCache.get(key);
    if (hit && hit.expiresAt > now) return hit.value;
    const value = load();
    this.ttlCache.set(key, { value, expiresAt: now + 60 * 60 * 1000 });
    value.catch(() => this.ttlCache.delete(key));
    return value;
  }

  private minRent(space: number): Promise<number> {
    return this.cachedHourly(`rent:${space}`, () =>
      // web3.js 1.99 resolves 0 on a JSON-RPC error body; reject so the cache
      // does not keep it.
      this.ldProgram.provider.connection
        .getMinimumBalanceForRentExemption(space)
        .then((lamports) => {
          if (!(lamports > 0)) {
            throw new Error(`rent unavailable for ${space} bytes`);
          }
          return lamports;
        })
    );
  }

  private getOracleCount(): Promise<number> {
    return this.cachedHourly("oracleCount", () =>
      this.ldProgram.account.lazyDistributorV0
        .fetch(this.lazyDistributor)
        .then((ld) => ld.oracles.length)
    );
  }

  private addRoutes() {
    this.app.get("/rewards", this.getRewardsHandler.bind(this));
    this.app.get(
      "/active-iot-devices",
      this.getActiveIotDevicesHandler.bind(this)
    );
    this.app.get(
      "/active-mobile-devices",
      this.getActiveMobileDevicesHandler.bind(this)
    );
    this.app.get("/active-devices", this.getActiveDevicesHandler.bind(this));
    this.app.post("/bulk-rewards", this.getAllRewardsHandler.bind(this));
    this.app.get(
      "/will-pay-recipient",
      (
        _req: FastifyRequest<{ Body: { entityKeys: string[] } }>,
        res: FastifyReply
      ) => {
        // The oracle never pays for a recipient. Clients still read this route.
        res.send({ willPay: false });
      }
    );
    this.app.get<{
      Querystring: {
        assetId?: string;
        entityKey?: string;
        keySerialization?: BufferEncoding | "b58";
      };
    }>("/", this.getCurrentRewardsHandler.bind(this));
    this.app.post("/", this.signTransactionHandler.bind(this));
    this.app.post("/bulk-sign", this.signBulkTransactionsHandler.bind(this));
    this.app.post(
      "/v1/tuktuk/asset/:assetId",
      this.tuktukAssetHandler.bind(this)
    );
    this.app.post(
      "/v1/tuktuk/kta/:keyToAssetKey",
      this.tuktukKtaHandler.bind(this)
    );
    this.app.post(
      "/v1/tuktuk/wallet/:wallet",
      this.tuktukWalletHandler.bind(this)
    );
    this.app.post(
      "/v1/tuktuk/destination/:wallet",
      this.tuktukDestinationHandler.bind(this)
    );
    this.app.post("/v1/sign", this.signHandler.bind(this));
  }

  private async getRewardsHandler(
    req: FastifyRequest<{
      Querystring: { owner?: string; destination?: string };
    }>,
    res: FastifyReply
  ) {
    const { owner, destination } = req.query;
    let rewards: { lifetime: string; pending: string } | null = null;

    if (owner) {
      rewards = await this.db.getRewardsByOwner(owner);
    } else if (destination) {
      rewards = await this.db.getRewardsByDestination(destination);
    } else {
      res.status(400).send({ error: "Must provide owner or destination" });
    }

    res.send(rewards);
  }

  private async getActiveIotDevicesHandler(
    req: FastifyRequest<{
      Querystring: { assetId?: string; entityKey?: string };
    }>,
    res: FastifyReply
  ) {
    const count = await this.db.getActiveDevices(DeviceType.IOT);

    res.send({
      count,
    });
  }

  private async getActiveMobileDevicesHandler(
    req: FastifyRequest<{
      Querystring: { assetId?: string; entityKey?: string };
    }>,
    res: FastifyReply
  ) {
    const count = await this.db.getActiveDevices(DeviceType.MOBILE);

    res.send({
      count,
    });
  }

  private async getActiveDevicesHandler(
    req: FastifyRequest<{
      Querystring: { assetId?: string; entityKey?: string };
    }>,
    res: FastifyReply
  ) {
    const count = await this.db.getActiveDevices();

    res.send({
      count,
    });
  }

  private async getCurrentRewardsHandler(
    req: FastifyRequest<{
      Querystring: {
        assetId?: string;
        entityKey?: string;
        keySerialization?: BufferEncoding | "b58";
      };
    }>,
    res: FastifyReply
  ) {
    let assetId = req.query.assetId as string;
    let entityKey = req.query.entityKey as string;
    let keySerialization = req.query.keySerialization;
    if (!keySerialization) {
      keySerialization = "b58";
    }
    if (!assetId && !entityKey) {
      res.status(400).send({
        error: "Must provide either `entityKey` or `assetId` parameter",
      });
      return;
    }

    if (entityKey) {
      const [key] = await keyToAssetKey(
        this.dao,
        entityKey as string,
        keySerialization
      );
      console.log(key.toBase58());
      const keyToAsset = await this.hemProgram.account.keyToAssetV0.fetch(key);
      assetId = keyToAsset.asset.toBase58();
    }
    let asset: PublicKey;
    try {
      asset = new PublicKey(assetId);
    } catch (err) {
      res.status(400).send({ error: "Invalid asset id" });
      return;
    }

    const currentRewards = await this.db.getCurrentRewards(asset);

    res.send({
      currentRewards,
    });
  }

  private async getAllRewardsHandler(
    req: FastifyRequest<{ Body: { entityKeys: string[] } }>,
    res: FastifyReply
  ) {
    const entityKeys: string[] = req.body.entityKeys;

    if (!entityKeys) {
      res.status(400).send({ error: "No entityKeys field" });
      return;
    }

    const currentRewards = await this.db.getBulkRewards(entityKeys);
    res.send({
      currentRewards,
    });
  }

  private async signTransaction(
    data: number[]
  ): Promise<{ success: boolean; message?: string; transaction?: Buffer }> {
    console.log("data is", data);
    const conn = this.ldProgram.provider.connection;
    const tx = VersionedTransaction.deserialize(new Uint8Array(data));
    const LUTs = (
      await Promise.all(
        tx.message.addressTableLookups.map((acc) =>
          conn.getAddressLookupTable(acc.accountKey)
        )
      )
    )
      .map((lut) => lut.value)
      .filter((val) => val !== null) as AddressLookupTableAccount[];
    const allAccs = tx.message
      .getAccountKeys({ addressLookupTableAccounts: LUTs })
      .keySegments()
      .reduce((acc, cur) => acc.concat(cur), []);

    // validate only interacts with LD and RO programs and only calls setCurrentRewards, distributeRewards
    const setRewardIxs: MessageCompiledInstruction[] = [];
    let recipientToLazyDistToMint: Record<
      string,
      Record<string, PublicKey>
    > = {};
    const initRecipientTx = this.ldProgram.idl.instructions.find(
      (x) => x.name === "initializeRecipientV0"
    )!;
    const initCompressionRecipientTx = this.ldProgram.idl.instructions.find(
      (x) => x.name === "initializeCompressionRecipientV0"
    )!;
    const lazyDistributorIdxInitRecipient = initRecipientTx.accounts.findIndex(
      (x) => x.name === "lazyDistributor"
    )!;
    const lazyDistributorIdxInitCompressionRecipient =
      initCompressionRecipientTx.accounts.findIndex(
        (x) => x.name === "lazyDistributor"
      )!;
    const mintIdx = initRecipientTx.accounts.findIndex(
      (x) => x.name === "mint"
    )!;
    const merkleTreeIdxInitCompressionRecipient =
      initCompressionRecipientTx.accounts.findIndex(
        (x) => x.name === "merkleTree"
      )!;
    const recipientIdxInitRecipient = initRecipientTx.accounts.findIndex(
      (x) => x.name === "recipient"
    )!;
    const recipientIdxInitCompressionRecipient =
      initCompressionRecipientTx.accounts.findIndex(
        (x) => x.name === "recipient"
      )!;

    for (const ix of tx.message.compiledInstructions) {
      const programId = allAccs[ix.programIdIndex];
      if (programId.equals(ComputeBudgetProgram.programId)) {
        continue;
      }
      if (!(programId.equals(LD_PID) || programId.equals(RO_PID))) {
        return {
          success: false,
          message: "Invalid instructions in transaction",
        };
      }
      const data = Buffer.from(ix.data);
      let decoded: Instruction | null;
      if (programId.equals(LD_PID)) {
        decoded = (
          this.ldProgram.coder.instruction as BorshInstructionCoder
        ).decode(data);
      } else {
        decoded = (
          this.roProgram.coder.instruction as BorshInstructionCoder
        ).decode(data);
      }
      if (
        !decoded ||
        (decoded.name !== "setCurrentRewardsV0" &&
          decoded.name !== "distributeRewardsV0" &&
          decoded.name !== "distributeCompressionRewardsV0" &&
          decoded.name !== "distributeCustomDestinationV0" &&
          decoded.name !== "initializeRecipientV0" &&
          decoded.name !== "initializeCompressionRecipientV0" &&
          decoded.name !== "setCurrentRewardsWrapperV0" &&
          decoded.name !== "setCurrentRewardsWrapperV1")
      ) {
        return {
          success: false,
          message: "Invalid instructions in transaction",
        };
      }

      console.log(decoded.name);

      // The oracle signs the whole transaction, so refuse it in any slot where it would
      // pay or sign for someone else's account.
      const idl = programId.equals(LD_PID)
        ? this.ldProgram.idl
        : this.roProgram.idl;
      const idlIx = idl.instructions.find((x) => x.name === decoded!.name)!;
      const slotNames = flatAccountNames(idlIx.accounts as IdlAccountItem[]);
      const allowedSlots = oracleSlotsAllowed(decoded.name);
      const oracleInWrongSlot = ix.accountKeyIndexes.some(
        (keyIdx, position) =>
          allAccs[keyIdx].equals(this.oracle.publicKey) &&
          !allowedSlots.includes(slotNames[position])
      );
      if (oracleInWrongSlot) {
        return {
          success: false,
          message: "Cannot set this oracle as a payer or account",
        };
      }

      if (
        decoded.name === "setCurrentRewardsV0" ||
        decoded.name === "setCurrentRewardsWrapperV0" ||
        decoded.name === "setCurrentRewardsWrapperV1"
      )
        setRewardIxs.push(ix);

      // Since recipient wont exist to fetch to get the mint id, grab it from the init recipient ix
      if (decoded.name === "initializeRecipientV0") {
        const recipient =
          allAccs[ix.accountKeyIndexes[recipientIdxInitRecipient]].toBase58();
        recipientToLazyDistToMint[recipient] ||= {};
        const lazyDist =
          allAccs[
            ix.accountKeyIndexes[lazyDistributorIdxInitRecipient]
          ].toBase58();
        recipientToLazyDistToMint[recipient][lazyDist] =
          allAccs[ix.accountKeyIndexes[mintIdx]];
      }

      // Since recipient wont exist to fetch to get the asset id, grab it from the init recipient ix
      if (decoded.name === "initializeCompressionRecipientV0") {
        const recipient =
          allAccs[
            ix.accountKeyIndexes[recipientIdxInitCompressionRecipient]
          ].toBase58();
        recipientToLazyDistToMint[recipient] ||= {};
        const lazyDist =
          allAccs[
            ix.accountKeyIndexes[lazyDistributorIdxInitCompressionRecipient]
          ].toBase58();
        const merkleTree =
          allAccs[ix.accountKeyIndexes[merkleTreeIdxInitCompressionRecipient]];
        const index = (decoded.data as any).args.index;
        recipientToLazyDistToMint[recipient][lazyDist] = await getLeafAssetId(
          merkleTree,
          new BN(index)
        );
      }
    }

    const setRewardsIx = this.ldProgram.idl.instructions.find(
      (x) => x.name === "setCurrentRewardsV0"
    )!;
    const payerKeyIdx = setRewardsIx.accounts.findIndex(
      (x) => x.name === "payer"
    )!;
    const oracleKeyIdx = setRewardsIx.accounts.findIndex(
      (x) => x.name === "oracle"
    )!;
    const lazyDistIdx = setRewardsIx.accounts.findIndex(
      (x) => x.name === "lazyDistributor"
    )!;
    const recipientIdx = setRewardsIx.accounts.findIndex(
      (x) => x.name === "recipient"
    )!;

    const setRewardsWrapperIx = this.roProgram.idl.instructions.find(
      (x) =>
        x.name === "setCurrentRewardsWrapperV0" ||
        x.name === "setCurrentRewardsWrapperV1"
    )!;
    const wrapperOracleKeyIdx = setRewardsWrapperIx.accounts.findIndex(
      (x) => x.name === "oracle"
    )!;
    const wrapperLazyDistIdx = setRewardsWrapperIx.accounts.findIndex(
      (x) => x.name === "lazyDistributor"
    )!;
    const wrapperRecipientIdx = setRewardsWrapperIx.accounts.findIndex(
      (x) => x.name === "recipient"
    )!;
    const wrapperKeyToAssetIdx = setRewardsWrapperIx.accounts.findIndex(
      (x) => x.name === "keyToAsset"
    )!;
    // validate setRewards value for this oracle is correct
    for (const ix of setRewardIxs) {
      let recipient: PublicKey | undefined,
        lazyDist: PublicKey | undefined,
        proposedCurrentRewards: any;

      let entityKey: Buffer;
      let keyToAssetK: PublicKey | undefined = undefined;
      if (
        allAccs[ix.accountKeyIndexes[wrapperOracleKeyIdx]].equals(
          this.oracle.publicKey
        ) &&
        allAccs[ix.programIdIndex].equals(RO_PID)
      ) {
        let decoded = (
          this.roProgram.coder.instruction as BorshInstructionCoder
        ).decode(Buffer.from(ix.data));

        recipient = allAccs[ix.accountKeyIndexes[wrapperRecipientIdx]];
        lazyDist = allAccs[ix.accountKeyIndexes[wrapperLazyDistIdx]];
        keyToAssetK = allAccs[ix.accountKeyIndexes[wrapperKeyToAssetIdx]];
        //@ts-ignore
        proposedCurrentRewards = decoded.data.args.currentRewards;
        entityKey = (
          await this.hemProgram.account.keyToAssetV0.fetch(keyToAssetK)
        ).entityKey;
        // A sneaky RPC could return incorrect data. Verify that the entity key is correct for the key to asset
        if (!keyToAssetKey(this.dao, entityKey)[0].equals(keyToAssetK)) {
          return {
            success: false,
            message: "RPC lied about the entity key for this asset.",
          };
        }
      } else if (
        allAccs[ix.accountKeyIndexes[oracleKeyIdx]].equals(
          this.oracle.publicKey
        ) &&
        allAccs[ix.programIdIndex].equals(LD_PID)
      ) {
        let decoded = (
          this.ldProgram.coder.instruction as BorshInstructionCoder
        ).decode(Buffer.from(ix.data));

        recipient = allAccs[ix.accountKeyIndexes[recipientIdx]];
        lazyDist = allAccs[ix.accountKeyIndexes[lazyDistIdx]];
        //@ts-ignore
        proposedCurrentRewards = decoded.data.args.currentRewards;
      }

      if (!lazyDist || !recipient || !lazyDist.equals(this.lazyDistributor)) {
        return { success: false, message: "Invalid lazy distributor" };
      }

      let mint = (recipientToLazyDistToMint[recipient.toBase58()] || {})[
        lazyDist.toBase58()
      ];
      if (!mint) {
        const recipientAcc =
          await this.ldProgram.account.recipientV0.fetchNullable(recipient);
        if (!recipientAcc) {
          console.error(recipientToLazyDistToMint);
          return { success: false, message: "Recipient doesn't exist" };
        }
        mint = recipientAcc.asset;
      }
      let keySerialization: any = { b58: {} };
      if (keyToAssetK) {
        const keyToAsset =
          await this.hemProgram.account.keyToAssetV0.fetch(keyToAssetK);
        keySerialization = keyToAsset.keySerialization;
      }

      // @ts-ignore
      const currentRewards = entityKey
        ? await this.db.getCurrentRewardsByEntity(
            decodeEntityKey(entityKey, keySerialization)!
          )
        : await this.db.getCurrentRewards(mint);
      if (proposedCurrentRewards.gt(new BN(currentRewards))) {
        return {
          success: false,
          message: `Invalid amount, ${proposedCurrentRewards} is greater than actual rewards ${currentRewards}`,
        };
      }
    }

    // validate that this oracle is not the fee payer
    if (allAccs[0]?.equals(this.oracle.publicKey)) {
      return {
        success: false,
        message: "Cannot set this oracle as the fee payer",
      };
    }

    try {
      // It's valid to send txs that don't actually need to be signed by us. Happens sometimes with
      // tx packing.
      tx.sign([this.oracle]);
    } catch (e: any) {
      if (!e.message.toString().includes("Cannot sign with non signer key")) {
        throw e;
      }
    }

    const serialized = tx.serialize();
    return { success: true, transaction: Buffer.from(serialized) };
  }

  private async signHandler(
    request: FastifyRequest<{
      Body: { keyToAssetKeys: string[] };
    }>,
    reply: FastifyReply
  ) {
    try {
      const keyToAssetKeys = request.body.keyToAssetKeys.map(
        (key) => new PublicKey(key)
      );
      const keyToAssets =
        await this.hemProgram.account.keyToAssetV0.fetchMultiple(
          keyToAssetKeys
        );
      if (keyToAssets.some((keyToAsset) => !keyToAsset)) {
        reply.status(404).send({
          message: "Key to asset not found",
        });
        return;
      }
      // A key to asset under another DAO can name the same entity key. Sign only for the key to
      // asset at this DAO's address for that entity key.
      if (
        keyToAssets.some(
          (keyToAsset, index) =>
            !keyToAssetKey(this.dao, keyToAsset!.entityKey)[0].equals(
              keyToAssetKeys[index]
            )
        )
      ) {
        reply.status(400).send({
          message: "Key to asset is not from this DAO",
        });
        return;
      }
      const entityKeys = keyToAssets.map(
        (keyToAsset) =>
          decodeEntityKey(keyToAsset!.entityKey, keyToAsset!.keySerialization)!
      );

      const rewards = await this.db.getBulkRewards(entityKeys);
      const messages = keyToAssets.map((keyToAsset, index) => ({
        lazyDistributor: this.lazyDistributor,
        oracleIndex: process.env.ORACLE_INDEX
          ? parseInt(process.env.ORACLE_INDEX)
          : 0,
        currentRewards: new BN(rewards[entityKeys[index]]),
        asset: keyToAsset!.asset,
      }));
      const serializedMessages = await Promise.all(
        messages.map(async (message) =>
          this.ldProgram.coder.accounts.encode(
            "setCurrentRewardsTransactionV0",
            message
          )
        )
      );
      const resp = {
        oracle: this.oracle.publicKey.toBase58(),
        messages: serializedMessages.map((m, index) => ({
          serialized: m.toString("base64"),
          message: messages[index],
          signature: Buffer.from(
            sign.detached(Uint8Array.from(m), this.oracle.secretKey)
          ).toString("base64"),
        })),
      };
      reply.status(200).send(resp);
    } catch (err) {
      console.error(err);
      reply.status(500).send({
        message: "Request failed",
      });
    }
  }

  /**
   * Returns the on-chain task when this request comes from it. Otherwise it replies with the
   * reason and returns undefined.
   */
  private async verifyTask(
    reply: FastifyReply,
    task: PublicKey,
    taskQueue: PublicKey,
    taskQueuedAt: BN,
    expectedPathAndQuery: string
  ) {
    const check = await verifyRemoteTask(this.tuktukProgram, {
      task,
      taskQueue,
      taskQueuedAt,
      allowedQueues: this.taskQueues,
      expectedSigner: this.oracle.publicKey,
      expectedPathAndQuery,
      // An empty list refuses every task, so a server that has not started signs none.
      allowedOrigins: this.urlOrigins ?? [],
    });
    if (!check.ok) {
      // A 503 asks the crank turner to retry a task that is not on chain yet. It is normal.
      if (check.status !== 503) {
        console.warn("Refused tuktuk task", {
          status: check.status,
          reason: check.reason,
          task: task.toBase58(),
          path: reply.request.url,
        });
      }
      reply.status(check.status).send({
        message: check.reason,
      });
      return;
    }
    return check.task;
  }

  private async tuktukAssetHandler(
    request: FastifyRequest<{
      Params: { assetId: string };
      Body: { task_queue: string; task: string; task_queued_at: number };
    }>,
    reply: FastifyReply
  ) {
    const assetId = parsePublicKey(request.params.assetId);
    if (!assetId) {
      reply.status(400).send({
        message: "Invalid assetId",
      });
      return;
    }
    const parsedTask = parseTask(request.body);
    if (!parsedTask) {
      reply.status(400).send({
        message: "Invalid task",
      });
      return;
    }
    const { taskQueue, task, taskQueuedAt } = parsedTask;
    try {
      const verified = await this.verifyTask(
        reply,
        task,
        taskQueue,
        taskQueuedAt,
        `/v1/tuktuk/asset/${assetId.toBase58()}`
      );
      if (!verified) return;
      const asset = await this.getAssetFn(
        process.env.ASSET_API_URL ||
          this.ldProgram.provider.connection.rpcEndpoint,
        assetId
      );
      if (!asset) {
        reply.status(404).send({
          message: "Asset not found",
        });
        return;
      }
      // An asset can name a key to asset as an unverified creator or in its
      // metadata uri. Sign only for an asset from the entity manager that its
      // key to asset names as its own asset.
      const [entityCreator] = asset.creators;
      if (
        !entityCreator?.verified ||
        !entityCreator.address.equals(entityCreatorKey(this.dao)[0])
      ) {
        reply.status(400).send({
          message: "Asset is not from this DAO's entity creator",
        });
        return;
      }
      // Many hotspot assets have no key to asset creator. Their metadata uri
      // names the entity key. Some have an unverified one.
      const keyToAssetK = keyToAssetForAsset(asset, this.dao);
      const keyToAsset = await this.db.getKeyToAsset(keyToAssetK, this.dao);
      if (!keyToAsset) {
        reply.status(404).send({
          message: "Key to asset not found",
        });
        return;
      }
      if (
        !keyToAssetKey(this.dao, keyToAsset.entityKey)[0].equals(keyToAssetK)
      ) {
        reply.status(400).send({
          message: "Key to asset is not from this DAO",
        });
        return;
      }
      if (keyToAsset.asset !== request.params.assetId) {
        reply.status(400).send({
          message: "Asset is not the asset of its key to asset",
        });
        return;
      }

      return this.handleKta(
        reply,
        asset,
        keyToAsset,
        verified.taskQueue,
        task,
        taskQueuedAt
      );
    } catch (err) {
      console.error(err);
      reply.status(500).send({
        message: "Request failed",
      });
    }
  }

  private async handleKta(
    reply: FastifyReply,
    asset: Asset,
    keyToAsset: KeyToAssetRecord,
    taskQueue: PublicKey,
    task: PublicKey,
    taskQueuedAt: BN
  ) {
    // `asset` must be the key to asset's own asset. Its owner's claim payer pays for the claim.
    const [wallet, bump] = customSignerKey(taskQueue, [
      Buffer.from("claim_payer"),
      asset!.ownership.owner.toBuffer(),
    ]);
    const bumpBuffer = Buffer.alloc(1);
    bumpBuffer.writeUint8(bump);
    const recipient = recipientKey(
      this.lazyDistributor,
      new PublicKey(keyToAsset.asset!)
    )[0];
    let recipientAcc =
      await this.ldProgram.account.recipientV0.fetchNullable(recipient);
    const balance =
      (await this.ldProgram.provider.connection.getAccountInfo(wallet))
        ?.lamports || 0;

    const owner = asset!.ownership.owner;
    const destination =
      recipientAcc && !recipientAcc.destination.equals(PublicKey.default)
        ? recipientAcc.destination
        : undefined;
    // The wallet pays to create a rewards account only for the owner, never
    // for a destination the owner set to another account.
    const foreignDestination = !!destination && !destination.equals(owner);
    const ata = getAssociatedTokenAddressSync(DNT, destination ?? owner, true);
    const ataExists = tokenAccountExists(
      await this.ldProgram.provider.connection.getAccountInfo(ata)
    );
    const ownerAtaMissing = !ataExists && !foreignDestination;
    const [walletMinRent, recipientRent, ataRent] = await Promise.all([
      this.minRent(0),
      recipientAcc
        ? 0
        : this.getOracleCount().then((n) => this.minRent(recipientSpace(n))),
      ownerAtaMissing ? this.minRent(ACCOUNT_SIZE) : 0,
    ]);
    const neededBalance =
      (ownerAtaMissing || !recipientAcc ? walletMinRent : 0) +
      recipientRent +
      ataRent;

    const instructions: TransactionInstruction[] = [];
    if (balance < neededBalance) {
      instructions.push(
        createMemoInstruction(
          "Couldn't claim rewards due to insufficient balance",
          [wallet]
        )
      );
      // @ts-ignore (we can remove this after a package publish)
    } else if (asset?.burnt) {
      instructions.push(
        createMemoInstruction("Couldn't claim rewards due to burnt hotspot", [
          wallet,
        ])
      );
    } else if (foreignDestination && !ataExists) {
      instructions.push(
        createMemoInstruction(DESTINATION_ACCOUNT_MISSING_MEMO, [wallet])
      );
    } else {
      let distributeIx;
      if (destination) {
        distributeIx = await this.ldProgram.methods
          .distributeCustomDestinationV0()
          .accountsPartial({
            common: {
              payer: wallet,
              recipient: recipient,
              lazyDistributor: this.lazyDistributor,
              rewardsMint: DNT,
              owner: destination,
              destinationAccount: getAssociatedTokenAddressSync(
                DNT,
                destination,
                true
              ),
            },
          })
          .instruction();
      } else if (asset?.compression.compressed) {
        distributeIx = await (
          await distributeCompressionRewards({
            program: this.ldProgram,
            assetId: new PublicKey(keyToAsset.asset!),
            lazyDistributor: this.lazyDistributor,
            rewardsMint: DNT,
            payer: wallet,
          })
        ).instruction();
      } else {
        distributeIx = await this.ldProgram.methods
          .distributeRewardsV0()
          .accountsPartial({
            common: {
              payer: wallet,
              recipient: recipient,
              lazyDistributor: this.lazyDistributor,
              rewardsMint: DNT,
              owner: asset!.ownership.owner,
              destinationAccount: getAssociatedTokenAddressSync(
                DNT,
                asset!.ownership.owner,
                true
              ),
            },
            recipientMintAccount: getAssociatedTokenAddressSync(
              new PublicKey(keyToAsset.asset!),
              asset!.ownership.owner,
              true
            ),
          })
          .instruction();
      }

      const entityKey = keyToAsset.encodedEntityKey;
      if (!entityKey) {
        reply.status(404).send({
          message: "Entity key not found",
        });
        return;
      }

      if (!recipientAcc) {
        if (asset?.compression.compressed) {
          instructions.push(
            await (
              await initializeCompressionRecipient({
                program: this.ldProgram,
                assetId: new PublicKey(keyToAsset.asset!),
                lazyDistributor: this.lazyDistributor,
                owner: wallet,
                // Temporarily set oracle as the payer to subsidize new HNT wallets.
                payer: wallet,
              })
            ).instruction()
          );
        } else {
          instructions.push(
            await this.ldProgram.methods
              .initializeRecipientV0()
              .accountsPartial({
                recipient: recipient,
                lazyDistributor: this.lazyDistributor,
                payer: wallet,
                mint: new PublicKey(keyToAsset.asset!),
              })
              .instruction()
          );
        }
      }

      instructions.push(
        await this.roProgram.methods
          .setCurrentRewardsWrapperV2({
            currentRewards: new BN(
              await this.db.getCurrentRewardsByEntity(entityKey)
            ),
            oracleIndex: process.env.ORACLE_INDEX
              ? parseInt(process.env.ORACLE_INDEX)
              : 0,
          })
          .accountsPartial({
            lazyDistributor: this.lazyDistributor,
            recipient,
            payer: wallet,
            keyToAsset: new PublicKey(keyToAsset.address!),
          })
          // The lazy distributor binds the oracle signature to the running tuktuk task.
          .remainingAccounts([
            { pubkey: task, isSigner: false, isWritable: false },
          ])
          .instruction()
      );

      instructions.push(distributeIx);
    }

    const { transaction, remainingAccounts } = await compileTransaction(
      instructions,
      [
        [
          Buffer.from("claim_payer"),
          asset!.ownership.owner.toBuffer(),
          bumpBuffer,
        ],
      ]
    );
    const remoteTx = new RemoteTaskTransactionV0({
      task,
      taskQueuedAt,
      transaction: {
        ...transaction,
        accounts: remainingAccounts.map((acc) => acc.pubkey),
      },
    });
    const serialized = await RemoteTaskTransactionV0.serialize(
      this.tuktukProgram.coder.accounts,
      remoteTx
    );
    const resp = {
      transaction: serialized.toString("base64"),
      signature: Buffer.from(
        sign.detached(Uint8Array.from(serialized), this.oracle.secretKey)
      ).toString("base64"),
      remaining_accounts: remainingAccounts.map((acc) => ({
        pubkey: acc.pubkey.toBase58(),
        is_signer: acc.isSigner,
        is_writable: acc.isWritable,
      })),
    };
    reply.status(200).send(resp);
  }

  private async tuktukKtaHandler(
    request: FastifyRequest<{
      Params: { keyToAssetKey: string };
      Body: { task_queue: string; task: string; task_queued_at: number };
    }>,
    reply: FastifyReply
  ) {
    const keyToAssetK = parsePublicKey(request.params.keyToAssetKey);
    if (!keyToAssetK) {
      reply.status(400).send({
        message: "Invalid keyToAssetKey",
      });
      return;
    }
    const parsedTask = parseTask(request.body);
    if (!parsedTask) {
      reply.status(400).send({
        message: "Invalid task",
      });
      return;
    }
    const { taskQueue, task, taskQueuedAt } = parsedTask;
    try {
      const verified = await this.verifyTask(
        reply,
        task,
        taskQueue,
        taskQueuedAt,
        `/v1/tuktuk/kta/${keyToAssetK.toBase58()}`
      );
      if (!verified) return;
      const keyToAsset = await this.db.getKeyToAsset(keyToAssetK, this.dao);
      if (!keyToAsset) {
        reply.status(404).send({
          message: "Key to asset not found",
        });
        return;
      }
      const asset = await this.getAssetFn(
        process.env.ASSET_API_URL ||
          this.ldProgram.provider.connection.rpcEndpoint,
        new PublicKey(keyToAsset.asset!)
      );
      if (!asset) {
        reply.status(404).send({
          message: "Asset not found",
        });
        return;
      }
      return this.handleKta(
        reply,
        asset,
        keyToAsset,
        verified.taskQueue,
        task,
        taskQueuedAt
      );
    } catch (err) {
      console.error(err);
      reply.status(500).send({
        message: "Request failed",
      });
    }
  }

  /**
   * True when the rewards of this entity go to a destination that is not its owner and that has
   * no rewards account. A claim for such an entity signs only a memo.
   */
  private async destinationAccountMissing(
    keyToAssetK: PublicKey
  ): Promise<boolean> {
    const keyToAsset = await this.db.getKeyToAsset(keyToAssetK, this.dao);
    if (!keyToAsset) return false;
    const assetId = new PublicKey(keyToAsset.asset!);
    const recipientAcc = await this.ldProgram.account.recipientV0.fetchNullable(
      recipientKey(this.lazyDistributor, assetId)[0]
    );
    if (!recipientAcc || recipientAcc.destination.equals(PublicKey.default)) {
      return false;
    }
    const { connection } = this.ldProgram.provider;
    const ata = getAssociatedTokenAddressSync(
      DNT,
      recipientAcc.destination,
      true
    );
    if (tokenAccountExists(await connection.getAccountInfo(ata))) return false;
    const asset = await this.getAssetFn(
      process.env.ASSET_API_URL || connection.rpcEndpoint,
      assetId
    );
    return !!asset && !recipientAcc.destination.equals(asset.ownership.owner);
  }

  private async handleTuktukWalletOrDestination(
    wallet: string,
    entities: Pick<RewardableEntity, "keyToAsset">[],
    nextBatchNumber: number,
    taskQueue: PublicKey,
    task: PublicKey,
    taskQueuedAt: BN
  ): Promise<{
    transaction: string;
    signature: string;
    remaining_accounts: Array<{
      pubkey: string;
      is_signer: boolean;
      is_writable: boolean;
    }>;
  }> {
    const [customSignerWallet, bump] = customSignerKey(taskQueue, [
      Buffer.from("claim_payer"),
      new PublicKey(wallet).toBuffer(),
    ]);
    const bumpBuffer = Buffer.alloc(1);
    bumpBuffer.writeUint8(bump);

    const taskQueueAcc =
      await this.tuktukProgram.account.taskQueueV0.fetch(taskQueue);
    const balance =
      (
        await this.ldProgram.provider.connection.getAccountInfo(
          customSignerWallet
        )
      )?.lamports || 0;
    // An entity that gets only a memo gets no task of its own, so it costs no crank fee.
    const memoOnly = await Promise.all(
      entities.map((entity) =>
        this.destinationAccountMissing(entity.keyToAsset)
      )
    );
    const payingEntities = entities.filter((_, i) => !memoOnly[i]);
    const fees =
      taskQueueAcc.minCrankReward.toNumber() * (payingEntities.length + 1);
    const walletMinRent = await this.minRent(0);
    const neededBalance = walletMinRent + fees;
    const instructions: TransactionInstruction[] = [];
    if (entities.length === 0) {
      instructions.push(
        createMemoInstruction("Finished claiming rewards", [customSignerWallet])
      );
    } else if (balance < neededBalance) {
      instructions.push(
        createMemoInstruction(
          "Finished claiming rewards due to insufficient balance",
          [customSignerWallet]
        )
      );
    } else {
      instructions.push(
        SystemProgram.transfer({
          fromPubkey: customSignerWallet,
          toPubkey: task,
          lamports: fees,
        })
      );
      for (const entity of payingEntities) {
        instructions.push(
          // @ts-ignore (we can remove this after a package publish)
          await this.hplCronsProgram.methods
            .requeueEntityClaimV1()
            .accounts({
              keyToAsset: entity.keyToAsset,
              wallet: new PublicKey(wallet),
            })
            .instruction()
        );
      }
      if (payingEntities.length < entities.length) {
        instructions.push(
          createMemoInstruction(DESTINATION_ACCOUNT_MISSING_MEMO, [
            customSignerWallet,
          ])
        );
      }

      instructions.push(
        await this.hplCronsProgram.methods
          .requeueWalletClaimV0({
            batchNumber: nextBatchNumber,
          })
          .accounts({
            wallet: new PublicKey(wallet),
          })
          .instruction()
      );
    }

    const { transaction, remainingAccounts } = await compileTransaction(
      instructions,
      [
        [
          Buffer.from("claim_payer"),
          new PublicKey(wallet).toBuffer(),
          bumpBuffer,
        ],
      ]
    );
    const remoteTx = new RemoteTaskTransactionV0({
      task,
      taskQueuedAt,
      transaction: {
        ...transaction,
        accounts: remainingAccounts.map((acc) => acc.pubkey),
      },
    });
    const serialized = await RemoteTaskTransactionV0.serialize(
      this.tuktukProgram.coder.accounts,
      remoteTx
    );
    return {
      transaction: serialized.toString("base64"),
      signature: Buffer.from(
        sign.detached(Uint8Array.from(serialized), this.oracle.secretKey)
      ).toString("base64"),
      remaining_accounts: remainingAccounts.map((acc) => ({
        pubkey: acc.pubkey.toBase58(),
        is_signer: acc.isSigner,
        is_writable: acc.isWritable,
      })),
    };
  }

  private async tuktukWalletHandler(
    request: FastifyRequest<{
      Params: { wallet: string };
      Querystring: { batchNumber?: number };
      Body: { task_queue: string; task: string; task_queued_at: number };
    }>,
    reply: FastifyReply
  ) {
    const wallet = request.params.wallet;
    if (!parsePublicKey(wallet)) {
      reply.status(400).send({
        message: "Invalid wallet",
      });
      return;
    }
    const batch = parseBatch(request.query.batchNumber);
    if (!batch) {
      reply.status(400).send({
        message: "Invalid batchNumber",
      });
      return;
    }
    const parsedTask = parseTask(request.body);
    if (!parsedTask) {
      reply.status(400).send({
        message: "Invalid task",
      });
      return;
    }
    const { taskQueue, task, taskQueuedAt } = parsedTask;
    try {
      const verified = await this.verifyTask(
        reply,
        task,
        taskQueue,
        taskQueuedAt,
        `/v1/tuktuk/wallet/${wallet}${batch.query}`
      );
      if (!verified) return;
      const { entities, nextBatchNumber } = await this.db.getRewardableEntities(
        new PublicKey(wallet),
        MAX_CLAIMS_PER_TX,
        batch.number,
        // Only the first batch starts a claim job.
        batch.number === 0
      );
      const resp = await this.handleTuktukWalletOrDestination(
        wallet,
        entities,
        nextBatchNumber,
        verified.taskQueue,
        task,
        taskQueuedAt
      );
      reply.status(200).send(resp);
    } catch (err) {
      console.error(err);
      reply.status(500).send({
        message: "Request failed",
      });
    }
  }

  private async tuktukDestinationHandler(
    request: FastifyRequest<{
      Params: { wallet: string };
      Querystring: { batchNumber?: number };
      Body: { task_queue: string; task: string; task_queued_at: number };
    }>,
    reply: FastifyReply
  ) {
    const wallet = request.params.wallet;
    if (!parsePublicKey(wallet)) {
      reply.status(400).send({
        message: "Invalid wallet",
      });
      return;
    }
    const batch = parseBatch(request.query.batchNumber);
    if (!batch) {
      reply.status(400).send({
        message: "Invalid batchNumber",
      });
      return;
    }
    const parsedTask = parseTask(request.body);
    if (!parsedTask) {
      reply.status(400).send({
        message: "Invalid task",
      });
      return;
    }
    const { taskQueue, task, taskQueuedAt } = parsedTask;
    try {
      const verified = await this.verifyTask(
        reply,
        task,
        taskQueue,
        taskQueuedAt,
        `/v1/tuktuk/destination/${wallet}${batch.query}`
      );
      if (!verified) return;
      const { entities, nextBatchNumber } =
        await this.db.getRewardableEntitiesByDestination(
          new PublicKey(wallet),
          MAX_CLAIMS_PER_TX,
          batch.number,
          // Only the first batch starts a claim job.
          batch.number === 0
        );
      const resp = await this.handleTuktukWalletOrDestination(
        wallet,
        entities,
        nextBatchNumber,
        verified.taskQueue,
        task,
        taskQueuedAt
      );
      reply.status(200).send(resp);
    } catch (err) {
      console.error(err);
      reply.status(500).send({
        message: "Request failed",
      });
    }
  }

  private async signBulkTransactionsHandler(
    req: FastifyRequest<{ Body: { transactions: number[][] } }>,
    res: FastifyReply
  ) {
    if (!req.body.transactions) {
      res.status(400).send({ error: "No transactions field" });
      return;
    }

    let _this = this;
    const results = await Promise.all(
      req.body.transactions.map(async (txData) => {
        try {
          return await _this.signTransaction(txData);
        } catch (err: any) {
          console.error(err);
          return { success: false, message: err.message } as any;
        }
      })
    );

    const errIdx = results.findIndex((x) => !x.success);
    if (errIdx > -1) {
      res.status(400).send({
        error: results[errIdx].message
          ? `${results[errIdx].message}\n\nTransaction index: ${errIdx}`
          : `Error signing transaction index: ${errIdx}`,
      });
      return;
    }

    res.send({
      success: true,
      transactions: results.map((x) => x.transaction),
    });
  }

  private async signTransactionHandler(
    req: FastifyRequest<{ Body: { transaction: { data: number[] } } }>,
    res: FastifyReply
  ) {
    if (!req.body.transaction) {
      res.status(400).send({ error: "No transaction field" });
      return;
    }

    const result = await this.signTransaction(req.body.transaction.data);

    if (!result.success) {
      res
        .status(400)
        .send({ error: result.message || "Error signing transaction" });
      return;
    }

    res.send({ success: true, transaction: result.transaction });
  }
}

(async function () {
  if (process.argv.length > 2 && process.argv[2] == "serve") {
    // driver code for running server
    setProvider(AnchorProvider.env());
    const provider = getProvider() as AnchorProvider;
    const oracleKeypair = Keypair.fromSecretKey(
      new Uint8Array(
        JSON.parse(
          fs
            .readFileSync(
              (process.env.ORACLE_KEYPAIR_PATH || process.env.ANCHOR_WALLET)!
            )
            .toString()
        )
      )
    );
    const tuktukProgram = await initTuktuk(provider);
    const ldProgram = await initLazy(provider);
    const roProgram = await initRewards(provider);
    const hemProgram = await initHeliumEntityManager(provider);
    const hplCronsProgram = await initHplCrons(provider);

    Reward.sync();

    const LAZY_DISTRIBUTOR = lazyDistributorKey(DNT)[0];
    const server = new OracleServer(
      tuktukProgram,
      ldProgram,
      roProgram,
      hemProgram,
      hplCronsProgram,
      oracleKeypair,
      new PgDatabase(hemProgram, ldProgram, LAZY_DISTRIBUTOR),
      LAZY_DISTRIBUTOR
    );
    // For performance
    new AccountFetchCache({
      connection: provider.connection,
      commitment: "finalized",
      extendConnection: true,
    });
    server.start();
  }
})();
