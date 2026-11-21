import * as anchor from "@anchor-lang/core";
import {
  EPOCH_LENGTH,
  init as initHsd,
  subDaoEpochInfoKey,
  subDaoKey,
} from "@helium/helium-sub-daos-sdk";
import { HNT_PYTH_PRICE_FEED, MOBILE_MINT } from "@helium/spl-utils";
import { PublicKey, TransactionInstruction } from "@solana/web3.js";
import AWS from "aws-sdk";
import BN from "bn.js";
import os from "os";
import { Client } from "pg";
import yargs from "yargs/yargs";
import { epochOf } from "./detect-delegation-epoch-drift";
import {
  assertDriftUnchanged,
  assertEpochInfoInitialized,
  assertStuckRepairAllowed,
  closingFloorMessages,
  subDaoVehntDrift,
} from "./detect-subdao-vehnt-drift";
import { loadKeypair, sendInstructionsOrSquadsV4 } from "./utils";
import fs from "fs";

type SubDaoVehnt = {
  vehntDelegated: BN;
  vehntLastCalculatedTs: BN;
  vehntFallRate: BN;
};

// The values from the account-postgres-sink-service tables.
const sinkVehnt = async (argv: {
  dntMint: string;
  pgUser: string;
  pgPassword?: string;
  pgDatabase?: string;
  pgHost: string;
  pgPort: string;
  awsRegion: string;
  noSsl: boolean;
}): Promise<SubDaoVehnt> => {
  // configure pg connection
  const isRds = argv.pgHost.includes("rds.amazonaws.com");
  let password = argv.pgPassword;
  if (isRds && !password) {
    const signer = new AWS.RDS.Signer({
      region: argv.awsRegion,
      hostname: argv.pgHost,
      port: Number(argv.pgPort),
      username: argv.pgUser,
    });
    password = await new Promise((resolve, reject) =>
      signer.getAuthToken({}, (err, token) => {
        if (err) {
          return reject(err);
        }
        resolve(token);
      })
    );
  }
  const client = new Client({
    user: argv.pgUser,
    password,
    host: argv.pgHost,
    database: argv.pgDatabase,
    port: Number(argv.pgPort),
    ssl: argv.noSsl
      ? {
          rejectUnauthorized: false,
        }
      : false,
  });
  await client.connect();
  const response = (
    await client.query(`WITH
  readable_positions AS (
    SELECT p.*,
      r.realm_governing_token_mint,
      cast(r.voting_mints[p.voting_mint_config_idx + 1]->>'lockupSaturationSecs' as numeric) as lockup_saturation_seconds,
      cast(r.voting_mints[p.voting_mint_config_idx + 1]->>'maxExtraLockupVoteWeightScaledFactor' as numeric) / 1000000000 as max_extra_lockup_vote_weight_scaled_factor,
      -- Exclude genesis multiplers for the current epoch since those will have been purged.
      CASE WHEN floor(p.genesis_end / (60 * 60 * 24)) * (60 * 60 * 24) > current_ts THEN cast(r.voting_mints[p.voting_mint_config_idx + 1]->>'genesisVotePowerMultiplier' as numeric) ELSE 1 END as genesis_multiplier,
      GREATEST(
        cast(
          p.end_ts - 
          CASE WHEN lockup_kind = 'constant' THEN start_ts ELSE current_ts END
          as numeric
        ),
        0
      )
       as seconds_remaining
    FROM (
      SELECT *,
        lockup->>'kind' as lockup_kind,
        cast(lockup->>'endTs' as numeric) as end_ts,
        cast(lockup->>'startTs' as numeric) as start_ts,
        -- 1683727980 as current_ts
        FLOOR(EXTRACT(EPOCH FROM CURRENT_TIMESTAMP)) as current_ts
      FROM (
        SELECT positions.*,
          d.hnt_amount,
          LEAST(cast(positions.lockup->>'endTs' as numeric), d.expiration_ts) as delegation_end_ts
        FROM positions
        JOIN delegated_positions d on d.position = positions.address
      ) delegated
    ) p
    JOIN registrars r on p.registrar = r.address
  ),
  positions_with_vehnt AS (
    SELECT realm_governing_token_mint as mint,
      address,
      genesis_end,
      num_active_votes,
      lockup_kind,
      registrar,
      refreshed_at,
      created_at,
      hnt_amount,
      ve_tokens,
      initial_ve_tokens,
      CASE WHEN lockup_kind = 'constant' THEN 
        0
      ELSE 
        CASE WHEN current_ts < floor(genesis_end / (60 * 60 * 24)) * (60 * 60 * 24) THEN
          -- genesis
          (ve_tokens - (
              hnt_amount * (
                LEAST(
                  (end_ts - genesis_end) / lockup_saturation_seconds,
                  1
                ) * (
                  max_extra_lockup_vote_weight_scaled_factor
                ) * genesis_multiplier
              )
            )
          ) / (genesis_end - current_ts)
        ELSE
          -- normal
          (ve_tokens - (
              hnt_amount * (
                LEAST(
                  (end_ts - delegation_end_ts) / lockup_saturation_seconds,
                  1
                ) * (
                  max_extra_lockup_vote_weight_scaled_factor
                ) * genesis_multiplier
              )
            )
          ) / (delegation_end_ts - current_ts)
        END
      END as fall_rate,
      start_ts,
      end_ts,
      current_ts,
      seconds_remaining
    FROM (
      SELECT *,
        hnt_amount * (
           (
            max_extra_lockup_vote_weight_scaled_factor
          ) * genesis_multiplier * LEAST(
            seconds_remaining / lockup_saturation_seconds,
            1
          )
        ) as ve_tokens,
        hnt_amount * (
          (
            max_extra_lockup_vote_weight_scaled_factor
          ) * genesis_multiplier * LEAST(
            (end_ts - start_ts) / lockup_saturation_seconds,
            1
          )
        ) as initial_ve_tokens
      FROM readable_positions
    ) a
  ),
  subdao_delegations AS (
    SELECT
      count(*) as delegations,
      min(current_ts) as current_ts,
      sum(p.fall_rate) as real_fall_rate,
      s.vehnt_fall_rate / 1000000000000 as approx_fall_rate,
      s.dnt_mint as mint,
      SUM(ve_tokens) as real_ve_tokens,
      (
        s.vehnt_delegated - (
          (min(current_ts) - s.vehnt_last_calculated_ts)
           * s.vehnt_fall_rate
        )
      ) / 1000000000000 as approx_ve_tokens,
      s.vehnt_delegated as vehnt_delegated_snapshot,
      s.vehnt_last_calculated_ts as vehnt_last_calculated_ts
    FROM positions_with_vehnt p
    JOIN delegated_positions d on d.position = p.address
    JOIN sub_daos s on s.address = d.sub_dao
    -- Remove positions getting purged this epoch or expired this epoch
    WHERE
      (
        lockup_kind = 'constant'
        or end_ts >= (
          floor(current_ts / (60 * 60 * 24)) * (60 * 60 * 24)
        ) + 60 * 60 * 24
      )
      AND d.expiration_ts >= (floor(current_ts / (60 * 60 * 24)) * (60 * 60 * 24)) + 60 * 60 * 24
    GROUP BY s.dnt_mint, s.vehnt_fall_rate, s.vehnt_delegated, s.vehnt_last_calculated_ts, s.vehnt_last_calculated_ts
  )
SELECT 
  mint,
  delegations,
  current_ts,
    real_ve_tokens * 1000000000000 as real_ve_tokens,
    approx_ve_tokens * 1000000000000 as approx_ve_tokens,
    real_fall_rate * 1000000000000 as real_fall_rate,
    approx_fall_rate * 1000000000000 as approx_fall_rate,
  approx_fall_rate - real_fall_rate as fall_rate_diff,
  approx_ve_tokens - real_ve_tokens as ve_tokens_diff
FROM subdao_delegations;
`)
  ).rows;
  const row = response.find((x) => x.mint == argv.dntMint);

  return {
    vehntDelegated: new BN(row.real_ve_tokens.split(".")[0]),
    vehntLastCalculatedTs: new BN(row.current_ts),
    vehntFallRate: new BN(row.real_fall_rate.split(".")[0]),
  };
};

export async function run(args: any = process.argv) {
  const yarg = yargs(args).options({
    wallet: {
      alias: "k",
      describe: "Anchor wallet keypair",
      default: `${os.homedir()}/.config/solana/id.json`,
    },
    url: {
      alias: "u",
      default: "http://127.0.0.1:8899",
      describe: "The solana url",
    },
    dntMint: {
      required: true,
      type: "string",
      describe: "DNT mint of the subdao to be updated",
    },
    name: {
      alias: "n",
      type: "string",
      required: false,
      describe: "The name of the entity config",
    },
    multisig: {
      type: "string",
      describe:
        "Address of the squads multisig to be authority. If not provided, your wallet will be the authority",
    },
    pgUser: {
      default: "postgres",
    },
    pgPassword: {
      type: "string",
    },
    pgDatabase: {
      type: "string",
    },
    pgHost: {
      default: "localhost",
    },
    pgPort: {
      default: "5432",
    },
    awsRegion: {
      default: "us-east-1",
    },
    noSsl: {
      type: "boolean",
      default: false,
    },
    source: {
      choices: ["onchain", "sink"] as const,
      default: "onchain" as const,
      describe:
        "Where the new values come from: the delegations on chain, or the postgres sink tables. The tool refuses sink for a stuck sub-DAO",
    },
    dryRun: {
      type: "boolean",
      default: false,
      describe: "Print the instruction values and send nothing",
    },
  });
  const argv = await yarg.argv;
  process.env.ANCHOR_WALLET = argv.wallet;
  process.env.ANCHOR_PROVIDER_URL = argv.url;
  anchor.setProvider(anchor.AnchorProvider.local(argv.url));
  const provider = anchor.getProvider() as anchor.AnchorProvider;
  const wallet = new anchor.Wallet(loadKeypair(argv.wallet));
  const program = await initHsd(provider);

  const instructions: TransactionInstruction[] = [];

  const subDao = subDaoKey(new PublicKey(argv.dntMint))[0];
  const subDaoAcc = await program.account.subDaoV0.fetch(subDao);
  console.log("Subdao", subDao.toBase58());

  const drift = (await subDaoVehntDrift(provider, subDaoAcc.dao)).find((d) =>
    d.subDao.equals(subDao)
  )!;
  let values: SubDaoVehnt;
  // The stuck epoch that the transaction scores after the write.
  let scoredEpoch: number | null = null;
  if (drift.stuckEpoch !== null) {
    // update_subdao_vehnt panics at the start of the stuck epoch. Write the
    // values that the program holds at that epoch start after Step 1, so that
    // calculate_utility_score_v0 can run for that epoch and the later ones.
    const stuckEpoch = drift.stuckEpoch.toNumber();
    if (argv.source === "sink") {
      throw new Error(
        `The sub-DAO is stuck from epoch ${stuckEpoch}. Use --source onchain.`
      );
    }
    values = {
      vehntDelegated: drift.expectedAtStuckEpochStart!.vehntDelegated,
      vehntLastCalculatedTs: new BN(stuckEpoch * EPOCH_LENGTH),
      vehntFallRate: drift.expectedAtStuckEpochStart!.vehntFallRate,
    };
    closingFloorMessages(drift).forEach((line) => console.log(line));
    const nowEpoch = epochOf(drift.now).toNumber();
    await assertStuckRepairAllowed({
      stuckEpoch,
      nowEpoch,
      multisig: argv.multisig,
      fetchEpochInfos: (epochs) =>
        program.account.subDaoEpochInfoV0.fetchMultiple(
          epochs.map(
            (epoch) => subDaoEpochInfoKey(subDao, epoch * EPOCH_LENGTH)[0]
          )
        ),
    });
    if (nowEpoch > stuckEpoch) {
      scoredEpoch = stuckEpoch;
      console.log(
        `The sub-DAO is stuck from epoch ${stuckEpoch}. The write sets the values at the start of epoch ${stuckEpoch}, and the transaction scores epoch ${stuckEpoch}. After it executes, run calculate_utility_score_v0 for each epoch from ${
          stuckEpoch + 1
        } to the current epoch minus 1, in order, before any delegation change.`
      );
    } else {
      console.log(
        `The sub-DAO is stuck from epoch ${stuckEpoch}, the current epoch. The write sets the values at the start of epoch ${stuckEpoch}. The write must execute in epoch ${stuckEpoch}, or run this tool again.`
      );
    }
  } else {
    if (argv.multisig) {
      throw new Error(
        "--multisig is only allowed for a stuck sub-DAO. The values for a sub-DAO that is not stuck are only valid until its next update, and a multisig proposal executes later. Run this tool again without --multisig."
      );
    }
    if (
      !drift.pendingClosing.vehntDelegated.isZero() ||
      !drift.pendingClosing.vehntFallRate.isZero()
    ) {
      throw new Error(
        "Closing corrections for the current epoch are pending. Run this tool again after the first update of the sub-DAO in this epoch."
      );
    }
    const nowEpoch = epochOf(drift.now).toNumber();
    assertEpochInfoInitialized({
      epoch: nowEpoch,
      info: await program.account.subDaoEpochInfoV0.fetchNullable(
        subDaoEpochInfoKey(subDao, nowEpoch * EPOCH_LENGTH)[0]
      ),
    });
    values =
      argv.source === "sink"
        ? await sinkVehnt(argv)
        : {
            // The values from the sum of the delegations on chain.
            vehntDelegated: drift.expected.vehntDelegated,
            vehntLastCalculatedTs: drift.now,
            vehntFallRate: drift.expected.vehntFallRate,
          };
  }
  console.log("updating: ", {
    vehntDelegated: values.vehntDelegated.toString(),
    vehntLastCalculatedTs: values.vehntLastCalculatedTs.toString(),
    vehntFallRate: values.vehntFallRate.toString(),
  });
  // The write moves vehnt_last_calculated_ts to now, or to the start of the
  // stuck epoch for a stuck sub-DAO. calculate_utility_score_v0
  // returns early for an epoch that ends before it, so score each past epoch first.
  const currentEpoch = epochOf(values.vehntLastCalculatedTs).toNumber();
  const pastEpochs: number[] = [];
  for (
    let epoch = epochOf(subDaoAcc.vehntLastCalculatedTs).toNumber();
    epoch < currentEpoch;
    epoch++
  ) {
    pastEpochs.push(epoch);
  }
  const pastEpochInfos = await program.account.subDaoEpochInfoV0.fetchMultiple(
    pastEpochs.map(
      (epoch) => subDaoEpochInfoKey(subDao, epoch * EPOCH_LENGTH)[0]
    )
  );
  pastEpochs.forEach((epoch, index) => {
    const epochInfo = pastEpochInfos[index];
    if (!epochInfo || epochInfo.utilityScore === null) {
      throw new Error(
        `Epoch ${epoch} has no utility score. Run calculate_utility_score_v0 for epoch ${epoch} first.`
      );
    }
  });

  console.log(
    "Execute the update in the epoch of vehntLastCalculatedTs, and before the next change of a delegation of this sub-DAO. For a stuck sub-DAO, vehntLastCalculatedTs is the start of the stuck epoch: the transaction scores the stuck epoch. After it executes, run calculate_utility_score_v0 for each epoch from the stuck epoch plus 1 to the current epoch minus 1, in order, before any delegation change. The tool refuses when closing corrections for the current epoch are pending on a sub-DAO that is not stuck, or when a past epoch has no utility score. It also refuses when the current epoch info is not initialized on a sub-DAO that is not stuck, or when the epoch or the pending closing corrections change before it sends."
  );
  if (argv.dryRun) {
    return;
  }

  instructions.push(
    await program.methods
      .updateSubDaoVehntV0(values)
      .accountsPartial({
        subDao,
        authority: subDaoAcc.authority,
      })
      .instruction()
  );
  if (scoredEpoch !== null) {
    // Score the stuck epoch in the same transaction. A delegation change before
    // this score moves vehnt_last_calculated_ts past the stuck epoch, and the
    // score of that epoch then returns early with a zero snapshot.
    // The last second of the stuck epoch: it derives that epoch's info keys.
    const targetTs = new BN((scoredEpoch + 1) * EPOCH_LENGTH - 1);
    const [mobileSubDao] = subDaoKey(MOBILE_MINT);
    instructions.push(
      await program.methods
        .calculateUtilityScoreV0({ epoch: new BN(scoredEpoch) })
        .accountsPartial({
          subDao,
          hntPriceOracle: HNT_PYTH_PRICE_FEED,
          payer: subDaoAcc.authority,
        })
        .remainingAccounts([
          {
            pubkey: subDaoEpochInfoKey(mobileSubDao, targetTs)[0],
            isSigner: false,
            isWritable: false,
          },
          {
            pubkey: subDaoEpochInfoKey(
              mobileSubDao,
              targetTs.sub(new BN(EPOCH_LENGTH))
            )[0],
            isSigner: false,
            isWritable: false,
          },
        ])
        .instruction()
    );
  }

  // The values are only valid in the epoch that the drift was computed in.
  assertDriftUnchanged({
    computed: drift,
    current: (await subDaoVehntDrift(provider, subDaoAcc.dao)).find((d) =>
      d.subDao.equals(subDao)
    )!,
  });

  await sendInstructionsOrSquadsV4({
    provider,
    instructions,
    multisig: argv.multisig ? new PublicKey(argv.multisig) : undefined,
    signers: [],
  });
}
