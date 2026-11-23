import { publicProcedure } from "../../../procedures";
import { createSolanaConnection } from "@/lib/solana";
import {
  claimApprovalMessage,
  init as initWelcomePack,
} from "@helium/welcome-pack-sdk";
import { PublicKey } from "@solana/web3.js";
import BN from "bn.js";

/**
 * Generate an invite message to be signed for a welcome pack.
 */
export const invite = publicProcedure.welcomePacks.invite.handler(
  async ({ input, errors }) => {
    const { packAddress, walletAddress, expirationDays, ephemeralPubkey } =
      input;

    if (!packAddress || !walletAddress) {
      throw errors.BAD_REQUEST({
        message: "Pack address and wallet address are required",
      });
    }

    // Load uniqueId from on-chain welcome pack account
    const { provider } = createSolanaConnection(walletAddress);
    const program = await initWelcomePack(provider);
    const welcomePack = await program.account.welcomePackV0.fetch(
      new PublicKey(packAddress)
    );
    const expirationTs =
      Math.floor(Date.now() / 1000) + expirationDays * 24 * 60 * 60;

    const message = claimApprovalMessage({
      welcomePack: new PublicKey(packAddress),
      uniqueId: welcomePack.uniqueId,
      claimApprover: new PublicKey(ephemeralPubkey),
      expirationTimestamp: new BN(expirationTs),
    }).toString();

    return { message, expirationTs };
  }
);
