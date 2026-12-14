import axios from "axios";
import bs58 from "bs58";
import { Connection, PublicKey, VersionedTransaction } from "@solana/web3.js";

/**
 * Lands one migrate response. The endpoint adds a Jito tip only when it
 * returns more than one tx, so one tx goes through RPC and several go to Jito
 * as one atomic bundle. The response has no lastValidBlockHeight: we poll
 * until the txs confirm or their blockhash expires.
 */

export const DEFAULT_JITO_URL = "https://mainnet.block-engine.jito.wtf";

export type SigStatus = {
  err: unknown;
  confirmationStatus?: "processed" | "confirmed" | "finalized" | null;
} | null;

/** The chain access sending needs. Tests inject a fake. */
export type Chain = {
  sendBundle(txs: string[]): Promise<void>;
  sendTransaction(tx: string): Promise<void>;
  signatureStatuses(sigs: string[]): Promise<SigStatus[]>;
  blockhashValid(blockhash: string): Promise<boolean>;
  lamports(key: PublicKey): Promise<number>;
};

export type SendOutcome =
  | { kind: "landed"; signatures: string[] }
  | { kind: "failed"; signatures: string[]; index: number; error: string }
  /** The blockhash expired before the txs landed. Safe to run again. */
  | { kind: "expired"; signatures: string[] }
  | { kind: "send-error"; message: string };

export type SendOptions = {
  pollMs: number;
  /** Send again every this many polls while nothing has landed. */
  resendEvery: number;
  sleep: (ms: number) => Promise<void>;
};

export const DEFAULT_SEND_OPTIONS: SendOptions = {
  pollMs: 2_000,
  resendEvery: 5,
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
};

const MESSAGE_MAX = 200;

const short = (e: unknown) =>
  (e instanceof Error ? e.message : String(e)).slice(0, MESSAGE_MAX);

const confirmed = (s: SigStatus) =>
  s?.confirmationStatus === "confirmed" ||
  s?.confirmationStatus === "finalized";

type Check =
  | { kind: "landed" }
  | { kind: "failed"; index: number; error: string }
  | { kind: "pending"; anyLanded: boolean };

const check = (statuses: SigStatus[]): Check => {
  const index = statuses.findIndex((s) => s?.err);
  if (index >= 0)
    return {
      kind: "failed",
      index,
      error: JSON.stringify(statuses[index]!.err).slice(0, MESSAGE_MAX),
    };
  if (statuses.every(confirmed)) return { kind: "landed" };
  return { kind: "pending", anyLanded: statuses.some((s) => s !== null) };
};

export const sendAndConfirm = async (
  chain: Chain,
  txs: VersionedTransaction[],
  opts: SendOptions = DEFAULT_SEND_OPTIONS
): Promise<SendOutcome> => {
  const blockhash = txs[0].message.recentBlockhash;
  if (txs.some((t) => t.message.recentBlockhash !== blockhash))
    return {
      kind: "send-error",
      message: "transactions use different blockhashes",
    };
  const raw = txs.map((t) => Buffer.from(t.serialize()).toString("base64"));
  const signatures = txs.map((t) => bs58.encode(t.signatures[0]));
  const send = () =>
    raw.length === 1 ? chain.sendTransaction(raw[0]) : chain.sendBundle(raw);

  try {
    await send();
  } catch (e) {
    return { kind: "send-error", message: short(e) };
  }

  for (let poll = 1; ; poll++) {
    await opts.sleep(opts.pollMs);
    const c = check(await chain.signatureStatuses(signatures));
    if (c.kind === "landed") return { kind: "landed", signatures };
    if (c.kind === "failed") return { ...c, signatures };
    if (!(await chain.blockhashValid(blockhash))) {
      // The txs can no longer land. One last look for any that did.
      const last = check(await chain.signatureStatuses(signatures));
      if (last.kind === "landed") return { kind: "landed", signatures };
      if (last.kind === "failed") return { ...last, signatures };
      return { kind: "expired", signatures };
    }
    if (!c.anyLanded && poll % opts.resendEvery === 0) {
      // Same signatures: a resend cannot land twice.
      await send().catch(() => undefined);
    }
  }
};

/** True when the fee payer holds at least `floorLamports`. */
export const feePayerFunded = async (
  chain: Chain,
  feePayer: PublicKey,
  floorLamports: number
): Promise<boolean> => (await chain.lamports(feePayer)) >= floorLamports;

/** Chain over a Solana RPC connection and the Jito block engine. */
export const rpcChain = (
  connection: Connection,
  jitoUrl: string = DEFAULT_JITO_URL
): Chain => ({
  sendBundle: async (txs) => {
    const r = await axios.post(
      `${jitoUrl}/api/v1/bundles`,
      {
        jsonrpc: "2.0",
        id: 1,
        method: "sendBundle",
        params: [txs, { encoding: "base64" }],
      },
      { validateStatus: () => true, timeout: 30_000 }
    );
    const error = (r.data as { error?: { message?: string } })?.error;
    if (r.status !== 200 || error)
      throw new Error(`Jito HTTP ${r.status}: ${error?.message ?? ""}`);
  },
  sendTransaction: async (tx) => {
    await connection.sendRawTransaction(Buffer.from(tx, "base64"), {
      skipPreflight: false,
      maxRetries: 0,
    });
  },
  signatureStatuses: async (sigs) =>
    (await connection.getSignatureStatuses(sigs)).value as SigStatus[],
  blockhashValid: async (blockhash) =>
    (await connection.isBlockhashValid(blockhash, { commitment: "confirmed" }))
      .value,
  lamports: (key) => connection.getBalance(key, "confirmed"),
});
