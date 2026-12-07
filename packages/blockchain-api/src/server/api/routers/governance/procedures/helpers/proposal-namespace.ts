import { PublicKey } from "@solana/web3.js";

/**
 * Whether the registrar's proposal namespace excludes the proposal. A registrar
 * decoded with an IDL from before the field has no namespace, which accepts
 * every proposal, as the default key does.
 */
export const isForeignProposal = (
  registrar: { proposalNamespace?: PublicKey },
  proposal: { namespace: PublicKey },
): boolean =>
  !!registrar.proposalNamespace &&
  !registrar.proposalNamespace.equals(PublicKey.default) &&
  !registrar.proposalNamespace.equals(proposal.namespace);
