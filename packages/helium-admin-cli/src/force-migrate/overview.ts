import {
  init as initCron,
  cronJobNameMappingKey,
  PROGRAM_ID as CRON_PROGRAM_ID,
} from "@helium/cron-sdk";
import {
  delegationClaimBotKey,
  ENTITY_CLAIM_CRON_NAME,
  entityCronAuthorityKey,
  HNT_REWARDS_ORACLE_URL,
  TASK_QUEUE_ID,
} from "@helium/hpl-crons-sdk";
import { delegatedPositionKey } from "@helium/helium-sub-daos-sdk";
import { customSignerKey } from "@helium/tuktuk-sdk";
import {
  init as initLazyDistributor,
  recipientKey,
} from "@helium/lazy-distributor-sdk";
import { init as initMiniFanout } from "@helium/mini-fanout-sdk";
import { chunks, withTransientRetry } from "@helium/spl-utils";
import { init as initVsr, positionKey } from "@helium/voter-stake-registry-sdk";
import {
  init as initWelcomePack,
  userWelcomePacksKey,
  welcomePackKey,
} from "@helium/welcome-pack-sdk";
import {
  getAssociatedTokenAddressSync,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  unpackAccount,
  unpackMint,
} from "@solana/spl-token";
import { Connection, PublicKey } from "@solana/web3.js";
import axios from "axios";

const DAS_PAGE_LIMIT = 1000;

/**
 * Helium Mobile Subscriber NFTs carry the hotspot creator, but they are not
 * hotspots: the migrate endpoint does not list or move them.
 */
export const HELIUM_MOBILE_SUBSCRIBER_COLLECTION =
  "5S4n56zJZdqBQ5aNP6wJmqHBsHzWTnj1mvhL9N55zBgV";

/** A DAS asset is a hotspot: the hotspot creator verified it, and it is no subscriber NFT. */
export const isHotspotAsset = (
  creators: { address: string; verified: boolean }[],
  collection: string | null,
  hotspotCreator: PublicKey
): boolean =>
  collection !== HELIUM_MOBILE_SUBSCRIBER_COLLECTION &&
  creators.some((c) => c.verified && c.address === hotspotCreator.toBase58());
/** The HNT lazy distributor. A hotspot's recipient here points at its split. */
export const HNT_LAZY_DISTRIBUTOR = new PublicKey(
  "6gcZXjHgKUBMedc2V1aZLFPwh8M1rPVRw7kpo2KqNrFq"
);
const MULTIPLE_ACCOUNTS_LIMIT = 100;

export type Lamports = number & { readonly __unit: "lamports" };

/**
 * The one way to make Lamports. A mean of two amounts can be a part of a
 * lamport, so the amount need not be whole.
 */
export const lamports = (n: number): Lamports => {
  if (!Number.isFinite(n) || n < 0)
    throw new RangeError(`${n} is not an amount of lamports`);
  return n as Lamports;
};

export type TokenProgram = "spl-token" | "token-2022";

export type TokenHolding = {
  address: string;
  mint: string;
  program: TokenProgram;
  /** Raw amount in base units. */
  amount: string;
  decimals: number;
  frozen: boolean;
  lamports: Lamports;
  /** The account is the owner's associated token account for the mint. */
  associated: boolean;
};

export type DasAssetHolding = {
  id: string;
  /** DAS interface, e.g. V1_NFT, ProgrammableNFT, MplCoreAsset. */
  interface: string;
  compressed: boolean;
  frozen: boolean;
  name: string | null;
  collection: string | null;
  collectionName: string | null;
  hotspot: boolean;
  /** The leaf delegate of a compressed NFT. Null when it is the owner. */
  leafDelegate: string | null;
};

export type PositionHolding = {
  position: string;
  mint: string;
  registrar: string;
  amountDepositedNative: string;
};

export type WelcomePackHolding = {
  address: string;
  asset: string;
  lamports: Lamports;
  /** Gets the pack lamports on close. The default key means the owner. */
  rentRefund: string;
};

/** One share of a mini fanout: a weight ("share") or a fixed token amount. */
export type SplitShare = {
  wallet: string;
  kind: "share" | "fixed";
  amount: string;
};

/** A hotspot whose HNT rewards go to a mini fanout (a split). */
export type SplitHolding = {
  asset: string;
  fanout: string;
  /** Must be the Magic wallet, or the endpoint cannot close the fanout. */
  owner: string;
  /** Gets the fanout and its token account lamports on close. */
  rentRefund: string;
  lamports: Lamports;
  tokenAccountLamports: Lamports;
  /** HNT in the fanout. The close sends it to the owner's HNT account. */
  tokenAmount: string;
  numShares: number;
  /** Who the fanout pays, in the order on chain. */
  shares: SplitShare[];
  schedule: string;
  /** The pre task URL, when the fanout has a remote pre task. */
  preTaskUrl: string | null;
  /** The signer of the remote pre task. */
  preTaskSigner: string | null;
};

/**
 * A hotspot whose HNT recipient sends rewards to a wallet, not a split. The
 * migrate endpoint resets one on the Magic wallet in the transfer. One on
 * another wallet stays.
 */
export type RewardDestination = {
  asset: string;
  destination: string;
  /** self: the Magic wallet. other: any other key. */
  kind: "self" | "other";
};

/**
 * What a cron transaction claims. wallet: every hotspot of the Magic wallet
 * (nothing after the move). entity: one hotspot, whoever owns it.
 */
export type ClaimKind = "wallet" | "entity" | "other";

/** The entity-claim cron the hotspot automation creates for a wallet. */
export type EntityCronHolding = {
  cronJob: string;
  removedFromQueue: boolean;
  schedule: string;
  /** Live cron transactions by what they claim. */
  claims: Record<ClaimKind, number>;
  /**
   * Lamports a teardown refunds: the cron job, its live transactions, the
   * name mapping and the cron-owned task return accounts. The endpoint sends
   * them to the World wallet.
   */
  refundLamports: Lamports;
};

export type AutomationHolding = {
  cron: EntityCronHolding | null;
  /**
   * SOL in the claim_payer PDA that pays the cron's claims. No instruction
   * withdraws it, so it stays there after a teardown.
   */
  claimPayerLamports: Lamports;
};

/**
 * A delegation claim bot. It follows the position and claims for the token
 * owner, so it keeps working after the move. Its rent goes to rentRefund on
 * close; closing it needs the position holder to sign.
 */
export type DelegationBotHolding = {
  position: string;
  bot: string;
  rentRefund: string;
  lamports: Lamports;
};

export type WalletOverview = {
  lamports: Lamports;
  tokens: TokenHolding[];
  assets: DasAssetHolding[];
  positions: PositionHolding[];
  welcomePacks: WelcomePackHolding[];
  splits: SplitHolding[];
  rewardDestinations: RewardDestination[];
  automation: AutomationHolding;
  delegationBots: DelegationBotHolding[];
  /**
   * The wallet account carries data, as a nonce account does. The system
   * program refuses a transfer from it, so its SOL cannot move.
   */
  solLocked?: boolean;
};

export type OverviewContext = {
  connection: Connection;
  dasUrl: string;
  vsrProgram: Awaited<ReturnType<typeof initVsr>>;
  welcomePackProgram: Awaited<ReturnType<typeof initWelcomePack>>;
  lazyDistributorProgram: Awaited<ReturnType<typeof initLazyDistributor>>;
  miniFanoutProgram: Awaited<ReturnType<typeof initMiniFanout>>;
  cronProgram: Awaited<ReturnType<typeof initCron>>;
  /** Verified creator of every Helium hotspot NFT. */
  hotspotCreator: PublicKey;
};

type MiniFanout = NonNullable<
  Awaited<
    ReturnType<
      OverviewContext["miniFanoutProgram"]["account"]["miniFanoutV0"]["fetchNullable"]
    >
  >
>;

const getMultipleAccountsInfo = async (
  connection: Connection,
  keys: PublicKey[]
) =>
  (
    await Promise.all(
      chunks(keys, MULTIPLE_ACCOUNTS_LIMIT).map((c) =>
        connection.getMultipleAccountsInfo(c)
      )
    )
  ).flat();

export const fetchTokens = async (
  connection: Connection,
  owner: PublicKey
): Promise<TokenHolding[]> => {
  const byProgram = await Promise.all(
    (
      [
        ["spl-token", TOKEN_PROGRAM_ID],
        ["token-2022", TOKEN_2022_PROGRAM_ID],
      ] as const
    ).map(async ([program, programId]) => {
      const { value } = await connection.getParsedTokenAccountsByOwner(owner, {
        programId,
      });
      return value.map(({ pubkey, account }): TokenHolding => {
        const info = account.data.parsed.info;
        const mint = new PublicKey(info.mint);
        return {
          address: pubkey.toBase58(),
          mint: mint.toBase58(),
          program,
          amount: info.tokenAmount.amount,
          decimals: info.tokenAmount.decimals,
          frozen: info.state === "frozen",
          lamports: lamports(account.lamports),
          associated: getAssociatedTokenAddressSync(
            mint,
            owner,
            true,
            programId
          ).equals(pubkey),
        };
      });
    })
  );
  return byProgram.flat();
};

/**
 * A position is an amount-1 token account whose mint's freeze authority is
 * the position PDA for that mint, and that PDA is a live VSR position. Same
 * rule as the blockchain-api migration, so dusted fake positions drop out.
 */
const fetchPositions = async (
  { connection, vsrProgram }: OverviewContext,
  tokens: TokenHolding[]
): Promise<PositionHolding[]> => {
  const candidateMints = tokens
    .filter((t) => t.program === "spl-token" && t.amount === "1")
    .map((t) => new PublicKey(t.mint));
  if (candidateMints.length === 0) return [];
  const mintInfos = await getMultipleAccountsInfo(connection, candidateMints);
  const candidates = candidateMints.flatMap((mint, i) => {
    const info = mintInfos[i];
    if (!info || !info.owner.equals(TOKEN_PROGRAM_ID)) return [];
    const position = positionKey(mint)[0];
    return unpackMint(mint, info).freezeAuthority?.equals(position)
      ? [{ mint, position }]
      : [];
  });
  if (candidates.length === 0) return [];
  const accounts = await vsrProgram.account.positionV0.fetchMultiple(
    candidates.map((c) => c.position)
  );
  return candidates.flatMap(({ mint, position }, i) => {
    const account = accounts[i];
    return account
      ? [
          {
            position: position.toBase58(),
            mint: mint.toBase58(),
            registrar: account.registrar.toBase58(),
            amountDepositedNative: account.amountDepositedNative.toString(),
          },
        ]
      : [];
  });
};

/** Every NFT the owner holds: compressed, legacy, programmable and Core. */
export const fetchAssets = async (
  { dasUrl, hotspotCreator }: OverviewContext,
  owner: PublicKey
): Promise<DasAssetHolding[]> => {
  const holdings: DasAssetHolding[] = [];
  for (let page = 1; ; page++) {
    const { data } = await withTransientRetry(() =>
      axios.post(dasUrl, {
        jsonrpc: "2.0",
        id: "force-migrate",
        method: "getAssetsByOwner",
        params: {
          ownerAddress: owner.toBase58(),
          page,
          limit: DAS_PAGE_LIMIT,
          options: { showCollectionMetadata: true },
        },
      })
    );
    if (data.error) throw new Error(`DAS: ${data.error.message}`);
    if (!Array.isArray(data.result?.items))
      throw new Error("DAS: no result.items");
    const items: any[] = data.result.items;
    for (const item of items) {
      if (item.burnt) continue;
      const collection = item.grouping?.find(
        (g: any) => g.group_key === "collection"
      );
      holdings.push({
        id: item.id,
        interface: item.interface,
        compressed: Boolean(item.compression?.compressed),
        frozen: Boolean(item.ownership?.frozen),
        name: item.content?.metadata?.name ?? null,
        collection: collection?.group_value ?? null,
        collectionName: collection?.collection_metadata?.name || null,
        hotspot: isHotspotAsset(
          item.creators ?? [],
          collection?.group_value ?? null,
          hotspotCreator
        ),
        leafDelegate: item.ownership?.delegate ?? null,
      });
    }
    if (items.length < DAS_PAGE_LIMIT) return holdings;
  }
};

/** Welcome packs the wallet made; each holds a hotspot outside the wallet. */
const fetchWelcomePacks = async (
  { connection, welcomePackProgram }: OverviewContext,
  owner: PublicKey
): Promise<WelcomePackHolding[]> => {
  const user =
    await welcomePackProgram.account.userWelcomePacksV0.fetchNullable(
      userWelcomePacksKey(owner)[0]
    );
  if (!user || user.nextId === 0) return [];
  const keys = Array.from(
    { length: user.nextId },
    (_, i) => welcomePackKey(owner, i)[0]
  );
  type WelcomePack = Awaited<
    ReturnType<typeof welcomePackProgram.account.welcomePackV0.fetch>
  >;
  const infos = await getMultipleAccountsInfo(connection, keys);
  return keys.flatMap((key, i) => {
    const info = infos[i];
    const pack = info
      ? welcomePackProgram.coder.accounts.decode<WelcomePack>(
          "welcomePackV0",
          info.data
        )
      : null;
    return pack && info
      ? [
          {
            address: key.toBase58(),
            asset: pack.asset.toBase58(),
            lamports: lamports(info.lamports),
            rentRefund: pack.rentRefund.toBase58(),
          },
        ]
      : [];
  });
};

/** The pre task URL the migrate endpoint writes into a new fanout. */
export const preTaskUrl = (asset: string) =>
  `${HNT_REWARDS_ORACLE_URL}/v1/tuktuk/asset/${asset}`;

/** One share of a mini fanout on chain, as the run records it. */
export const splitShare = (
  wallet: PublicKey,
  share: MiniFanout["shares"][number]["share"]
): SplitShare => {
  const base = { wallet: wallet.toBase58() };
  if (share.fixed)
    return { ...base, kind: "fixed", amount: share.fixed.amount.toString() };
  if (share.share)
    return { ...base, kind: "share", amount: String(share.share.amount) };
  throw new Error(`the share of ${wallet.toBase58()} has no amount`);
};

/**
 * Where the given hotspots send HNT rewards: a live mini fanout (a split), or
 * any other non-default key. Same lookup as the migrate endpoint without a DB.
 */
const fetchRecipients = async (
  { connection, lazyDistributorProgram, miniFanoutProgram }: OverviewContext,
  owner: PublicKey,
  assets: string[]
): Promise<{ splits: SplitHolding[]; destinations: RewardDestination[] }> => {
  if (assets.length === 0) return { splits: [], destinations: [] };
  const recipients =
    await lazyDistributorProgram.account.recipientV0.fetchMultiple(
      assets.map((a) => recipientKey(HNT_LAZY_DISTRIBUTOR, new PublicKey(a))[0])
    );
  const candidates = assets.flatMap((asset, i) => {
    const destination = recipients[i]?.destination;
    return destination && !destination.equals(PublicKey.default)
      ? [{ asset, fanout: destination }]
      : [];
  });
  if (candidates.length === 0) return { splits: [], destinations: [] };
  const fanoutKeys = candidates.map((c) => c.fanout);
  // A destination may be a plain wallet: decode only mini-fanout accounts.
  const fanoutInfos = await getMultipleAccountsInfo(connection, fanoutKeys);
  const destinations: RewardDestination[] = [];
  const live = candidates.flatMap((c, i) => {
    const info = fanoutInfos[i];
    if (info?.owner.equals(miniFanoutProgram.programId)) {
      const fanout = miniFanoutProgram.coder.accounts.decode(
        "miniFanoutV0",
        info.data
      ) as MiniFanout;
      return [{ ...c, fanout, key: c.fanout, info }];
    }
    destinations.push({
      asset: c.asset,
      destination: c.fanout.toBase58(),
      kind: c.fanout.equals(owner) ? "self" : "other",
    });
    return [];
  });
  const tokenInfos = await getMultipleAccountsInfo(
    connection,
    live.map((l) => l.fanout.tokenAccount)
  );
  const splits = live.map(({ asset, fanout, key, info }, i) => {
    const tokenInfo = tokenInfos[i];
    return {
      asset,
      fanout: key.toBase58(),
      owner: fanout.owner.toBase58(),
      rentRefund: fanout.rentRefund.toBase58(),
      lamports: lamports(info.lamports),
      tokenAccountLamports: lamports(tokenInfo?.lamports ?? 0),
      tokenAmount: tokenInfo
        ? unpackAccount(fanout.tokenAccount, tokenInfo).amount.toString()
        : "0",
      numShares: fanout.shares.length,
      shares: fanout.shares.map(({ wallet, share }) =>
        splitShare(wallet, share)
      ),
      schedule: fanout.schedule,
      preTaskUrl: fanout.preTask?.remoteV0?.url ?? null,
      preTaskSigner: fanout.preTask?.remoteV0?.signer.toBase58() ?? null,
    };
  });
  return { splits, destinations };
};

/** What a claim URL claims, from its path. */
const claimKind = (url: string): ClaimKind =>
  url.includes("/v1/tuktuk/wallet/")
    ? "wallet"
    : url.includes("/v1/tuktuk/kta/")
      ? "entity"
      : "other";

/** CronJobTransactionV0: 8-byte discriminator, then id (u32), then cron_job. */
const CRON_JOB_TRANSACTION_CRON_JOB_OFFSET = 8 + 4;

/** The wallet's entity-claim cron and the claim_payer PDA that funds it. */
const fetchAutomation = async (
  { connection, cronProgram }: OverviewContext,
  owner: PublicKey
): Promise<AutomationHolding> => {
  const authority = entityCronAuthorityKey(owner)[0];
  const nameMapping = cronJobNameMappingKey(
    authority,
    ENTITY_CLAIM_CRON_NAME
  )[0];
  const claimPayer = customSignerKey(TASK_QUEUE_ID, [
    Buffer.from("claim_payer"),
    owner.toBuffer(),
  ])[0];
  type CronJobNameMapping = Awaited<
    ReturnType<typeof cronProgram.account.cronJobNameMappingV0.fetch>
  >;
  type CronJob = Awaited<
    ReturnType<typeof cronProgram.account.cronJobV0.fetch>
  >;
  const [mappingInfo, claimPayerInfo] = await getMultipleAccountsInfo(
    connection,
    [nameMapping, claimPayer]
  );
  const claimPayerLamports = lamports(claimPayerInfo?.lamports ?? 0);
  // As fetchNullable: no account, or an empty one, is none.
  if (!mappingInfo || mappingInfo.data.length === 0)
    return { cron: null, claimPayerLamports };
  const { cronJob } = cronProgram.coder.accounts.decode<CronJobNameMapping>(
    "cronJobNameMappingV0",
    mappingInfo.data
  );
  const taskReturnKeys = ["task_return_account_1", "task_return_account_2"].map(
    (seed) =>
      PublicKey.findProgramAddressSync(
        [Buffer.from(seed), cronJob.toBuffer()],
        CRON_PROGRAM_ID
      )[0]
  );
  type CronJobTransaction = Awaited<
    ReturnType<typeof cronProgram.account.cronJobTransactionV0.fetch>
  >;
  // One read of every transaction of the cron. The transaction count is not
  // read from the cron job: an attacker sets it.
  const [[cronInfo, ...taskReturnInfos], txAccounts] = await Promise.all([
    getMultipleAccountsInfo(connection, [cronJob, ...taskReturnKeys]),
    connection.getProgramAccounts(cronProgram.programId, {
      filters: [
        { memcmp: cronProgram.coder.accounts.memcmp("cronJobTransactionV0") },
        {
          memcmp: {
            offset: CRON_JOB_TRANSACTION_CRON_JOB_OFFSET,
            bytes: cronJob.toBase58(),
          },
        },
      ],
    }),
  ]);
  if (!cronInfo || cronInfo.data.length === 0)
    return { cron: null, claimPayerLamports };
  const job = cronProgram.coder.accounts.decode<CronJob>(
    "cronJobV0",
    cronInfo.data
  );
  const claims: Record<ClaimKind, number> = { wallet: 0, entity: 0, other: 0 };
  // The name mapping always refunds.
  let refund = cronInfo.lamports + mappingInfo.lamports;
  txAccounts.forEach(({ account }) => {
    const tx = cronProgram.coder.accounts.decode<CronJobTransaction>(
      "cronJobTransactionV0",
      account.data
    );
    const url = (tx.transaction as any).remoteV0?.url;
    claims[url ? claimKind(url) : "other"]++;
    refund += account.lamports;
  });
  taskReturnInfos.forEach((info) => {
    // A task return account refunds only while the cron program owns it.
    if (info && info.owner.equals(CRON_PROGRAM_ID)) refund += info.lamports;
  });
  return {
    cron: {
      cronJob: cronJob.toBase58(),
      removedFromQueue: job.removedFromQueue,
      schedule: job.schedule,
      claims,
      refundLamports: lamports(refund),
    },
    claimPayerLamports,
  };
};

/** DelegationClaimBotV0: discriminator, delegated_position, task_queue. */
const BOT_RENT_REFUND_OFFSET = 8 + 32 + 32;

/** Delegation claim bots on the wallet's positions. */
const fetchDelegationBots = async (
  { connection }: OverviewContext,
  positions: PositionHolding[]
): Promise<DelegationBotHolding[]> => {
  if (positions.length === 0) return [];
  const bots = positions.map(
    (p) =>
      delegationClaimBotKey(
        TASK_QUEUE_ID,
        delegatedPositionKey(new PublicKey(p.position))[0]
      )[0]
  );
  const infos = await getMultipleAccountsInfo(connection, bots);
  return positions.flatMap((p, i) => {
    const info = infos[i];
    return info
      ? [
          {
            position: p.position,
            bot: bots[i].toBase58(),
            rentRefund: new PublicKey(
              info.data.subarray(
                BOT_RENT_REFUND_OFFSET,
                BOT_RENT_REFUND_OFFSET + 32
              )
            ).toBase58(),
            lamports: lamports(info.lamports),
          },
        ]
      : [];
  });
};

/** Reads everything a force migration could move out of one Magic wallet. */
export const fetchWalletOverview = async (
  ctx: OverviewContext,
  owner: PublicKey
): Promise<WalletOverview> => {
  const [account, tokens, assets, welcomePacks, automation] = await Promise.all(
    [
      ctx.connection.getAccountInfo(owner),
      fetchTokens(ctx.connection, owner),
      fetchAssets(ctx, owner),
      fetchWelcomePacks(ctx, owner),
      fetchAutomation(ctx, owner),
    ]
  );
  const [positions, { splits, destinations }] = await Promise.all([
    fetchPositions(ctx, tokens),
    fetchRecipients(ctx, owner, [
      ...assets.filter((a) => a.hotspot).map((a) => a.id),
      ...welcomePacks.map((w) => w.asset),
    ]),
  ]);
  const delegationBots = await fetchDelegationBots(ctx, positions);
  return {
    lamports: lamports(account?.lamports ?? 0),
    solLocked: (account?.data.length ?? 0) > 0,
    tokens,
    assets,
    positions,
    welcomePacks,
    splits,
    rewardDestinations: destinations,
    automation,
    delegationBots,
  };
};
