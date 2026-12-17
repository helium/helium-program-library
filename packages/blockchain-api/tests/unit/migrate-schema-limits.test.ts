import { Keypair } from "@solana/web3.js";
import { expect } from "chai";
import { describe, it } from "mocha";
import {
  MigrateInputSchema,
  MigrateOutputSchema,
} from "../../../blockchain-api-client/src/schemas/migration";

const key = () => Keypair.generate().publicKey.toBase58();

const input = (over: { tokens?: number; coreAssets?: number }) => ({
  sourceWallet: key(),
  destinationWallet: key(),
  tokens: Array.from({ length: over.tokens ?? 0 }, () => ({
    mint: key(),
    amount: "1",
  })),
  coreAssets: Array.from({ length: over.coreAssets ?? 0 }, key),
});

const output = (manualAssets: unknown[]) => ({
  transactionData: { transactions: [], parallel: false },
  estimatedSolFee: {
    amount: "0",
    decimals: 9,
    uiAmount: 0,
    uiAmountString: "0",
    mint: "So11111111111111111111111111111111111111112",
  },
  manualAssets,
});

describe("MigrateInputSchema limits", () => {
  it("refuses more than 100 tokens", () => {
    expect(MigrateInputSchema.safeParse(input({ tokens: 101 })).success).to.eq(
      false
    );
    expect(MigrateInputSchema.safeParse(input({ tokens: 100 })).success).to.eq(
      true
    );
  });

  it("refuses more than 100 Core assets", () => {
    expect(
      MigrateInputSchema.safeParse(input({ coreAssets: 101 })).success
    ).to.eq(false);
    expect(
      MigrateInputSchema.safeParse(input({ coreAssets: 100 })).success
    ).to.eq(true);
  });
});

describe("MigrateOutputSchema manualAssets", () => {
  it("accepts a token or Core asset with a reason", () => {
    expect(
      MigrateOutputSchema.safeParse(
        output([{ id: key(), kind: "token", reason: "the mint is paused" }])
      ).success
    ).to.eq(true);
  });

  it("refuses another kind", () => {
    expect(
      MigrateOutputSchema.safeParse(
        output([{ id: key(), kind: "x", reason: "the mint is paused" }])
      ).success
    ).to.eq(false);
  });
});
