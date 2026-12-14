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
  unpackMint,
} from "@solana/spl-token";
import { Connection, PublicKey } from "@solana/web3.js";
import axios from "axios";

const DAS_PAGE_LIMIT = 1000;
const MULTIPLE_ACCOUNTS_LIMIT = 100;

export type Lamports = number & { readonly __unit: "lamports" };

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
};

export type WalletOverview = {
  lamports: Lamports;
  tokens: TokenHolding[];
  assets: DasAssetHolding[];
  positions: PositionHolding[];
  welcomePacks: WelcomePackHolding[];
};

export type OverviewContext = {
  connection: Connection;
  dasUrl: string;
  vsrProgram: Awaited<ReturnType<typeof initVsr>>;
  welcomePackProgram: Awaited<ReturnType<typeof initWelcomePack>>;
  /** Verified creator of every Helium hotspot NFT. */
  hotspotCreator: PublicKey;
};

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

const fetchTokens = async (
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
          lamports: account.lamports as Lamports,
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
const fetchAssets = async (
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
    const items: any[] = data.result?.items ?? [];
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
        hotspot: (item.creators ?? []).some(
          (c: any) => c.verified && c.address === hotspotCreator.toBase58()
        ),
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
  const [packs, infos] = await Promise.all([
    welcomePackProgram.account.welcomePackV0.fetchMultiple(keys),
    getMultipleAccountsInfo(connection, keys),
  ]);
  return keys.flatMap((key, i) => {
    const pack = packs[i];
    const info = infos[i];
    return pack && info
      ? [
          {
            address: key.toBase58(),
            asset: pack.asset.toBase58(),
            lamports: info.lamports as Lamports,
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
  const [lamports, tokens, assets, welcomePacks] = await Promise.all([
    ctx.connection.getBalance(owner),
    fetchTokens(ctx.connection, owner),
    fetchAssets(ctx, owner),
    fetchWelcomePacks(ctx, owner),
  ]);
  const positions = await fetchPositions(ctx, tokens);
  return {
    lamports: lamports as Lamports,
    tokens,
    assets,
    positions,
    welcomePacks,
  };
};
