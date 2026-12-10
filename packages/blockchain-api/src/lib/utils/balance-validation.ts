import {
  Connection,
  VersionedTransaction,
  ComputeBudgetProgram,
} from "@solana/web3.js";
import {
  IOT_HOTSPOT_INFO_SPACE,
  keyToAssetSpace,
  MOBILE_HOTSPOT_INFO_SPACE,
} from "@helium/helium-entity-manager-sdk";
import { recipientSpace } from "@helium/lazy-distributor-sdk";
import { ACCOUNT_SIZE } from "@solana/spl-token";
import {
  COMPUTE_BUDGET_IX_LIMIT,
  COMPUTE_BUDGET_IX_PRICE,
  MAX_COMPUTE_UNITS,
} from "@helium/spl-utils";
import { createTtlCache } from "./ttl-cache";

// Base signature fee (5000 lamports per signature)
export const BASE_SIGNATURE_FEE_LAMPORTS = 5000;

// Transaction fee estimates (legacy, kept for backwards compatibility).
// Used only for pre-build balance gates where no tx exists yet to price via
// getFeeForMessage. Once a SIMD-0553 burn gate activates, large-CU txs (e.g.
// Jupiter swaps) can cost more than this in resource fees alone — revisit
// these call sites then.
export const BASE_TX_FEE_LAMPORTS = 50000; // 0.00005 SOL

const rentCache = createTtlCache<number>({ ttlMs: 60 * 60 * 1000 });

/**
 * Rent-exempt minimum for `space` bytes. Cached per endpoint: the Rent sysvar
 * only changes at feature activation, and most handlers price several
 * accounts per request.
 */
export const getRentLamports = (connection: Connection, space: number) =>
  rentCache(`${connection.rpcEndpoint}:${space}`, () =>
    connection.getMinimumBalanceForRentExemption(space).then((lamports) => {
      // web3.js 1.99 resolves 0 on a JSON-RPC error body; reject so the cache
      // does not keep it.
      if (!(lamports > 0)) throw new Error(`rent unavailable for ${space} bytes`);
      return lamports;
    }),
  );

/**
 * Minimum balance a wallet must keep: the rent-exempt minimum for a 0-byte
 * account, priced from the cluster so it follows the Rent sysvar.
 */
export const getMinWalletRentLamports = (connection: Connection) =>
  getRentLamports(connection, 0);

// Byte sizes of the accounts non-automation endpoints create. Price them at
// call time with getRentLamports (batch with Promise.all) rather than
// hardcoding lamports, so gates track the cluster's Rent sysvar. Automation
// account sizes live in automation-helpers.ts.

/** SPL token account (ATA). */
export const ATA_SPACE = ACCOUNT_SIZE;

/** Lamports initialize_mini_fanout_v0 / initialize_welcome_pack_v0 fund a new fanout with for future task fees (0.01 SOL). */
export const FANOUT_FUNDING_AMOUNT = 10_000_000;

export { recipientSpace };
/** RecipientV0 for the HNT lazy distributor, which has one oracle. */
export const RECIPIENT_SPACE = recipientSpace(1);

/**
 * UserWelcomePacksV0 (programs/welcome-pack initialize_welcome_pack_v0):
 *   space = 8 + 60 + size_of::<UserWelcomePacksV0>(), size_of = 44.
 * Mainnet accounts read back at 112 bytes.
 */
export const USER_WELCOME_PACKS_SPACE = 8 + 60 + 44;

/**
 * WelcomePackV0 (programs/welcome-pack initialize_welcome_pack_v0). Allocated
 * at 8 + 60 + size_of::<WelcomePackV0>() (size_of = 264), then resize_to_fit
 * grows it to the borsh size + 64 when that is larger:
 *   8 disc + 4 id + 5 * 32 pubkeys + 8 sol_amount
 *   + 4 + shares (32 wallet + 1 tag + 4 u32 | 8 u64)
 *   + 4 + schedule.len + 32 asset_return_address + 1 bump + 4 unique_id
 * Mainnet packs read back at 375/377 (2 shares) and 413 (3 shares) bytes.
 */
export const welcomePackSpace = ({
  numFixedShares,
  numPercentageShares,
  scheduleLen,
}: {
  numFixedShares: number;
  numPercentageShares: number;
  scheduleLen: number;
}) =>
  Math.max(
    8 + 60 + 264,
    225 + 41 * numFixedShares + 37 * numPercentageShares + scheduleLen + 64,
  );

/**
 * MiniFanoutV0::size (programs/mini-fanout initialize_mini_fanout_v0.rs) for
 * the RemoteV0 pre-task every caller here queues, seeded by the 32-byte asset
 * key, including next_distribution_at. Mainnet fanouts created before that
 * field read back at 568–778 bytes (1–5 shares); new ones are 8 bytes larger.
 */
export const miniFanoutSpace = ({
  numShares,
  scheduleLen,
  preTaskUrlLen,
}: {
  numShares: number;
  scheduleLen: number;
  preTaskUrlLen: number;
}) =>
  8 + // discriminator
  8 * 32 + // owner, namespace, mint, token_account, task_queue, next_task, rent_refund, next_pre_task
  1 + // bump
  (4 + scheduleLen) +
  1 + // queue_authority_bump
  (4 + numShares * 89) + // MiniFanoutShareV0::size() = 89
  (4 + 32) + // seed
  1 + // pre_task Option tag
  (1 + 4 + preTaskUrlLen + 32) + // RemoteV0 { url, signer }
  8 + // next_distribution_at
  60; // RESERVE

/**
 * Tuktuk TaskV0 accounts mini-fanout schedule_task_v0 queues (rent is
 * refunded when the task runs). The deployed tuktuk queue_task_v0 allocates
 * `8 + size_of::<TaskV0>() + transaction.size() + 4 + description.len() + 60`
 * (helium/tuktuk main, solana-programs/programs/tuktuk queue_task_v0.rs and
 * state.rs) and never resizes, so the account is that big regardless of what
 * borsh needs. size_of::<TaskV0>() is 216: solved from two tasks a surfpool
 * fork of mainnet queued (645 bytes for a 2-share distribute task, 453 for a
 * pre task with a 97-char url), and both fit. Both descriptions the program
 * writes are 28 chars.
 */
const TUKTUK_TASK_BASE_SPACE = 8 + 216 + 4 + 28 + 60;

/**
 * DistributeV0 compiles to 7 + numShares accounts (program id, 6 fixed, one
 * ATA per share) and one instruction with 6 + numShares account indexes and
 * an 8-byte discriminator (programs/mini-fanout schedule_task_v0.rs
 * get_task_ix). Shares that resolve to the same ATA dedupe to a smaller
 * account, so this is an upper bound.
 */
export const miniFanoutDistTaskSpace = (numShares: number) =>
  TUKTUK_TASK_BASE_SPACE +
  4 + // TransactionSourceV0::size CompiledV0 prefix
  (3 + 1) + // header
  (4 + (7 + numShares) * 32) + // accounts
  (4 + (1 + 4 + (6 + numShares) + 4 + 8)); // instructions

/** The RemoteV0 pre task: `4 + 32 + 4 + url.len()` for the transaction. */
export const miniFanoutPreTaskSpace = (preTaskUrlLen: number) =>
  TUKTUK_TASK_BASE_SPACE + 4 + 32 + 4 + preTaskUrlLen;

/** Rent for the accounts initialize_mini_fanout_v0 creates: the fanout, its HNT ATA and its two tuktuk tasks. */
export const getMiniFanoutRentParts = async (
  connection: Connection,
  {
    numShares,
    scheduleLen,
    preTaskUrlLen,
  }: { numShares: number; scheduleLen: number; preTaskUrlLen: number },
) => {
  const [fanoutRent, ataRent, distTaskRent, preTaskRent] = await Promise.all([
    getRentLamports(
      connection,
      miniFanoutSpace({ numShares, scheduleLen, preTaskUrlLen }),
    ),
    getRentLamports(connection, ATA_SPACE),
    getRentLamports(connection, miniFanoutDistTaskSpace(numShares)),
    getRentLamports(connection, miniFanoutPreTaskSpace(preTaskUrlLen)),
  ]);
  return { fanoutRent, ataRent, distTaskRent, preTaskRent };
};

/**
 * Rent for the accounts initialize_welcome_pack_v0 creates or escrows: the
 * pack, the UserWelcomePacksV0 (0 when it already exists) and, with more than
 * one recipient, the future fanout and its HNT ATA (0 otherwise).
 */
export const getWelcomePackRentParts = async (
  connection: Connection,
  {
    numFixedShares,
    numPercentageShares,
    scheduleLen,
    preTaskUrlLen,
    userWelcomePacksExists,
  }: {
    numFixedShares: number;
    numPercentageShares: number;
    scheduleLen: number;
    preTaskUrlLen: number;
    userWelcomePacksExists: boolean;
  },
) => {
  const numShares = numFixedShares + numPercentageShares;
  const [welcomePackRent, userWelcomePacksRent, fanoutRent, ataRent] =
    await Promise.all([
      getRentLamports(
        connection,
        welcomePackSpace({ numFixedShares, numPercentageShares, scheduleLen }),
      ),
      userWelcomePacksExists
        ? 0
        : getRentLamports(connection, USER_WELCOME_PACKS_SPACE),
      numShares > 1
        ? getRentLamports(
            connection,
            miniFanoutSpace({ numShares, scheduleLen, preTaskUrlLen }),
          )
        : 0,
      numShares > 1 ? getRentLamports(connection, ATA_SPACE) : 0,
    ]);
  return { welcomePackRent, userWelcomePacksRent, fanoutRent, ataRent };
};

/**
 * Lamports issue_data_only_entity_v0 takes from the payer: rent for the
 * KeyToAssetV0 it creates plus the per-leaf tree fee it moves to the
 * data-only escrow. The fee quoted is the larger of the stored
 * `new_tree_fee_lamports` (what the program charged before it derived the
 * fee) and `ceil(rent(new_tree_space) / 2^new_tree_depth)` (what it charges
 * after), so the quote is never below the program's fee in either era (it
 * over-quotes by the gap in the era with the smaller term). Both rent terms
 * come from `getRentLamports`, which caches for an hour, so the quote can lag
 * a Rent sysvar change by that long. Drop the stored term once the
 * derived-fee program is live.
 */
export const getDataOnlyIssueCostLamports = async (
  connection: Connection,
  {
    entityKeyLen,
    newTreeFeeLamports,
    newTreeSpace,
    newTreeDepth,
  }: {
    entityKeyLen: number;
    newTreeFeeLamports: number;
    newTreeSpace: number;
    newTreeDepth: number;
  },
) =>
  (await getRentLamports(connection, keyToAssetSpace(entityKeyLen))) +
  Math.max(
    newTreeFeeLamports,
    Math.ceil(
      (await getRentLamports(connection, newTreeSpace)) / 2 ** newTreeDepth,
    ),
  );

/** Rent for the hotspot info account onboard_data_only_{iot,mobile}_hotspot_v0 creates. */
export const getDataOnlyOnboardRentLamports = (
  connection: Connection,
  network: "iot" | "mobile",
) =>
  getRentLamports(
    connection,
    network === "iot" ? IOT_HOTSPOT_INFO_SPACE : MOBILE_HOTSPOT_INFO_SPACE,
  );

/**
 * Lamports the payer spends on the pack account itself. The escrow (gift +
 * fanout cost) is transferred into the pack account on top of whatever its
 * init rent already left there, so the pack costs the larger of the two
 * rather than their sum.
 */
export const getWelcomePackCost = ({
  welcomePackRent,
  fanoutRent,
  ataRent,
  giftLamports,
  hasFanout,
}: {
  welcomePackRent: number;
  fanoutRent: number;
  ataRent: number;
  giftLamports: number;
  hasFanout: boolean;
}) => {
  const fanoutCost = hasFanout
    ? fanoutRent + ataRent + FANOUT_FUNDING_AMOUNT
    : 0;
  return {
    fanoutCost,
    packCost: Math.max(welcomePackRent, giftLamports + fanoutCost),
  };
};

/**
 * Calculate total SOL required for a transaction.
 * Returns the total required lamports (tx fees + rent + min wallet balance).
 */
export async function calculateRequiredBalance(
  connection: Connection,
  estimatedTxFeeLamports: number = BASE_TX_FEE_LAMPORTS,
  estimatedRentCostLamports: number = 0,
): Promise<number> {
  return (
    estimatedTxFeeLamports +
    estimatedRentCostLamports +
    (await getMinWalletRentLamports(connection))
  );
}

/**
 * Funding for issue_data_only_entity_v0: the estimate a client tops up to
 * (tx fee + issue cost) and the gate's threshold, which adds the wallet-rent
 * floor. Deriving both here keeps the estimate from drifting below the gate.
 */
export const getDataOnlyIssueFunding = async (
  connection: Connection,
  {
    txFeeLamports,
    entityKeyLen,
    newTreeFeeLamports,
    newTreeSpace,
    newTreeDepth,
  }: {
    txFeeLamports: number;
    entityKeyLen: number;
    newTreeFeeLamports: number;
    newTreeSpace: number;
    newTreeDepth: number;
  },
) => {
  const estimatedLamports =
    txFeeLamports +
    (await getDataOnlyIssueCostLamports(connection, {
      entityKeyLen,
      newTreeFeeLamports,
      newTreeSpace,
      newTreeDepth,
    }));
  return {
    estimatedLamports,
    requiredLamports: await calculateRequiredBalance(
      connection,
      estimatedLamports,
    ),
  };
};

/**
 * Fee the cluster would charge for this transaction, via getFeeForMessage —
 * the validator's own fee calculation, so it tracks base, priority, and any
 * future fee components without local modeling. Falls back to a local
 * base + priority estimate when the RPC can't answer (null value or error).
 */
export async function getTransactionFee(
  connection: Connection,
  tx: VersionedTransaction,
): Promise<number> {
  try {
    const { value } = await connection.getFeeForMessage(tx.message);
    if (value != null) return value;
  } catch {
    // RPC unavailable, or a V1Transaction (web3.js cannot serialize a
    // MessageV1, so getFeeForMessage always throws) — both use the local
    // estimate below.
  }
  return estimateTransactionFeeLocally(tx);
}

/**
 * Local fallback: (base_signature_fee * num_signatures) + priority fee parsed
 * from the transaction's compute-budget instructions, or from the v1 header.
 *
 * Models only today's fee components — it does NOT model the SIMD-0553
 * resource fee (burned, priced on requested CU + loaded-data size), whose
 * rates are feature-gated and unknowable client-side. The primary
 * getFeeForMessage path picks that up automatically at activation; this
 * fallback will under-estimate once a burn gate is live.
 */
function estimateTransactionFeeLocally(tx: VersionedTransaction): number {
  const numSignatures = tx.message.header.numRequiredSignatures;
  const baseFee = BASE_SIGNATURE_FEE_LAMPORTS * numSignatures;

  // v1 carries the total priority fee, in lamports, in the message header.
  if (tx.message.version === 1) {
    return baseFee + (tx.message.transactionConfig.priorityFee ?? 0);
  }

  let computeUnitLimit: number | undefined;
  let computeUnitPrice = 0; // Default no priority fee

  const computeBudgetProgramId = ComputeBudgetProgram.programId.toBase58();

  // Parse instructions to find ComputeBudget instructions
  const accountKeys = tx.message.staticAccountKeys;
  let numOtherInstructions = 0;
  for (const ix of tx.message.compiledInstructions) {
    const programId = accountKeys[ix.programIdIndex]?.toBase58();
    if (programId !== computeBudgetProgramId) {
      numOtherInstructions++;
      continue;
    }

    const data = ix.data;
    if (data.length === 0) continue;

    const discriminator = data[0];

    // SetComputeUnitLimit, data format: [discriminator, u32 limit]
    if (discriminator === COMPUTE_BUDGET_IX_LIMIT && data.length >= 5) {
      computeUnitLimit = Buffer.from(data).readUInt32LE(1);
    }

    // SetComputeUnitPrice, data format: [discriminator, u64 price (microlamports)]
    if (discriminator === COMPUTE_BUDGET_IX_PRICE && data.length >= 9) {
      // readBigUInt64LE parses the full u64 without the signed-shift overflow a
      // manual `<< 24` hits once a byte's high bit is set (price >= 2^31).
      computeUnitPrice = Number(Buffer.from(data).readBigUInt64LE(1));
    }
  }

  // No explicit limit ix: the runtime grants 200k CU per non-ComputeBudget
  // top-level instruction, capped at 1.4M — not a flat 200k per tx.
  if (computeUnitLimit == null) {
    computeUnitLimit = Math.min(
      MAX_COMPUTE_UNITS,
      200_000 * numOtherInstructions,
    );
  }

  // Priority fee = (price in microlamports * CU limit) / 1_000_000
  const priorityFee = Math.ceil(
    (computeUnitPrice * computeUnitLimit) / 1_000_000,
  );

  return baseFee + priorityFee;
}

/**
 * Get total transaction fees for multiple transactions.
 */
export async function getTotalTransactionFees(
  connection: Connection,
  txs: VersionedTransaction[],
): Promise<number> {
  const fees = await Promise.all(
    txs.map((tx) => getTransactionFee(connection, tx)),
  );
  return fees.reduce((total, fee) => total + fee, 0);
}
