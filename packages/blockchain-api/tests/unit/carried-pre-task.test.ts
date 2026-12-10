import { Keypair } from "@solana/web3.js";
import { expect } from "chai";
import { describe, it } from "mocha";
import { carriedPreTask } from "../../src/server/api/routers/migration/procedures/helpers/carried-pre-task";

const oracleSigner = Keypair.generate().publicKey;
const url = "https://hnt-rewards.oracle.helium.io/v1/tuktuk/asset/asset1";

describe("carriedPreTask", () => {
  it("keeps the remote oracle pre-task for this asset", () => {
    const preTask = { remoteV0: { url, signer: oracleSigner } };
    expect(carriedPreTask({ preTask, url, signer: oracleSigner })).to.eq(
      preTask,
    );
  });

  it("drops a remote pre-task with another URL", () => {
    const preTask = {
      remoteV0: { url: "https://example.com/task", signer: oracleSigner },
    };
    expect(carriedPreTask({ preTask, url, signer: oracleSigner })).to.eq(null);
  });

  it("drops a remote pre-task with another signer", () => {
    const preTask = {
      remoteV0: { url, signer: Keypair.generate().publicKey },
    };
    expect(carriedPreTask({ preTask, url, signer: oracleSigner })).to.eq(null);
  });

  it("drops a compiled pre-task", () => {
    const preTask = { compiledV0: { instructions: [] } };
    expect(carriedPreTask({ preTask, url, signer: oracleSigner })).to.eq(null);
  });

  it("keeps no pre-task as none", () => {
    expect(carriedPreTask({ preTask: null, url, signer: oracleSigner })).to.eq(
      null,
    );
  });
});
