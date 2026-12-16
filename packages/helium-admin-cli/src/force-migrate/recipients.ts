import { PROGRAM_ID as HPL_CRONS_PROGRAM_ID } from "@helium/hpl-crons-sdk";
import { PROGRAM_ID as LAZY_DISTRIBUTOR_PROGRAM_ID } from "@helium/lazy-distributor-sdk";
import { PROGRAM_ID as MINI_FANOUT_PROGRAM_ID } from "@helium/mini-fanout-sdk";
import { PROGRAM_ID as VSR_PROGRAM_ID } from "@helium/voter-stake-registry-sdk";
import { PROGRAM_ID as WELCOME_PACK_PROGRAM_ID } from "@helium/welcome-pack-sdk";
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  getAssociatedTokenAddressSync,
  NATIVE_MINT,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import { createHash } from "crypto";
import {
  AddressLookupTableAccount,
  ComputeBudgetProgram,
  PublicKey,
  SystemProgram,
  VersionedTransaction,
} from "@solana/web3.js";
import { SplitHolding, SplitShare } from "./overview";

/**
 * The recipient check of a migrate response. The run signs for the source
 * wallet, so every instruction must be one the migrate endpoint builds, and
 * each one that moves value must pay an account this file can name: the
 * destination, its token accounts, the fee payer, a Jito tip account, or a
 * mini fanout the response creates for the destination with the shares of the
 * one it closes. All else is refused: an unknown program, an unknown
 * instruction, another recipient.
 */

export type RecipientContext = {
  source: PublicKey;
  destination: PublicKey;
  /** The pinned fee payer of the endpoint. */
  feePayer: PublicKey;
  /** Every lookup table the messages name. */
  tables: AddressLookupTableAccount[];
  /** The mini fanouts of the source's hotspots, as read on chain. */
  splits: Pick<SplitHolding, "asset" | "fanout" | "shares">[];
};

export type RecipientVerdict =
  | { kind: "ok" }
  | { kind: "refused"; reason: string };

/**
 * The Jito tip accounts. The endpoint picks one for the tip of a bundle. An
 * account that is not here sends the wallet to the manual list.
 */
export const JITO_TIP_ACCOUNTS = [
  "96gYZGLnJYVFmbjzopPSU6QiEV5fGqZNyN9nmNhvrZU5",
  "HFqU5x63VTqvQss8hp11i4wVV8bD44PvwucfZ2bU7gRe",
  "Cw8CFyM9FkoMi7K7Crf6HNQqf4uEMzpKw6QNghXLvLkY",
  "ADaUMid9yfUytqMBgopwjb2DTLSokTSzL1zt6iGPaS49",
  "DfXygSm4jCyNCybVYYK6DwvWqjKee8pbDmJGcLWNDXjh",
  "ADuUkR4vqLUMWXxW9gh6D6L8pMSawimctcNZ5pGwDcEt",
  "DttWaMuVvTiduZRnguLF7jNxTgiMBZ1hyAumKUiL2KRL",
  "3AVi9Tg9Uo68tJfuvoKvqKNWKkC5wPdSSdeBnizKZ6jT",
].map((k) => new PublicKey(k));

const MEMO_PROGRAM_ID = new PublicKey(
  "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr"
);
const BUBBLEGUM_PROGRAM_ID = new PublicKey(
  "BGUMAp9Gq7iTEuizy4pqaxsTyUCBK68MDfK752saRPUY"
);

/** The lookup tables the messages name, each one time. */
export const lookupTableKeys = (txs: VersionedTransaction[]): PublicKey[] => {
  const keys = new Map<string, PublicKey>();
  for (const tx of txs)
    for (const lookup of tx.message.addressTableLookups)
      keys.set(lookup.accountKey.toBase58(), lookup.accountKey);
  return [...keys.values()];
};

/** One instruction with its lookup-table keys resolved. */
type Instruction = { program: PublicKey; keys: PublicKey[]; data: Buffer };

/** Why an instruction is refused. Without a name, it is not one we know. */
type Fault = { instruction?: string; why: string };

/** The context, and the mini fanouts the response closes. */
type FanoutContext = RecipientContext & { closedFanouts: PublicKey[] };

/** The context, and what the whole response gives: see checkRecipients. */
type Context = FanoutContext & {
  /** The mini fanouts the response creates. See newFanouts. */
  fanouts: PublicKey[];
  /** See feePayerRefunds. */
  feePayerRefunds: PublicKey[];
};

/** A rule states the context it reads, so a first pass can use it early. */
type Rule<C = Context> = (ix: Instruction, ctx: C) => Fault | null;

const isOneOf = (key: PublicKey, list: PublicKey[]) =>
  list.some((k) => k.equals(key));

const SYSTEM_TRANSFER = 2;

/**
 * Only a transfer. The tip transfer of the endpoint has the source as a third
 * key, so more keys than two are not a fault.
 */
const system: Rule = ({ keys, data }, ctx) => {
  const type = data.length >= 4 ? data.readUInt32LE(0) : null;
  if (type !== SYSTEM_TRANSFER || keys.length < 2)
    return { why: `system instruction ${type} is not allowed` };
  const instruction = "system transfer";
  const [from, to] = keys;
  if (from.equals(ctx.source))
    return to.equals(ctx.destination)
      ? null
      : {
          instruction,
          why: "the source pays an account that is not the destination",
        };
  if (from.equals(ctx.feePayer))
    return isOneOf(to, JITO_TIP_ACCOUNTS) || isOneOf(to, ctx.fanouts)
      ? null
      : {
          instruction,
          why: "the fee payer pays an account that is not a tip account or a new mini fanout",
        };
  return { instruction, why: "the sender is not the source or the fee payer" };
};

/** The token account of the destination wallet for a mint. */
const destinationAta = (mint: PublicKey, ctx: RecipientContext) =>
  getAssociatedTokenAddressSync(mint, ctx.destination, true);

const NOT_DESTINATION_ATA =
  "the recipient is not the destination's token account for the mint";
const NOT_DESTINATION_OWNER = "the owner is not the destination";
const NOT_FEE_PAYER = "the payer is not the fee payer";

const TOKEN_CLOSE_ACCOUNT = 9;
const TOKEN_TRANSFER_CHECKED = 12;

/** Only transferChecked, which names the mint, and closeAccount. */
const token: Rule = ({ keys, data }, ctx) => {
  if (data[0] === TOKEN_TRANSFER_CHECKED && keys.length >= 4) {
    const [, mint, to] = keys;
    return to.equals(destinationAta(mint, ctx))
      ? null
      : { instruction: "token transferChecked", why: NOT_DESTINATION_ATA };
  }
  if (data[0] === TOKEN_CLOSE_ACCOUNT && keys.length >= 3) {
    const instruction = "token closeAccount";
    const [account, to] = keys;
    if (to.equals(ctx.destination)) return null;
    if (!to.equals(ctx.feePayer))
      return {
        instruction,
        why: "the rent goes to an account that is not the destination or the fee payer",
      };
    return isOneOf(account, ctx.feePayerRefunds)
      ? null
      : {
          instruction,
          why: "the rent goes to the fee payer for an account that must refund the destination",
        };
  }
  return { why: `token instruction ${data[0]} is not allowed` };
};

/**
 * Only create and createIdempotent. Create can have no data. Keys: 0 payer,
 * 1 token account, 2 owner, 3 mint.
 */
const associatedToken: Rule<RecipientContext> = ({ keys, data }, ctx) => {
  const type = data[0] ?? 0;
  if (type > 1 || keys.length < 4)
    return { why: `associated token instruction ${type} is not allowed` };
  const instruction = "associated token create";
  const [payer, , owner] = keys;
  if (!owner.equals(ctx.destination))
    return { instruction, why: NOT_DESTINATION_OWNER };
  if (!payer.equals(ctx.feePayer)) return { instruction, why: NOT_FEE_PAYER };
  return null;
};

const allowed: Rule = () => null;

/** The 8-byte Anchor discriminator of an instruction, as hex. */
const discriminator = (name: string) =>
  createHash("sha256")
    .update(`global:${name}`)
    .digest()
    .subarray(0, 8)
    .toString("hex");

const discriminatorOf = (data: Buffer) => data.subarray(0, 8).toString("hex");

/** Why a known instruction is refused, or null. */
type AccountCheck<C> = (
  keys: PublicKey[],
  ctx: C,
  data: Buffer
) => string | null;

/** An Anchor instruction we take: the accounts the check reads, and the check. */
type Known<C = Context> = { accounts: number; check: AccountCheck<C> };

/** The named instruction of the program, with the accounts its check reads. */
const isKnown = (
  ix: Instruction,
  program: PublicKey,
  name: string,
  known: { accounts: number }
) =>
  ix.program.equals(program) &&
  discriminatorOf(ix.data) === discriminator(name) &&
  ix.keys.length >= known.accounts;

/** A rule that takes only the named instructions of an Anchor program. */
const anchorProgram = (label: string, known: Record<string, Known>): Rule => {
  const byDiscriminator = new Map(
    Object.entries(known).map(([name, k]) => [
      discriminator(name),
      { name, ...k },
    ])
  );
  return ({ keys, data }, ctx) => {
    const tag = discriminatorOf(data);
    const k = byDiscriminator.get(tag);
    if (!k || keys.length < k.accounts)
      return { why: `${label} instruction ${tag} is not allowed` };
    const why = k.check(keys, ctx, data);
    return why ? { instruction: `${label} ${k.name}`, why } : null;
  };
};

const TRANSFER_POSITION = "transfer_position_v0";

// Accounts: 0 payer, 2 mint, 4 to_token_account, 6 to.
const transferPosition: Known<RecipientContext> = {
  accounts: 7,
  check: (keys, ctx) =>
    !keys[0].equals(ctx.feePayer)
      ? NOT_FEE_PAYER
      : !keys[6].equals(ctx.destination)
        ? "the new owner is not the destination"
        : !keys[4].equals(destinationAta(keys[2], ctx))
          ? NOT_DESTINATION_ATA
          : null,
};

// Accounts: 3 new_leaf_owner.
const bubblegumTransfer: Known = {
  accounts: 4,
  check: (keys, ctx) =>
    keys[3].equals(ctx.destination)
      ? null
      : "the new leaf owner is not the destination",
};

// Accounts: 1 leaf_owner, 3 new_leaf_delegate. The endpoint clears another
// key's delegation before it resets the rewards destination.
const bubblegumDelegate: Known = {
  accounts: 4,
  check: (keys, ctx) =>
    !keys[1].equals(ctx.source)
      ? "the leaf owner is not the source"
      : !keys[3].equals(ctx.source)
        ? "the new leaf delegate is not the source"
        : null,
};

// Accounts: 2 destination. The default key sends rewards to the hotspot owner.
const updateCompressionDestination: Known = {
  accounts: 3,
  check: (keys, ctx) =>
    keys[2].equals(PublicKey.default) || isOneOf(keys[2], ctx.fanouts)
      ? null
      : "the rewards destination is not the default or a new mini fanout",
};

const NOT_DESTINATION_REFUND = "the rent refund is not the destination";

// The program does not bind rent_refund in the two cron instructions: this
// check is the only guard. Accounts: 0 rent_refund.
const removeEntityFromCron: Known = {
  accounts: 1,
  check: (keys, ctx) =>
    keys[0].equals(ctx.destination) ? null : NOT_DESTINATION_REFUND,
};

// Accounts: 0 payer, 1 rent_refund.
const closeEntityClaimCron: Known = {
  accounts: 2,
  check: (keys, ctx) =>
    !keys[0].equals(ctx.feePayer)
      ? NOT_FEE_PAYER
      : keys[1].equals(ctx.destination)
        ? null
        : NOT_DESTINATION_REFUND,
};

const INITIALIZE_MINI_FANOUT = "initialize_mini_fanout_v0";
const CLOSE_MINI_FANOUT = "close_mini_fanout_v0";

/**
 * The Borsh arguments of initialize_mini_fanout_v0 that the check reads. The
 * data, after the discriminator: schedule (string), shares (a list of a
 * wallet and an enum: 0 Share { amount: u32 }, 1 Fixed { amount: u64 }), seed
 * (bytes), pre_task. The pre task is not read. Null when the data is short or
 * has an unknown share kind.
 */
const decodeFanoutArgs = (
  data: Buffer
): { shares: SplitShare[]; seed: Buffer } | null => {
  let at = 8;
  const take = (length: number) => {
    if (at + length > data.length) throw new RangeError("short data");
    at += length;
    return data.subarray(at - length, at);
  };
  const bytes = () => take(take(4).readUInt32LE(0));
  try {
    bytes();
    const count = take(4).readUInt32LE(0);
    const shares: SplitShare[] = [];
    for (let i = 0; i < count; i++) {
      const wallet = new PublicKey(take(32)).toBase58();
      const kind = take(1)[0];
      if (kind > 1) return null;
      shares.push(
        kind === 0
          ? { wallet, kind: "share", amount: `${take(4).readUInt32LE(0)}` }
          : { wallet, kind: "fixed", amount: `${take(8).readBigUInt64LE(0)}` }
      );
    }
    return { shares, seed: bytes() };
  } catch {
    return null;
  }
};

/**
 * The new fanout must pay who the closed fanout paid, with the destination in
 * the place of the source. The endpoint seeds the new fanout with the hotspot,
 * so the seed names the split it replaces.
 */
const sharesFault = (data: Buffer, ctx: FanoutContext): string | null => {
  const args = decodeFanoutArgs(data);
  if (!args) return "the arguments do not decode";
  const hotspot =
    args.seed.length === 32 ? new PublicKey(args.seed).toBase58() : null;
  const old = ctx.splits.find((s) => s.asset === hotspot);
  if (!old || !isOneOf(new PublicKey(old.fanout), ctx.closedFanouts))
    return "the mini fanout it replaces is not one this response closes";
  const source = ctx.source.toBase58();
  const same =
    args.shares.length === old.shares.length &&
    old.shares.every((want, i) => {
      const got = args.shares[i];
      return (
        got.wallet ===
          (want.wallet === source ? ctx.destination.toBase58() : want.wallet) &&
        got.kind === want.kind &&
        got.amount === want.amount
      );
    });
  return same
    ? null
    : "the shares are not the shares of the closed mini fanout, with the destination for the source";
};

// Accounts: 0 payer, 1 owner, 3 mini_fanout, 5 rent_refund.
const initializeMiniFanout: Known<FanoutContext> = {
  accounts: 6,
  check: (keys, ctx, data) =>
    !keys[0].equals(ctx.feePayer)
      ? NOT_FEE_PAYER
      : !keys[1].equals(ctx.destination)
        ? NOT_DESTINATION_OWNER
        : !isOneOf(keys[5], [ctx.feePayer, ctx.destination])
          ? "the rent refund is not the fee payer or the destination"
          : sharesFault(data, ctx),
};

// Accounts: 0 payer, 1 mini_fanout.
const scheduleTask: Known = {
  accounts: 2,
  check: (keys, ctx) =>
    !keys[0].equals(ctx.feePayer)
      ? NOT_FEE_PAYER
      : isOneOf(keys[1], ctx.fanouts)
        ? null
        : "the mini fanout is not one this response creates",
};

// No recipient to check here: the programs bind them. close_mini_fanout_v0
// pays the fanout rent to the rent_refund the fanout stores and its tokens to
// the owner's token account. Its task_rent_refund and the pre-task refund in
// the remaining accounts cannot be read offline: tuktuk binds each to the
// rent_refund its task stores, and the amount is the rent of a queued task,
// not value of the source. close_welcome_pack_v0 pays the rent to the
// rent_refund the pack stores and returns the hotspot to the owner.
const boundOnChain: Known = { accounts: 0, check: () => null };

const RULES: [PublicKey, Rule][] = [
  [ComputeBudgetProgram.programId, allowed],
  [MEMO_PROGRAM_ID, allowed],
  [SystemProgram.programId, system],
  [TOKEN_PROGRAM_ID, token],
  [ASSOCIATED_TOKEN_PROGRAM_ID, associatedToken],
  [
    VSR_PROGRAM_ID,
    anchorProgram("voter-stake-registry", {
      [TRANSFER_POSITION]: transferPosition,
    }),
  ],
  [
    BUBBLEGUM_PROGRAM_ID,
    anchorProgram("bubblegum", {
      transfer: bubblegumTransfer,
      delegate: bubblegumDelegate,
    }),
  ],
  [
    LAZY_DISTRIBUTOR_PROGRAM_ID,
    anchorProgram("lazy-distributor", {
      update_compression_destination_v0: updateCompressionDestination,
    }),
  ],
  [
    HPL_CRONS_PROGRAM_ID,
    anchorProgram("hpl-crons", {
      remove_entity_from_cron_v0: removeEntityFromCron,
      close_entity_claim_cron_v0: closeEntityClaimCron,
    }),
  ],
  [
    MINI_FANOUT_PROGRAM_ID,
    anchorProgram("mini-fanout", {
      [INITIALIZE_MINI_FANOUT]: initializeMiniFanout,
      schedule_task_v0: scheduleTask,
      [CLOSE_MINI_FANOUT]: boundOnChain,
    }),
  ],
  [
    WELCOME_PACK_PROGRAM_ID,
    anchorProgram("welcome-pack", { close_welcome_pack_v0: boundOnChain }),
  ],
];

/** The instructions of a message, or null when a key does not resolve. */
const instructionsOf = (
  tx: VersionedTransaction,
  tables: AddressLookupTableAccount[]
): Instruction[] | null => {
  try {
    const keys = tx.message.getAccountKeys({
      addressLookupTableAccounts: tables,
    });
    return tx.message.compiledInstructions.map((c) => {
      const all = [c.programIdIndex, ...c.accountKeyIndexes].map((i) => {
        const key = keys.get(i);
        if (!key) throw new Error("no key");
        return key;
      });
      return { program: all[0], keys: all.slice(1), data: Buffer.from(c.data) };
    });
  } catch {
    return null;
  }
};

/** The mini fanouts the response closes. Accounts: 1 mini_fanout. */
const closedFanouts = (all: Instruction[]): PublicKey[] =>
  all
    .filter((ix) =>
      isKnown(ix, MINI_FANOUT_PROGRAM_ID, CLOSE_MINI_FANOUT, { accounts: 2 })
    )
    .map((ix) => ix.keys[1]);

/**
 * The mini fanouts the response creates for the destination with the fee
 * payer's SOL. The fee payer can fund one, a task can be scheduled on one,
 * and a hotspot can send its rewards to one.
 */
const newFanouts = (all: Instruction[], ctx: FanoutContext): PublicKey[] =>
  all
    .filter(
      (ix) =>
        isKnown(
          ix,
          MINI_FANOUT_PROGRAM_ID,
          INITIALIZE_MINI_FANOUT,
          initializeMiniFanout
        ) && initializeMiniFanout.check(ix.keys, ctx, ix.data) === null
    )
    .map((ix) => ix.keys[3]);

/**
 * The source token accounts whose rent can go to the fee payer: the fee payer
 * pays in the response for the destination's token account of the same mint,
 * in a create or in a position transfer. This is the refund the endpoint
 * builds. A wrapped SOL account is never one: its close pays out the SOL it
 * holds, and the endpoint moves that SOL to the destination without a close.
 */
const feePayerRefunds = (
  all: Instruction[],
  ctx: RecipientContext
): PublicKey[] =>
  all
    .flatMap((ix) =>
      ix.program.equals(ASSOCIATED_TOKEN_PROGRAM_ID) &&
      associatedToken(ix, ctx) === null
        ? [ix.keys[3]]
        : isKnown(ix, VSR_PROGRAM_ID, TRANSFER_POSITION, transferPosition) &&
            transferPosition.check(ix.keys, ctx, ix.data) === null
          ? [ix.keys[2]]
          : []
    )
    .filter((mint) => !mint.equals(NATIVE_MINT))
    .map((mint) => getAssociatedTokenAddressSync(mint, ctx.source, true));

const refused = (reason: string): RecipientVerdict => ({
  kind: "refused",
  reason,
});

/**
 * Checks every instruction of a migrate response. Takes the whole response:
 * a mini fanout that one transaction creates is a recipient in the next.
 */
export const checkRecipients = (
  txs: VersionedTransaction[],
  context: RecipientContext
): RecipientVerdict => {
  const resolved: Instruction[][] = [];
  for (const [t, tx] of txs.entries()) {
    const instructions = instructionsOf(tx, context.tables);
    if (!instructions)
      return refused(`tx ${t + 1}: lookup tables do not resolve`);
    resolved.push(instructions);
  }
  const all = resolved.flat();
  const closing = { ...context, closedFanouts: closedFanouts(all) };
  const ctx: Context = {
    ...closing,
    fanouts: newFanouts(all, closing),
    feePayerRefunds: feePayerRefunds(all, context),
  };
  for (const [t, instructions] of resolved.entries()) {
    for (const [i, ix] of instructions.entries()) {
      const at = `tx ${t + 1} ix ${i + 1}`;
      const rule = RULES.find(([program]) => program.equals(ix.program))?.[1];
      if (!rule)
        return refused(
          `${at}: program ${ix.program.toBase58()} is not allowed`
        );
      const fault = rule(ix, ctx);
      if (fault)
        return refused(
          `${at}${fault.instruction ? ` ${fault.instruction}` : ""}: ${
            fault.why
          }`
        );
    }
  }
  return { kind: "ok" };
};
