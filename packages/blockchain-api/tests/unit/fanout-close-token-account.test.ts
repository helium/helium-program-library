import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import { AccountInfo, Keypair, PublicKey } from "@solana/web3.js";
import { expect } from "chai";
import { describe, it } from "mocha";
import {
  fanoutCloseCreatesTokenAccount,
  sourceCanPayFanoutCloseRent,
} from "../../src/server/api/routers/migration/procedures/helpers/fanout-close-token-account";

const HNT_MINT = new PublicKey("hntyVP6YFm1Hg25TN9WGLqM12b8TQmcknKrdu1oxWux");
const owner = Keypair.generate().publicKey;
const otherMint = Keypair.generate().publicKey;

/** The associated token account of `owner` for `mint`, from its seeds. */
const tokenAccount = (mint: PublicKey) =>
  PublicKey.findProgramAddressSync(
    [owner.toBuffer(), TOKEN_PROGRAM_ID.toBuffer(), mint.toBuffer()],
    ASSOCIATED_TOKEN_PROGRAM_ID,
  )[0];

/** A connection on which only `existing` accounts exist. */
const connectionWith = (...existing: PublicKey[]) => ({
  getAccountInfo: async (address: PublicKey) =>
    existing.some((key) => key.equals(address))
      ? ({ lamports: 2039280 } as AccountInfo<Buffer>)
      : null,
});

describe("fanoutCloseCreatesTokenAccount", () => {
  it("creates the account for a non-HNT fanout when the owner holds only an HNT account", async () => {
    expect(
      await fanoutCloseCreatesTokenAccount(
        connectionWith(tokenAccount(HNT_MINT)),
        { mint: otherMint, owner, transferredMints: [] },
      ),
    ).to.eq(true);
  });

  it("creates no account for a non-HNT fanout when the owner holds one for its mint", async () => {
    expect(
      await fanoutCloseCreatesTokenAccount(
        connectionWith(tokenAccount(otherMint)),
        { mint: otherMint, owner, transferredMints: [] },
      ),
    ).to.eq(false);
  });

  it("creates the account again when this call transfers the fanout's mint", async () => {
    expect(
      await fanoutCloseCreatesTokenAccount(
        connectionWith(tokenAccount(otherMint)),
        { mint: otherMint, owner, transferredMints: [otherMint.toBase58()] },
      ),
    ).to.eq(true);
  });

  it("creates no account when this call transfers only another mint", async () => {
    expect(
      await fanoutCloseCreatesTokenAccount(
        connectionWith(tokenAccount(otherMint)),
        { mint: otherMint, owner, transferredMints: [HNT_MINT.toBase58()] },
      ),
    ).to.eq(false);
  });
});

describe("sourceCanPayFanoutCloseRent", () => {
  // Rent-exempt minimums: a token account and a wallet with no data.
  const TOKEN_ACCOUNT_RENT = BigInt(2039280);
  const MIN_WALLET = BigInt(890880);

  const canPay = (
    sourceLamports: bigint,
    {
      reservedLamports = BigInt(0),
      solTransfer = "none",
    }: { reservedLamports?: bigint; solTransfer?: "none" | "requested" } = {},
  ) =>
    sourceCanPayFanoutCloseRent({
      sourceLamports,
      reservedLamports,
      rentLamports: TOKEN_ACCOUNT_RENT,
      minWalletLamports: MIN_WALLET,
      solTransfer,
    });

  it("pays the rent with a balance that the payment empties", () => {
    expect(canPay(BigInt(2039280))).to.eq(true);
  });

  it("does not pay the rent with a balance below it", () => {
    expect(canPay(BigInt(2039279))).to.eq(false);
  });

  it("does not pay the rent when 1 lamport would stay in the wallet", () => {
    expect(canPay(BigInt(2039281))).to.eq(false);
  });

  it("does not pay the rent when 1 lamport less than the wallet minimum would stay", () => {
    expect(canPay(BigInt(2930159))).to.eq(false);
  });

  it("pays the rent when the wallet minimum would stay", () => {
    expect(canPay(BigInt(2930160))).to.eq(true);
  });

  it("counts the rent that earlier closes in the call take", () => {
    const reservedLamports = BigInt(2039280);
    expect(canPay(BigInt(4078560), { reservedLamports })).to.eq(true);
    expect(canPay(BigInt(4078561), { reservedLamports })).to.eq(false);
    expect(canPay(BigInt(4078559), { reservedLamports })).to.eq(false);
  });

  it("pays the rent from any balance that covers it when the call also transfers SOL", () => {
    expect(canPay(BigInt(2039281), { solTransfer: "requested" })).to.eq(true);
    expect(canPay(BigInt(2039279), { solTransfer: "requested" })).to.eq(false);
  });
});
