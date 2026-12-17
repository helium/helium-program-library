import { HNT_MINT } from "@helium/spl-utils";
import {
  AddressLookupTableAccount,
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";
import bs58 from "bs58";
import { expect } from "chai";
import { HttpResponse, RateLimited } from "../src/force-migrate/calibrate";
import { classifyWallet, SOL_MINT } from "../src/force-migrate/classify";
import { unpricedMovable } from "../src/force-migrate/commit";
import {
  DasAssetHolding,
  Lamports,
  TokenHolding,
  WalletOverview,
} from "../src/force-migrate/overview";
import { Price } from "../src/force-migrate/prices";
import { PrivyResult } from "../src/force-migrate/privy";
import {
  REHEARSE_HEADER,
  rehearseCsvLine,
  RehearseDeps,
  rehearseFlagsFault,
  RehearseRow,
  RehearseStop,
  RehearseSummary,
  rehearseWallet,
  RehearseWallet,
  rpcSimulate,
  Simulation,
} from "../src/force-migrate/rehearse";

const feePayer = Keypair.generate();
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

const hnt = (ui: number): TokenHolding => ({
  address: Keypair.generate().publicKey.toBase58(),
  mint: HNT,
  program: "spl-token",
  amount: String(ui * 1e8),
  decimals: 8,
  frozen: false,
  lamports: 2039280 as Lamports,
  associated: true,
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

const funded = (): WalletOverview => ({
  ...empty(),
  lamports: LAMPORTS_PER_SOL as Lamports,
  tokens: [hnt(10)],
});

/** A migrate tx as the endpoint builds it: fee payer signed, source not. */
const endpointTx = (
  source: PublicKey,
  to: PublicKey,
  payer: Keypair = feePayer,
  lamports = 1,
  tables: AddressLookupTableAccount[] = []
) => {
  const tx = new VersionedTransaction(
    new TransactionMessage({
      payerKey: payer.publicKey,
      recentBlockhash: blockhash,
      instructions: [
        SystemProgram.transfer({ fromPubkey: source, toPubkey: to, lamports }),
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
    hasMore: opts.next !== undefined,
    nextParams: opts.next,
  },
});

const wallet = (
  overview: WalletOverview,
  privy?: PrivyResult
): RehearseWallet => ({
  line: 2,
  owner: Keypair.generate().publicKey,
  assessment: {
    overview,
    classification: classifyWallet(overview, prices, { minUsd: 1 }),
    unpriced: unpricedMovable(overview, prices),
  },
  privy,
});

const passed: Simulation = { err: null, logs: [], unitsConsumed: 450 };

/** The outside world of a rehearsal, faked. Nothing is signed or sent. */
class World {
  bodies: any[] = [];
  simulated: VersionedTransaction[] = [];
  standIns: PublicKey[] = [];
  reads: string[] = [];
  paced = 0;
  respond: (body: any, call: number) => HttpResponse | Promise<HttpResponse> = (
    body
  ) =>
    response([
      endpointTx(
        new PublicKey(body.sourceWallet),
        new PublicKey(body.destinationWallet)
      ),
    ]);
  simulate: (tx: VersionedTransaction, index: number) => Simulation = () =>
    passed;

  deps(over: Partial<RehearseDeps> = {}): RehearseDeps {
    return {
      feePayer: feePayer.publicKey,
      maxCallsPerWallet: 25,
      minUsd: 1,
      zeroByteRentLamports: 890880,
      standIn: () => {
        const key = Keypair.generate().publicKey;
        this.standIns.push(key);
        return key;
      },
      entityKeys: async () => [],
      lamports: async (key) => {
        this.reads.push(`lamports ${key.toBase58()}`);
        return LAMPORTS_PER_SOL;
      },
      destinationMints: async (key) => {
        this.reads.push(`mints ${key.toBase58()}`);
        return [];
      },
      migrate: async (body) => {
        this.bodies.push(body);
        return this.respond(body, this.bodies.length);
      },
      lookupTable: async () => null,
      simulate: async (tx) => {
        this.simulated.push(tx);
        return this.simulate(tx, this.simulated.length);
      },
      pacer: {
        take: async () => {
          this.paced += 1;
        },
      },
      ...over,
    };
  }
}

describe("rehearseWallet", () => {
  it("rehearses a wallet without a World wallet to a stand-in key", async () => {
    const world = new World();
    const w = wallet(funded(), { kind: "new" });

    const row = await rehearseWallet(world.deps(), new RehearseStop(), w);

    expect(world.standIns).to.have.length(1);
    expect(world.bodies).to.have.length(1);
    expect(world.bodies[0].sourceWallet).to.equal(w.owner.toBase58());
    expect(world.bodies[0].destinationWallet).to.equal(
      world.standIns[0].toBase58()
    );
    expect(world.simulated).to.have.length(1);
    // A fresh key holds nothing: the chain is not read for it.
    expect(world.reads).to.deep.equal([]);
    expect(world.paced).to.equal(1);
    expect(row).to.deep.equal({
      line: 2,
      owner: w.owner.toBase58(),
      destination: { kind: "stand-in" },
      outcome: "clean",
      reason: null,
      calls: 1,
      txs: 1,
      computeUnits: 450,
      feeLamports: 10000,
      warnings: [],
      manualHotspots: [],
      faults: [],
      simulation: null,
      dependentTxs: 0,
    });
  });

  it("rehearses to the World wallet that Privy already holds", async () => {
    const world = new World();
    const dest = Keypair.generate().publicKey.toBase58();
    const w = wallet(funded(), {
      kind: "existing",
      wallet: dest,
      solanaWallets: 1,
    });

    const row = await rehearseWallet(world.deps(), new RehearseStop(), w);

    expect(world.standIns).to.deep.equal([]);
    expect(world.bodies[0].destinationWallet).to.equal(dest);
    expect(world.reads).to.deep.equal([`lamports ${dest}`, `mints ${dest}`]);
    expect(row.destination).to.deep.equal({ kind: "privy", wallet: dest });
    expect(row.outcome).to.equal("clean");
  });

  it("uses a stand-in when Privy has no wallet or gave no answer", async () => {
    const results: (PrivyResult | undefined)[] = [
      undefined,
      { kind: "no-wallet" },
      { kind: "unknown", reason: "no credentials" },
    ];
    for (const privy of results) {
      const world = new World();
      const row = await rehearseWallet(
        world.deps(),
        new RehearseStop(),
        wallet(funded(), privy)
      );
      expect(row.destination).to.deep.equal({ kind: "stand-in" });
      expect(world.standIns).to.have.length(1);
    }
  });

  it("asks for SOL only when the destination ends at or above rent", async () => {
    // 500,000 lamports: below the rent of a new account (890,880).
    const overview = (): WalletOverview => ({
      ...empty(),
      lamports: 500_000 as Lamports,
      tokens: [hnt(10)],
    });
    const fresh = new World();
    await rehearseWallet(
      fresh.deps(),
      new RehearseStop(),
      wallet(overview(), { kind: "new" })
    );
    expect(fresh.bodies[0].tokens).to.deep.equal([
      { mint: HNT, amount: "1000000000" },
    ]);

    const held = new World();
    await rehearseWallet(
      held.deps(),
      new RehearseStop(),
      wallet(overview(), {
        kind: "existing",
        wallet: Keypair.generate().publicKey.toBase58(),
        solanaWallets: 1,
      })
    );
    expect(held.bodies[0].tokens).to.deep.equal([
      { mint: HNT, amount: "1000000000" },
      { mint: SOL_MINT, amount: "500000" },
    ]);
  });

  it("follows nextParams with the wallets pinned", async () => {
    const world = new World();
    const w = wallet(funded(), { kind: "new" });
    const stranger = Keypair.generate().publicKey.toBase58();
    const tx = (body: any) =>
      endpointTx(
        new PublicKey(body.sourceWallet),
        new PublicKey(body.destinationWallet)
      );
    world.respond = (body, call) =>
      call === 1
        ? response([tx(body)], {
            next: {
              sourceWallet: stranger,
              destinationWallet: stranger,
              hotspots: ["key-2"],
              tokens: [],
              coreAssets: [],
            },
          })
        : response([tx(body)]);

    const row = await rehearseWallet(world.deps(), new RehearseStop(), w);

    expect(world.bodies).to.have.length(2);
    expect(world.bodies[1]).to.deep.equal({
      sourceWallet: w.owner.toBase58(),
      destinationWallet: world.standIns[0].toBase58(),
      hotspots: ["key-2"],
      tokens: [],
      coreAssets: [],
    });
    expect(world.standIns).to.have.length(1);
    expect(world.paced).to.equal(2);
    expect(row).to.include({
      outcome: "clean",
      reason: null,
      calls: 2,
      txs: 2,
      computeUnits: 900,
      feeLamports: 20000,
    });
  });

  it("stops when the endpoint repeats the same work", async () => {
    // Positions and the cron teardown come from chain state on every call.
    // Nothing lands in a rehearsal, so the endpoint offers them again.
    const world = new World();
    world.respond = (body) =>
      response(
        [
          endpointTx(
            new PublicKey(body.sourceWallet),
            new PublicKey(body.destinationWallet)
          ),
        ],
        { next: { hotspots: [], tokens: [], coreAssets: [] } }
      );

    const row = await rehearseWallet(
      world.deps(),
      new RehearseStop(),
      wallet(funded(), { kind: "new" })
    );

    // Call 1 sends the tokens. Call 2 sends the empty lists and gets the
    // same empty lists back.
    expect(world.bodies).to.have.length(2);
    expect(row).to.include({
      outcome: "clean",
      reason: "more work needs landed transactions",
      calls: 2,
      txs: 2,
    });
  });

  it("records a vet failure as a fault and still simulates", async () => {
    const world = new World();
    const other = Keypair.generate();
    world.respond = (body) =>
      response([
        endpointTx(
          new PublicKey(body.sourceWallet),
          new PublicKey(body.destinationWallet),
          other
        ),
      ]);

    const row = await rehearseWallet(
      world.deps(),
      new RehearseStop(),
      wallet(funded(), { kind: "new" })
    );

    expect(row.outcome).to.equal("fault");
    expect(row.faults).to.deep.equal(["vet fee-payer"]);
    expect(world.simulated).to.have.length(1);
  });

  it("records a refused recipient as a fault", async () => {
    const world = new World();
    const thief = Keypair.generate().publicKey;
    world.respond = (body) =>
      response([endpointTx(new PublicKey(body.sourceWallet), thief)]);

    const row = await rehearseWallet(
      world.deps(),
      new RehearseStop(),
      wallet(funded(), { kind: "new" })
    );

    expect(row.outcome).to.equal("fault");
    expect(row.faults).to.have.length(1);
    expect(row.faults[0]).to.match(/^recipient: tx 1 ix 1 system transfer/);
  });

  it("records a lookup table that is not on chain as a fault", async () => {
    const world = new World();
    const missing = new AddressLookupTableAccount({
      key: Keypair.generate().publicKey,
      state: {
        deactivationSlot: BigInt("18446744073709551615"),
        lastExtendedSlot: 0,
        lastExtendedSlotStartIndex: 0,
        authority: undefined,
        addresses: [Keypair.generate().publicKey],
      },
    });
    world.respond = (body) =>
      response([
        endpointTx(
          new PublicKey(body.sourceWallet),
          missing.state.addresses[0],
          feePayer,
          1,
          [missing]
        ),
      ]);

    const row = await rehearseWallet(
      world.deps(),
      new RehearseStop(),
      wallet(funded(), { kind: "new" })
    );

    expect(row.outcome).to.equal("fault");
    expect(row.faults).to.deep.equal([
      `recipient: lookup table ${missing.key.toBase58()} not found`,
    ]);
  });

  it("reports the first failed simulation and counts later ones as dependent", async () => {
    const world = new World();
    world.respond = (body) => {
      const tx = (lamports: number) =>
        endpointTx(
          new PublicKey(body.sourceWallet),
          new PublicKey(body.destinationWallet),
          feePayer,
          lamports
        );
      return response([tx(1), tx(2), tx(3), tx(4)], { tip: true });
    };
    const logs = [
      ...Array.from({ length: 6 }, (_, i) => `Program log: step ${i}`),
      "Program log: https://rpc.example/?api-key=SECRET",
      "Program 11111111111111111111111111111111 failed: custom program error: 0x1",
    ];
    world.simulate = (_tx, index) =>
      index === 1
        ? passed
        : {
            err: { InstructionError: [0, { Custom: 1 }] },
            logs: index === 2 ? ["Program log: first", ...logs] : ["later"],
            unitsConsumed: 150,
          };

    const row = await rehearseWallet(
      world.deps(),
      new RehearseStop(),
      wallet(funded(), { kind: "new" })
    );

    expect(world.simulated).to.have.length(4);
    expect(row.outcome).to.equal("simulation-failed");
    expect(row.txs).to.equal(4);
    expect(row.computeUnits).to.equal(900);
    expect(row.faults).to.deep.equal([]);
    expect(row.dependentTxs).to.equal(2);
    expect(row.simulation).to.deep.equal({
      tx: 2,
      error: '{"InstructionError":[0,{"Custom":1}]}',
      logs: [
        "Program log: step 0",
        "Program log: step 1",
        "Program log: step 2",
        "Program log: step 3",
        "Program log: step 4",
        "Program log: step 5",
        "Program log: https://rpc.example/?api-key=REDACTED",
        "Program 11111111111111111111111111111111 failed: custom program error: 0x1",
      ],
    });
  });

  it("ranks a fault above a failed simulation", async () => {
    const world = new World();
    world.respond = (body) =>
      response([
        endpointTx(new PublicKey(body.sourceWallet), feePayer.publicKey),
      ]);
    world.simulate = () => ({ err: "AccountNotFound", logs: null });

    const row = await rehearseWallet(
      world.deps(),
      new RehearseStop(),
      wallet(funded(), { kind: "new" })
    );

    expect(row.outcome).to.equal("fault");
    expect(row.simulation).to.deep.equal({
      tx: 1,
      error: '"AccountNotFound"',
      logs: [],
    });
  });

  it("reports endpoint warnings and manual hotspots", async () => {
    const world = new World();
    const w = wallet({ ...funded(), assets: [hotspot()] }, { kind: "new" });
    const asked: string[] = [];
    world.respond = (body, call) =>
      response(
        [
          endpointTx(
            new PublicKey(body.sourceWallet),
            new PublicKey(body.destinationWallet)
          ),
        ],
        {
          warnings: ["token X is frozen", "token X is frozen"],
          manualHotspots: [{ entityKey: "key-1", reason: "split rewards" }],
          next: call === 1 ? { hotspots: ["key-2"] } : undefined,
        }
      );

    const row = await rehearseWallet(
      world.deps({
        entityKeys: async (owner) => {
          asked.push(owner);
          return ["key-1", "key-2"];
        },
      }),
      new RehearseStop(),
      w
    );

    expect(asked).to.deep.equal([w.owner.toBase58()]);
    expect(world.bodies[0].hotspots).to.deep.equal(["key-1", "key-2"]);
    expect(row.outcome).to.equal("warnings");
    expect(row.warnings).to.deep.equal(["token X is frozen"]);
    expect(row.manualHotspots).to.deep.equal([
      { entityKey: "key-1", reason: "split rewards" },
    ]);
  });

  it("does not read hotspot keys for a wallet without hotspots", async () => {
    const world = new World();
    let asked = 0;
    await rehearseWallet(
      world.deps({
        entityKeys: async () => {
          asked += 1;
          return [];
        },
      }),
      new RehearseStop(),
      wallet(funded(), { kind: "new" })
    );
    expect(asked).to.equal(0);
  });

  describe("no call", () => {
    it("makes no call for a wallet with leftovers only", async () => {
      const world = new World();
      const row = await rehearseWallet(
        world.deps(),
        new RehearseStop(),
        wallet(
          {
            ...empty(),
            assets: [
              hotspot({
                hotspot: false,
                compressed: false,
                interface: "ProgrammableNFT",
              }),
            ],
          },
          undefined
        )
      );
      expect(world.bodies).to.deep.equal([]);
      expect(world.standIns).to.deep.equal([]);
      expect(row).to.include({
        outcome: "no-call",
        reason: "leftovers: 1 nft",
        calls: 0,
      });
    });

    it("makes no call when the only work is SOL below a new wallet's rent", async () => {
      const world = new World();
      // 800,000 lamports at $100: $0.08, of value at a minUsd of $0.01.
      const overview = { ...empty(), lamports: 800_000 as Lamports };
      const row = await rehearseWallet(
        world.deps({ minUsd: 0.01 }),
        new RehearseStop(),
        {
          ...wallet(overview, { kind: "new" }),
          assessment: {
            overview,
            classification: classifyWallet(overview, prices, { minUsd: 0.01 }),
            unpriced: [],
          },
        }
      );
      expect(world.bodies).to.deep.equal([]);
      expect(row).to.include({
        outcome: "no-call",
        reason: "leftovers: 1 sol-below-rent",
      });
      expect(row.destination).to.deep.equal({ kind: "stand-in" });
    });

    it("makes no call when the World wallet is the Magic wallet", async () => {
      const world = new World();
      const w = wallet(funded());
      const row = await rehearseWallet(world.deps(), new RehearseStop(), {
        ...w,
        privy: {
          kind: "existing",
          wallet: w.owner.toBase58(),
          solanaWallets: 1,
        },
      });
      expect(world.bodies).to.deep.equal([]);
      expect(row).to.include({
        outcome: "no-call",
        reason: "destination is the source",
      });
    });
  });

  describe("limits", () => {
    it("stops the run at a rate limit and skips the wallets after it", async () => {
      const world = new World();
      world.respond = () => ({ status: 429, data: {} });
      const stop = new RehearseStop();

      const first = await rehearseWallet(
        world.deps(),
        stop,
        wallet(funded(), { kind: "new" })
      );
      const second = await rehearseWallet(
        world.deps(),
        stop,
        wallet(funded(), { kind: "new" })
      );

      expect(first).to.include({ outcome: "skipped", reason: "rate-limited" });
      expect(stop.reason).to.equal("rate-limited");
      expect(second).to.include({
        outcome: "skipped",
        reason: "stopped",
        calls: 0,
      });
      expect(world.bodies).to.have.length(1);
      expect(world.simulated).to.deep.equal([]);
    });

    it("stops the run when the hotspot list is rate limited", async () => {
      const world = new World();
      const stop = new RehearseStop();
      const row = await rehearseWallet(
        world.deps({
          entityKeys: async () => {
            throw new RateLimited();
          },
        }),
        stop,
        wallet({ ...funded(), assets: [hotspot()] }, { kind: "new" })
      );
      expect(row).to.include({ outcome: "skipped", reason: "rate-limited" });
      expect(stop.reason).to.equal("rate-limited");
      expect(world.bodies).to.deep.equal([]);
    });

    it("stops a wallet at the call cap", async () => {
      const world = new World();
      world.respond = (body, call) =>
        response(
          [
            endpointTx(
              new PublicKey(body.sourceWallet),
              new PublicKey(body.destinationWallet)
            ),
          ],
          { next: { hotspots: [`key-${call}`], tokens: [], coreAssets: [] } }
        );

      const row = await rehearseWallet(
        world.deps({ maxCallsPerWallet: 3 }),
        new RehearseStop(),
        wallet(funded(), { kind: "new" })
      );

      expect(world.bodies).to.have.length(3);
      expect(row).to.include({
        outcome: "skipped",
        reason: "call cap",
        calls: 3,
        txs: 3,
      });
    });
  });

  describe("errors", () => {
    const run = (
      world: World,
      over: Partial<RehearseDeps> = {},
      w?: RehearseWallet
    ) =>
      rehearseWallet(
        world.deps(over),
        new RehearseStop(),
        w ?? wallet(funded(), { kind: "new" })
      );

    it("reports an endpoint error by its code", async () => {
      const world = new World();
      world.respond = () => ({
        status: 400,
        data: { code: "BAD_REQUEST", message: "no" },
      });
      expect(await run(world)).to.include({
        outcome: "error",
        reason: "migrate BAD_REQUEST",
        calls: 1,
      });
    });

    it("reports a failed request without the raw error", async () => {
      const world = new World();
      const row = await run(world, {
        migrate: async () => {
          throw new Error("connect https://rpc.example/?api-key=SECRET");
        },
      });
      expect(row).to.include({
        outcome: "error",
        reason: "migrate: connect https://rpc.example/?api-key=REDACTED",
      });
    });

    it("reports a response it cannot use", async () => {
      const world = new World();
      world.respond = (body) => {
        const tx = endpointTx(
          new PublicKey(body.sourceWallet),
          new PublicKey(body.destinationWallet)
        );
        return response([tx, tx]);
      };
      const row = await run(world);
      expect(row).to.include({ outcome: "error", reason: "response: no tip" });
      expect(world.simulated).to.deep.equal([]);
    });

    it("reports a hotspot list error", async () => {
      const world = new World();
      const w = wallet({ ...funded(), assets: [hotspot()] }, { kind: "new" });
      expect(
        await run(
          world,
          {
            entityKeys: async () => ({
              status: 500,
              code: "HTTP_500",
              message: "",
            }),
          },
          w
        )
      ).to.include({ outcome: "error", reason: "hotspots HTTP_500" });
      expect(
        await run(
          world,
          {
            entityKeys: async () => {
              throw new Error("socket hang up");
            },
          },
          w
        )
      ).to.include({ outcome: "error", reason: "hotspots: socket hang up" });
    });

    it("reports a failed chain read", async () => {
      const boom = () =>
        Promise.reject(
          new Error("503 from https://rpc.example/?api-key=SECRET")
        );
      const reason = "503 from https://rpc.example/?api-key=REDACTED";
      const existing = wallet(funded(), {
        kind: "existing",
        wallet: Keypair.generate().publicKey.toBase58(),
        solanaWallets: 1,
      });
      expect(await run(new World(), { lamports: boom }, existing)).to.include({
        outcome: "error",
        reason: `destination balance: ${reason}`,
      });
      expect(
        await run(new World(), { destinationMints: boom }, existing)
      ).to.include({
        outcome: "error",
        reason: `destination token accounts: ${reason}`,
      });
      expect(await run(new World(), { simulate: boom })).to.include({
        outcome: "error",
        reason: `simulate: ${reason}`,
      });
    });
  });
});

describe("rehearse report", () => {
  const clean = (over: Partial<RehearseRow> = {}): RehearseRow => ({
    line: 2,
    owner: "Magic1111111111111111111111111111111111111",
    destination: { kind: "stand-in" },
    outcome: "clean",
    reason: null,
    calls: 1,
    txs: 2,
    computeUnits: 900,
    feeLamports: 10000,
    warnings: [],
    manualHotspots: [],
    faults: [],
    simulation: null,
    dependentTxs: 0,
    ...over,
  });
  const failed = (over: Partial<RehearseRow> = {}) =>
    clean({
      outcome: "simulation-failed",
      simulation: {
        tx: 2,
        error: '{"InstructionError":[0,{"Custom":1}]}',
        logs: [
          "Program log: Instruction: Transfer",
          "Program Tokenkeg failed: custom program error: 0x1",
        ],
      },
      dependentTxs: 1,
      txs: 3,
      ...over,
    });

  it("has one column name per field", () => {
    expect(REHEARSE_HEADER).to.equal(
      "line,magic_wallet,destination,destination_wallet,outcome,reason," +
        "calls,txs,compute_units,fee_lamports,warnings,manual_hotspots," +
        "faults,simulation_tx,simulation_error,simulation_logs," +
        "dependent_txs\n"
    );
  });

  it("writes a clean stand-in wallet without a destination address", () => {
    expect(rehearseCsvLine(clean())).to.equal(
      "2,Magic1111111111111111111111111111111111111,stand-in,,clean,,1,2,900,10000,,,,,,,0\n"
    );
  });

  it("writes the findings of a wallet", () => {
    const line = rehearseCsvLine(
      failed({
        destination: { kind: "privy", wallet: "World111" },
        outcome: "fault",
        reason: "more work needs landed transactions",
        warnings: ["token X is frozen", "asset Y is locked"],
        manualHotspots: [{ entityKey: "key-1", reason: "split rewards" }],
        faults: ["vet fee-payer"],
      })
    );
    expect(line).to.equal(
      "2,Magic1111111111111111111111111111111111111,privy,World111,fault," +
        "more work needs landed transactions,1,3,900,10000," +
        "token X is frozen | asset Y is locked,key-1: split rewards," +
        'vet fee-payer,2 of 3,"{""InstructionError"":[0,{""Custom"":1}]}",' +
        "Program log: Instruction: Transfer | Program Tokenkeg failed: custom program error: 0x1," +
        "1\n"
    );
  });

  it("summarizes the outcomes, the fees and the failure reasons", () => {
    const summary = new RehearseSummary();
    summary.add(clean());
    summary.add(clean({ destination: { kind: "privy", wallet: "World111" } }));
    summary.add(
      clean({ outcome: "warnings", warnings: ["token X is frozen"] })
    );
    summary.add(failed());
    summary.add(failed());
    summary.add(
      failed({
        simulation: { tx: 1, error: '"AccountNotFound"', logs: [] },
        dependentTxs: 0,
      })
    );
    summary.add(clean({ outcome: "fault", faults: ["vet fee-payer"] }));
    summary.add(
      clean({ outcome: "error", reason: "migrate BAD_REQUEST", txs: 0 })
    );
    summary.add(
      clean({
        outcome: "skipped",
        reason: "rate-limited",
        txs: 0,
        feeLamports: 0,
      })
    );
    summary.add(
      clean({
        outcome: "no-call",
        reason: "leftovers: 1 nft",
        calls: 0,
        txs: 0,
        computeUnits: 0,
        feeLamports: 0,
      })
    );

    const text = summary.render();

    expect(text).to.include("## Rehearse");
    expect(text).to.include("| clean | 2 |");
    expect(text).to.include("| warnings | 1 |");
    expect(text).to.include("| fault | 1 |");
    expect(text).to.include("| simulation-failed | 3 |");
    expect(text).to.include("| error | 1 |");
    expect(text).to.include("| skipped | 1 |");
    expect(text).to.include("| no-call | 1 |");
    expect(text).to.include(
      "Destinations of the wallets with a call: 1 existing World wallets, 8 stand-in keys."
    );
    // Eight rows of 10,000 lamports.
    expect(text).to.include("Total fee (estimatedSolFee): 0.000080000 SOL");
    expect(text).to.include("Calls: 9. Transactions: 17.");
    expect(text).to.include(
      "2 transactions failed after an earlier failure of the same wallet (depends on earlier tx)"
    );
    expect(text).to.include(
      "| Program Tokenkeg failed: custom program error: 0x1 | 2 |"
    );
    expect(text).to.include('| "AccountNotFound" | 1 |');
    expect(text).to.include("| vet fee-payer | 1 |");
    expect(text).to.include("| migrate BAD_REQUEST | 1 |");
    expect(text).to.include("| rate-limited | 1 |");
    // A wallet without a call is not an error.
    expect(text).not.to.include("| leftovers: 1 nft |");
  });

  it("renders with no wallet rehearsed", () => {
    const text = new RehearseSummary().render();
    expect(text).to.include("## Rehearse");
    expect(text).to.include("Calls: 0. Transactions: 0.");
  });
});

describe("rpcSimulate", () => {
  it("simulates without signature checks, on a fresh blockhash", async () => {
    const seen: unknown[][] = [];
    const connection = {
      simulateTransaction: async (...args: unknown[]) => {
        seen.push(args);
        return {
          context: { slot: 1 },
          value: {
            err: { InstructionError: [0, "Custom"] },
            logs: ["Program log: no"],
            unitsConsumed: 321,
            accounts: null,
            returnData: null,
          },
        };
      },
    } as unknown as Connection;
    const source = Keypair.generate().publicKey;
    const tx = VersionedTransaction.deserialize(
      Buffer.from(endpointTx(source, Keypair.generate().publicKey), "base64")
    );

    const result = await rpcSimulate(connection)(tx);

    expect(seen).to.have.length(1);
    expect(seen[0][0]).to.equal(tx);
    expect(seen[0][1]).to.deep.equal({
      sigVerify: false,
      replaceRecentBlockhash: true,
      commitment: "confirmed",
    });
    expect(result).to.deep.equal({
      err: { InstructionError: [0, "Custom"] },
      logs: ["Program log: no"],
      unitsConsumed: 321,
    });
  });
});

describe("rehearseFlagsFault", () => {
  const fault = "--rehearse does not mix with --commit or --calibrate.";

  it("accepts --rehearse alone", () => {
    expect(
      rehearseFlagsFault({ rehearse: true, commit: false, calibrate: 0 })
    ).to.equal(null);
  });

  it("refuses --rehearse with --commit", () => {
    expect(
      rehearseFlagsFault({ rehearse: true, commit: true, calibrate: 0 })
    ).to.equal(fault);
  });

  it("refuses --rehearse with --calibrate", () => {
    expect(
      rehearseFlagsFault({ rehearse: true, commit: false, calibrate: 3 })
    ).to.equal(fault);
  });

  it("leaves the other runs alone", () => {
    expect(
      rehearseFlagsFault({ rehearse: false, commit: true, calibrate: 0 })
    ).to.equal(null);
    expect(
      rehearseFlagsFault({ rehearse: false, commit: false, calibrate: 3 })
    ).to.equal(null);
  });
});
