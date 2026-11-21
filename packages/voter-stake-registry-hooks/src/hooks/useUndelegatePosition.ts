import {
  PROGRAM_ID,
  delegatedPositionKey,
  init,
} from "@helium/helium-sub-daos-sdk";
import {
  Status,
  batchSequentialParallelInstructions,
  WALLET_SIGNED,
} from "@helium/spl-utils";
import { PublicKey, TransactionInstruction } from "@solana/web3.js";
import { useAsyncCallback } from "react-async-hook";
import { MAX_TRANSACTIONS_PER_SIGNATURE_BATCH } from "../constants";
import { useHeliumVsrState } from "../contexts/heliumVsrContext";
import { PositionWithMeta } from "../sdk/types";
import {
  SkippedEpoch,
  throwForSkippedEpoch,
  toClaimToEpoch,
} from "../utils/claimWindow";
import { formPositionClaims } from "../utils/formPositionClaims";
import { fetchRegistrarUnixNow } from "../utils/registrarClock";
import { fetchBackwardsCompatibleIdl } from "@helium/spl-utils";
import { TASK_QUEUE, useDelegationClaimBot } from "@helium/automation-hooks";
import { useMemo } from "react";
import { delegationClaimBotKey } from "@helium/hpl-crons-sdk";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { init as initHplCrons, taskRentRefund } from "@helium/hpl-crons-sdk";
import { init as initTuktuk } from "@helium/tuktuk-sdk";
import {
  init as initVsr,
  PROGRAM_ID as VSR_PROGRAM_ID,
} from "@helium/voter-stake-registry-sdk";

export const useUndelegatePosition = ({
  position,
}: {
  position: PositionWithMeta;
}) => {
  const { provider, unixNow } = useHeliumVsrState();
  const delegatedPosKey = useMemo(
    () => delegatedPositionKey(position.pubkey)[0],
    [position.pubkey]
  );
  const delegationClaimBotK = useMemo(
    () => delegationClaimBotKey(TASK_QUEUE, delegatedPosKey)[0],
    [delegatedPosKey]
  );
  const { info: delegationClaimBot } =
    useDelegationClaimBot(delegationClaimBotK);
  const { error, loading, execute } = useAsyncCallback(
    async ({
      programId = PROGRAM_ID,
      onInstructions,
      onProgress,
      maxSignatureBatch = MAX_TRANSACTIONS_PER_SIGNATURE_BATCH,
    }: {
      programId?: PublicKey;
      // Instead of sending the transaction, let the caller decide
      onInstructions?: (
        instructions: TransactionInstruction[]
      ) => Promise<void>;
      onProgress?: (status: Status) => void;
      maxSignatureBatch?: number;
    }) => {
      const isInvalid = !unixNow || !provider || !position.isDelegated;
      const idl = await fetchBackwardsCompatibleIdl(programId, provider as any);
      const hsdProgram = await init(provider as any, programId, idl);
      const hplCronsProgram = await initHplCrons(provider as any);
      if (loading) return;

      if (isInvalid || !hsdProgram) {
        throw new Error("Unable to Undelegate Position, Invalid params");
      } else {
        const instructions: TransactionInstruction[][] = [];
        const delegatedPosKey = delegatedPositionKey(position.pubkey)[0];
        const delegatedPosAcc =
          await hsdProgram.account.delegatedPositionV0.fetch(delegatedPosKey);

        // close_delegation_v0 fails while an epoch it requires cannot be claimed.
        const skippedEpochs: SkippedEpoch[] = [];
        instructions.push(
          ...(await formPositionClaims({
            provider,
            positions: [position],
            hsdProgramId: programId,
            onSkippedEpochs: (_position, skipped) => {
              skippedEpochs.push(...skipped);
            },
          }))
        );
        // Read the clock after formPositionClaims reads it. The bound only
        // rises as the clock moves forward, so the later read is the safe one.
        const unixNow = await fetchRegistrarUnixNow({
          rpcEndpoint: provider.connection.rpcEndpoint,
          vsrProgram: await initVsr(provider as any, VSR_PROGRAM_ID),
          registrar: position.registrar,
        });
        const bound = toClaimToEpoch(
          unixNow,
          position.lockup.endTs.toNumber(),
          Object.keys(position.lockup.kind)[0] === "cliff",
          delegatedPosAcc.expirationTs.toNumber()
        );
        const blockingSkips = skippedEpochs.filter(
          ({ epoch }) => epoch <= bound
        );
        if (blockingSkips.length > 0) {
          throwForSkippedEpoch(blockingSkips[0]);
        }

        instructions.push([
          ...(delegationClaimBot
            ? [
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
                      await initTuktuk(provider as any),
                      delegationClaimBot.nextTask
                    )
                  )
                  .instruction(),
              ]
            : []),
          await hsdProgram.methods
            .closeDelegationV0()
            .accountsPartial({
              position: position.pubkey,
              subDao: delegatedPosAcc.subDao,
            })
            .instruction(),
        ]);

        if (onInstructions) {
          for (const ixs of instructions) {
            await onInstructions(ixs);
          }
        } else {
          await batchSequentialParallelInstructions({
            provider,
            instructions,
            onProgress,
            triesRemaining: 10,
            extraSigners: [],
            maxSignatureBatch,
            signing: WALLET_SIGNED,
          });
        }
      }
    }
  );

  return {
    error,
    loading,
    undelegatePosition: execute,
  };
};
