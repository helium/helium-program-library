import { BN, Program } from "@anchor-lang/core";
import { VoterStakeRegistry } from "@helium/idls/lib/types/voter_stake_registry";
import { Connection, PublicKey, SYSVAR_CLOCK_PUBKEY } from "@solana/web3.js";

// Same as registrar.clock_unix_timestamp(): the cluster clock plus the
// registrar's time_offset. claim_rewards_v1 and close_delegation_v0 judge
// epochs against this time.
export const fetchRegistrarUnixNow = async ({
  rpcEndpoint,
  vsrProgram,
  registrar,
}: {
  rpcEndpoint: string;
  vsrProgram: Program<VoterStakeRegistry>;
  registrar: PublicKey;
}): Promise<number> => {
  const registrarAcc = await vsrProgram.account.registrar.fetch(registrar);
  const clock = await new Connection(rpcEndpoint).getAccountInfo(
    SYSVAR_CLOCK_PUBKEY
  );
  if (!clock) {
    throw new Error("Unable to read the cluster clock");
  }
  return (
    Number(clock.data.readBigInt64LE(8 * 4)) +
    registrarAcc.timeOffset.toNumber()
  );
};

// fetchRegistrarUnixNow, read once per registrar and reused after that.
export const cachedRegistrarUnixNow = ({
  rpcEndpoint,
  vsrProgram,
}: {
  rpcEndpoint: string;
  vsrProgram: Program<VoterStakeRegistry>;
}): ((registrar: PublicKey) => Promise<number>) => {
  const unixNowByRegistrar = new Map<string, Promise<number>>();
  return (registrar) => {
    const key = registrar.toBase58();
    const cached = unixNowByRegistrar.get(key);
    if (cached) return cached;
    const unixNow = fetchRegistrarUnixNow({
      rpcEndpoint,
      vsrProgram,
      registrar,
    });
    unixNowByRegistrar.set(key, unixNow);
    return unixNow;
  };
};

// The delegations whose expiration_ts has passed by
// registrar.clock_unix_timestamp(), which is what close_delegation_v0 and
// change_delegation_v0 judge expiry against.
export const selectExpiredDelegations = async <
  T extends {
    position: { registrar: PublicKey };
    delegatedPosition?: { info?: { expirationTs: BN } | null } | null;
  },
>({
  registrarUnixNow,
  delegations,
}: {
  registrarUnixNow: (registrar: PublicKey) => Promise<number>;
  delegations: T[];
}): Promise<T[]> => {
  const expired: T[] = [];
  for (const delegation of delegations) {
    const expirationTs = delegation.delegatedPosition?.info?.expirationTs;
    if (
      expirationTs &&
      expirationTs.lte(
        new BN(await registrarUnixNow(delegation.position.registrar))
      )
    ) {
      expired.push(delegation);
    }
  }
  return expired;
};
