import { Server } from "http";
import {
  dataOnlyConfigKey,
  init,
  PROGRAM_ID,
} from "@helium/helium-entity-manager-sdk";
import { daoKey } from "@helium/helium-sub-daos-sdk";
import { helium } from "@helium/proto";
import { HNT_MINT, useBackwardsCompatibleIdl } from "@helium/spl-utils";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import { call, ORPCError } from "@orpc/server";
import axios from "axios";
import BN from "bn.js";
import { expect } from "chai";
import { after, afterEach, before, describe, it } from "mocha";
import { forgetServerModules } from "../e2e/helpers/server";
import { startStubRpc, withContext } from "./helpers/stub-rpc";

/**
 * Type-only, so naming the handler here does not import it: the module reads a
 * validated env at load, which only exists once `before` has set one up.
 */
type IssueModule =
  typeof import("../../src/server/api/routers/hotspots/procedures/issueDataOnlyHotspot");

const WALLET = new PublicKey("GZairnxHiWXk73YhsEtkGU2XnfGw3QcUsjJr8VW2R172");
const OTHER_WALLET = new PublicKey(
  "8Ta7Q1zP1cTNyKLLcCG6ehAA5H6Pjq4hLpwjDNDkKTGF"
);
const VERIFIER_URL = "https://verifier.test";

/** A Helium binary key: the mainnet Ed25519 tag byte, then the 32 key bytes. */
const heliumKey = (key: PublicKey) => Buffer.from([1, ...key.toBytes()]);

const GATEWAY = heliumKey(Keypair.generate().publicKey);

/** The accounts the stub serves, by address. */
const accounts = new Map<string, { data: Buffer; owner: PublicKey }>();

const rpcResult = (method: string, params: any[]): unknown => {
  switch (method) {
    case "getLatestBlockhash":
      return withContext({
        blockhash: "11111111111111111111111111111111",
        lastValidBlockHeight: 1000,
      });
    case "getAccountInfo": {
      const account = accounts.get(params[0]);
      return withContext(
        account
          ? {
              data: [account.data.toString("base64"), "base64"],
              executable: false,
              lamports: 1_000_000_000,
              owner: account.owner.toBase58(),
              rentEpoch: 0,
              space: account.data.length,
            }
          : null
      );
    }
    default:
      return undefined;
  }
};

/** The request for an add gateway that names `owner`, signed by the gateway. */
const request = (owner: Buffer | null) => ({
  walletAddress: WALLET.toBase58(),
  addGatewayTxn: Buffer.from(
    helium.blockchain_txn
      .encode({
        addGateway: {
          owner,
          gateway: GATEWAY,
          gatewaySignature: Buffer.alloc(64, 7),
        },
      })
      .finish()
  ).toString("base64"),
});

describe("POST /data-only/issue add gateway owner", () => {
  let server: Server;
  let issueDataOnlyHotspot: IssueModule["issueDataOnlyHotspot"];
  const post = axios.post;
  /** The url of every request the verifier got. */
  let verifierRequests: string[];

  const refusal = async (owner: Buffer | null) => {
    const error = await call(issueDataOnlyHotspot, request(owner)).catch(
      (e) => e
    );
    expect(error).to.be.instanceOf(ORPCError);
    return error as ORPCError<string, unknown>;
  };

  before(async () => {
    process.env.PG_USER = "test";
    process.env.PG_NAME = "test";
    process.env.PG_HOST = "localhost";
    process.env.PG_PORT = "5432";
    process.env.JUPITER_API_KEY = "test";
    process.env.NO_PG = "true";
    process.env.ECC_VERIFIER_URL = VERIFIER_URL;
    const stub = await startStubRpc(rpcResult);
    server = stub.server;
    process.env.SOLANA_RPC_URL = stub.url;

    // The issue instruction reads its collection and tree from this account.
    const dao = daoKey(HNT_MINT)[0];
    const hem = await init(
      { connection: new Connection(stub.url) } as any,
      PROGRAM_ID,
      useBackwardsCompatibleIdl(PROGRAM_ID, null)
    );
    accounts.set(dataOnlyConfigKey(dao)[0].toBase58(), {
      data: await hem.coder.accounts.encode("dataOnlyConfigV0", {
        authority: PublicKey.default,
        bumpSeed: 255,
        collection: Keypair.generate().publicKey,
        merkleTree: Keypair.generate().publicKey,
        collectionBumpSeed: 255,
        dao,
        newTreeDepth: 20,
        newTreeBufferSize: 64,
        newTreeSpace: new BN(1000),
        newTreeFeeLamports: new BN(1),
      }),
      owner: PROGRAM_ID,
    });

    // The env and the connection are cached per module load, so drop any
    // copy another file loaded against its own stub.
    forgetServerModules();
    ({ issueDataOnlyHotspot } =
      await import("../../src/server/api/routers/hotspots/procedures/issueDataOnlyHotspot"));
  });

  beforeEach(() => {
    verifierRequests = [];
    // The verifier answers no request here: reaching it is what a case shows.
    axios.post = (async (url: string) => {
      verifierRequests.push(url);
      throw new Error("verifier stub");
    }) as typeof axios.post;
  });

  afterEach(() => {
    axios.post = post;
  });

  after(() => {
    forgetServerModules();
    server?.closeAllConnections?.();
    server?.close();
  });

  it("sends the issue to the verifier when the owner is the wallet", async () => {
    const error = await refusal(heliumKey(WALLET));

    expect(verifierRequests).to.deep.eq([`${VERIFIER_URL}/verify`]);
    expect(error.message).to.eq(
      "ECC verifier could not co-sign the issue transaction"
    );
  });

  it("refuses an add gateway whose owner is another wallet", async () => {
    const error = await refusal(heliumKey(OTHER_WALLET));

    expect(error.code).to.eq("BAD_REQUEST");
    expect(error.message).to.include("Add-gateway owner does not match wallet");
    expect(verifierRequests).to.deep.eq([]);
  });

  it("refuses an add gateway that names no owner", async () => {
    const error = await refusal(null);

    expect(error.code).to.eq("BAD_REQUEST");
    expect(error.message).to.eq("Add-gateway transaction is missing the owner");
    expect(verifierRequests).to.deep.eq([]);
  });

  it("refuses an add gateway whose owner is not a Helium key", async () => {
    // 0xff is no net and key type the address format knows.
    const error = await refusal(Buffer.from([0xff, ...WALLET.toBytes()]));

    expect(error.code).to.eq("BAD_REQUEST");
    expect(error.message).to.eq("Invalid add-gateway owner");
    expect(verifierRequests).to.deep.eq([]);
  });
});
