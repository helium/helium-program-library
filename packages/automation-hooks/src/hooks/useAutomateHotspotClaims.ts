import { ACCOUNT_SIZE, getAssociatedTokenAddressSync } from "@solana/spl-token";
import {
  cronJobKey,
  cronJobNameMappingKey,
  cronJobTransactionKey,
  PROGRAM_ID,
} from "@helium/cron-sdk";
import {
  useAnchorProvider,
  useSolOwnedAmount,
} from "@helium/helium-react-hooks";
import {
  entityClaimCronSpaces,
  entityCronAuthorityKey,
  init as initHplCrons,
} from "@helium/hpl-crons-sdk";
import { recipientSpace } from "@helium/lazy-distributor-sdk";
import { HNT_MINT, sendInstructionsWithPriorityFee } from "@helium/spl-utils";
import {
  customSignerKey,
  init as initTuktuk,
  nextAvailableTaskIds,
  taskKey,
} from "@helium/tuktuk-sdk";
import {
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  TransactionInstruction,
} from "@solana/web3.js";
import { useMemo } from "react";
import { useAsync, useAsyncCallback } from "react-async-hook";
import {
  cronJobFunding,
  TASK_RETURN_ACCOUNT_FUNDING_LAMPORTS,
} from "./cronJobFunding";
import { useCronJob } from "./useCronJob";
import { useTaskQueue } from "./useTaskQueue";
import { AnchorProvider } from "@anchor-lang/core";
import { TASK_QUEUE } from "../constants";
import { useAccount } from "@helium/account-fetch-cache-hooks";

type Schedule = "daily" | "weekly" | "monthly";

const getScheduleCronString = (schedule: Schedule) => {
  // Get current time and add 1 minute
  const now = new Date();
  now.setMinutes(now.getMinutes() + 1);

  // Convert to UTC
  const utcSeconds = now.getUTCSeconds();
  const utcMinutes = now.getUTCMinutes();
  const utcHours = now.getUTCHours();
  const utcDayOfMonth = now.getUTCDate();
  const utcDayOfWeek = now.getUTCDay();

  switch (schedule) {
    case "daily":
      // Run at the same hour and minute every day in UTC
      return `${utcSeconds} ${utcMinutes} ${utcHours} * * *`;
    case "weekly":
      // Run at the same hour and minute on the same day of week in UTC
      return `${utcSeconds} ${utcMinutes} ${utcHours} * * ${utcDayOfWeek + 1}`;
    case "monthly":
      // Run at the same hour and minute on the same day of month in UTC
      return `${utcSeconds} ${utcMinutes} ${utcHours} ${utcDayOfMonth} * *`;
    default:
      return `${utcSeconds} ${utcMinutes} ${utcHours} * * *`;
  }
};

export const interpretCronString = (
  cronString: string
): {
  schedule: Schedule;
  time: string;
  nextRun: Date;
} => {
  const [seconds, minutes, hours, dayOfMonth, month, dayOfWeek] =
    cronString.split(" ");

  // Create a UTC date object for the next run time
  const now = new Date();
  const nextRunUTC = new Date(
    Date.UTC(
      now.getUTCFullYear(),
      now.getUTCMonth(),
      now.getUTCDate(),
      parseInt(hours, 10),
      parseInt(minutes, 10),
      parseInt(seconds, 10)
    )
  );

  // Convert UTC to local time for display
  const nextRun = new Date(nextRunUTC);

  // Format time as HH:MM AM/PM in local time
  const timeStr = nextRun.toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  });

  // Determine schedule type
  let schedule: Schedule;
  if (dayOfMonth !== "*" && month === "*") {
    schedule = "monthly";
    // If the day has already passed this month, move to next month
    if (now.getUTCDate() > parseInt(dayOfMonth, 10)) {
      nextRunUTC.setUTCMonth(nextRunUTC.getUTCMonth() + 1);
    }
    nextRunUTC.setUTCDate(parseInt(dayOfMonth, 10));
    nextRun.setTime(nextRunUTC.getTime());
  } else if (dayOfWeek !== "*") {
    schedule = "weekly";
    // Calculate days until next occurrence
    const currentDay = now.getUTCDay();
    const targetDay = parseInt(dayOfWeek, 10);
    const daysUntil = targetDay - currentDay;
    nextRunUTC.setUTCDate(
      now.getUTCDate() + (daysUntil >= 0 ? daysUntil : 7 + daysUntil)
    );
    nextRun.setTime(nextRunUTC.getTime());
  } else {
    schedule = "daily";
    // If time has already passed today in UTC, move to tomorrow
    if (now > nextRun) {
      nextRunUTC.setUTCDate(nextRunUTC.getUTCDate() + 1);
      nextRun.setTime(nextRunUTC.getTime());
    }
  }

  return {
    schedule,
    time: timeStr,
    nextRun,
  };
};

const EST_TX_FEE = 0.000001;

// Byte sizes of the accounts automation setup pays rent for, priced at
// runtime with getMinimumBalanceForRentExemption so fees follow the cluster's
// Rent sysvar. The sizes are derived and verified in the owning SDKs.
/** RecipientV0 for the HNT lazy distributor, which has one oracle. */
const RECIPIENT_SPACE = recipientSpace(1);

export const useAutomateHotspotClaims = ({
  schedule,
  duration,
  totalHotspots,
  hotspotsNeedingRecipient = 0,
  wallet,
  provider: providerRaw,
}: {
  schedule: Schedule;
  duration: number;
  totalHotspots: number;
  hotspotsNeedingRecipient?: number;
  wallet?: PublicKey;
  provider?: AnchorProvider;
}) => {
  const providerFromHook = useAnchorProvider();
  const provider = providerRaw || providerFromHook;

  const authority = useMemo(() => {
    if (!wallet) return undefined;
    return entityCronAuthorityKey(wallet)[0];
  }, [wallet]);

  const cronJob = useMemo(() => {
    if (!authority) return undefined;
    return cronJobKey(authority, 0)[0];
  }, [authority]);

  const { amount: userSol, loading: loadingSol } = useSolOwnedAmount(wallet);

  const { info: cronJobAccount, account: cronJobSolanaAccount } =
    useCronJob(cronJob);

  const { info: taskQueue } = useTaskQueue(TASK_QUEUE);

  const pdaWallet = useMemo(() => {
    if (!wallet) return undefined;
    return customSignerKey(TASK_QUEUE, [
      Buffer.from("claim_payer"),
      wallet.toBuffer(),
    ])[0];
  }, [wallet]);
  const { amount: pdaWalletSol } = useSolOwnedAmount(pdaWallet);
  const ata = useMemo(() => {
    if (!wallet) return undefined;
    return getAssociatedTokenAddressSync(HNT_MINT, wallet, true);
  }, [wallet]);

  // A schedule change tears the cron job down and inits a new one.
  const recreatesCronJob =
    !cronJobAccount ||
    (!!cronJobAccount.schedule &&
      interpretCronString(cronJobAccount.schedule).schedule !== schedule);
  const { account } = useAccount(ata);
  const taskReturnAccount1 = useMemo(() => {
    if (!cronJob) return undefined;
    return PublicKey.findProgramAddressSync(
      [Buffer.from("task_return_account_1"), cronJob.toBuffer()],
      PROGRAM_ID
    )[0];
  }, [cronJob]);
  const { account: taskReturnAccount, loading: taskReturnLoading } =
    useAccount(taskReturnAccount1);
  const {
    result: rent,
    error: rentError,
    loading: loadingRent,
  } = useAsync(async () => {
    const connection = provider?.connection;
    if (!connection) return undefined;
    const rentOf = async (space: number) => {
      const lamports = await connection.getMinimumBalanceForRentExemption(
        space
      );
      if (!(lamports > 0)) {
        throw new Error(`rent unavailable for ${space} bytes`);
      }
      return lamports;
    };
    const [walletMin, recipient, ataRent, ...base] = await Promise.all(
      [0, RECIPIENT_SPACE, ACCOUNT_SIZE, ...entityClaimCronSpaces()].map(
        rentOf
      )
    );
    return {
      walletMin,
      recipient,
      ata: ataRent,
      baseAutomation: base.reduce((sum, lamports) => sum + lamports, 0),
      cronJob: await rentOf(cronJobSolanaAccount?.data.length ?? 0),
    };
  }, [provider?.connection, cronJobSolanaAccount?.data.length]);
  // No provider yet resolves undefined rather than pending, so missing rent
  // without an error is still loading (it clears once the provider connects).
  // The fee quotes and insufficientSol below are not final while this holds;
  // gate on `loading` as well as `insufficientSol`. `loadingRent` covers the
  // refetch when the connection changes, where `rent` still holds the old quote.
  const rentPending =
    loadingRent || (!rent && !rentError) || taskReturnLoading;
  const pdaWalletFundingNeeded = useMemo(() => {
    const minCrankReward = taskQueue?.minCrankReward?.toNumber() || 10000;
    return (
      (rent?.walletMin ?? 0) +
      (account ? 0 : rent?.ata ?? 0) +
      // Actual claim txs
      duration * 20000 * (totalHotspots || 1) +
      // Requeue transactions (5 queues per tx)
      duration * minCrankReward * Math.ceil((totalHotspots || 1) / 5)
    );
  }, [duration, totalHotspots, taskQueue, rent, account]);
  const cronFunding = useMemo(
    () =>
      cronJobFunding({
        recreatesCronJob,
        duration,
        minCrankRewardLamports: taskQueue?.minCrankReward?.toNumber() || 10000,
        existingCronJobLamports: cronJobSolanaAccount?.lamports || 0,
        baseAutomationRentLamports: rent?.baseAutomation ?? 0,
        numCronTransactions: recreatesCronJob
          ? 1
          : cronJobAccount?.nextTransactionId ?? 0,
        existingCronJobRentLamports: rent?.cronJob ?? 0,
        taskReturnAccountFundingLamports: taskReturnAccount?.owner.equals(
          PROGRAM_ID
        )
          ? 0
          : TASK_RETURN_ACCOUNT_FUNDING_LAMPORTS,
      }),
    [
      recreatesCronJob,
      duration,
      taskQueue,
      cronJobSolanaAccount,
      cronJobAccount,
      rent,
      taskReturnAccount,
    ]
  );
  const crankSolFee = cronFunding.crankSolFee;
  const pdaWalletSolFee = useMemo(() => {
    return pdaWalletFundingNeeded - Number(pdaWalletSol?.toString() || 0);
  }, [pdaWalletFundingNeeded, pdaWalletSol]);

  const { loading, error, execute } = useAsyncCallback(
    async (params: {
      onInstructions?: (
        instructions: TransactionInstruction[]
      ) => Promise<void>;
    }) => {
      if (!provider || !authority || !cronJob || !wallet) {
        throw new Error("Missing required parameters");
      }
      if (!rent) throw new Error("Rent not loaded");
      const hplCronsProgram = await initHplCrons(provider);
      const tuktukProgram = await initTuktuk(provider);

      const taskQueueAcc = await tuktukProgram.account.taskQueueV0.fetch(
        TASK_QUEUE
      );
      const nextAvailable = nextAvailableTaskIds(
        taskQueueAcc.taskBitmap,
        1,
        false,
        taskQueueAcc.capacity
      )[0];
      const [task] = taskKey(TASK_QUEUE, nextAvailable);

      const instructions: TransactionInstruction[] = [];

      // If cronJob doesn't exist or schedule changed, create/recreate it
      if (recreatesCronJob) {
        // If it exists but schedule changed, remove it first
        if (cronJobAccount) {
          const maxTxId = cronJobAccount.nextTransactionId || 0;
          const txIds = Array.from({ length: maxTxId }, (_, i) => i);

          instructions.push(
            ...(await Promise.all(
              txIds.map((txId) =>
                hplCronsProgram.methods
                  .removeEntityFromCronV0({
                    index: txId,
                  })
                  .accounts({
                    cronJob,
                    rentRefund: wallet,
                    cronJobTransaction: cronJobTransactionKey(cronJob, txId)[0],
                  })
                  .instruction()
              )
            )),
            await hplCronsProgram.methods
              .closeEntityClaimCronV0()
              .accounts({
                cronJob,
                rentRefund: wallet,
                cronJobNameMapping: cronJobNameMappingKey(
                  authority,
                  "entity_claim"
                )[0],
              })
              .instruction()
          );
        }

        // Create new cron job
        instructions.push(
          await hplCronsProgram.methods
            .initEntityClaimCronV0({
              schedule: getScheduleCronString(schedule),
            })
            .accounts({
              taskQueue: TASK_QUEUE,
              cronJob,
              task,
              cronJobNameMapping: cronJobNameMappingKey(
                authority,
                "entity_claim"
              )[0],
            })
            .instruction()
        );
      } else if (cronJobAccount?.removedFromQueue) {
        // If cron exists but was removed from queue due to insufficient SOL, requeue it
        instructions.push(
          await hplCronsProgram.methods
            .requeueEntityClaimCronV0()
            .accounts({
              taskQueue: TASK_QUEUE,
              cronJob,
              task,
              cronJobNameMapping: cronJobNameMappingKey(
                authority,
                "entity_claim"
              )[0],
              nextScheduleTask: cronJobAccount.nextScheduleTask,
            })
            .instruction()
        );
      }

      // Add SOL if needed
      if (cronFunding.transferLamports > 0) {
        instructions.push(
          SystemProgram.transfer({
            fromPubkey: wallet,
            toPubkey: cronJob,
            lamports: cronFunding.transferLamports,
          })
        );
      }

      if (pdaWalletSolFee > 0 && pdaWallet) {
        instructions.push(
          SystemProgram.transfer({
            fromPubkey: wallet,
            toPubkey: pdaWallet,
            lamports:
              pdaWalletSolFee + hotspotsNeedingRecipient * rent.recipient,
          })
        );
      }

      // Add the wallet claim to a new or re-created cron job
      if (recreatesCronJob) {
        const { instruction } = await hplCronsProgram.methods
          .addWalletToEntityCronV0({
            index: 0,
          })
          .accounts({
            wallet,
            cronJob,
            cronJobTransaction: cronJobTransactionKey(cronJob, 0)[0],
          })
          .prepare();

        instructions.push(instruction);
      }

      if (params.onInstructions) {
        await params.onInstructions(instructions);
      } else {
        await sendInstructionsWithPriorityFee(provider, instructions);
      }
    }
  );

  const {
    execute: remove,
    loading: removing,
    error: removeError,
  } = useAsyncCallback(
    async (params: {
      onInstructions?: (instructions: any) => Promise<void>;
    }) => {
      if (!provider || !cronJob || !authority || !wallet) {
        throw new Error("Missing required parameters");
      }
      const hplCronsProgram = await initHplCrons(provider);
      const maxTxId = cronJobAccount?.nextTransactionId || 0;
      const txIds = Array.from({ length: maxTxId }, (_, i) => i);

      const instructions = [
        ...(await Promise.all(
          txIds.map((txId) =>
            hplCronsProgram.methods
              .removeEntityFromCronV0({
                index: txId,
              })
              .accounts({
                cronJob,
                rentRefund: wallet,
                cronJobTransaction: cronJobTransactionKey(cronJob, txId)[0],
              })
              .instruction()
          )
        )),
        await hplCronsProgram.methods
          .closeEntityClaimCronV0()
          .accounts({
            cronJob,
            rentRefund: wallet,
            cronJobNameMapping: cronJobNameMappingKey(
              authority,
              "entity_claim"
            )[0],
          })
          .instruction(),
      ];

      if (params.onInstructions) {
        await params.onInstructions(instructions);
      } else {
        await sendInstructionsWithPriorityFee(provider, instructions);
      }
    }
  );

  const rentFee = cronFunding.rentFeeLamports / LAMPORTS_PER_SOL;

  const recipientFee =
    (hotspotsNeedingRecipient * (rent?.recipient ?? 0)) / LAMPORTS_PER_SOL;
  const totalSolNeeded =
    (crankSolFee + pdaWalletSolFee) / LAMPORTS_PER_SOL + rentFee + recipientFee;
  const userSolBalance = Number(userSol || 0) / LAMPORTS_PER_SOL;
  const minimumRequiredBalance =
    (rent?.walletMin ?? 0) / LAMPORTS_PER_SOL + EST_TX_FEE;
  const availableUserBalance =
    userSolBalance -
    minimumRequiredBalance +
    (recreatesCronJob && cronJobSolanaAccount
      ? cronJobSolanaAccount.lamports / LAMPORTS_PER_SOL
      : 0);

  return {
    loading: loading || removing || rentPending,
    error: error || removeError || rentError,
    execute,
    remove,
    hasExistingAutomation: !!cronJobAccount && !cronJobAccount.removedFromQueue,
    cron: cronJobAccount,
    currentSchedule: cronJobAccount?.schedule
      ? interpretCronString(cronJobAccount.schedule)
      : undefined,
    rentFee,
    recipientFee,
    solFee: (crankSolFee + pdaWalletSolFee) / LAMPORTS_PER_SOL,
    // A failed rent lookup must block rather than quote 0 rent.
    insufficientSol:
      !!rentError ||
      (!loadingSol && !rentPending && totalSolNeeded > availableUserBalance),
    isOutOfSol: cronJobAccount?.removedFromQueue || false,
  };
};
