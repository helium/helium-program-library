import { publicProcedure } from "../../../procedures";
import { env } from "@/lib/env";
import { HNT_LAZY_DISTRIBUTOR_ADDRESS } from "@/lib/constants/lazy-distributor";
import { createSolanaConnection } from "@/lib/solana";
import {
  calculateRequiredBalance,
  getTransactionFee,
  BASE_TX_FEE_LAMPORTS,
} from "@/lib/utils/balance-validation";
import {
  buildVersionedTransaction,
  serializeTransaction,
} from "@/lib/utils/build-transaction";
import { getAssetIdFromPubkey } from "@/lib/utils/hotspot-helpers";
import {
  generateTransactionTag,
  TRANSACTION_TYPES,
} from "@/lib/utils/transaction-tags";
import {
  init as initLd,
  recipientKey,
  updateCompressionDestination,
} from "@helium/lazy-distributor-sdk";
import { init as initMiniFanout, miniFanoutKey } from "@helium/mini-fanout-sdk";
import { getAsset, getAssetProof } from "@helium/spl-utils";
import { init as initTuktuk } from "@helium/tuktuk-sdk";
import {
  closeWelcomePack,
  init as initWelcomePack,
  userWelcomePacksKey,
  welcomePackKey,
} from "@helium/welcome-pack-sdk";
import { Connection, PublicKey, TransactionInstruction } from "@solana/web3.js";
import { toTokenAmountOutput } from "@/lib/utils/token-math";
import { NATIVE_MINT } from "@solana/spl-token";
import BN from "bn.js";

export const deleteMethod = publicProcedure.rewardContract.delete.handler(
  async ({ input, errors }) => {
    const { entityPubKey, signerWalletAddress } = input;

    const assetId = await getAssetIdFromPubkey(entityPubKey);
    if (!assetId) {
      throw errors.NOT_FOUND({ message: "Hotspot not found" });
    }

    const { connection, provider } =
      createSolanaConnection(signerWalletAddress);
    const assetEndpoint = env.ASSET_ENDPOINT || connection.rpcEndpoint;
    const assetPubkey = new PublicKey(assetId);

    // Step 1: Check for PENDING welcome pack (on-chain)
    const wpProgram = await initWelcomePack(provider);
    const asset = await getAsset(assetEndpoint, assetPubkey);

    const assetOwner =
      asset &&
      new PublicKey(
        typeof asset.ownership.owner === "string"
          ? asset.ownership.owner
          : asset.ownership.owner.toBase58()
      );

    if (assetOwner) {
      // When asset is transferred to WelcomePack, assetOwner IS the pack address
      const directWelcomePack =
        await wpProgram.account.welcomePackV0.fetchNullable(assetOwner);
      if (directWelcomePack && directWelcomePack.asset.equals(assetPubkey)) {
        if (directWelcomePack.owner.toBase58() !== signerWalletAddress) {
          throw errors.UNAUTHORIZED({
            message:
              "Wallet is not the delegate of the reward contract for the specified entity.",
          });
        }

        const { instruction: ix } = await (
          await closeWelcomePack({
            program: wpProgram,
            welcomePack: assetOwner,
            getAssetFn: (_, id) => getAsset(assetEndpoint, id),
            getAssetProofFn: (_, id) => getAssetProof(assetEndpoint, id),
          })
        ).prepare();

        return buildDeleteTransaction(
          [ix],
          signerWalletAddress,
          entityPubKey,
          "Delete pending reward contract",
          connection,
          errors
        );
      }

      // Iteration fallback - assetOwner is a wallet with UserWelcomePacks
      const [userWelcomePacksK] = userWelcomePacksKey(assetOwner);
      const userWelcomePacks =
        await wpProgram.account.userWelcomePacksV0.fetchNullable(
          userWelcomePacksK
        );

      if (userWelcomePacks) {
        for (let i = 0; i < (userWelcomePacks.nextId || 0); i++) {
          const [welcomePackK] = welcomePackKey(assetOwner, i);
          const welcomePack =
            await wpProgram.account.welcomePackV0.fetchNullable(welcomePackK);

          if (welcomePack && welcomePack.asset.equals(assetPubkey)) {
            if (welcomePack.owner.toBase58() !== signerWalletAddress) {
              throw errors.UNAUTHORIZED({
                message:
                  "Wallet is not the delegate of the reward contract for the specified entity.",
              });
            }

            const { instruction: ix } = await (
              await closeWelcomePack({
                program: wpProgram,
                welcomePack: welcomePackK,
                getAssetFn: (_, id) => getAsset(assetEndpoint, id),
                getAssetProofFn: (_, id) => getAssetProof(assetEndpoint, id),
              })
            ).prepare();

            return buildDeleteTransaction(
              [ix],
              signerWalletAddress,
              entityPubKey,
              "Delete pending reward contract",
              connection,
              errors
            );
          }
        }
      }
    }

    // Step 2: Check for a MiniFanout. An ACTIVE one is the recipient's
    // destination. A half-created one (the create's first transaction landed,
    // its second did not) sits at the create address with no destination
    // pointing to it.
    const mfProgram = await initMiniFanout(provider);
    const tuktukProgram = await initTuktuk(provider);
    const ldProgram = await initLd(provider);

    const lazyDistributor = new PublicKey(HNT_LAZY_DISTRIBUTOR_ADDRESS);
    const [recipientK] = recipientKey(lazyDistributor, assetPubkey);
    const recipientAcc = await ldProgram.account.recipientV0.fetchNullable(
      recipientK
    );

    // A non-MiniFanout account throws on decode rather than returning null.
    const fetchMiniFanout = async (key: PublicKey) => {
      try {
        return await mfProgram.account.miniFanoutV0.fetchNullable(key);
      } catch {
        return null;
      }
    };

    const destination =
      recipientAcc && !recipientAcc.destination.equals(PublicKey.default)
        ? recipientAcc.destination
        : undefined;
    const activeFanout = destination && (await fetchMiniFanout(destination));
    const halfCreatedK =
      assetOwner && miniFanoutKey(assetOwner, assetPubkey.toBuffer())[0];
    const halfCreatedFanout =
      !activeFanout && halfCreatedK && (await fetchMiniFanout(halfCreatedK));
    const fanout = activeFanout
      ? { kind: "active" as const, key: destination!, account: activeFanout }
      : halfCreatedFanout
        ? {
            kind: "halfCreated" as const,
            key: halfCreatedK!,
            account: halfCreatedFanout,
          }
        : undefined;

    if (fanout) {
      const { key: miniFanout, account: miniFanoutAccount } = fanout;
      if (miniFanoutAccount.owner.toBase58() !== signerWalletAddress) {
        throw errors.UNAUTHORIZED({
          message:
            "Wallet is not the delegate of the reward contract for the specified entity.",
        });
      }

      const task = miniFanoutAccount.nextTask.equals(miniFanout)
        ? null
        : await tuktukProgram.account.taskV0.fetchNullable(
            miniFanoutAccount.nextTask
          );
      const preTask =
        miniFanoutAccount.preTask &&
        !miniFanoutAccount.nextPreTask.equals(miniFanout)
          ? await tuktukProgram.account.taskV0.fetchNullable(
              miniFanoutAccount.nextPreTask
            )
          : null;

      const closeIx = await mfProgram.methods
        .closeMiniFanoutV0()
        .accountsPartial({
          miniFanout: miniFanout,
          taskRentRefund:
            task?.rentRefund || new PublicKey(signerWalletAddress),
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
        .instruction();

      switch (fanout.kind) {
        case "active": {
          const setRecipientIx = await (
            await updateCompressionDestination({
              program: ldProgram,
              assetId: assetPubkey,
              lazyDistributor,
              destination: null,
              getAssetFn: (_, id) => getAsset(assetEndpoint, id),
              getAssetProofFn: (_, id) => getAssetProof(assetEndpoint, id),
            })
          ).instruction();

          return buildDeleteTransaction(
            [closeIx, setRecipientIx],
            signerWalletAddress,
            entityPubKey,
            "Delete active reward contract",
            connection,
            errors
          );
        }
        case "halfCreated":
          // No destination points to it, so only the fanout closes.
          return buildDeleteTransaction(
            [closeIx],
            signerWalletAddress,
            entityPubKey,
            "Delete half-created reward contract",
            connection,
            errors
          );
        default: {
          const unreachable: never = fanout;
          return unreachable;
        }
      }
    }

    // Step 3: NOT_FOUND
    throw errors.NOT_FOUND({
      message: "Hotspot does not have a reward contract.",
    });
  }
);

async function buildDeleteTransaction(
  instructions: TransactionInstruction[],
  signerWalletAddress: string,
  entityPubKey: string,
  description: string,
  connection: Connection,
  errors: Parameters<
    Parameters<typeof publicProcedure.rewardContract.delete.handler>[0]
  >[0]["errors"]
) {
  const walletBalance = await connection.getBalance(
    new PublicKey(signerWalletAddress)
  );
  const required = await calculateRequiredBalance(connection, BASE_TX_FEE_LAMPORTS, 0);
  if (walletBalance < required) {
    throw errors.INSUFFICIENT_FUNDS({
      message: "Insufficient SOL balance for transaction fees",
      data: { required, available: walletBalance },
    });
  }

  const tx = await buildVersionedTransaction({
    connection,
    draft: {
      instructions,
      feePayer: new PublicKey(signerWalletAddress),
    },
  });

  const tag = generateTransactionTag({
    type: TRANSACTION_TYPES.REWARD_CONTRACT_DELETE,
    walletAddress: signerWalletAddress,
    entityPubKey,
  });

  const txFee = await getTransactionFee(connection, tx);

  return {
    unsignedTransactionData: {
      transactions: [
        {
          serializedTransaction: serializeTransaction(tx),
          metadata: {
            type: "reward_contract_delete",
            description,
          },
        },
      ],
      parallel: false,
      tag,
    },
    estimatedSolFee: await toTokenAmountOutput(
      new BN(txFee),
      NATIVE_MINT.toBase58()
    ),
  };
}
