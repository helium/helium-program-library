import {
  daoEpochInfoKey,
  daoKey,
  EPOCH_LENGTH,
  subDaoEpochInfoKey,
} from "@helium/helium-sub-daos-sdk";
import {
  accountWindowedBreakerKey,
  PROGRAM_ID as CIRCUIT_BREAKER_PROGRAM_ID,
} from "@helium/circuit-breaker-sdk";
import { chunks, HNT_MINT, truthy } from "@helium/spl-utils";
import {
  init as initVsr,
  PROGRAM_ID as VSR_PROGRAM_ID,
} from "@helium/voter-stake-registry-sdk";
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  getAssociatedTokenAddressSync,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import {
  Connection,
  PublicKey,
  SystemProgram,
  SYSVAR_CLOCK_PUBKEY,
  TransactionInstruction,
} from "@solana/web3.js";
import BN from "bn.js";
import {
  epochUnclaimableReason,
  fetchEpochInfos,
  getClaimableEpochRange,
} from "./claimable-epochs";
import type { HsdProgram, UnclaimableReason } from "./claimable-epochs";
import { MAX_TXS_PER_CALL } from "./constants";

type VsrProgram = Awaited<ReturnType<typeof initVsr>>;

const DAO = daoKey(HNT_MINT)[0];
const EPOCHS_PER_BATCH = 128;

interface PositionInfo {
  mint: PublicKey;
  pubkey: PublicKey;
  account: {
    lockup: {
      kind: object;
      endTs: BN;
    };
    registrar: PublicKey;
  };
  delegatedPositionKey: PublicKey;
  delegatedPosition: {
    subDao: PublicKey;
    lastClaimedEpoch: BN;
    claimedEpochsBitmap: BN;
    expirationTs: BN;
  };
}

export interface ClaimInstructionsResult {
  instructionBatches: TransactionInstruction[][];
  hasMore: boolean;
  hasRewards: boolean;
  rewardMints: PublicKey[];
  /**
   * Epochs that closeDelegationV0 and changeDelegationV0 require claimed but
   * that a claim cannot pass yet, or ever, with the reason. Both assert
   * last_claimed_epoch >= curr_epoch - 1 (capped by lockup end / expiration)
   * and fail otherwise, so a close or change built while this is non-empty will
   * fail on-chain.
   */
  unclaimableEpochs: {
    positionMint: PublicKey;
    epoch: number;
    reason: UnclaimableReason;
  }[];
}

export interface BuildClaimInstructionsParams {
  positions: PositionInfo[];
  walletPubkey: PublicKey;
  connection: Connection;
  hsdProgram: HsdProgram;
  vsrProgram: VsrProgram;
}

export async function buildClaimInstructions(
  params: BuildClaimInstructionsParams,
): Promise<ClaimInstructionsResult> {
  const { positions, walletPubkey, connection, hsdProgram, vsrProgram } =
    params;

  const clock = await connection.getAccountInfo(SYSVAR_CLOCK_PUBKEY);
  const clusterNow = new BN(clock!.data.readBigInt64LE(8 * 4).toString());

  // Each position's now is `registrar.clock_unix_timestamp()`: the cluster
  // clock plus its registrar's time_offset. Read each registrar once.
  const registrarKeys = new Set(
    positions.map((p) => p.account.registrar.toBase58()),
  );
  const registrarTimeOffsets = new Map(
    await Promise.all(
      [...registrarKeys].map(
        async (key): Promise<[string, BN]> => [
          key,
          (await vsrProgram.account.registrar.fetch(new PublicKey(key)))
            .timeOffset,
        ],
      ),
    ),
  );

  const subDaoKeys = new Set(
    positions.map((p) => p.delegatedPosition.subDao.toBase58()),
  );

  type SubDaoAccount = Awaited<
    ReturnType<typeof hsdProgram.account.subDaoV0.fetch>
  >;
  const subDaoEntries = await Promise.all(
    [...subDaoKeys].map(
      async (key): Promise<[string, SubDaoAccount]> => [
        key,
        await hsdProgram.account.subDaoV0.fetch(new PublicKey(key)),
      ],
    ),
  );
  const subDaos: Record<string, SubDaoAccount> =
    Object.fromEntries(subDaoEntries);

  const firstSubDao = Object.values(subDaos)[0];
  const daoAcc = await hsdProgram.account.daoV0.fetch(firstSubDao.dao);

  type EpochToClaim = {
    position: PositionInfo;
    epoch: BN;
    subDao: PublicKey;
    subDaoAcc: SubDaoAccount;
    requiredForClose: boolean;
  };

  const maxEpochsThisCall = MAX_TXS_PER_CALL * EPOCHS_PER_BATCH;
  const allEpochsToClaim: EpochToClaim[] = [];
  let hitCap = false;

  for (const position of positions) {
    if (hitCap) break;

    const subDao = position.delegatedPosition.subDao;
    const subDaoAcc = subDaos[subDao.toBase58()];

    const range = getClaimableEpochRange({
      lockup: position.account.lockup,
      delegatedPosition: position.delegatedPosition,
      unixNow: clusterNow
        .add(registrarTimeOffsets.get(position.account.registrar.toBase58())!)
        .toNumber(),
    });

    if (range.rawEndEpoch > range.bitmapWindowEnd) {
      hitCap = true;
    }

    for (const e of range.unclaimedEpochs) {
      if (allEpochsToClaim.length >= maxEpochsThisCall) {
        hitCap = true;
        break;
      }

      allEpochsToClaim.push({
        position,
        epoch: new BN(e),
        subDao,
        subDaoAcc,
        requiredForClose: e <= range.closeRequiresThroughEpoch,
      });
    }
  }

  if (allEpochsToClaim.length === 0) {
    return {
      instructionBatches: [],
      hasMore: false,
      hasRewards: false,
      rewardMints: [],
      unclaimableEpochs: [],
    };
  }

  const rewardMintSet = new Set<string>();

  // Positions on the same sub-DAO share epoch infos across batches, so read
  // every epoch info once up front and index into it per batch.
  const allInfos = await fetchEpochInfos({
    connection,
    hsdProgram,
    dao: DAO,
    entries: allEpochsToClaim.map(({ epoch, subDao }) => ({
      subDao,
      epoch: epoch.toNumber(),
    })),
  });

  const builtChunks = await Promise.all(
    chunks(allEpochsToClaim, EPOCHS_PER_BATCH).map(
      async (chunk, chunkIndex) => {
        const unclaimableEpochs: ClaimInstructionsResult["unclaimableEpochs"] =
          [];
        const infos = allInfos.slice(
          chunkIndex * EPOCHS_PER_BATCH,
          chunkIndex * EPOCHS_PER_BATCH + chunk.length,
        );

        const batchInstructions = await Promise.all(
          chunk.map(
            async (
              { position, epoch, subDao, subDaoAcc, requiredForClose },
              index,
            ) => {
              const subDaoEpochInfoData = infos[index].subDaoEpochInfo;
              const daoEpochInfoData = infos[index].daoEpochInfo;

              const reason = epochUnclaimableReason({
                subDaoEpochInfo: subDaoEpochInfoData,
                daoEpochInfo: daoEpochInfoData,
              });
              if (!subDaoEpochInfoData || reason !== null) {
                if (requiredForClose) {
                  unclaimableEpochs.push({
                    positionMint: position.mint,
                    epoch: epoch.toNumber(),
                    reason: reason ?? "unissued",
                  });
                }
                return null;
              }

              const commonAccounts = {
                position: position.pubkey,
                mint: position.mint,
                positionTokenAccount: getAssociatedTokenAddressSync(
                  position.mint,
                  walletPubkey,
                  true,
                ),
                positionAuthority: walletPubkey,
                registrar: position.account.registrar,
                dao: DAO,
                subDao,
                delegatedPosition: position.delegatedPositionKey,
                vsrProgram: VSR_PROGRAM_ID,
                systemProgram: SystemProgram.programId,
                circuitBreakerProgram: CIRCUIT_BREAKER_PROGRAM_ID,
                associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
                tokenProgram: TOKEN_PROGRAM_ID,
              };

              if (subDaoEpochInfoData.hntRewardsIssued.gt(new BN(0))) {
                rewardMintSet.add(daoAcc.hntMint.toBase58());
                return hsdProgram.methods
                  .claimRewardsV1({ epoch })
                  .accountsStrict({
                    ...commonAccounts,
                    payer: walletPubkey,
                    hntMint: daoAcc.hntMint,
                    daoEpochInfo: daoEpochInfoKey(
                      subDaoAcc.dao,
                      epoch.mul(new BN(EPOCH_LENGTH)),
                    )[0],
                    delegatorPool: daoAcc.delegatorPool,
                    delegatorAta: getAssociatedTokenAddressSync(
                      daoAcc.hntMint,
                      walletPubkey,
                      true,
                    ),
                    delegatorPoolCircuitBreaker: accountWindowedBreakerKey(
                      daoAcc.delegatorPool,
                    )[0],
                  })
                  .instruction();
              } else {
                rewardMintSet.add(subDaoAcc.dntMint.toBase58());
                return hsdProgram.methods
                  .claimRewardsV0({ epoch })
                  .accountsStrict({
                    ...commonAccounts,
                    dntMint: subDaoAcc.dntMint,
                    subDaoEpochInfo: subDaoEpochInfoKey(
                      subDao,
                      epoch.mul(new BN(EPOCH_LENGTH)),
                    )[0],
                    delegatorPool: subDaoAcc.delegatorPool,
                    delegatorAta: getAssociatedTokenAddressSync(
                      subDaoAcc.dntMint,
                      walletPubkey,
                      true,
                    ),
                    delegatorPoolCircuitBreaker: accountWindowedBreakerKey(
                      subDaoAcc.delegatorPool,
                    )[0],
                  })
                  .instruction();
              }
            },
          ),
        );

        return {
          instructions: batchInstructions.filter(truthy),
          unclaimableEpochs,
        };
      },
    ),
  );

  const allInstructionBatches = builtChunks
    .map(({ instructions }) => instructions)
    .filter((instructions) => instructions.length > 0);

  return {
    instructionBatches: allInstructionBatches,
    hasMore: hitCap,
    hasRewards: allInstructionBatches.length > 0,
    rewardMints: [...rewardMintSet].map((m) => new PublicKey(m)),
    unclaimableEpochs: builtChunks.flatMap(
      ({ unclaimableEpochs }) => unclaimableEpochs,
    ),
  };
}
