import { ACCOUNT_SIZE, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { AccountInfo } from "@solana/web3.js";

// An address holds a token account only when the token program owns it and
// its data fits a token account. Any other account at that address is not one.
export const tokenAccountExists = (info: AccountInfo<Buffer> | null): boolean =>
  !!info &&
  info.owner.equals(TOKEN_PROGRAM_ID) &&
  info.data.length >= ACCOUNT_SIZE;
