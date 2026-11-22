import { PublicKey } from "@solana/web3.js";

type PreTask = {
  remoteV0?: { url: string; signer: PublicKey } | null;
  compiledV0?: unknown;
} | null;

/**
 * The pre-task a migrated fanout keeps: the old fanout's pre-task only when it
 * is the remote oracle pre-task for this asset, with the oracle's URL and
 * signer. Any other pre-task becomes none.
 */
export const carriedPreTask = <T extends PreTask>({
  preTask,
  url,
  signer,
}: {
  preTask: T;
  url: string;
  signer: PublicKey;
}): T | null =>
  preTask?.remoteV0?.url === url && preTask.remoteV0.signer.equals(signer)
    ? preTask
    : null;
