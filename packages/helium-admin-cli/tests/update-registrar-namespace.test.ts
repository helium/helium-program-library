import { Keypair, PublicKey } from "@solana/web3.js";
import { expect } from "chai";
import { proposalNamespaceToSet } from "../src/update-registrar-namespace";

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
