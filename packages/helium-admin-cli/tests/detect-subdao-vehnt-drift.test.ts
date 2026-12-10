import { EPOCH_LENGTH } from "@helium/helium-sub-daos-sdk";
import { Keypair, PublicKey } from "@solana/web3.js";
import BN from "bn.js";
import { expect } from "chai";
import {
  assertDriftUnchanged,
  assertEpochInfoInitialized,
  assertStuckRepairAllowed,
  DecodedDelegation,
  delegationVehntAt,
  replaySubDaoVehnt,
  stuckEpochValues,
  stuckRepairCheckEpochs,
  zeroSnapshotEpochs,
} from "../src/detect-subdao-vehnt-drift";

const STUCK_EPOCH = 20_000;
const STUCK_EPOCH_START = new BN(STUCK_EPOCH).mul(new BN(EPOCH_LENGTH));
const epochStart = (epoch: number): BN =>
  new BN(epoch).mul(new BN(EPOCH_LENGTH));

const VOTING_MINT = {
  baselineVoteWeightScaledFactor: new BN(0),
  maxExtraLockupVoteWeightScaledFactor: new BN(1_000_000_000),
  genesisVotePowerMultiplier: 3,
  lockupSaturationSecs: new BN(4 * 365 * 24 * 60 * 60),
};

// Hand-computed values for a Cliff delegation of 1000 HNT (1e11 base units)
// with VOTING_MINT at STUCK_EPOCH_START, without the genesis boost. The
// baseline is 0. The max locked amount is 1e11 * 1e9 / 1e9 = 1e11. The
// saturation is 126_144_000 seconds. veHNT here has 12 more decimals.
//   10 epochs left (864_000 s): veHNT 1e11 * 864_000 * 1e12 / 126_144_000
//     = 1e23 / 146 = 684_931_506_849_315_068_493 (floor). It falls to 0 at
//     the lockup end: fall rate 684_931_506_849_315_068_493 / 864_000
//     = 792_744_799_594_114 (floor).
//   50 epochs left (4_320_000 s): veHNT 5e23 / 146
//     = 3_424_657_534_246_575_342_465 (floor), fall rate
//     3_424_657_534_246_575_342_465 / 4_320_000 = 792_744_799_594_114.
const VEHNT_10_EPOCHS = "684931506849315068493";
const FALL_RATE_10_EPOCHS = "792744799594114";
const FALL_RATE_50_EPOCHS = "792744799594114";

// A Cliff delegation of 1000 HNT on `subDao` whose lockup ends at the start
// of `endEpoch`.
const cliffDelegation = (
  subDao: PublicKey,
  endEpoch: number,
  genesisEnd: BN = new BN(0)
): DecodedDelegation => ({
  subDao,
  hntAmount: new BN(1000).mul(new BN(100_000_000)),
  lockup: {
    startTs: new BN(0),
    endTs: epochStart(endEpoch),
    kind: { cliff: {} },
  },
  genesisEnd,
  votingMint: VOTING_MINT,
  expirationTs: new BN(0),
});

describe("delegationVehntAt", () => {
  const subDao = Keypair.generate().publicKey;
  // genesis_end is half way into the stuck epoch.
  const genesisDelegation = cliffDelegation(
    subDao,
    STUCK_EPOCH + 10,
    STUCK_EPOCH_START.addn(EPOCH_LENGTH / 2)
  );
  const vehntAt = (atEpochStart: boolean) =>
    delegationVehntAt({
      amount: genesisDelegation.hntAmount,
      lockup: genesisDelegation.lockup,
      genesisEnd: genesisDelegation.genesisEnd,
      votingMint: genesisDelegation.votingMint,
      expirationTs: genesisDelegation.expirationTs,
      ts: STUCK_EPOCH_START,
      atEpochStart,
    });

  it("counts the genesis boost at the start of the genesis-end epoch", () => {
    // #given a Cliff delegation with 10 epochs left whose genesis_end is
    // 43_200 s into the current epoch
    // #when its veHNT is computed at the epoch start, before Step 2
    const { vehnt, fallRate } = vehntAt(true);

    // #then it holds the 3x boost and falls to its value 1 s before
    // genesis_end. veHNT 3 * 684_931_506_849_315_068_493
    // = 2_054_794_520_547_945_205_479. At genesis_end - 1, 820_801 s are left:
    // 3 * floor(1e23 * 820_801 / 126_144_000) = 3 * 650_685_724_251_648_909_183
    // = 1_952_057_172_754_946_727_549. Fall rate (2_054_794_520_547_945_205_479
    // - 1_952_057_172_754_946_727_549) / 43_199 = 2_378_234_398_782_343.
    expect(vehnt.toString()).to.equal("2054794520547945205479");
    expect(fallRate.toString()).to.equal("2378234398782343");
  });

  it("drops the genesis boost in the genesis-end epoch after Step 2", () => {
    // #given the same delegation
    // #when its veHNT is computed at the epoch start, after Step 2
    const { vehnt, fallRate } = vehntAt(false);

    // #then it has no boost and falls to 0 at the lockup end
    expect(vehnt.toString()).to.equal(VEHNT_10_EPOCHS);
    expect(fallRate.toString()).to.equal(FALL_RATE_10_EPOCHS);
  });
});

describe("stuckEpochValues", () => {
  const subDao = Keypair.generate().publicKey;
  // Far above the fall rate of the delegations.
  const closingFallRate = new BN(10).pow(new BN(40));

  it("leaves the fall rate of the later delegations after the closing correction", () => {
    // #given a delegation that ends in the stuck epoch, two that end 10 and
    // 50 epochs later, and one on another sub-DAO
    const delegations = [
      cliffDelegation(subDao, STUCK_EPOCH),
      cliffDelegation(subDao, STUCK_EPOCH + 10),
      cliffDelegation(subDao, STUCK_EPOCH + 50),
      cliffDelegation(Keypair.generate().publicKey, STUCK_EPOCH + 10),
    ];

    // #when the values at the stuck epoch start are computed
    const values = stuckEpochValues({
      delegations,
      subDao,
      stuckEpoch: STUCK_EPOCH,
      closingFallRate,
    })!;

    // #then the computed sums hold only this sub-DAO's delegations: the one
    // that ends in the stuck epoch has no lockup left and counts 0, so the
    // veHNT is 684_931_506_849_315_068_493 + 3_424_657_534_246_575_342_465
    // = 4_109_589_041_095_890_410_958 and the fall rate is
    // 792_744_799_594_114 * 2 = 1_585_489_599_188_228
    expect(values.computed.vehntDelegated.toString()).to.equal(
      "4109589041095890410958"
    );
    expect(values.computed.vehntFallRate.toString()).to.equal(
      "1585489599188228"
    );
    // #then the closing correction is above the computed rate, so the written
    // rate is the closing correction plus the rate of the later delegations
    expect(values.vehntDelegated.toString()).to.equal("4109589041095890410958");
    expect(values.vehntFallRate.sub(closingFallRate).toString()).to.equal(
      new BN(FALL_RATE_10_EPOCHS).add(new BN(FALL_RATE_50_EPOCHS)).toString()
    );
  });

  it("uses the post-genesis rate of a later Cliff delegation whose genesis ends in the stuck epoch", () => {
    // #given a later Cliff delegation whose genesis_end is in the stuck epoch
    const delegation = cliffDelegation(
      subDao,
      STUCK_EPOCH + 10,
      STUCK_EPOCH_START.addn(EPOCH_LENGTH / 2)
    );

    // #when the values at the stuck epoch start are computed
    const values = stuckEpochValues({
      delegations: [delegation],
      subDao,
      stuckEpoch: STUCK_EPOCH,
      closingFallRate,
    })!;

    // #then the computed rate is the boosted rate 2_378_234_398_782_343, and
    // the rate left after the closing correction is the post-genesis rate
    expect(values.computed.vehntFallRate.toString()).to.equal(
      "2378234398782343"
    );
    expect(values.vehntFallRate.sub(closingFallRate).toString()).to.equal(
      FALL_RATE_10_EPOCHS
    );
  });
});

describe("replaySubDaoVehnt", () => {
  const E = STUCK_EPOCH;
  // 400 s before the start of epoch E.
  const lastTs = epochStart(E).subn(400);
  const noClosing = {
    vehntInClosingPositions: new BN(0),
    fallRatesFromClosingPositions: new BN(0),
  };

  it("applies the fall to each epoch start, the closing corrections, then the fall to now", () => {
    // #given veHNT 1_000_000 falling at 2 per second from 400 s before epoch
    // E, and closing corrections of 100 veHNT and 1 fall rate in epoch E
    // #when it is replayed to 1000 s into epoch E
    const replay = replaySubDaoVehnt({
      vehntDelegated: new BN(1_000_000),
      vehntFallRate: new BN(2),
      lastTs,
      epochs: [
        { epoch: E - 1, ...noClosing },
        {
          epoch: E,
          vehntInClosingPositions: new BN(100),
          fallRatesFromClosingPositions: new BN(1),
        },
      ],
      now: epochStart(E).addn(1000),
    });

    // #then Step 1 falls 2 * 400 = 800 to 999_200, Step 2 removes 100 to
    // 999_100 and lowers the rate to 1, and the fall to now is 1 * 1000:
    // 998_100
    expect(replay.vehntDelegated.toString()).to.equal("998100");
    expect(replay.vehntFallRate.toString()).to.equal("1");
    expect(replay.pendingClosing.vehntDelegated.toString()).to.equal("100");
    expect(replay.pendingClosing.vehntFallRate.toString()).to.equal("1");
    expect(replay.stuckEpoch).to.equal(null);
  });

  it("names the epoch whose Step 1 fall is above the veHNT", () => {
    // #given veHNT 800 falling at 2 per second from 400 s before epoch E
    // #when it is replayed to epoch E: the fall 2 * 400 = 800 is not above
    // 800
    const exact = replaySubDaoVehnt({
      vehntDelegated: new BN(800),
      vehntFallRate: new BN(2),
      lastTs,
      epochs: [{ epoch: E, ...noClosing }],
      now: epochStart(E),
    });
    // #when the veHNT is 799: the fall is above it
    const short = replaySubDaoVehnt({
      vehntDelegated: new BN(799),
      vehntFallRate: new BN(2),
      lastTs,
      epochs: [{ epoch: E, ...noClosing }],
      now: epochStart(E),
    });

    // #then only the short veHNT is stuck in epoch E, at 0
    expect(exact.stuckEpoch).to.equal(null);
    expect(exact.vehntDelegated.toString()).to.equal("0");
    expect(short.stuckEpoch).to.equal(E);
    expect(short.vehntDelegated.toString()).to.equal("0");
  });

  it("names the epoch whose closing fall rate is above the fall rate", () => {
    // #given a fall rate of 2 and a closing fall rate of 3 in epoch E + 1
    // #when it is replayed over epochs E and E + 1
    const replay = replaySubDaoVehnt({
      vehntDelegated: new BN(1_000_000),
      vehntFallRate: new BN(2),
      lastTs,
      epochs: [
        { epoch: E, ...noClosing },
        {
          epoch: E + 1,
          vehntInClosingPositions: new BN(0),
          fallRatesFromClosingPositions: new BN(3),
        },
      ],
      now: epochStart(E + 1),
    });

    // #then epoch E + 1 is stuck and the fall rate stops at 0. The veHNT
    // falls 2 * (400 + 86_400) = 173_600 to 826_400.
    expect(replay.stuckEpoch).to.equal(E + 1);
    expect(replay.vehntFallRate.toString()).to.equal("0");
    expect(replay.vehntDelegated.toString()).to.equal("826400");
  });
});

describe("assertEpochInfoInitialized", () => {
  it("refuses when the current epoch info does not exist", () => {
    expect(() =>
      assertEpochInfoInitialized({ epoch: STUCK_EPOCH, info: null })
    ).to.throw(`The epoch info of epoch ${STUCK_EPOCH} is not initialized`);
  });

  it("refuses when the current epoch info is not initialized", () => {
    expect(() =>
      assertEpochInfoInitialized({
        epoch: STUCK_EPOCH,
        info: { initialized: false },
      })
    ).to.throw(`The epoch info of epoch ${STUCK_EPOCH} is not initialized`);
  });

  it("allows an initialized epoch info", () => {
    expect(() =>
      assertEpochInfoInitialized({
        epoch: STUCK_EPOCH,
        info: { initialized: true },
      })
    ).not.to.throw();
  });
});

describe("assertDriftUnchanged", () => {
  const pending = (vehntDelegated: number, vehntFallRate: number) => ({
    vehntDelegated: new BN(vehntDelegated),
    vehntFallRate: new BN(vehntFallRate),
  });
  // Computed 10 s before the end of epoch E with no pending corrections.
  const lastCalculated = epochStart(STUCK_EPOCH + 1).subn(100);
  const computed = {
    now: epochStart(STUCK_EPOCH + 1).subn(10),
    vehntLastCalculatedTs: lastCalculated,
    pendingClosing: pending(0, 0),
  };

  it("refuses when the epoch changed after the drift was computed", () => {
    // #given a re-read 10 s later, in epoch E + 1
    // #then it refuses
    expect(() =>
      assertDriftUnchanged({
        computed,
        current: {
          now: epochStart(STUCK_EPOCH + 1),
          vehntLastCalculatedTs: lastCalculated,
          pendingClosing: pending(0, 0),
        },
      })
    ).to.throw(
      `The drift was computed in epoch ${STUCK_EPOCH}, and the current epoch is ${
        STUCK_EPOCH + 1
      }.`
    );
  });

  it("refuses when the pending closing corrections changed", () => {
    // #given a re-read in the same epoch with a pending fall rate
    // #then it refuses
    expect(() =>
      assertDriftUnchanged({
        computed,
        current: {
          now: computed.now.addn(5),
          vehntLastCalculatedTs: lastCalculated,
          pendingClosing: pending(0, 1),
        },
      })
    ).to.throw("The pending closing corrections changed");
  });

  it("refuses when vehnt_last_calculated_ts changed", () => {
    // #given a re-read in the same epoch after an update of the sub-DAO
    // #then it refuses
    expect(() =>
      assertDriftUnchanged({
        computed,
        current: {
          now: computed.now.addn(5),
          vehntLastCalculatedTs: computed.now.addn(2),
          pendingClosing: pending(0, 0),
        },
      })
    ).to.throw("The vehnt_last_calculated_ts of the sub-DAO changed");
  });

  it("allows a re-read in the same epoch with the same corrections", () => {
    expect(() =>
      assertDriftUnchanged({
        computed,
        current: {
          now: computed.now.addn(5),
          vehntLastCalculatedTs: lastCalculated,
          pendingClosing: pending(0, 0),
        },
      })
    ).not.to.throw();
  });
});

describe("zeroSnapshotEpochs", () => {
  const info = (
    initialized: boolean,
    vehntAtEpochStart: number,
    utilityScore: BN | null = null
  ) => ({
    initialized,
    vehntAtEpochStart: new BN(vehntAtEpochStart),
    utilityScore,
  });

  it("names the epochs initialized with a zero snapshot and no score", () => {
    // #given epoch infos after the stuck epoch: one flagged with a zero
    // snapshot, one with a snapshot, one not created, one not initialized,
    // and one scored
    const epochs = [20_001, 20_002, 20_003, 20_004, 20_005];
    const infos = [
      info(true, 0),
      info(true, 90_000),
      null,
      info(false, 0),
      info(true, 0, new BN(1)),
    ];

    // #when the epochs with a zero snapshot are found
    const found = zeroSnapshotEpochs(epochs, infos);

    // #then only the flagged epoch is named
    expect(found).to.deep.equal([20_001]);
  });
});

describe("stuckRepairCheckEpochs", () => {
  it("checks the stuck epoch and each later epoch up to the current one", () => {
    // #given a sub-DAO stuck two epochs before the current epoch
    // #when the epochs to check are found
    const epochs = stuckRepairCheckEpochs(20_000, 20_002);

    // #then the stuck epoch and the current epoch are both included
    expect(epochs).to.deep.equal([20_000, 20_001, 20_002]);
  });

  it("checks the stuck epoch when it is the current epoch", () => {
    // #given a sub-DAO stuck in the current epoch
    // #when the epochs to check are found
    const epochs = stuckRepairCheckEpochs(20_000, 20_000);

    // #then the stuck epoch is checked
    expect(epochs).to.deep.equal([20_000]);
  });
});

describe("assertStuckRepairAllowed", () => {
  const MULTISIG = Keypair.generate().publicKey.toBase58();
  const snapshot = (vehntAtEpochStart: number) => ({
    initialized: true,
    vehntAtEpochStart: new BN(vehntAtEpochStart),
    utilityScore: null,
  });
  // Each epoch info has a snapshot, except the epochs in `zeroEpochs`.
  const fetchEpochInfos =
    (zeroEpochs: number[] = []) =>
    async (epochs: number[]) =>
      epochs.map((epoch) => snapshot(zeroEpochs.includes(epoch) ? 0 : 90_000));
  // The message of the error that `promise` rejects with, or null.
  const rejection = async (promise: Promise<void>): Promise<string | null> => {
    try {
      await promise;
      return null;
    } catch (e: any) {
      return e.message;
    }
  };

  it("refuses when the stuck epoch has a zero snapshot", async () => {
    // #given a stuck epoch whose info has a zero snapshot
    // #when the repair is checked
    const message = await rejection(
      assertStuckRepairAllowed({
        stuckEpoch: STUCK_EPOCH,
        nowEpoch: STUCK_EPOCH + 1,
        fetchEpochInfos: fetchEpochInfos([STUCK_EPOCH]),
      })
    );

    // #then it refuses and names the epoch
    expect(message).to.include(`Epochs ${STUCK_EPOCH} are initialized`);
  });

  it("refuses a multisig repair in the stuck epoch", async () => {
    // #given a multisig and a sub-DAO stuck in the current epoch
    // #when the repair is checked
    const message = await rejection(
      assertStuckRepairAllowed({
        stuckEpoch: STUCK_EPOCH,
        nowEpoch: STUCK_EPOCH,
        multisig: MULTISIG,
        fetchEpochInfos: fetchEpochInfos(),
      })
    );

    // #then it refuses until the stuck epoch ends
    expect(message).to.include(
      `Run this tool again after epoch ${STUCK_EPOCH} ends.`
    );
  });

  it("allows a multisig repair after the stuck epoch", async () => {
    // #given a multisig, a sub-DAO stuck before the current epoch, and no
    // zero snapshot
    // #when the repair is checked
    const message = await rejection(
      assertStuckRepairAllowed({
        stuckEpoch: STUCK_EPOCH,
        nowEpoch: STUCK_EPOCH + 2,
        multisig: MULTISIG,
        fetchEpochInfos: fetchEpochInfos(),
      })
    );

    // #then it allows the repair
    expect(message).to.equal(null);
  });

  it("allows a wallet repair in the stuck epoch", async () => {
    // #given no multisig and a sub-DAO stuck in the current epoch
    // #when the repair is checked
    const message = await rejection(
      assertStuckRepairAllowed({
        stuckEpoch: STUCK_EPOCH,
        nowEpoch: STUCK_EPOCH,
        fetchEpochInfos: fetchEpochInfos(),
      })
    );

    // #then it allows the repair
    expect(message).to.equal(null);
  });
});
