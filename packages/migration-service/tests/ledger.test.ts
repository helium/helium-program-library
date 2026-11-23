import { AnchorProvider, Wallet } from "@anchor-lang/core";
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  getAssociatedTokenAddressSync,
  MINT_SIZE,
  MintLayout,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import {
  Connection,
  Keypair,
  PublicKey,
  SystemProgram,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";
import bs58 from "bs58";
import { expect } from "chai";
import { createServer, Server } from "http";
import { AddressInfo } from "net";
import { getMigrateTransactions, MigrateSimulationError } from "../src/ledger";

const withContext = (value: unknown) => ({
  context: { apiVersion: "2.0.0", slot: 1 },
  value,
});

/** A JSON-RPC server on a free local port that answers with `rpcResult`. */
const startStubRpc = (
  rpcResult: (method: string, params: any[]) => unknown
): Promise<{ server: Server; url: string }> =>
  new Promise((resolve) => {
    const server = createServer((req, res) => {
      let body = "";
      req.on("data", (chunk) => (body += chunk));
      req.on("end", () => {
        const answer = ({ id, method, params }: any) => {
          const result = rpcResult(method, params ?? []);
          return result === undefined
            ? {
                jsonrpc: "2.0",
                id,
                error: { code: -32601, message: `unstubbed: ${method}` },
              }
            : { jsonrpc: "2.0", id, result };
        };
        const parsed = JSON.parse(body);
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify(
            Array.isArray(parsed) ? parsed.map(answer) : answer(parsed)
          )
        );
      });
    });
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      resolve({ server, url: `http://127.0.0.1:${port}` });
    });
  });

const mintData = () => {
  const data = Buffer.alloc(MINT_SIZE);
  MintLayout.encode(
    {
      mintAuthorityOption: 0,
      mintAuthority: PublicKey.default,
      supply: BigInt(1_000_000),
      decimals: 6,
      isInitialized: true,
      freezeAuthorityOption: 0,
      freezeAuthority: PublicKey.default,
    },
    data
  );
  return data;
};

const requiredSigners = (tx: VersionedTransaction) =>
  tx.message.staticAccountKeys.slice(
    0,
    tx.message.header.numRequiredSignatures
  );

describe("getMigrateTransactions", () => {
  const from = Keypair.generate().publicKey;
  const to = Keypair.generate().publicKey;
  const tokenAccount = (uiAmount: number) => ({
    account: Keypair.generate().publicKey,
    mint: Keypair.generate().publicKey,
    uiAmount,
  });
  const tokens = Array.from({ length: 30 }, () => tokenAccount(2.5));
  // Empty accounts between them, so transaction size, not compute, sets where
  // the transactions split.
  const tokenAccounts = tokens.flatMap((token) => [tokenAccount(0), token]);
  const mints = new Set(tokenAccounts.map(({ mint }) => mint.toBase58()));

  let server: Server;
  let provider: AnchorProvider;
  /** Transactions the fee payer wallet signed. */
  let signed: VersionedTransaction[];
  /** The simulation error, if any, a simulated transaction gets. */
  let simulationError: (
    tx: VersionedTransaction
  ) => { err: unknown; logs: string[] } | null;
  /** The account the RPC holds for the source wallet. */
  let sourceAccount: any;
  /** The last valid block height of each blockhash the RPC gave out. */
  let blockHeights: Map<string, number>;
  /** How many assets the RPC holds on a page of the source wallet's assets. */
  let assetsOnPage: (page: number) => number;
  /** The limit and page of each asset read. */
  let assetReads: { limit: number; page: number }[];

  // A subscriber NFT. The migration reads it and moves none of them.
  const subscriberAsset = () => ({
    id: Keypair.generate().publicKey.toBase58(),
    content: { metadata: { symbol: "SUBSCRIBER" } },
    creators: [],
    compression: { compressed: true },
    ownership: { owner: from.toBase58() },
  });

  const rpcResult = (method: string, params: any[]): unknown => {
    switch (method) {
      case "getAssetsByOwner": {
        const [, , limit, page] = params;
        assetReads.push({ limit, page });
        const items = Array.from({ length: assetsOnPage(page) }, () =>
          subscriberAsset()
        );
        return { items, total: items.length, limit, page };
      }
      case "getTokenAccountsByOwner":
        return withContext(
          tokenAccounts.map(({ account, mint, uiAmount }) => ({
            pubkey: account.toBase58(),
            account: {
              data: {
                program: "spl-token",
                parsed: {
                  type: "account",
                  info: {
                    isNative: false,
                    mint: mint.toBase58(),
                    owner: from.toBase58(),
                    state: "initialized",
                    tokenAmount: {
                      amount: String(uiAmount * 1_000_000),
                      decimals: 6,
                      uiAmount,
                      uiAmountString: String(uiAmount),
                    },
                  },
                },
                space: 165,
              },
              executable: false,
              lamports: 2039280,
              owner: TOKEN_PROGRAM_ID.toBase58(),
              rentEpoch: 0,
              space: 165,
            },
          }))
        );
      case "getAccountInfo":
        return withContext(
          params[0] === from.toBase58()
            ? sourceAccount
            : mints.has(params[0])
            ? {
                data: [mintData().toString("base64"), "base64"],
                executable: false,
                lamports: 1461600,
                owner: TOKEN_PROGRAM_ID.toBase58(),
                rentEpoch: 0,
                space: MINT_SIZE,
              }
            : null
        );
      case "getMultipleAccounts":
        return withContext(params[0].map(() => null));
      case "getBalance":
        return withContext(5_000_000);
      case "getMinimumBalanceForRentExemption":
        return 2039280;
      case "getLatestBlockhash": {
        const blockhash = Keypair.generate().publicKey.toBase58();
        const lastValidBlockHeight = 1000 + blockHeights.size;
        blockHeights.set(blockhash, lastValidBlockHeight);
        return withContext({ blockhash, lastValidBlockHeight });
      }
      case "getPriorityFeeEstimate":
        return { priorityFeeEstimate: 1000 };
      case "getRecentPrioritizationFees":
        return [];
      case "simulateTransaction": {
        const failure = simulationError(
          VersionedTransaction.deserialize(Buffer.from(params[0], "base64"))
        );
        return withContext({
          err: failure?.err ?? null,
          logs: failure?.logs ?? [],
          accounts: null,
          unitsConsumed: 50_000,
          returnData: null,
        });
      }
      default:
        return undefined;
    }
  };

  before(async () => {
    const stub = await startStubRpc(rpcResult);
    server = stub.server;
    delete process.env.ASSET_API_URL;
    const wallet = new Wallet(Keypair.generate());
    const signTransaction = wallet.signTransaction.bind(wallet);
    wallet.signTransaction = async (tx: any) => {
      signed.push(tx);
      return signTransaction(tx);
    };
    provider = new AnchorProvider(new Connection(stub.url), wallet, {});
  });

  beforeEach(() => {
    signed = [];
    blockHeights = new Map();
    assetsOnPage = () => 0;
    assetReads = [];
    simulationError = () => null;
    sourceAccount = {
      data: ["", "base64"],
      executable: false,
      lamports: 5_000_000,
      owner: SystemProgram.programId.toBase58(),
      rentEpoch: 0,
      space: 0,
    };
  });

  after(() => {
    server?.closeAllConnections?.();
    server?.close();
  });

  it("needs the source signature on every transaction and keeps each token's create, transfer and close together", async () => {
    const { transactions: txs } = await getMigrateTransactions(
      provider,
      from,
      to
    );

    expect(txs.length).to.be.greaterThan(1);
    for (const tx of txs) {
      expect(requiredSigners(tx).map((k) => k.toBase58())).to.include(
        from.toBase58()
      );
    }

    // The transaction index of each instruction, by what it does to which account.
    const where = new Map<string, number[]>();
    const record = (key: string, txIndex: number) =>
      where.set(key, [...(where.get(key) ?? []), txIndex]);
    txs.forEach((tx, txIndex) => {
      for (const ix of TransactionMessage.decompile(tx.message).instructions) {
        if (ix.programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID)) {
          record(`create ${ix.keys[1].pubkey.toBase58()}`, txIndex);
        } else if (ix.programId.equals(TOKEN_PROGRAM_ID) && ix.data[0] === 3) {
          record(`transfer ${ix.keys[0].pubkey.toBase58()}`, txIndex);
        } else if (ix.programId.equals(TOKEN_PROGRAM_ID) && ix.data[0] === 9) {
          record(`close ${ix.keys[0].pubkey.toBase58()}`, txIndex);
        } else if (ix.programId.equals(SystemProgram.programId)) {
          record("sweep", txIndex);
        }
      }
    });

    for (const { account, mint } of tokens) {
      const toAta = getAssociatedTokenAddressSync(mint, to).toBase58();
      const create = where.get(`create ${toAta}`);
      expect(create, `create ${toAta}`).to.have.length(1);
      expect(where.get(`transfer ${account.toBase58()}`)).to.deep.equal(create);
      expect(where.get(`close ${account.toBase58()}`)).to.deep.equal(create);
    }
    expect(where.get("sweep")).to.deep.equal([txs.length - 1]);
  });

  it("reads the wallet's assets up to the first page that is not full", async () => {
    assetsOnPage = (page) => (page < 3 ? 50 : 10);

    await getMigrateTransactions(provider, from, to);

    expect(assetReads).to.deep.equal([
      { limit: 50, page: 1 },
      { limit: 50, page: 2 },
      { limit: 50, page: 3 },
    ]);
  });

  it("refuses a wallet with more than 20 full pages of assets", async () => {
    assetsOnPage = () => 50;

    let error: Error | undefined;
    try {
      await getMigrateTransactions(provider, from, to);
    } catch (e) {
      error = e as Error;
    }

    expect(error?.message).to.equal(
      "The source wallet has more than 1000 assets, which is too many to migrate"
    );
    expect(assetReads).to.have.length(21);
    expect(signed).to.have.length(0);
  });

  it("accepts a wallet with exactly 20 full pages of assets", async () => {
    assetsOnPage = (page) => (page <= 20 ? 50 : 0);

    await getMigrateTransactions(provider, from, to);

    expect(assetReads).to.have.length(21);
  });

  it("estimates the fee payer's spend as the rent of each account it funds plus each transaction's fees", async () => {
    const { transactions: txs, feePayerLamports } =
      await getMigrateTransactions(provider, from, to);

    // 30 destination token accounts at the stubbed rent of 2039280 lamports.
    const rent = BigInt(30 * 2039280);
    // The fee payer and the source sign each transaction, at 5000 lamports a
    // signature.
    const baseFees = BigInt(2 * 5000 * txs.length);
    // At the stubbed price of 1000 micro-lamports per unit, each transaction's
    // priority fee is at least 1 lamport and at most 1400 (1.4M units).
    expect(feePayerLamports >= rent + baseFees + BigInt(txs.length)).to.equal(
      true
    );
    expect(
      feePayerLamports <= rent + baseFees + BigInt(1400 * txs.length)
    ).to.equal(true);
  });

  it("returns each transaction's fee payer signature and the last block height their blockhash is valid at", async () => {
    const {
      transactions: txs,
      signatures,
      lastValidBlockHeight,
    } = await getMigrateTransactions(provider, from, to);

    expect(txs.length).to.be.greaterThan(1);
    expect(signatures).to.have.length(txs.length);
    txs.forEach((tx, i) => {
      expect(tx.message.staticAccountKeys[0].toBase58()).to.equal(
        provider.wallet.publicKey.toBase58()
      );
      expect(tx.signatures[0].some((byte) => byte !== 0)).to.equal(true);
      expect(signatures[i]).to.equal(bs58.encode(tx.signatures[0]));
    });

    const blockhashes = new Set(txs.map((tx) => tx.message.recentBlockhash));
    expect(blockhashes.size).to.equal(1);
    const [blockhash] = [...blockhashes];
    expect(blockHeights.get(blockhash)).to.be.a("number");
    expect(lastValidBlockHeight).to.equal(blockHeights.get(blockhash));
  });

  it("refuses to sign when a transaction fails simulation", async () => {
    simulationError = () => ({
      err: { InstructionError: [3, { Custom: 1 }] },
      logs: [
        "Program TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA invoke [1]",
        "Program TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA failed: custom program error: 0x1",
      ],
    });

    const error = await getMigrateTransactions(provider, from, to).catch(
      (e) => e
    );

    expect(error).to.be.instanceOf(MigrateSimulationError);
    expect(error.message).to.equal(
      "Simulation failed: Program TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA failed: custom program error: 0x1"
    );
    expect(signed).to.deep.equal([]);
  });

  /** The system program's answer when the last instruction moves more than the source holds. */
  const insufficientLamports = (tx: VersionedTransaction) => ({
    err: {
      InstructionError: [
        tx.message.compiledInstructions.length - 1,
        { Custom: 1 },
      ],
    },
    logs: [
      "Program 11111111111111111111111111111111 invoke [1]",
      "Transfer: insufficient lamports 4000000, need 5000000",
      "Program 11111111111111111111111111111111 failed: custom program error: 0x1",
    ],
  });
  const sweeps = (tx: VersionedTransaction) =>
    TransactionMessage.decompile(tx.message).instructions.some((ix) =>
      ix.programId.equals(SystemProgram.programId)
    );

  it("signs when only the final SOL sweep is short of lamports", async () => {
    simulationError = (tx) => (sweeps(tx) ? insufficientLamports(tx) : null);

    const { transactions: txs } = await getMigrateTransactions(
      provider,
      from,
      to
    );

    expect(sweeps(txs[txs.length - 1])).to.equal(true);
    expect(signed).to.have.length(txs.length);
  });

  it("refuses to sign when a transaction before the sweep is short of lamports", async () => {
    simulationError = insufficientLamports;

    const error = await getMigrateTransactions(provider, from, to).catch(
      (e) => e
    );

    expect(error).to.be.instanceOf(MigrateSimulationError);
    expect(signed).to.deep.equal([]);
  });

  it("refuses to sign when the last transaction fails before its sweep", async () => {
    simulationError = (tx) =>
      sweeps(tx)
        ? {
            err: { InstructionError: [0, { Custom: 1 }] },
            logs: ["Transfer: insufficient lamports 1, need 2"],
          }
        : null;

    const error = await getMigrateTransactions(provider, from, to).catch(
      (e) => e
    );

    expect(error).to.be.instanceOf(MigrateSimulationError);
    expect(signed).to.deep.equal([]);
  });

  it("leaves out the sweep for a source that holds data", async () => {
    sourceAccount.data = [Buffer.alloc(80).toString("base64"), "base64"];
    sourceAccount.space = 80;

    const { transactions: txs } = await getMigrateTransactions(
      provider,
      from,
      to
    );

    expect(txs.some(sweeps)).to.equal(false);
    expect(txs.length).to.be.greaterThan(0);
    expect(signed).to.have.length(txs.length);
  });

  it("leaves out the sweep for a source the system program does not own", async () => {
    sourceAccount.owner = TOKEN_PROGRAM_ID.toBase58();

    const { transactions: txs } = await getMigrateTransactions(
      provider,
      from,
      to
    );

    expect(txs.some(sweeps)).to.equal(false);
    expect(txs.length).to.be.greaterThan(0);
    expect(signed).to.have.length(txs.length);
  });
});
