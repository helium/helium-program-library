import axios from "axios";
import bs58 from "bs58";
import crypto from "crypto";
import { PublicKey, VersionedTransaction } from "@solana/web3.js";
import { HttpResponse } from "./calibrate";
import { ExpressCredentials } from "./credentials";

/**
 * Magic Express signs for a Magic wallet once we hold a Firebase ID token for
 * its owner. The chain is: service-account OAuth token, uid by email, custom
 * token, ID token, Express wallet. Tokens and response bodies never leave this
 * module: failures carry a step and a status only.
 */

const EXPRESS = "https://tee.express.magiclabs.com";
const OAUTH_TOKEN = "https://oauth2.googleapis.com/token";
const IDENTITY = "https://identitytoolkit.googleapis.com";
const IDENTITY_AUD =
  "https://identitytoolkit.googleapis.com/google.identity.identitytoolkit.v1.IdentityToolkit";
const IDENTITY_SCOPE = "https://www.googleapis.com/auth/identitytoolkit";
/** Renew the OAuth token this long before Google says it expires. */
const TOKEN_MARGIN_MS = 5 * 60_000;
/**
 * 401 or 403 at the wallet step, this many wallets in a row: the refusal is
 * about our credentials, not about one owner, so the run stops.
 */
const WALLET_REFUSALS_TO_STOP = 5;

/** POST with headers. Tests inject a fake. */
export type HeaderHttp = {
  post(
    url: string,
    body: unknown,
    headers: Record<string, string>
  ): Promise<HttpResponse>;
};

export const axiosHeaderHttp: HeaderHttp = {
  post: async (url, body, headers) => {
    const r = await axios.post(url, body, {
      headers,
      validateStatus: () => true,
      timeout: 60_000,
    });
    return { status: r.status, data: r.data };
  },
};

export type ExpressStep = "oauth" | "lookup" | "id-token" | "wallet" | "sign";

/** Opaque to callers: it holds the owner's ID token. Never log it. */
export type ExpressSession = {
  readonly address: PublicKey;
  readonly headers: Record<string, string>;
};

export type ExpressFailure =
  /** Our credentials were refused. The run must stop. */
  | { kind: "auth"; step: ExpressStep; status: number }
  | { kind: "error"; step: ExpressStep; status: number }
  | { kind: "no-user" }
  /** Express controls a different wallet than the CSV row. */
  | { kind: "wallet-mismatch" };

export type SessionResult =
  | { kind: "ok"; session: ExpressSession }
  | ExpressFailure;

export type SignFailure =
  | { kind: "auth"; step: "sign"; status: number }
  | { kind: "error"; step: "sign"; status: number }
  | { kind: "bad-signature" };

const failure = (step: ExpressStep, status: number): ExpressFailure =>
  status === 401 || status === 403
    ? { kind: "auth", step, status }
    : { kind: "error", step, status };

const b64url = (b: string | Buffer) => Buffer.from(b).toString("base64url");

/** 32-byte ed25519 public key to a key object node can verify with. */
const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");
const edKey = (pk: PublicKey) =>
  crypto.createPublicKey({
    key: Buffer.concat([ED25519_SPKI_PREFIX, pk.toBuffer()]),
    format: "der",
    type: "spki",
  });

const verifies = (msg: Uint8Array, sig: Uint8Array, signer: PublicKey) =>
  sig.length === 64 && crypto.verify(null, msg, edKey(signer), sig);

/** Express returns hex, base64 or base58. Every 64-byte reading of it. */
export const decodeSignature = (s: string): Uint8Array[] => {
  const out: Uint8Array[] = [];
  const hex = s.startsWith("0x") ? s.slice(2) : s;
  if (/^[0-9a-fA-F]{128}$/.test(hex)) out.push(Buffer.from(hex, "hex"));
  if (/^[A-Za-z0-9+/]+={0,2}$/.test(s)) out.push(Buffer.from(s, "base64"));
  try {
    out.push(bs58.decode(s));
  } catch {
    // not base58
  }
  return out.filter((b) => b.length === 64);
};

export type VetFailure =
  | "fee-payer"
  | "signers"
  | "fee-payer-signature"
  | "source-signed";

/**
 * A migrate tx we may sign: the pinned fee payer pays and has signed, and the
 * only other signer is the source wallet, not yet signed.
 */
export const vetTx = (
  tx: VersionedTransaction,
  feePayer: PublicKey,
  source: PublicKey
): VetFailure | null => {
  const required = tx.message.staticAccountKeys.slice(
    0,
    tx.message.header.numRequiredSignatures
  );
  if (!required[0]?.equals(feePayer)) return "fee-payer";
  if (required.length !== 2 || !required[1].equals(source)) return "signers";
  const msg = tx.message.serialize();
  if (!verifies(msg, tx.signatures[0], feePayer)) return "fee-payer-signature";
  if (tx.signatures[1].some((b) => b !== 0)) return "source-signed";
  return null;
};

export class ExpressClient {
  private oauth: { token: string; expiresAt: number } | null = null;
  /** 401 and 403 results in a row at the wallet step, across wallets. */
  private walletRefusals = 0;

  private readonly creds: ExpressCredentials;
  private readonly http: HeaderHttp;
  private readonly now: () => number;

  constructor(
    creds: ExpressCredentials,
    http: HeaderHttp = axiosHeaderHttp,
    now: () => number = Date.now
  ) {
    this.creds = creds;
    this.http = http;
    this.now = now;
  }

  private jwt(claims: Record<string, unknown>, aud: string): string {
    const sa = this.creds.serviceAccount;
    const iat = Math.floor(this.now() / 1000);
    const header = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
    const payload = b64url(
      JSON.stringify({
        iss: sa.clientEmail,
        sub: sa.clientEmail,
        aud,
        iat,
        exp: iat + 3600,
        ...claims,
      })
    );
    const input = `${header}.${payload}`;
    const sig = crypto
      .createSign("RSA-SHA256")
      .update(input)
      .sign(sa.privateKey);
    return `${input}.${b64url(sig)}`;
  }

  private async accessToken(): Promise<string | ExpressFailure> {
    if (this.oauth && this.now() < this.oauth.expiresAt)
      return this.oauth.token;
    const assertion = this.jwt({ scope: IDENTITY_SCOPE }, OAUTH_TOKEN);
    const r = await this.http.post(
      OAUTH_TOKEN,
      new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        assertion,
      }).toString(),
      { "Content-Type": "application/x-www-form-urlencoded" }
    );
    const d = r.data as { access_token?: string; expires_in?: number };
    if (r.status !== 200 || !d?.access_token) return failure("oauth", r.status);
    const ttlMs = (d.expires_in ?? 3600) * 1000;
    this.oauth = {
      token: d.access_token,
      expiresAt: this.now() + ttlMs - TOKEN_MARGIN_MS,
    };
    return d.access_token;
  }

  private async idToken(email: string): Promise<string | ExpressFailure> {
    const access = await this.accessToken();
    if (typeof access !== "string") return access;
    const json = { "Content-Type": "application/json" };
    const lookup = await this.http.post(
      `${IDENTITY}/v1/projects/${this.creds.serviceAccount.projectId}/accounts:lookup`,
      { email: [email] },
      { ...json, Authorization: `Bearer ${access}` }
    );
    if (lookup.status !== 200) return failure("lookup", lookup.status);
    const uid = (lookup.data as { users?: { localId?: string }[] })?.users?.[0]
      ?.localId;
    if (!uid) return { kind: "no-user" };
    const exch = await this.http.post(
      `${IDENTITY}/v1/accounts:signInWithCustomToken?key=${encodeURIComponent(
        this.creds.firebaseApiKey
      )}`,
      { token: this.jwt({ uid }, IDENTITY_AUD), returnSecureToken: true },
      json
    );
    const idToken = (exch.data as { idToken?: string })?.idToken;
    if (exch.status !== 200 || !idToken)
      return failure("id-token", exch.status);
    return idToken;
  }

  /**
   * Acts as the owner of `email`. Fails unless Express controls `expected`,
   * the wallet the CSV row names.
   */
  async session(email: string, expected: PublicKey): Promise<SessionResult> {
    const idToken = await this.idToken(email);
    if (typeof idToken !== "string") return idToken;
    const { referrer } = this.creds;
    const headers = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${idToken}`,
      "X-Magic-API-Key": this.creds.magicApiKey,
      "X-OIDC-Provider-ID": this.creds.magicProviderId,
      "X-Magic-Chain": "SOL",
      "X-Magic-Referrer": referrer,
      Referer: referrer,
      Origin: referrer,
    };
    const w = await this.http.post(`${EXPRESS}/v2/wallet`, {}, headers);
    const address = (w.data as { public_address?: string })?.public_address;
    // This call acts as one owner. A refusal here is about that owner, not
    // about our credentials, so it fails the wallet and the run goes on.
    // Refusals for many wallets in a row are about our credentials.
    const refused = w.status === 401 || w.status === 403;
    this.walletRefusals = refused ? this.walletRefusals + 1 : 0;
    if (refused && this.walletRefusals >= WALLET_REFUSALS_TO_STOP)
      return failure("wallet", w.status);
    if (w.status !== 200 || !address)
      return { kind: "error", step: "wallet", status: w.status };
    if (address !== expected.toBase58()) return { kind: "wallet-mismatch" };
    return { kind: "ok", session: { address: expected, headers } };
  }

  /**
   * Adds the owner's signature to `tx`. Vet the tx with vetTx first. The
   * signature must verify against the session's wallet, or `tx` is unchanged.
   */
  async signTx(
    session: ExpressSession,
    tx: VersionedTransaction
  ): Promise<SignFailure | null> {
    const msg = tx.message.serialize();
    const r = await this.http.post(
      `${EXPRESS}/v2/wallet/sign/message`,
      { message_base64: Buffer.from(msg).toString("base64") },
      session.headers
    );
    const raw = (r.data as { signature?: unknown })?.signature;
    if (r.status !== 200 || typeof raw !== "string") {
      return r.status === 401 || r.status === 403
        ? { kind: "auth", step: "sign", status: r.status }
        : { kind: "error", step: "sign", status: r.status };
    }
    const sig = decodeSignature(raw).find((s) =>
      verifies(msg, s, session.address)
    );
    if (!sig) return { kind: "bad-signature" };
    tx.addSignature(session.address, sig);
    return null;
  }
}
