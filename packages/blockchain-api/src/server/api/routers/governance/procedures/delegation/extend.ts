import { publicProcedure } from "@/server/api/procedures";
import { createSolanaConnection } from "@/lib/solana";
import { getTransactionFee } from "@/lib/utils/balance-validation";
import {
  generateTransactionTag,
  TRANSACTION_TYPES,
} from "@/lib/utils/transaction-tags";
import { toTokenAmountOutput } from "@/lib/utils/token-math";
import {
  buildVersionedTransaction,
  serializeTransaction,
} from "@/lib/utils/build-transaction";
import {
  delegatedPositionKey,
  init as initHsd,
} from "@helium/helium-sub-daos-sdk";
import { init as initProxy } from "@helium/nft-proxy-sdk";
import { init as initVsr, positionKey } from "@helium/voter-stake-registry-sdk";
import { NATIVE_MINT } from "@solana/spl-token";
import {
  PublicKey,
  SYSVAR_CLOCK_PUBKEY,
  TransactionInstruction,
} from "@solana/web3.js";
import BN from "bn.js";
import {
  requirePositionOwnership,
  extendExpirationAccounts,
  extendClosesInCurrentEpoch,
  DELEGATION_CLOSES_THIS_EPOCH,
  getCurrentSeasonEnd,
  lockupEffectiveEndTs,
  getLockupKind,
  LockupKind,
} from "../helpers";

export const extend = publicProcedure.governance.extendDelegation.handler(
  async ({ input, errors }) => {
    const { walletAddress, positionMint } = input;

    const { connection, provider } = createSolanaConnection(walletAddress);
    const walletPubkey = new PublicKey(walletAddress);
    const positionMintPubkey = new PublicKey(positionMint);

    const vsrProgram = await initVsr(provider);
    const hsdProgram = await initHsd(provider);
    const proxyProgram = await initProxy(provider);

    const [positionPubkey] = positionKey(positionMintPubkey);

    const positionAcc = await vsrProgram.account.positionV0.fetchNullable(
      positionPubkey
    );

    if (!positionAcc) {
      throw errors.NOT_FOUND({ message: "Position not found" });
    }

    await requirePositionOwnership(
      connection,
      positionMintPubkey,
      walletPubkey,
      errors
    );

    const delegatedPosKey = delegatedPositionKey(positionPubkey)[0];
    const delegatedPositionAcc =
      await hsdProgram.account.delegatedPositionV0.fetchNullable(
        delegatedPosKey
      );

    if (!delegatedPositionAcc) {
      throw errors.BAD_REQUEST({ message: "Position is not delegated" });
    }

    const registrar = await vsrProgram.account.registrar.fetch(
      positionAcc.registrar
    );
    const proxyConfig = await proxyProgram.account.proxyConfigV0.fetch(
      registrar.proxyConfig
    );

    const clock = await connection.getAccountInfo(SYSVAR_CLOCK_PUBKEY);
    const unixTime = clock!.data.readBigInt64LE(8 * 4);
    // The program judges the lockup, expiration and season against
    // `registrar.clock_unix_timestamp()`, the cluster clock plus the
    // registrar's time_offset. Zero on mainnet; tests dial it forward.
    const now = new BN(Number(unixTime)).add(registrar.timeOffset);

    const lockupKind = getLockupKind(positionAcc.lockup);
    if (
      lockupKind !== LockupKind.CONSTANT &&
      positionAcc.lockup.endTs.lte(now)
    ) {
      throw errors.BAD_REQUEST({
        message: "Position lockup has fully decayed and cannot be extended",
      });
    }

    if (delegatedPositionAcc.expirationTs.lte(now)) {
      throw errors.BAD_REQUEST({
        message:
          "Delegation has expired and cannot be extended. Re-delegate the position instead.",
      });
    }

    const tag = generateTransactionTag({
      type: TRANSACTION_TYPES.DELEGATION_EXTEND,
      walletAddress,
      positionMint,
    });

    const seasonEnd = getCurrentSeasonEnd(proxyConfig.seasons || [], now);

    if (!seasonEnd) {
      throw errors.BAD_REQUEST({
        message: "No new valid expiration timestamp found",
      });
    }

    const lockupEnd = lockupEffectiveEndTs(positionAcc.lockup);
    const newExpirationTs = BN.min(seasonEnd, lockupEnd);

    if (delegatedPositionAcc.expirationTs.gte(newExpirationTs)) {
      return {
        transactionData: { transactions: [], parallel: false, tag },
        estimatedSolFee: await toTokenAmountOutput(
          new BN(0),
          NATIVE_MINT.toBase58()
        ),
      };
    }

    if (
      extendClosesInCurrentEpoch({
        expirationTs: delegatedPositionAcc.expirationTs,
        newExpirationTs,
        now,
      })
    ) {
      throw errors.BAD_REQUEST({
        message: DELEGATION_CLOSES_THIS_EPOCH,
      });
    }

    const subDaoAcc = await hsdProgram.account.subDaoV0.fetch(
      delegatedPositionAcc.subDao
    );

    const instructions: TransactionInstruction[] = [];

    instructions.push(
      await hsdProgram.methods
        .extendExpirationTsV0()
        .accountsStrict(
          extendExpirationAccounts({
            wallet: walletPubkey,
            position: positionPubkey,
            positionMint: positionMintPubkey,
            lockupEndTs: lockupEnd,
            genesisEndTs: positionAcc.genesisEnd,
            registrar: positionAcc.registrar,
            proxyConfig: registrar.proxyConfig,
            dao: subDaoAcc.dao,
            delegatedPosition: delegatedPosKey,
            subDao: delegatedPositionAcc.subDao,
            now,
            expirationTs: delegatedPositionAcc.expirationTs,
            seasonEndTs: seasonEnd,
          })
        )
        .instruction()
    );

    const tx = await buildVersionedTransaction({
      connection,
      draft: { instructions, feePayer: walletPubkey },
    });

    const [txFee, walletBalance] = await Promise.all([
      getTransactionFee(connection, tx),
      connection.getBalance(walletPubkey),
    ]);
    if (walletBalance < txFee) {
      throw errors.INSUFFICIENT_FUNDS({
        message: "Insufficient SOL balance for transaction fees",
        data: { required: txFee, available: walletBalance },
      });
    }

    return {
      transactionData: {
        transactions: [
          {
            serializedTransaction: serializeTransaction(tx),
            metadata: {
              type: "delegation_extend",
              description: "Extend delegation expiration",
            },
          },
        ],
        parallel: false,
        tag,
        actionMetadata: { type: "delegation_extend", positionMint },
      },
      estimatedSolFee: await toTokenAmountOutput(
        new BN(txFee),
        NATIVE_MINT.toBase58()
      ),
    };
  }
);
