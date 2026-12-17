import { HNT_MINT } from "@helium/spl-utils";
import {
  ComputeBudgetProgram,
  Keypair,
  PublicKey,
  SystemProgram,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";
import { expect } from "chai";
import {
  CalibrationRow,
  calibrateWallet,
  commitApiUrl,
  comparable,
  decodeTx,
  DEFAULT_API_URL,
  drift,
  Http,
  HttpResponse,
  modelFee,
  RateLimited,
  renderCalibration,
  Sampler,
  shapeOf,
} from "../src/force-migrate/calibrate";
import { SOL_MINT } from "../src/force-migrate/classify";
import {
  ASSUMPTIONS,
  ATA_SPACE,
  COMPUTE_UNITS,
  endpointView,
  FeeInputs,
  linearRent,
  walletPlan,
} from "../src/force-migrate/fees";
import {
  DasAssetHolding,
  EntityCronHolding,
  Lamports,
  TokenHolding,
  WalletOverview,
} from "../src/force-migrate/overview";

const key = () => Keypair.generate().publicKey.toBase58();
const HNT = HNT_MINT.toBase58();
const rent = linearRent(1_000, 1_000 + 1_000 * ATA_SPACE);
const inputs: FeeInputs = { rent, crankRewardLamports: 7 };

const token = (mint: string): TokenHolding => ({
  address: key(),
  mint,
  program: "spl-token",
  amount: "100",
  decimals: 8,
  frozen: false,
  lamports: 2_039_280 as Lamports,
  associated: true,
});

const hotspot = (): DasAssetHolding => ({
  id: key(),
  interface: "V1_NFT",
  compressed: true,
  frozen: false,
  name: null,
  collection: null,
  collectionName: null,
  hotspot: true,
  leafDelegate: null,
});

const wallet = (over: Partial<WalletOverview> = {}): WalletOverview => ({
  lamports: 0 as Lamports,
  tokens: [],
  assets: [],
  positions: [],
  welcomePacks: [],
  splits: [],
  rewardDestinations: [],
  automation: { cron: null, claimPayerLamports: 0 as Lamports },
  delegationBots: [],
  ...over,
});

const cron: EntityCronHolding = {
  cronJob: key(),
  removedFromQueue: false,
  schedule: "0 0 * * * *",
  claims: { wallet: 3, entity: 0, other: 0 },
  refundLamports: 3_000_000 as Lamports,
};

/** A v0 transaction with two signers and the given ComputeBudget settings. */
const tx = (limit: number, price: number): string => {
  const payer = Keypair.generate().publicKey;
  const source = Keypair.generate().publicKey;
  const message = new TransactionMessage({
    payerKey: payer,
    recentBlockhash: PublicKey.default.toBase58(),
    instructions: [
      ComputeBudgetProgram.setComputeUnitLimit({ units: limit }),
      ComputeBudgetProgram.setComputeUnitPrice({ microLamports: price }),
      SystemProgram.transfer({
        fromPubkey: source,
        toPubkey: payer,
        lamports: 1,
      }),
    ],
  }).compileToV0Message();
  return Buffer.from(new VersionedTransaction(message).serialize()).toString(
    "base64"
  );
};

/** Records requests and answers from a script. */
const fakeHttp = (
  answer: (method: string, url: string, body?: unknown) => HttpResponse
) => {
  const calls: { method: string; url: string; body?: unknown }[] = [];
  const http: Http = {
    get: async (url) => {
      calls.push({ method: "GET", url });
      return answer("GET", url);
    },
    post: async (url, body) => {
      calls.push({ method: "POST", url, body });
      return answer("POST", url, body);
    },
  };
  return { http, calls };
};

describe("decodeTx", () => {
  it("reads signers, CU limit and CU price", () => {
    expect(decodeTx(tx(200_000, 1_234))).to.deep.equal({
      signatures: 2,
      computeUnitLimit: 200_000,
      computeUnitPrice: 1_234,
    });
  });
});

describe("endpointView", () => {
  it("counts the destination reset and the cron teardown", () => {
    const owner = key();
    const h = hotspot();
    const overview = wallet({
      lamports: 1_000_000 as Lamports,
      tokens: [token(HNT)],
      assets: [h],
      rewardDestinations: [{ asset: h.id, destination: owner, kind: "self" }],
      automation: { cron, claimPayerLamports: 5 as Lamports },
      welcomePacks: [],
    });
    const bare = walletPlan(
      owner,
      wallet({
        lamports: 1_000_000 as Lamports,
        tokens: [token(HNT)],
        assets: [h],
      }),
      new Set([HNT]),
      new Set(),
      inputs
    );
    const view = endpointView(owner, overview, new Set([HNT]), inputs);
    // The token and SOL tx, the hotspot tx, then the teardown tx.
    expect(view.calls).to.deep.equal([3]);
    expect(view.txs).to.equal(3);
    const scaled = (cu: number) => Math.ceil(cu * ASSUMPTIONS.computeScaleUp);
    expect(view.computeUnits - bare.tally.computeUnits).to.equal(
      scaled(
        COMPUTE_UNITS.computeBudget +
          COMPUTE_UNITS.bubblegumTransfer +
          COMPUTE_UNITS.updateCompressionDestination
      ) -
        scaled(COMPUTE_UNITS.computeBudget + COMPUTE_UNITS.bubblegumTransfer) +
        scaled(
          COMPUTE_UNITS.computeBudget +
            3 * COMPUTE_UNITS.removeEntityFromCron +
            COMPUTE_UNITS.closeEntityClaimCron
        )
    );
  });

  it("fills a call with position transactions one by one", () => {
    const positions = Array.from({ length: 8 }, () => ({
      position: key(),
      mint: key(),
      registrar: key(),
      amountDepositedNative: "1",
    }));
    const view = endpointView(
      key(),
      wallet({ tokens: [token(HNT)], positions }),
      new Set([HNT]),
      inputs
    );
    // 1 token tx + 4 position txs, 4 per call.
    expect(view.calls).to.deep.equal([4, 1]);
  });

  it("keeps the migrate calls apart from the second pass", () => {
    const owner = key();
    const plan = walletPlan(
      owner,
      wallet({
        welcomePacks: [
          {
            address: key(),
            asset: key(),
            lamports: 1_000 as Lamports,
            rentRefund: owner,
          },
        ],
      }),
      new Set(),
      new Set(),
      inputs
    );
    // The pack close shares its transaction with the transfer.
    expect(plan.migrateCalls).to.deep.equal([1]);
    expect(plan.tally.calls).to.equal(2);
    expect(plan.secondPassComputeUnits).to.be.greaterThan(0);
  });
});

describe("Sampler", () => {
  it("picks round-robin across shapes in input order", () => {
    const s = new Sampler(3);
    const mints = new Set([HNT]);
    s.offer("t1", wallet({ tokens: [token(HNT)] }), mints);
    s.offer("t2", wallet({ tokens: [token(HNT)] }), mints);
    s.offer("h1", wallet({ assets: [hotspot()] }), mints);
    s.offer("t3", wallet({ tokens: [token(HNT)] }), mints);
    s.offer("s1", wallet(), mints);
    expect(s.pick().map((c) => c.owner)).to.deep.equal(["h1", "t1", "s1"]);
  });

  it("names the most complex shape", () => {
    expect(
      shapeOf(
        wallet({ assets: [hotspot()], tokens: [token(HNT)] }),
        new Set([HNT])
      )
    ).to.equal("hotspot");
    expect(shapeOf(wallet({ tokens: [token(HNT)] }), new Set())).to.equal(
      "sol-only"
    );
  });
});

describe("calibrateWallet", () => {
  const owner = key();
  const destination = Keypair.generate().publicKey;
  const candidate = {
    owner,
    overview: wallet({
      lamports: 500_000 as Lamports,
      tokens: [token(HNT)],
      assets: [hotspot()],
    }),
    moveMints: new Set([HNT]),
    shape: "hotspot" as const,
  };

  it("sends entity keys, tokens and SOL, and keeps numbers only", async () => {
    const signed = [tx(50_000, 100), tx(70_000, 300), tx(1_000, 300)];
    const { http, calls } = fakeHttp((method) =>
      method === "GET"
        ? { status: 200, data: { hotspots: [{ entityKey: "ek1" }] } }
        : {
            status: 200,
            data: {
              transactionData: {
                transactions: [
                  { serializedTransaction: signed[0], metadata: {} },
                  { serializedTransaction: signed[1], metadata: {} },
                  {
                    serializedTransaction: signed[2],
                    metadata: { type: "jito_tip" },
                  },
                ],
              },
              estimatedSolFee: { amount: "30027" },
              warnings: ["w"],
              hasMore: false,
            },
          }
    );
    const row = await calibrateWallet(
      http,
      "https://api",
      candidate,
      inputs,
      destination
    );
    expect(calls.map((c) => `${c.method} ${c.url}`)).to.deep.equal([
      `GET https://api/migration/hotspots?walletAddress=${owner}`,
      "POST https://api/migration/migrate",
    ]);
    expect(calls[1].body).to.deep.equal({
      sourceWallet: owner,
      destinationWallet: destination.toBase58(),
      hotspots: ["ek1"],
      tokens: [
        { mint: HNT, amount: "100" },
        { mint: SOL_MINT, amount: "500000" },
      ],
      coreAssets: [],
    });
    expect(row.endpoint).to.deep.equal({
      txs: 2,
      tip: true,
      hasMore: false,
      computeUnits: 120_000,
      computeUnitPrice: 300,
      signaturesPerTx: [2, 2, 2],
      fee: 30027,
      hotspotsSent: 1,
      tokensSent: 2,
      hotspotsLeft: 0,
      tokensLeft: 0,
      warnings: ["w"],
    });
    expect(JSON.stringify(row)).not.to.include(signed[0]);
  });

  it("skips the hotspot lookup for a wallet with no hotspots", async () => {
    const { http, calls } = fakeHttp(() => ({
      status: 400,
      data: { code: "BAD_REQUEST", message: "nope" },
    }));
    const row = await calibrateWallet(
      http,
      "https://api",
      { ...candidate, overview: wallet({ tokens: [token(HNT)] }) },
      inputs,
      destination
    );
    expect(calls.map((c) => c.method)).to.deep.equal(["POST"]);
    expect(row.error).to.deep.equal({
      status: 400,
      code: "BAD_REQUEST",
      message: "nope",
    });
  });

  it("throws RateLimited on 429", async () => {
    const { http } = fakeHttp(() => ({
      status: 429,
      data: { code: "RATE_LIMITED" },
    }));
    let thrown: unknown;
    try {
      await calibrateWallet(
        http,
        "https://api",
        candidate,
        inputs,
        destination
      );
    } catch (e) {
      thrown = e;
    }
    expect(thrown).to.be.instanceOf(RateLimited);
  });
});

describe("drift report", () => {
  const row = (
    calls: number[],
    endpoint: Partial<NonNullable<CalibrationRow["endpoint"]>> = {}
  ): CalibrationRow => ({
    owner: key(),
    shape: "tokens",
    model: { calls, txs: calls[0] ?? 0, computeUnits: 100_000 },
    endpoint: {
      txs: calls[0] ?? 0,
      tip: (calls[0] ?? 0) > 1,
      hasMore: calls.length > 1,
      computeUnits: 110_000,
      computeUnitPrice: 1_000,
      signaturesPerTx: [2],
      fee: 10_100,
      hotspotsSent: 0,
      tokensSent: 1,
      hotspotsLeft: 0,
      tokensLeft: 0,
      warnings: [],
      ...endpoint,
    },
  });

  it("computes signed drift against the model", () => {
    expect(drift(100, 110)).to.be.closeTo(0.1, 1e-9);
    expect(drift(0, 5)).to.equal(null);
  });

  it("prices the model at the endpoint CU price", () => {
    // 1 tx, no tip: 2 signatures + 100k CU at 1,000 µL.
    expect(modelFee(row([1]).model, 1_000)).to.equal(10_000 + 100);
    // Two calls: only the first call's signatures, no CU total.
    expect(modelFee(row([4, 1]).model, 1_000)).to.equal(5 * 10_000);
  });

  it("compares totals only for one call on both sides", () => {
    expect(comparable(row([1]))).to.equal(true);
    expect(comparable(row([4, 1]))).to.equal(false);
    expect(comparable(row([1], { hasMore: true }))).to.equal(false);
  });

  it("renders matches, drift and the rate-limit stop", () => {
    const md = renderCalibration({
      rows: [row([1]), row([4, 1])],
      rateLimited: true,
      requested: 5,
      apiUrl: "https://api",
      basePrice: 500,
    });
    expect(md).to.include("built 2, failed 0");
    expect(md).to.include("rate-limited");
    // The [4, 1] row fills the first call on both sides: left out.
    expect(md).to.include("1 wallet fills the first call");
    expect(md).to.include("| Transactions in the first call | 1/1 |");
    expect(md).to.include("| Compute units (CU limit) | +10.0% | +10.0% |");
    expect(md).to.include("+100.0% (median 1000)");
  });
});

describe("commitApiUrl", () => {
  const base = "https://blockchain-api.web.helium.io/api/v1";

  it("takes the default URL", () => {
    expect(commitApiUrl(DEFAULT_API_URL)).to.equal(base);
  });

  it("takes the same origin written another way", () => {
    for (const raw of [
      `${base}///`,
      "HTTPS://Blockchain-API.Web.Helium.io/api/v1",
      "https://blockchain-api.web.helium.io:443/api/v1",
    ])
      expect(commitApiUrl(raw), raw).to.equal(base);
    expect(
      commitApiUrl("https://blockchain-api.web.helium.io/api/v2")
    ).to.equal("https://blockchain-api.web.helium.io/api/v2");
  });

  it("refuses every other origin", () => {
    for (const raw of [
      "http://blockchain-api.web.helium.io/api/v1",
      "https://blockchain-api.web.helium.io:8443/api/v1",
      "https://blockchain-api.web.helium.io.evil.com/api/v1",
      "https://blockchain-api.web.helium.io@evil.com/api/v1",
      "https://evil.com/blockchain-api.web.helium.io/api/v1",
      "https://evil.com/?https://blockchain-api.web.helium.io/api/v1",
      "http://localhost:3000/api/v1",
      "blockchain-api.web.helium.io/api/v1",
      "",
    ])
      expect(commitApiUrl(raw), raw).to.equal(null);
  });
});
