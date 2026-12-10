import { init as initVsr } from "@helium/voter-stake-registry-sdk";
import { PublicKey } from "@solana/web3.js";

/**
 * Whether the registrar's proposal namespace excludes the proposal. A registrar
 * decoded with an IDL from before the field has no namespace, which accepts
 * every proposal, as the default key does.
 */
export const isForeignProposal = <R extends { proposalNamespace?: PublicKey }>(
  registrar: R,
  proposal: { namespace: PublicKey },
): registrar is R & { proposalNamespace: PublicKey } =>
  !!registrar.proposalNamespace &&
  !registrar.proposalNamespace.equals(PublicKey.default) &&
  !registrar.proposalNamespace.equals(proposal.namespace);

/**
 * The owner's relinquish of every choice on a proposal outside the position's
 * registrar namespace. Anchor resolves the registrar, mint, marker, rent refund
 * and system program from the position and the proposal.
 */
export const relinquishForeignVoteInstruction = (
  vsrProgram: Awaited<ReturnType<typeof initVsr>>,
  accounts: {
    position: PublicKey;
    tokenAccount: PublicKey;
    owner: PublicKey;
    proposal: PublicKey;
  },
) =>
  vsrProgram.methods.relinquishForeignVoteV0().accounts(accounts).instruction();
