import { expect } from "chai";
import {
  PrivyCache,
  PrivyResult,
  privyResult,
} from "../src/force-migrate/privy";

const wallet = (chain_type: string, address: string) => ({
  type: "wallet",
  chain_type,
  address,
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
