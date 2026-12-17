import { publicProcedure } from "../../../procedures";
import { planSolTransfer } from "./helpers/plan-sol-transfer";
import { carriedPreTask } from "./helpers/carried-pre-task";
import { requireSourceSigner } from "./helpers/require-source-signer";
import { rewardsDestinationReset } from "./helpers/rewards-destination-reset";
import { bubblegumLeafInstructions } from "./helpers/bubblegum-leaf-instructions";
import { planDelegateFirstGroup } from "./helpers/plan-delegate-first-group";
import { fitsOneTransaction } from "./helpers/fits-one-transaction";
import { walletClaimCronTeardown } from "./helpers/wallet-claim-cron-teardown";
import {
  fanoutCloseCreatesTokenAccount,
  sourceCanPayFanoutCloseRent,
} from "./helpers/fanout-close-token-account";
import { planCoreAssetTransfer } from "./helpers/core-asset-transfer";
import { fetchMiniFanoutAt } from "./helpers/fetch-mini-fanout-at";
import {
  planTokenTransfer,
  tokenProgramOf,
} from "./helpers/plan-token-transfer";
import {
  solTransferGroup,
  sourceCannotSendSol,
  wrappedSolLamports,
} from "./helpers/wrapped-sol-unwrap";
import { env } from "@/lib/env";
import { createSolanaConnection, getCluster, loadKeypair } from "@/lib/solana";
import { connectToDb } from "@/lib/utils/db";
import { getAssetIdFromPubkey } from "@/lib/utils/hotspot-helpers";
import {
  generateTransactionTag,
  TRANSACTION_TYPES,
} from "@/lib/utils/transaction-tags";
import { cronJobTransactions } from "@/lib/utils/cron-job-transactions";
import { getJitoTipInstruction } from "@/lib/utils/jito";
import {
  buildBundleTipDraft,
  JITO_TIP_METADATA,
  maxPackedTxs,
  shouldUseJitoBundle,
} from "@/lib/utils/jito-bundle";
import {
  ATA_SPACE,
  FANOUT_FUNDING_AMOUNT,
  getTotalTransactionFees,
  getMinWalletRentLamports,
  getRentLamports,
} from "@/lib/utils/balance-validation";
import { toTokenAmountOutput } from "@/lib/utils/token-math";
import { getHeliumLookupTable } from "@/lib/utils/build-transaction";
import { TOKEN_MINTS } from "@/lib/constants/tokens";
import { HNT_LAZY_DISTRIBUTOR_ADDRESS } from "@/lib/constants/lazy-distributor";
import {
  init as initLd,
  recipientKey,
  updateCompressionDestination,
} from "@helium/lazy-distributor-sdk";
import { init as initMiniFanout } from "@helium/mini-fanout-sdk";
import {
  init as initWelcomePack,
  userWelcomePacksKey,
  welcomePackKey,
  closeWelcomePack,
} from "@helium/welcome-pack-sdk";
import {
  init as initTuktuk,
  nextAvailableTaskIds,
  taskKey,
} from "@helium/tuktuk-sdk";
import { init as initVsr } from "@helium/voter-stake-registry-sdk";
import {
  delegatedPositionKey,
  init as initHsd,
} from "@helium/helium-sub-daos-sdk";
import { init as initProxy, proxyAssignmentKey } from "@helium/nft-proxy-sdk";
import { cronJobNameMappingKey, init as initCron } from "@helium/cron-sdk";
import {
  entityCronAuthorityKey,
  init as initHplCrons,
} from "@helium/hpl-crons-sdk";
import { ENTITY_CLAIM_CRON_NAME } from "@/lib/utils/automation-helpers";
import {
  fetchRegistrarsByKey,
  getPositionsForOwner,
  type OwnedPosition,
} from "@/server/api/routers/governance/procedures/helpers";
import {
  batchInstructionsToTxsWithPriorityFee,
  chunks,
  getAddressLookupTableAccounts,
  getAsset,
  getAssetProof,
  HNT_MINT,
  proofArgsAndAccounts,
  toVersionedTx,
  type TransactionDraft,
  type TransactionSigning,
} from "@helium/spl-utils";
import { PROGRAM_ID as BUBBLEGUM_PROGRAM_ID } from "@metaplex-foundation/mpl-bubblegum";
import {
  AddressLookupTableAccount,
  PublicKey,
  SystemProgram,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";
import {
  createCloseAccountInstruction,
  getAssociatedTokenAddressSync,
  unpackAccount,
  NATIVE_MINT,
} from "@solana/spl-token";
import BN from "bn.js";
import {
  createRateLimiter,
  getClientIp,
  parseRateLimit,
} from "@/lib/utils/rate-limit";
import { preTaskUrl, TASK_QUEUE_ID } from "@/lib/constants/tuktuk";
import { AssetOwner, HotspotOwnership } from "@/lib/models/hotspot";
import { Recipient } from "@/lib/models/recipient";
import { MiniFanout } from "@/lib/models/mini-fanout";

// The server keypair pays; the user's wallet co-signs and may append guard
// ixs (see withPriorityFees), so these txs stay on v0 with no derived limit.
const MIGRATION_SIGNING: TransactionSigning = {
  feePayer: "keypair",
  coSigners: ["wallet"],
};

const MEMO_PROGRAM_ID = new PublicKey(
  "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr"
);

const RATE_LIMIT_WINDOW_MS = 60 * 60 * 1000;

const migrationPairRateLimiter = createRateLimiter({
  windowMs: RATE_LIMIT_WINDOW_MS,
  max: () => parseRateLimit(process.env.MIGRATION_RATE_LIMIT_PER_PAIR, 30),
});
const migrationIpRateLimiter = createRateLimiter({
  windowMs: RATE_LIMIT_WINDOW_MS,
  max: () => parseRateLimit(process.env.MIGRATION_RATE_LIMIT_PER_IP, 60),
});

async function getBubblegumAuthorityPDA(
  merkleRollPubKey: PublicKey
): Promise<PublicKey> {
  const [bubblegumAuthorityPDAKey] = await PublicKey.findProgramAddress(
    [merkleRollPubKey.toBuffer()],
    BUBBLEGUM_PROGRAM_ID
  );
  return bubblegumAuthorityPDAKey;
}

export const migrate = publicProcedure.migration.migrate.handler(
  async ({ input, errors, context }) => {
    const { sourceWallet, destinationWallet, hotspots, tokens, coreAssets } =
      input;

    // Rate limit per wallet pair and per client IP. Pair is checked first; on a
    // trip we skip the IP check so a rejected request doesn't consume IP budget.
    // Both keys are ultimately caller-influenced (wallets are free to generate;
    // the IP key depends on the ingress's XFF handling) and the limiter is
    // per-process, so this is a courtesy throttle, not an abuse boundary.
    const clientIp = getClientIp(context.reqHeaders ?? new Headers());
    if (
      !migrationPairRateLimiter(`${sourceWallet}:${destinationWallet}`) ||
      !migrationIpRateLimiter(clientIp)
    ) {
      throw errors.RATE_LIMITED();
    }

    const sourcePubkey = new PublicKey(sourceWallet);
    const destPubkey = new PublicKey(destinationWallet);

    if (sourcePubkey.equals(destPubkey)) {
      throw errors.BAD_REQUEST({
        message: "Source and destination wallets must be different",
      });
    }
    // Off-curve destinations (PDAs, exchange sub-accounts) can never sign, so
    // assets sent there — including years-locked governance positions — are
    // unrecoverable. Almost always a pasted-wrong address; reject outright.
    if (!PublicKey.isOnCurve(destPubkey.toBytes())) {
      throw errors.BAD_REQUEST({
        message:
          "Destination must be a standard wallet address (on-curve public key)",
      });
    }

    if (!env.FEE_PAYER_WALLET_PATH) {
      throw errors.BAD_REQUEST({
        message: "Fee payer wallet not configured",
      });
    }

    const feePayerKeypair = loadKeypair(env.FEE_PAYER_WALLET_PATH);
    const feePayer = feePayerKeypair.publicKey;
    // Every returned tx is signed by the fee payer. A source equal to the fee
    // payer would make it sign a sweep of its own balance to the destination.
    if (sourcePubkey.equals(feePayer)) {
      throw errors.BAD_REQUEST({
        message: "Source wallet must not be the fee payer",
      });
    }
    // A destination equal to the fee payer parks assets in a wallet the guard
    // above bars as a source, so nothing could move them back out through this
    // route. Keep it symmetric.
    if (destPubkey.equals(feePayer)) {
      throw errors.BAD_REQUEST({
        message: "Destination wallet must not be the fee payer",
      });
    }

    const { connection } = createSolanaConnection(sourceWallet);
    // Provider with fee payer as wallet — used for batching (feePayer = provider.wallet.publicKey)
    const { provider } = createSolanaConnection(feePayer.toBase58());
    const assetEndpoint = env.ASSET_ENDPOINT || connection.rpcEndpoint;

    const warnings: string[] = [];
    // Hotspots this call leaves out on purpose, for manual migration.
    const manualHotspots: { entityKey: string; reason: string }[] = [];
    const leaveForManualMigration = (entityKey: string, reason: string) => {
      manualHotspots.push({ entityKey, reason });
      warnings.push(
        `Hotspot ${entityKey}: ${reason} Left this hotspot out of this call. Migrate it manually.`
      );
    };
    // Tokens and MPL Core assets this call skips and a retry cannot move.
    const manualAssets: {
      id: string;
      kind: "token" | "core";
      reason: string;
    }[] = [];

    // Token transfers (first in the batch). Each token's create/transfer/close
    // instructions form one group so the batcher keeps them in a single tx — a
    // fee-payer-funded dest ATA can never land in a client-submittable tx
    // without its offsetting source-ATA close. The originating input token is
    // kept alongside so tokens that don't fit the bundle can be echoed back
    // via nextParams.
    interface TokenWork {
      token: { mint: string; amount: string };
      group: TransactionInstruction[];
    }
    const tokenWorkList: TokenWork[] = [];
    // VSR governance position transfers (after tokens). Each position's
    // transfer/close pair is grouped for the same reason.
    const positionTransferGroups: TransactionInstruction[][] = [];
    // Simple hotspot transfers tracked per-hotspot for incremental batching
    interface SimpleHotspotWork {
      hotspotPubkey: string;
      instructions: TransactionInstruction[];
    }
    const simpleHotspotWorkList: SimpleHotspotWork[] = [];

    interface SplitHotspotWork {
      hotspotPubkey: string;
      groups: TransactionInstruction[][]; // close, create, transfer groups
    }
    const splitHotspotWorkList: SplitHotspotWork[] = [];

    // 3c. Token Transfers
    // One live-balance read serves both the SOL sweep and the split-hotspot
    // rent check. The SOL sweep is planned after the hotspot loop, because it
    // must keep back the HNT token account rent the source pays when a fanout
    // close creates that account.
    const sourceLamports = BigInt(await connection.getBalance(sourcePubkey));
    let solWork: {
      token: TokenWork["token"];
      index: number;
      /** What the close of the source's wrapped SOL account gives it. */
      unwrapLamports: bigint;
    } | null = null;
    const seenTokenMints = new Set<string>();
    for (const token of tokens) {
      // A duplicate mint would build a second transfer against the source ATA
      // the first group just closed, failing the whole tx.
      if (seenTokenMints.has(token.mint)) continue;
      seenTokenMints.add(token.mint);

      const isSol = token.mint === TOKEN_MINTS.WSOL;

      if (isSol) {
        // Wrapped SOL moves as SOL: the source closes its wrapped SOL account
        // to itself, and the transfer takes those lamports with it.
        const unwrapLamports = wrappedSolLamports(
          sourcePubkey,
          await connection.getAccountInfo(
            getAssociatedTokenAddressSync(NATIVE_MINT, sourcePubkey, true)
          )
        );
        const requested = BigInt(token.amount);
        if (requested <= BigInt(0) && unwrapLamports === BigInt(0)) continue;
        // Planned after the hotspot loop, at this place in the token order.
        solWork = { token, index: tokenWorkList.length, unwrapLamports };
      } else {
        const mintKey = new PublicKey(token.mint);
        const mintAccount = await connection.getAccountInfo(mintKey);
        const tokenProgram = tokenProgramOf(mintAccount);
        if (!mintAccount || !tokenProgram) {
          warnings.push(
            `Skipping ${token.mint}: not a supported SPL token mint`
          );
          continue;
        }

        // The client-supplied amount is advisory for tokens: we always move
        // the full on-chain balance and close the source ATA. Its rent refund
        // makes the migration rent-neutral for the fee payer when the fee
        // payer creates the dest ATA.
        // Fetch state BEFORE pushing any instruction — a frozen or empty account
        // must not leave the fee payer paying unrefunded dest-ATA rent.
        const [sourceAccount, destinationAccount] =
          await connection.getMultipleAccountsInfo(
            [sourcePubkey, destPubkey].map((owner) =>
              getAssociatedTokenAddressSync(mintKey, owner, true, tokenProgram)
            )
          );
        const { group, warning, manualReason } = planTokenTransfer({
          feePayer,
          source: sourcePubkey,
          destination: destPubkey,
          mint: mintKey,
          tokenProgram,
          mintAccount,
          sourceAccount,
          destinationAccount,
        });
        if (warning) warnings.push(warning);
        if (manualReason) {
          manualAssets.push({
            id: token.mint,
            kind: "token",
            reason: manualReason,
          });
        }
        if (group) tokenWorkList.push({ token, group });
      }
    }

    // 3c-1. MPL Core asset transfers. The program refuses the transfer of a
    // frozen or plugin-locked asset, and one refused transfer fails its whole
    // bundle. A simulation of each transfer alone finds those assets first.
    interface CoreAssetWork {
      asset: string;
      group: TransactionInstruction[];
    }
    const coreAssetWorkList: CoreAssetWork[] = [];
    const transferFails = async (instruction: TransactionInstruction) => {
      const simulation = await connection.simulateTransaction(
        new VersionedTransaction(
          new TransactionMessage({
            payerKey: feePayer,
            recentBlockhash: PublicKey.default.toBase58(),
            instructions: [instruction],
          }).compileToV0Message()
        ),
        { sigVerify: false, replaceRecentBlockhash: true }
      );
      return simulation.value.err !== null;
    };
    const coreAssetKeys = [...new Set(coreAssets)];
    const coreAssetAccounts = (
      await Promise.all(
        chunks(coreAssetKeys, 100).map((keys) =>
          connection.getMultipleAccountsInfo(
            keys.map((key) => new PublicKey(key))
          )
        )
      )
    ).flat();
    for (const [index, asset] of coreAssetKeys.entries()) {
      const { instruction, warning, manualReason } =
        await planCoreAssetTransfer({
          asset: new PublicKey(asset),
          account: coreAssetAccounts[index],
          feePayer,
          source: sourcePubkey,
          destination: destPubkey,
          transferFails,
        });
      if (warning) warnings.push(warning);
      if (manualReason) {
        manualAssets.push({ id: asset, kind: "core", reason: manualReason });
      }
      if (instruction) coreAssetWorkList.push({ asset, group: [instruction] });
    }

    // 3c-2. Governance (VSR) position transfers. Enumerate every position the
    // source wallet owns (registrar-agnostic) and transfer each to the
    // destination. Enumeration re-reads on-chain state on every paginated call,
    // so already-migrated positions naturally drop out on subsequent calls.
    const vsrProgram = await initVsr(provider);
    const ownedPositions = await getPositionsForOwner({
      connection,
      vsrProgram,
      owner: sourcePubkey,
    });
    const sourceAtas = ownedPositions.map(({ mint }) =>
      getAssociatedTokenAddressSync(mint, sourcePubkey, true)
    );
    const destTokenAtas = ownedPositions.map(({ mint }) =>
      getAssociatedTokenAddressSync(mint, destPubkey, true)
    );
    // Enumeration can lag on-chain state (stale RPC index); confirm each source
    // ATA still holds the position NFT before building instructions, otherwise
    // TransferPositionV0 fails the whole batch with 3012. The destination ATA
    // is fetched too: a stale read can still show the NFT at the source after
    // a prior migration, and rebuilding the transfer would fail on the frozen
    // destination ATA. Batched into one fetch rather than a serial round trip
    // per position. getMultipleAccounts is capped at 100 keys per RPC call.
    const ataInfos = (
      await Promise.all(
        chunks([...sourceAtas, ...destTokenAtas], 100).map((c) =>
          connection.getMultipleAccountsInfo(c)
        )
      )
    ).flat();
    const sourceAtaInfos = ataInfos.slice(0, sourceAtas.length);
    const destAtaInfos = ataInfos.slice(sourceAtas.length);
    const migratingPositions: OwnedPosition[] = [];
    for (let i = 0; i < ownedPositions.length; i++) {
      const owned = ownedPositions[i];
      const { mint, position } = owned;
      const sourceAta = sourceAtas[i];
      // A malformed/foreign account at an ATA address is treated as absent,
      // matching the previous getAccount(...).catch(() => null) behavior.
      const tryUnpack = (ata: PublicKey, info: (typeof ataInfos)[number]) => {
        try {
          return info ? unpackAccount(ata, info) : null;
        } catch {
          return null;
        }
      };
      const sourceAtaInfo = tryUnpack(sourceAta, sourceAtaInfos[i]);
      if (!sourceAtaInfo || sourceAtaInfo.amount !== BigInt(1)) {
        continue;
      }
      // A frozen destination ATA holding the NFT proves the position already
      // arrived (only transferPositionV0 freezes it); the source read above
      // was stale. Skip instead of building a transfer that would fail.
      const destAtaInfo = tryUnpack(destTokenAtas[i], destAtaInfos[i]);
      if (destAtaInfo?.isFrozen && destAtaInfo.amount === BigInt(1)) {
        continue;
      }
      migratingPositions.push(owned);
      positionTransferGroups.push([
        await vsrProgram.methods
          .transferPositionV0()
          .accountsPartial({
            payer: feePayer,
            position,
            mint,
            from: sourcePubkey,
            to: destPubkey,
          })
          .instruction(),
        // The transfer leaves the source ATA empty and thawed; closing it
        // refunds rent to the fee payer, keeping the migration rent-neutral.
        createCloseAccountInstruction(sourceAta, feePayer, sourcePubkey),
      ]);
    }

    // Live governance attachments survive the NFT transfer silently: an
    // assigned proxy keeps voting the position's weight until revoked, and
    // delegation reward automation set up from the old wallet stops working.
    // Neither blocks the transfer, so surface warnings instead.
    if (migratingPositions.length > 0) {
      const hsdProgram = await initHsd(provider);
      const delegatedAccs =
        await hsdProgram.account.delegatedPositionV0.fetchMultiple(
          migratingPositions.map((p) => delegatedPositionKey(p.position)[0])
        );
      const delegatedCount = delegatedAccs.filter((acc) => acc !== null).length;
      if (delegatedCount > 0) {
        warnings.push(
          `${delegatedCount} governance position(s) are delegated. Delegation follows the position to the new wallet, but any automated reward claiming set up from the old wallet will stop — claim or re-delegate from the new wallet.`
        );
      }

      // Registrars are shared across positions — fetch each unique one once to
      // resolve its proxy config.
      const registrarByKey = await fetchRegistrarsByKey(
        vsrProgram,
        migratingPositions
      );

      const assignmentKeys = migratingPositions
        .map(({ mint, account: acc }) => {
          const proxyConfig = registrarByKey.get(
            acc.registrar.toBase58()
          )?.proxyConfig;
          return proxyConfig
            ? proxyAssignmentKey(proxyConfig, mint, PublicKey.default)[0]
            : null;
        })
        .filter((key): key is PublicKey => key !== null);
      if (assignmentKeys.length > 0) {
        const proxyProgram = await initProxy(provider);
        const assignments =
          await proxyProgram.account.proxyAssignmentV0.fetchMultiple(
            assignmentKeys
          );
        const proxiedCount = assignments.filter(
          (acc) => acc && !acc.nextVoter.equals(PublicKey.default)
        ).length;
        if (proxiedCount > 0) {
          warnings.push(
            `${proxiedCount} governance position(s) have an active voting proxy that survives migration and keeps voting their weight until revoked. Revoke or reassign the proxy from the new wallet if this is not intended.`
          );
        }
      }
    }

    // 3d. Hotspot Transfers
    const ldProgram = await initLd(provider);
    const miniFanoutProgram = await initMiniFanout(provider);
    const tuktukProgram = await initTuktuk(provider);
    // closeMiniFanoutV0 creates the owner's token account for the fanout's
    // mint, with the owner as payer, when it does not exist. The source pays
    // that rent at most once per mint in a call, because later closes reuse
    // the account. These hold the mints of the closes in this call and the
    // rent the source pays for them.
    const fanoutCloseMints = new Set<string>();
    let fanoutCloseRentLamports = BigInt(0);
    // Read at most once, for the first group that needs a size check.
    let lookupTables: AddressLookupTableAccount[] | undefined;
    const sizeCheckLookupTables = async () =>
      (lookupTables ??= await getAddressLookupTableAccounts(connection, [
        getHeliumLookupTable(),
      ]));

    for (const hotspotPubkey of hotspots) {
      const assetId = await getAssetIdFromPubkey(hotspotPubkey);
      if (!assetId) {
        throw errors.NOT_FOUND({
          message: `Hotspot not found: ${hotspotPubkey}`,
        });
      }

      const assetPubkey = new PublicKey(assetId);

      // Detect mini fanout
      let miniFanoutAccount: any = null;
      let miniFanoutKey: PublicKey | null = null;
      let recipientAcc: any = null;
      const [recipientK] = recipientKey(
        new PublicKey(HNT_LAZY_DISTRIBUTOR_ADDRESS),
        assetPubkey
      );

      if (env.NO_PG === "true") {
        // On-chain lookup
        recipientAcc =
          await ldProgram.account.recipientV0.fetchNullable(recipientK);
        if (
          recipientAcc &&
          !recipientAcc.destination.equals(PublicKey.default)
        ) {
          const destKey = recipientAcc.destination;
          miniFanoutAccount = await fetchMiniFanoutAt(
            miniFanoutProgram,
            connection,
            destKey
          );
          if (miniFanoutAccount) {
            miniFanoutKey = destKey;
          }
        }
      } else {
        await connectToDb();
        const assetOwner = await AssetOwner.findOne({
          where: { asset: assetId },
          include: [
            {
              model: Recipient,
              as: "recipient",
              required: false,
              include: [
                {
                  model: MiniFanout,
                  as: "split",
                  required: false,
                },
              ],
            },
          ],
        });

        if (assetOwner?.recipient?.split) {
          miniFanoutKey = new PublicKey(assetOwner.recipient.split.address);
          miniFanoutAccount =
            await miniFanoutProgram.account.miniFanoutV0.fetchNullable(
              miniFanoutKey
            );
        }

        // Also fetch recipient on-chain if not found via DB
        if (!recipientAcc) {
          recipientAcc =
            await ldProgram.account.recipientV0.fetchNullable(recipientK);
        }

        // The database can lag the chain: a split it does not know of yet is
        // still the recipient destination on chain.
        if (
          !assetOwner?.recipient?.split &&
          recipientAcc &&
          !recipientAcc.destination.equals(PublicKey.default)
        ) {
          const destKey = recipientAcc.destination;
          miniFanoutAccount = await fetchMiniFanoutAt(
            miniFanoutProgram,
            connection,
            destKey
          );
          if (miniFanoutAccount) {
            miniFanoutKey = destKey;
          }
        }
      }

      // Get cNFT proof for transfer
      const { asset, args, accounts, remainingAccounts } =
        await proofArgsAndAccounts({
          connection,
          assetId: assetPubkey,
          assetEndpoint,
        });

      if (!asset) {
        throw errors.NOT_FOUND({
          message: `Asset not found: ${assetId}`,
        });
      }

      const leafOwner =
        typeof asset.ownership.owner === "string"
          ? new PublicKey(asset.ownership.owner)
          : asset.ownership.owner;

      // Idempotency: skip if already transferred to destination
      if (leafOwner.equals(destPubkey)) continue;

      const leafDelegate = asset.ownership.delegate
        ? typeof asset.ownership.delegate === "string"
          ? new PublicKey(asset.ownership.delegate)
          : asset.ownership.delegate
        : leafOwner;

      const merkleTree = accounts.merkleTree;
      const treeAuthority = await getBubblegumAuthorityPDA(merkleTree);

      // If the source wallet doesn't own this hotspot, check if it's in a welcome pack
      let welcomePackCloseIx: TransactionInstruction | null = null;
      if (!leafOwner.equals(sourcePubkey)) {
        const wpProgram = await initWelcomePack(provider);
        const [userWelcomePacksK] = userWelcomePacksKey(sourcePubkey);
        const userWelcomePacksAcc =
          await wpProgram.account.userWelcomePacksV0.fetchNullable(
            userWelcomePacksK
          );

        let foundWelcomePack = false;
        if (userWelcomePacksAcc) {
          for (let i = 0; i < (userWelcomePacksAcc.nextId || 0); i++) {
            const [wpKey] = welcomePackKey(sourcePubkey, i);
            const wp =
              await wpProgram.account.welcomePackV0.fetchNullable(wpKey);
            if (wp && wp.asset.equals(assetPubkey)) {
              const { instruction: ix } = await (
                await closeWelcomePack({
                  program: wpProgram,
                  welcomePack: wpKey,
                  getAssetFn: (_, id) => getAsset(assetEndpoint, id),
                  getAssetProofFn: (_, id) => getAssetProof(assetEndpoint, id),
                })
              ).prepare();
              welcomePackCloseIx = ix;
              foundWelcomePack = true;
              break;
            }
          }
        }

        if (!foundWelcomePack) {
          throw errors.BAD_REQUEST({
            message: `Hotspot ${hotspotPubkey}(${
              asset.content.metadata.name
            }) is owned by ${leafOwner.toBase58()}, not your wallet. It may be in a welcome pack that could not be resolved — try closing the welcome pack first, then migrate.`,
          });
        }
      }

      // After closing a welcome pack, the owner becomes sourcePubkey
      const effectiveLeafOwner = welcomePackCloseIx ? sourcePubkey : leafOwner;
      const effectiveLeafDelegate = welcomePackCloseIx
        ? sourcePubkey
        : leafDelegate;
      const leafIxs = bubblegumLeafInstructions({
        treeAuthority,
        leafOwner: effectiveLeafOwner,
        merkleTree,
        proofAccounts: remainingAccounts,
        args,
      });
      // Names the delegate that is on the leaf now.
      const transferIx = () =>
        leafIxs.transfer({
          leafDelegate: effectiveLeafDelegate,
          newLeafOwner: destPubkey,
        });
      // The group's instructions, or null when the hotspot is left for
      // manual migration.
      const delegateFirstGroup = async (
        destinationUpdate: TransactionInstruction
      ): Promise<TransactionInstruction[] | null> => {
        const plan = planDelegateFirstGroup({
          leaf: leafIxs,
          leafDelegate: effectiveLeafDelegate,
          source: sourcePubkey,
          destinationUpdate,
          newLeafOwner: destPubkey,
          feePayer,
          addressLookupTables: await sizeCheckLookupTables(),
          signing: MIGRATION_SIGNING,
        });
        switch (plan.kind) {
          case "manual":
            leaveForManualMigration(hotspotPubkey, plan.reason);
            return null;
          case "emit":
            return plan.instructions;
        }
      };
      // The group, or null when it does not fit one transaction and the
      // hotspot is left for manual migration.
      const transferGroup = async (
        instructions: TransactionInstruction[]
      ): Promise<TransactionInstruction[] | null> => {
        if (
          fitsOneTransaction({
            instructions,
            feePayer,
            addressLookupTables: await sizeCheckLookupTables(),
            signing: MIGRATION_SIGNING,
          })
        ) {
          return instructions;
        }
        leaveForManualMigration(
          hotspotPubkey,
          "the reset and transfer do not fit one transaction."
        );
        return null;
      };

      if (miniFanoutAccount && miniFanoutKey) {
        const fanoutMint: PublicKey = miniFanoutAccount.mint;
        // The rent this hotspot's close adds. The call reserves it only when
        // the hotspot stays in the call.
        let newCloseRentLamports: bigint | null = null;
        if (!fanoutCloseMints.has(fanoutMint.toBase58())) {
          const rentLamports = (await fanoutCloseCreatesTokenAccount(
            connection,
            {
              mint: fanoutMint,
              owner: sourcePubkey,
              transferredMints: tokenWorkList.map((w) => w.token.mint),
            }
          ))
            ? BigInt(await getRentLamports(connection, ATA_SPACE))
            : BigInt(0);
          if (
            !sourceCanPayFanoutCloseRent({
              sourceLamports,
              reservedLamports: fanoutCloseRentLamports,
              rentLamports,
              minWalletLamports: BigInt(
                await getMinWalletRentLamports(connection)
              ),
              solTransfer: solWork ? "requested" : "none",
            })
          ) {
            const reason = `Source wallet needs ${fanoutCloseRentLamports + rentLamports} lamports to close the fanout for hotspot ${hotspotPubkey}. Skipped this hotspot. Add SOL to the source wallet and migrate it again.`;
            warnings.push(reason);
            manualHotspots.push({ entityKey: hotspotPubkey, reason });
            continue;
          }
          newCloseRentLamports = rentLamports;
        }

        // Hotspot WITH mini fanout — collect all 3 groups per-hotspot
        // so we can enforce atomicity (all groups in the same Jito bundle)
        const groups: TransactionInstruction[][] = [];

        // Sub-group 1: close welcome pack (if needed) + close old fanout
        const closeGroup: TransactionInstruction[] = [];
        if (welcomePackCloseIx) {
          closeGroup.push(welcomePackCloseIx);
        }
        const task = miniFanoutAccount.nextTask.equals(miniFanoutKey)
          ? null
          : await tuktukProgram.account.taskV0.fetchNullable(
              miniFanoutAccount.nextTask
            );
        const preTask =
          miniFanoutAccount.preTask &&
          !miniFanoutAccount.nextPreTask.equals(miniFanoutKey)
            ? await tuktukProgram.account.taskV0.fetchNullable(
                miniFanoutAccount.nextPreTask
              )
            : null;
        closeGroup.push(
          await miniFanoutProgram.methods
            .closeMiniFanoutV0()
            .accounts({
              miniFanout: miniFanoutKey,
              owner: sourcePubkey,
              taskRentRefund: task?.rentRefund || feePayer,
            })
            .remainingAccounts(
              preTask
                ? [
                    {
                      pubkey: preTask.rentRefund,
                      isWritable: true,
                      isSigner: false,
                    },
                  ]
                : []
            )
            .instruction()
        );
        groups.push(closeGroup);

        // Sub-group 2: create new fanout + fund + schedule. The memo makes the
        // source a required signer, like every other migration transaction.
        const newShares = miniFanoutAccount.shares.map((share: any) => ({
          ...share,
          wallet: share.wallet.equals(sourcePubkey) ? destPubkey : share.wallet,
        }));
        const { instruction: initIx, pubkeys } = await miniFanoutProgram.methods
          .initializeMiniFanoutV0({
            seed: assetPubkey.toBuffer(),
            shares: newShares,
            schedule: miniFanoutAccount.schedule,
            preTask: carriedPreTask({
              preTask: miniFanoutAccount.preTask,
              url: preTaskUrl(assetId),
              signer: new PublicKey(env.ORACLE_SIGNER),
            }),
          })
          .accounts({
            payer: feePayer,
            owner: destPubkey,
            taskQueue: TASK_QUEUE_ID,
            rentRefund: feePayer,
            mint: HNT_MINT,
          })
          .prepare();
        const taskQueueAcc =
          await tuktukProgram.account.taskQueueV0.fetchNullable(TASK_QUEUE_ID);
        const [taskId, preTaskId] = nextAvailableTaskIds(
          taskQueueAcc!.taskBitmap,
          2,
          false,
          taskQueueAcc!.capacity
        );
        const scheduleIx = await (
          await miniFanoutProgram.methods
            .scheduleTaskV0({
              program: miniFanoutProgram,
              miniFanout: pubkeys.miniFanout!,
              taskId,
              preTaskId,
            })
            .accounts({
              taskQueue: TASK_QUEUE_ID,
              payer: feePayer,
              miniFanout: pubkeys.miniFanout!,
              task: taskKey(TASK_QUEUE_ID, taskId)[0],
              preTask: taskKey(TASK_QUEUE_ID, preTaskId)[0],
              nextTask: pubkeys.miniFanout!,
              nextPreTask: pubkeys.miniFanout!,
            })
        ).instruction();
        groups.push([
          initIx,
          SystemProgram.transfer({
            fromPubkey: feePayer,
            toPubkey: pubkeys.miniFanout!,
            lamports: FANOUT_FUNDING_AMOUNT,
          }),
          scheduleIx,
          new TransactionInstruction({
            programId: MEMO_PROGRAM_ID,
            keys: [{ pubkey: sourcePubkey, isSigner: true, isWritable: false }],
            data: Buffer.alloc(0),
          }),
        ]);

        // Sub-group 3: update destination + transfer cNFT
        const setRecipientIx = await (
          await updateCompressionDestination({
            program: ldProgram,
            assetId: assetPubkey,
            lazyDistributor: new PublicKey(HNT_LAZY_DISTRIBUTOR_ADDRESS),
            destination: pubkeys.miniFanout!,
            assetEndpoint,
          })
        ).instruction();
        // The lazy distributor verifies the leaf with its owner as the
        // delegate, so a source that is not the delegate first takes the role.
        const destinationGroup = effectiveLeafDelegate.equals(sourcePubkey)
          ? await transferGroup([setRecipientIx, transferIx()])
          : await delegateFirstGroup(setRecipientIx);
        if (!destinationGroup) continue;
        groups.push(destinationGroup);

        if (newCloseRentLamports !== null) {
          fanoutCloseMints.add(fanoutMint.toBase58());
          fanoutCloseRentLamports += newCloseRentLamports;
        }
        splitHotspotWorkList.push({ hotspotPubkey, groups });
      } else {
        // Simple hotspot transfer (close welcome pack first if needed, then transfer)
        const ixs: TransactionInstruction[] = [];
        if (welcomePackCloseIx) {
          ixs.push(welcomePackCloseIx);
        }
        const resetIx = () =>
          ldProgram.methods
            .updateCompressionDestinationV0({ ...args })
            .accountsPartial({
              ...accounts,
              owner: effectiveLeafOwner,
              recipient: recipientK,
              destination: PublicKey.default,
            })
            .remainingAccounts(remainingAccounts)
            .instruction();
        // The source signs the reset, so it runs before the leaf leaves the
        // source. A welcome-pack close sets the default destination itself.
        switch (
          rewardsDestinationReset({
            destination: welcomePackCloseIx
              ? PublicKey.default
              : (recipientAcc?.destination ?? null),
            source: sourcePubkey,
            leafDelegate: effectiveLeafDelegate,
          })
        ) {
          case "reset": {
            const group = await transferGroup([await resetIx(), transferIx()]);
            if (!group) continue;
            ixs.push(...group);
            break;
          }
          case "delegate-then-reset": {
            const group = await delegateFirstGroup(await resetIx());
            if (!group) continue;
            ixs.push(...group);
            break;
          }
          case "keep":
            ixs.push(transferIx());
            break;
        }
        simpleHotspotWorkList.push({ hotspotPubkey, instructions: ixs });
      }
    }

    // SOL transfer: planned after the hotspot loop so it keeps back the token
    // account rent of the fanout closes in this call.
    if (
      solWork &&
      sourceCannotSendSol(await connection.getAccountInfo(sourcePubkey))
    ) {
      warnings.push(
        "Skipping SOL transfer: the source wallet account carries data (for example, it is a nonce account), so the system program refuses a transfer from it"
      );
    } else if (solWork) {
      const { lamports, warning } = planSolTransfer(
        BigInt(solWork.token.amount) + solWork.unwrapLamports,
        sourceLamports + solWork.unwrapLamports,
        fanoutCloseRentLamports,
        BigInt(await getMinWalletRentLamports(connection))
      );
      if (warning) warnings.push(warning);
      if (lamports !== null) {
        tokenWorkList.splice(solWork.index, 0, {
          token: solWork.token,
          group: solTransferGroup({
            source: sourcePubkey,
            destination: destPubkey,
            lamports,
            unwrap:
              solWork.unwrapLamports > BigInt(0)
                ? "wrapped-sol-account"
                : "none",
          }),
        });
      }
    }

    // 3e. Non-Owner Split Recipient Detection (DB only)
    if (env.NO_PG !== "true") {
      await connectToDb();

      const nonOwnerSplits = await HotspotOwnership.findAll({
        where: {
          destination: sourceWallet,
        },
        include: [
          {
            model: Recipient,
            as: "recipient",
            required: true,
            include: [
              {
                model: MiniFanout,
                as: "split",
                required: true,
              },
            ],
          },
        ],
      });

      // Filter to splits where source wallet is a recipient but NOT the asset owner
      const nonOwnerRecipientSplits = nonOwnerSplits.filter(
        (ho) => ho.assetOwner !== sourceWallet
      );

      if (nonOwnerRecipientSplits.length > 0) {
        warnings.push(
          `You are a recipient of reward splits on hotspots you don't own. Contact your Deployer to update the split to send to your new wallet ${destinationWallet}. Come back after they've done that.`
        );
      }
    }

    // 3f. Wallet-claim cron teardown. A claim by wallet pays nothing after the
    // move, so the source closes its cron. The rent and the crank funding of
    // the closed accounts go to the destination wallet. The cron program makes
    // rent_refund sign when it removes a cron transaction, and the destination
    // never signs: that rent goes to the source, which sends the same lamports
    // on to the destination in the same transaction.
    const cronTeardownGroups: TransactionInstruction[][] = [];
    const cronProgram = await initCron(provider);
    const cronAuthority = entityCronAuthorityKey(sourcePubkey)[0];
    const cronJobNameMapping = cronJobNameMappingKey(
      cronAuthority,
      ENTITY_CLAIM_CRON_NAME
    )[0];
    const cronJobNameMappingAcc =
      await cronProgram.account.cronJobNameMappingV0.fetchNullable(
        cronJobNameMapping
      );
    if (cronJobNameMappingAcc) {
      const cronJob = cronJobNameMappingAcc.cronJob;
      const cronTxs = await cronJobTransactions(
        connection,
        cronProgram,
        cronJob
      );
      const cronTxById = new Map(
        cronTxs.map((cronTx) => [cronTx.tx.id, cronTx])
      );
      const teardown = walletClaimCronTeardown(
        cronTxs.map(({ tx }) => ({
          id: tx.id,
          url: tx.transaction.remoteV0?.url ?? null,
        }))
      );
      if (teardown) {
        const hplCronsProgram = await initHplCrons(provider);
        const removeIxs = async (id: number) => {
          const cronTx = cronTxById.get(id)!;
          return [
            await hplCronsProgram.methods
              .removeEntityFromCronV0({ index: id })
              .accounts({
                cronJob,
                rentRefund: sourcePubkey,
                userAuthority: sourcePubkey,
                cronJobTransaction: cronTx.pubkey,
              })
              .instruction(),
            SystemProgram.transfer({
              fromPubkey: sourcePubkey,
              toPubkey: destPubkey,
              lamports: cronTx.lamports,
            }),
          ];
        };
        for (const id of teardown.removeFirst) {
          cronTeardownGroups.push(await removeIxs(id));
        }
        cronTeardownGroups.push([
          ...(await removeIxs(teardown.removeWithClose)),
          await hplCronsProgram.methods
            .closeEntityClaimCronV0()
            .accounts({
              payer: feePayer,
              cronJob,
              rentRefund: destPubkey,
              userAuthority: sourcePubkey,
              cronJobNameMapping,
            })
            .instruction(),
        ]);
      }
    }

    // 3g. Incremental batching + Jito tip + Sign
    const lut = getHeliumLookupTable();
    const cluster = getCluster();
    const packBudget = maxPackedTxs(cluster);

    // Work with TransactionDrafts (instructions + metadata) until the very end,
    // so we can append a Jito tip transaction before converting to VersionedTransaction.
    const allDrafts: TransactionDraft[] = [];
    const txMetadata: {
      type: string;
      description: string;
    }[] = [];

    const batchOpts = {
      addressLookupTableAddresses: [lut],
      commitment: "finalized" as const,
      signing: MIGRATION_SIGNING,
    };

    const addDrafts = (drafts: TransactionDraft[], description: string) => {
      for (const draft of drafts) {
        allDrafts.push(draft);
        txMetadata.push({ type: TRANSACTION_TYPES.MIGRATION, description });
      }
    };

    // Incrementally include instruction groups until batching one more would
    // push the bundle past maxTxs. Groups are indivisible (fee-payer-funded
    // create/close pairs), so exclusion is all-or-nothing per group.
    const fitGroupsWithinLimit = async (
      groups: TransactionInstruction[][],
      maxTxs: number
    ): Promise<{ drafts: TransactionDraft[]; includedCount: number }> => {
      if (groups.length === 0 || maxTxs <= 0)
        return { drafts: [], includedCount: 0 };
      const batched = await batchInstructionsToTxsWithPriorityFee(
        provider,
        groups,
        batchOpts
      );
      if (batched.length <= maxTxs) {
        return { drafts: batched, includedCount: groups.length };
      }
      // Tx count is monotonic in prefix length, so binary-search the largest
      // fitting prefix instead of re-batching (RPC-backed fee estimation) for
      // every prefix. lo is always a known-fitting count, hi a known overflow.
      let lo = 0;
      let hi = groups.length;
      let drafts: TransactionDraft[] = [];
      while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        const candidate = await batchInstructionsToTxsWithPriorityFee(
          provider,
          groups.slice(0, mid),
          batchOpts
        );
        if (candidate.length <= maxTxs) {
          lo = mid;
          drafts = candidate;
        } else {
          hi = mid;
        }
      }
      return { drafts, includedCount: lo };
    };

    // Step 1: Batch token transfers, respecting the bundle limit. Tokens that
    // don't fit are echoed back via nextParams.tokens for the next call.
    const { drafts: tokenDrafts, includedCount: includedTokenCount } =
      await fitGroupsWithinLimit(
        tokenWorkList.map((w) => w.group),
        packBudget
      );
    addDrafts(tokenDrafts, "Migration: transfers");

    // Step 1a: Batch MPL Core asset transfers, respecting the bundle limit.
    // Assets that don't fit are echoed back via nextParams.coreAssets.
    const { drafts: coreAssetDrafts, includedCount: includedCoreAssetCount } =
      await fitGroupsWithinLimit(
        coreAssetWorkList.map((w) => w.group),
        packBudget - allDrafts.length
      );
    addDrafts(coreAssetDrafts, "Migration: transfers");

    // Step 1b: Batch governance position transfers (before hotspots),
    // respecting the bundle limit. Positions that don't fit only need hasMore
    // set — they're auto-enumerated, so the next call re-discovers them while
    // already-migrated ones drop out.
    const { drafts: positionDrafts, includedCount: includedPositionCount } =
      await fitGroupsWithinLimit(
        positionTransferGroups,
        packBudget - allDrafts.length
      );
    addDrafts(positionDrafts, "Migration: transfers");
    const hasMorePositions =
      includedPositionCount < positionTransferGroups.length;

    // Step 2: Batch simple hotspot transfers, respecting the bundle limit.
    // Grouping per hotspot keeps each welcome-pack close with its transfer in
    // one tx while still letting the batcher pack multiple hotspots together.
    const { drafts: simpleHotspotDrafts, includedCount: includedSimpleCount } =
      await fitGroupsWithinLimit(
        simpleHotspotWorkList.map((w) => w.instructions),
        packBudget - allDrafts.length
      );
    addDrafts(simpleHotspotDrafts, "Migration: transfers");

    // Step 3: Incrementally add split hotspot txs, respecting the bundle limit.
    // Each split hotspot's groups must stay in the same bundle (atomicity).
    let includedSplitCount = 0;
    for (const work of splitHotspotWorkList) {
      const hotspotDrafts = await batchInstructionsToTxsWithPriorityFee(
        provider,
        work.groups,
        batchOpts
      );

      if (allDrafts.length + hotspotDrafts.length > packBudget) {
        break;
      }

      includedSplitCount++;
      addDrafts(hotspotDrafts, "Migration: hotspot splits");
    }

    // Step 3b: Batch the cron teardown, respecting the bundle limit. Removals
    // that don't fit only need hasMore set: the next call reads the cron again.
    const { drafts: cronDrafts, includedCount: includedCronCount } =
      await fitGroupsWithinLimit(
        cronTeardownGroups,
        packBudget - allDrafts.length
      );
    addDrafts(cronDrafts, "Migration: claim automation");
    const hasMoreCronTeardown = includedCronCount < cronTeardownGroups.length;

    // Compute nextParams from remaining tokens + Core assets + simple + split
    // hotspots.
    // Remaining positions and cron removals don't appear in nextParams
    // (they're auto-enumerated) but still require a follow-up call.
    const remainingTokens = tokenWorkList
      .slice(includedTokenCount)
      .map((w) => w.token);
    const remainingCoreAssets = coreAssetWorkList
      .slice(includedCoreAssetCount)
      .map((w) => w.asset);
    const remainingSimpleHotspots = simpleHotspotWorkList
      .slice(includedSimpleCount)
      .map((w) => w.hotspotPubkey);
    const remainingSplitHotspots = splitHotspotWorkList
      .slice(includedSplitCount)
      .map((w) => w.hotspotPubkey);
    const remainingHotspots = [
      ...remainingSimpleHotspots,
      ...remainingSplitHotspots,
    ];
    const nextParams =
      remainingHotspots.length > 0 ||
      remainingTokens.length > 0 ||
      remainingCoreAssets.length > 0 ||
      hasMorePositions ||
      hasMoreCronTeardown
        ? {
            sourceWallet,
            destinationWallet,
            hotspots: remainingHotspots,
            tokens: remainingTokens,
            coreAssets: remainingCoreAssets,
          }
        : undefined;
    const hasMore = nextParams !== undefined;

    // Step 4: Packing left one bundle slot free for the bundle's tip tx.
    if (shouldUseJitoBundle(allDrafts.length, cluster)) {
      const tipIx = await getJitoTipInstruction(feePayer);
      allDrafts.push(
        buildBundleTipDraft({
          tipIx,
          signer: sourcePubkey,
          feePayer,
          template: allDrafts[0],
        })
      );
      txMetadata.push(JITO_TIP_METADATA);
    }

    // Step 5: Convert drafts to VersionedTransactions and sign with fee payer
    const allTxs = await Promise.all(
      allDrafts.map((draft) => toVersionedTx(draft))
    );

    // Determine which client wallets are required signers on a transaction
    function getRequiredClientSigners(
      tx: VersionedTransaction
    ): ("source" | "destination")[] {
      const numRequired = tx.message.header.numRequiredSignatures;
      const requiredKeys = tx.message.staticAccountKeys
        .slice(0, numRequired)
        .map((k) => k.toBase58());
      const signers: ("source" | "destination")[] = [];
      if (requiredKeys.includes(sourceWallet)) signers.push("source");
      if (requiredKeys.includes(destinationWallet)) signers.push("destination");
      return signers;
    }

    requireSourceSigner(allTxs, sourceWallet);
    for (const tx of allTxs) {
      tx.sign([feePayerKeypair]);
    }

    const tag = generateTransactionTag({
      type: TRANSACTION_TYPES.MIGRATION,
      sourceWallet,
      destinationWallet,
      timestamp: Date.now(),
    });

    const txFees = await getTotalTransactionFees(connection, allTxs);

    return {
      transactionData: {
        transactions: allTxs.map((tx, i) => ({
          serializedTransaction: Buffer.from(tx.serialize()).toString("base64"),
          metadata: {
            ...txMetadata[i],
            signers: getRequiredClientSigners(tx),
          },
        })),
        parallel: false,
        tag,
        actionMetadata: {
          type: "migration",
          sourceWallet,
          destinationWallet,
          hotspotCount: hotspots?.length ?? 0,
        },
      },
      estimatedSolFee: await toTokenAmountOutput(
        new BN(txFees),
        NATIVE_MINT.toBase58()
      ),
      warnings: warnings.length > 0 ? warnings : undefined,
      manualHotspots: manualHotspots.length > 0 ? manualHotspots : undefined,
      manualAssets: manualAssets.length > 0 ? manualAssets : undefined,
      hasMore,
      nextParams,
    };
  }
);
