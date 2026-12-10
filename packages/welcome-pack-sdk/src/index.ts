import { AnchorProvider, BN, Idl, Program } from "@anchor-lang/core";
import { WelcomePack } from "@helium/idls/lib/types/welcome_pack";
import { fetchBackwardsCompatibleIdl } from "@helium/spl-utils";
import { Keypair, PublicKey } from "@solana/web3.js";
import { sign } from "tweetnacl";
import { PROGRAM_ID } from "./constants";
import { welcomePackResolvers } from "./resolvers";

export type ClaimApprovalV1 = {
  welcomePack: PublicKey;
  uniqueId: number;
  claimApprover: PublicKey;
  expirationTimestamp: BN;
};

export { claimWelcomePack } from "./functions/claimWelcomePack";
export { closeWelcomePack } from "./functions/closeWelcomePack";
export { initializeWelcomePack } from "./functions/initializeWelcomePack";

/**
 * The message a pack's owner signs to approve one claim of the pack, made
 * under the `claimApprover` key. The program rebuilds it byte for byte.
 */
export const claimApprovalMessage = (claimApproval: ClaimApprovalV1): Buffer =>
  Buffer.from(
    `Approve welcome pack ${claimApproval.welcomePack.toBase58()} invite ${claimApproval.uniqueId.toString()} for key ${claimApproval.claimApprover.toBase58()} expiring ${claimApproval.expirationTimestamp.toString()}`
  );

export function claimApprovalSignature(
  claimApproval: ClaimApprovalV1,
  approver: Keypair
) {
  const buf = claimApprovalMessage(claimApproval);
  return Buffer.from(sign.detached(Uint8Array.from(buf), approver.secretKey));
}

export async function init(
  provider: AnchorProvider,
  programId: PublicKey = PROGRAM_ID,
  idl?: Idl | null
): Promise<Program<WelcomePack>> {
  if (!idl) {
    idl = await fetchBackwardsCompatibleIdl(programId, provider);
  }
  const program = new Program<WelcomePack>(
    idl as WelcomePack,
    provider,
    undefined,
    () => {
      return welcomePackResolvers;
    }
  ) as Program<WelcomePack>;

  return program;
}

export * from "./constants";
export * from "./pdas";
export * from "./resolvers";
