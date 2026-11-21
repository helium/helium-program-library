import { BN } from "@anchor-lang/core";
import {
  TASK_QUEUE,
  useDelegationClaimBots,
  useTaskQueue,
} from "@helium/automation-hooks";
import {
  currentEpoch,
  delegatedPositionKey,
  init,
  PROGRAM_ID,
  subDaoEpochInfoKey,
} from "@helium/helium-sub-daos-sdk";
import {
  delegationClaimBotKey,
  init as initHplCrons,
  taskRentRefund,
} from "@helium/hpl-crons-sdk";
import {
  batchParallelInstructionsWithPriorityFee,
  batchSequentialParallelInstructions,
  fetchBackwardsCompatibleIdl,
  HNT_MINT,
  sleep,
  WALLET_SIGNED,
} from "@helium/spl-utils";
import {
  init as initTuktuk,
  nextAvailableTaskIds,
  taskKey,
} from "@helium/tuktuk-sdk";
import {
  init as initVsr,
  PROGRAM_ID as VSR_PROGRAM_ID,
} from "@helium/voter-stake-registry-sdk";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import {
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  TransactionInstruction,
} from "@solana/web3.js";
import { useMemo } from "react";
import { useAsyncCallback } from "react-async-hook";
import { useHeliumVsrState } from "../contexts/heliumVsrContext";
import { PositionWithMeta, SubDaoWithMeta } from "../sdk/types";
import { useDelegatedPositions } from "./useDelegatedPositions";
import { PREPAID_TX_FEES, usePositionsFees } from "./usePositionFees";
import { useProxyConfig } from "./useProxyConfig";
import { useRegistrar } from "./useRegistrar";
import {
  SkippedEpoch,
  throwForSkippedEpoch,
  toClaimToEpoch,
} from "../utils/claimWindow";
import { formPositionClaims } from "../utils/formPositionClaims";
import { getDelegationExpiration } from "../utils/getDelegationExpiration";
import {
  cachedRegistrarUnixNow,
  fetchRegistrarUnixNow,
  selectExpiredDelegations,
} from "../utils/registrarClock";

const HNT_EPOCH = 20117;

export const useDelegatePosition = ({
  automationEnabled = false,
  position,
  subDao,
}: {
  automationEnabled?: boolean;
  position: PositionWithMeta;
  subDao?: SubDaoWithMeta;
}) => {
  const { delegatePositions, ...rest } = useDelegatePositions({
    automationEnabled,
    positions: useMemo(() => [position], [position]),
    subDao,
  });

  return {
    ...rest,
    delegatePosition: delegatePositions,
  };
};

export const useDelegatePositions = ({
  automationEnabled = false,
  positions,
  subDao,
}: {
  automationEnabled?: boolean;
  positions: PositionWithMeta[];
  subDao?: SubDaoWithMeta;
}) => {
  const { provider, refetch } = useHeliumVsrState();
  const delegatedPosKeys = useMemo(
    () => positions.map((position) => delegatedPositionKey(position.pubkey)[0]),
    [positions]
  );
  const delegationClaimBotKeys = useMemo(
    () =>
      positions.map(
        (position) =>
          delegationClaimBotKey(
            TASK_QUEUE,
            delegatedPositionKey(position.pubkey)[0]
          )[0]
      ),
    [positions]
  );
  const { accounts: delegationClaimBots } = useDelegationClaimBots(
    delegationClaimBotKeys
  );
  const { accounts: delegatedPositions } =
    useDelegatedPositions(delegatedPosKeys);
  const { info: taskQueue } = useTaskQueue(TASK_QUEUE);
  const { info: registrar } = useRegistrar(
    positions[0] && positions[0].registrar
  );
  const { info: proxyConfig } = useProxyConfig(registrar?.proxyConfig);

  const {
    rentFee,
    prepaidTxFees,
    insufficientBalance,
    loading: loadingFees,
  } = usePositionsFees({
    automationEnabled,
    numPositions: positions.length,
    numDelegatedPositions: useMemo(
      () => positions.filter((position) => position.isDelegated).length,
      [positions]
    ),
    numDelegationClaimBots: useMemo(
      () => delegationClaimBots?.filter((i) => i.info)?.length,
      [delegationClaimBots]
    ),
    wallet: provider?.wallet?.publicKey,
  });

  const { error, loading, execute } = useAsyncCallback(
    async ({
      programId = PROGRAM_ID,
      onInstructions,
    }: {
      programId?: PublicKey;
      // Instead of sending the transaction, let the caller decide
      onInstructions?: (
        instructions: TransactionInstruction[][] | TransactionInstruction[]
      ) => Promise<void>;
    }) => {
      const isInvalid =
        !provider ||
        !provider.wallet ||
        !subDao ||
        !delegatedPositions ||
        !delegationClaimBots;

      if (loading) return;

      if (isInvalid) {
        throw new Error("Unable to Delegate Position, Invalid params");
      }

      const idl = await fetchBackwardsCompatibleIdl(programId, provider as any);
      const hsdProgram = await init(provider as any, programId, idl);
      const hplCronsProgram = await initHplCrons(provider as any);
      const tuktukProgram = await initTuktuk(provider as any);
      const vsrProgram = await initVsr(provider as any, VSR_PROGRAM_ID);

      if (!hsdProgram) {
        throw new Error("Unable to Delegate Position, Invalid params");
      } else {
        const instructions: TransactionInstruction[][] = [];

        if (subDao) {
          if (!proxyConfig) {
            throw new Error("No proxy config found");
          }
          const registrarUnixNow = cachedRegistrarUnixNow({
            rpcEndpoint: provider.connection.rpcEndpoint,
            vsrProgram,
          });
          const expiredPositions = await selectExpiredDelegations({
            registrarUnixNow,
            delegations: positions.map((position, index) => {
              const delegatedPositionAcc = delegatedPositions[index];
              return {
                position,
                delegatedPosition: delegatedPositionAcc,
                index,
              };
            }),
          });
          // Claim and close out expired positions.
          if (expiredPositions.length > 0) {
            // close_delegation_v0 fails while an epoch it requires cannot be claimed.
            const skippedByPosition: {
              skippedPosition: PositionWithMeta;
              skipped: readonly SkippedEpoch[];
            }[] = [];
            const claims = await formPositionClaims({
              provider,
              positions: expiredPositions.map(({ position }) => position),
              hsdProgramId: programId,
              onSkippedEpochs: (skippedPosition, skipped) => {
                skippedByPosition.push({ skippedPosition, skipped });
              },
            });
            // Read the clock after formPositionClaims reads it. The bound only
            // rises as the clock moves forward, so the later read is the safe one.
            const unixNowByRegistrar: Record<string, number> = {};
            for (const registrar of new Set(
              skippedByPosition.map(({ skippedPosition }) =>
                skippedPosition.registrar.toBase58()
              )
            )) {
              unixNowByRegistrar[registrar] = await fetchRegistrarUnixNow({
                rpcEndpoint: provider.connection.rpcEndpoint,
                vsrProgram,
                registrar: new PublicKey(registrar),
              });
            }
            const blockingSkips = skippedByPosition.flatMap(
              ({ skippedPosition, skipped }) => {
                const { delegatedPosition } = expiredPositions.find(
                  ({ position }) =>
                    position.pubkey.equals(skippedPosition.pubkey)
                )!;
                const bound = toClaimToEpoch(
                  unixNowByRegistrar[skippedPosition.registrar.toBase58()],
                  skippedPosition.lockup.endTs.toNumber(),
                  Object.keys(skippedPosition.lockup.kind)[0] === "cliff",
                  delegatedPosition.info!.expirationTs.toNumber()
                );
                return skipped.filter(({ epoch }) => epoch <= bound);
              }
            );
            if (blockingSkips.length > 0) {
              throwForSkippedEpoch(blockingSkips[0]);
            }
            if (onInstructions) {
              for (const ixs of claims) {
                await onInstructions(ixs);
              }
            } else {
              await batchSequentialParallelInstructions({
                provider,
                instructions: claims,
                onProgress: () => {},
                triesRemaining: 10,
                extraSigners: [],
                maxSignatureBatch: 10,
                signing: WALLET_SIGNED,
              });
            }
            // Close out the expired positions.
            const closeInstructions = await Promise.all(
              expiredPositions.map(({ position, delegatedPosition }) => {
                return hsdProgram.methods
                  .closeDelegationV0()
                  .accountsPartial({
                    position: position.pubkey,
                    subDao: delegatedPosition.info?.subDao,
                  })
                  .instruction();
              })
            );
            if (onInstructions) {
              await onInstructions(closeInstructions.map((i) => [i]));
            } else {
              await batchParallelInstructionsWithPriorityFee(
                provider,
                closeInstructions,
                { signing: WALLET_SIGNED }
              );
            }

            // Remove the delegated positions from the list.
            for (const { index } of expiredPositions) {
              delegatedPositions[index].account = undefined;
              delegationClaimBots[index].info = undefined;
              positions[index].isDelegated = false;
            }
          }

          // change_delegation_v0 requires that all past epochs are claimed.
          const changingPositions = positions.filter(
            (position, index) =>
              position.isDelegated &&
              delegatedPositions[index]?.info &&
              !delegatedPositions[index].info!.subDao.equals(subDao.pubkey)
          );
          // change_delegation_v0 also fails while an epoch it requires cannot be claimed.
          const skippedEpochs: SkippedEpoch[] = [];
          const claims = await formPositionClaims({
            provider,
            positions: changingPositions,
            hsdProgramId: programId,
            onSkippedEpochs: (_position, skipped) => {
              skippedEpochs.push(...skipped);
            },
          });
          if (skippedEpochs.length > 0) {
            throwForSkippedEpoch(skippedEpochs[0]);
          }
          if (onInstructions) {
            for (const ixs of claims) {
              await onInstructions(ixs);
            }
          } else {
            await batchSequentialParallelInstructions({
              provider,
              instructions: claims,
              onProgress: () => {},
              triesRemaining: 10,
              extraSigners: [],
              maxSignatureBatch: 10,
              signing: WALLET_SIGNED,
            });
          }

          for (const [index, position] of positions.entries()) {
            const innerInstructions: TransactionInstruction[] = [];
            const delegatedPosKey = delegatedPositionKey(position.pubkey)[0];
            const delegatedPositionAcc = delegatedPositions[index];

            if (
              position.isDelegated &&
              delegatedPositionAcc &&
              !delegatedPositionAcc.info!.subDao.equals(subDao.pubkey)
            ) {
              // change_delegation_v0 judges the season and genesis end against
              // the cluster clock plus the registrar's time_offset.
              const registrarNow = new BN(
                await fetchRegistrarUnixNow({
                  rpcEndpoint: provider.connection.rpcEndpoint,
                  vsrProgram,
                  registrar: position.registrar,
                })
              );
              const { newExpirationTs, oldClosingTs, genesisEndTs } =
                getDelegationExpiration({
                  position,
                  expirationTs: delegatedPositionAcc!.info!.expirationTs,
                  seasons: proxyConfig.seasons,
                  registrarNow,
                });
              const oldSubDaoEpochInfo = subDaoEpochInfoKey(
                delegatedPositionAcc!.info!.subDao,
                registrarNow
              )[0];
              const oldClosingTimeSubDaoEpochInfo = subDaoEpochInfoKey(
                delegatedPositionAcc!.info!.subDao,
                oldClosingTs
              )[0];
              const newSubDaoEpochInfo = subDaoEpochInfoKey(
                subDao.pubkey,
                registrarNow
              )[0];
              const oldGenesisEndSubDaoEpochInfo = subDaoEpochInfoKey(
                delegatedPositionAcc!.info!.subDao,
                position.genesisEnd.lte(registrarNow)
                  ? oldClosingTs
                  : position.genesisEnd
              )[0];
              const newGenesisEndSubDaoEpochInfo = subDaoEpochInfoKey(
                subDao.pubkey,
                genesisEndTs
              )[0];
              const closingTimeSubDaoEpochInfo = subDaoEpochInfoKey(
                subDao.pubkey,
                newExpirationTs
              )[0];
              if (
                delegatedPositionAcc.info &&
                delegatedPositionAcc.info.lastClaimedEpoch.toNumber() <
                  HNT_EPOCH
              ) {
                throw new Error(
                  "Must claim IOT/MOBILE delegation rewards before changing delegation"
                );
              }
              innerInstructions.push(
                await hsdProgram.methods
                  .changeDelegationV0()
                  .accountsPartial({
                    position: position.pubkey,
                    subDao: subDao.pubkey,
                    oldSubDao: delegatedPositionAcc.info!.subDao,
                    oldSubDaoEpochInfo,
                    oldClosingTimeSubDaoEpochInfo,
                    oldGenesisEndSubDaoEpochInfo,
                    subDaoEpochInfo: newSubDaoEpochInfo,
                    closingTimeSubDaoEpochInfo,
                    genesisEndSubDaoEpochInfo: newGenesisEndSubDaoEpochInfo,
                  })
                  .instruction()
              );
            } else if (!position.isDelegated) {
              innerInstructions.push(
                await hsdProgram.methods
                  .delegateV0()
                  .accountsPartial({
                    position: position.pubkey,
                    subDao: subDao.pubkey,
                  })
                  .instruction()
              );
            } else if (position.isDelegated && position.isDelegationRenewable) {
              const registrarNow = new BN(
                await fetchRegistrarUnixNow({
                  rpcEndpoint: provider.connection.rpcEndpoint,
                  vsrProgram,
                  registrar: position.registrar,
                })
              );
              const { newExpirationTs, oldClosingTs, genesisEndTs } =
                getDelegationExpiration({
                  position,
                  expirationTs: delegatedPositionAcc!.info!.expirationTs,
                  seasons: proxyConfig.seasons,
                  registrarNow,
                });

              const oldSubDaoEpochInfo = subDaoEpochInfoKey(
                delegatedPositionAcc!.info!.subDao,
                oldClosingTs
              )[0];
              const newSubDaoEpochInfo = subDaoEpochInfoKey(
                delegatedPositionAcc!.info!.subDao,
                newExpirationTs
              )[0];
              const oldGenesisEndSubDaoEpochInfo = subDaoEpochInfoKey(
                delegatedPositionAcc!.info!.subDao,
                genesisEndTs
              )[0];
              innerInstructions.push(
                await hsdProgram.methods
                  .extendExpirationTsV0()
                  .accountsPartial({
                    position: position.pubkey,
                    subDao: delegatedPositionAcc!.info!.subDao,
                    oldClosingTimeSubDaoEpochInfo: oldSubDaoEpochInfo,
                    closingTimeSubDaoEpochInfo: newSubDaoEpochInfo,
                    genesisEndSubDaoEpochInfo: oldGenesisEndSubDaoEpochInfo,
                  })
                  .instruction()
              );
            }

            const delegationClaimBot = delegationClaimBots[index];
            const delegationClaimBotK = delegationClaimBots[index].publicKey;
            if (
              automationEnabled &&
              (!delegationClaimBot || !delegationClaimBot.info)
            ) {
              innerInstructions.push(
                await hplCronsProgram.methods
                  .initDelegationClaimBotV0()
                  .accountsPartial({
                    delegatedPosition: delegatedPosKey,
                    position: position.pubkey,
                    taskQueue: TASK_QUEUE,
                    mint: position.mint,
                    positionTokenAccount: getAssociatedTokenAddressSync(
                      position.mint,
                      provider.wallet.publicKey,
                      true
                    ),
                  })
                  .instruction()
              );
              innerInstructions.push(
                SystemProgram.transfer({
                  fromPubkey: provider.wallet.publicKey,
                  toPubkey: delegationClaimBotK,
                  lamports: BigInt(PREPAID_TX_FEES * LAMPORTS_PER_SOL),
                })
              );
            } else if (
              !automationEnabled &&
              delegationClaimBot &&
              delegationClaimBot.info
            ) {
              innerInstructions.push(
                await hplCronsProgram.methods
                  .closeDelegationClaimBotV0()
                  .accountsPartial({
                    delegationClaimBot: delegationClaimBotK,
                    taskQueue: TASK_QUEUE,
                    position: position.pubkey,
                    delegatedPosition: delegatedPosKey,
                    positionTokenAccount: getAssociatedTokenAddressSync(
                      position.mint,
                      provider.wallet.publicKey,
                      true
                    ),
                  })
                  .remainingAccounts(
                    await taskRentRefund(
                      tuktukProgram,
                      delegationClaimBot.info.nextTask
                    )
                  )
                  .instruction()
              );
            }

            if (automationEnabled && subDao) {
              const nextAvailable = await nextAvailableTaskIds(
                taskQueue!.taskBitmap,
                1,
                false,
                taskQueue!.capacity
              )[0];
              const task = taskKey(TASK_QUEUE, nextAvailable)[0];
              if (
                delegatedPositionAcc.info &&
                delegatedPositionAcc.info.lastClaimedEpoch.toNumber() <
                  HNT_EPOCH
              ) {
                throw new Error(
                  "Must claim IOT/MOBILE delegation rewards before automating rewards claims"
                );
              }
              innerInstructions.push(
                await hplCronsProgram.methods
                  .startDelegationClaimBotV1({
                    taskId: nextAvailable,
                  })
                  .accountsPartial({
                    delegationClaimBot: delegationClaimBotK,
                    subDao: subDao.pubkey,
                    mint: position.mint,
                    hntMint: HNT_MINT,
                    positionAuthority: provider.wallet!.publicKey!,
                    positionTokenAccount: getAssociatedTokenAddressSync(
                      position.mint,
                      provider.wallet.publicKey,
                      true
                    ),
                    taskQueue: TASK_QUEUE,
                    delegatedPosition: delegatedPosKey,
                    systemProgram: SystemProgram.programId,
                    delegatorAta: getAssociatedTokenAddressSync(
                      HNT_MINT,
                      provider.wallet.publicKey
                    ),
                    task,
                    nextTask:
                      !delegationClaimBot.info ||
                      delegationClaimBot.info.nextTask.equals(PublicKey.default)
                        ? task
                        : delegationClaimBot.info?.nextTask,
                    rentRefund:
                      delegationClaimBot.info?.rentRefund ||
                      provider.wallet.publicKey,
                  })
                  .remainingAccounts(
                    delegationClaimBot.info
                      ? await taskRentRefund(
                          tuktukProgram,
                          delegationClaimBot.info.nextTask
                        )
                      : []
                  )
                  .instruction()
              );
            }
            instructions.push(innerInstructions);
          }
        }

        if (onInstructions) {
          await onInstructions(instructions);
        } else {
          await batchParallelInstructionsWithPriorityFee(
            provider,
            instructions,
            {
              onProgress: () => {},
              triesRemaining: 10,
              extraSigners: [],
              maxSignatureBatch: 10,
              signing: WALLET_SIGNED,
            }
          );
        }
        await sleep(2000);
        refetch();
      }
    }
  );

  return {
    error,
    loading: loading || loadingFees,
    rentFee,
    prepaidTxFees,
    insufficientBalance,
    delegatePositions: execute,
  };
};
