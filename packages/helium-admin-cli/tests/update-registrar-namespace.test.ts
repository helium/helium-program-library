import { Keypair, PublicKey } from "@solana/web3.js";
import { expect } from "chai";
import {
  proposalNamespaceToSet,
  squadsProposalPath,
} from "../src/update-registrar-namespace";

// Mainnet addresses. The namespace of a registrar is the organization account
// that holds its proposals.
const HNT_REGISTRAR = new PublicKey(
  "BMnWRWZrWqb6JMKznaDqNxWaWAHoaTzVabM6Qwyh3WKz"
);
const IOT_REGISTRAR = new PublicKey(
  "7ZZopN1mx6ECcb3YCG8dbxeLpA44xq4gzA1ETEiaLoeL"
);
const MOBILE_REGISTRAR = new PublicKey(
  "C4DWaps9bLiqy4e81wJ7VTQ6QR7C4MWvwsei3ZjsaDuW"
);
const HELIUM_ORGANIZATION = new PublicKey(
  "3tGYboYbWSPXPbtHjLLuem7e8tNhUgvrWaNKz7GXCWGc"
);
const HELIUM_IOT_ORGANIZATION = new PublicKey(
  "8ExE1LtY5yrjP3YyGLRwqnzByuzLv8sTw5ysQFvwxZX2"
);
const HELIUM_MOBILE_ORGANIZATION = new PublicKey(
  "9QdFeMMQtopET2xgQ5sfzYPjZNvhoNzv9qjwdpMMTNq7"
);

describe("proposalNamespaceToSet", () => {
  it("defaults to the organization of each Helium registrar", () => {
    const namespaceOf = (registrar: PublicKey) =>
      proposalNamespaceToSet({
        registrar,
        requested: undefined,
        unexpected: "refuse",
      }).toBase58();

    expect(namespaceOf(HNT_REGISTRAR)).to.equal(HELIUM_ORGANIZATION.toBase58());
    expect(namespaceOf(IOT_REGISTRAR)).to.equal(
      HELIUM_IOT_ORGANIZATION.toBase58()
    );
    expect(namespaceOf(MOBILE_REGISTRAR)).to.equal(
      HELIUM_MOBILE_ORGANIZATION.toBase58()
    );
  });

  it("accepts the expected namespace", () => {
    expect(
      proposalNamespaceToSet({
        registrar: IOT_REGISTRAR,
        requested: HELIUM_IOT_ORGANIZATION,
        unexpected: "refuse",
      }).toBase58()
    ).to.equal(HELIUM_IOT_ORGANIZATION.toBase58());
  });

  it("refuses the namespace of another Helium registrar", () => {
    expect(() =>
      proposalNamespaceToSet({
        registrar: HNT_REGISTRAR,
        requested: HELIUM_IOT_ORGANIZATION,
        unexpected: "refuse",
      })
    ).to.throw(/expected namespace/);
  });

  it("refuses the default key", () => {
    expect(() =>
      proposalNamespaceToSet({
        registrar: HNT_REGISTRAR,
        requested: PublicKey.default,
        unexpected: "refuse",
      })
    ).to.throw(/expected namespace/);
  });

  it("refuses a registrar that has no expected namespace", () => {
    expect(() =>
      proposalNamespaceToSet({
        registrar: Keypair.generate().publicKey,
        requested: HELIUM_ORGANIZATION,
        unexpected: "refuse",
      })
    ).to.throw(/expected namespace/);
  });

  it("sets an unexpected namespace when allowed", () => {
    const requested = Keypair.generate().publicKey;

    expect(
      proposalNamespaceToSet({
        registrar: HNT_REGISTRAR,
        requested,
        unexpected: "allow",
      }).toBase58()
    ).to.equal(requested.toBase58());
    expect(
      proposalNamespaceToSet({
        registrar: Keypair.generate().publicKey,
        requested,
        unexpected: "allow",
      }).toBase58()
    ).to.equal(requested.toBase58());
  });

  it("needs a namespace for a registrar that has no expected namespace", () => {
    expect(() =>
      proposalNamespaceToSet({
        registrar: Keypair.generate().publicKey,
        requested: undefined,
        unexpected: "allow",
      })
    ).to.throw(/--proposalNamespace/);
  });
});

// Mainnet multisigs. The v3 multisig acts through authority index 1, the v4
// multisig through vault index 0.
const SQUADS_V3_PROGRAM = new PublicKey(
  "SMPLecH534NA9acpos4G6x7uf3LWbCAwZQE9e8ZekMu"
);
const SQUADS_V4_PROGRAM = new PublicKey(
  "SQDS4ep65T869zMMBKyuUq6aD6EgTu8psMjkvj52pCf"
);
const V3_MULTISIG = new PublicKey(
  "FftLLJWbQQhRDv72ihR4Q7259VdPa4AZ3zxJcsB3wjE9"
);
const V3_AUTHORITY = new PublicKey(
  "89oNwxpAssUhCHcMYd5zNrqGcGtW5kdPTfazTnNnRqst"
);
const V4_MULTISIG = new PublicKey(
  "FXyzyVsmPRuZjbe97tsCpDqPAPPhBny4dr2hemo8XmL1"
);
const V4_VAULT = new PublicKey("pULUgsYtKvT7qhsL8QJ2oJXYQUeCCdjtfawPnBqEr3U");

describe("squadsProposalPath", () => {
  it("proposes through Squads v3 when the realm authority is the v3 authority", () => {
    expect(
      squadsProposalPath({
        multisig: V3_MULTISIG,
        multisigOwner: SQUADS_V3_PROGRAM,
        realmAuthority: V3_AUTHORITY,
      })
    ).to.deep.equal({ version: "v3", authorityIndex: 1 });
  });

  it("proposes through Squads v4 when the realm authority is the v4 vault", () => {
    expect(
      squadsProposalPath({
        multisig: V4_MULTISIG,
        multisigOwner: SQUADS_V4_PROGRAM,
        realmAuthority: V4_VAULT,
      })
    ).to.deep.equal({ version: "v4" });
  });

  it("refuses a multisig that does not hold the realm authority", () => {
    expect(() =>
      squadsProposalPath({
        multisig: V3_MULTISIG,
        multisigOwner: SQUADS_V3_PROGRAM,
        realmAuthority: V4_VAULT,
      })
    ).to.throw(/realm authority/);
    expect(() =>
      squadsProposalPath({
        multisig: V4_MULTISIG,
        multisigOwner: SQUADS_V4_PROGRAM,
        realmAuthority: V3_AUTHORITY,
      })
    ).to.throw(/realm authority/);
  });

  it("refuses an account that no Squads program owns", () => {
    expect(() =>
      squadsProposalPath({
        multisig: V3_MULTISIG,
        multisigOwner: Keypair.generate().publicKey,
        realmAuthority: V3_AUTHORITY,
      })
    ).to.throw(/Squads/);
  });
});
