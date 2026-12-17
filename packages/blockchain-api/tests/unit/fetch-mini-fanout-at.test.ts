import { AccountInfo, Keypair, PublicKey } from "@solana/web3.js";
import { expect } from "chai";
import { describe, it } from "mocha";
import { fetchMiniFanoutAt } from "../../src/server/api/routers/migration/procedures/helpers/fetch-mini-fanout-at";

const programId = Keypair.generate().publicKey;
const key = Keypair.generate().publicKey;
const decoded = { shares: [] };

/** A mini-fanout reader that decodes every account to `decoded`. */
const program = {
  programId,
  coder: {
    accounts: {
      decode: (name: string, _data: Buffer) => {
        expect(name).to.eq("miniFanoutV0");
        return decoded;
      },
    },
  },
};

/** A connection that returns `info` for every key. */
const connectionWith = (info: AccountInfo<Buffer> | null) => ({
  getAccountInfo: async () => info,
});

const accountOwnedBy = (owner: PublicKey) =>
  ({
    owner,
    lamports: 2039280,
    data: Buffer.alloc(8),
    executable: false,
  }) as AccountInfo<Buffer>;

describe("fetchMiniFanoutAt", () => {
  it("reads no fanout when another program owns the account", async () => {
    expect(
      await fetchMiniFanoutAt(
        program,
        connectionWith(accountOwnedBy(Keypair.generate().publicKey)),
        key
      )
    ).to.eq(null);
  });

  it("reads no fanout when the account is missing", async () => {
    expect(await fetchMiniFanoutAt(program, connectionWith(null), key)).to.eq(
      null
    );
  });

  it("decodes the account when the mini-fanout program owns it", async () => {
    expect(
      await fetchMiniFanoutAt(
        program,
        connectionWith(accountOwnedBy(programId)),
        key
      )
    ).to.eq(decoded);
  });
});
