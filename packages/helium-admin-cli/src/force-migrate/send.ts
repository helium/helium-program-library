import axios from "axios";
import bs58 from "bs58";
import { Connection, PublicKey, VersionedTransaction } from "@solana/web3.js";

/**
 * Lands one migrate response. The caller routes it: a response with a Jito
 * tip goes to Jito as one atomic bundle, a single tx without one goes through
 * RPC. The response has no lastValidBlockHeight: we poll until the txs
 * confirm or their blockhash expires. Every outcome carries the signatures,
 * and a bundle outcome carries the Jito bundle id once Jito accepts it.
 */

export const DEFAULT_JITO_URL = "https://mainnet.block-engine.jito.wtf";

export type SigStatus = {
  err: unknown;
  confirmationStatus?: "processed" | "confirmed" | "finalized" | null;
} | null;

/** The chain access sending needs. Tests inject a fake. */
export type Chain = {
  /** Resolves to the bundle id Jito returns. */
  sendBundle(txs: string[]): Promise<string>;
  /** The tip accounts Jito has now. */
  tipAccounts(): Promise<string[]>;
  sendTransaction(tx: string): Promise<void>;
  signatureStatuses(sigs: string[]): Promise<SigStatus[]>;
  blockhashValid(blockhash: string): Promise<boolean>;
  lamports(key: PublicKey): Promise<number>;
};

export type SendOutcome = (
  | { kind: "landed"; signatures: string[] }
  | { kind: "failed"; signatures: string[]; index: number; error: string }
  /** The blockhash expired before the txs landed. Safe to run again. */
  | { kind: "expired"; signatures: string[] }
  /** Sent, but the status reads kept failing. The next run reads the chain. */
  | { kind: "unknown"; signatures: string[]; error: string }
  | { kind: "send-error"; signatures: string[]; message: string }
) & { bundleId?: string };

export type Route = "rpc" | "bundle";

export type SendOptions = {
  pollMs: number;
  /** Status reads that may fail in a row before the outcome is unknown. */
  maxPollErrors: number;
  /** Send again every this many polls while nothing has landed. */
  resendEvery: number;
  sleep: (ms: number) => Promise<void>;
};

export const DEFAULT_SEND_OPTIONS: SendOptions = {
  pollMs: 2_000,
  maxPollErrors: 5,
  resendEvery: 5,
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
};

const MESSAGE_MAX = 200;

/** RPC URLs carry the API key in the query string. */
export const redact = (s: string) =>
  s.replace(/api-key=[^"&\s]*/g, "api-key=REDACTED");

export const short = (e: unknown) =>
  redact(e instanceof Error ? e.message : String(e)).slice(0, MESSAGE_MAX);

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
  route: Route,
  opts: SendOptions
): Promise<SendOutcome> => {
  const signatures = txs.map((t) => bs58.encode(t.signatures[0]));
  if (txs.length === 0)
    return { kind: "send-error", signatures, message: "no transactions" };
  if (route === "rpc" && txs.length !== 1)
    return {
      kind: "send-error",
      signatures,
      message: "several transactions without a Jito tip",
    };
  const blockhash = txs[0].message.recentBlockhash;
  if (txs.some((t) => t.message.recentBlockhash !== blockhash))
    return {
      kind: "send-error",
      signatures,
      message: "transactions use different blockhashes",
    };
  const raw = txs.map((t) => Buffer.from(t.serialize()).toString("base64"));
  let bundleId: string | undefined;
  const send = async () => {
    if (route === "rpc") await chain.sendTransaction(raw[0]);
    else bundleId = await chain.sendBundle(raw);
  };
  const done = (o: SendOutcome): SendOutcome =>
    bundleId === undefined ? o : { ...o, bundleId };

  try {
    await send();
  } catch (e) {
    return { kind: "send-error", signatures, message: short(e) };
  }

  let errors = 0;
  for (let poll = 1; ; poll++) {
    await opts.sleep(opts.pollMs);
    let c: Check;
    let valid: boolean;
    try {
      c = check(await chain.signatureStatuses(signatures));
      if (c.kind === "landed") return done({ kind: "landed", signatures });
      if (c.kind === "failed") return done({ ...c, signatures });
      valid = await chain.blockhashValid(blockhash);
      if (!valid) {
        // The txs can no longer land. One last look for any that did.
        const last = check(await chain.signatureStatuses(signatures));
        if (last.kind === "landed") return done({ kind: "landed", signatures });
        if (last.kind === "failed") return done({ ...last, signatures });
        return done({ kind: "expired", signatures });
      }
      errors = 0;
    } catch (e) {
      errors += 1;
      if (errors >= opts.maxPollErrors)
        return done({ kind: "unknown", signatures, error: short(e) });
      continue;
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
    return String((r.data as { result?: unknown }).result);
  },
  tipAccounts: async () => {
    const r = await axios.post(
      `${jitoUrl}/api/v1/bundles`,
      { jsonrpc: "2.0", id: 1, method: "getTipAccounts", params: [] },
      { validateStatus: () => true, timeout: 30_000 }
    );
    const data = r.data as
      | { result?: unknown; error?: { message?: string } }
      | undefined;
    const result = data?.result;
    if (
      r.status !== 200 ||
      !Array.isArray(result) ||
      !result.every((k) => typeof k === "string")
    )
      throw new Error(
        `Jito HTTP ${r.status}: ${
          data?.error?.message ?? "no list of tip accounts"
        }`
      );
    return result;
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
