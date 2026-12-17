import { TASK_QUEUE_ID } from "@helium/hpl-crons-sdk";
import { recipientKey } from "@helium/lazy-distributor-sdk";
import { DC_MINT, HNT_MINT } from "@helium/spl-utils";
import {
  createAssociatedTokenAccountIdempotentInstruction,
  createCloseAccountInstruction,
  createTransferCheckedInstruction,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import {
  AddressLookupTableAccount,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";
import bs58 from "bs58";
import { expect } from "chai";
import {
  HttpResponse,
  migrateRequest,
  RateLimited,
} from "../src/force-migrate/calibrate";
import { classifyWallet, SOL_MINT } from "../src/force-migrate/classify";
import {
  CommitDeps,
  dryRunClassification,
  dryRunReading,
  leftovers,
  ManualEntry,
  Pacer,
  pendingWork,
  unpricedMovable,
  runCommit,
  StopFlag,
  commitPreflight,
  tipAccountsFault,
} from "../src/force-migrate/commit";
import { Destination } from "../src/force-migrate/destination";
import { Email, MagicWalletRow } from "../src/force-migrate/input";
import {
  DasAssetHolding,
  HNT_LAZY_DISTRIBUTOR,
  Lamports,
  TokenHolding,
  WalletOverview,
} from "../src/force-migrate/overview";
import { Price } from "../src/force-migrate/prices";
import { RunEvent } from "../src/force-migrate/runlog";
import { Chain, SigStatus } from "../src/force-migrate/send";

const feePayer = Keypair.generate();
const destination = Keypair.generate().publicKey;
const blockhash = bs58.encode(Buffer.alloc(32, 9));
const HNT = HNT_MINT.toBase58();
const prices = new Map<string, Price>([
  [SOL_MINT, { usd: 100, liquidity: 1e9 }],
  [HNT, { usd: 2, liquidity: 1e6 }],
]);

const empty = (): WalletOverview => ({
  lamports: 0 as Lamports,
  tokens: [],
  assets: [],
  positions: [],
  welcomePacks: [],
  splits: [],
  rewardDestinations: [],
  automation: { cron: null, claimPayerLamports: 0 as Lamports },
  delegationBots: [],
});

const hnt = (ui: number, over: Partial<TokenHolding> = {}): TokenHolding => ({
  address: Keypair.generate().publicKey.toBase58(),
  mint: HNT,
  program: "spl-token",
  amount: String(ui * 1e8),
  decimals: 8,
  frozen: false,
  lamports: 2039280 as Lamports,
  associated: true,
  ...over,
});

const hotspot = (over: Partial<DasAssetHolding> = {}): DasAssetHolding => ({
  id: Keypair.generate().publicKey.toBase58(),
  interface: "V1_NFT",
  compressed: true,
  frozen: false,
  name: null,
  collection: null,
  collectionName: null,
  hotspot: true,
  leafDelegate: null,
  ...over,
});

/** An MPL Core asset as DAS lists it, in the Wingnauts collection. */
const coreAsset = (over: Partial<DasAssetHolding> = {}): DasAssetHolding =>
  hotspot({
    interface: "MplCoreAsset",
    compressed: false,
    hotspot: false,
    collection: "8Rkh8zZDprVkt652krE5C2iJUCxarEU49WZbwZj1YtEM",
    ...over,
  });

const funded = (): WalletOverview => ({
  ...empty(),
  lamports: LAMPORTS_PER_SOL as Lamports,
  tokens: [hnt(10)],
});

/** A migrate tx as the endpoint builds it: fee payer signed, source not. */
const endpointTx = (
  source: PublicKey,
  payer: Keypair = feePayer,
  to: PublicKey = destination,
  tables: AddressLookupTableAccount[] = []
) => {
  const tx = new VersionedTransaction(
    new TransactionMessage({
      payerKey: payer.publicKey,
      recentBlockhash: blockhash,
      instructions: [
        SystemProgram.transfer({
          fromPubkey: source,
          toPubkey: to,
          lamports: 1,
        }),
      ],
    }).compileToV0Message(tables)
  );
  tx.sign([payer]);
  return Buffer.from(tx.serialize()).toString("base64");
};

const response = (
  txs: string[],
  opts: {
    tip?: boolean;
    next?: Record<string, unknown>;
    warnings?: unknown;
    manualHotspots?: unknown;
    manualAssets?: unknown;
  } = {}
): HttpResponse => ({
  status: 200,
  data: {
    transactionData: {
      transactions: txs.map((t, i) => ({
        serializedTransaction: t,
        metadata:
          opts.tip && i === txs.length - 1 ? { type: "jito_tip" } : undefined,
      })),
    },
    estimatedSolFee: { amount: "10000" },
    warnings: opts.warnings,
    manualHotspots: opts.manualHotspots,
    manualAssets: opts.manualAssets,
    hasMore: opts.next !== undefined,
    nextParams: opts.next,
  },
});

type Wallet = { kp: Keypair; state: WalletOverview };

// The eight tip accounts of Jito, in another order than the CLI's list.
const liveTipAccounts = [
  "3AVi9Tg9Uo68tJfuvoKvqKNWKkC5wPdSSdeBnizKZ6jT",
  "DttWaMuVvTiduZRnguLF7jNxTgiMBZ1hyAumKUiL2KRL",
  "ADuUkR4vqLUMWXxW9gh6D6L8pMSawimctcNZ5pGwDcEt",
  "DfXygSm4jCyNCybVYYK6DwvWqjKee8pbDmJGcLWNDXjh",
  "ADaUMid9yfUytqMBgopwjb2DTLSokTSzL1zt6iGPaS49",
  "Cw8CFyM9FkoMi7K7Crf6HNQqf4uEMzpKw6QNghXLvLkY",
  "HFqU5x63VTqvQss8hp11i4wVV8bD44PvwucfZ2bU7gRe",
  "96gYZGLnJYVFmbjzopPSU6QiEV5fGqZNyN9nmNhvrZU5",
];

/** The whole outside world, faked. Sending a tx empties the wallet. */
class World {
  wallets = new Map<string, Wallet>();
  responses = new Map<string, ((body: any) => HttpResponse)[]>();
  bodies: any[] = [];
  destinationCalls: string[] = [];
  destinationResult: (email: string) => Destination = () => ({
    kind: "ok",
    wallet: this.dest.toBase58(),
    created: "user",
  });
  sessionResult: (owner: PublicKey) => "ok" | "wallet-mismatch" = () => "ok";
  signed = 0;
  sent: string[][] = [];
  routes: string[] = [];
  balance = 10 * LAMPORTS_PER_SOL;
  landOnSend = true;
  afterLand: (w: Wallet) => void = () => undefined;
  events: RunEvent[] = [];
  manual: ManualEntry[] = [];
  dest = destination;
  tables: AddressLookupTableAccount[] = [];
  prices: Map<string, Price> = prices;
  entityKeys: string[] = [];
  destinationMints: string[] = [];
  tipAccounts = liveTipAccounts;

  add(state: WalletOverview, email = "a@x.io"): MagicWalletRow {
    const kp = Keypair.generate();
    this.wallets.set(kp.publicKey.toBase58(), { kp, state });
    return {
      line: this.wallets.size + 1,
      email: email as Email,
      magicWallet: kp.publicKey,
      columns: {},
    };
  }

  replies(owner: PublicKey, ...r: ((body: any) => HttpResponse)[]) {
    this.responses.set(owner.toBase58(), r);
  }

  private land(raw: string[]) {
    this.sent.push(raw);
    if (!this.landOnSend) return;
    for (const r of raw) {
      const tx = VersionedTransaction.deserialize(Buffer.from(r, "base64"));
      const source = tx.message.staticAccountKeys[1].toBase58();
      const w = this.wallets.get(source);
      if (w) {
        w.state = empty();
        this.afterLand(w);
      }
    }
  }

  chain(): Chain {
    return {
      sendBundle: async (txs) => {
        this.routes.push("bundle");
        this.land(txs);
        return `bundle-${this.sent.length}`;
      },
      sendTransaction: async (tx) => {
        this.routes.push("rpc");
        this.land([tx]);
      },
      signatureStatuses: async (sigs): Promise<SigStatus[]> =>
        sigs.map(() =>
          this.landOnSend
            ? { err: null, confirmationStatus: "confirmed" }
            : null
        ),
      blockhashValid: async () => false,
      lamports: async () => this.balance,
      tipAccounts: async () => this.tipAccounts,
    };
  }

  deps(over: Partial<CommitDeps> = {}): CommitDeps {
    return {
      feePayer: feePayer.publicKey,
      minFeePayerLamports: LAMPORTS_PER_SOL,
      maxCallsPerWallet: 5,
      minUsd: 1,
      zeroByteRentLamports: 890_880,
      assess: async (owner) => {
        const { state } = this.wallets.get(owner.toBase58())!;
        return {
          overview: state,
          classification: classifyWallet(state, this.prices, { minUsd: 1 }),
          unpriced: unpricedMovable(state, this.prices),
        };
      },
      destination: async (email) => {
        this.destinationCalls.push(email);
        await new Promise((r) => setTimeout(r, 1));
        return this.destinationResult(email);
      },
      express: {
        session: async (_email, expected) =>
          this.sessionResult(expected) === "ok"
            ? { kind: "ok", session: { address: expected, headers: {} } }
            : { kind: "wallet-mismatch" },
        signTx: async (session, tx) => {
          tx.sign([this.wallets.get(session.address.toBase58())!.kp]);
          this.signed += 1;
          return null;
        },
      },
      entityKeys: async () => this.entityKeys,
      destinationMints: async () => this.destinationMints,
      lookupTable: async (key) =>
        this.tables.find((t) => t.key.equals(key)) ?? null,
      migrate: async (body: any) => {
        this.bodies.push(body);
        const queue = this.responses.get(body.sourceWallet) ?? [];
        const next = queue.shift();
        if (!next) throw new Error("no reply queued");
        return next(body);
      },
      chain: this.chain(),
      sendOptions: {
        pollMs: 0,
        resendEvery: 2,
        maxPollErrors: 2,
        sleep: async () => {},
      },
      pacer: { take: async () => {} },
      log: { append: (e) => this.events.push(e) },
      manual: (m) => this.manual.push(m),
      settleMs: 0,
      settleReads: 2,
      sleep: async () => {},
      ...over,
    };
  }

  walletEvents() {
    return this.events.filter((e) => e.event === "wallet") as Extract<
      RunEvent,
      { event: "wallet" }
    >[];
  }
}

const run = (world: World, rows: MagicWalletRow[], over = {}) => {
  const stop = new StopFlag();
  return runCommit(world.deps(over), rows, 3, stop).then((counts) => ({
    counts,
    stop,
  }));
};

describe("runCommit", () => {
  it("leaves an empty wallet alone", async () => {
    const world = new World();
    const row = world.add(empty());
    const { counts } = await run(world, [row]);
    expect(counts["already-migrated"]).to.equal(1);
    expect(world.destinationCalls).to.deep.equal([]);
    expect(world.bodies).to.deep.equal([]);
    expect(world.walletEvents()[0].reason).to.equal(undefined);
  });

  it("skips a wallet that holds only dust and says below minUsd", async () => {
    const world = new World();
    const row = world.add({
      ...empty(),
      lamports: 1000 as Lamports,
      tokens: [hnt(0.1)],
    });
    const { counts } = await run(world, [row]);
    expect(counts.skipped).to.equal(1);
    expect(counts["already-migrated"]).to.equal(0);
    expect(world.walletEvents()[0].reason).to.equal("below minUsd ($1)");
    expect(world.bodies).to.deep.equal([]);
  });

  it("fails only the wallet whose owner Express refuses", async () => {
    const world = new World();
    const rows = [world.add(funded(), "a@x.io"), world.add(funded(), "b@x.io")];
    world.replies(rows[1].magicWallet, () =>
      response([endpointTx(rows[1].magicWallet)])
    );
    const deps = world.deps();
    const session = deps.express.session;
    deps.express.session = async (email, expected) =>
      expected.equals(rows[0].magicWallet)
        ? { kind: "error", step: "wallet", status: 401 }
        : session(email, expected);
    const stop = new StopFlag();
    const counts = await runCommit(deps, rows, 1, stop);
    expect(stop.reason).to.equal(null);
    expect(counts.failed).to.equal(1);
    expect(counts.migrated).to.equal(1);
    expect(world.walletEvents()[0].reason).to.equal("express wallet 401");
  });

  it("migrates a single tx through RPC and checks the wallet after", async () => {
    const world = new World();
    const row = world.add(funded());
    world.replies(row.magicWallet, () =>
      response([endpointTx(row.magicWallet)])
    );
    const { counts } = await run(world, [row]);
    expect(counts.migrated).to.equal(1);
    expect(world.routes).to.deep.equal(["rpc"]);
    expect(world.bodies[0].destinationWallet).to.equal(world.dest.toBase58());
    const bundle = world.events.find((e) => e.event === "bundle");
    expect(bundle).to.include({ outcome: "landed", call: 1, txs: 1 });
  });

  it("writes the endpoint's warnings to the run log", async () => {
    const world = new World();
    const row = world.add(funded());
    const warning = "Hotspot abc: a note from the endpoint.";
    world.replies(row.magicWallet, () =>
      response([endpointTx(row.magicWallet)], { warnings: [warning] })
    );
    const { counts } = await run(world, [row]);
    expect(counts.migrated).to.equal(1);
    expect(world.events.filter((e) => e.event === "warning")).to.deep.equal([
      {
        event: "warning",
        owner: row.magicWallet.toBase58(),
        destination: world.dest.toBase58(),
        call: 1,
        warnings: [warning],
      },
    ]);
  });

  it("keeps only the text warnings of a response", async () => {
    const world = new World();
    const row = world.add(funded());
    world.replies(row.magicWallet, () =>
      response([endpointTx(row.magicWallet)], { warnings: [7, "w", null] })
    );
    await run(world, [row]);
    expect(
      world.events.filter((e) => e.event === "warning").map((e) => e.warnings)
    ).to.deep.equal([["w"]]);
    const other = new World();
    const next = other.add(funded());
    other.replies(next.magicWallet, () =>
      response([endpointTx(next.magicWallet)], { warnings: "not a list" })
    );
    await run(other, [next]);
    expect(other.events.filter((e) => e.event === "warning")).to.deep.equal([]);
  });

  it("writes no warning event for a response without warnings", async () => {
    const world = new World();
    const row = world.add(funded());
    world.replies(row.magicWallet, () =>
      response([endpointTx(row.magicWallet)])
    );
    await run(world, [row]);
    expect(world.events.filter((e) => e.event === "warning")).to.deep.equal([]);
  });

  it("sends a tipped response as a bundle and follows nextParams with our wallets pinned", async () => {
    const world = new World();
    world.landOnSend = false;
    const row = world.add(funded());
    const src = row.magicWallet;
    world.replies(
      src,
      () =>
        response([endpointTx(src), endpointTx(src)], {
          tip: true,
          next: {
            sourceWallet: "evil",
            destinationWallet: "evil",
            tokens: [{ mint: HNT, amount: "1" }],
          },
        }),
      () => {
        world.wallets.get(src.toBase58())!.state = empty();
        return response([]);
      }
    );
    const deps = world.deps({
      chain: {
        ...world.chain(),
        signatureStatuses: async (sigs) =>
          sigs.map(() => ({ err: null, confirmationStatus: "confirmed" })),
      },
    });
    const counts = await runCommit(deps, [row], 1, new StopFlag());
    expect(world.routes).to.deep.equal(["bundle"]);
    expect(world.bodies[1]).to.deep.equal({
      sourceWallet: src.toBase58(),
      destinationWallet: world.dest.toBase58(),
      tokens: [{ mint: HNT, amount: "1" }],
    });
    expect(counts.migrated).to.equal(1);
  });

  it("fails several txs without a tip and sends nothing", async () => {
    const world = new World();
    const row = world.add(funded());
    const src = row.magicWallet;
    world.replies(src, () => response([endpointTx(src), endpointTx(src)]));
    const { counts } = await run(world, [row]);
    expect(counts.failed).to.equal(1);
    expect(world.walletEvents()[0].reason).to.equal("response: no tip");
    expect(world.signed).to.equal(0);
    expect(world.sent).to.deep.equal([]);
  });

  it("puts a tx with another fee payer on the manual list unsigned", async () => {
    const world = new World();
    const row = world.add(funded());
    const src = row.magicWallet;
    world.replies(src, () => response([endpointTx(src, Keypair.generate())]));
    const { counts } = await run(world, [row]);
    expect(counts.manual).to.equal(1);
    expect(world.manual[0]).to.deep.equal({
      line: row.line,
      owner: src.toBase58(),
      reason: "vet fee-payer",
    });
    expect(world.signed).to.equal(0);
  });

  it("vets every tx before it signs any", async () => {
    const world = new World();
    const row = world.add(funded());
    const src = row.magicWallet;
    world.replies(src, () =>
      response([endpointTx(src), endpointTx(src, Keypair.generate())], {
        tip: true,
      })
    );
    await run(world, [row]);
    expect(world.signed).to.equal(0);
    expect(world.sent).to.deep.equal([]);
  });

  it("puts a tx that pays another account on the manual list unsigned", async () => {
    const world = new World();
    const row = world.add(funded());
    const src = row.magicWallet;
    const thief = Keypair.generate().publicKey;
    world.replies(src, () =>
      response([endpointTx(src), endpointTx(src, feePayer, thief)], {
        tip: true,
      })
    );
    const { counts } = await run(world, [row]);
    expect(counts.manual).to.equal(1);
    expect(world.manual[0]).to.deep.equal({
      line: row.line,
      owner: src.toBase58(),
      reason:
        "recipient: tx 2 ix 1 system transfer: the source pays an account that is not the destination",
    });
    expect(world.signed).to.equal(0);
    expect(world.sent).to.deep.equal([]);
  });

  it("checks a new mini fanout against the split it read for the wallet", async () => {
    const programId = new PublicKey(
      "mfanLprNnaiP4RX9Zz1BMcDosYHCqnG24H1fMEbi9Gn"
    );
    const asset = Keypair.generate().publicKey;
    const oldFanout = Keypair.generate().publicKey;
    const newFanout = Keypair.generate().publicKey;
    const u32 = (n: number) => {
      const b = Buffer.alloc(4);
      b.writeUInt32LE(n);
      return b;
    };
    const meta = (pubkey: PublicKey, isSigner = false) => ({
      pubkey,
      isSigner,
      isWritable: true,
    });
    // close_mini_fanout_v0, then initialize_mini_fanout_v0 with one share of
    // weight 100 for the destination, the hotspot as seed and no pre task,
    // then update_compression_destination_v0 to the new mini fanout.
    const swap = (source: PublicKey) => {
      const tx = new VersionedTransaction(
        new TransactionMessage({
          payerKey: feePayer.publicKey,
          recentBlockhash: blockhash,
          instructions: [
            new TransactionInstruction({
              programId,
              keys: [meta(source, true), meta(oldFanout)],
              data: Buffer.from([109, 146, 148, 131, 197, 10, 203, 100]),
            }),
            new TransactionInstruction({
              programId,
              keys: [
                meta(feePayer.publicKey, true),
                meta(destination),
                meta(feePayer.publicKey),
                meta(newFanout),
                meta(TASK_QUEUE_ID),
                meta(feePayer.publicKey),
                meta(HNT_MINT),
              ],
              data: Buffer.concat([
                Buffer.from([12, 208, 96, 31, 251, 243, 182, 247]),
                u32(0),
                u32(1),
                destination.toBuffer(),
                Buffer.from([0]),
                u32(100),
                u32(32),
                asset.toBuffer(),
                Buffer.from([0]),
              ]),
            }),
            new TransactionInstruction({
              programId: new PublicKey(
                "1azyuavdMyvsivtNxPoz6SucD18eDHeXzFCUPq5XU7w"
              ),
              keys: [
                meta(recipientKey(HNT_LAZY_DISTRIBUTOR, asset)[0]),
                meta(source, true),
                meta(newFanout),
              ],
              data: Buffer.from([117, 200, 55, 44, 62, 195, 201, 81]),
            }),
          ],
        }).compileToV0Message()
      );
      tx.sign([feePayer]);
      return Buffer.from(tx.serialize()).toString("base64");
    };
    const world = new World();
    const add = (email: string, shareOf: (source: PublicKey) => PublicKey) => {
      const state = funded();
      const row = world.add(state, email);
      state.splits = [
        {
          asset: asset.toBase58(),
          fanout: oldFanout.toBase58(),
          owner: row.magicWallet.toBase58(),
          rentRefund: row.magicWallet.toBase58(),
          lamports: 5_000_000 as Lamports,
          tokenAccountLamports: 2_039_280 as Lamports,
          tokenAmount: "0",
          numShares: 1,
          shares: [
            {
              wallet: shareOf(row.magicWallet).toBase58(),
              kind: "share",
              amount: "100",
            },
          ],
          schedule: "",
          preTaskUrl: null,
          preTaskSigner: null,
        },
      ];
      world.replies(row.magicWallet, () => response([swap(row.magicWallet)]));
      return row;
    };
    const partner = Keypair.generate().publicKey;
    const rows = [
      add("a@x.io", (source) => source),
      add("b@x.io", () => partner),
    ];
    const { counts } = await run(world, rows);
    expect(counts.migrated).to.equal(1);
    expect(counts.manual).to.equal(1);
    expect(world.manual[0]).to.deep.equal({
      line: rows[1].line,
      owner: rows[1].magicWallet.toBase58(),
      reason:
        "recipient: tx 1 ix 2 mini-fanout initialize_mini_fanout_v0: the shares are not the shares of the closed mini fanout, with the destination for the source",
    });
    expect(world.signed).to.equal(1);
  });

  describe("lookup tables", () => {
    const table = (addresses: PublicKey[]) =>
      new AddressLookupTableAccount({
        key: Keypair.generate().publicKey,
        state: {
          deactivationSlot: BigInt("18446744073709551615"),
          lastExtendedSlot: 0,
          lastExtendedSlotStartIndex: 0,
          authority: undefined,
          addresses,
        },
      });

    it("reads the table a tx names and checks the recipient in it", async () => {
      const world = new World();
      const rows = [world.add(funded()), world.add(funded(), "b@x.io")];
      const thief = Keypair.generate().publicKey;
      world.tables = [table([destination]), table([thief])];
      world.replies(rows[0].magicWallet, () =>
        response([
          endpointTx(rows[0].magicWallet, feePayer, destination, world.tables),
        ])
      );
      world.replies(rows[1].magicWallet, () =>
        response([
          endpointTx(rows[1].magicWallet, feePayer, thief, world.tables),
        ])
      );
      const { counts } = await run(world, rows);
      expect(counts.migrated).to.equal(1);
      expect(counts.manual).to.equal(1);
      expect(world.manual[0].reason).to.equal(
        "recipient: tx 1 ix 1 system transfer: the source pays an account that is not the destination"
      );
      expect(world.signed).to.equal(1);
    });

    it("puts a tx whose table is not on chain on the manual list unsigned", async () => {
      const world = new World();
      const row = world.add(funded());
      const src = row.magicWallet;
      const missing = table([destination]);
      world.replies(src, () =>
        response([endpointTx(src, feePayer, destination, [missing])])
      );
      const { counts } = await run(world, [row]);
      expect(counts.manual).to.equal(1);
      expect(world.manual[0].reason).to.equal(
        `recipient: lookup table ${missing.key.toBase58()} not found`
      );
      expect(world.signed).to.equal(0);
      expect(world.sent).to.deep.equal([]);
    });

    it("fails the wallet unsigned when the table read fails", async () => {
      const world = new World();
      const row = world.add(funded());
      const src = row.magicWallet;
      world.replies(src, () =>
        response([
          endpointTx(src, feePayer, destination, [table([destination])]),
        ])
      );
      const { counts } = await run(world, [row], {
        lookupTable: async () => {
          throw new Error("rpc down");
        },
      });
      expect(counts.failed).to.equal(1);
      expect(world.walletEvents()[0].reason).to.equal("lookup table: rpc down");
      expect(world.signed).to.equal(0);
      expect(world.sent).to.deep.equal([]);
    });
  });

  it("stops the run on a rate limit and skips the rest", async () => {
    const world = new World();
    const rows = [
      world.add(funded(), "a@x.io"),
      world.add(funded(), "b@x.io"),
      world.add(funded(), "c@x.io"),
    ];
    for (const r of rows)
      world.replies(r.magicWallet, () => ({
        status: 429,
        data: { code: "RATE_LIMITED" },
      }));
    const { counts, stop } = await run(world, rows, {
      pacer: new Pacer(3600, Date.now, async () => {}),
    });
    expect(stop.reason).to.equal("rate-limited");
    expect(counts.skipped).to.equal(3);
    expect(world.events.filter((e) => e.event === "stop")).to.have.length(1);
  });

  it("stops before signing when the fee payer is below the floor", async () => {
    const world = new World();
    world.balance = LAMPORTS_PER_SOL - 1;
    const row = world.add(funded());
    world.replies(row.magicWallet, () =>
      response([endpointTx(row.magicWallet)])
    );
    const { counts, stop } = await run(world, [row]);
    expect(stop.reason).to.equal("fee payer below floor");
    expect(counts.skipped).to.equal(1);
    expect(world.signed).to.equal(0);
  });

  it("parks a wallet at the call cap", async () => {
    const world = new World();
    world.landOnSend = false;
    const row = world.add(funded());
    const more = () => response([], { next: { tokens: [] } });
    world.replies(row.magicWallet, more, more, more);
    const { counts } = await run(world, [row], { maxCallsPerWallet: 2 });
    expect(counts.skipped).to.equal(1);
    expect(world.walletEvents()[0].reason).to.equal("call cap");
    expect(world.bodies).to.have.length(2);
  });

  it("looks up one destination per email, even across workers", async () => {
    const world = new World();
    const rows = [world.add(funded()), world.add(funded())];
    for (const r of rows)
      world.replies(r.magicWallet, () => response([endpointTx(r.magicWallet)]));
    const { counts } = await run(world, rows);
    expect(world.destinationCalls).to.deep.equal(["a@x.io"]);
    expect(counts.migrated).to.equal(2);
  });

  it("sends a Token-2022 token of value in the migrate call", async () => {
    const world = new World();
    const t22 = Keypair.generate().publicKey.toBase58();
    prices.set(t22, { usd: 5, liquidity: 1e6 });
    const row = world.add({
      ...empty(),
      tokens: [
        hnt(0, { mint: t22, program: "token-2022", amount: "100000000" }),
      ],
    });
    world.replies(row.magicWallet, () =>
      response([endpointTx(row.magicWallet)])
    );
    const { counts } = await run(world, [row]);
    prices.delete(t22);
    expect(counts.migrated).to.equal(1);
    expect(world.manual).to.deep.equal([]);
    expect(world.bodies[0].tokens).to.deep.equal([
      { mint: t22, amount: "100000000" },
    ]);
  });

  it("lists a Token-2022 account that is not the wallet's ATA as a leftover", async () => {
    const world = new World();
    const t22 = Keypair.generate().publicKey.toBase58();
    prices.set(t22, { usd: 5, liquidity: 1e6 });
    const row = world.add({
      ...empty(),
      tokens: [
        hnt(0, {
          mint: t22,
          program: "token-2022",
          amount: "100000000",
          associated: false,
        }),
      ],
    });
    const { counts } = await run(world, [row]);
    prices.delete(t22);
    expect(counts.manual).to.equal(1);
    expect(world.manual[0].reason).to.equal(
      "leftovers: 1 token-2022-not-movable"
    );
    expect(world.bodies).to.deep.equal([]);
  });

  it("ignores a dust Token-2022 token: no leftover, no manual row", async () => {
    const world = new World();
    const t22 = Keypair.generate().publicKey.toBase58();
    prices.set(t22, { usd: 5, liquidity: 1e6 });
    const overview = {
      ...empty(),
      tokens: [hnt(0, { mint: t22, program: "token-2022", amount: "1000000" })],
    };
    const dry = dryRunReading(overview, prices, { minUsd: 0, edgeUsd: 1 });
    expect(dry.classification.status).to.equal("already-migrated");
    expect(dry.leftovers).to.equal(null);
    const { counts } = await run(world, [world.add(overview)]);
    expect(counts["already-migrated"]).to.equal(1);
    expect(world.manual).to.deep.equal([]);
    expect(world.bodies).to.deep.equal([]);
    prices.delete(t22);
  });

  it("sends a Core asset that is not a Helium one in the migrate call", async () => {
    const world = new World();
    const asset = coreAsset();
    const row = world.add({ ...empty(), assets: [asset] });
    world.replies(row.magicWallet, () =>
      response([endpointTx(row.magicWallet)])
    );
    const { counts } = await run(world, [row]);
    expect(counts.migrated).to.equal(1);
    expect(world.manual).to.deep.equal([]);
    expect(world.bodies[0].coreAssets).to.deep.equal([asset.id]);
  });

  it("lists a frozen Core asset and an NFT of another standard as leftovers", async () => {
    const world = new World();
    const row = world.add({
      ...empty(),
      assets: [
        coreAsset({ frozen: true }),
        coreAsset({ interface: "ProgrammableNFT" }),
      ],
    });
    const { counts } = await run(world, [row]);
    expect(counts.manual).to.equal(1);
    expect(world.manual[0].reason).to.equal("leftovers: 2 nft");
    expect(world.bodies).to.deep.equal([]);
  });

  it("puts an Express wallet mismatch on the manual list", async () => {
    const world = new World();
    world.sessionResult = () => "wallet-mismatch";
    const row = world.add(funded());
    const { counts } = await run(world, [row]);
    expect(counts.manual).to.equal(1);
    expect(world.manual[0].reason).to.equal("express wallet-mismatch");
    expect(world.destinationCalls).to.deep.equal([]);
  });

  it("opens a new Express session once when a sign hits an expired one", async () => {
    const world = new World();
    const row = world.add(funded());
    world.replies(row.magicWallet, () =>
      response([endpointTx(row.magicWallet)])
    );
    const base = world.deps();
    let sessions = 0;
    let expired = true;
    const { counts, stop } = await run(world, [row], {
      express: {
        session: async (email: string, expected: PublicKey) => {
          sessions += 1;
          return base.express.session(email, expected);
        },
        signTx: async (session: any, tx: VersionedTransaction) => {
          if (expired) {
            expired = false;
            return { kind: "auth", step: "sign", status: 401 };
          }
          return base.express.signTx(session, tx);
        },
      },
    });
    expect(stop.reason).to.equal(null);
    expect(sessions).to.equal(2);
    expect(counts.migrated).to.equal(1);
  });

  it("migrates an unpriced happy-path token instead of calling it done", async () => {
    const world = new World();
    world.prices = new Map([[SOL_MINT, prices.get(SOL_MINT)!]]);
    const row = world.add({ ...empty(), tokens: [hnt(10)] });
    world.replies(row.magicWallet, () =>
      response([endpointTx(row.magicWallet)])
    );
    const { counts } = await run(world, [row]);
    expect(counts.migrated).to.equal(1);
    expect(world.bodies).to.have.length(1);
  });

  it("fails the wallet, not the run, when the new session errors", async () => {
    const world = new World();
    const row = world.add(funded());
    world.replies(row.magicWallet, () =>
      response([endpointTx(row.magicWallet)])
    );
    const base = world.deps();
    let sessions = 0;
    const { counts, stop } = await run(world, [row], {
      express: {
        session: async (email: string, expected: PublicKey) =>
          ++sessions === 1
            ? base.express.session(email, expected)
            : { kind: "error", step: "wallet", status: 503 },
        signTx: async () => ({ kind: "auth", step: "sign", status: 401 }),
      },
    });
    expect(stop.reason).to.equal(null);
    expect(counts.failed).to.equal(1);
    expect(world.walletEvents()[0].reason).to.equal("express wallet 503");
  });

  it("stops the run when the new session fails auth too", async () => {
    const world = new World();
    const row = world.add(funded());
    world.replies(row.magicWallet, () =>
      response([endpointTx(row.magicWallet)])
    );
    const base = world.deps();
    let sessions = 0;
    const { counts, stop } = await run(world, [row], {
      express: {
        session: async (email: string, expected: PublicKey) =>
          ++sessions === 1
            ? base.express.session(email, expected)
            : { kind: "auth", step: "oauth", status: 401 },
        signTx: async () => ({ kind: "auth", step: "sign", status: 401 }),
      },
    });
    expect(stop.reason).to.equal("express auth at oauth");
    expect(counts.skipped).to.equal(1);
    expect(world.sent).to.deep.equal([]);
  });

  it("stops the run when the renewed session fails auth at sign too", async () => {
    const world = new World();
    const row = world.add(funded());
    world.replies(row.magicWallet, () =>
      response([endpointTx(row.magicWallet)])
    );
    const base = world.deps();
    let sessions = 0;
    const { counts, stop } = await run(world, [row], {
      express: {
        session: async (email: string, expected: PublicKey) => {
          sessions++;
          return base.express.session(email, expected);
        },
        signTx: async () => ({ kind: "auth", step: "sign", status: 401 }),
      },
    });
    expect(sessions).to.equal(2);
    expect(stop.reason).to.equal("express auth at sign");
    expect(counts.skipped).to.equal(1);
    expect(world.sent).to.deep.equal([]);
  });

  it("fails a wallet whose send expired, keeping the signatures", async () => {
    const world = new World();
    world.landOnSend = false;
    const row = world.add(funded());
    world.replies(row.magicWallet, () =>
      response([endpointTx(row.magicWallet)])
    );
    const { counts } = await run(world, [row]);
    expect(counts.failed).to.equal(1);
    const bundle = world.events.find((e) => e.event === "bundle") as Extract<
      RunEvent,
      { event: "bundle" }
    >;
    expect(bundle.outcome).to.equal("expired");
    expect(bundle.signatures).to.have.length(1);
  });

  it("fails a wallet that still holds value after the last call", async () => {
    const world = new World();
    world.landOnSend = false;
    const row = world.add(funded());
    world.replies(
      row.magicWallet,
      () => response([]),
      () => response([])
    );
    const { counts } = await run(world, [row]);
    expect(counts.failed).to.equal(1);
    expect(world.bodies).to.have.length(2);
    expect(world.walletEvents()[0].reason).to.equal(
      "work left after the last call"
    );
  });

  it("runs a second round from a fresh read for SOL refunded after round 1", async () => {
    const world = new World();
    const row = world.add(funded());
    let lands = 0;
    world.afterLand = (w) => {
      if (++lands === 1)
        w.state = { ...empty(), lamports: 2039280 as Lamports };
    };
    world.replies(
      row.magicWallet,
      () => response([endpointTx(row.magicWallet)]),
      () => response([endpointTx(row.magicWallet)])
    );
    const { counts } = await run(world, [row], { minUsd: 0 });
    expect(counts.migrated).to.equal(1);
    expect(world.bodies).to.have.length(2);
    expect(world.bodies[1].tokens).to.deep.equal([
      { mint: SOL_MINT, amount: "2039280" },
    ]);
  });

  describe("destination token accounts", () => {
    // The token group the endpoint builds when the destination has no token
    // account: the fee payer pays for the new one and gets the rent back.
    const tokenTx = (source: PublicKey) => {
      const sourceAta = getAssociatedTokenAddressSync(HNT_MINT, source, true);
      const destAta = getAssociatedTokenAddressSync(
        HNT_MINT,
        destination,
        true
      );
      const tx = new VersionedTransaction(
        new TransactionMessage({
          payerKey: feePayer.publicKey,
          recentBlockhash: blockhash,
          instructions: [
            createAssociatedTokenAccountIdempotentInstruction(
              feePayer.publicKey,
              destAta,
              destination,
              HNT_MINT
            ),
            createTransferCheckedInstruction(
              sourceAta,
              HNT_MINT,
              destAta,
              source,
              7,
              8
            ),
            createCloseAccountInstruction(
              sourceAta,
              feePayer.publicKey,
              source
            ),
          ],
        }).compileToV0Message()
      );
      tx.sign([feePayer]);
      return Buffer.from(tx.serialize()).toString("base64");
    };

    it("takes a fee payer refund for a token account the destination did not have", async () => {
      const world = new World();
      const row = world.add(funded());
      world.replies(row.magicWallet, () =>
        response([tokenTx(row.magicWallet)])
      );
      const { counts } = await run(world, [row]);
      expect(counts.migrated).to.equal(1);
    });

    it("puts a fee payer refund on the manual list when the destination had the token account", async () => {
      const world = new World();
      world.destinationMints = [HNT];
      const row = world.add(funded());
      world.replies(row.magicWallet, () =>
        response([tokenTx(row.magicWallet)])
      );
      const { counts } = await run(world, [row]);
      expect(counts.manual).to.equal(1);
      expect(world.manual[0].reason).to.equal(
        "recipient: tx 1 ix 3 token closeAccount: the rent goes to the fee payer for an account that must refund the destination"
      );
      expect(world.signed).to.equal(0);
      expect(world.sent).to.deep.equal([]);
    });

    it("reads the token accounts of the destination of the wallet", async () => {
      const world = new World();
      const row = world.add(funded());
      world.replies(row.magicWallet, () =>
        response([endpointTx(row.magicWallet)])
      );
      const read: string[] = [];
      await run(world, [row], {
        destinationMints: async (d: PublicKey) => {
          read.push(d.toBase58());
          return [];
        },
      });
      expect(read).to.deep.equal([world.dest.toBase58()]);
    });

    it("fails the wallet unsigned when the read fails", async () => {
      const world = new World();
      const row = world.add(funded());
      world.replies(row.magicWallet, () =>
        response([endpointTx(row.magicWallet)])
      );
      const { counts } = await run(world, [row], {
        destinationMints: async () => {
          throw new Error("rpc down");
        },
      });
      expect(counts.failed).to.equal(1);
      expect(world.walletEvents()[0].reason).to.equal(
        "destination token accounts: rpc down"
      );
      expect(world.signed).to.equal(0);
    });
  });

  describe("hotspots left on the source", () => {
    const tooLarge = "The delegate change does not fit one transaction.";
    const skipped = (key: string) =>
      `Source wallet needs 5000 lamports to close the fanout for hotspot ${key}. Skipped this hotspot. Add SOL to the source wallet and migrate it again.`;

    /** A wallet with value and hotspots. A landed call leaves `left` behind. */
    const withHotspots = (
      world: World,
      keys: string[],
      left: Partial<WalletOverview> = {}
    ) => {
      const assets = keys.map(() => hotspot());
      const row = world.add({ ...funded(), assets });
      world.entityKeys = keys;
      world.afterLand = (w) => {
        w.state = { ...empty(), assets, ...left };
      };
      return row;
    };

    it("puts a wallet on the manual list for a hotspot the endpoint left for a manual migration", async () => {
      const world = new World();
      const row = withHotspots(world, ["ek1"]);
      world.replies(row.magicWallet, () =>
        response([endpointTx(row.magicWallet)], {
          manualHotspots: [{ entityKey: "ek1", reason: tooLarge }],
        })
      );
      const { counts } = await run(world, [row]);
      expect(counts.manual).to.equal(1);
      expect(world.bodies).to.have.length(1);
      expect(world.manual).to.deep.equal([
        {
          line: row.line,
          owner: row.magicWallet.toBase58(),
          reason: `leftovers: 1 endpoint-manual; ek1: ${tooLarge}`,
        },
      ]);
      expect(world.walletEvents()[0]).to.include({
        outcome: "manual",
        destination: world.dest.toBase58(),
      });
    });

    it("ends a wallet with a listed hotspot and a listed token left as manual, with no new call", async () => {
      const world = new World();
      const row = withHotspots(world, ["ek1"], { tokens: [hnt(10)] });
      world.replies(row.magicWallet, () =>
        response([endpointTx(row.magicWallet)], {
          manualHotspots: [{ entityKey: "ek1", reason: tooLarge }],
          manualAssets: [{ id: HNT, kind: "token", reason: "transfer hook" }],
        })
      );
      const { counts } = await run(world, [row]);
      expect(counts.manual).to.equal(1);
      expect(counts.failed).to.equal(0);
      expect(world.bodies).to.have.length(1);
    });

    // The endpoint's last cron teardown group with a transfer of SOL:
    // close_entity_claim_cron_v0 with the fee payer as payer, the destination
    // as rent_refund and the source as user_authority.
    const teardownTx = (source: PublicKey) => {
      const tx = new VersionedTransaction(
        new TransactionMessage({
          payerKey: feePayer.publicKey,
          recentBlockhash: blockhash,
          instructions: [
            SystemProgram.transfer({
              fromPubkey: source,
              toPubkey: destination,
              lamports: 1,
            }),
            new TransactionInstruction({
              programId: new PublicKey(
                "hcrLPFgFUY6sCUKzqLWxXx5bntDiDCrAZVcrXfx9AHu"
              ),
              keys: [
                {
                  pubkey: feePayer.publicKey,
                  isSigner: true,
                  isWritable: true,
                },
                { pubkey: destination, isSigner: false, isWritable: true },
                { pubkey: source, isSigner: true, isWritable: true },
              ],
              data: Buffer.from([224, 5, 69, 48, 156, 173, 52, 119]),
            }),
          ],
        }).compileToV0Message()
      );
      tx.sign([feePayer]);
      return Buffer.from(tx.serialize()).toString("base64");
    };
    const autoClaimRemoved =
      "auto-claim removed for hotspots left on the source";

    it("says that auto-claim is removed when a landed call closed the claim cron of a wallet with a hotspot left", async () => {
      const world = new World();
      const row = withHotspots(world, ["ek1"]);
      world.replies(row.magicWallet, () =>
        response([teardownTx(row.magicWallet)], {
          manualHotspots: [{ entityKey: "ek1", reason: tooLarge }],
        })
      );
      const { counts } = await run(world, [row]);
      expect(counts.manual).to.equal(1);
      expect(world.manual.map((m) => m.reason)).to.deep.equal([
        `leftovers: 1 endpoint-manual; ek1: ${tooLarge}; ${autoClaimRemoved}`,
      ]);
    });

    it("ends a wallet whose hotspots left are all for a manual migration at the first settle read", async () => {
      const world = new World();
      const row = withHotspots(world, ["ek1"]);
      world.replies(row.magicWallet, () =>
        response([endpointTx(row.magicWallet)], {
          manualHotspots: [{ entityKey: "ek1", reason: tooLarge }],
        })
      );
      const assess = world.deps().assess;
      let settleReads = 0;
      const { counts } = await run(world, [row], {
        settleReads: 3,
        assess: async (owner: PublicKey) => {
          if (world.bodies.length > 0) settleReads++;
          return assess(owner);
        },
      });
      expect(counts.manual).to.equal(1);
      expect(settleReads).to.equal(1);
    });

    it("names the hotspots left for a manual migration when round 2 leaves work", async () => {
      const world = new World();
      world.landOnSend = false;
      const row = world.add({ ...funded(), assets: [hotspot()] });
      world.entityKeys = ["ek1"];
      const reply = () =>
        response([], {
          manualHotspots: [{ entityKey: "ek1", reason: tooLarge }],
        });
      world.replies(row.magicWallet, reply, reply);
      const { counts } = await run(world, [row]);
      expect(counts.failed).to.equal(1);
      expect(world.bodies).to.have.length(2);
      expect(world.walletEvents()[0].reason).to.include(
        `manual: ek1: ${tooLarge}`
      );
      expect(world.manual.map((m) => m.reason)).to.deep.equal([
        `leftovers: 1 endpoint-manual; ek1: ${tooLarge}`,
      ]);
    });

    it("says that auto-claim is removed on the manual row when round 2 leaves work", async () => {
      const world = new World();
      const row = withHotspots(world, ["ek1"], { tokens: [hnt(10)] });
      const reply = () =>
        response([teardownTx(row.magicWallet)], {
          manualHotspots: [{ entityKey: "ek1", reason: tooLarge }],
        });
      world.replies(row.magicWallet, reply, reply);
      const { counts } = await run(world, [row]);
      expect(counts.failed).to.equal(1);
      expect(world.manual.map((m) => m.reason)).to.deep.equal([
        `leftovers: 1 endpoint-manual; ek1: ${tooLarge}; ${autoClaimRemoved}`,
      ]);
    });

    describe("a manual row after a landed cron teardown", () => {
      const next = { tokens: [{ mint: HNT, amount: "1" }] };
      /** Call 1 lands the teardown. Call 2 answers with `second`. */
      const afterTeardown = async (
        second: (source: PublicKey) => string,
        over: Partial<World> = {}
      ) => {
        const world = Object.assign(new World(), over);
        const row = withHotspots(world, ["ek1"], { tokens: [hnt(10)] });
        const src = row.magicWallet;
        world.replies(
          src,
          () => response([teardownTx(src)], { next }),
          () => response([second(src)])
        );
        const { counts } = await run(world, [row]);
        expect(counts.manual).to.equal(1);
        expect(world.sent).to.have.length(1);
        return world.manual.map((m) => m.reason);
      };

      it("says that auto-claim is removed when a later call fails", async () => {
        const world = new World();
        const row = withHotspots(world, ["ek1"], { tokens: [hnt(10)] });
        const src = row.magicWallet;
        world.replies(src, () => response([teardownTx(src)], { next }));
        const { counts } = await run(world, [row]);
        expect(counts.failed).to.equal(1);
        expect(world.walletEvents()[0].reason).to.equal(
          `migrate: no reply queued; ${autoClaimRemoved}`
        );
      });

      it("says that auto-claim is removed when a later call fails the vet", async () => {
        expect(
          await afterTeardown((src) => endpointTx(src, Keypair.generate()))
        ).to.deep.equal([`vet fee-payer; ${autoClaimRemoved}`]);
      });

      it("says that auto-claim is removed when a later call names a lookup table that is not on chain", async () => {
        const missing = new AddressLookupTableAccount({
          key: Keypair.generate().publicKey,
          state: {
            deactivationSlot: BigInt("18446744073709551615"),
            lastExtendedSlot: 0,
            lastExtendedSlotStartIndex: 0,
            authority: undefined,
            addresses: [destination],
          },
        });
        expect(
          await afterTeardown((src) =>
            endpointTx(src, feePayer, destination, [missing])
          )
        ).to.deep.equal([
          `recipient: lookup table ${missing.key.toBase58()} not found; ${autoClaimRemoved}`,
        ]);
      });

      it("says that auto-claim is removed when a later call pays another account", async () => {
        const thief = Keypair.generate().publicKey;
        expect(
          await afterTeardown((src) => endpointTx(src, feePayer, thief))
        ).to.deep.equal([
          `recipient: tx 1 ix 1 system transfer: the source pays an account that is not the destination; ${autoClaimRemoved}`,
        ]);
      });
    });

    it("counts a listed hotspot from each call of the chain", async () => {
      const world = new World();
      world.landOnSend = false;
      const row = withHotspots(world, ["ek1", "ek2"]);
      const src = row.magicWallet;
      const assets = world.wallets.get(src.toBase58())!.state.assets;
      world.replies(
        src,
        () =>
          response([], {
            manualHotspots: [{ entityKey: "ek1", reason: tooLarge }],
            next: { hotspots: ["ek2"] },
          }),
        () => {
          world.wallets.get(src.toBase58())!.state = { ...empty(), assets };
          return response([], {
            manualHotspots: [{ entityKey: "ek2", reason: tooLarge }],
          });
        }
      );
      const { counts } = await run(world, [row]);
      expect(counts.manual).to.equal(1);
      expect(world.manual[0].reason).to.equal(
        `leftovers: 2 endpoint-manual; ek1: ${tooLarge}; ek2: ${tooLarge}`
      );
    });

    it("fails a wallet for a hotspot the endpoint skipped, with its warning and no new call", async () => {
      const world = new World();
      const row = withHotspots(world, ["ek1", "ek2"]);
      world.replies(row.magicWallet, () =>
        response([endpointTx(row.magicWallet)], {
          manualHotspots: [{ entityKey: "ek1", reason: tooLarge }],
          warnings: ["Hotspot other: a note.", skipped("ek2")],
        })
      );
      const { counts } = await run(world, [row]);
      expect(counts.failed).to.equal(1);
      expect(world.bodies).to.have.length(1);
      expect(world.manual).to.deep.equal([]);
      expect(world.walletEvents()[0]).to.include({
        outcome: "failed",
        reason: `hotspot left on source: ${skipped("ek2")}`,
      });
    });

    it("fails a wallet for a hotspot left without a warning", async () => {
      const world = new World();
      const row = withHotspots(world, ["ek1"]);
      world.replies(row.magicWallet, () =>
        response([endpointTx(row.magicWallet)])
      );
      const { counts } = await run(world, [row]);
      expect(counts.failed).to.equal(1);
      expect(world.bodies).to.have.length(1);
      expect(world.walletEvents()[0].reason).to.equal("hotspot left on source");
    });

    it("fails a wallet that holds a hotspot the endpoint does not list", async () => {
      const world = new World();
      const row = withHotspots(world, ["ek1"]);
      world.replies(row.magicWallet, () => {
        world.entityKeys = [];
        return response([endpointTx(row.magicWallet)], {
          manualHotspots: [{ entityKey: "ek1", reason: tooLarge }],
        });
      });
      const { counts } = await run(world, [row]);
      expect(counts.failed).to.equal(1);
      expect(world.walletEvents()[0].reason).to.equal("hotspot left on source");
    });

    it("runs round 2 for other work without the hotspots left for a manual migration", async () => {
      const world = new World();
      let lands = 0;
      const row = withHotspots(world, ["ek1", "ek2"]);
      const assets = world.wallets.get(row.magicWallet.toBase58())!.state
        .assets;
      world.afterLand = (w) => {
        w.state =
          ++lands === 1
            ? { ...empty(), assets, lamports: 2039280 as Lamports }
            : { ...empty(), assets: [assets[0]] };
        if (lands === 1) world.entityKeys = ["ek1"];
      };
      world.replies(
        row.magicWallet,
        () =>
          response([endpointTx(row.magicWallet)], {
            manualHotspots: [{ entityKey: "ek1", reason: tooLarge }],
          }),
        () => response([endpointTx(row.magicWallet)])
      );
      const { counts } = await run(world, [row], { minUsd: 0 });
      expect(world.bodies).to.have.length(2);
      expect(world.bodies[0].hotspots).to.deep.equal(["ek1", "ek2"]);
      expect(world.bodies[1].hotspots).to.deep.equal([]);
      expect(counts.manual).to.equal(1);
      expect(world.manual[0].reason).to.equal(
        `leftovers: 1 endpoint-manual; ek1: ${tooLarge}`
      );
    });

    it("fails a response whose manualHotspots is not a list of hotspots with a reason", async () => {
      for (const manualHotspots of [
        "ek1",
        [{ entityKey: "ek1" }],
        [{ entityKey: 7, reason: tooLarge }],
        [null],
      ]) {
        const world = new World();
        const row = withHotspots(world, ["ek1"]);
        world.replies(row.magicWallet, () =>
          response([endpointTx(row.magicWallet)], { manualHotspots })
        );
        const { counts } = await run(world, [row]);
        expect(counts.failed).to.equal(1);
        expect(world.walletEvents()[0].reason).to.equal(
          "response: manualHotspots"
        );
        expect(world.signed).to.equal(0);
      }
    });

    it("stops the run when the read of the hotspots left is rate limited", async () => {
      const world = new World();
      const row = withHotspots(world, ["ek1"]);
      world.replies(row.magicWallet, () =>
        response([endpointTx(row.magicWallet)])
      );
      let reads = 0;
      const { counts, stop } = await run(world, [row], {
        entityKeys: async () => {
          if (++reads > 1) throw new RateLimited();
          return ["ek1"];
        },
      });
      expect(stop.reason).to.equal("rate-limited");
      expect(counts.skipped).to.equal(1);
    });
  });

  it("skips every wallet once stopped", async () => {
    const world = new World();
    const row = world.add(funded());
    const stop = new StopFlag();
    stop.stop("operator", world.deps().log);
    const counts = await runCommit(world.deps(), [row], 1, stop);
    expect(counts.skipped).to.equal(1);
    expect(world.bodies).to.deep.equal([]);
  });
});

describe("pendingWork", () => {
  const c = (o: WalletOverview) => classifyWallet(o, prices, { minUsd: 1 });

  it("ignores dust below minUsd", () => {
    const o = { ...empty(), lamports: 1000 as Lamports, tokens: [hnt(0.1)] };
    expect(pendingWork(o, c(o), 1)).to.equal(false);
  });

  it("treats $0 as any value above zero, not as always pending", () => {
    const c0 = (o: WalletOverview) => classifyWallet(o, prices, { minUsd: 0 });
    const dust = { ...empty(), lamports: 1 as Lamports };
    expect(pendingWork(empty(), c0(empty()), 0)).to.equal(false);
    expect(pendingWork(dust, c0(dust), 0)).to.equal(true);
  });

  it("counts a live cron with a claim by wallet, so a rerun ends a partial teardown", () => {
    const o = {
      ...empty(),
      automation: {
        cron: {
          cronJob: Keypair.generate().publicKey.toBase58(),
          removedFromQueue: false,
          schedule: "0 0 * * * *",
          claims: { wallet: 1, entity: 0, other: 0 },
          refundLamports: 3_000_000 as Lamports,
        },
        claimPayerLamports: 0 as Lamports,
      },
    };
    expect(pendingWork(o, c(o), 1)).to.equal(true);
  });

  it("counts a hotspot on the source that pays the source", () => {
    const h = hotspot();
    const o = {
      ...empty(),
      assets: [h],
      rewardDestinations: [
        { asset: h.id, destination: "source", kind: "self" as const },
      ],
    };
    expect(pendingWork(o, c(o), 1)).to.equal(true);
  });

  it("counts SOL and happy-path tokens of value", () => {
    const sol = { ...empty(), lamports: LAMPORTS_PER_SOL as Lamports };
    const tok = { ...empty(), tokens: [hnt(10)] };
    expect(pendingWork(sol, c(sol), 1)).to.equal(true);
    expect(pendingWork(tok, c(tok), 1)).to.equal(true);
  });
});

describe("unpricedMovable", () => {
  const solOnly = new Map([[SOL_MINT, prices.get(SOL_MINT)!]]);

  it("is empty when SOL and every held happy-path token are priced", () => {
    expect(unpricedMovable(funded(), prices)).to.deep.equal([]);
    expect(unpricedMovable(empty(), new Map())).to.deep.equal([]);
  });

  it("throws on SOL held without a SOL price", () => {
    const o = { ...empty(), lamports: 1 as Lamports };
    expect(() => unpricedMovable(o, new Map())).to.throw("no SOL price");
  });

  it("lists an unpriced happy-path token, not an empty or frozen one", () => {
    const held = { ...empty(), tokens: [hnt(10)] };
    const idle = { ...empty(), tokens: [hnt(0), hnt(5, { frozen: true })] };
    expect(unpricedMovable(held, solOnly)).to.deep.equal([HNT]);
    expect(unpricedMovable(idle, solOnly)).to.deep.equal([]);
  });
});

describe("Pacer", () => {
  it("spaces calls evenly across callers", async () => {
    let now = 0;
    const waits: number[] = [];
    const pacer = new Pacer(
      60,
      () => now,
      async (ms) => {
        waits.push(ms);
      }
    );
    await Promise.all([pacer.take(), pacer.take(), pacer.take()]);
    expect(waits).to.deep.equal([60_000, 120_000]);
    now = 500_000;
    await pacer.take();
    expect(waits).to.have.length(2);
  });
});

const wsol = (lamports: number): TokenHolding => ({
  ...hnt(0),
  mint: SOL_MINT,
  amount: String(lamports),
  decimals: 9,
});

describe("wrapped SOL", () => {
  it("sends one SOL entry, the native lamports, and no WSOL entry", () => {
    const overview = {
      ...empty(),
      lamports: 50_000_000 as Lamports,
      tokens: [wsol(1_000_000)],
    };
    const body = migrateRequest(
      {
        owner: Keypair.generate().publicKey.toBase58(),
        overview,
        moveMints: new Set([SOL_MINT, HNT]),
        shape: "tokens",
      },
      [],
      Keypair.generate().publicKey
    );
    expect(body.tokens).to.deep.equal([{ mint: SOL_MINT, amount: "50000000" }]);
  });

  it("sends a SOL entry of zero for a wallet that holds only wrapped SOL", () => {
    const body = migrateRequest(
      {
        owner: Keypair.generate().publicKey.toBase58(),
        overview: { ...empty(), tokens: [wsol(1_000_000)] },
        moveMints: new Set([SOL_MINT, HNT]),
        shape: "tokens",
      },
      [],
      Keypair.generate().publicKey
    );
    expect(body.tokens).to.deep.equal([{ mint: SOL_MINT, amount: "0" }]);
  });

  it("moves a wallet that holds only wrapped SOL", async () => {
    const world = new World();
    const row = world.add({ ...empty(), tokens: [wsol(5 * LAMPORTS_PER_SOL)] });
    world.replies(row.magicWallet, () =>
      response([endpointTx(row.magicWallet)])
    );
    const { counts } = await run(world, [row]);
    expect(counts.migrated).to.equal(1);
    expect(world.manual).to.deep.equal([]);
    expect(world.bodies[0].tokens).to.deep.equal([
      { mint: SOL_MINT, amount: "0" },
    ]);
  });

  it("reads a wallet that holds only wrapped SOL as happy-path in the dry run", () => {
    const overview = { ...empty(), tokens: [wsol(5 * LAMPORTS_PER_SOL)] };
    const options = { minUsd: 0, edgeUsd: 1 };
    expect(classifyWallet(overview, prices, options).status).to.equal(
      "happy-path"
    );
    const dry = dryRunReading(overview, prices, options);
    expect(dry.classification.status).to.equal("happy-path");
    expect(dry.leftovers).to.equal(null);
  });

  it("cannot value wrapped SOL without a SOL price", () => {
    const overview = { ...empty(), tokens: [wsol(5 * LAMPORTS_PER_SOL)] };
    expect(() => unpricedMovable(overview, new Map())).to.throw("no SOL price");
  });

  it("lists a wrapped SOL account that is not the wallet's ATA as a leftover", async () => {
    const world = new World();
    const row = world.add({
      ...empty(),
      tokens: [wsol(5 * LAMPORTS_PER_SOL), wsol(LAMPORTS_PER_SOL)].map((t) => ({
        ...t,
        associated: false,
      })),
    });
    const { counts } = await run(world, [row]);
    expect(counts.manual).to.equal(1);
    expect(world.manual[0].reason).to.equal("leftovers: 2 happy-not-movable");
    expect(world.bodies).to.deep.equal([]);
  });
});

describe("SOL below the destination's rent", () => {
  const freshDestination = (world: World) => ({
    chain: {
      ...world.chain(),
      lamports: async (key: PublicKey) =>
        key.equals(world.dest) ? 0 : 10 * LAMPORTS_PER_SOL,
    },
    minUsd: 0,
  });

  it("leaves the SOL entry out when it cannot fund a new destination", async () => {
    const world = new World();
    const row = world.add({
      ...empty(),
      lamports: 5000 as Lamports,
      tokens: [hnt(10)],
    });
    world.replies(row.magicWallet, () =>
      response([endpointTx(row.magicWallet)])
    );
    await run(world, [row], freshDestination(world));
    expect(world.bodies[0].tokens).to.deep.equal([
      { mint: HNT, amount: String(10 * 1e8) },
    ]);
  });

  it("counts the lamports of the wrapped SOL account toward the rent", async () => {
    const world = new World();
    const row = world.add({
      ...empty(),
      lamports: 5000 as Lamports,
      tokens: [wsol(1000)],
    });
    world.replies(row.magicWallet, () =>
      response([endpointTx(row.magicWallet)])
    );
    const { counts } = await run(world, [row], freshDestination(world));
    expect(counts.migrated).to.equal(1);
    expect(world.bodies[0].tokens).to.deep.equal([
      { mint: SOL_MINT, amount: "5000" },
    ]);
  });

  it("lists SOL dust for a new destination as a leftover", async () => {
    const world = new World();
    const row = world.add({ ...empty(), lamports: 5000 as Lamports });
    const { counts } = await run(world, [row], freshDestination(world));
    expect(counts.manual).to.equal(1);
    expect(world.manual[0].reason).to.equal("leftovers: 1 sol-below-rent");
    expect(world.bodies).to.deep.equal([]);
  });

  it("moves SOL in round 2 once a closed ATA funds the destination", async () => {
    const world = new World();
    const row = world.add({
      ...empty(),
      lamports: 5000 as Lamports,
      tokens: [hnt(10)],
    });
    let landed = false;
    world.afterLand = (w) => {
      if (landed) return;
      landed = true;
      w.state = { ...empty(), lamports: 5000 as Lamports };
    };
    world.replies(
      row.magicWallet,
      () => response([endpointTx(row.magicWallet)]),
      () => response([endpointTx(row.magicWallet)])
    );
    const { counts } = await run(world, [row], {
      minUsd: 0,
      chain: {
        ...world.chain(),
        lamports: async (key: PublicKey) =>
          key.equals(world.dest)
            ? landed
              ? 2_039_280
              : 0
            : 10 * LAMPORTS_PER_SOL,
      },
    });
    expect(counts.migrated).to.equal(1);
    expect(world.manual).to.deep.equal([]);
    expect(world.bodies).to.have.length(2);
    expect(world.bodies[1].tokens).to.deep.equal([
      { mint: SOL_MINT, amount: "5000" },
    ]);
  });

  it("lists SOL dust left after the move when the destination stays empty", async () => {
    const world = new World();
    const row = world.add({
      ...empty(),
      lamports: 5000 as Lamports,
      tokens: [hnt(10)],
    });
    world.afterLand = (w) => {
      w.state = { ...empty(), lamports: 5000 as Lamports };
    };
    world.replies(row.magicWallet, () =>
      response([endpointTx(row.magicWallet)])
    );
    const { counts } = await run(world, [row], freshDestination(world));
    expect(counts.migrated).to.equal(1);
    expect(world.manual.map((m) => m.reason)).to.deep.equal([
      "leftovers: 1 sol-below-rent",
    ]);
    expect(world.bodies).to.have.length(1);
  });

  it("does not list SOL dust below minUsd left with a funded destination", async () => {
    const world = new World();
    const row = world.add(funded());
    world.afterLand = (w) => {
      w.state = { ...empty(), lamports: 5000 as Lamports };
    };
    world.replies(row.magicWallet, () =>
      response([endpointTx(row.magicWallet)])
    );
    const { counts } = await run(world, [row]);
    expect(counts.migrated).to.equal(1);
    expect(world.manual).to.deep.equal([]);
  });

  it("fails the wallet with no migrate call when the destination balance read fails", async () => {
    const world = new World();
    const row = world.add(funded());
    const { counts } = await run(world, [row], {
      chain: {
        ...world.chain(),
        lamports: async (key: PublicKey) => {
          if (key.equals(world.dest)) throw new Error("rpc down");
          return 10 * LAMPORTS_PER_SOL;
        },
      },
    });
    expect(counts.failed).to.equal(1);
    expect(world.walletEvents()[0].reason).to.equal(
      "destination balance: rpc down"
    );
    expect(world.bodies).to.deep.equal([]);
  });

  it("still moves SOL dust to a destination that holds rent", async () => {
    const world = new World();
    const row = world.add({ ...empty(), lamports: 5000 as Lamports });
    world.replies(row.magicWallet, () =>
      response([endpointTx(row.magicWallet)])
    );
    const { counts } = await run(world, [row], { minUsd: 0 });
    expect(counts.migrated).to.equal(1);
    expect(world.bodies[0].tokens).to.deep.equal([
      { mint: SOL_MINT, amount: "5000" },
    ]);
  });
});

describe("leftovers", () => {
  it("lists each hotspot the endpoint left for a manual migration, with its reason", () => {
    const overview = { ...empty(), tokens: [hnt(10, { frozen: true })] };
    const c = classifyWallet(overview, prices, { minUsd: 1 });
    expect(
      leftovers(overview, c, false, [
        { entityKey: "ek1", reason: "Too large." },
        { entityKey: "ek2", reason: "Too large." },
      ])
    ).to.equal(
      "leftovers: 1 happy-not-movable, 2 endpoint-manual; ek1: Too large.; ek2: Too large."
    );
  });

  it("counts a happy-path account that will not move, but not DC", () => {
    const overview = {
      ...empty(),
      tokens: [
        hnt(10, { frozen: true }),
        hnt(10, { associated: false }),
        hnt(10),
        { ...hnt(10), mint: DC_MINT.toBase58(), associated: false },
      ],
    };
    const c = classifyWallet(overview, prices, { minUsd: 1 });
    expect(leftovers(overview, c)).to.equal("leftovers: 2 happy-not-movable");
  });

  it("skips position mints and zero-amount tokens", () => {
    const position = hnt(1, { associated: false });
    const overview: WalletOverview = {
      ...empty(),
      tokens: [position, wsol(0), hnt(0, { associated: false })],
      positions: [
        {
          position: Keypair.generate().publicKey.toBase58(),
          mint: position.mint,
          registrar: Keypair.generate().publicKey.toBase58(),
          amountDepositedNative: "1",
        },
      ],
    };
    const c = classifyWallet(overview, prices, { minUsd: 1 });
    expect(leftovers(overview, c)).to.equal(null);
  });

  it("puts a wallet with only a frozen HNT account on the manual list", async () => {
    const world = new World();
    const row = world.add({ ...empty(), tokens: [hnt(10, { frozen: true })] });
    const { counts } = await run(world, [row]);
    expect(counts.manual).to.equal(1);
    expect(world.manual[0].reason).to.equal("leftovers: 1 happy-not-movable");
  });
});

describe("Express session cascade", () => {
  it("stops the run on auth at the first session", async () => {
    const world = new World();
    const row = world.add(funded());
    const { counts, stop } = await run(world, [row], {
      express: {
        ...world.deps().express,
        session: async () => ({ kind: "auth", step: "oauth", status: 401 }),
      },
    });
    expect(stop.reason).to.equal("express auth at oauth");
    expect(counts.skipped).to.equal(1);
    expect(world.walletEvents()[0].reason).to.equal("express auth");
    expect(world.destinationCalls).to.deep.equal([]);
  });

  it("fails the wallet on an error at the first session", async () => {
    const world = new World();
    const row = world.add(funded());
    const { counts, stop } = await run(world, [row], {
      express: {
        ...world.deps().express,
        session: async () => ({ kind: "error", step: "lookup", status: 500 }),
      },
    });
    expect(stop.reason).to.equal(null);
    expect(counts.failed).to.equal(1);
    expect(world.walletEvents()[0].reason).to.equal("express lookup 500");
    expect(world.walletEvents()[0].destination).to.equal(undefined);
  });
});

describe("bundle id", () => {
  it("records the Jito bundle id in the bundle event", async () => {
    const world = new World();
    const row = world.add(funded());
    const src = row.magicWallet;
    world.replies(src, () =>
      response([endpointTx(src), endpointTx(src)], { tip: true })
    );
    await run(world, [row]);
    const bundle = world.events.find((e) => e.event === "bundle");
    expect(bundle).to.include({ outcome: "landed", bundleId: "bundle-1" });
  });
});

describe("tipAccountsFault", () => {
  it("finds no fault when Jito has the tip accounts of the CLI's list", async () => {
    expect(await tipAccountsFault(new World().chain())).to.equal(null);
  });

  it("names the accounts that are in one list only", async () => {
    const world = new World();
    const added = Keypair.generate().publicKey.toBase58();
    world.tipAccounts = [...liveTipAccounts.slice(1), added];
    expect(await tipAccountsFault(world.chain())).to.equal(
      `Jito tip accounts differ from the CLI's list. Jito only: ${added}. CLI only: 3AVi9Tg9Uo68tJfuvoKvqKNWKkC5wPdSSdeBnizKZ6jT.`
    );
  });

  it("finds a fault when the read of the tip accounts fails", async () => {
    const chain = {
      ...new World().chain(),
      tipAccounts: async () => {
        throw new Error("Jito HTTP 503: no list of tip accounts");
      },
    };
    expect(await tipAccountsFault(chain)).to.equal(
      "Jito tip accounts: Jito HTTP 503: no list of tip accounts"
    );
  });

  it("finds a fault when Jito has fewer tip accounts than the CLI's list", async () => {
    const world = new World();
    world.tipAccounts = liveTipAccounts.slice(0, 7);
    expect(await tipAccountsFault(world.chain())).to.equal(
      "Jito tip accounts differ from the CLI's list. Jito only: none. CLI only: 96gYZGLnJYVFmbjzopPSU6QiEV5fGqZNyN9nmNhvrZU5."
    );
  });
});

describe("commitPreflight", () => {
  it("lets a run start when the tip accounts match and the fee payer holds the floor", async () => {
    const world = new World();
    expect(
      await commitPreflight(world.chain(), feePayer.publicKey, world.balance)
    ).to.equal(null);
  });

  it("stops the run on a tip-account mismatch, before a wallet is touched", async () => {
    const world = new World();
    world.tipAccounts = liveTipAccounts.slice(0, 7);
    expect(
      await commitPreflight(world.chain(), feePayer.publicKey, 0)
    ).to.equal(
      "Jito tip accounts differ from the CLI's list. Jito only: none. CLI only: 96gYZGLnJYVFmbjzopPSU6QiEV5fGqZNyN9nmNhvrZU5. The run does not start: a tip to an account that is not in the CLI's list sends the wallet to the manual list."
    );
    expect(world.bodies).to.deep.equal([]);
    expect(world.sent).to.deep.equal([]);
  });

  it("stops the run when the fee payer holds less than the floor", async () => {
    const world = new World();
    expect(
      await commitPreflight(
        world.chain(),
        feePayer.publicKey,
        world.balance + 1
      )
    ).to.equal(
      `Fee payer ${feePayer.publicKey.toBase58()} holds less than the floor. Fund it first.`
    );
  });
});

describe("dryRunClassification", () => {
  it("reads a wallet with an unpriced movable HNT account as happy-path", () => {
    const overview = { ...empty(), tokens: [hnt(500)] };
    const solOnly = new Map([[SOL_MINT, prices.get(SOL_MINT)!]]);
    expect(classifyWallet(overview, solOnly, { minUsd: 0 }).status).to.equal(
      "already-migrated"
    );
    expect(
      dryRunClassification(overview, solOnly, { minUsd: 0 }).status
    ).to.equal("happy-path");
  });

  it("refuses to value a wallet holding SOL without a SOL price", () => {
    const overview = {
      ...empty(),
      lamports: (5 * LAMPORTS_PER_SOL) as Lamports,
    };
    expect(() =>
      dryRunClassification(overview, new Map(), { minUsd: 0 })
    ).to.throw("SOL has no price");
  });
});

describe("assets the endpoint skipped", () => {
  const hook = { id: HNT, kind: "token", reason: "transfer hook" };

  it("ends a wallet whose only leftover is a listed token as manual", async () => {
    const world = new World();
    world.landOnSend = false;
    const row = world.add({ ...empty(), tokens: [hnt(10)] });
    const reply = () => response([], { manualAssets: [hook] });
    world.replies(row.magicWallet, reply, reply);
    const { counts } = await run(world, [row]);
    expect(counts.manual).to.equal(1);
    expect(counts.failed).to.equal(0);
    expect(world.manual).to.have.length(1);
    expect(world.manual[0].reason).to.include(`${HNT}: transfer hook`);
  });

  it("does not ask again for a listed token on the next call", async () => {
    const world = new World();
    world.landOnSend = false;
    const row = world.add({ ...empty(), tokens: [hnt(10)] });
    const reply = () => response([], { manualAssets: [hook] });
    world.replies(row.magicWallet, reply, reply);
    await run(world, [row]);
    expect(world.bodies).to.have.length(2);
    expect(world.bodies[0].tokens.map((t: any) => t.mint)).to.include(HNT);
    expect(world.bodies[1].tokens.map((t: any) => t.mint)).to.not.include(HNT);
  });

  it("fails a response whose manualAssets is malformed", async () => {
    const world = new World();
    const row = world.add(funded());
    world.replies(row.magicWallet, () =>
      response([], { manualAssets: [{ id: HNT }] })
    );
    const { counts } = await run(world, [row]);
    expect(counts.failed).to.equal(1);
    expect(world.walletEvents()[0].reason).to.equal("response: manualAssets");
  });
});

describe("SOL in a nonce account", () => {
  const locked = (): WalletOverview => ({
    ...empty(),
    lamports: LAMPORTS_PER_SOL as Lamports,
    solLocked: true,
  });

  it("is not pending work and is a leftover", () => {
    const o = locked();
    const c = classifyWallet(o, prices, { minUsd: 1 });
    expect(pendingWork(o, c, 1)).to.equal(false);
    expect(leftovers(o, c, false)).to.include("sol-in-nonce-account");
  });

  it("puts the wallet on the manual list without a migrate call", async () => {
    const world = new World();
    const row = world.add(locked());
    const { counts } = await run(world, [row]);
    expect(counts.manual).to.equal(1);
    expect(world.bodies).to.deep.equal([]);
    expect(world.manual[0].reason).to.include("sol-in-nonce-account");
  });

  it("leaves the SOL entry out of the request", () => {
    const body = migrateRequest(
      {
        owner: Keypair.generate().publicKey.toBase58(),
        overview: { ...locked(), tokens: [hnt(10)] },
        moveMints: new Set([SOL_MINT, HNT]),
        shape: "tokens",
      },
      [],
      Keypair.generate().publicKey
    );
    expect(body.tokens.map((t) => t.mint)).to.deep.equal([HNT]);
  });
});

describe("migrateRequest entry cap", () => {
  it("sends at most 100 tokens and 100 Core assets", () => {
    const tokens = Array.from({ length: 101 }, () =>
      hnt(1, { mint: Keypair.generate().publicKey.toBase58() })
    );
    const body = migrateRequest(
      {
        owner: Keypair.generate().publicKey.toBase58(),
        overview: {
          ...empty(),
          tokens,
          assets: Array.from({ length: 101 }, () => coreAsset()),
        },
        moveMints: new Set(tokens.map((t) => t.mint)),
        shape: "tokens",
      },
      [],
      Keypair.generate().publicKey
    );
    expect(body.tokens).to.have.length(100);
    expect(body.coreAssets).to.have.length(100);
  });

  it("counts the SOL entry within the 100 token entries", () => {
    const tokens = Array.from({ length: 100 }, () =>
      hnt(1, { mint: Keypair.generate().publicKey.toBase58() })
    );
    const body = migrateRequest(
      {
        owner: Keypair.generate().publicKey.toBase58(),
        overview: {
          ...empty(),
          lamports: LAMPORTS_PER_SOL as Lamports,
          tokens,
        },
        moveMints: new Set(tokens.map((t) => t.mint)),
        shape: "tokens",
      },
      [],
      Keypair.generate().publicKey
    );
    expect(body.tokens.map((t) => t.mint)).to.include(SOL_MINT);
    expect(body.tokens.length).to.be.at.most(100);
  });

  it("does not send a listed Core asset again", () => {
    const listed = coreAsset();
    const other = coreAsset();
    const body = migrateRequest(
      {
        owner: Keypair.generate().publicKey.toBase58(),
        overview: { ...empty(), assets: [listed, other] },
        moveMints: new Set(),
        shape: "tokens",
      },
      [],
      Keypair.generate().publicKey,
      true,
      new Set([listed.id])
    );
    expect(body.coreAssets).to.deep.equal([other.id]);
  });
});
