import * as anchor from "@anchor-lang/core";
import { EPOCH_LENGTH, init as initHsd } from "@helium/helium-sub-daos-sdk";
import { Connection, Keypair, SYSVAR_CLOCK_PUBKEY } from "@solana/web3.js";
import yargs from "yargs/yargs";

// Borsh length of DaoEpochInfoV0 with delegation_rewards_claimed, discriminator included.
const MIN_DATA_LENGTH = 308;
// Same window as DelegatedPositionV0::is_claimed in state.rs.
const CLAIM_WINDOW_EPOCHS = 128;
// The epoch comes after the discriminator and done_calculating_scores.
const EPOCH_OFFSET = 8 + 1;

export async function run(args: any = process.argv) {
  const yarg = yargs(args).options({
    url: {
      alias: "u",
      default: "https://solana-rpc.web.helium.io",
      describe: "The solana url",
    },
  });
  const argv = await yarg.argv;
  // This script sends no transactions, so it needs no funded wallet.
  const provider = new anchor.AnchorProvider(
    new Connection(argv.url),
    new anchor.Wallet(Keypair.generate()),
    {}
  );
  const connection = provider.connection;
  const hsdProgram = await initHsd(provider);

  const clock = await connection.getAccountInfo(SYSVAR_CLOCK_PUBKEY);
  const currEpoch = Math.floor(
    Number(clock!.data.readBigInt64LE(8 * 4)) / EPOCH_LENGTH
  );

  // The RPC client does not return the data length with an empty data slice,
  // so this reads the whole accounts.
  const accounts = (
    await connection.getProgramAccounts(hsdProgram.programId, {
      filters: [{ memcmp: hsdProgram.coder.accounts.memcmp("daoEpochInfoV0") }],
    })
  )
    .map(({ pubkey, account }) => {
      const epoch =
        account.data.length >= EPOCH_OFFSET + 8
          ? Number(account.data.readBigUInt64LE(EPOCH_OFFSET))
          : null;
      return {
        epoch,
        daoEpochInfo: pubkey.toBase58(),
        dataLength: account.data.length,
        claimable: epoch !== null && epoch >= currEpoch - CLAIM_WINDOW_EPOCHS,
      };
    })
    .sort((a, b) => (a.epoch ?? 0) - (b.epoch ?? 0));
  console.table(accounts);

  const tooShort = accounts.filter((a) => a.dataLength < MIN_DATA_LENGTH);
  console.log(`Epoch ${currEpoch}, ${accounts.length} DaoEpochInfoV0 accounts`);
  console.log(
    `Accounts below ${MIN_DATA_LENGTH} bytes: ${tooShort.length}, of which ` +
      `${tooShort.filter((a) => a.claimable).length} are in the last ` +
      `${CLAIM_WINDOW_EPOCHS} epochs`
  );
  console.log(
    "A claim fails for an epoch with an account below this length.\n" +
      "A position that did not claim for some time can also claim older epochs."
  );
}
