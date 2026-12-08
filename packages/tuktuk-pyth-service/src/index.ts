import { AnchorProvider, Program, Wallet } from "@anchor-lang/core";
import { convertIdlToCamelCase } from "@anchor-lang/core/dist/cjs/idl";
import cors from "@fastify/cors";
import {
  allowedTaskQueues,
  init as initHplCrons,
  urlOrigins,
} from "@helium/hpl-crons-sdk";
import { Tuktuk } from "@helium/tuktuk-idls/lib/types/tuktuk";
import { customSignerKey, init } from "@helium/tuktuk-sdk";
import { HermesClient } from "@pythnetwork/hermes-client";
import { parseAccumulatorUpdateData } from "@pythnetwork/price-service-sdk";
import { PythSolanaReceiver } from "@pythnetwork/pyth-solana-receiver";
import {
  getConfigPda,
  getGuardianSetPda,
  getTreasuryPda,
} from "@pythnetwork/pyth-solana-receiver/address";
import {
  Connection,
  Keypair,
  PublicKey,
  TransactionInstruction,
} from "@solana/web3.js";
import Fastify, { FastifyInstance } from "fastify";
import {
  IS_LEGACY_RECEIVER,
  KEYPAIR,
  PYTH_API_KEY,
  PYTH_HERMES_URL,
  PYTH_PUSH_ORACLE_PROGRAM_ID,
  PYTH_RECEIVER_PROGRAM_ID,
  SOLANA_URL,
  WORMHOLE_PROGRAM_ID,
} from "./env";
import { PythPriceUpdate } from "./model";
import { IDL } from "./wormhole";
import { registerWrite } from "./writeRoute";

// @ts-ignore
const camelCaseIDL = convertIdlToCamelCase(IDL);
// Vendored wormhole IDL with its address swapped for the configured program.
const wormholeIdl = {
  ...camelCaseIDL,
  address: WORMHOLE_PROGRAM_ID.toBase58(),
};

// Encoded-VAA PDA seeds. The pro instance namespaces with "v2" so it never
// collides with the legacy crank's PDA for the same feed on a shared task
// queue; the legacy instance keeps the original seeds so a redeploy from this
// image doesn't orphan its in-flight continuation chains.
const encodedVaaSeeds = (feedId: number[] | Uint8Array): Buffer[] =>
  IS_LEGACY_RECEIVER
    ? [Buffer.from("vaa"), Buffer.from(feedId)]
    : [Buffer.from("vaa"), Buffer.from("v2"), Buffer.from(feedId)];

// One shared RPC connection — makePythReceiver runs on every task tick, and a
// fresh Connection per call would defeat HTTP keep-alive to the RPC node.
const connection = new Connection(SOLANA_URL);

const makePythReceiver = (payer: PublicKey) =>
  new PythSolanaReceiver({
    connection,
    wallet: {
      publicKey: payer,
    } as Wallet,
    receiverProgramId: PYTH_RECEIVER_PROGRAM_ID,
    pushOracleProgramId: PYTH_PUSH_ORACLE_PROGRAM_ID,
    wormholeProgramId: WORMHOLE_PROGRAM_ID,
  });

const server: FastifyInstance = Fastify({
  logger: true,
});

server.register(cors, {
  origin: "*",
});

server.get("/health", async () => {
  return { ok: true };
});

const wallet = new Wallet(KEYPAIR);

const provider = new AnchorProvider(connection, wallet, {
  commitment: "finalized",
});
let tuktukProgram: Promise<Program<Tuktuk>> | null = null;
function getTuktukProgram() {
  if (!tuktukProgram) {
    tuktukProgram = init(provider);
  }
  return tuktukProgram;
}

interface ProcessVaaConfig {
  index: number;
  priceUpdateId: string;
}

const VAA_START = 46;

async function buildEncodedVaaCreateInstruction(
  wormholeProgram: Program<any>,
  vaa: Buffer,
  encodedVaaKeypair: Keypair,
) {
  const encodedVaaSize = vaa.length + VAA_START;
  // @ts-ignore
  return await wormholeProgram.account.encodedVaa.createInstruction(
    encodedVaaKeypair,
    encodedVaaSize,
  );
}

async function generateAllVaaInstructions(
  accumulatorUpdateData: ReturnType<typeof parseAccumulatorUpdateData>,
  feedId: number[],
  priceUpdateId: string,
  taskQueue: PublicKey,
  pythProgram: PythSolanaReceiver,
) {
  const vaa = accumulatorUpdateData.vaa;
  const encodedVaaKeypair = new Keypair();
  const [tuktukEncodedVaa, bump] = customSignerKey(
    taskQueue,
    encodedVaaSeeds(feedId),
  );
  const wormholeProgram = new Program(wormholeIdl, pythProgram.provider);

  const vaaExists = await provider.connection.getAccountInfo(tuktukEncodedVaa);
  const initInstructions: {
    instruction: TransactionInstruction;
    accountsSize: number;
  }[] = [];
  if (vaaExists) {
    const { instruction: closeInstruction } =
      await pythProgram.buildCloseEncodedVaaInstruction(tuktukEncodedVaa);
    initInstructions.push({ instruction: closeInstruction, accountsSize: 32 });
  }

  // Create and init instructions
  const createInstruction = await buildEncodedVaaCreateInstruction(
    wormholeProgram,
    vaa,
    encodedVaaKeypair,
  );
  const initInstruction = await wormholeProgram.methods
    .initEncodedVaa()
    .accounts({
      encodedVaa: encodedVaaKeypair.publicKey,
    })
    .instruction();
  initInstructions.push(
    { instruction: createInstruction, accountsSize: 32 },
    { instruction: initInstruction, accountsSize: 32 },
  );

  // VAA write instructions with proper chunking
  const chunkSize = 370;
  const writeInstructions: {
    instruction: TransactionInstruction;
    accountsSize: number;
  }[] = [];
  let writeIndex = 0;
  for (let i = 0; i < vaa.length; i += chunkSize) {
    const chunk = vaa.subarray(i, Math.min(i + chunkSize, vaa.length));

    const writeInstruction = await wormholeProgram.methods
      .writeEncodedVaa({
        index: i,
        data: chunk,
      })
      .accounts({
        draftVaa: encodedVaaKeypair.publicKey,
      })
      .instruction();

    writeInstructions.push({ instruction: writeInstruction, accountsSize: 32 });
    writeIndex++;
  }

  // Verify instruction
  const verifyInstruction = await wormholeProgram.methods
    .verifyEncodedVaaV1()
    .accounts({
      guardianSet: getGuardianSetPda(
        vaa.readUInt32BE(1),
        wormholeProgram.programId,
      ),
      draftVaa: encodedVaaKeypair.publicKey,
    })
    .instruction();

  // Final price update instruction
  const priceUpdateInstruction = await pythProgram.pushOracle.methods
    .updatePriceFeed(
      {
        merklePriceUpdate: {
          message: accumulatorUpdateData.updates[0].message,
          proof: accumulatorUpdateData.updates[0].proof,
        },
        treasuryId: 0,
      },
      0,
      Array.from(feedId),
    )
    .accounts({
      encodedVaa: tuktukEncodedVaa,
      priceFeedAccount: new PublicKey(priceUpdateId),
      treasury: getTreasuryPda(0, pythProgram.receiver.programId),
      config: getConfigPda(pythProgram.receiver.programId),
      pythSolanaReceiver: pythProgram.receiver.programId,
    })
    .instruction();

  return {
    allInstructions: [
      ...initInstructions,
      ...writeInstructions,
      { instruction: verifyInstruction, accountsSize: 32 },
      { instruction: priceUpdateInstruction, accountsSize: 5 * 32 },
    ],
    encodedVaaAddress: encodedVaaKeypair.publicKey,
    tuktukEncodedVaa,
    bump,
  };
}

// Price accounts this service writes. start() fails when none is set.
const PYTH_PRICE_ACCOUNTS = (process.env.PYTH_PRICE_ACCOUNTS || "")
  .split(",")
  .map((account) => account.trim())
  .filter(Boolean)
  .map((account) => new PublicKey(account));
// Origins of the task URLs. start() fails when none is set.
const PYTH_URL_ORIGINS = urlOrigins(
  process.env.PYTH_URL_ORIGINS,
  "PYTH_URL_ORIGINS",
);

registerWrite(server, {
  keypair: KEYPAIR,
  priceAccounts: PYTH_PRICE_ACCOUNTS,
  allowedQueues: allowedTaskQueues(process.env.PYTH_TASK_QUEUES),
  allowedOrigins: PYTH_URL_ORIGINS,
  getTuktukProgram,
  getHplCronsProgram: () => initHplCrons(provider),
  connection: provider.connection,
  makePythReceiver,
  hermes: new HermesClient(
    PYTH_HERMES_URL,
    PYTH_API_KEY
      ? { headers: { Authorization: `Bearer ${PYTH_API_KEY}` } }
      : {},
  ),
  priceUpdates: PythPriceUpdate,
  encodedVaaSeeds,
  generateAllVaaInstructions: (priceUpdate, ...args) =>
    generateAllVaaInstructions(
      parseAccumulatorUpdateData(Buffer.from(priceUpdate, "base64")),
      ...args,
    ),
});

const start = async () => {
  try {
    if (PYTH_PRICE_ACCOUNTS.length === 0) {
      throw new Error("PYTH_PRICE_ACCOUNTS is not set");
    }
    if (PYTH_URL_ORIGINS.length === 0) {
      throw new Error("PYTH_URL_ORIGINS is not set");
    }
    const port = process.env.PORT ? Number(process.env.PORT) : 8081;
    await server.listen({
      port,
      host: "0.0.0.0",
    });

    await PythPriceUpdate.sync({ alter: true });

    server.server.address();
    console.log(`Started server on 0.0.0.0:${port}`);
  } catch (err) {
    server.log.error(err);
    process.exit(1);
  }
};

start();
