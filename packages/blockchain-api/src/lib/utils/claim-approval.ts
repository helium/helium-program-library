import {
  claimApprovalMessage,
  PROGRAM_ID as WELCOME_PACK_PROGRAM_ID,
} from "@helium/welcome-pack-sdk";
import type { PublicKey, VersionedTransaction } from "@solana/web3.js";
import BN from "bn.js";
import { ED25519_SIGNATURE_BYTES, verifyEd25519 } from "./ed25519";

/**
 * The furthest ahead an approval's expiry may be when it is claimed. The
 * welcome-pack program holds every approval to this same bound
 * (`MAX_CLAIM_APPROVAL_SECONDS` in
 * `programs/welcome-pack/src/instructions/claim_welcome_pack_v1.rs`), so an
 * approval reaching past it cannot be claimed and is refused before this
 * service pays for a transaction carrying it.
 */
export const MAX_CLAIM_APPROVAL_SECONDS = 30 * 24 * 60 * 60;

/** What a claim approval names: one pack, one claim key and an expiry. */
export type ClaimApproval = {
  welcomePack: PublicKey;
  uniqueId: number;
  /** The key that signs the claim transaction beside the claimer. */
  claimApprover: PublicKey;
  expirationTs: number;
};

/** Why an approval was refused. Each endpoint maps these to its own errors. */
export type ClaimApprovalRejection =
  | ClaimApprovalWindowRejection
  | "malformed_signature"
  | "invalid_signature";

/**
 * The refusals that depend only on the expiry the caller supplied, and so can
 * be decided before any account is read.
 */
export type ClaimApprovalWindowRejection =
  | "malformed_expiration"
  | "expired"
  | "window_too_long";

export type ClaimApprovalResult =
  | { ok: true; signature: Buffer }
  | { ok: false; reason: ClaimApprovalRejection };

/**
 * What a caller is told about an approval this service will not pay for. The
 * two reasons a signature can be unusable share one message, so a caller
 * learns that the signature was refused and not which check refused it.
 */
export const CLAIM_APPROVAL_MESSAGES: Record<ClaimApprovalRejection, string> = {
  malformed_expiration: "Invalid invite expiration",
  expired: "Invite has expired",
  window_too_long: "Invite expires too far in the future",
  malformed_signature: "Invalid delegate signature",
  invalid_signature: "Invalid delegate signature",
};

/**
 * The half of an approval that reads only the caller's own arguments. An
 * endpoint calls this before it looks anything up, so a claim that cannot
 * succeed costs no account reads and its refusal does not depend on whether the
 * pack behind it still exists. `verifyClaimApproval` applies the same check, so
 * the window and the signature over it are never decided by separate rules.
 */
export function checkApprovalWindow({
  expirationTs,
  now,
}: {
  expirationTs: number;
  now: number;
}): ClaimApprovalWindowRejection | null {
  if (!Number.isSafeInteger(expirationTs)) {
    return "malformed_expiration";
  }
  if (expirationTs <= now) {
    return "expired";
  }
  if (expirationTs > now + MAX_CLAIM_APPROVAL_SECONDS) {
    return "window_too_long";
  }
  return null;
}

/**
 * Check a claim approval before anything is built or signed on its behalf.
 * `owner` is the pack owner's raw public key, the only key the program will
 * accept the approval from; `now` is the caller's clock in seconds.
 *
 * A successful result carries the decoded signature so the caller does not
 * decode it a second time, and so the bytes that were verified are the bytes
 * that go into the instruction.
 */
export function verifyClaimApproval({
  owner,
  signatureBase64,
  now,
  expirationTs,
  ...claimApproval
}: ClaimApproval & {
  owner: Uint8Array;
  signatureBase64: string;
  now: number;
}): ClaimApprovalResult {
  const windowRejection = checkApprovalWindow({ expirationTs, now });
  if (windowRejection) {
    return { ok: false, reason: windowRejection };
  }

  // Base64 decoding is lenient, so the length check is what rejects a signature
  // that is not one, rather than a throw further down.
  const signature = Buffer.from(signatureBase64, "base64");
  if (signature.length !== ED25519_SIGNATURE_BYTES) {
    return { ok: false, reason: "malformed_signature" };
  }

  const message = claimApprovalMessage({
    ...claimApproval,
    expirationTimestamp: new BN(expirationTs),
  });
  if (!verifyEd25519(message, signature, owner)) {
    return { ok: false, reason: "invalid_signature" };
  }

  return { ok: true, signature };
}

/**
 * Whether the transaction calls the welcome-pack program. A program id is
 * always a static key (a lookup table cannot supply one), so the bytes alone
 * decide. An index outside the static keys counts as a call.
 */
export const callsWelcomePack = (
  transaction: VersionedTransaction
): boolean => {
  const { staticAccountKeys, compiledInstructions } = transaction.message;
  return compiledInstructions.some(({ programIdIndex }) => {
    const program = staticAccountKeys[programIdIndex];
    return !program || program.equals(WELCOME_PACK_PROGRAM_ID);
  });
};
