import { publicProcedure } from "../../../procedures";
import { env } from "@/lib/env";
import { createSolanaConnection, loadKeypair } from "@/lib/solana";
import {
  buildVersionedTransaction,
  serializeTransaction,
} from "@/lib/utils/build-transaction";
import {
  checkApprovalWindow,
  CLAIM_APPROVAL_MESSAGES,
  verifyClaimApproval,
  type ClaimApprovalRejection,
} from "@/lib/utils/claim-approval";
import {
  generateTransactionTag,
  TRANSACTION_TYPES,
} from "@/lib/utils/transaction-tags";
import { getAsset, getAssetProof } from "@helium/spl-utils";
import { init as initTuktuk } from "@helium/tuktuk-sdk";
import { claimWelcomePack, init } from "@helium/welcome-pack-sdk";
import {
  createAssociatedTokenAccountIdempotentInstruction,
  getAssociatedTokenAddressSync,
  NATIVE_MINT,
} from "@solana/spl-token";
import { PublicKey } from "@solana/web3.js";
import BN from "bn.js";
import { assertClaimTransactionFits } from "@/lib/utils/claim-transaction";
import { toTokenAmountOutput } from "@/lib/utils/token-math";

/**
 * Claim a welcome pack.
 */
export const claim = publicProcedure.welcomePacks.claim.handler(
  async ({ input, errors }) => {
    const {
      packAddress,
      walletAddress,
      signature,
      expirationTs,
      ephemeralPubkey,
    } = input;

    if (!packAddress || !walletAddress) {
      throw errors.BAD_REQUEST({
        message: "Pack address and wallet address are required",
      });
    }

    const expiration = parseInt(expirationTs);
    const now = Math.floor(Date.now() / 1000);

    // An expired approval is its own status here, so both points an approval
    // can be refused from map the reason the same way.
    const rejectApproval = (reason: ClaimApprovalRejection) =>
      reason === "expired"
        ? errors.EXPIRED({ message: CLAIM_APPROVAL_MESSAGES.expired })
        : errors.BAD_REQUEST({ message: CLAIM_APPROVAL_MESSAGES[reason] });

    // An expiry the program would not accept is refused on its own, before the
    // pack is read.
    const windowRejection = checkApprovalWindow({
      expirationTs: expiration,
      now,
    });
    if (windowRejection) {
      throw rejectApproval(windowRejection);
    }

    // Reading the pack only reads accounts, so it runs under the claimer's
    // address. The fee payer's key is loaded further down, once the approval it
    // would be spent on has been verified.
    const { provider } = createSolanaConnection(walletAddress);
    const program = await init(provider);
    const welcomePack = await program.account.welcomePackV0.fetch(
      new PublicKey(packAddress),
    );

    const claimApprover = new PublicKey(ephemeralPubkey);
    const approval = verifyClaimApproval({
      welcomePack: new PublicKey(packAddress),
      uniqueId: welcomePack.uniqueId,
      claimApprover,
      expirationTs: expiration,
      owner: welcomePack.owner.toBytes(),
      signatureBase64: signature,
      now,
    });
    if (!approval.ok) {
      throw rejectApproval(approval.reason);
    }
    const signatureBytes = approval.signature;

    const feePayerWallet = loadKeypair(process.env.FEE_PAYER_WALLET_PATH!);
    const tuktukProgram = await initTuktuk(provider);

    // Prepare claim transaction
    const {
      instruction: ix,
      pubkeys: { rewardsMint },
    } = await (
      await claimWelcomePack({
        program,
        claimer: new PublicKey(walletAddress),
        claimApprover,
        tuktukProgram,
        taskQueue: new PublicKey(process.env.HPL_CRONS_TASK_QUEUE!),
        welcomePack: new PublicKey(packAddress),
        claimApproval: {
          uniqueId: welcomePack.uniqueId,
          expirationTimestamp: new BN(expiration),
        },
        claimApprovalSignature: signatureBytes,
        payer: feePayerWallet.publicKey,
        getAssetFn: (_, assetId) =>
          getAsset(
            env.ASSET_ENDPOINT || program.provider.connection.rpcEndpoint,
            assetId,
          ),
        getAssetProofFn: (_, assetId) =>
          getAssetProof(
            env.ASSET_ENDPOINT || program.provider.connection.rpcEndpoint,
            assetId,
          ),
      })
    ).prepare();

    const tx = await buildVersionedTransaction({
      connection: provider.connection,
      draft: {
        instructions: [
          ix,
          createAssociatedTokenAccountIdempotentInstruction(
            new PublicKey(walletAddress),
            getAssociatedTokenAddressSync(
              rewardsMint!,
              new PublicKey(walletAddress),
              true,
            ),
            new PublicKey(walletAddress),
            rewardsMint!,
          ),
        ],
        feePayer: feePayerWallet.publicKey,
      },
      signers: [feePayerWallet],
    });
    assertClaimTransactionFits(tx);

    const tag = generateTransactionTag({
      type: TRANSACTION_TYPES.WELCOME_PACK_CLAIM,
      packAddress,
      walletAddress,
    });

    // Fee is 0 for claimer since fee payer covers the cost
    return {
      transactionData: {
        transactions: [
          {
            serializedTransaction: serializeTransaction(tx),
            metadata: {
              type: "welcome_pack_claim",
              description: "Claim welcome pack",
            },
          },
        ],
        parallel: true,
        tag,
        actionMetadata: {
          type: "welcome_pack_claim",
          packAddress,
          rewardsMint: rewardsMint?.toBase58(),
        },
      },
      estimatedSolFee: await toTokenAmountOutput(
        new BN(0),
        NATIVE_MINT.toBase58(),
      ),
    };
  },
);
