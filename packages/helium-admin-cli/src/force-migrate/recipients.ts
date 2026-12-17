import {
  PROGRAM_ID as HPL_CRONS_PROGRAM_ID,
  TASK_QUEUE_ID,
} from "@helium/hpl-crons-sdk";
import {
  PROGRAM_ID as LAZY_DISTRIBUTOR_PROGRAM_ID,
  recipientKey,
} from "@helium/lazy-distributor-sdk";
import { PROGRAM_ID as MINI_FANOUT_PROGRAM_ID } from "@helium/mini-fanout-sdk";
import { HNT_MINT } from "@helium/spl-utils";
import { PROGRAM_ID as VSR_PROGRAM_ID } from "@helium/voter-stake-registry-sdk";
import { PROGRAM_ID as WELCOME_PACK_PROGRAM_ID } from "@helium/welcome-pack-sdk";
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  getAssociatedTokenAddressSync,
  NATIVE_MINT,
  NATIVE_MINT_2022,
  TOKEN_2022_PROGRAM_ID,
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
import { ORACLE_SIGNER } from "../create-common-lut";
import {
  HNT_LAZY_DISTRIBUTOR,
  preTaskUrl,
  RewardDestination,
  SplitHolding,
  SplitShare,
} from "./overview";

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
  splits: Pick<
    SplitHolding,
    "asset" | "fanout" | "shares" | "schedule" | "preTaskUrl" | "preTaskSigner"
  >[];
  /**
   * The mints whose token account of the destination was there before the
   * response. The destination paid that rent: the fee payer has no refund.
   */
  destinationMints: string[];
  /**
   * Where the source's hotspots send their HNT rewards, as read on chain. It
   * has only the hotspots with a destination that is not the default and not
   * a mini fanout.
   */
  rewardDestinations: Pick<RewardDestination, "asset" | "destination">[];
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
const MPL_CORE_PROGRAM_ID = new PublicKey(
  "CoREENxT6tW1HoK8ypY1SxRMZTcVPm7R94rH4PZNhX7d"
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
  fanouts: NewFanout[];
  /** See feePayerRefunds. */
  feePayerRefunds: PublicKey[];
  /** See delegatedLeaves. */
  delegatedLeaves: string[];
};

/** A mini fanout the response creates, and the recipient of its hotspot. */
type NewFanout = { key: PublicKey; recipient: PublicKey };

/** A rule states the context it reads, so a first pass can use it early. */
type Rule<C = Context> = (ix: Instruction, ctx: C) => Fault | null;

const isOneOf = (key: PublicKey, list: PublicKey[]) =>
  list.some((k) => k.equals(key));

const newFanout = (key: PublicKey, ctx: Context) =>
  ctx.fanouts.find((f) => f.key.equals(key));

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
    return isOneOf(to, JITO_TIP_ACCOUNTS) || newFanout(to, ctx)
      ? null
      : {
          instruction,
          why: "the fee payer pays an account that is not a tip account or a new mini fanout",
        };
  return { instruction, why: "the sender is not the source or the fee payer" };
};

/** The token account of the destination wallet for a mint. */
const destinationAta = (
  mint: PublicKey,
  ctx: RecipientContext,
  tokenProgram = TOKEN_PROGRAM_ID
) => getAssociatedTokenAddressSync(mint, ctx.destination, true, tokenProgram);

const NOT_DESTINATION_ATA =
  "the recipient is not the destination's token account for the mint";
const NOT_DESTINATION_OWNER = "the owner is not the destination";
const NOT_FEE_PAYER = "the payer is not the fee payer";

const TOKEN_CLOSE_ACCOUNT = 9;
const TOKEN_TRANSFER_CHECKED = 12;
const TRANSFER_FEE_EXTENSION = 26;
const HARVEST_WITHHELD_TOKENS_TO_MINT = 4;

/**
 * Only transferChecked, which names the mint, and closeAccount, for SPL Token
 * or Token-2022. The destination's token account is the one of the same
 * program. A close can pay the source for one account only: its wrapped SOL
 * account, which the endpoint closes so that the SOL moves as SOL. Token-2022
 * also takes harvestWithheldTokensToMint, which the endpoint puts before the
 * close of a source account that holds withheld fees. Keys: 0 mint, then the
 * source accounts. Each source account must be the source's own.
 */
const token =
  (name: "token" | "token-2022", tokenProgram: PublicKey): Rule =>
  ({ keys, data }, ctx) => {
    if (
      tokenProgram.equals(TOKEN_2022_PROGRAM_ID) &&
      data.length === 2 &&
      data[0] === TRANSFER_FEE_EXTENSION &&
      data[1] === HARVEST_WITHHELD_TOKENS_TO_MINT &&
      keys.length >= 2
    ) {
      const [mint, ...accounts] = keys;
      const sourceAta = getAssociatedTokenAddressSync(
        mint,
        ctx.source,
        true,
        TOKEN_2022_PROGRAM_ID
      );
      return accounts.every((a) => a.equals(sourceAta))
        ? null
        : {
            instruction: `${name} harvestWithheldTokensToMint`,
            why: "an account is not the source's token account for the mint",
          };
    }
    if (data[0] === TOKEN_TRANSFER_CHECKED && keys.length >= 4) {
      const [, mint, to] = keys;
      return to.equals(destinationAta(mint, ctx, tokenProgram))
        ? null
        : { instruction: `${name} transferChecked`, why: NOT_DESTINATION_ATA };
    }
    if (data[0] === TOKEN_CLOSE_ACCOUNT && keys.length >= 3) {
      const instruction = `${name} closeAccount`;
      const [account, to] = keys;
      if (to.equals(ctx.destination)) return null;
      if (
        to.equals(ctx.source) &&
        tokenProgram.equals(TOKEN_PROGRAM_ID) &&
        account.equals(
          getAssociatedTokenAddressSync(NATIVE_MINT, ctx.source, true)
        )
      )
        return null;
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
    return { why: `${name} instruction ${data[0]} is not allowed` };
  };

/**
 * Only create and createIdempotent. Create can have no data. Keys: 0 payer,
 * 1 token account, 2 owner, 3 mint, 4 system program, 5 token program.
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

const MPL_CORE_TRANSFER_V1 = Buffer.from([14, 0]);

/**
 * Only TransferV1 without a compression proof. Keys: 0 asset, 1 collection,
 * 2 payer, 3 authority, 4 new owner.
 */
const mplCore: Rule<RecipientContext> = ({ keys, data }, ctx) => {
  if (!data.equals(MPL_CORE_TRANSFER_V1) || keys.length < 5)
    return {
      why: `mpl-core instruction ${[...data.subarray(0, 2)]} is not allowed`,
    };
  const instruction = "mpl-core transferV1";
  const [, , payer, , newOwner] = keys;
  if (!newOwner.equals(ctx.destination))
    return { instruction, why: "the new owner is not the destination" };
  if (!payer.equals(ctx.feePayer)) return { instruction, why: NOT_FEE_PAYER };
  return null;
};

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

const BUBBLEGUM_DELEGATE = "delegate";

// The arguments of a Bubblegum transfer and delegate, after the
// discriminator: root, data hash, creator hash (32 bytes each), nonce (u64),
// index (u32).
const LEAF_NONCE_AT = 8 + 3 * 32;
const LEAF_ARGS_END = LEAF_NONCE_AT + 8 + 4;
const SHORT_LEAF_ARGS = "the leaf arguments are short";

/**
 * The leaf a Bubblegum transfer or delegate names: its tree and its nonce.
 * Null when the arguments are short. Accounts: 4 merkle_tree.
 */
const leafOf = (keys: PublicKey[], data: Buffer): string | null =>
  data.length < LEAF_ARGS_END
    ? null
    : `${keys[4].toBase58()}:${data.readBigUInt64LE(LEAF_NONCE_AT)}`;

// Accounts: 2 leaf_delegate, 3 new_leaf_owner, 4 merkle_tree. A transfer can
// name the leaf delegate of another key. After a delegate change of the leaf
// in the response, the leaf delegate is the source.
const bubblegumTransfer: Known = {
  accounts: 5,
  check: (keys, ctx, data) => {
    const leaf = leafOf(keys, data);
    return !keys[3].equals(ctx.destination)
      ? "the new leaf owner is not the destination"
      : leaf === null
        ? SHORT_LEAF_ARGS
        : ctx.delegatedLeaves.includes(leaf) && !keys[2].equals(ctx.source)
          ? "the leaf delegate is not the source after the delegate change"
          : null;
  },
};

// Accounts: 1 leaf_owner, 2 previous_leaf_delegate, 3 new_leaf_delegate,
// 4 merkle_tree. The endpoint clears another key's delegation before it sets
// the rewards destination. The previous leaf delegate can be any key.
const bubblegumDelegate: Known<RecipientContext> = {
  accounts: 5,
  check: (keys, ctx, data) =>
    !keys[1].equals(ctx.source)
      ? "the leaf owner is not the source"
      : !keys[3].equals(ctx.source)
        ? "the new leaf delegate is not the source"
        : leafOf(keys, data) === null
          ? SHORT_LEAF_ARGS
          : null,
};

// Accounts: 0 recipient, 2 destination. The default key sends rewards to the
// hotspot owner. A new mini fanout takes the rewards of its own hotspot only.
const updateCompressionDestination: Known = {
  accounts: 3,
  check: (keys, ctx) => {
    if (keys[2].equals(PublicKey.default)) return null;
    const fanout = newFanout(keys[2], ctx);
    return !fanout
      ? "the rewards destination is not the default or a new mini fanout"
      : fanout.recipient.equals(keys[0])
        ? null
        : "the recipient is not the one of the new mini fanout's hotspot";
  },
};

const NOT_DESTINATION_REFUND = "the rent refund is not the destination";

// The program does not bind rent_refund in the two cron instructions: this
// check is the only guard. The cron program makes rent_refund sign on a
// removal, so the refund goes to the source, and the endpoint sends it on to
// the destination with a system transfer. Accounts: 0 rent_refund.
const removeEntityFromCron: Known = {
  accounts: 1,
  check: (keys, ctx) =>
    keys[0].equals(ctx.source) ? null : "the rent refund is not the source",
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
 * The Borsh arguments of initialize_mini_fanout_v0. The data, after the
 * discriminator: schedule (string), shares (a list of a wallet and an enum:
 * 0 Share { amount: u32 }, 1 Fixed { amount: u64 }), seed (bytes), pre_task
 * (an option of an enum: 0 CompiledV0, 1 RemoteV0 { url, signer }). Null when
 * the data is short, has an unknown share kind, has a pre task that is not
 * remote, or has bytes after the arguments.
 */
const decodeFanoutArgs = (
  data: Buffer
): {
  schedule: string;
  shares: SplitShare[];
  seed: Buffer;
  preTask: { url: string; signer: string } | null;
} | null => {
  let at = 8;
  const take = (length: number) => {
    if (at + length > data.length) throw new RangeError("short data");
    at += length;
    return data.subarray(at - length, at);
  };
  const bytes = () => take(take(4).readUInt32LE(0));
  try {
    const schedule = bytes().toString();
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
    const seed = bytes();
    const some = take(1)[0];
    if (some > 1 || (some === 1 && take(1)[0] !== 1)) return null;
    const preTask =
      some === 1
        ? {
            url: bytes().toString(),
            signer: new PublicKey(take(32)).toBase58(),
          }
        : null;
    return at === data.length ? { schedule, shares, seed, preTask } : null;
  } catch {
    return null;
  }
};

/**
 * The new fanout must pay who the closed fanout paid, with the destination in
 * the place of the source, on the same schedule. The endpoint seeds the new
 * fanout with the hotspot, so the seed names the split it replaces. It
 * carries the pre task over only when it is the oracle's for the hotspot.
 */
const argsFault = (data: Buffer, ctx: FanoutContext): string | null => {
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
  if (!same)
    return "the shares are not the shares of the closed mini fanout, with the destination for the source";
  if (args.schedule !== old.schedule)
    return "the schedule is not the schedule of the closed mini fanout";
  const carried =
    old.preTaskUrl === preTaskUrl(old.asset) &&
    old.preTaskSigner === ORACLE_SIGNER;
  const samePreTask = carried
    ? args.preTask?.url === old.preTaskUrl &&
      args.preTask.signer === ORACLE_SIGNER
    : args.preTask === null;
  return samePreTask
    ? null
    : "the pre task is not the one the endpoint carries over";
};

// Accounts: 0 payer, 1 owner, 2 namespace, 3 mini_fanout, 4 task_queue,
// 5 rent_refund, 6 mint. The endpoint leaves the namespace signer unset, so
// Anchor fills it with the provider wallet: the fee payer.
const initializeMiniFanout: Known<FanoutContext> = {
  accounts: 7,
  check: (keys, ctx, data) =>
    !keys[0].equals(ctx.feePayer)
      ? NOT_FEE_PAYER
      : !keys[1].equals(ctx.destination)
        ? NOT_DESTINATION_OWNER
        : !keys[2].equals(ctx.feePayer)
          ? "the namespace is not the fee payer"
          : !keys[4].equals(TASK_QUEUE_ID)
            ? "the task queue is not the Helium task queue"
            : !isOneOf(keys[5], [ctx.feePayer, ctx.destination])
              ? "the rent refund is not the fee payer or the destination"
              : !keys[6].equals(HNT_MINT)
                ? "the fanout mint is not HNT"
                : argsFault(data, ctx),
};

// Accounts: 0 payer, 1 mini_fanout.
const scheduleTask: Known = {
  accounts: 2,
  check: (keys, ctx) =>
    !keys[0].equals(ctx.feePayer)
      ? NOT_FEE_PAYER
      : newFanout(keys[1], ctx)
        ? null
        : "the mini fanout is not one this response creates",
};

// No recipient to check here: the programs bind them. close_mini_fanout_v0
// pays the fanout rent to the rent_refund the fanout stores and its tokens to
// the owner's token account. Its task_rent_refund and the pre-task refund in
// the remaining accounts cannot be read offline: tuktuk binds each to the
// rent_refund its task stores, and the amount is the rent of a queued task,
// not value of the source. setFault also checks each close over the whole
// response. close_welcome_pack_v0 pays the rent to the rent_refund the pack
// stores and returns the hotspot to the owner.
const boundOnChain: Known = { accounts: 0, check: () => null };

const RULES: [PublicKey, Rule][] = [
  [ComputeBudgetProgram.programId, allowed],
  [MEMO_PROGRAM_ID, allowed],
  [SystemProgram.programId, system],
  [TOKEN_PROGRAM_ID, token("token", TOKEN_PROGRAM_ID)],
  [TOKEN_2022_PROGRAM_ID, token("token-2022", TOKEN_2022_PROGRAM_ID)],
  [MPL_CORE_PROGRAM_ID, mplCore],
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
      [BUBBLEGUM_DELEGATE]: bubblegumDelegate,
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
 * and the hotspot that seeds one can send its rewards to it.
 */
const newFanouts = (all: Instruction[], ctx: FanoutContext): NewFanout[] =>
  all.flatMap((ix) => {
    if (
      !isKnown(
        ix,
        MINI_FANOUT_PROGRAM_ID,
        INITIALIZE_MINI_FANOUT,
        initializeMiniFanout
      ) ||
      initializeMiniFanout.check(ix.keys, ctx, ix.data) !== null
    )
      return [];
    const args = decodeFanoutArgs(ix.data);
    return args
      ? [
          {
            key: ix.keys[3],
            recipient: recipientKey(
              HNT_LAZY_DISTRIBUTOR,
              new PublicKey(args.seed)
            )[0],
          },
        ]
      : [];
  });

/**
 * The leaves whose delegate the response sets back to the source. A transfer
 * of one of them must name the source as the leaf delegate.
 */
const delegatedLeaves = (all: Instruction[], ctx: RecipientContext): string[] =>
  all.flatMap((ix) => {
    if (
      !isKnown(
        ix,
        BUBBLEGUM_PROGRAM_ID,
        BUBBLEGUM_DELEGATE,
        bubblegumDelegate
      ) ||
      bubblegumDelegate.check(ix.keys, ctx, ix.data) !== null
    )
      return [];
    const leaf = leafOf(ix.keys, ix.data);
    return leaf ? [leaf] : [];
  });

/**
 * The source token accounts whose rent can go to the fee payer: the fee payer
 * pays in the response for the destination's token account of the same mint,
 * in a create or in a position transfer. This is the refund the endpoint
 * builds. A create of a token account that was there before pays no rent, so
 * it gives no refund. The source account is one of the token program that the
 * create names. A wrapped SOL account is never one: its close pays out the SOL
 * it holds, and the endpoint closes it to the source.
 */
const feePayerRefunds = (
  all: Instruction[],
  ctx: RecipientContext
): PublicKey[] =>
  all
    .flatMap((ix) =>
      ix.program.equals(ASSOCIATED_TOKEN_PROGRAM_ID) &&
      associatedToken(ix, ctx) === null
        ? ctx.destinationMints.includes(ix.keys[3].toBase58())
          ? []
          : [
              {
                mint: ix.keys[3],
                tokenProgram: ix.keys[5]?.equals(TOKEN_2022_PROGRAM_ID)
                  ? TOKEN_2022_PROGRAM_ID
                  : TOKEN_PROGRAM_ID,
              },
            ]
        : isKnown(ix, VSR_PROGRAM_ID, TRANSFER_POSITION, transferPosition) &&
            transferPosition.check(ix.keys, ctx, ix.data) === null
          ? [{ mint: ix.keys[2], tokenProgram: TOKEN_PROGRAM_ID }]
          : []
    )
    .filter(
      ({ mint }) => !mint.equals(NATIVE_MINT) && !mint.equals(NATIVE_MINT_2022)
    )
    .map(({ mint, tokenProgram }) =>
      getAssociatedTokenAddressSync(mint, ctx.source, true, tokenProgram)
    );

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
    delegatedLeaves: delegatedLeaves(all, context),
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
  return setFault(resolved, ctx);
};

const REMOVE_ENTITY_FROM_CRON = "remove_entity_from_cron_v0";
const CLOSE_ENTITY_CLAIM_CRON = "close_entity_claim_cron_v0";
const UPDATE_COMPRESSION_DESTINATION = "update_compression_destination_v0";
const BUBBLEGUM_TRANSFER = "transfer";
const CLOSE_WELCOME_PACK = "close_welcome_pack_v0";
// Accounts of close_welcome_pack_v0: 10 recipient.
const WELCOME_PACK_RECIPIENT = 10;

/**
 * A response that passed checkRecipients takes down claim automation of the
 * source: it removes a claim from the cron, or it closes the cron.
 */
export const carriesCronTeardown = (
  txs: VersionedTransaction[],
  tables: AddressLookupTableAccount[]
): boolean =>
  txs.some((tx) =>
    instructionsOf(tx, tables)?.some(
      (ix) =>
        isKnown(
          ix,
          HPL_CRONS_PROGRAM_ID,
          REMOVE_ENTITY_FROM_CRON,
          removeEntityFromCron
        ) ||
        isKnown(
          ix,
          HPL_CRONS_PROGRAM_ID,
          CLOSE_ENTITY_CLAIM_CRON,
          closeEntityClaimCron
        )
    )
  );

/** A system transfer from the source to the destination. */
const isSourceToDestination = (ix: Instruction | undefined, ctx: Context) =>
  !!ix &&
  ix.program.equals(SystemProgram.programId) &&
  ix.data.length >= 4 &&
  ix.data.readUInt32LE(0) === SYSTEM_TRANSFER &&
  ix.keys.length >= 2 &&
  ix.keys[0].equals(ctx.source) &&
  ix.keys[1].equals(ctx.destination);

/**
 * The hotspot a Bubblegum transfer moves: the address Bubblegum derives from
 * the tree and the nonce of the leaf. The instruction has passed its rule, so
 * the leaf arguments are there.
 */
const assetOf = ({ keys, data }: Instruction): PublicKey =>
  PublicKey.findProgramAddressSync(
    [
      Buffer.from("asset"),
      keys[4].toBuffer(),
      data.subarray(LEAF_NONCE_AT, LEAF_NONCE_AT + 8),
    ],
    BUBBLEGUM_PROGRAM_ID
  )[0];

/**
 * The rules that read more than one instruction. A cron removal refunds the
 * source, so the next instruction must send that rent on to the destination.
 * A hotspot that sends its rewards to the source must not keep that
 * destination when it moves. A closed mini fanout must be a split of the
 * source, and the response must create its replacement and point the
 * hotspot's rewards to it.
 */
const setFault = (
  resolved: Instruction[][],
  ctx: Context
): RecipientVerdict => {
  const all = resolved.flat();
  for (const [t, instructions] of resolved.entries()) {
    for (const [i, ix] of instructions.entries()) {
      const at = `tx ${t + 1} ix ${i + 1}`;
      if (
        isKnown(
          ix,
          HPL_CRONS_PROGRAM_ID,
          REMOVE_ENTITY_FROM_CRON,
          removeEntityFromCron
        ) &&
        !isSourceToDestination(instructions[i + 1], ctx)
      )
        return refused(
          `${at} hpl-crons ${REMOVE_ENTITY_FROM_CRON}: the cron rent is not forwarded to the destination`
        );
      if (
        isKnown(ix, BUBBLEGUM_PROGRAM_ID, BUBBLEGUM_TRANSFER, bubblegumTransfer)
      ) {
        const asset = assetOf(ix);
        const paysSource = ctx.rewardDestinations.some(
          (d) =>
            d.asset === asset.toBase58() &&
            d.destination === ctx.source.toBase58()
        );
        const recipient = recipientKey(HNT_LAZY_DISTRIBUTOR, asset)[0];
        // The rule of the update takes only the default key or the new mini
        // fanout of the hotspot as the destination. The close of a welcome
        // pack sets the default key on the recipient it names: the endpoint
        // builds no other reset for a hotspot in a pack.
        const reset = all.some(
          (u) =>
            (isKnown(
              u,
              LAZY_DISTRIBUTOR_PROGRAM_ID,
              UPDATE_COMPRESSION_DESTINATION,
              updateCompressionDestination
            ) &&
              u.keys[0].equals(recipient)) ||
            (isKnown(u, WELCOME_PACK_PROGRAM_ID, CLOSE_WELCOME_PACK, {
              accounts: WELCOME_PACK_RECIPIENT + 1,
            }) &&
              u.keys[WELCOME_PACK_RECIPIENT].equals(recipient))
        );
        if (paysSource && !reset)
          return refused(
            `${at} bubblegum ${BUBBLEGUM_TRANSFER}: the hotspot's rewards destination is not reset`
          );
      }
      if (
        !isKnown(ix, MINI_FANOUT_PROGRAM_ID, CLOSE_MINI_FANOUT, { accounts: 2 })
      )
        continue;
      const label = `${at} mini-fanout ${CLOSE_MINI_FANOUT}`;
      const split = ctx.splits.find((s) =>
        ix.keys[1].equals(new PublicKey(s.fanout))
      );
      if (!split)
        return refused(
          `${label}: the closed mini fanout is not one of the source's splits`
        );
      const recipient = recipientKey(
        HNT_LAZY_DISTRIBUTOR,
        new PublicKey(split.asset)
      )[0];
      const replacement = ctx.fanouts.find((f) =>
        f.recipient.equals(recipient)
      );
      const pointed =
        !!replacement &&
        all.some(
          (u) =>
            isKnown(
              u,
              LAZY_DISTRIBUTOR_PROGRAM_ID,
              UPDATE_COMPRESSION_DESTINATION,
              updateCompressionDestination
            ) &&
            u.keys[0].equals(recipient) &&
            u.keys[2].equals(replacement.key)
        );
      if (!pointed)
        return refused(`${label}: the closed split is not replaced`);
    }
  }
  return { kind: "ok" };
};
