import { HNT_MINT, IOT_MINT } from "@helium/spl-utils";
import { PublicKey } from "@solana/web3.js";
import { daoKey } from "@helium/helium-sub-daos-sdk";

export const HNT = process.env.HNT_MINT
  ? new PublicKey(process.env.HNT_MINT)
  : HNT_MINT;
export const DNT = process.env.DNT_MINT
  ? new PublicKey(process.env.DNT_MINT)
  : IOT_MINT;
export const DAO = daoKey(HNT)[0];

export const MAX_CLAIMS_PER_TX = process.env.MAX_CLAIMS_PER_TX
  ? parseInt(process.env.MAX_CLAIMS_PER_TX)
  : 5;

// A wallet claim crank transaction of MAX_CLAIMS_PER_TX entities can carry this memo with
// MAX_CLAIMS_PER_TX - 1 entity claims. That transaction fits in 1232 bytes only while the memo
// is at most DESTINATION_ACCOUNT_MISSING_MEMO_MAX_BYTES long.
export const DESTINATION_ACCOUNT_MISSING_MEMO_MAX_BYTES = 53;
export const DESTINATION_ACCOUNT_MISSING_MEMO =
  "Destination token account missing";
