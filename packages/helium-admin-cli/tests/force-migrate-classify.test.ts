import { HNT_MINT, DC_MINT } from "@helium/spl-utils";
import { BN } from "@anchor-lang/core";
import { Keypair, LAMPORTS_PER_SOL } from "@solana/web3.js";
import axios from "axios";
import { expect } from "chai";
import {
  classifyWallet,
  SOL_MINT,
  USDC_MINT,
  WalletStatus,
} from "../src/force-migrate/classify";
import {
  DasAssetHolding,
  HELIUM_MOBILE_SUBSCRIBER_COLLECTION,
  isHotspotAsset,
  Lamports,
  lamports,
  splitShare,
  TokenHolding,
  WalletOverview,
} from "../src/force-migrate/overview";
import {
  jupiterPriceFetcher,
  Price,
  PriceCache,
} from "../src/force-migrate/prices";
import {
  csvField,
  EDGE_CASES_HEADER,
  edgeCaseCsvLine,
  RunSummary,
} from "../src/force-migrate/report";
import { mintsToMove } from "../src/force-migrate/movable";

const key = () => Keypair.generate().publicKey.toBase58();
const OTHER_MINT = key();

const token = (
  mint: string,
  ui: number,
  over: Partial<TokenHolding> = {}
): TokenHolding => ({
  address: key(),
  mint,
  program: "spl-token",
  amount: String(ui * 1e6),
  decimals: 6,
  frozen: false,
  lamports: 2039280 as Lamports,
  associated: true,
  ...over,
});

const asset = (over: Partial<DasAssetHolding> = {}): DasAssetHolding => ({
  id: key(),
  interface: "V1_NFT",
  compressed: true,
  frozen: false,
  name: null,
  collection: null,
  collectionName: null,
  hotspot: false,
  ...over,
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

const prices = new Map<string, Price>([
  [SOL_MINT, { usd: 100, liquidity: 1e9 }],
  [HNT_MINT.toBase58(), { usd: 2, liquidity: 1e6 }],
  [USDC_MINT, { usd: 1, liquidity: 1e9 }],
  [OTHER_MINT, { usd: 5, liquidity: 1e6 }],
]);
const opts = { minUsd: 1 };

describe("classifyWallet", () => {
  it("calls an empty wallet already migrated", () => {
    const c = classifyWallet(
      wallet({ tokens: [token(HNT_MINT.toBase58(), 0)] }),
      prices,
      opts
    );
    expect(c.status).to.equal("already-migrated");
  });

  it("calls dust and frozen DC already migrated", () => {
    const c = classifyWallet(
      wallet({
        lamports: (0.005 * LAMPORTS_PER_SOL) as Lamports,
        tokens: [
          token(HNT_MINT.toBase58(), 0.1),
          token(DC_MINT.toBase58(), 500, { frozen: true }),
        ],
      }),
      prices,
      opts
    );
    expect(c.status).to.equal("already-migrated");
    expect(c.usd.sol).to.be.closeTo(0.5, 1e-9);
  });

  it("calls Helium tokens, hotspots and spam cNFTs the happy path", () => {
    const c = classifyWallet(
      wallet({
        lamports: LAMPORTS_PER_SOL as Lamports,
        tokens: [token(HNT_MINT.toBase58(), 10), token(USDC_MINT, 3)],
        assets: [asset({ hotspot: true }), asset(), asset()],
      }),
      prices,
      opts
    );
    expect(c.status).to.equal("happy-path");
    expect(c.usd).to.deep.equal({
      sol: 100,
      happyPath: 23,
      other: 0,
      total: 123,
    });
    expect(c.hotspots).to.equal(1);
    expect(c.spamNfts).to.equal(2);
    expect(c.signals).to.deep.equal([]);
  });

  it("calls a wallet with only a hotspot the happy path", () => {
    const c = classifyWallet(
      wallet({ assets: [asset({ hotspot: true })] }),
      prices,
      opts
    );
    expect(c.status).to.equal("happy-path");
  });

  it("ignores off-path dust below edgeUsd: no signal, nothing to move", () => {
    for (const program of ["spl-token", "token-2022"] as const) {
      const c = classifyWallet(
        wallet({ tokens: [token(OTHER_MINT, 0.1, { program })] }),
        prices,
        { minUsd: 0, edgeUsd: 1 }
      );
      expect(c.status).to.equal("already-migrated");
      expect(c.signals).to.deep.equal([]);
      expect(c.dustMints).to.deep.equal([OTHER_MINT]);
      expect(mintsToMove(c).has(OTHER_MINT)).to.equal(false);
    }
  });

  it("ignores an off-path token without a price", () => {
    const unpriced = key();
    const c = classifyWallet(
      wallet({ tokens: [token(unpriced, 1000, { program: "token-2022" })] }),
      prices,
      { minUsd: 0, edgeUsd: 1 }
    );
    expect(c.status).to.equal("already-migrated");
    expect(c.signals).to.deep.equal([]);
    expect(c.dustMints).to.deep.equal([unpriced]);
  });

  it("keeps a wallet with dust and a hotspot on the happy path", () => {
    const c = classifyWallet(
      wallet({
        tokens: [token(OTHER_MINT, 0.1)],
        assets: [asset({ hotspot: true })],
      }),
      prices,
      { minUsd: 0, edgeUsd: 1 }
    );
    expect(c.status).to.equal("happy-path");
    expect(c.signals).to.deep.equal([]);
  });

  it("calls a token at edgeUsd an edge case", () => {
    const c = classifyWallet(
      wallet({ tokens: [token(OTHER_MINT, 0.2)] }),
      prices,
      { minUsd: 0, edgeUsd: 1 }
    );
    expect(c.status).to.equal("edge-case");
  });

  it("calls an off-path NFT an edge case whatever edgeUsd is", () => {
    const c = classifyWallet(
      wallet({ assets: [asset({ compressed: false })] }),
      prices,
      {
        minUsd: 0,
        edgeUsd: 1000,
      }
    );
    expect(c.status).to.equal("edge-case");
  });

  it("flags a valuable token off the happy path, Token-2022 included", () => {
    const c = classifyWallet(
      wallet({
        tokens: [
          token(OTHER_MINT, 1, { program: "token-2022" }),
          token(key(), 1000),
        ],
      }),
      prices,
      opts
    );
    expect(c.status).to.equal("edge-case");
    expect(c.signals).to.have.length(1);
    expect(c.signals[0]).to.include({
      kind: "token",
      program: "token-2022",
      usd: 5,
    });
    expect(c.unpricedMints).to.have.length(1);
  });

  it("ignores a token off the happy path below the threshold", () => {
    const c = classifyWallet(
      wallet({ tokens: [token(OTHER_MINT, 0.1)] }),
      prices,
      opts
    );
    expect(c.status).to.equal("already-migrated");
    expect(c.usd.other).to.be.closeTo(0.5, 1e-9);
  });

  it("flags an uncompressed NFT that is not a hotspot or position", () => {
    const nft = asset({ compressed: false, interface: "ProgrammableNFT" });
    const position = asset({ compressed: false });
    const c = classifyWallet(
      wallet({
        assets: [nft, position],
        tokens: [token(nft.id, 0, { amount: "1", decimals: 0 })],
        positions: [
          {
            position: key(),
            mint: position.id,
            registrar: key(),
            amountDepositedNative: "1",
          },
        ],
      }),
      prices,
      opts
    );
    expect(c.status).to.equal("edge-case");
    expect(c.signals).to.deep.equal([
      {
        kind: "nft",
        id: nft.id,
        interface: "ProgrammableNFT",
        name: null,
        collection: null,
        collectionName: null,
      },
    ]);
    expect(c.positions).to.equal(1);
    expect(c.unpricedMints).to.deep.equal([]);
  });

  it("counts a Helium Mobile NFT, neither a signal nor a value", () => {
    const c = classifyWallet(
      wallet({
        assets: [
          asset({
            compressed: false,
            collection: "goosB1rE3VAPERQXC5AChjCsQrmYyga42M799xPMPT4",
          }),
        ],
      }),
      prices,
      opts
    );
    expect(c.status).to.equal("already-migrated");
    expect(c.heliumNfts).to.equal(1);
    expect(c.signals).to.deep.equal([]);
  });
});

describe("classifyWallet, rewards and automations", () => {
  const cron = (removedFromQueue: boolean, wallet = 1) => ({
    cronJob: key(),
    removedFromQueue,
    schedule: "0 0 * * * *",
    claims: { wallet, entity: 1, other: 0 },
    refundLamports: 1 as Lamports,
  });

  it("keeps a hotspot whose rewards go to a third party on the happy path", () => {
    const owner = key();
    const [a, b] = [asset({ hotspot: true }), asset({ hotspot: true })];
    const third = key();
    const c = classifyWallet(
      wallet({
        assets: [a, b],
        rewardDestinations: [
          { asset: a.id, destination: owner, kind: "self" },
          { asset: b.id, destination: third, kind: "other" },
        ],
      }),
      prices,
      opts
    );
    expect(c.status).to.equal("happy-path");
    expect(c.destinationsSelf).to.equal(1);
    expect(c.destinationsOther).to.equal(1);
    expect(c.signals).to.deep.equal([]);
  });

  it("keeps a self destination on the happy path", () => {
    const a = asset({ hotspot: true });
    const c = classifyWallet(
      wallet({
        assets: [a],
        rewardDestinations: [{ asset: a.id, destination: key(), kind: "self" }],
      }),
      prices,
      opts
    );
    expect(c.status).to.equal("happy-path");
  });

  it("calls a wallet with only a wallet-claim cron the happy path", () => {
    const live = classifyWallet(
      wallet({
        automation: { cron: cron(false), claimPayerLamports: 0 as Lamports },
      }),
      prices,
      opts
    );
    expect(live.status).to.equal("happy-path");
    expect(live.walletCron).to.equal(true);
    const stopped = classifyWallet(
      wallet({
        automation: { cron: cron(true), claimPayerLamports: 0 as Lamports },
      }),
      prices,
      opts
    );
    // The endpoint tears a cron down by its claims, queued or not.
    expect(stopped.status).to.equal("happy-path");
    expect(stopped.walletCron).to.equal(true);
  });

  it("leaves a queued cron that claims only by hotspot alone", () => {
    const c = classifyWallet(
      wallet({
        automation: { cron: cron(false, 0), claimPayerLamports: 0 as Lamports },
      }),
      prices,
      opts
    );
    expect(c.walletCron).to.equal(false);
    expect(c.status).to.equal("already-migrated");
  });

  it("reads the claim_payer SOL a teardown strands, only for a wallet-claim cron", () => {
    const stranded = (c: ReturnType<typeof cron> | null) =>
      classifyWallet(
        wallet({
          automation: { cron: c, claimPayerLamports: 40_000 as Lamports },
        }),
        prices,
        opts
      ).claimPayerStranded;
    expect(stranded(cron(false))).to.equal(40_000);
    expect(stranded(cron(false, 0))).to.equal(0);
    expect(stranded(cron(true))).to.equal(40_000);
    expect(stranded(cron(true, 0))).to.equal(0);
    expect(stranded(null)).to.equal(0);
  });
});

describe("RunSummary, orphaned claim_payer SOL", () => {
  it("reads the claim_payer SOL of a wallet with no cron and totals it", () => {
    const classification = classifyWallet(
      wallet({
        automation: { cron: null, claimPayerLamports: lamports(40_000) },
      }),
      prices,
      opts
    );
    expect(classification.claimPayerOrphaned).to.equal(40_000);
    const summary = new RunSummary();
    summary.add({ line: 2, email: "a@x", magicWallet: key(), classification });
    expect(
      summary.render({
        input: "in.csv",
        minUsd: 1,
        edgeUsd: 1,
        minLiquidity: 1000,
      })
    ).to.include(
      "Orphaned claim_payer SOL (no cron, stranded before the move): 0.000040000 SOL across 1 wallets."
    );
  });
});

describe("PriceCache", () => {
  it("asks for each mint once and drops thin prices", async () => {
    const asked: string[][] = [];
    const cache = new PriceCache(async (mints) => {
      asked.push(mints);
      return new Map([
        ["a", { usd: 1, liquidity: 5000 }],
        ["b", { usd: 9, liquidity: 10 }],
      ]);
    }, 1000);

    await cache.load(["a", "b", "a"]);
    const known = await cache.load(["a", "b", "c"]);

    expect(asked).to.deep.equal([["a", "b"], ["c"]]);
    expect([...known.keys()]).to.deep.equal(["a"]);
  });
});

describe("report", () => {
  it("quotes CSV fields and defuses formulas", () => {
    expect(csvField("a,b")).to.equal('"a,b"');
    expect(csvField('say "hi"')).to.equal('"say ""hi"""');
    expect(csvField("=HYPERLINK(1)")).to.equal("'=HYPERLINK(1)");
    expect(csvField(3)).to.equal("3");
  });

  it("gives an email the worst status of its wallets", () => {
    const summary = new RunSummary();
    const c = (status: WalletStatus) => ({
      ...classifyWallet(wallet(), prices, opts),
      status,
    });
    summary.add({
      line: 2,
      email: "a@x",
      magicWallet: key(),
      classification: c("happy-path"),
    });
    summary.add({
      line: 3,
      email: "a@x",
      magicWallet: key(),
      classification: c("edge-case"),
    });
    summary.add({ line: 4, email: "b@x", magicWallet: key(), error: "boom" });

    const md = summary.render({
      input: "in.csv",
      minUsd: 1,
      edgeUsd: 1,
      minLiquidity: 1000,
    });
    expect(md).to.match(/\| Edge case \| 1 \|\n\| Read failed \| 1 \|/);
    expect(md).to.match(
      /## Emails[\s\S]*\| Happy path \| 0 \|\n\| Edge case \| 1 \|\n\| With a failed read \| 1 \|/
    );
  });
});

describe("edge-cases.csv", () => {
  it("gives the stranded claim_payer lamports of each wallet", () => {
    const columns = EDGE_CASES_HEADER.trim().split(",");
    expect(columns).to.include("claim_payer_lamports");
    const line = edgeCaseCsvLine({
      line: 2,
      email: "a@x",
      magicWallet: key(),
      classification: {
        ...classifyWallet(wallet(), prices, opts),
        claimPayerStranded: 40_000 as Lamports,
      },
    });
    const fields = line.trim().split(",");
    expect(fields).to.have.length(columns.length);
    expect(fields[columns.indexOf("claim_payer_lamports")]).to.equal("40000");
  });
});

describe("RunSummary, stranded claim_payer SOL", () => {
  const render = (lamports: number[]) => {
    const summary = new RunSummary();
    lamports.forEach((stranded, i) =>
      summary.add({
        line: i + 2,
        email: `${i}@x`,
        magicWallet: key(),
        classification: {
          ...classifyWallet(wallet(), prices, opts),
          claimPayerStranded: stranded as Lamports,
        },
      })
    );
    summary.add({ line: 99, email: "e@x", magicWallet: key(), error: "boom" });
    return summary.render({
      input: "in.csv",
      minUsd: 1,
      edgeUsd: 1,
      minLiquidity: 1000,
    });
  };

  it("gives the total, the wallet count, the max and the median", () => {
    expect(
      render([0, 3_000_000_000, 1_000_000_000, 0, 500_000_000])
    ).to.include(
      "Stranded claim_payer SOL (not returned by teardown): 4.500000000 SOL across 3 wallets. Max 3.000000000 SOL, median 1.000000000 SOL."
    );
  });

  it("takes the mean of the two middle wallets for an even count", () => {
    expect(render([40_000, 20_000])).to.include(
      "0.000060000 SOL across 2 wallets. Max 0.000040000 SOL, median 0.000030000 SOL."
    );
  });

  it("says zero when no wallet strands SOL", () => {
    expect(render([0])).to.include(
      "Stranded claim_payer SOL (not returned by teardown): 0.000000000 SOL across 0 wallets."
    );
    expect(render([0])).not.to.include("Max");
  });
});

describe("RunSummary, ignored dust", () => {
  it("counts the wallets and the mints, with no row per wallet", () => {
    const summary = new RunSummary();
    const unpriced = key();
    const holdings = [
      [token(OTHER_MINT, 0.1, { program: "token-2022" })],
      [token(OTHER_MINT, 0.1), token(unpriced, 5)],
      [token(HNT_MINT.toBase58(), 10)],
    ];
    holdings.forEach((tokens, i) =>
      summary.add({
        line: i + 2,
        email: `${i}@x`,
        magicWallet: key(),
        classification: classifyWallet(wallet({ tokens }), prices, opts),
      })
    );
    const md = summary.render({
      input: "in.csv",
      minUsd: 0,
      edgeUsd: 1,
      minLiquidity: 1000,
    });
    expect(md).to.include(
      "Ignored dust: 2 wallets hold 2 mints off the happy path that are worth less than $1.00 or have no price."
    );
    expect(md).to.include("| Already migrated | 2 |");
    expect(md).to.include("0 wallets keep holdings");
  });
});

describe("lamports", () => {
  it("takes an amount, a part of a lamport too", () => {
    expect(lamports(0)).to.equal(0);
    expect(lamports(2_039_280)).to.equal(2_039_280);
    expect(lamports(1.5)).to.equal(1.5);
  });

  it("refuses a number that is not an amount", () => {
    for (const n of [-1, NaN, Infinity])
      expect(() => lamports(n)).to.throw(RangeError, "lamports");
  });
});

describe("splitShare", () => {
  const partner = Keypair.generate().publicKey;

  it("reads a weight and a fixed amount", () => {
    expect(splitShare(partner, { share: { amount: 40 } })).to.deep.equal({
      wallet: partner.toBase58(),
      kind: "share",
      amount: "40",
    });
    expect(
      splitShare(partner, { fixed: { amount: new BN("18446744073709551615") } })
    ).to.deep.equal({
      wallet: partner.toBase58(),
      kind: "fixed",
      amount: "18446744073709551615",
    });
  });

  it("throws on a share with no amount", () => {
    expect(() => splitShare(partner, {})).to.throw(
      `the share of ${partner.toBase58()} has no amount`
    );
  });
});

describe("isHotspotAsset", () => {
  const creator = Keypair.generate().publicKey;
  const verified = [{ address: creator.toBase58(), verified: true }];

  it("needs the hotspot creator, verified", () => {
    expect(isHotspotAsset(verified, "x", creator)).to.equal(true);
    expect(
      isHotspotAsset(
        [{ address: creator.toBase58(), verified: false }],
        "x",
        creator
      )
    ).to.equal(false);
  });

  it("leaves out Helium Mobile Subscriber NFTs", () => {
    expect(
      isHotspotAsset(verified, HELIUM_MOBILE_SUBSCRIBER_COLLECTION, creator)
    ).to.equal(false);
  });
});

describe("classifyWallet, movable value", () => {
  const edge = { minUsd: 0, edgeUsd: 1 };

  it("calls a Token-2022 balance below the edge already migrated", () => {
    const t22 = key();
    const c = classifyWallet(
      wallet({ tokens: [token(t22, 1, { program: "spl-token-2022" })] }),
      new Map([...prices, [t22, { usd: 0.5, liquidity: 1e6 }]]),
      edge
    );
    expect(c.status).to.equal("already-migrated");
  });

  it("does not count a frozen ATA of value as movable value", () => {
    const c = classifyWallet(
      wallet({
        tokens: [token(HNT_MINT.toBase58(), 100, { frozen: true })],
      }),
      prices,
      edge
    );
    expect(c.status).to.equal("already-migrated");
  });

  it("calls a non-associated HNT account already migrated", () => {
    const c = classifyWallet(
      wallet({
        tokens: [token(HNT_MINT.toBase58(), 100, { associated: false })],
      }),
      prices,
      edge
    );
    expect(c.status).to.equal("already-migrated");
  });

  it("sums movable happy-path tokens below minUsd each", () => {
    const c = classifyWallet(
      wallet({
        tokens: [token(HNT_MINT.toBase58(), 0.3), token(USDC_MINT, 0.6)],
      }),
      prices,
      opts
    );
    expect(c.status).to.equal("happy-path");
  });
});

describe("jupiterPriceFetcher", () => {
  it("reads a usdPrice of 0 as no price", async () => {
    const get = axios.get;
    axios.get = (async () => ({
      status: 200,
      data: {
        [HNT_MINT.toBase58()]: { usdPrice: 0, liquidity: 1e6 },
        [USDC_MINT]: { usdPrice: 1, liquidity: 1e9 },
      },
    })) as typeof axios.get;
    try {
      const fetched = await jupiterPriceFetcher("http://jupiter.invalid")([
        HNT_MINT.toBase58(),
        USDC_MINT,
      ]);
      expect(fetched.has(HNT_MINT.toBase58())).to.equal(false);
      expect(fetched.get(USDC_MINT)?.usd).to.equal(1);
    } finally {
      axios.get = get;
    }
  });
});

describe("PriceCache, omitted mints", () => {
  it("asks again for a mint the fetcher omitted", async () => {
    let calls = 0;
    const cache = new PriceCache(async () => {
      calls++;
      return calls === 1
        ? new Map()
        : new Map([[SOL_MINT, { usd: 100, liquidity: 1e9 }]]);
    }, 1000);

    await cache.load([SOL_MINT]);
    const second = await cache.load([SOL_MINT]);

    expect(calls).to.equal(2);
    expect(second.has(SOL_MINT)).to.equal(true);
  });
});
