import * as anchor from "@anchor-lang/core";
import {
  daoEpochInfoKey,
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
import { getUnixTimestamp } from "./utils";

export const VEHNT_DECIMALS = 8;
const HNT_DECIMALS = 8;
export const SCALED_FACTOR_BASE = new BN(1_000_000_000);
const I64_MAX = new BN("9223372036854775807");
const REMOVED_FROM_EPOCH =
  /^Program log: Removing (\d+) vehnt from this epoch for this subdao(?:, which currently has (\d+) vehnt)?/;
const REMOVED_FROM_SUB_DAO =
  /^Program log: Current vehnt \d+, removing \d+ from the subdao/;

export type Lockup = { startTs: BN; endTs: BN; kind: object };
export type VotingMint = {
  baselineVoteWeightScaledFactor: BN;
  maxExtraLockupVoteWeightScaledFactor: BN;
  genesisVotePowerMultiplier: number;
  lockupSaturationSecs: BN;
};
type EpochStats = {
  epoch: number;
  subDao: PublicKey;
  drift: BN;
  lapsedCloseUpperBound: BN;
  closes: number;
  changesPerPosition: Map<string, number>;
};

export const epochOf = (ts: BN): BN => ts.div(new BN(EPOCH_LENGTH));

export const isConstant = (lockup: Lockup): boolean =>
  Object.keys(lockup.kind)[0] === "constant";

// Same rule as get_closing_epoch_bytes in close_delegation_v0.rs.
export const delegationEndTs = (lockup: Lockup, expirationTs: BN): BN => {
  const effectiveEndTs = isConstant(lockup) ? I64_MAX : lockup.endTs;
  return expirationTs.isZero()
    ? effectiveEndTs
    : BN.min(effectiveEndTs, expirationTs);
};

// Same math as PositionV0::voting_power in voter-stake-registry.
const votingPowerAt = (
  amount: BN,
  lockup: Lockup,
  genesisEnd: BN,
  votingMint: VotingMint,
  ts: BN
): BN => {
  const baseline = amount
    .mul(votingMint.baselineVoteWeightScaledFactor)
    .div(SCALED_FACTOR_BASE);
  const maxLocked = amount
    .mul(votingMint.maxExtraLockupVoteWeightScaledFactor)
    .div(SCALED_FACTOR_BASE);
  const lockupTs = isConstant(lockup) ? lockup.startTs : ts;
  const secondsLeft = BN.max(lockup.endTs.sub(lockupTs), new BN(0));
  const locked =
    maxLocked.isZero() || Object.keys(lockup.kind)[0] === "none"
      ? new BN(0)
      : maxLocked
          .mul(BN.min(secondsLeft, votingMint.lockupSaturationSecs))
          .div(votingMint.lockupSaturationSecs);
  const genesisMultiplier =
    ts.lt(genesisEnd) && votingMint.genesisVotePowerMultiplier > 0
      ? votingMint.genesisVotePowerMultiplier
      : 1;

  return baseline.add(locked).mul(new BN(genesisMultiplier));
};

// The log lines of each invocation of the program, in execution order.
const logsPerInvocation = (
  logs: string[],
  programId: PublicKey
): string[][] => {
  const stack: (string[] | null)[] = [];
  const result: string[][] = [];
  for (const log of logs) {
    const invoked = log.match(/^Program (\w+) invoke \[\d+\]$/)?.[1];
    if (invoked) {
      const own = invoked === programId.toBase58() ? [] : null;
      if (own) result.push(own);
      stack.push(own);
    } else if (/^Program \w+ (success|failed)/.test(log)) {
      stack.pop();
    } else {
      stack[stack.length - 1]?.push(log);
    }
  }
  return result;
};

// Successful signatures on the address with a block time in [startTs, endTs).
const signaturesBetween = async (
  connection: Connection,
  address: PublicKey,
  startTs: number,
  endTs: number
): Promise<string[]> => {
  const limit = 1000;
  const result: string[] = [];
  let before: string | undefined;
  while (true) {
    const page = await connection.getSignaturesForAddress(address, {
      before,
      limit,
    });
    result.push(
      ...page
        .filter(
          (s) =>
            !s.err &&
            s.blockTime &&
            s.blockTime >= startTs &&
            s.blockTime < endTs
        )
        .map((s) => s.signature)
    );
    const last = page[page.length - 1];
    if (page.length < limit || (last.blockTime && last.blockTime < startTs)) {
      return result;
    }
    before = last.signature;
  }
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
    fromEpoch: {
      type: "number",
      describe:
        "First epoch of the history scan. Defaults to 7 epochs before toEpoch",
    },
    toEpoch: {
      type: "number",
      describe: "Last epoch of the history scan. Defaults to the current epoch",
    },
  });
  const argv = await yarg.argv;
  // This script sends no transactions, so it needs no funded wallet.
  const provider = new anchor.AnchorProvider(
    new Connection(argv.url),
    new anchor.Wallet(Keypair.generate()),
    {}
  );
  const connection = provider.connection;
  const vsrProgram = await initVsr(provider);
  const hsdProgram = await initHsd(provider);

  const dao = daoKey(new PublicKey(argv.hntMint))[0];
  const registrarK = (await hsdProgram.account.daoV0.fetch(dao)).registrar;
  const registrar = await vsrProgram.account.registrar.fetch(registrarK);
  const subDaos = (await hsdProgram.account.subDaoV0.all())
    .filter((s) => s.account.dao.equals(dao))
    .map((s) => s.publicKey);

  const now = new BN((await getUnixTimestamp(provider)).toString()).add(
    registrar.timeOffset
  );
  const currEpoch = epochOf(now);
  const epochStart = currEpoch.mul(new BN(EPOCH_LENGTH));

  console.log(`Open-epoch check, epoch ${currEpoch.toString()}`);
  const delegations = (
    await hsdProgram.account.delegatedPositionV0.all()
  ).filter((d) => subDaos.some((subDao) => subDao.equals(d.account.subDao)));
  const positions = (
    await Promise.all(
      chunks(
        delegations.map((d) => d.account.position),
        100
      ).map((keys) => connection.getMultipleAccountsInfo(keys))
    )
  )
    .flat()
    .map((a) =>
      a ? vsrProgram.coder.accounts.decode("positionV0", a.data) : null
    );

  const expected = new Map<string, BN>(
    subDaos.map((subDao) => [subDao.toBase58(), new BN(0)])
  );
  delegations.forEach((delegation, index) => {
    const position = positions[index];
    if (!position) {
      console.log(
        `Position not found for ${delegation.account.position.toBase58()}`
      );
      return;
    }
    const { startTs, expirationTs, hntAmount, subDao } = delegation.account;
    if (
      epochOf(startTs).lt(currEpoch) &&
      epochOf(delegationEndTs(position.lockup, expirationTs)).gte(currEpoch)
    ) {
      const key = subDao.toBase58();
      expected.set(
        key,
        expected
          .get(key)!
          .add(
            votingPowerAt(
              hntAmount,
              position.lockup,
              position.genesisEnd,
              registrar.votingMints[position.votingMintConfigIdx],
              epochStart
            )
          )
      );
    }
  });

  const openEpochRows: Record<string, string>[] = [];
  let daoExpected = new BN(0);
  let daoSnapshot: BN | null = new BN(0);
  for (const subDao of subDaos) {
    const epochInfo = await hsdProgram.account.subDaoEpochInfoV0.fetchNullable(
      subDaoEpochInfoKey(subDao, now)[0]
    );
    const subDaoExpected = expected.get(subDao.toBase58())!;
    const snapshot = epochInfo ? new BN(epochInfo.vehntAtEpochStart) : null;
    daoExpected = daoExpected.add(subDaoExpected);
    daoSnapshot = daoSnapshot && snapshot ? daoSnapshot.add(snapshot) : null;
    openEpochRows.push({
      subDao: subDao.toBase58(),
      "sum of positions": humanReadable(subDaoExpected, VEHNT_DECIMALS),
      vehnt_at_epoch_start: snapshot
        ? humanReadable(snapshot, VEHNT_DECIMALS)
        : "not created yet",
      "sum minus snapshot": snapshot
        ? humanReadable(subDaoExpected.sub(snapshot), VEHNT_DECIMALS)
        : "n/a",
    });
  }
  openEpochRows.push({
    subDao: "DAO",
    "sum of positions": humanReadable(daoExpected, VEHNT_DECIMALS),
    vehnt_at_epoch_start: daoSnapshot
      ? humanReadable(daoSnapshot, VEHNT_DECIMALS)
      : "not created yet",
    "sum minus snapshot": daoSnapshot
      ? humanReadable(daoExpected.sub(daoSnapshot), VEHNT_DECIMALS)
      : "n/a",
  });
  console.table(openEpochRows);
  console.log(
    "A position that changed sub-DAO in this epoch moves between sub-DAOs, so use the DAO row.\n" +
      "A position that changed sub-DAO in this epoch with the fixed program has a new start_ts.\n" +
      "It is then not in the sum, but it stays in the snapshot of the old sub-DAO.\n" +
      "The snapshot comes from the running total, so a small rounding difference is normal."
  );

  const toEpoch = argv.toEpoch ?? currEpoch.toNumber();
  const fromEpoch = argv.fromEpoch ?? toEpoch - 7;
  console.log(`\nHistory scan, epochs ${fromEpoch} to ${toEpoch}`);
  const changeIx = hsdProgram.idl.instructions.find(
    (ix) => ix.name === "changeDelegationV0"
  )!;
  const closeIx = hsdProgram.idl.instructions.find(
    (ix) => ix.name === "closeDelegationV0"
  )!;
  const accountIndex = (
    ix: { accounts: readonly { name: string }[] },
    name: string
  ): number => ix.accounts.findIndex((a) => a.name === name);
  const timeOffset = registrar.timeOffset.toNumber();
  const stats = new Map<string, EpochStats>();
  const signatures = new Set<string>();
  for (let epoch = fromEpoch; epoch <= toEpoch; epoch++) {
    for (const subDao of subDaos) {
      const epochInfo = subDaoEpochInfoKey(subDao, epoch * EPOCH_LENGTH)[0];
      stats.set(epochInfo.toBase58(), {
        epoch,
        subDao,
        drift: new BN(0),
        lapsedCloseUpperBound: new BN(0),
        closes: 0,
        changesPerPosition: new Map(),
      });
      // Every change and close of a delegation writes the epoch info of its
      // sub-DAO for the epoch in which it runs.
      (
        await signaturesBetween(
          connection,
          epochInfo,
          epoch * EPOCH_LENGTH - timeOffset,
          (epoch + 1) * EPOCH_LENGTH - timeOffset
        )
      ).forEach((signature) => signatures.add(signature));
    }
  }

  console.log(`Reading ${signatures.size} transactions`);
  let unparsed = 0;
  let read = 0;
  // One request at a time, because the public RPC limits the request rate.
  for (const signature of signatures) {
    const tx = await connection.getTransaction(signature, {
      maxSupportedTransactionVersion: 0,
    });
    if (++read % 500 === 0) {
      console.log(`Read ${read} transactions`);
    }
    if (!tx?.meta) {
      unparsed++;
      continue;
    }
    const keys = tx.transaction.message.getAccountKeys({
      accountKeysFromLookups: tx.meta.loadedAddresses,
    });
    const inner = new Map(
      (tx.meta.innerInstructions || []).map((i) => [i.index, i.instructions])
    );
    const instructions = tx.transaction.message.compiledInstructions
      .flatMap((ix, index) => [
        {
          programId: keys.get(ix.programIdIndex)!,
          accounts: ix.accountKeyIndexes.map((i) => keys.get(i)!),
          data: Buffer.from(ix.data),
        },
        ...(inner.get(index) || []).map((innerIx) => ({
          programId: keys.get(innerIx.programIdIndex)!,
          accounts: innerIx.accounts.map((i) => keys.get(i)!),
          data: Buffer.from(anchor.utils.bytes.bs58.decode(innerIx.data)),
        })),
      ])
      .filter((ix) => ix.programId.equals(hsdProgram.programId));
    const logs = logsPerInvocation(
      tx.meta.logMessages || [],
      hsdProgram.programId
    );
    if (logs.length !== instructions.length) {
      unparsed++;
      continue;
    }

    instructions.forEach((ix, index) => {
      const isChange = ix.data
        .subarray(0, 8)
        .equals(Buffer.from(changeIx.discriminator));
      const isClose = ix.data
        .subarray(0, 8)
        .equals(Buffer.from(closeIx.discriminator));
      if (!isChange && !isClose) return;

      const epochStats = stats.get(
        ix.accounts[
          isChange
            ? accountIndex(changeIx, "oldSubDaoEpochInfo")
            : accountIndex(closeIx, "subDaoEpochInfo")
        ].toBase58()
      );
      if (!epochStats) return;

      const removedLog = logs[index]
        .map((log) => log.match(REMOVED_FROM_EPOCH))
        .find((match) => match);
      // The program saturates at 0, so it removes no more than the snapshot holds.
      const removed = removedLog
        ? BN.min(new BN(removedLog[1]), new BN(removedLog[2] || removedLog[1]))
        : new BN(0);
      if (isChange) {
        const position =
          ix.accounts[accountIndex(changeIx, "position")].toBase58();
        epochStats.drift = epochStats.drift.add(removed);
        epochStats.changesPerPosition.set(
          position,
          (epochStats.changesPerPosition.get(position) || 0) + 1
        );
      } else {
        epochStats.closes++;
        if (!logs[index].some((log) => REMOVED_FROM_SUB_DAO.test(log))) {
          epochStats.lapsedCloseUpperBound =
            epochStats.lapsedCloseUpperBound.add(removed);
        }
      }
    });
  }
  if (unparsed > 0) {
    console.log(
      `${unparsed} transactions had no data or truncated logs and are not in the tables`
    );
  }

  console.table(
    [...stats.values()].map((s) => ({
      epoch: s.epoch,
      subDao: s.subDao.toBase58(),
      changes: [...s.changesPerPosition.values()].reduce((a, b) => a + b, 0),
      closes: s.closes,
      "drift from changes": humanReadable(s.drift, VEHNT_DECIMALS),
      "lapsed closes (upper bound)": humanReadable(
        s.lapsedCloseUpperBound,
        VEHNT_DECIMALS
      ),
    }))
  );

  const epochRows: Record<string, string | number>[] = [];
  for (let epoch = fromEpoch; epoch <= toEpoch; epoch++) {
    const drift = [...stats.values()]
      .filter((s) => s.epoch === epoch)
      .reduce((acc, s) => acc.add(s.drift), new BN(0));
    const daoEpochInfo = await hsdProgram.account.daoEpochInfoV0.fetchNullable(
      daoEpochInfoKey(dao, epoch * EPOCH_LENGTH)[0]
    );
    const snapshot = daoEpochInfo && new BN(daoEpochInfo.vehntAtEpochStart);
    epochRows.push({
      epoch,
      "drift from changes": humanReadable(drift, VEHNT_DECIMALS),
      "dao vehnt_at_epoch_start": snapshot
        ? humanReadable(snapshot, VEHNT_DECIMALS)
        : "n/a",
      "drift share of snapshot (%)":
        snapshot && !snapshot.isZero()
          ? drift.mul(new BN(1_000_000)).div(snapshot).toNumber() / 10_000
          : "n/a",
      // claim_rewards_v1 pays vehnt * issued / vehnt_at_epoch_start. The claims of the true
      // total (snapshot + drift) pay issued * (snapshot + drift) / snapshot, so they over-pay
      // issued * drift / snapshot.
      "estimated over-paid HNT":
        snapshot && !snapshot.isZero()
          ? humanReadable(
              new BN(daoEpochInfo!.delegationRewardsIssued)
                .mul(drift)
                .div(snapshot),
              HNT_DECIMALS
            )
          : "n/a",
    });
  }
  console.table(epochRows);

  const repeated = [...stats.values()].flatMap((s) =>
    [...s.changesPerPosition]
      .filter(([, count]) => count > 1)
      .map(([position, count]) => ({
        epoch: s.epoch,
        subDao: s.subDao.toBase58(),
        position,
        changes: count,
      }))
  );
  console.log("Positions with more than 1 change out of a sub-DAO in an epoch");
  console.table(repeated);
}
