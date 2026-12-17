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
  commitApiUrl,
  decodeTx,
  DEFAULT_API_URL,
} from "../src/force-migrate/endpoint";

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

describe("decodeTx", () => {
  it("reads signers, CU limit and CU price", () => {
    expect(decodeTx(tx(200_000, 1_234))).to.deep.equal({
      signatures: 2,
      computeUnitLimit: 200_000,
      computeUnitPrice: 1_234,
    });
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
