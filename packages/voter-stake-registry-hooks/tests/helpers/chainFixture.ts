import { AnchorProvider, BN, BorshAccountsCoder } from "@anchor-lang/core";
import {
  EPOCH_LENGTH,
  daoEpochInfoKey,
  delegatedPositionKey,
  subDaoEpochInfoKey,
} from "@helium/helium-sub-daos-sdk";
import {
  Connection,
  Keypair,
  PublicKey,
  SYSVAR_CLOCK_PUBKEY,
} from "@solana/web3.js";

// The registrar clock is far ahead of the cluster clock and of Date.now(), so
// only the registrar clock gives claimable epochs.
export const clusterEpoch = 29_900;
export const registrarEpoch = 30_000;
export const registrarOffset = (registrarEpoch - clusterEpoch) * EPOCH_LENGTH;
export const lastClaimedEpoch = registrarEpoch - 5;
// claim_rewards_v1 cannot claim the current epoch.
export const claimableEpochs = [1, 2, 3, 4].map((k) => lastClaimedEpoch + k);

export const newKey = () => Keypair.generate().publicKey;

// Account data is the fixture name; decode returns the fixture.
let fixtures: Record<string, any> = {};
let accounts = new Map<string, string>();
let clusterUnixTs = clusterEpoch * EPOCH_LENGTH + 100;

const accountInfo = (key: PublicKey) => {
  const name = accounts.get(key.toBase58());
  return name ? ({ data: Buffer.from(name) } as any) : null;
};

// One delegated position on a chain where every claimable epoch is issued,
// except `unissuedEpoch`.
export const setUpDelegation = ({
  unissuedEpoch,
  delegationRewardsIssued = 1,
  hasRewards = false,
  expirationTs = 0,
  timeOffset = registrarOffset,
}: {
  unissuedEpoch?: number;
  delegationRewardsIssued?: number;
  hasRewards?: boolean;
  expirationTs?: number;
  timeOffset?: number;
}) => {
  clusterUnixTs = registrarEpoch * EPOCH_LENGTH + 100 - timeOffset;
  const registrar = newKey();
  const subDao = newKey();
  const dao = newKey();
  const position = {
    pubkey: newKey(),
    mint: newKey(),
    registrar,
    lockup: {
      kind: { constant: {} },
      startTs: new BN(0),
      endTs: new BN(0),
    },
    hasRewards,
    isDelegated: true,
  } as any;
  fixtures = {
    registrar: { timeOffset: new BN(timeOffset) },
    delegatedPosition: {
      subDao,
      lastClaimedEpoch: new BN(lastClaimedEpoch),
      claimedEpochsBitmap: new BN(0),
      expirationTs: new BN(expirationTs),
    },
    subDao: { dao, dntMint: newKey(), delegatorPool: newKey() },
    dao: { hntMint: newKey(), delegatorPool: newKey() },
    subDaoEpochInfo: {
      rewardsIssuedAt: new BN(1),
      hntRewardsIssued: new BN(1),
    },
    daoEpochInfo: {
      doneIssuingRewards: true,
      delegationRewardsIssued: new BN(delegationRewardsIssued),
    },
  };
  accounts = new Map([
    [registrar.toBase58(), "registrar"],
    [delegatedPositionKey(position.pubkey)[0].toBase58(), "delegatedPosition"],
    [subDao.toBase58(), "subDao"],
    [dao.toBase58(), "dao"],
  ]);
  for (const epoch of claimableEpochs) {
    if (epoch === unissuedEpoch) continue;
    const ts = new BN(epoch * EPOCH_LENGTH);
    accounts.set(
      subDaoEpochInfoKey(subDao, ts)[0].toBase58(),
      "subDaoEpochInfo"
    );
    accounts.set(daoEpochInfoKey(dao, ts)[0].toBase58(), "daoEpochInfo");
  }
  return { position, subDao, delegatedPosition: fixtures.delegatedPosition };
};

// Serves the fixture accounts and the cluster clock to every Connection.
// Returns a function that restores the real Connection and coder.
export const stubChain = () => {
  const originals = {
    getAccountInfo: Connection.prototype.getAccountInfo,
    getAccountInfoAndContext: Connection.prototype.getAccountInfoAndContext,
    getMultipleAccountsInfo: Connection.prototype.getMultipleAccountsInfo,
    decode: BorshAccountsCoder.prototype.decode,
  };
  Connection.prototype.getAccountInfo = async (key: PublicKey) => {
    if (key.equals(SYSVAR_CLOCK_PUBKEY)) {
      const data = Buffer.alloc(40);
      data.writeBigInt64LE(BigInt(clusterUnixTs), 32);
      return { data } as any;
    }
    return accountInfo(key);
  };
  Connection.prototype.getAccountInfoAndContext = async (key: PublicKey) => ({
    context: { slot: 0 },
    value: accountInfo(key),
  });
  Connection.prototype.getMultipleAccountsInfo = async (keys: PublicKey[]) =>
    keys.map(accountInfo);
  BorshAccountsCoder.prototype.decode = (_name: string, data: Buffer) =>
    fixtures[data.toString()];
  return () => {
    Connection.prototype.getAccountInfo = originals.getAccountInfo;
    Connection.prototype.getAccountInfoAndContext =
      originals.getAccountInfoAndContext;
    Connection.prototype.getMultipleAccountsInfo =
      originals.getMultipleAccountsInfo;
    BorshAccountsCoder.prototype.decode = originals.decode;
  };
};

export const testProvider = () =>
  new AnchorProvider(
    new Connection("http://127.0.0.1:1"),
    {
      publicKey: newKey(),
      signTransaction: async (tx: any) => tx,
      signAllTransactions: async (txs: any) => txs,
    },
    {}
  );
