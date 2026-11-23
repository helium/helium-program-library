import { expect } from "chai";
import * as currentEnv from "../src/env";

describe("env", () => {
  const names = [
    "LEDGER_MIGRATE_MAX_PER_DAY",
    "LEDGER_MIGRATE_DAILY_LAMPORTS",
    "LEDGER_MIGRATE_MAX_PENDING_PER_IP",
    "TRUST_PROXY_HOPS",
  ];
  let saved: Record<string, string | undefined>;

  /** Loads src/env again with `vars` set and every other limit unset. */
  const loadEnv = (vars: Record<string, string> = {}) => {
    for (const name of names) {
      delete process.env[name];
    }
    Object.assign(process.env, vars);
    delete require.cache[require.resolve("../src/env")];
    return require("../src/env") as typeof currentEnv;
  };

  beforeEach(() => {
    saved = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  });

  afterEach(() => {
    for (const name of names) {
      if (saved[name] === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = saved[name];
      }
    }
    delete require.cache[require.resolve("../src/env")];
  });

  it("uses the defaults when the limits are unset", () => {
    const env = loadEnv();
    expect(env.LEDGER_MIGRATE_MAX_PER_DAY).to.equal(5);
    expect(env.LEDGER_MIGRATE_DAILY_LAMPORTS).to.equal(BigInt(1_000_000_000));
    expect(env.LEDGER_MIGRATE_MAX_PENDING_PER_IP).to.equal(3);
    expect(env.TRUST_PROXY_HOPS).to.equal(1);
  });

  it("keeps a limit of 0", () => {
    const env = loadEnv({
      LEDGER_MIGRATE_MAX_PER_DAY: "0",
      LEDGER_MIGRATE_DAILY_LAMPORTS: "0",
      LEDGER_MIGRATE_MAX_PENDING_PER_IP: "0",
      TRUST_PROXY_HOPS: "0",
    });
    expect(env.LEDGER_MIGRATE_MAX_PER_DAY).to.equal(0);
    expect(env.LEDGER_MIGRATE_DAILY_LAMPORTS).to.equal(BigInt(0));
    expect(env.LEDGER_MIGRATE_MAX_PENDING_PER_IP).to.equal(0);
    expect(env.TRUST_PROXY_HOPS).to.equal(0);
  });

  it("reads a limit that is set", () => {
    const env = loadEnv({
      LEDGER_MIGRATE_MAX_PER_DAY: "7",
      LEDGER_MIGRATE_DAILY_LAMPORTS: "2500000000",
      LEDGER_MIGRATE_MAX_PENDING_PER_IP: "4",
      TRUST_PROXY_HOPS: "2",
    });
    expect(env.LEDGER_MIGRATE_MAX_PER_DAY).to.equal(7);
    expect(env.LEDGER_MIGRATE_DAILY_LAMPORTS).to.equal(BigInt(2_500_000_000));
    expect(env.LEDGER_MIGRATE_MAX_PENDING_PER_IP).to.equal(4);
    expect(env.TRUST_PROXY_HOPS).to.equal(2);
  });

  for (const name of names) {
    for (const value of ["five", "1.5", "-1", "", " ", "1e3"]) {
      it(`refuses ${name}=${value}`, () => {
        expect(() => loadEnv({ [name]: value })).to.throw(
          `${name} must be an integer of 0 or more`
        );
      });
    }
  }
});
