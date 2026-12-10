import { AccountInfo, PublicKey, SystemProgram } from "@solana/web3.js";
import { expect } from "chai";
import { tokenAccountExists } from "../src/tokenAccount";

// SPL Token program id and token account length, written out here.
const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const TOKEN_ACCOUNT_LEN = 165;

const info = (owner: string, len: number): AccountInfo<Buffer> => ({
  owner: new PublicKey(owner),
  data: Buffer.alloc(len),
  lamports: 1,
  executable: false,
  rentEpoch: 0,
});

describe("tokenAccountExists", () => {
  it("is false for no account", () => {
    expect(tokenAccountExists(null)).to.eq(false);
  });

  it("is true for a token-program account of token account size", () => {
    expect(tokenAccountExists(info(TOKEN_PROGRAM, TOKEN_ACCOUNT_LEN))).to.eq(
      true
    );
  });

  it("is false for a system-owned account at the address", () => {
    expect(
      tokenAccountExists(
        info(SystemProgram.programId.toBase58(), TOKEN_ACCOUNT_LEN)
      )
    ).to.eq(false);
  });

  it("is false for a token-program account that is too small", () => {
    expect(
      tokenAccountExists(info(TOKEN_PROGRAM, TOKEN_ACCOUNT_LEN - 1))
    ).to.eq(false);
  });
});
