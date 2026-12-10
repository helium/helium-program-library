import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import { Keypair, PublicKey } from "@solana/web3.js";
import { expect } from "chai";
import { describe, it } from "mocha";
import { tokenTransferGroup } from "../../src/server/api/routers/migration/procedures/helpers/token-transfer-group";

const feePayer = Keypair.generate().publicKey;
const source = Keypair.generate().publicKey;
const destination = Keypair.generate().publicKey;
const mint = Keypair.generate().publicKey;

/** The associated token account of `owner` for `mint`, from its seeds. */
const tokenAccount = (owner: PublicKey) =>
  PublicKey.findProgramAddressSync(
    [owner.toBuffer(), TOKEN_PROGRAM_ID.toBuffer(), mint.toBuffer()],
    ASSOCIATED_TOKEN_PROGRAM_ID,
  )[0];

// SPL token instruction numbers.
const TRANSFER_CHECKED = 12;
const CLOSE_ACCOUNT = 9;

const group = (destinationTokenAccount: "exists" | "missing") =>
  tokenTransferGroup({
    feePayer,
    source,
    destination,
    mint,
    amount: BigInt(1500),
    decimals: 6,
    destinationTokenAccount,
  });

const keys = (ix: { keys: { pubkey: PublicKey }[] }) =>
  ix.keys.map((key) => key.pubkey.toBase58());

describe("tokenTransferGroup", () => {
  it("creates a missing destination token account from the fee payer and gives it the source account's rent", () => {
    const [create, transfer, close] = group("missing");

    expect(create.programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID)).to.eq(true);
    expect(keys(create).slice(0, 4)).to.deep.eq([
      feePayer.toBase58(),
      tokenAccount(destination).toBase58(),
      destination.toBase58(),
      mint.toBase58(),
    ]);
    expect(transfer.data[0]).to.eq(TRANSFER_CHECKED);
    expect(close.data[0]).to.eq(CLOSE_ACCOUNT);
    expect(keys(close)).to.deep.eq([
      tokenAccount(source).toBase58(),
      feePayer.toBase58(),
      source.toBase58(),
    ]);
  });

  it("gives the source account's rent to the destination wallet when its token account exists", () => {
    const instructions = group("exists");
    const [transfer, close] = instructions;

    expect(instructions).to.have.length(2);
    expect(transfer.data[0]).to.eq(TRANSFER_CHECKED);
    expect(keys(transfer)).to.deep.eq([
      tokenAccount(source).toBase58(),
      mint.toBase58(),
      tokenAccount(destination).toBase58(),
      source.toBase58(),
    ]);
    expect(transfer.data.readBigUInt64LE(1)).to.eq(BigInt(1500));
    expect(close.data[0]).to.eq(CLOSE_ACCOUNT);
    expect(keys(close)).to.deep.eq([
      tokenAccount(source).toBase58(),
      destination.toBase58(),
      source.toBase58(),
    ]);
  });

  it("names the fee payer in no instruction when the destination token account exists", () => {
    const named = group("exists").flatMap(keys);

    expect(named).to.not.include(feePayer.toBase58());
  });
});
