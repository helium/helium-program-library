import { expect } from "chai";
import {
  noPrivyLookup,
  PrivyCache,
  PrivyResult,
  privyResult,
} from "../src/force-migrate/privy";

const wallet = (chain_type: string, address: string) => ({
  type: "wallet",
  chain_type,
  address,
  wallet_client_type: "privy",
});

describe("privyResult", () => {
  it("takes the first Solana wallet and counts them all", () => {
    const user = {
      linked_accounts: [
        { type: "email", address: "a@x" },
        wallet("ethereum", "0xabc"),
        wallet("solana", "First"),
        wallet("solana", "Second"),
      ],
    };
    expect(privyResult(user)).to.deep.equal({
      kind: "existing",
      wallet: "First",
      solanaWallets: 2,
    });
  });

  it("skips a linked external Solana wallet", () => {
    const user = {
      linked_accounts: [
        { ...wallet("solana", "Phantom"), wallet_client_type: "phantom" },
        wallet("solana", "Embedded"),
      ],
    };
    expect(privyResult(user)).to.deep.equal({
      kind: "existing",
      wallet: "Embedded",
      solanaWallets: 1,
    });
  });

  it("calls a user without a Solana wallet no-wallet", () => {
    expect(
      privyResult({ linked_accounts: [wallet("ethereum", "0xabc")] })
    ).to.deep.equal({ kind: "no-wallet" });
    expect(privyResult({})).to.deep.equal({ kind: "no-wallet" });
  });
});

describe("PrivyCache", () => {
  it("looks up each email once, trimmed and lowercased", async () => {
    const asked: string[] = [];
    const cache = new PrivyCache(async (email): Promise<PrivyResult> => {
      asked.push(email);
      return { kind: "new" };
    });
    await Promise.all([
      cache.get("A@X.com"),
      cache.get(" a@x.com "),
      cache.get("b@x.com"),
    ]);
    expect(asked).to.deep.equal(["a@x.com", "b@x.com"]);
  });
});

describe("noPrivyLookup", () => {
  it("is a plain function that resolves to unknown", async () => {
    expect(noPrivyLookup.constructor.name).to.equal("Function");
    expect(await noPrivyLookup("x@example.com")).to.deep.equal({
      kind: "unknown",
      reason: "no Privy credentials",
    });
  });
});
