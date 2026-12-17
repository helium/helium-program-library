import {
  ACCOUNT_SIZE,
  AccountLayout,
  AccountState,
  ASSOCIATED_TOKEN_PROGRAM_ID,
  NATIVE_MINT,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import { AccountInfo, Keypair, PublicKey } from "@solana/web3.js";
import { expect } from "chai";
import { describe, it } from "mocha";
import {
  solTransferGroup,
  sourceCannotSendSol,
  wrappedSolLamports,
} from "../../src/server/api/routers/migration/procedures/helpers/wrapped-sol-unwrap";

const source = Keypair.generate().publicKey;
const destination = Keypair.generate().publicKey;

const CLOSE_ACCOUNT = 9;
const SYSTEM_TRANSFER = 2;

/** A wrapped SOL token account that holds 5000 wrapped lamports. */
const wrappedSol = (
  owner: PublicKey,
  over: { programOwner?: PublicKey; closeAuthority?: PublicKey } = {}
): AccountInfo<Buffer> => {
  const data = Buffer.alloc(ACCOUNT_SIZE);
  AccountLayout.encode(
    {
      mint: NATIVE_MINT,
      owner,
      amount: BigInt(5000),
      delegateOption: 0,
      delegate: PublicKey.default,
      state: AccountState.Initialized,
      isNativeOption: 1,
      isNative: BigInt(2_039_280),
      delegatedAmount: BigInt(0),
      closeAuthorityOption: over.closeAuthority ? 1 : 0,
      closeAuthority: over.closeAuthority ?? PublicKey.default,
    },
    data
  );
  return {
    owner: over.programOwner ?? TOKEN_PROGRAM_ID,
    data,
    lamports: 2_044_280,
    executable: false,
  };
};

describe("wrappedSolLamports", () => {
  it("is the whole lamport balance of the source's wrapped SOL account", () => {
    expect(wrappedSolLamports(source, wrappedSol(source))).to.eq(
      BigInt(2_044_280)
    );
  });

  it("is zero without an account", () => {
    expect(wrappedSolLamports(source, null)).to.eq(BigInt(0));
  });

  it("is zero for an account the source cannot close", () => {
    const other = Keypair.generate().publicKey;

    expect(wrappedSolLamports(source, wrappedSol(other))).to.eq(BigInt(0));
    expect(
      wrappedSolLamports(source, wrappedSol(source, { closeAuthority: other }))
    ).to.eq(BigInt(0));
    expect(
      wrappedSolLamports(source, wrappedSol(source, { programOwner: other }))
    ).to.eq(BigInt(0));
  });
});

describe("solTransferGroup", () => {
  it("closes the wrapped SOL account to the source before the SOL transfer", () => {
    const [close, transfer, ...rest] = solTransferGroup({
      source,
      destination,
      lamports: BigInt(3_000_000),
      unwrap: "wrapped-sol-account",
    });
    const wrappedSolAccount = PublicKey.findProgramAddressSync(
      [source.toBuffer(), TOKEN_PROGRAM_ID.toBuffer(), NATIVE_MINT.toBuffer()],
      ASSOCIATED_TOKEN_PROGRAM_ID
    )[0];

    expect(rest).to.have.length(0);
    expect(close.programId.equals(TOKEN_PROGRAM_ID)).to.eq(true);
    expect(close.data[0]).to.eq(CLOSE_ACCOUNT);
    expect(close.keys.map((key) => key.pubkey.toBase58())).to.deep.eq([
      wrappedSolAccount.toBase58(),
      source.toBase58(),
      source.toBase58(),
    ]);
    expect(transfer.data.readUInt32LE(0)).to.eq(SYSTEM_TRANSFER);
    expect(transfer.data.readBigUInt64LE(4)).to.eq(BigInt(3_000_000));
    expect(transfer.keys.map((key) => key.pubkey.toBase58())).to.deep.eq([
      source.toBase58(),
      destination.toBase58(),
    ]);
  });

  it("is the SOL transfer alone when there is nothing to unwrap", () => {
    const group = solTransferGroup({
      source,
      destination,
      lamports: BigInt(3_000_000),
      unwrap: "none",
    });

    expect(group).to.have.length(1);
    expect(group[0].data.readUInt32LE(0)).to.eq(SYSTEM_TRANSFER);
  });
});

describe("sourceCannotSendSol", () => {
  const systemAccount = (data: Buffer): AccountInfo<Buffer> => ({
    owner: PublicKey.default,
    data,
    lamports: 5_000_000,
    executable: false,
  });

  it("is true for a source that is a nonce account", () => {
    expect(sourceCannotSendSol(systemAccount(Buffer.alloc(80)))).to.eq(true);
  });

  it("is false for a plain wallet or a missing account", () => {
    expect(sourceCannotSendSol(systemAccount(Buffer.alloc(0)))).to.eq(false);
    expect(sourceCannotSendSol(null)).to.eq(false);
  });
});
