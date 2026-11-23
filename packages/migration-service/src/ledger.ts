import { AnchorProvider } from "@anchor-lang/core";
import {
  Asset,
  AssetProof,
  batchInstructionsToTxsWithPriorityFee,
  chunks,
  COMPUTE_BUDGET_IX_LIMIT,
  COMPUTE_BUDGET_IX_PRICE,
  getAssetProof,
  getAssetsByOwner,
  truthy,
  toVersionedTx,
} from "@helium/spl-utils";
import { init as initVsr } from "@helium/voter-stake-registry-sdk";
import bs58 from "bs58";
import {
  createTransferInstruction,
  PROGRAM_ID as BUBBLEGUM_PROGRAM_ID,
} from "@metaplex-foundation/mpl-bubblegum";
import {
  ConcurrentMerkleTreeAccount,
  SPL_ACCOUNT_COMPRESSION_PROGRAM_ID,
  SPL_NOOP_PROGRAM_ID,
} from "@solana/spl-account-compression";
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  createAssociatedTokenAccountIdempotentInstruction,
  createCloseAccountInstruction,
  createTransferCheckedInstruction,
  createTransferInstruction as createTokenTransfer,
  getAssociatedTokenAddressSync,
  getMinimumBalanceForRentExemptAccount,
  getMint,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import {
  AccountInfo,
  AccountMeta,
  ComputeBudgetProgram,
  ParsedAccountData,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
  VersionedTransaction,
} from "@solana/web3.js";

/** A built transaction failed simulation, so none of them was signed. */
export class MigrateSimulationError extends Error {}

// The base fee the cluster charges for each signature a transaction needs.
const LAMPORTS_PER_SIGNATURE = BigInt(5000);
// The assets of a wallet are read in pages of this many.
const ASSET_PAGE_LIMIT = 50;
// The most pages of assets that one migration reads.
const MAX_ASSET_PAGES = 20;

export async function getMigrateTransactions(
  provider: AnchorProvider,
  from: PublicKey,
  to: PublicKey
): Promise<{
  transactions: VersionedTransaction[];
  // An upper bound on what these cost the fee payer: the rent of the accounts
  // it funds, and the base and priority fees.
  feePayerLamports: bigint;
  // The id of each transaction. The fee payer is the first signer, so its
  // signature is the id.
  signatures: string[];
  // The last block height at which the transactions can land.
  lastValidBlockHeight: number;
}> {
  const assetApiUrl =
    process.env.ASSET_API_URL || provider.connection.rpcEndpoint;
  // Read every page of the wallet's assets. A page with fewer assets than the
  // limit is the last one. A wallet may hold at most MAX_ASSET_PAGES full
  // pages, so the page after them must be empty.
  const ownedAssets: Asset[] = [];
  for (let page = 1; ; page++) {
    const pageAssets = await getAssetsByOwner(assetApiUrl, from.toBase58(), {
      limit: ASSET_PAGE_LIMIT,
      page,
    });
    if (page > MAX_ASSET_PAGES) {
      if (pageAssets.length > 0) {
        throw new Error(
          `The source wallet has more than ${
            MAX_ASSET_PAGES * ASSET_PAGE_LIMIT
          } assets, which is too many to migrate`
        );
      }
      break;
    }
    ownedAssets.push(...pageAssets);
    if (pageAssets.length < ASSET_PAGE_LIMIT) break;
  }
  // Filter out all subscriber NFTs
  const assets = ownedAssets.filter(
    (asset) => asset?.content?.metadata?.symbol !== "SUBSCRIBER"
  );

  const uniqueAssets = new Set(assets.map((asset) => asset.id.toBase58()));
  const vsrProgram = await initVsr(provider);

  // One group per item: a group never splits across transactions, so every
  // account the fee payer funds is used and closed in the same transaction.
  const transferAssetIxns: TransactionInstruction[][] = [];
  for (const asset of assets) {
    if (asset.compression.compressed) {
      const proof = await getAssetProof(assetApiUrl, asset.id);
      if (proof) {
        const treeAuthority = await getBubblegumAuthorityPDA(
          new PublicKey(proof.treeId)
        );

        const leafDelegate = asset.ownership.owner;
        const merkleTree = new PublicKey(proof.treeId);
        const tree = await ConcurrentMerkleTreeAccount.fromAccountAddress(
          provider.connection,
          merkleTree,
          "finalized"
        );
        const canopyHeight = tree.getCanopyDepth();
        const proofPath = mapProof(proof);
        const anchorRemainingAccounts = proofPath.slice(
          0,
          proofPath.length - (canopyHeight || 0)
        );
        if (anchorRemainingAccounts.length > 10) {
          console.log(
            `Asset ${asset.id} skipped due to having insufficient canopy`
          );
          continue;
        }

        const ixn = createTransferInstruction(
          {
            treeAuthority,
            leafOwner: asset.ownership.owner,
            leafDelegate,
            newLeafOwner: to,
            merkleTree,
            logWrapper: SPL_NOOP_PROGRAM_ID,
            compressionProgram: SPL_ACCOUNT_COMPRESSION_PROGRAM_ID,
            anchorRemainingAccounts,
          },
          {
            root: [...proof.root.toBuffer()],
            dataHash: [...asset.compression.dataHash!],
            creatorHash: [...asset.compression.creatorHash!],
            nonce: asset.compression.leafId!,
            index: asset.compression.leafId!,
          }
        );
        // Hack: Metaplex has a bug, this should be a signer.
        ixn.keys[1].isSigner = true;
        transferAssetIxns.push([ixn]);
      }
    } else {
      const fromAta = getAssociatedTokenAddressSync(asset.id, from);
      const toAta = getAssociatedTokenAddressSync(asset.id, to);
      transferAssetIxns.push([
        createAssociatedTokenAccountIdempotentInstruction(
          provider.wallet.publicKey,
          toAta,
          to,
          asset.id
        ),
        createTransferCheckedInstruction(fromAta, asset.id, toAta, from, 1, 0),
        createCloseAccountInstruction(
          fromAta,
          provider.wallet.publicKey,
          from,
          []
        ),
      ]);
    }
  }

  const tokensResponse =
    await provider.connection.getParsedTokenAccountsByOwner(from, {
      programId: TOKEN_PROGRAM_ID,
    });
  const positions: PublicKey[] = [];
  const tokens: {
    pubkey: PublicKey;
    account: AccountInfo<ParsedAccountData>;
  }[] = [];
  for (const token of tokensResponse.value) {
    const mint = new PublicKey(token.account.data.parsed.info.mint);
    const freezeAuth = (await getMint(provider.connection, mint))
      .freezeAuthority;
    const freezeAuthOwner =
      freezeAuth &&
      (await provider.connection.getAccountInfo(freezeAuth))?.owner;
    if (freezeAuthOwner && freezeAuthOwner.equals(vsrProgram.programId)) {
      positions.push(mint);
    } else {
      tokens.push(token);
    }
  }

  const transferPositionIxns = await Promise.all(
    positions.map(async (position) => {
      return [
        await vsrProgram.methods
          .ledgerTransferPositionV0()
          .accountsPartial({
            to,
            from,
            payer: provider.wallet.publicKey,
            mint: position,
          })
          .instruction(),
        createCloseAccountInstruction(
          getAssociatedTokenAddressSync(position, from),
          provider.wallet.publicKey,
          from,
          []
        ),
      ];
    })
  );

  const transferTokenInstructions = tokens
    .filter((token) => !uniqueAssets.has(token.account.data.parsed.info.mint))
    .map((token) => {
      const mint = new PublicKey(token.account.data.parsed.info.mint);
      const amount = token.account.data.parsed.info.tokenAmount.uiAmount;
      const frozen = token.account.data.parsed.info.state == "frozen";
      const fromAta = token.pubkey;
      const toAta = getAssociatedTokenAddressSync(mint, to);
      if (amount > 0 && !frozen) {
        return [
          createAssociatedTokenAccountIdempotentInstruction(
            provider.wallet.publicKey,
            toAta,
            to,
            mint
          ),
          createTokenTransfer(
            fromAta,
            toAta,
            from,
            token.account.data.parsed.info.tokenAmount.amount
          ),
          createCloseAccountInstruction(
            fromAta,
            provider.wallet.publicKey,
            from,
            []
          ),
        ];
      } else if (!frozen) {
        return [createCloseAccountInstruction(fromAta, to, from, [])];
      }
    })
    .filter(truthy);

  // The system program moves lamports only from a system-owned account that
  // holds no data, so the sweep is built only for such a source.
  const fromInfo = await provider.connection.getAccountInfo(from);
  const sweep =
    fromInfo &&
    fromInfo.owner.equals(SystemProgram.programId) &&
    fromInfo.data.length === 0
      ? [
          SystemProgram.transfer({
            fromPubkey: from,
            toPubkey: to,
            lamports: fromInfo.lamports,
          }),
        ]
      : null;

  // A Ledger signs these on an out-of-repo client, and the migration tx
  // executor (solana-sdk 2.x) cannot decode v1.
  const transactions = await batchInstructionsToTxsWithPriorityFee(
    provider,
    [
      ...transferAssetIxns,
      ...transferPositionIxns,
      ...transferTokenInstructions,
      ...(sweep ? [sweep] : []),
    ],
    { version: 0 }
  );

  // Every transaction carries the one blockhash read here, so
  // `lastValidBlockHeight` is the true end of their lifetime.
  const { blockhash, lastValidBlockHeight } =
    await provider.connection.getLatestBlockhash("confirmed");
  const txs = transactions.map((draft) =>
    toVersionedTx({ ...draft, recentBlockhash: blockhash })
  );
  for (const tx of txs) {
    const requiredSigners = tx.message.staticAccountKeys.slice(
      0,
      tx.message.header.numRequiredSignatures
    );
    // The fee payer signs these. Each one must also need the source wallet's
    // signature, so no transaction completes with the fee payer's alone.
    if (!requiredSigners.some((key) => key.equals(from))) {
      throw new Error(
        "Refusing to sign a transaction without the source signer"
      );
    }
  }

  const simulations = await Promise.all(
    txs.map((tx) =>
      provider.connection.simulateTransaction(tx, {
        sigVerify: false,
        replaceRecentBlockhash: true,
      })
    )
  );
  simulations.forEach(({ value: { err, logs } }, i) => {
    // The sweep moves the whole balance read above, so a drop since then
    // fails only the sweep. Only the sweep may fail, and only for a short
    // source balance: it is the last instruction of the last transaction, and
    // the system program returns ResultWithNegativeLamports (custom error 1).
    // Every other instruction must simulate cleanly.
    const instructionError = (err as any)?.InstructionError;
    const sweepShort =
      !!sweep &&
      i === txs.length - 1 &&
      Array.isArray(instructionError) &&
      instructionError[0] === txs[i].message.compiledInstructions.length - 1 &&
      instructionError[1]?.Custom === 1;
    if (err && !sweepShort) {
      throw new MigrateSimulationError(
        `Simulation failed: ${logs?.[logs.length - 1] ?? JSON.stringify(err)}`
      );
    }
  });

  // The fee payer funds the destination token account of each NFT, token and
  // position moved, and pays each transaction's base and priority fees.
  const fundedAccounts =
    [...transferAssetIxns, ...transferTokenInstructions]
      .flat()
      .filter((ix) => ix.programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID)).length +
    positions.length;
  const feePayerLamports =
    BigInt(fundedAccounts) *
      BigInt(await getMinimumBalanceForRentExemptAccount(provider.connection)) +
    txs.reduce(
      (sum, tx) =>
        sum +
        BigInt(tx.message.header.numRequiredSignatures) *
          LAMPORTS_PER_SIGNATURE,
      BigInt(0)
    ) +
    transactions.reduce(
      (sum, { instructions }) => sum + priorityFeeLamports(instructions),
      BigInt(0)
    );

  const signed = await Promise.all(
    txs.map((tx, i) => {
      const draft = transactions[i];
      tx.serialize();
      if (
        draft.instructions
          .map((ix) => ix.keys)
          .flat()
          .some(
            (key) =>
              key.pubkey.equals(provider.wallet.publicKey) && key.isSigner
          ) ||
        draft.feePayer?.equals(provider.wallet.publicKey)
      ) {
        return provider.wallet.signTransaction(tx);
      }

      return tx;
    })
  );
  return {
    transactions: signed,
    feePayerLamports,
    signatures: signed.map((tx) => bs58.encode(tx.signatures[0])),
    lastValidBlockHeight,
  };
}

// The lamports a transaction's compute unit limit and price add to its fee.
const priorityFeeLamports = (instructions: TransactionInstruction[]) => {
  let units = BigInt(0);
  let microLamports = BigInt(0);
  for (const { programId, data } of instructions) {
    if (programId.equals(ComputeBudgetProgram.programId)) {
      if (data[0] === COMPUTE_BUDGET_IX_LIMIT) {
        units = BigInt(data.readUInt32LE(1));
      } else if (data[0] === COMPUTE_BUDGET_IX_PRICE) {
        microLamports = data.readBigUInt64LE(1);
      }
    }
  }
  return (units * microLamports + BigInt(999_999)) / BigInt(1_000_000);
};

const mapProof = (assetProof: AssetProof): AccountMeta[] => {
  if (!assetProof.proof || assetProof.proof.length === 0) {
    throw new Error("Proof is empty");
  }
  return assetProof.proof.map((node) => ({
    pubkey: new PublicKey(node),
    isSigner: false,
    isWritable: false,
  }));
};

const getBubblegumAuthorityPDA = async (merkleRollPubKey: PublicKey) => {
  const [bubblegumAuthorityPDAKey] = await PublicKey.findProgramAddress(
    [merkleRollPubKey.toBuffer()],
    BUBBLEGUM_PROGRAM_ID
  );
  return bubblegumAuthorityPDAKey;
};
