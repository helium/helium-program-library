import { getCluster } from "@/lib/solana";
import {
  HNT_REWARDS_ORACLE_URL,
  HNT_REWARDS_ORACLE_URL_DEVNET,
} from "@helium/hpl-crons-sdk";
import { PublicKey } from "@solana/web3.js";

export const TASK_QUEUE_ID = new PublicKey(
  process.env.HPL_CRONS_TASK_QUEUE ||
    "H39gEszvsi6AT4rYBiJTuZHJSF5hMHy6CKGTd7wzhsg7",
);

/** Remote pre-task URL a mini fanout queues; its length sizes the fanout and its pre task. */
export const preTaskUrl = (assetId: string) =>
  `${
    getCluster() === "devnet"
      ? HNT_REWARDS_ORACLE_URL_DEVNET
      : HNT_REWARDS_ORACLE_URL
  }/v1/tuktuk/asset/${assetId}`;
