import { BASE_TX_FEE_LAMPORTS } from "@/lib/utils/balance-validation";
import { shouldUseJitoBundle } from "@/lib/utils/jito-bundle";
import { PublicKey, TransactionInstruction } from "@solana/web3.js";
import BN from "bn.js";

/**
 * What a create request for a mini-fanout contract has left to do:
 * - `create`: nothing is on chain yet.
 * - `resume`: the fanout is on chain, but the hotspot's rewards do not go to
 *   it. The first transaction of an earlier create landed and the second did
 *   not.
 * - `exists`: the fanout is on chain and the hotspot's rewards go to it.
 */
export type MiniFanoutCreatePath = "create" | "resume" | "exists";

export const miniFanoutCreatePath = ({
  miniFanout,
  fanoutExists,
  destination,
}: {
  miniFanout: PublicKey;
  fanoutExists: boolean;
  /** The recipient's destination; undefined when the hotspot has no recipient. */
  destination: PublicKey | undefined;
}): MiniFanoutCreatePath => {
  if (!fanoutExists) return "create";
  return destination?.equals(miniFanout) ? "exists" : "resume";
};

type MiniFanoutShare =
  | { share: { amount: number } }
  | { fixed: { amount: BN } };

/** The fanout fields a create request sets. */
export type MiniFanoutConfig = {
  owner: PublicKey;
  schedule: string;
  shares: { wallet: PublicKey; share: MiniFanoutShare }[];
};

const sharesEqual = (a: MiniFanoutShare, b: MiniFanoutShare): boolean =>
  "fixed" in a
    ? "fixed" in b && a.fixed.amount.eq(b.fixed.amount)
    : "share" in b && a.share.amount === b.share.amount;

/**
 * Whether the fanout on chain is the one the request would create. A resume
 * may only send rewards to a fanout the request describes. The create path
 * stores the shares in request order, so they compare in order.
 */
export const miniFanoutMatchesRequest = (
  onChain: MiniFanoutConfig,
  request: MiniFanoutConfig
): boolean =>
  onChain.owner.equals(request.owner) &&
  onChain.schedule === request.schedule &&
  onChain.shares.length === request.shares.length &&
  onChain.shares.every(
    (s, i) =>
      s.wallet.equals(request.shares[i].wallet) &&
      sharesEqual(s.share, request.shares[i].share)
  );

type DestinationSetup = {
  /** Absent when the hotspot already has a recipient. */
  recipientInit: TransactionInstruction | undefined;
  setDestination: TransactionInstruction;
};

type FanoutSetup = {
  initFanout: TransactionInstruction;
  fundFanout: TransactionInstruction;
  scheduleTask: TransactionInstruction;
};

/**
 * The instructions of each transaction, in the order to send them. One
 * transaction cannot hold both the fanout setup and the merkle proofs.
 */
export const miniFanoutCreateTransactions = (
  instructions: DestinationSetup &
    (({ path: "create" } & FanoutSetup) | { path: "resume" })
): TransactionInstruction[][] => {
  const { recipientInit, setDestination } = instructions;
  const destinationTx = recipientInit
    ? [recipientInit, setDestination]
    : [setDestination];
  switch (instructions.path) {
    case "create":
      return [
        [
          instructions.initFanout,
          instructions.fundFanout,
          instructions.scheduleTask,
        ],
        destinationTx,
      ];
    case "resume":
      return [destinationTx];
  }
};

/** A path that returns transactions. */
type MiniFanoutBuildPath = Exclude<MiniFanoutCreatePath, "exists">;

const MINI_FANOUT_CREATE_TX_COUNT = {
  create: 2,
  resume: 1,
} as const satisfies Record<MiniFanoutBuildPath, number>;

/**
 * The fee budget for the transactions a path returns, for the balance checks
 * that run before a transaction exists. On a Jito cluster, more than one
 * transaction goes out as a bundle, which adds a tip transaction and its tip.
 */
export const miniFanoutCreateFeeBudgetLamports = ({
  path,
  cluster,
  jitoTipLamports,
}: {
  path: MiniFanoutBuildPath;
  cluster: string;
  jitoTipLamports: number;
}): number => {
  const txCount = MINI_FANOUT_CREATE_TX_COUNT[path];
  return shouldUseJitoBundle(txCount, cluster)
    ? BASE_TX_FEE_LAMPORTS * (txCount + 1) + jitoTipLamports
    : BASE_TX_FEE_LAMPORTS * txCount;
};
