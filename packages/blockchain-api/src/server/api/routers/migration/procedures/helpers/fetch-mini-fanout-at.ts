import { Connection, PublicKey } from "@solana/web3.js";

/** The parts of the mini-fanout program that a fanout read needs. */
export type MiniFanoutReader<T> = {
  programId: PublicKey;
  coder: { accounts: { decode: (name: string, data: Buffer) => T } };
};

/**
 * The mini fanout at `key`, or null when no mini fanout is there. A missing
 * account, or one that another program owns, is no fanout. Only an account
 * that the mini-fanout program owns is decoded, so a recipient destination
 * that holds other data does not throw a discriminator error. RPC errors
 * still throw.
 */
export const fetchMiniFanoutAt = async <T>(
  program: MiniFanoutReader<T>,
  connection: Pick<Connection, "getAccountInfo">,
  key: PublicKey
): Promise<T | null> => {
  const info = await connection.getAccountInfo(key);
  if (!info || !info.owner.equals(program.programId)) return null;
  return program.coder.accounts.decode("miniFanoutV0", info.data);
};
