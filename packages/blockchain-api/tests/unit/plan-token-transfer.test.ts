import {
  ACCOUNT_SIZE,
  AccountLayout,
  AccountState,
  ASSOCIATED_TOKEN_PROGRAM_ID,
  MINT_SIZE,
  MintLayout,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import { AccountInfo, Keypair, PublicKey } from "@solana/web3.js";
import { expect } from "chai";
import { describe, it } from "mocha";
import {
  planTokenTransfer,
  tokenProgramOf,
} from "../../src/server/api/routers/migration/procedures/helpers/plan-token-transfer";

const feePayer = Keypair.generate().publicKey;
const source = Keypair.generate().publicKey;
const destination = Keypair.generate().publicKey;
const mint = Keypair.generate().publicKey;

// Token instruction numbers.
const TRANSFER_CHECKED = 12;
const CLOSE_ACCOUNT = 9;
const CREATE_IDEMPOTENT = 1;

// Token-2022 extension numbers and account types, from the program's layout.
const TRANSFER_FEE_AMOUNT = 2;
const NON_TRANSFERABLE = 9;
const TRANSFER_HOOK = 14;
const MINT_TYPE = 1;
const ACCOUNT_TYPE = 2;

const account = (owner: PublicKey, data: Buffer): AccountInfo<Buffer> => ({
  owner,
  data,
  lamports: 2_000_000,
  executable: false,
});

/** One extension entry: type, length, value. */
const extension = (type: number, value: Buffer) => {
  const head = Buffer.alloc(4);
  head.writeUInt16LE(type, 0);
  head.writeUInt16LE(value.length, 2);
  return Buffer.concat([head, value]);
};

/** Token-2022 data: the base padded to the account size, a type, extensions. */
const extended = (base: Buffer, type: number, extensions: Buffer[]) =>
  Buffer.concat([
    base,
    Buffer.alloc(ACCOUNT_SIZE - base.length),
    Buffer.from([type]),
    ...extensions,
  ]);

const mintData = () => {
  const data = Buffer.alloc(MINT_SIZE);
  MintLayout.encode(
    {
      mintAuthorityOption: 0,
      mintAuthority: PublicKey.default,
      supply: BigInt(1_000_000),
      decimals: 6,
      isInitialized: true,
      freezeAuthorityOption: 0,
      freezeAuthority: PublicKey.default,
    },
    data
  );
  return data;
};

const tokenAccountData = (
  owner: PublicKey,
  amount: bigint,
  state = AccountState.Initialized
) => {
  const data = Buffer.alloc(ACCOUNT_SIZE);
  AccountLayout.encode(
    {
      mint,
      owner,
      amount,
      delegateOption: 0,
      delegate: PublicKey.default,
      state,
      isNativeOption: 0,
      isNative: BigInt(0),
      delegatedAmount: BigInt(0),
      closeAuthorityOption: 0,
      closeAuthority: PublicKey.default,
    },
    data
  );
  return data;
};

const withheld = (amount: bigint) => {
  const value = Buffer.alloc(8);
  value.writeBigUInt64LE(amount);
  return extension(TRANSFER_FEE_AMOUNT, value);
};

const tokenAccount = (owner: PublicKey, tokenProgram: PublicKey) =>
  PublicKey.findProgramAddressSync(
    [owner.toBuffer(), tokenProgram.toBuffer(), mint.toBuffer()],
    ASSOCIATED_TOKEN_PROGRAM_ID
  )[0];

const plan = (over: {
  tokenProgram?: PublicKey;
  mintAccount?: AccountInfo<Buffer>;
  sourceAccount?: AccountInfo<Buffer> | null;
  destinationAccount?: AccountInfo<Buffer> | null;
}) => {
  const tokenProgram = over.tokenProgram ?? TOKEN_2022_PROGRAM_ID;
  return planTokenTransfer({
    feePayer,
    source,
    destination,
    mint,
    tokenProgram,
    mintAccount:
      over.mintAccount ??
      account(tokenProgram, extended(mintData(), MINT_TYPE, [])),
    sourceAccount:
      over.sourceAccount === undefined
        ? account(
            tokenProgram,
            extended(tokenAccountData(source, BigInt(1500)), ACCOUNT_TYPE, [
              withheld(BigInt(0)),
            ])
          )
        : over.sourceAccount,
    destinationAccount: over.destinationAccount ?? null,
  });
};

const kinds = (group: { data: Buffer }[] | null) =>
  group?.map((ix) => ix.data[0]);

describe("tokenProgramOf", () => {
  it("reads the token program from the owner of the mint account", () => {
    expect(
      tokenProgramOf(account(TOKEN_PROGRAM_ID, mintData()))?.toBase58()
    ).to.eq("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
    expect(
      tokenProgramOf(account(TOKEN_2022_PROGRAM_ID, mintData()))?.toBase58()
    ).to.eq("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
  });

  it("has no token program for a missing account or another owner", () => {
    expect(tokenProgramOf(null)).to.eq(null);
    expect(
      tokenProgramOf(account(Keypair.generate().publicKey, mintData()))
    ).to.eq(null);
  });
});

describe("planTokenTransfer", () => {
  it("moves the whole Token-2022 balance and closes the source account", () => {
    const { group, warning } = plan({});

    expect(kinds(group)).to.deep.eq([
      CREATE_IDEMPOTENT,
      TRANSFER_CHECKED,
      CLOSE_ACCOUNT,
    ]);
    const transfer = group![1];
    expect(transfer.programId.equals(TOKEN_2022_PROGRAM_ID)).to.eq(true);
    expect(transfer.data.readBigUInt64LE(1)).to.eq(BigInt(1500));
    expect(transfer.data[9]).to.eq(6);
    expect(transfer.keys[2].pubkey.toBase58()).to.eq(
      tokenAccount(destination, TOKEN_2022_PROGRAM_ID).toBase58()
    );
    expect(warning).to.eq(undefined);
  });

  it("moves an SPL token as before", () => {
    const { group, warning } = plan({
      tokenProgram: TOKEN_PROGRAM_ID,
      mintAccount: account(TOKEN_PROGRAM_ID, mintData()),
      sourceAccount: account(
        TOKEN_PROGRAM_ID,
        tokenAccountData(source, BigInt(1500))
      ),
      destinationAccount: account(
        TOKEN_PROGRAM_ID,
        tokenAccountData(destination, BigInt(7))
      ),
    });

    expect(kinds(group)).to.deep.eq([TRANSFER_CHECKED, CLOSE_ACCOUNT]);
    expect(group![0].programId.equals(TOKEN_PROGRAM_ID)).to.eq(true);
    expect(warning).to.eq(undefined);
  });

  it("keeps a source account with withheld transfer fees open, with a warning", () => {
    const { group, warning } = plan({
      sourceAccount: account(
        TOKEN_2022_PROGRAM_ID,
        extended(tokenAccountData(source, BigInt(1500)), ACCOUNT_TYPE, [
          withheld(BigInt(60)),
        ])
      ),
    });

    expect(kinds(group)).to.deep.eq([CREATE_IDEMPOTENT, TRANSFER_CHECKED]);
    expect(warning).to.eq(
      `Left the source token account of ${mint.toBase58()} open: it holds withheld transfer fees and cannot be closed`
    );
  });

  it("skips a frozen source account", () => {
    const { group, warning } = plan({
      sourceAccount: account(
        TOKEN_2022_PROGRAM_ID,
        extended(
          tokenAccountData(source, BigInt(1500), AccountState.Frozen),
          ACCOUNT_TYPE,
          []
        )
      ),
    });

    expect(group).to.eq(null);
    expect(warning).to.eq(
      `Skipping ${mint.toBase58()}: token account is frozen and cannot be transferred`
    );
  });

  it("skips a missing or empty source account", () => {
    const empty = account(
      TOKEN_2022_PROGRAM_ID,
      extended(tokenAccountData(source, BigInt(0)), ACCOUNT_TYPE, [])
    );

    for (const sourceAccount of [null, empty]) {
      const { group, warning } = plan({ sourceAccount });
      expect(group).to.eq(null);
      expect(warning).to.eq(
        `Skipping ${mint.toBase58()}: no balance to migrate`
      );
    }
  });

  it("skips an account that is not a mint of its token program", () => {
    const { group, warning } = plan({
      mintAccount: account(TOKEN_2022_PROGRAM_ID, Buffer.alloc(40)),
    });

    expect(group).to.eq(null);
    expect(warning).to.eq(
      `Skipping ${mint.toBase58()}: not a supported SPL token mint`
    );
  });

  it("skips a mint with a transfer hook program", () => {
    const hook = Buffer.concat([
      Buffer.alloc(32),
      Keypair.generate().publicKey.toBuffer(),
    ]);
    const { group, warning } = plan({
      mintAccount: account(
        TOKEN_2022_PROGRAM_ID,
        extended(mintData(), MINT_TYPE, [extension(TRANSFER_HOOK, hook)])
      ),
    });

    expect(group).to.eq(null);
    expect(warning).to.eq(
      `Skipping ${mint.toBase58()}: the mint has a transfer hook or is non-transferable`
    );
  });

  it("moves a mint whose transfer hook has no program", () => {
    const { group } = plan({
      mintAccount: account(
        TOKEN_2022_PROGRAM_ID,
        extended(mintData(), MINT_TYPE, [
          extension(TRANSFER_HOOK, Buffer.alloc(64)),
        ])
      ),
    });

    expect(kinds(group)).to.deep.eq([
      CREATE_IDEMPOTENT,
      TRANSFER_CHECKED,
      CLOSE_ACCOUNT,
    ]);
  });

  it("skips a non-transferable mint", () => {
    const { group, warning } = plan({
      mintAccount: account(
        TOKEN_2022_PROGRAM_ID,
        extended(mintData(), MINT_TYPE, [
          extension(NON_TRANSFERABLE, Buffer.alloc(0)),
        ])
      ),
    });

    expect(group).to.eq(null);
    expect(warning).to.eq(
      `Skipping ${mint.toBase58()}: the mint has a transfer hook or is non-transferable`
    );
  });

  it("pays no account for a destination token account the destination owns", () => {
    const { group } = plan({
      destinationAccount: account(
        TOKEN_2022_PROGRAM_ID,
        extended(tokenAccountData(destination, BigInt(0)), ACCOUNT_TYPE, [])
      ),
    });

    expect(kinds(group)).to.deep.eq([TRANSFER_CHECKED, CLOSE_ACCOUNT]);
    expect(group![1].keys[1].pubkey.equals(destination)).to.eq(true);
  });
});
