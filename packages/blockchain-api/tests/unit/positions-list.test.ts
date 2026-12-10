import { EPOCH_LENGTH } from "@helium/helium-sub-daos-sdk";
import { Keypair, PublicKey } from "@solana/web3.js";
import BN from "bn.js";
import { expect } from "chai";
import { after, before, describe, it } from "mocha";
import { forgetServerModules } from "../e2e/helpers/server";

/**
 * Type-only, so naming the module here does not import it: it reads a
 * validated env at load, which only exists once `before` has set one up.
 */
type ListModule =
  typeof import("../../src/server/api/routers/governance/procedures/positions/list");

const CLUSTER_EPOCH = 20500;
/** Mid-epoch so the cluster clock is not on a boundary. */
const CLUSTER_NOW = CLUSTER_EPOCH * EPOCH_LENGTH + 5;
/** The registrar clock runs 5 epochs ahead of the cluster clock. */
const TIME_OFFSET = 5 * EPOCH_LENGTH;

const REGISTRAR = Keypair.generate().publicKey;

const clockData = (unixTs: number): Buffer => {
  const data = Buffer.alloc(40);
  data.writeBigInt64LE(BigInt(unixTs), 32);
  return data;
};

describe("fetchDelegations", () => {
  let fetchDelegations: ListModule["fetchDelegations"];

  before(async () => {
    process.env.PG_USER = "test";
    process.env.PG_NAME = "test";
    process.env.PG_HOST = "localhost";
    process.env.PG_PORT = "5432";
    process.env.JUPITER_API_KEY = "test";
    process.env.NO_PG = "true";
    process.env.SOLANA_RPC_URL = "http://127.0.0.1:1";
    forgetServerModules();
    ({ fetchDelegations } =
      await import("../../src/server/api/routers/governance/procedures/positions/list"));
  });

  after(() => {
    forgetServerModules();
  });

  it("counts the epochs on the registrar clock, not the cluster clock", async () => {
    // The last claim was epoch CLUSTER_EPOCH - 1. On the registrar clock the
    // current epoch is CLUSTER_EPOCH + 5, so epochs CLUSTER_EPOCH through
    // CLUSTER_EPOCH + 4 are unclaimed: 5 epochs, all required for close, none
    // issued. On the cluster clock no epoch would be unclaimed.
    const connection = {
      getAccountInfo: async () => ({ data: clockData(CLUSTER_NOW) }),
      getMultipleAccountsInfo: async (keys: PublicKey[]) =>
        keys.map(() => null),
    } as any;
    const hsdProgram = {
      account: {
        delegatedPositionV0: {
          fetchMultiple: async () => [
            {
              subDao: Keypair.generate().publicKey,
              lastClaimedEpoch: new BN(CLUSTER_EPOCH - 1),
              claimedEpochsBitmap: new BN(0),
              expirationTs: new BN(0),
            },
          ],
        },
      },
    } as any;
    const owned = [
      {
        mint: Keypair.generate().publicKey,
        position: Keypair.generate().publicKey,
        account: {
          registrar: REGISTRAR,
          lockup: {
            kind: { cliff: {} },
            startTs: new BN(0),
            endTs: new BN((CLUSTER_EPOCH + 365) * EPOCH_LENGTH),
          },
        },
      },
    ] as any;

    const [delegation] = await fetchDelegations({
      connection,
      hsdProgram,
      owned,
      registrarByKey: Promise.resolve(
        new Map([
          [REGISTRAR.toBase58(), { timeOffset: new BN(TIME_OFFSET) } as any],
        ])
      ),
    });

    expect(delegation).to.include({
      claimableEpochCount: 0,
      requiredUnclaimedEpochCount: 5,
      unissuedRequiredEpochCount: 5,
    });
  });
});
