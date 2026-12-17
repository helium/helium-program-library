import { createServer } from "http";
import type { AddressInfo } from "net";
import {
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  sendAndConfirmTransaction,
  SystemProgram,
  Transaction,
  VersionedTransaction,
} from "@solana/web3.js";
import {
  createAssociatedTokenAccountIdempotent,
  createInitializeMintInstruction,
  createInitializeTransferFeeConfigInstruction,
  createMint,
  createSyncNativeInstruction,
  ExtensionType,
  getAccount,
  getAssociatedTokenAddressSync,
  getMintLen,
  getTransferFeeAmount,
  mintTo,
  NATIVE_MINT,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  transferChecked,
} from "@solana/spl-token";
import { AnchorProvider } from "@anchor-lang/core";
import { init as initWelcomePack } from "@helium/welcome-pack-sdk";
import {
  cronJobKey,
  cronJobNameMappingKey,
  PROGRAM_ID as CRON_PROGRAM_ID,
} from "@helium/cron-sdk";
import {
  entityCronAuthorityKey,
  PROGRAM_ID as HPL_CRONS_PROGRAM_ID,
} from "@helium/hpl-crons-sdk";
import { PROGRAM_ID as LAZY_DISTRIBUTOR_PROGRAM_ID } from "@helium/lazy-distributor-sdk";
import {
  createDelegateInstruction,
  delegateInstructionDiscriminator,
  PROGRAM_ID as BUBBLEGUM_PROGRAM_ID,
  transferInstructionDiscriminator,
} from "@metaplex-foundation/mpl-bubblegum";
import {
  SPL_ACCOUNT_COMPRESSION_PROGRAM_ID,
  SPL_NOOP_PROGRAM_ID,
} from "@solana/spl-account-compression";
import { positionKey } from "@helium/voter-stake-registry-sdk";
import { delegatedPositionKey } from "@helium/helium-sub-daos-sdk";
import { MOBILE_MINT, proofArgsAndAccounts } from "@helium/spl-utils";
import { expect } from "chai";
import { after, before, describe, it } from "mocha";
import { applyMinimalServerEnv } from "./helpers/env";
import { ensureServer, rpcUrl, stopServer } from "./helpers/server";
import {
  ensureSurfpool,
  getSurfpoolRpcUrl,
  setSurfnetAccount,
  stopSurfpool,
} from "./helpers/surfpool";
import {
  ensureFunds,
  ensureTokenBalance,
  loadKeypairFromEnv,
  setTokenAccount,
} from "./helpers/wallet";
import { TOKEN_MINTS } from "../../src/lib/constants/tokens";
import { ENTITY_CLAIM_CRON_NAME } from "../../src/lib/utils/automation-helpers";
import { MPL_CORE_PROGRAM_ID } from "../../src/server/api/routers/migration/procedures/helpers/core-asset-transfer";
import { createORPCClient, createSafeClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import type { appRouter } from "@/server/api";
import type { RouterClient } from "@orpc/server";
import { ORPCError } from "@orpc/server";
import {
  TEST_HOTSPOT_ENTITY_KEY,
  TEST_HOTSPOT_ASSET_ID,
  TEST_HOTSPOT_2_ENTITY_KEY,
  TEST_HOTSPOT_2_ASSET_ID,
  HNT_LAZY_DISTRIBUTOR_ADDRESS,
  TEST_PROXY_ADDRESS,
} from "./helpers/constants";
import { ensureNoContract } from "./helpers/reward-contract";
import {
  createAndFundPosition,
  ensureSubDaoEpochsCurrent,
  getPrograms,
  getSeasonBoundedProxyExpirationTime,
} from "./helpers/governance";
import {
  sendAndConfirmInstructions,
  signAndSubmitTransactionData,
} from "./helpers/tx";
import type { TestCtx } from "./helpers/context";
import fs from "fs";
import os from "os";
import path from "path";

/**
 * A pass-through DAS endpoint that can name another leaf delegate for an asset.
 * The API server reads the leaf delegate from DAS only, and DAS reports
 * mainnet, so a leaf that a test changes on surfpool gets its delegate here.
 */
const startDasProxy = async (upstream: string) => {
  const leafDelegates = new Map<string, string>();
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", async () => {
      try {
        const answer = await fetch(upstream, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body,
        });
        const request = JSON.parse(body);
        const delegate =
          request.method === "getAsset"
            ? leafDelegates.get(request.params.id)
            : undefined;
        res.writeHead(answer.status, { "content-type": "application/json" });
        if (!delegate) {
          res.end(await answer.text());
          return;
        }
        const { result, ...rest } = await answer.json();
        res.end(
          JSON.stringify({
            ...rest,
            result: {
              ...result,
              ownership: { ...result.ownership, delegated: true, delegate },
            },
          })
        );
      } catch (err) {
        res.writeHead(502, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: String(err) }));
      }
    });
  });

  await new Promise<void>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve())
  );
  const { port } = server.address() as AddressInfo;

  return { leafDelegates, server, upstream, url: `http://127.0.0.1:${port}` };
};

describe("migration", () => {
  let payer: Keypair;
  let feePayer: Keypair;
  let destination: Keypair;
  let connection: Connection;
  let client: RouterClient<typeof appRouter>;
  let safeClient: ReturnType<
    typeof createSafeClient<RouterClient<typeof appRouter>>
  >;
  let ctx: TestCtx;
  let das: Awaited<ReturnType<typeof startDasProxy>>;
  // Captured by the delegated/proxied-position test for the dust-attack test:
  // an existing account owned by the VSR program (the HNT registrar).
  let vsrRegistrar: PublicKey | undefined;

  // The program of each top-level instruction, in order. A program id is
  // always a static key, so no lookup table is read.
  const programOrder = (serializedTransaction: string): string[] => {
    const { message } = VersionedTransaction.deserialize(
      Buffer.from(serializedTransaction, "base64")
    );
    return message.compiledInstructions.map((ix) =>
      message.staticAccountKeys[ix.programIdIndex].toBase58()
    );
  };

  before(async () => {
    applyMinimalServerEnv();
    payer = loadKeypairFromEnv();
    destination = Keypair.generate();

    // Disable rate limiting for the default tests; the rate-limit test opts in
    // per-call. Read lazily from process.env by the migrate handler.
    process.env.MIGRATION_RATE_LIMIT_PER_PAIR = "0";
    process.env.MIGRATION_RATE_LIMIT_PER_IP = "0";

    // Set Jito tip account fallback (Jito API not available in test env)
    process.env.JITO_TIP_ACCOUNT = destination.publicKey.toBase58();

    // Set up fee payer — must be set before ensureServer so the server's
    // env picks it up. It has to be a different key from `payer`: the route
    // rejects a source or destination equal to the fee payer, and `payer` is
    // the source wallet throughout this suite.
    feePayer = Keypair.generate();
    const keyPath = path.join(os.tmpdir(), "migration-test-fee-payer.json");
    fs.writeFileSync(keyPath, JSON.stringify(Array.from(feePayer.secretKey)));
    process.env.FEE_PAYER_WALLET_PATH = keyPath;

    // The server reads DAS through the proxy. Set before ensureServer too.
    if (!process.env.ASSET_ENDPOINT) {
      throw new Error(
        "ASSET_ENDPOINT is not set. You need to set it to a DAS capable mainnet endpoint."
      );
    }
    das = await startDasProxy(process.env.ASSET_ENDPOINT);
    process.env.ASSET_ENDPOINT = das.url;

    await ensureSurfpool();
    await ensureServer();
    connection = new Connection(getSurfpoolRpcUrl(), "confirmed");

    // Ensure payer and fee payer have funds
    await ensureFunds(payer.publicKey, 1 * LAMPORTS_PER_SOL);
    await ensureFunds(feePayer.publicKey, 1 * LAMPORTS_PER_SOL);

    // Ensure payer has USDC
    const usdcMint = new PublicKey(TOKEN_MINTS.USDC);
    await ensureTokenBalance(payer.publicKey, usdcMint, 10);

    // Create ORPC client
    const link = new RPCLink({
      url: rpcUrl(),
    });
    client = createORPCClient(link);
    safeClient = createSafeClient(client);

    // Minimal ctx for helper functions (ensureNoContract, etc.)
    ctx = { payer, connection, client, safeClient };
  });

  after(async () => {
    await stopServer();
    if (das) {
      // The later test files read the real endpoint.
      process.env.ASSET_ENDPOINT = das.upstream;
      das.server.closeAllConnections?.();
      das.server.close();
    }
    await stopSurfpool();
  });

  // Writes the recipient account only: the Merkle tree keeps its state.
  const setRewardsDestination = async (rewardsDestination: string) =>
    signAndSubmitTransactionData(
      connection,
      (
        await client.hotspots.updateRewardsDestination({
          walletAddress: payer.publicKey.toBase58(),
          hotspotPubkey: TEST_HOTSPOT_ENTITY_KEY,
          destination: rewardsDestination,
          lazyDistributors: [HNT_LAZY_DISTRIBUTOR_ADDRESS],
        })
      ).transactionData,
      payer
    );

  it("allows a wallet not on any allowlist to migrate", async () => {
    const randomWallet = Keypair.generate();

    // No allowlist, no password — migration is open. An empty request yields no
    // transactions but must not be rejected.
    const result = await client.migration.migrate({
      sourceWallet: randomWallet.publicKey.toBase58(),
      destinationWallet: destination.publicKey.toBase58(),
      hotspots: [],
      tokens: [],
    });

    expect(result.transactionData).to.not.be.undefined;
    expect(result.transactionData.transactions.length).to.equal(0);
  });

  it("migrates SOL to destination", async () => {
    const lamports = 10_000_000; // 0.01 SOL

    const beforeBalance = await connection.getBalance(destination.publicKey);

    const result = await client.migration.migrate({
      sourceWallet: payer.publicKey.toBase58(),
      destinationWallet: destination.publicKey.toBase58(),
      hotspots: [],
      tokens: [{ mint: TOKEN_MINTS.WSOL, amount: String(lamports) }],
    });

    expect(result.transactionData.transactions.length).to.be.greaterThan(0);
    expect(result.transactionData.parallel).to.equal(false);

    const txData = result.transactionData.transactions[0];
    expect(txData.metadata?.type).to.equal("migration");
    expect(txData.metadata?.signers).to.deep.include("source");

    // Sign and submit — fee payer already signed server-side
    await signAndSubmitTransactionData(
      connection,
      result.transactionData,
      payer
    );

    const afterBalance = await connection.getBalance(destination.publicKey);
    expect(afterBalance - beforeBalance).to.equal(lamports);
  });

  it("migrates SPL token (USDC) to destination", async () => {
    // Fresh destination: reusing the shared `destination` after an earlier test
    // migrated the payer's positions there leaves frozen position ATAs that a
    // rebuilt transferPositionV0 would trip over (the surfpool fork resurrects
    // the closed source ATAs from mainnet state on subsequent reads).
    const usdcDestination = Keypair.generate();
    const mintKey = new PublicKey(TOKEN_MINTS.USDC);
    const sourceAta = getAssociatedTokenAddressSync(
      mintKey,
      payer.publicKey,
      true
    );
    const sourceBalance = (await getAccount(connection, sourceAta)).amount;
    expect(Number(sourceBalance)).to.be.greaterThan(0);

    const destAta = getAssociatedTokenAddressSync(
      mintKey,
      usdcDestination.publicKey,
      true
    );
    let beforeDest = BigInt(0);
    try {
      beforeDest = (await getAccount(connection, destAta)).amount;
    } catch {
      // dest ATA may not exist yet
    }

    const result = await client.migration.migrate({
      sourceWallet: payer.publicKey.toBase58(),
      destinationWallet: usdcDestination.publicKey.toBase58(),
      hotspots: [],
      tokens: [{ mint: TOKEN_MINTS.USDC, amount: String(sourceBalance) }],
    });

    expect(result.transactionData.transactions.length).to.be.greaterThan(0);

    const txData = result.transactionData.transactions[0];
    expect(txData.metadata?.type).to.equal("migration");

    // Sign and submit
    await signAndSubmitTransactionData(
      connection,
      result.transactionData,
      payer
    );

    const afterDest = (await getAccount(connection, destAta)).amount;
    expect(Number(afterDest - beforeDest)).to.equal(Number(sourceBalance));
  });

  it("ignores a client-supplied amount (even 0) and migrates the full SPL balance", async () => {
    const fullRaw = 4_000_000; // 4 USDC (6 decimals)
    const usdcMint = new PublicKey(TOKEN_MINTS.USDC);
    // Fresh source AND destination: the payer's USDC ATA exists on mainnet, so
    // after the close instruction lands the surfpool fork resurrects it from
    // mainnet state on the next read, which breaks the closed-ATA assertion
    // below. A generated keypair has no mainnet ATA, so closed stays closed.
    const fullBalanceSource = Keypair.generate();
    const fullBalanceDestination = Keypair.generate();
    await ensureTokenBalance(fullBalanceSource.publicKey, usdcMint, 4);

    const destAta = getAssociatedTokenAddressSync(
      usdcMint,
      fullBalanceDestination.publicKey,
      true
    );
    let beforeDest = BigInt(0);
    try {
      beforeDest = (await getAccount(connection, destAta)).amount;
    } catch {
      // dest ATA may not exist yet
    }

    // Request 0 — the SPL amount is advisory, so the server must ignore it and
    // move the full on-chain balance rather than skipping the token.
    const result = await client.migration.migrate({
      sourceWallet: fullBalanceSource.publicKey.toBase58(),
      destinationWallet: fullBalanceDestination.publicKey.toBase58(),
      hotspots: [],
      tokens: [{ mint: TOKEN_MINTS.USDC, amount: "0" }],
    });

    await signAndSubmitTransactionData(
      connection,
      result.transactionData,
      fullBalanceSource
    );

    const afterDest = (await getAccount(connection, destAta)).amount;
    expect(Number(afterDest - beforeDest)).to.equal(fullRaw);

    // Source ATA is unconditionally closed (rent refunded to fee payer).
    const sourceAta = getAssociatedTokenAddressSync(
      usdcMint,
      fullBalanceSource.publicKey,
      true
    );
    let sourceClosed = false;
    try {
      await getAccount(connection, sourceAta);
    } catch {
      sourceClosed = true;
    }
    expect(sourceClosed).to.equal(true);
  });

  it("skips a frozen source token account without creating a dest ATA (DC leak fix)", async () => {
    const frozenSource = Keypair.generate();
    const usdcMint = new PublicKey(TOKEN_MINTS.USDC);

    // Freeze a funded token account to mimic DC tokens, which the data credits
    // program keeps frozen.
    await setTokenAccount(frozenSource.publicKey, usdcMint, {
      amount: 3_000_000,
      state: "frozen",
    });

    const result = await client.migration.migrate({
      sourceWallet: frozenSource.publicKey.toBase58(),
      destinationWallet: destination.publicKey.toBase58(),
      hotspots: [],
      tokens: [{ mint: TOKEN_MINTS.USDC, amount: "1000000" }],
    });

    // Frozen token is skipped entirely — no dest-ATA create means no unrefunded
    // rent charged to the fee payer, so there are no transactions at all.
    expect(result.transactionData.transactions.length).to.equal(0);
    expect(result.warnings).to.be.an("array");
    expect(result.warnings!.some((w) => w.includes("frozen"))).to.equal(true);
  });

  // A Token-2022 mint with 6 decimals and a 4% transfer fee. The payer is its
  // mint authority.
  const createTransferFeeMint = async (): Promise<PublicKey> => {
    const mint = Keypair.generate();
    const space = getMintLen([ExtensionType.TransferFeeConfig]);
    await sendAndConfirmTransaction(
      connection,
      new Transaction().add(
        SystemProgram.createAccount({
          fromPubkey: payer.publicKey,
          newAccountPubkey: mint.publicKey,
          space,
          lamports: await connection.getMinimumBalanceForRentExemption(space),
          programId: TOKEN_2022_PROGRAM_ID,
        }),
        createInitializeTransferFeeConfigInstruction(
          mint.publicKey,
          payer.publicKey,
          payer.publicKey,
          400,
          BigInt(1_000_000_000),
          TOKEN_2022_PROGRAM_ID
        ),
        createInitializeMintInstruction(
          mint.publicKey,
          6,
          payer.publicKey,
          null,
          TOKEN_2022_PROGRAM_ID
        )
      ),
      [payer, mint]
    );
    return mint.publicKey;
  };

  it("migrates a Token-2022 balance, less its transfer fee, and closes the source account", async () => {
    const feeSource = Keypair.generate();
    const feeDestination = Keypair.generate();
    const mint = await createTransferFeeMint();
    const sourceAta = await createAssociatedTokenAccountIdempotent(
      connection,
      payer,
      mint,
      feeSource.publicKey,
      undefined,
      TOKEN_2022_PROGRAM_ID
    );
    await mintTo(
      connection,
      payer,
      mint,
      sourceAta,
      payer,
      1_000_000,
      [],
      undefined,
      TOKEN_2022_PROGRAM_ID
    );

    const result = await client.migration.migrate({
      sourceWallet: feeSource.publicKey.toBase58(),
      destinationWallet: feeDestination.publicKey.toBase58(),
      hotspots: [],
      tokens: [{ mint: mint.toBase58(), amount: "0" }],
    });

    await signAndSubmitTransactionData(
      connection,
      result.transactionData,
      feeSource
    );

    // The mint keeps 4% of the 1,000,000 that the source sends.
    const received = await getAccount(
      connection,
      getAssociatedTokenAddressSync(
        mint,
        feeDestination.publicKey,
        true,
        TOKEN_2022_PROGRAM_ID
      ),
      undefined,
      TOKEN_2022_PROGRAM_ID
    );
    expect(received.amount).to.equal(BigInt(960_000));
    expect(await connection.getAccountInfo(sourceAta)).to.equal(null);
  });

  it("leaves a Token-2022 source account that holds withheld fees open, with a warning", async () => {
    const withheldSource = Keypair.generate();
    const withheldDestination = Keypair.generate();
    const mint = await createTransferFeeMint();
    const ataOf = (owner: PublicKey) =>
      createAssociatedTokenAccountIdempotent(
        connection,
        payer,
        mint,
        owner,
        undefined,
        TOKEN_2022_PROGRAM_ID
      );
    const payerAta = await ataOf(payer.publicKey);
    const sourceAta = await ataOf(withheldSource.publicKey);
    await mintTo(
      connection,
      payer,
      mint,
      payerAta,
      payer,
      1_000_000,
      [],
      undefined,
      TOKEN_2022_PROGRAM_ID
    );
    // A transfer into the source account: it gets 960,000 and the program
    // withholds the 40,000 fee in it.
    await transferChecked(
      connection,
      payer,
      payerAta,
      mint,
      sourceAta,
      payer,
      1_000_000,
      6,
      [],
      undefined,
      TOKEN_2022_PROGRAM_ID
    );

    const result = await client.migration.migrate({
      sourceWallet: withheldSource.publicKey.toBase58(),
      destinationWallet: withheldDestination.publicKey.toBase58(),
      hotspots: [],
      tokens: [{ mint: mint.toBase58(), amount: "0" }],
    });

    expect(
      result.warnings!.some((w) => w.includes("withheld transfer fees"))
    ).to.equal(true);

    await signAndSubmitTransactionData(
      connection,
      result.transactionData,
      withheldSource
    );

    // The mint keeps 4% of the 960,000 that the source sends.
    const received = await getAccount(
      connection,
      getAssociatedTokenAddressSync(
        mint,
        withheldDestination.publicKey,
        true,
        TOKEN_2022_PROGRAM_ID
      ),
      undefined,
      TOKEN_2022_PROGRAM_ID
    );
    expect(received.amount).to.equal(BigInt(921_600));
    const left = await getAccount(
      connection,
      sourceAta,
      undefined,
      TOKEN_2022_PROGRAM_ID
    );
    expect(left.amount).to.equal(BigInt(0));
    expect(getTransferFeeAmount(left)?.withheldAmount).to.equal(BigInt(40_000));
  });

  it("migrates an MPL Core asset to the destination", async () => {
    const assetSource = Keypair.generate();
    const assetDestination = Keypair.generate();
    const asset = Keypair.generate().publicKey;
    const text = (value: string) => {
      const length = Buffer.alloc(4);
      length.writeUInt32LE(Buffer.byteLength(value));
      return Buffer.concat([length, Buffer.from(value)]);
    };
    // An AssetV1 account as the program stores it, with no collection and no
    // plugin: key, owner, update authority (an address), name, uri, and no
    // sequence number.
    const data = Buffer.concat([
      Buffer.from([1]),
      assetSource.publicKey.toBuffer(),
      Buffer.from([1]),
      payer.publicKey.toBuffer(),
      text("Migration test asset"),
      text("https://example.com/asset.json"),
      Buffer.from([0]),
    ]);
    await setSurfnetAccount(asset, {
      data,
      owner: MPL_CORE_PROGRAM_ID,
      lamports: await connection.getMinimumBalanceForRentExemption(data.length),
    });

    const result = await client.migration.migrate({
      sourceWallet: assetSource.publicKey.toBase58(),
      destinationWallet: assetDestination.publicKey.toBase58(),
      hotspots: [],
      tokens: [],
      coreAssets: [asset.toBase58()],
    });

    expect(
      result.transactionData.transactions.length,
      (result.warnings ?? []).join("; ")
    ).to.equal(1);

    await signAndSubmitTransactionData(
      connection,
      result.transactionData,
      assetSource
    );

    const moved = await connection.getAccountInfo(asset);
    expect(new PublicKey(moved!.data.subarray(1, 33)).toBase58()).to.equal(
      assetDestination.publicKey.toBase58()
    );
  });

  it("unwraps the wrapped SOL of the source and moves it as SOL", async () => {
    const wrappedSource = Keypair.generate();
    const wrappedDestination = Keypair.generate();
    await ensureFunds(wrappedSource.publicKey, 0.1 * LAMPORTS_PER_SOL);
    const wrappedSolAta = await createAssociatedTokenAccountIdempotent(
      connection,
      payer,
      NATIVE_MINT,
      wrappedSource.publicKey
    );
    await sendAndConfirmInstructions(connection, payer, [
      SystemProgram.transfer({
        fromPubkey: payer.publicKey,
        toPubkey: wrappedSolAta,
        lamports: 5_000_000,
      }),
      createSyncNativeInstruction(wrappedSolAta),
    ]);
    const nativeLamports = await connection.getBalance(wrappedSource.publicKey);
    // The wrapped 5,000,000 lamports and the rent of the token account.
    const wrappedAccountLamports = await connection.getBalance(wrappedSolAta);
    expect(wrappedAccountLamports).to.be.greaterThan(5_000_000);

    const result = await client.migration.migrate({
      sourceWallet: wrappedSource.publicKey.toBase58(),
      destinationWallet: wrappedDestination.publicKey.toBase58(),
      hotspots: [],
      tokens: [{ mint: TOKEN_MINTS.WSOL, amount: String(nativeLamports) }],
    });

    await signAndSubmitTransactionData(
      connection,
      result.transactionData,
      wrappedSource
    );

    expect(await connection.getAccountInfo(wrappedSolAta)).to.equal(null);
    expect(await connection.getBalance(wrappedSource.publicKey)).to.equal(0);
    expect(await connection.getBalance(wrappedDestination.publicKey)).to.equal(
      nativeLamports + wrappedAccountLamports
    );
  });

  it("rate limits repeated migrations for the same wallet pair", async () => {
    const prev = process.env.MIGRATION_RATE_LIMIT_PER_PAIR;
    process.env.MIGRATION_RATE_LIMIT_PER_PAIR = "2";
    try {
      const src = Keypair.generate().publicKey.toBase58();
      const dst = Keypair.generate().publicKey.toBase58();
      const call = (source: string, dest: string) =>
        client.migration.migrate({
          sourceWallet: source,
          destinationWallet: dest,
          hotspots: [],
          tokens: [],
        });

      await call(src, dst);
      await call(src, dst);
      try {
        await call(src, dst);
        expect.fail("Should have been rate limited");
      } catch (error: any) {
        expect(error).to.be.instanceOf(ORPCError);
        expect(error.code).to.equal("RATE_LIMITED");
      }

      // A different pair is unaffected.
      const otherResult = await call(
        Keypair.generate().publicKey.toBase58(),
        dst
      );
      expect(otherResult.transactionData).to.not.be.undefined;
    } finally {
      process.env.MIGRATION_RATE_LIMIT_PER_PAIR = prev ?? "0";
    }
  });

  it("rejects source == destination", async () => {
    const wallet = Keypair.generate().publicKey.toBase58();
    try {
      await client.migration.migrate({
        sourceWallet: wallet,
        destinationWallet: wallet,
        hotspots: [],
        tokens: [],
      });
      expect.fail("Should have rejected identical source and destination");
    } catch (error: any) {
      expect(error).to.be.instanceOf(ORPCError);
      expect(error.code).to.equal("BAD_REQUEST");
    }
  });

  it("rejects the fee payer as source wallet", async () => {
    // Every returned tx carries the fee payer's signature; a source equal to it
    // would have the server sign away its own balance.
    try {
      await client.migration.migrate({
        sourceWallet: feePayer.publicKey.toBase58(),
        destinationWallet: Keypair.generate().publicKey.toBase58(),
        hotspots: [],
        tokens: [],
      });
      expect.fail("Should have rejected the fee payer as source");
    } catch (error: any) {
      expect(error).to.be.instanceOf(ORPCError);
      expect(error.code).to.equal("BAD_REQUEST");
      expect(error.message).to.include("fee payer");
    }
  });

  it("rejects the fee payer as destination wallet", async () => {
    try {
      await client.migration.migrate({
        sourceWallet: Keypair.generate().publicKey.toBase58(),
        destinationWallet: feePayer.publicKey.toBase58(),
        hotspots: [],
        tokens: [],
      });
      expect.fail("Should have rejected the fee payer as destination");
    } catch (error: any) {
      expect(error).to.be.instanceOf(ORPCError);
      expect(error.code).to.equal("BAD_REQUEST");
      expect(error.message).to.include("fee payer");
    }
  });

  it("rejects an off-curve destination wallet", async () => {
    // Any PDA is off-curve — assets sent there would be unrecoverable.
    const [offCurve] = PublicKey.findProgramAddressSync(
      [Buffer.from("migration-test")],
      TOKEN_PROGRAM_ID
    );
    expect(PublicKey.isOnCurve(offCurve.toBytes())).to.equal(false);

    try {
      await client.migration.migrate({
        sourceWallet: Keypair.generate().publicKey.toBase58(),
        destinationWallet: offCurve.toBase58(),
        hotspots: [],
        tokens: [],
      });
      expect.fail("Should have rejected an off-curve destination");
    } catch (error: any) {
      expect(error).to.be.instanceOf(ORPCError);
      expect(error.code).to.equal("BAD_REQUEST");
      expect(error.message).to.include("on-curve");
    }
  });

  it("skips an unsupported mint with a warning instead of failing", async () => {
    // A pubkey with no account behind it is not a mint — the endpoint must
    // skip it, not 500.
    const bogusMint = Keypair.generate().publicKey.toBase58();

    const result = await client.migration.migrate({
      sourceWallet: Keypair.generate().publicKey.toBase58(),
      destinationWallet: destination.publicKey.toBase58(),
      hotspots: [],
      tokens: [{ mint: bogusMint, amount: "1" }],
    });

    expect(result.transactionData.transactions.length).to.equal(0);
    expect(result.warnings).to.be.an("array");
    expect(
      result.warnings!.some((w) => w.includes("not a supported SPL token mint"))
    ).to.equal(true);
  });

  it("dedupes duplicate mints in tokens[]", async () => {
    const usdcMint = new PublicKey(TOKEN_MINTS.USDC);
    await ensureTokenBalance(payer.publicKey, usdcMint, 2);
    const dupDestination = Keypair.generate();

    const sourceAta = getAssociatedTokenAddressSync(
      usdcMint,
      payer.publicKey,
      true
    );
    const sourceBalance = (await getAccount(connection, sourceAta)).amount;
    expect(Number(sourceBalance)).to.be.greaterThan(0);

    // Without dedupe the second group transfers from the source ATA the first
    // group just closed, failing the whole tx on submit.
    const result = await client.migration.migrate({
      sourceWallet: payer.publicKey.toBase58(),
      destinationWallet: dupDestination.publicKey.toBase58(),
      hotspots: [],
      tokens: [
        { mint: TOKEN_MINTS.USDC, amount: "0" },
        { mint: TOKEN_MINTS.USDC, amount: "0" },
      ],
    });

    await signAndSubmitTransactionData(
      connection,
      result.transactionData,
      payer
    );

    const destAta = getAssociatedTokenAddressSync(
      usdcMint,
      dupDestination.publicKey,
      true
    );
    const destBalance = (await getAccount(connection, destAta)).amount;
    expect(Number(destBalance)).to.equal(Number(sourceBalance));
  });

  it("migrates a VSR governance position to destination", async () => {
    const positionDestination = Keypair.generate();

    // Create a position owned by the source wallet (payer)
    const { positionMint } = await createAndFundPosition(ctx, {
      amount: "100000000",
      lockupKind: "cliff",
      lockupPeriodsInDays: 30,
    });

    const positionMintPubkey = new PublicKey(positionMint);
    const [positionPubkey] = positionKey(positionMintPubkey);
    const sourceAta = getAssociatedTokenAddressSync(
      positionMintPubkey,
      payer.publicKey,
      true
    );
    const destAta = getAssociatedTokenAddressSync(
      positionMintPubkey,
      positionDestination.publicKey,
      true
    );

    // Source owns the position NFT in a frozen ATA before migration
    const sourceAtaBefore = await getAccount(connection, sourceAta);
    expect(Number(sourceAtaBefore.amount)).to.equal(1);
    expect(sourceAtaBefore.isFrozen).to.equal(true);

    // Snapshot PositionV0 state — the transfer must not alter it
    const { vsrProgram } = await getPrograms(ctx);
    const positionBefore =
      await vsrProgram.account.positionV0.fetch(positionPubkey);

    // No hotspots/tokens requested — positions are discovered server-side
    const result = await client.migration.migrate({
      sourceWallet: payer.publicKey.toBase58(),
      destinationWallet: positionDestination.publicKey.toBase58(),
      hotspots: [],
      tokens: [],
    });

    const migrationTxs = result.transactionData.transactions.filter(
      (t: any) => t.metadata?.type !== "jito_tip"
    );
    expect(migrationTxs.length).to.be.greaterThan(0);
    for (const t of migrationTxs) {
      expect(t.metadata?.type).to.equal("migration");
      expect(t.metadata?.signers).to.deep.equal(["source"]);
    }

    await signAndSubmitTransactionData(
      connection,
      result.transactionData,
      payer
    );

    // Destination holds the position NFT in a frozen ATA
    const destAtaAfter = await getAccount(connection, destAta);
    expect(Number(destAtaAfter.amount)).to.equal(1);
    expect(destAtaAfter.isFrozen).to.equal(true);

    // Source ATA is closed (rent refunded to fee payer)
    let sourceClosed = false;
    try {
      await getAccount(connection, sourceAta);
    } catch {
      sourceClosed = true;
    }
    expect(sourceClosed).to.equal(true);

    // PositionV0 account state is unchanged
    const positionAfter =
      await vsrProgram.account.positionV0.fetch(positionPubkey);
    expect(positionAfter.registrar.toBase58()).to.equal(
      positionBefore.registrar.toBase58()
    );
    expect(positionAfter.mint.toBase58()).to.equal(
      positionBefore.mint.toBase58()
    );
    expect(positionAfter.amountDepositedNative.toString()).to.equal(
      positionBefore.amountDepositedNative.toString()
    );
    expect(positionAfter.lockup.endTs.toString()).to.equal(
      positionBefore.lockup.endTs.toString()
    );
  });

  it("warns when a migrated position is delegated and proxied", async () => {
    const warnDestination = Keypair.generate();
    await ensureSubDaoEpochsCurrent(ctx);

    // subDaoMint makes createAndFundPosition delegate the position at creation
    const { positionMint } = await createAndFundPosition(ctx, {
      amount: "100000000",
      lockupKind: "cliff",
      lockupPeriodsInDays: 365,
      subDaoMint: MOBILE_MINT,
    });
    const positionMintPubkey = new PublicKey(positionMint);
    const [positionPubkey] = positionKey(positionMintPubkey);

    const { vsrProgram, hsdProgram } = await getPrograms(ctx);
    const delegated =
      await hsdProgram.account.delegatedPositionV0.fetchNullable(
        delegatedPositionKey(positionPubkey)[0]
      );
    expect(delegated, "position should be delegated").to.not.equal(null);

    const expirationTime = await getSeasonBoundedProxyExpirationTime(
      ctx,
      positionMint
    );
    const { data: proxyData, error: proxyError } =
      await safeClient.governance.assignProxies({
        walletAddress: payer.publicKey.toBase58(),
        positionMints: [positionMint],
        proxyKey: TEST_PROXY_ADDRESS,
        expirationTime,
      });
    if (proxyError) {
      expect.fail(`Failed to assign proxy: ${JSON.stringify(proxyError)}`);
    }
    await signAndSubmitTransactionData(
      connection,
      proxyData!.transactionData,
      payer
    );

    // Capture a real VSR-owned account for the dust-attack test below
    const positionAcc =
      await vsrProgram.account.positionV0.fetch(positionPubkey);
    vsrRegistrar = positionAcc.registrar;

    const result = await client.migration.migrate({
      sourceWallet: payer.publicKey.toBase58(),
      destinationWallet: warnDestination.publicKey.toBase58(),
      hotspots: [],
      tokens: [],
    });

    expect(result.warnings).to.be.an("array");
    expect(
      result.warnings!.some((w) => w.includes("delegated")),
      `expected a delegation warning, got: ${JSON.stringify(result.warnings)}`
    ).to.equal(true);
    expect(
      result.warnings!.some((w) => w.includes("proxy")),
      `expected a proxy warning, got: ${JSON.stringify(result.warnings)}`
    ).to.equal(true);

    // Submit so the payer holds no positions for later payer-sourced tests
    await signAndSubmitTransactionData(
      connection,
      result.transactionData,
      payer
    );
    const destAta = getAssociatedTokenAddressSync(
      positionMintPubkey,
      warnDestination.publicKey,
      true
    );
    const destAtaAfter = await getAccount(connection, destAta);
    expect(Number(destAtaAfter.amount)).to.equal(1);
  });

  it("does not let dusted fake position NFTs brick migration", async () => {
    // Regression for the dust attack: before the positionKey PDA check, any
    // amount-1 mint whose freeze authority was a VSR-owned account was
    // enumerated as a position, and the resulting transferPositionV0 against a
    // nonexistent PositionV0 failed the whole atomic bundle — permanently,
    // since enumeration re-included the dust on every retry.
    expect(vsrRegistrar, "vsrRegistrar captured by previous test").to.not.equal(
      undefined
    );
    const victim = Keypair.generate();
    const dustDestination = Keypair.generate();
    const usdcMint = new PublicKey(TOKEN_MINTS.USDC);

    // Dust mint A: freeze authority is an existing VSR-owned account (the
    // registrar) — exactly what the old heuristic accepted.
    const dustMintA = await createMint(
      connection,
      payer,
      payer.publicKey,
      vsrRegistrar!,
      0
    );
    // Dust mint B: freeze authority is the correct position PDA for the mint,
    // but no PositionV0 exists there.
    const dustMintBKeypair = Keypair.generate();
    const dustMintB = await createMint(
      connection,
      payer,
      payer.publicKey,
      positionKey(dustMintBKeypair.publicKey)[0],
      0,
      dustMintBKeypair
    );

    for (const dustMint of [dustMintA, dustMintB]) {
      const ata = await createAssociatedTokenAccountIdempotent(
        connection,
        payer,
        dustMint,
        victim.publicKey
      );
      await mintTo(connection, payer, dustMint, ata, payer, 1);
    }

    await ensureTokenBalance(victim.publicKey, usdcMint, 1);

    const result = await client.migration.migrate({
      sourceWallet: victim.publicKey.toBase58(),
      destinationWallet: dustDestination.publicKey.toBase58(),
      hotspots: [],
      tokens: [{ mint: TOKEN_MINTS.USDC, amount: "0" }],
    });

    // Submitting succeeds because no transferPositionV0 was built for the
    // fake positions; the old code's bundle would have failed atomically.
    await signAndSubmitTransactionData(
      connection,
      result.transactionData,
      victim
    );

    const destAta = getAssociatedTokenAddressSync(
      usdcMint,
      dustDestination.publicKey,
      true
    );
    const destBalance = (await getAccount(connection, destAta)).amount;
    expect(Number(destBalance)).to.equal(1_000_000);
  });

  it("closes the source wallet's claim cron and refunds the destination", async () => {
    // Fresh wallets: the suite's destination also receives the Jito tips.
    const source = Keypair.generate();
    const cronDestination = Keypair.generate();
    await ensureFunds(source.publicKey, 1 * LAMPORTS_PER_SOL);
    const sourceWallet = source.publicKey.toBase58();

    const setup = await client.hotspots.createWalletClaimAutomation({
      walletAddress: sourceWallet,
      schedule: "0 0 0 * * *",
      duration: 5,
    });
    await signAndSubmitTransactionData(
      connection,
      setup.transactionData,
      source
    );

    const cronAuthority = entityCronAuthorityKey(source.publicKey)[0];
    const cronJob = cronJobKey(cronAuthority, 0)[0];
    const cronJobLamports = await connection.getBalance(cronJob);
    expect(cronJobLamports).to.be.greaterThan(0);
    const nameMappingLamports = await connection.getBalance(
      cronJobNameMappingKey(cronAuthority, ENTITY_CLAIM_CRON_NAME)[0]
    );
    // CronJobTransactionV0 holds the cron job after the discriminator and id.
    const cronTxLamports = (
      await connection.getProgramAccounts(CRON_PROGRAM_ID, {
        filters: [{ memcmp: { offset: 8 + 4, bytes: cronJob.toBase58() } }],
      })
    ).reduce((sum, { account }) => sum + account.lamports, 0);
    const destinationBefore = await connection.getBalance(
      cronDestination.publicKey
    );
    const sourceBefore = await connection.getBalance(source.publicKey);

    const result = await client.migration.migrate({
      sourceWallet,
      destinationWallet: cronDestination.publicKey.toBase58(),
      hotspots: [],
      tokens: [],
    });

    // The wallet holds nothing else, so the teardown is the only work.
    const teardownTxs = result.transactionData.transactions.filter(
      (t: any) => t.metadata?.type !== "jito_tip"
    );
    expect(teardownTxs.length).to.equal(1);
    expect(teardownTxs[0].metadata?.signers).to.deep.equal(["source"]);
    expect(programOrder(teardownTxs[0].serializedTransaction)).to.include(
      HPL_CRONS_PROGRAM_ID.toBase58()
    );
    expect(result.hasMore).to.equal(false);

    await signAndSubmitTransactionData(
      connection,
      result.transactionData,
      source
    );

    // The cron is closed, and its rent and crank funding are at the
    // destination wallet. The source only forwards the cron transaction rent.
    expect(await connection.getAccountInfo(cronJob)).to.equal(null);
    expect(
      (await connection.getBalance(cronDestination.publicKey)) -
        destinationBefore
    ).to.equal(cronJobLamports + nameMappingLamports + cronTxLamports);
    expect(await connection.getBalance(source.publicKey)).to.equal(
      sourceBefore
    );
  });

  it("migrates hotspot in welcome pack (closes pack and transfers)", async () => {
    const walletAddress = payer.publicKey.toBase58();

    // Create a welcome pack on the SECOND test hotspot (so it doesn't interfere with other tests)
    const createResult = await client.welcomePacks.create({
      walletAddress,
      assetId: TEST_HOTSPOT_2_ASSET_ID,
      solAmount: { amount: "10000000", mint: NATIVE_MINT.toBase58() },
      rentRefund: walletAddress,
      assetReturnAddress: walletAddress,
      rewardsSplit: [
        {
          address: walletAddress,
          type: "percentage" as const,
          amount: 100,
        },
      ],
      schedule: {
        frequency: "monthly" as const,
        time: "09:00",
        timezone: "America/New_York",
        dayOfMonth: "15",
      },
      lazyDistributor: HNT_LAZY_DISTRIBUTOR_ADDRESS,
    });

    expect(createResult.welcomePack.owner).to.equal(walletAddress);
    expect(createResult.welcomePack.asset).to.equal(TEST_HOTSPOT_2_ASSET_ID);

    await signAndSubmitTransactionData(
      connection,
      createResult.transactionData,
      payer
    );

    // Verify welcome pack exists on-chain
    const anchorProvider = new AnchorProvider(
      connection,
      {
        publicKey: payer.publicKey,
        signAllTransactions: async () => {
          throw new Error("not supported in test");
        },
        signTransaction: async () => {
          throw new Error("not supported in test");
        },
      } as any,
      AnchorProvider.defaultOptions()
    );
    const wpProgram = await initWelcomePack(anchorProvider);
    const fetched = await wpProgram.account.welcomePackV0.fetchNullable(
      new PublicKey(createResult.welcomePack.address)
    );
    expect(fetched).to.not.be.null;
    expect(fetched!.owner.toBase58()).to.equal(walletAddress);

    // Migrate the hotspot (in welcome pack) — should detect the pack and include close + transfer
    const result = await client.migration.migrate({
      sourceWallet: walletAddress,
      destinationWallet: destination.publicKey.toBase58(),
      hotspots: [TEST_HOTSPOT_2_ENTITY_KEY],
      tokens: [],
    });

    // Verify migration produced transactions with correct metadata
    expect(result.transactionData.transactions.length).to.be.greaterThan(0);
    expect(result.transactionData.parallel).to.equal(false);

    const migrationTxs = result.transactionData.transactions.filter(
      (t: any) => t.metadata?.type !== "jito_tip"
    );
    expect(migrationTxs.length).to.be.greaterThan(0);
    for (const t of migrationTxs) {
      expect(t.metadata?.type).to.equal("migration");
      expect(t.metadata?.signers).to.deep.equal(["source"]);
    }

    // NOTE: We don't submit the migration transactions on surfpool because creating
    // the welcome pack locally modifies the merkle tree, causing proof divergence from
    // mainnet DAS. In production, both the welcome pack and proofs live on mainnet,
    // so there is no divergence. The transaction structure verification above confirms
    // the procedure correctly detects the welcome pack and builds close + transfer txs.
  });

  it("migrates hotspot (no split) returns correct transaction data", async () => {
    // Ensure no existing reward contract / split on the hotspot
    await ensureNoContract(ctx, TEST_HOTSPOT_ENTITY_KEY);

    const result = await client.migration.migrate({
      sourceWallet: payer.publicKey.toBase58(),
      destinationWallet: destination.publicKey.toBase58(),
      hotspots: [TEST_HOTSPOT_ENTITY_KEY],
      tokens: [],
    });

    expect(result.transactionData.transactions.length).to.be.greaterThan(0);
    expect(result.transactionData.parallel).to.equal(false);

    // Simple hotspot transfer goes to group A (source-only signing)
    const txData = result.transactionData.transactions[0];
    expect(txData.metadata?.type).to.equal("migration");
    expect(txData.metadata?.signers).to.deep.equal(["source"]);

    // Don't submit — the next test creates a split then does the actual transfer
  });

  it("resets a rewards destination on the source wallet before the hotspot moves", async () => {
    await ensureNoContract(ctx, TEST_HOTSPOT_ENTITY_KEY);
    const walletAddress = payer.publicKey.toBase58();

    await setRewardsDestination(walletAddress);
    try {
      const result = await client.migration.migrate({
        sourceWallet: walletAddress,
        destinationWallet: destination.publicKey.toBase58(),
        hotspots: [TEST_HOTSPOT_ENTITY_KEY],
        tokens: [],
      });

      // The reset is in the transfer's transaction and runs before it.
      const transferTx = result.transactionData.transactions.find((t: any) =>
        programOrder(t.serializedTransaction).includes(
          BUBBLEGUM_PROGRAM_ID.toBase58()
        )
      );
      expect(transferTx).to.not.equal(undefined);
      const programs = programOrder(transferTx!.serializedTransaction);
      const resetIndex = programs.indexOf(
        LAZY_DISTRIBUTOR_PROGRAM_ID.toBase58()
      );
      expect(resetIndex).to.be.greaterThan(-1);
      expect(resetIndex).to.be.lessThan(
        programs.indexOf(BUBBLEGUM_PROGRAM_ID.toBase58())
      );

      // Don't submit: the next test needs the hotspot on the source wallet. A
      // simulation runs the reset and the transfer without a state change.
      const simulation = await connection.simulateTransaction(
        VersionedTransaction.deserialize(
          Buffer.from(transferTx!.serializedTransaction, "base64")
        ),
        { sigVerify: false }
      );
      expect(simulation.value.err).to.equal(null);
    } finally {
      // Put the default destination back for the next test.
      await setRewardsDestination(PublicKey.default.toBase58());
    }
  });

  it("makes the source wallet the leaf delegate before the reset when another wallet is the delegate", async () => {
    await ensureNoContract(ctx, TEST_HOTSPOT_ENTITY_KEY);
    const walletAddress = payer.publicKey.toBase58();
    const foreignDelegate = Keypair.generate().publicKey;

    const { args, accounts, remainingAccounts } = await proofArgsAndAccounts({
      connection,
      assetId: new PublicKey(TEST_HOTSPOT_ASSET_ID),
      assetEndpoint: das.upstream,
    });
    // Each change is in the tree's change log, so the DAS root and proof stay
    // valid for the next one.
    const setLeafDelegate = (
      previousLeafDelegate: PublicKey,
      newLeafDelegate: PublicKey
    ) =>
      sendAndConfirmInstructions(connection, payer, [
        createDelegateInstruction(
          {
            treeAuthority: PublicKey.findProgramAddressSync(
              [accounts.merkleTree.toBuffer()],
              BUBBLEGUM_PROGRAM_ID
            )[0],
            leafOwner: payer.publicKey,
            previousLeafDelegate,
            newLeafDelegate,
            merkleTree: accounts.merkleTree,
            logWrapper: SPL_NOOP_PROGRAM_ID,
            compressionProgram: SPL_ACCOUNT_COMPRESSION_PROGRAM_ID,
            anchorRemainingAccounts: remainingAccounts,
          },
          { ...args, nonce: args.index }
        ),
      ]);

    // The lazy distributor takes this write while the source is the delegate.
    await setRewardsDestination(walletAddress);
    try {
      await setLeafDelegate(payer.publicKey, foreignDelegate);
      try {
        das.leafDelegates.set(
          TEST_HOTSPOT_ASSET_ID,
          foreignDelegate.toBase58()
        );

        const result = await client.migration.migrate({
          sourceWallet: walletAddress,
          destinationWallet: destination.publicKey.toBase58(),
          hotspots: [TEST_HOTSPOT_ENTITY_KEY],
          tokens: [],
        });

        // The group fits one transaction, so the call leaves no hotspot out.
        expect(result.manualHotspots).to.equal(undefined);

        const transferTx = result.transactionData.transactions.find((t: any) =>
          programOrder(t.serializedTransaction).includes(
            BUBBLEGUM_PROGRAM_ID.toBase58()
          )
        );
        expect(transferTx).to.not.equal(undefined);
        const tx = VersionedTransaction.deserialize(
          Buffer.from(transferTx!.serializedTransaction, "base64")
        );

        // The delegate change, the reset and the transfer are in one
        // transaction, in that order.
        const hotspotIxs = tx.message.compiledInstructions
          .map((ix) => ({
            program: tx.message.staticAccountKeys[ix.programIdIndex],
            discriminator: Array.from(ix.data.subarray(0, 8)),
          }))
          .filter(
            ({ program }) =>
              program.equals(BUBBLEGUM_PROGRAM_ID) ||
              program.equals(LAZY_DISTRIBUTOR_PROGRAM_ID)
          );
        expect(
          hotspotIxs.map(({ program }) => program.toBase58())
        ).to.deep.equal([
          BUBBLEGUM_PROGRAM_ID.toBase58(),
          LAZY_DISTRIBUTOR_PROGRAM_ID.toBase58(),
          BUBBLEGUM_PROGRAM_ID.toBase58(),
        ]);
        expect(hotspotIxs[0].discriminator).to.deep.equal(
          delegateInstructionDiscriminator
        );
        expect(hotspotIxs[2].discriminator).to.deep.equal(
          transferInstructionDiscriminator
        );

        // Don't submit: the next test needs the hotspot on the source wallet.
        // A simulation runs the three instructions on the changed leaf.
        const simulation = await connection.simulateTransaction(tx, {
          sigVerify: false,
        });
        expect(simulation.value.err).to.equal(null);
      } finally {
        das.leafDelegates.clear();
        await setLeafDelegate(foreignDelegate, payer.publicKey);
      }
    } finally {
      // Put the default destination back for the next test.
      await setRewardsDestination(PublicKey.default.toBase58());
    }
  });

  // IMPORTANT: This test must run LAST as it modifies Merkle tree state
  it("migrates hotspot with split to destination", async () => {
    // Fresh destination — see "migrates SPL token (USDC)" above.
    const splitDestination = Keypair.generate();
    // Ensure clean state
    await ensureNoContract(ctx, TEST_HOTSPOT_ENTITY_KEY);

    // Create a reward contract (PRESET only → creates miniFanoutV0 on chain)
    const walletAddress = payer.publicKey.toBase58();
    const secondWallet = Keypair.generate().publicKey.toBase58();
    const { data: createResult, error: createError } =
      await safeClient.rewardContract.create({
        entityPubKey: TEST_HOTSPOT_ENTITY_KEY,
        signerWalletAddress: walletAddress,
        delegateWalletAddress: walletAddress,
        recipients: [
          {
            type: "PRESET",
            walletAddress,
            receives: { type: "SHARES", shares: 50 },
          },
          {
            type: "PRESET",
            walletAddress: secondWallet,
            receives: { type: "SHARES", shares: 50 },
          },
        ],
        rewardSchedule: "0 0 1,15 * *",
      });
    if (createError) {
      expect.fail(
        `Failed to create reward contract: ${JSON.stringify(createError)}`
      );
    }
    await signAndSubmitTransactionData(
      connection,
      createResult.unsignedTransactionData,
      payer
    );

    // Now migrate the hotspot — procedure should detect the mini fanout on chain
    const result = await client.migration.migrate({
      sourceWallet: payer.publicKey.toBase58(),
      destinationWallet: splitDestination.publicKey.toBase58(),
      hotspots: [TEST_HOTSPOT_ENTITY_KEY],
      tokens: [],
    });

    expect(result.transactionData.transactions.length).to.be.greaterThan(0);

    // Hotspot with split: fee payer acts as namespace signer (signed server-side),
    // source wallet signs as cNFT owner and old fanout owner. No destination
    // signing needed. The new-fanout group (init + fund + schedule) also
    // needs the source signature, so every tx needs the source.
    const migrationTxs = result.transactionData.transactions.filter(
      (t: any) => t.metadata?.type !== "jito_tip"
    );
    expect(migrationTxs.length).to.be.greaterThan(0);
    // Pin each tx's signer set rather than an aggregate. An existential over
    // the batch still passes when a regression drops "source" from the cNFT
    // transfer, as long as some other tx in the batch still requires it.
    // Every tx here needs exactly the source signature, so assert that.
    // Joined to a string because the signer lists are arrays.
    const signerSets = migrationTxs.map((t: any) =>
      (t.metadata?.signers ?? []).join(",")
    );
    for (const t of migrationTxs) {
      expect(t.metadata?.type).to.equal("migration");
    }
    for (const s of signerSets) {
      expect(s).to.equal("source");
    }

    // Sign and submit — fee payer already signed server-side
    await signAndSubmitTransactionData(
      connection,
      result.transactionData,
      payer
    );
  });
});
