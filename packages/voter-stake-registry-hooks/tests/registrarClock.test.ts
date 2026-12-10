import { BN } from "@anchor-lang/core";
import { Connection, Keypair, SYSVAR_CLOCK_PUBKEY } from "@solana/web3.js";
import { expect } from "chai";
import {
  cachedRegistrarUnixNow,
  fetchRegistrarUnixNow,
  selectExpiredDelegations,
} from "../src/utils/registrarClock";

const clusterUnixTs = 1_700_000_000;

const clockAccount = () => {
  const data = Buffer.alloc(40);
  data.writeBigInt64LE(BigInt(clusterUnixTs), 32);
  return { data };
};

const vsrProgram = (timeOffset: number) =>
  ({
    account: {
      registrar: { fetch: async () => ({ timeOffset: new BN(timeOffset) }) },
    },
  }) as any;

describe("fetchRegistrarUnixNow", () => {
  const originalGetAccountInfo = Connection.prototype.getAccountInfo;
  afterEach(() => {
    Connection.prototype.getAccountInfo = originalGetAccountInfo;
  });

  it("adds the registrar time offset to the cluster clock", async () => {
    Connection.prototype.getAccountInfo = async (key: any) =>
      key.equals(SYSVAR_CLOCK_PUBKEY) ? (clockAccount() as any) : null;
    const unixNow = await fetchRegistrarUnixNow({
      rpcEndpoint: "http://127.0.0.1:1",
      vsrProgram: vsrProgram(500),
      registrar: Keypair.generate().publicKey,
    });
    expect(unixNow).to.equal(clusterUnixTs + 500);
  });

  it("throws when the cluster clock cannot be read", async () => {
    Connection.prototype.getAccountInfo = async () => null;
    let message: string | undefined;
    try {
      await fetchRegistrarUnixNow({
        rpcEndpoint: "http://127.0.0.1:1",
        vsrProgram: vsrProgram(500),
        registrar: Keypair.generate().publicKey,
      });
    } catch (e: any) {
      message = e.message;
    }
    expect(message).to.equal("Unable to read the cluster clock");
  });
});

describe("selectExpiredDelegations", () => {
  const originalGetAccountInfo = Connection.prototype.getAccountInfo;
  const originalDateNow = Date.now;
  afterEach(() => {
    Connection.prototype.getAccountInfo = originalGetAccountInfo;
    Date.now = originalDateNow;
  });

  it("judges expiration against the registrar clock, not the wall clock", async () => {
    Connection.prototype.getAccountInfo = async (key: any) =>
      key.equals(SYSVAR_CLOCK_PUBKEY) ? (clockAccount() as any) : null;
    // The wall clock runs a day behind the cluster.
    Date.now = () => (clusterUnixTs - 86400) * 1000;
    const registrar = Keypair.generate().publicKey;
    const delegation = (expirationTs: number) => ({
      position: { registrar },
      delegatedPosition: { info: { expirationTs: new BN(expirationTs) } },
    });
    // Expired only once the registrar's 500s time offset is added.
    const expired = delegation(clusterUnixTs + 100);
    // change_delegation_v0 needs expiration_ts > registrar.clock_unix_timestamp().
    const expiringNow = delegation(clusterUnixTs + 500);
    const live = delegation(clusterUnixTs + 1000);

    const selected = await selectExpiredDelegations({
      registrarUnixNow: cachedRegistrarUnixNow({
        rpcEndpoint: "http://127.0.0.1:1",
        vsrProgram: vsrProgram(500),
      }),
      delegations: [expired, expiringNow, live, { position: { registrar } }],
    });

    expect(selected).to.deep.equal([expired, expiringNow]);
  });
});

describe("cachedRegistrarUnixNow", () => {
  const originalGetAccountInfo = Connection.prototype.getAccountInfo;
  afterEach(() => {
    Connection.prototype.getAccountInfo = originalGetAccountInfo;
  });

  it("reads the clock once per registrar", async () => {
    let clockReads = 0;
    Connection.prototype.getAccountInfo = async (key: any) => {
      if (!key.equals(SYSVAR_CLOCK_PUBKEY)) return null;
      clockReads += 1;
      return clockAccount() as any;
    };
    const registrarUnixNow = cachedRegistrarUnixNow({
      rpcEndpoint: "http://127.0.0.1:1",
      vsrProgram: vsrProgram(500),
    });
    const [a, b] = [Keypair.generate().publicKey, Keypair.generate().publicKey];

    const unixNows = [
      await registrarUnixNow(a),
      await registrarUnixNow(b),
      await registrarUnixNow(a),
    ];

    expect(unixNows).to.deep.equal([
      clusterUnixTs + 500,
      clusterUnixTs + 500,
      clusterUnixTs + 500,
    ]);
    expect(clockReads).to.equal(2);
  });
});
