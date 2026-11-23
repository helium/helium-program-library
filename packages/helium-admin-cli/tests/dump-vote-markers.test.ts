import { Keypair, PublicKey } from "@solana/web3.js";
import { expect } from "chai";
import { foreignVoteMarkers } from "../src/dump-vote-markers";

describe("foreignVoteMarkers", () => {
  const registrar = Keypair.generate().publicKey;
  const proposalNamespace = Keypair.generate().publicKey;
  const proposalIn = (namespace: PublicKey | null) => {
    const proposal = Keypair.generate().publicKey;
    return { proposal, namespace };
  };
  const inNamespace = proposalIn(proposalNamespace);
  const inOtherNamespace = proposalIn(Keypair.generate().publicKey);
  const withNoAccount = proposalIn(null);
  const namespaceByProposal = new Map(
    [inNamespace, inOtherNamespace, withNoAccount].map(
      ({ proposal, namespace }) => [proposal.toBase58(), namespace]
    )
  );
  const foreign = (marker: { registrar: PublicKey; proposal: PublicKey }) =>
    foreignVoteMarkers({
      markers: [marker],
      registrar,
      proposalNamespace,
      namespaceByProposal,
    });

  it("lists a marker whose proposal is in another namespace", () => {
    const marker = { registrar, proposal: inOtherNamespace.proposal };

    expect(foreign(marker)).to.deep.equal([marker]);
  });

  it("lists a marker whose proposal has no account", () => {
    const marker = { registrar, proposal: withNoAccount.proposal };

    expect(foreign(marker)).to.deep.equal([marker]);
  });

  it("does not list a marker whose proposal is in the registrar namespace", () => {
    expect(
      foreign({ registrar, proposal: inNamespace.proposal })
    ).to.deep.equal([]);
  });

  it("does not list a marker on another registrar", () => {
    expect(
      foreign({
        registrar: Keypair.generate().publicKey,
        proposal: inOtherNamespace.proposal,
      })
    ).to.deep.equal([]);
  });
});
