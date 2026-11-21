import * as anchor from "@anchor-lang/core";
import {
  daoKey,
  EPOCH_LENGTH,
  init as initHsd,
  subDaoEpochInfoKey,
} from "@helium/helium-sub-daos-sdk";
import { chunks, HNT_MINT, humanReadable } from "@helium/spl-utils";
import { init as initVsr } from "@helium/voter-stake-registry-sdk";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import BN from "bn.js";
import yargs from "yargs/yargs";
import {
  delegationEndTs,
  epochOf,
  isConstant,
  SCALED_FACTOR_BASE,
  VEHNT_DECIMALS,
} from "./detect-delegation-epoch-drift";
import type { Lockup, VotingMint } from "./detect-delegation-epoch-drift";
import { getUnixTimestamp } from "./utils";

// sub_dao.vehnt_delegated and sub_dao.vehnt_fall_rate have 12 more decimals than veHNT.
const FALL_RATE_FACTOR = new BN(1_000_000_000_000);

export type SubDaoVehntDrift = {
  subDao: PublicKey;
  // The on-chain time of the read, with the registrar time offset.
  now: BN;
  // sub_dao.vehnt_last_calculated_ts at the read.
  vehntLastCalculatedTs: BN;
  // Delegations that the sub-DAO counts at `now`.
  delegations: number;
  // The sub-DAO values, brought forward to `now` with update_subdao_vehnt math.
  tracked: { vehntDelegated: BN; vehntFallRate: BN };
  // The sum of the delegations that the sub-DAO counts at `now`.
  expected: { vehntDelegated: BN; vehntFallRate: BN };
  // Closing corrections of the current epoch that the program did not apply yet.
  // `tracked` has them applied. The program applies them at its next update.
  pendingClosing: { vehntDelegated: BN; vehntFallRate: BN };
  // The epoch in which the tracked veHNT reaches 0 at the tracked fall rate.
  zeroEpoch: BN | null;
  // The first epoch at whose start update_subdao_vehnt panics.
  stuckEpoch: BN | null;
  // The sum of the delegations at the start of `stuckEpoch`, before its
  // closing corrections. The program holds these values after Step 1: a genesis
  // boost that ends in `stuckEpoch` is still in them. The veHNT is the computed
  // sum. Only the fall rate is raised to at least the closing correction plus
  // the fall rate of the delegations still live after the stuck epoch, so that
  // Step 2 of that epoch does not panic on the rounding of the recomputed fall
  // rates.
  expectedAtStuckEpochStart: {
    vehntDelegated: BN;
    vehntFallRate: BN;
    // The sums before the closing corrections raised them.
    computed: { vehntDelegated: BN; vehntFallRate: BN };
  } | null;
};

// One line for each value that the closing corrections of the stuck epoch raised.
export const closingFloorMessages = (drift: SubDaoVehntDrift): string[] => {
  const atStart = drift.expectedAtStuckEpochStart;
  if (drift.stuckEpoch === null || atStart === null) return [];
  return (["vehntFallRate"] as const)
    .filter((field) => !atStart[field].eq(atStart.computed[field]))
    .map(
      (field) =>
        `Sub-DAO ${drift.subDao.toBase58()} epoch ${drift.stuckEpoch!.toString()}: ${field} raised from ${atStart.computed[
          field
        ].toString()} to the closing correction ${atStart[field].toString()}.`
    );
};

// Same steps as update_subdao_vehnt, for each epoch in `epochs` in order, then
// up to `now`. The program panics when a subtraction goes below 0. This stops
// at 0 and returns the first epoch at which the program panics in `stuckEpoch`.
export const replaySubDaoVehnt = ({
  vehntDelegated: startVehntDelegated,
  vehntFallRate: startVehntFallRate,
  lastTs: startLastTs,
  epochs,
  now,
}: {
  vehntDelegated: BN;
  vehntFallRate: BN;
  lastTs: BN;
  epochs: {
    epoch: number;
    vehntInClosingPositions: BN;
    fallRatesFromClosingPositions: BN;
  }[];
  now: BN;
}): {
  vehntDelegated: BN;
  vehntFallRate: BN;
  pendingClosing: { vehntDelegated: BN; vehntFallRate: BN };
  stuckEpoch: number | null;
} => {
  let vehntDelegated = startVehntDelegated;
  let vehntFallRate = startVehntFallRate;
  let lastTs = startLastTs;
  let pendingClosing = {
    vehntDelegated: new BN(0),
    vehntFallRate: new BN(0),
  };
  let stuckEpoch: number | null = null;
  epochs.forEach(
    ({ epoch, vehntInClosingPositions, fallRatesFromClosingPositions }) => {
      const epochStart = new BN(epoch).mul(new BN(EPOCH_LENGTH));
      // Step 1 panics when the fall to the epoch start is above the veHNT.
      if (epochStart.gt(lastTs)) {
        const fall = vehntFallRate.mul(epochStart.sub(lastTs));
        if (stuckEpoch === null && fall.gt(vehntDelegated)) {
          stuckEpoch = epoch;
        }
        vehntDelegated = BN.max(vehntDelegated.sub(fall), new BN(0));
        lastTs = epochStart;
      }
      pendingClosing = {
        vehntDelegated: vehntInClosingPositions,
        vehntFallRate: fallRatesFromClosingPositions,
      };
      // Step 2 panics when the closing fall rate is above the fall rate.
      if (
        stuckEpoch === null &&
        pendingClosing.vehntFallRate.gt(vehntFallRate)
      ) {
        stuckEpoch = epoch;
      }
      vehntFallRate = BN.max(
        vehntFallRate.sub(pendingClosing.vehntFallRate),
        new BN(0)
      );
      vehntDelegated = BN.max(
        vehntDelegated.sub(pendingClosing.vehntDelegated),
        new BN(0)
      );
    }
  );
  if (now.gt(lastTs)) {
    vehntDelegated = BN.max(
      vehntDelegated.sub(vehntFallRate.mul(now.sub(lastTs))),
      new BN(0)
    );
  }

  return { vehntDelegated, vehntFallRate, pendingClosing, stuckEpoch };
};

// Same math as PrecisePosition::voting_power_precise in helium-sub-daos.
const votingPowerPreciseAt = (
  amount: BN,
  lockup: Lockup,
  genesisEnd: BN,
  votingMint: VotingMint,
  ts: BN
): BN => {
  const baseline = amount
    .mul(votingMint.baselineVoteWeightScaledFactor)
    .div(SCALED_FACTOR_BASE)
    .mul(FALL_RATE_FACTOR);
  const maxLocked = amount
    .mul(votingMint.maxExtraLockupVoteWeightScaledFactor)
    .div(SCALED_FACTOR_BASE);
  const secondsLeft = BN.max(
    lockup.endTs.sub(isConstant(lockup) ? lockup.startTs : ts),
    new BN(0)
  );
  const locked =
    maxLocked.isZero() || Object.keys(lockup.kind)[0] === "none"
      ? new BN(0)
      : maxLocked
          .mul(BN.min(secondsLeft, votingMint.lockupSaturationSecs))
          .mul(FALL_RATE_FACTOR)
          .div(votingMint.lockupSaturationSecs);
  const genesisMultiplier =
    ts.lt(genesisEnd) && votingMint.genesisVotePowerMultiplier > 0
      ? votingMint.genesisVotePowerMultiplier
      : 1;

  return locked.add(baseline).mul(new BN(genesisMultiplier));
};

// Same math as caclulate_vhnt_info in helium-sub-daos: the veHNT that a
// delegation of `amount` counts at `ts`, and the rate per second at which it
// falls at `ts`.
export const delegationVehntAt = ({
  amount,
  lockup,
  genesisEnd,
  votingMint,
  expirationTs,
  ts,
  atEpochStart = false,
}: {
  amount: BN;
  lockup: Lockup;
  genesisEnd: BN;
  votingMint: VotingMint;
  expirationTs: BN;
  ts: BN;
  // `ts` is an epoch start, before Step 2 of that epoch.
  atEpochStart?: boolean;
}): { vehnt: BN; fallRate: BN } => {
  // The genesis boost ends at the start of the epoch that holds genesis_end.
  // At that epoch start, before Step 2 removes it with the closing
  // corrections, the program still holds the boost.
  const hasGenesis = atEpochStart
    ? epochOf(ts).lte(epochOf(genesisEnd)) && ts.lt(genesisEnd)
    : epochOf(ts).lt(epochOf(genesisEnd));
  const powerAt = (at: BN): BN =>
    votingPowerPreciseAt(
      amount,
      lockup,
      hasGenesis ? genesisEnd : new BN(0),
      votingMint,
      at
    );
  const lockupSecondsLeft = BN.max(
    lockup.endTs.sub(isConstant(lockup) ? lockup.startTs : ts),
    new BN(0)
  );
  // With the boost, the veHNT falls to its value 1 second before genesis_end.
  // Without the boost, it falls to its value at the end of the delegation.
  const [fallEndTs, seconds] = hasGenesis
    ? [genesisEnd.subn(1), genesisEnd.sub(ts).subn(1)]
    : [
        delegationEndTs(lockup, expirationTs),
        expirationTs.isZero()
          ? lockupSecondsLeft
          : BN.min(expirationTs.sub(ts), lockupSecondsLeft),
      ];
  const vehnt = powerAt(ts);

  return {
    vehnt,
    fallRate: seconds.isZero()
      ? new BN(0)
      : vehnt.sub(powerAt(fallEndTs)).div(seconds),
  };
};

export type DecodedDelegation = {
  subDao: PublicKey;
  hntAmount: BN;
  lockup: Lockup;
  genesisEnd: BN;
  votingMint: VotingMint;
  expirationTs: BN;
};

type EpochSnapshot = {
  initialized: boolean;
  vehntAtEpochStart: BN;
  utilityScore: BN | null;
};

// The epochs whose info is initialized with a zero veHNT snapshot and no
// utility score. track_dc_burn_v0 initializes an epoch info even when
// update_subdao_vehnt fails, so the snapshot is never taken. A score of
// such an epoch gives the sub-DAO no share and leaves it out of the claim
// divisor.
export const zeroSnapshotEpochs = (
  epochs: number[],
  infos: (EpochSnapshot | null)[]
): number[] =>
  epochs.filter((_, index) => {
    const info = infos[index];
    return (
      !!info &&
      info.initialized &&
      info.utilityScore === null &&
      info.vehntAtEpochStart.isZero()
    );
  });

// The epochs that a stuck repair must check for a zero snapshot: the stuck
// epoch and each later epoch up to the current one. The repair scores the
// stuck epoch, and the later epochs are scored after it.
export const stuckRepairCheckEpochs = (
  stuckEpoch: number,
  nowEpoch: number
): number[] => {
  const epochs: number[] = [];
  for (
    let epoch = stuckEpoch;
    epoch <= Math.max(stuckEpoch, nowEpoch);
    epoch++
  ) {
    epochs.push(epoch);
  }
  return epochs;
};

// Throws when a stuck repair must not run now: an epoch to check has a zero
// snapshot, or a multisig proposal could execute after the stuck epoch, the
// current epoch, ends.
export const assertStuckRepairAllowed = async ({
  stuckEpoch,
  nowEpoch,
  multisig,
  fetchEpochInfos,
}: {
  stuckEpoch: number;
  nowEpoch: number;
  multisig?: string;
  fetchEpochInfos: (epochs: number[]) => Promise<(EpochSnapshot | null)[]>;
}): Promise<void> => {
  const checkEpochs = stuckRepairCheckEpochs(stuckEpoch, nowEpoch);
  const flagged = zeroSnapshotEpochs(
    checkEpochs,
    await fetchEpochInfos(checkEpochs)
  );
  if (flagged.length > 0) {
    throw new Error(
      `Epochs ${flagged.join(
        ", "
      )} are initialized with a zero veHNT snapshot. A repair now scores them with no share for this sub-DAO and a wrong claim divisor.`
    );
  }
  if (multisig && nowEpoch === stuckEpoch) {
    throw new Error(
      `The sub-DAO is stuck from epoch ${stuckEpoch}, the current epoch. A multisig proposal can execute after this epoch ends, which zeroes its utility score. Run this tool again after epoch ${stuckEpoch} ends.`
    );
  }
};

// Throws when the epoch info of `epoch` is not initialized. The first update
// of the sub-DAO in an epoch takes the veHNT snapshot only when it initializes
// the info, so a write before it moves the snapshot to the time of the write.
export const assertEpochInfoInitialized = ({
  epoch,
  info,
}: {
  epoch: number;
  info: { initialized: boolean } | null;
}): void => {
  if (!info?.initialized) {
    throw new Error(
      `The epoch info of epoch ${epoch} is not initialized. Run this tool again after the first update of the sub-DAO in epoch ${epoch}.`
    );
  }
};

// Throws when the epoch, the sub-DAO's vehnt_last_calculated_ts, or the pending
// closing corrections changed after the drift was computed. The values to
// write are only valid for that state.
export const assertDriftUnchanged = ({
  computed,
  current,
}: {
  computed: Pick<
    SubDaoVehntDrift,
    "now" | "vehntLastCalculatedTs" | "pendingClosing"
  >;
  current: Pick<
    SubDaoVehntDrift,
    "now" | "vehntLastCalculatedTs" | "pendingClosing"
  >;
}): void => {
  const computedEpoch = epochOf(computed.now);
  const currentEpoch = epochOf(current.now);
  if (!computedEpoch.eq(currentEpoch)) {
    throw new Error(
      `The drift was computed in epoch ${computedEpoch.toString()}, and the current epoch is ${currentEpoch.toString()}. Run this tool again.`
    );
  }
  if (!computed.vehntLastCalculatedTs.eq(current.vehntLastCalculatedTs)) {
    throw new Error(
      "The vehnt_last_calculated_ts of the sub-DAO changed after the drift was computed. Run this tool again."
    );
  }
  if (
    !computed.pendingClosing.vehntDelegated.eq(
      current.pendingClosing.vehntDelegated
    ) ||
    !computed.pendingClosing.vehntFallRate.eq(
      current.pendingClosing.vehntFallRate
    )
  ) {
    throw new Error(
      "The pending closing corrections changed after the drift was computed. Run this tool again."
    );
  }
};

// The values to write for a sub-DAO at the start of `stuckEpoch`, from its
// delegations and the closing fall rate of `stuckEpoch`. Null with no stuck
// epoch.
export const stuckEpochValues = ({
  delegations,
  subDao,
  stuckEpoch,
  closingFallRate,
}: {
  delegations: DecodedDelegation[];
  subDao: PublicKey;
  stuckEpoch: number | null;
  closingFallRate: BN;
}): SubDaoVehntDrift["expectedAtStuckEpochStart"] => {
  if (stuckEpoch === null) return null;
  const stuckEpochStart = new BN(stuckEpoch).mul(new BN(EPOCH_LENGTH));
  // Delegations that end in the stuck epoch stay in, because Step 2 of that
  // epoch removes them with its closing corrections.
  const computedAtStuckEpochStart = delegations
    .filter(
      (d) =>
        d.subDao.equals(subDao) &&
        epochOf(delegationEndTs(d.lockup, d.expirationTs)).gten(stuckEpoch)
    )
    .reduce(
      (sum, d) => {
        const { vehnt, fallRate } = delegationVehntAt({
          amount: d.hntAmount,
          lockup: d.lockup,
          genesisEnd: d.genesisEnd,
          votingMint: d.votingMint,
          expirationTs: d.expirationTs,
          ts: stuckEpochStart,
          atEpochStart: true,
        });
        return {
          vehntDelegated: sum.vehntDelegated.add(vehnt),
          vehntFallRate: sum.vehntFallRate.add(fallRate),
        };
      },
      { vehntDelegated: new BN(0), vehntFallRate: new BN(0) }
    );
  // The fall rate of the delegations that are still live after the stuck
  // epoch, after Step 2 of that epoch. The closing fall rate already holds the
  // pre-genesis minus post-genesis rate of a later Cliff delegation whose
  // genesis_end is in the stuck epoch, so this is the post-Step-2 rate. The
  // written fall rate is at least the closing correction plus this rate, so
  // that the rate left after Step 2 is the rate of the live delegations.
  const laterFallRate = delegations
    .filter(
      (d) =>
        d.subDao.equals(subDao) &&
        epochOf(delegationEndTs(d.lockup, d.expirationTs)).gtn(stuckEpoch)
    )
    .reduce(
      (sum, d) =>
        sum.add(
          delegationVehntAt({
            amount: d.hntAmount,
            lockup: d.lockup,
            genesisEnd: d.genesisEnd,
            votingMint: d.votingMint,
            expirationTs: d.expirationTs,
            ts: stuckEpochStart,
          }).fallRate
        ),
      new BN(0)
    );

  return {
    vehntDelegated: computedAtStuckEpochStart.vehntDelegated,
    vehntFallRate: BN.max(
      computedAtStuckEpochStart.vehntFallRate,
      closingFallRate.add(laterFallRate)
    ),
    computed: computedAtStuckEpochStart,
  };
};

// Compares the veHNT and the fall rate of each sub-DAO of the dao with the sum
// of its delegations. Sends no transactions.
export const subDaoVehntDrift = async (
  provider: anchor.AnchorProvider,
  dao: PublicKey
): Promise<SubDaoVehntDrift[]> => {
  const connection = provider.connection;
  const vsrProgram = await initVsr(provider);
  const hsdProgram = await initHsd(provider);

  const registrarK = (await hsdProgram.account.daoV0.fetch(dao)).registrar;
  const registrar = await vsrProgram.account.registrar.fetch(registrarK);
  const subDaos = (await hsdProgram.account.subDaoV0.all()).filter((s) =>
    s.account.dao.equals(dao)
  );

  const now = new BN((await getUnixTimestamp(provider)).toString()).add(
    registrar.timeOffset
  );
  const currEpoch = epochOf(now);

  const delegations = (
    await hsdProgram.account.delegatedPositionV0.all()
  ).filter((d) => subDaos.some((s) => s.publicKey.equals(d.account.subDao)));
  const positions: (anchor.web3.AccountInfo<Buffer> | null)[] = [];
  // One request at a time, because the public RPC limits the request rate.
  for (const keys of chunks(
    delegations.map((d) => d.account.position),
    100
  )) {
    positions.push(...(await connection.getMultipleAccountsInfo(keys)));
  }

  const expected = new Map(
    subDaos.map((s) => [
      s.publicKey.toBase58(),
      { delegations: 0, vehntDelegated: new BN(0), vehntFallRate: new BN(0) },
    ])
  );
  const decodedDelegations: DecodedDelegation[] = [];
  delegations.forEach((delegation, index) => {
    const positionInfo = positions[index];
    if (!positionInfo) {
      console.log(
        `Position not found for ${delegation.account.position.toBase58()}`
      );
      return;
    }
    const position = vsrProgram.coder.accounts.decode(
      "positionV0",
      positionInfo.data
    );
    const { expirationTs, hntAmount, subDao } = delegation.account;
    decodedDelegations.push({
      subDao,
      hntAmount,
      lockup: position.lockup,
      genesisEnd: position.genesisEnd,
      votingMint: registrar.votingMints[position.votingMintConfigIdx],
      expirationTs,
    });
    // The closing corrections remove a delegation from its sub-DAO at the
    // start of the epoch in which the delegation ends.
    if (
      epochOf(delegationEndTs(position.lockup, expirationTs)).lte(currEpoch)
    ) {
      return;
    }
    const { vehnt, fallRate } = delegationVehntAt({
      amount: hntAmount,
      lockup: position.lockup,
      genesisEnd: position.genesisEnd,
      votingMint: registrar.votingMints[position.votingMintConfigIdx],
      expirationTs,
      ts: now,
    });
    const sum = expected.get(subDao.toBase58())!;
    sum.delegations++;
    sum.vehntDelegated = sum.vehntDelegated.add(vehnt);
    sum.vehntFallRate = sum.vehntFallRate.add(fallRate);
  });

  const result: SubDaoVehntDrift[] = [];
  for (const subDao of subDaos) {
    const lastTs = subDao.account.vehntLastCalculatedTs;
    const epochs: number[] = [];
    for (
      let epoch = epochOf(lastTs).toNumber();
      epoch <= currEpoch.toNumber();
      epoch++
    ) {
      epochs.push(epoch);
    }
    const epochInfos = (
      await Promise.all(
        chunks(epochs, 100).map((chunk) =>
          hsdProgram.account.subDaoEpochInfoV0.fetchMultiple(
            chunk.map(
              (epoch) =>
                subDaoEpochInfoKey(subDao.publicKey, epoch * EPOCH_LENGTH)[0]
            )
          )
        )
      )
    ).flat();
    const { vehntDelegated, vehntFallRate, pendingClosing, stuckEpoch } =
      replaySubDaoVehnt({
        vehntDelegated: subDao.account.vehntDelegated,
        vehntFallRate: subDao.account.vehntFallRate,
        lastTs,
        epochs: epochs.map((epoch, index) => ({
          epoch,
          vehntInClosingPositions:
            epochInfos[index]?.vehntInClosingPositions || new BN(0),
          fallRatesFromClosingPositions:
            epochInfos[index]?.fallRatesFromClosingPositions || new BN(0),
        })),
        now,
      });
    // Step 2 of the stuck epoch subtracts its closing corrections, which hold
    // the rates stored when each delegation was made. Step 2 saturates the
    // veHNT at 0, so the veHNT needs no floor.
    const stuckEpochInfo =
      stuckEpoch === null ? null : epochInfos[epochs.indexOf(stuckEpoch)];
    const expectedAtStuckEpochStart = stuckEpochValues({
      delegations: decodedDelegations,
      subDao: subDao.publicKey,
      stuckEpoch,
      closingFallRate:
        stuckEpochInfo?.fallRatesFromClosingPositions || new BN(0),
    });

    const subDaoExpected = expected.get(subDao.publicKey.toBase58())!;
    result.push({
      subDao: subDao.publicKey,
      now,
      vehntLastCalculatedTs: lastTs,
      delegations: subDaoExpected.delegations,
      tracked: { vehntDelegated, vehntFallRate },
      expected: {
        vehntDelegated: subDaoExpected.vehntDelegated,
        vehntFallRate: subDaoExpected.vehntFallRate,
      },
      pendingClosing,
      zeroEpoch: vehntFallRate.isZero()
        ? null
        : epochOf(now.add(vehntDelegated.div(vehntFallRate))),
      stuckEpoch: stuckEpoch === null ? null : new BN(stuckEpoch),
      expectedAtStuckEpochStart,
    });
  }

  return result;
};

export async function run(args: any = process.argv) {
  const yarg = yargs(args).options({
    url: {
      alias: "u",
      default: "https://solana-rpc.web.helium.io",
      describe: "The solana url",
    },
    hntMint: {
      type: "string",
      describe: "HNT mint of the dao to check",
      default: HNT_MINT.toBase58(),
    },
  });
  const argv = await yarg.argv;
  // This script sends no transactions, so it needs no funded wallet.
  const provider = new anchor.AnchorProvider(
    new Connection(argv.url),
    new anchor.Wallet(Keypair.generate()),
    {}
  );

  const drifts = await subDaoVehntDrift(
    provider,
    daoKey(new PublicKey(argv.hntMint))[0]
  );
  const vehnt = (value: BN): string =>
    humanReadable(value.div(FALL_RATE_FACTOR), VEHNT_DECIMALS);
  console.log(
    `Sub-DAO veHNT check at ${drifts[0]?.now.toString()}, epoch ${
      drifts[0] && epochOf(drifts[0].now).toString()
    }`
  );
  console.table(
    drifts.map((d) => ({
      subDao: d.subDao.toBase58(),
      delegations: d.delegations,
      "tracked vehnt": vehnt(d.tracked.vehntDelegated),
      "expected vehnt": vehnt(d.expected.vehntDelegated),
      "tracked minus expected vehnt": vehnt(
        d.tracked.vehntDelegated.sub(d.expected.vehntDelegated)
      ),
      "tracked fall rate": d.tracked.vehntFallRate.toString(),
      "expected fall rate": d.expected.vehntFallRate.toString(),
      "tracked minus expected fall rate": d.tracked.vehntFallRate
        .sub(d.expected.vehntFallRate)
        .toString(),
      "tracked vehnt reaches 0 in epoch": d.zeroEpoch
        ? `${d.zeroEpoch.toString()} (${new Date(
            d.zeroEpoch.toNumber() * EPOCH_LENGTH * 1000
          )
            .toISOString()
            .slice(0, 10)})`
        : "never",
    }))
  );
  drifts
    .filter((d) => d.stuckEpoch !== null)
    .forEach((d) =>
      console.log(
        `Sub-DAO ${d.subDao.toBase58()} is stuck from epoch ${d.stuckEpoch!.toString()}: update_subdao_vehnt fails at the start of that epoch.`
      )
    );
  drifts.flatMap(closingFloorMessages).forEach((line) => console.log(line));
  console.log(
    "Tracked is the sub-DAO account value, brought forward to now.\n" +
      "Expected is the sum of the delegations that the sub-DAO counts now.\n" +
      "A fall rate is veHNT per second with 20 decimals.\n" +
      "The tracked veHNT reaches 0 at the tracked fall rate, with no later closing corrections.\n" +
      "An update of the sub-DAO fails at the first epoch start after that epoch,\n" +
      "or at an earlier epoch start where the closing fall rate is above the tracked fall rate.\n" +
      "A small difference from rounding is normal."
  );
}
