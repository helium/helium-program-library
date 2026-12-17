import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  TOKEN_2022_PROGRAM_ID,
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
const tokenAccount = (owner: PublicKey, tokenProgram = TOKEN_PROGRAM_ID) =>
  PublicKey.findProgramAddressSync(
    [owner.toBuffer(), tokenProgram.toBuffer(), mint.toBuffer()],
    ASSOCIATED_TOKEN_PROGRAM_ID
  )[0];

// SPL token instruction numbers.
const TRANSFER_CHECKED = 12;
const CLOSE_ACCOUNT = 9;
const TRANSFER_FEE_EXTENSION = 26;
const HARVEST_WITHHELD_TO_MINT = 4;

const group = (
  destinationTokenAccount: "exists" | "missing",
  tokenProgram = TOKEN_PROGRAM_ID,
  withheldFees: "harvest" | "none" = "none"
) =>
  tokenTransferGroup({
    feePayer,
    source,
    destination,
    mint,
    tokenProgram,
    amount: BigInt(1500),
    decimals: 6,
    destinationTokenAccount,
    withheldFees,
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

  it("moves a Token-2022 balance with the Token-2022 program and its token accounts", () => {
    const [create, transfer, close] = group("missing", TOKEN_2022_PROGRAM_ID);
    const sourceAccount = tokenAccount(source, TOKEN_2022_PROGRAM_ID);
    const destinationAccount = tokenAccount(destination, TOKEN_2022_PROGRAM_ID);

    expect(create.programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID)).to.eq(true);
    expect(keys(create)).to.deep.eq([
      feePayer.toBase58(),
      destinationAccount.toBase58(),
      destination.toBase58(),
      mint.toBase58(),
      "11111111111111111111111111111111",
      "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
    ]);
    expect(transfer.programId.toBase58()).to.eq(
      "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"
    );
    expect(transfer.data[0]).to.eq(TRANSFER_CHECKED);
    expect(keys(transfer)).to.deep.eq([
      sourceAccount.toBase58(),
      mint.toBase58(),
      destinationAccount.toBase58(),
      source.toBase58(),
    ]);
    expect(close.programId.toBase58()).to.eq(
      "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"
    );
    expect(close.data[0]).to.eq(CLOSE_ACCOUNT);
    expect(keys(close)).to.deep.eq([
      sourceAccount.toBase58(),
      feePayer.toBase58(),
      source.toBase58(),
    ]);
  });

  it("harvests withheld transfer fees to the mint right before the close", () => {
    const missing = group("missing", TOKEN_2022_PROGRAM_ID, "harvest");
    const exists = group("exists", TOKEN_2022_PROGRAM_ID, "harvest");
    const sourceAccount = tokenAccount(source, TOKEN_2022_PROGRAM_ID);

    expect(missing.map((ix) => ix.data[0])).to.deep.eq([
      1,
      TRANSFER_CHECKED,
      TRANSFER_FEE_EXTENSION,
      CLOSE_ACCOUNT,
    ]);
    expect(exists.map((ix) => ix.data[0])).to.deep.eq([
      TRANSFER_CHECKED,
      TRANSFER_FEE_EXTENSION,
      CLOSE_ACCOUNT,
    ]);
    const harvest = exists[1];
    expect(harvest.programId.equals(TOKEN_2022_PROGRAM_ID)).to.eq(true);
    expect([...harvest.data]).to.deep.eq([
      TRANSFER_FEE_EXTENSION,
      HARVEST_WITHHELD_TO_MINT,
    ]);
    expect(keys(harvest)).to.deep.eq([
      mint.toBase58(),
      sourceAccount.toBase58(),
    ]);
    expect(keys(missing[3])).to.deep.eq([
      sourceAccount.toBase58(),
      feePayer.toBase58(),
      source.toBase58(),
    ]);
  });
});
