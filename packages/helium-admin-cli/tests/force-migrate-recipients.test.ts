import { BN, BorshInstructionCoder, Idl } from "@anchor-lang/core";
import { TASK_QUEUE_ID } from "@helium/hpl-crons-sdk";
import { recipientKey } from "@helium/lazy-distributor-sdk";
import { HNT_MINT } from "@helium/spl-utils";
import {
  createApproveInstruction,
  createAssociatedTokenAccountIdempotentInstruction,
  createAssociatedTokenAccountInstruction,
  createCloseAccountInstruction,
  createHarvestWithheldTokensToMintInstruction,
  createRecoverNestedInstruction,
  createSetAuthorityInstruction,
  createTransferCheckedInstruction,
  createTransferCheckedWithFeeInstruction,
  createTransferInstruction,
  AuthorityType,
  getAssociatedTokenAddressSync,
  NATIVE_MINT,
  NATIVE_MINT_2022,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import {
  AddressLookupTableAccount,
  ComputeBudgetProgram,
  Keypair,
  PublicKey,
  SystemProgram,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";
import { getLeafAssetId } from "@metaplex-foundation/mpl-bubblegum";
import bs58 from "bs58";
import { expect } from "chai";
import {
  checkRecipients,
  JITO_TIP_ACCOUNTS,
  RecipientContext,
  RecipientVerdict,
} from "../src/force-migrate/recipients";
import {
  HNT_LAZY_DISTRIBUTOR,
  preTaskUrl,
} from "../src/force-migrate/overview";

const key = () => Keypair.generate().publicKey;
const source = key();
const destination = key();
const feePayer = key();
const stranger = key();
const blockhash = bs58.encode(Buffer.alloc(32, 9));
const MEMO = new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");

const tx = (
  instructions: TransactionInstruction[],
  tables: AddressLookupTableAccount[] = []
) =>
  new VersionedTransaction(
    new TransactionMessage({
      payerKey: feePayer,
      recentBlockhash: blockhash,
      instructions,
    }).compileToV0Message(tables)
  );

const check = (
  instructions: TransactionInstruction[],
  tables: AddressLookupTableAccount[] = []
): RecipientVerdict =>
  checkRecipients([tx(instructions, tables)], {
    source,
    destination,
    feePayer,
    tables,
    splits: [],
    destinationMints: [],
    rewardDestinations: [],
  });

const ok = (v: RecipientVerdict) => expect(v).to.deep.equal({ kind: "ok" });
const refused = (v: RecipientVerdict, reason: string) =>
  expect(v).to.deep.equal({ kind: "refused", reason });

const table = (addresses: PublicKey[], at = key()) =>
  new AddressLookupTableAccount({
    key: at,
    state: {
      deactivationSlot: BigInt("18446744073709551615"),
      lastExtendedSlot: 0,
      lastExtendedSlotStartIndex: 0,
      authority: undefined,
      addresses,
    },
  });

/**
 * Program address, discriminator and account order of each Anchor instruction,
 * copied from the IDL of its program.
 */
const IDL = {
  transfer_position_v0: {
    program: "hvsrNC3NKbcryqDs2DocYHZ9yPKEVzdSjQG6RVtK1s8",
    discriminator: [13, 19, 112, 27, 248, 208, 38, 145],
    accounts: [
      "payer",
      "position",
      "mint",
      "from_token_account",
      "to_token_account",
      "from",
      "to",
      "system_program",
      "token_program",
      "associated_token_program",
    ],
  },
  transfer: {
    program: "BGUMAp9Gq7iTEuizy4pqaxsTyUCBK68MDfK752saRPUY",
    discriminator: [163, 52, 200, 231, 140, 3, 69, 186],
    accounts: [
      "tree_authority",
      "leaf_owner",
      "leaf_delegate",
      "new_leaf_owner",
      "merkle_tree",
      "log_wrapper",
      "compression_program",
      "system_program",
    ],
  },
  delegate: {
    program: "BGUMAp9Gq7iTEuizy4pqaxsTyUCBK68MDfK752saRPUY",
    discriminator: [90, 147, 75, 178, 85, 88, 4, 137],
    accounts: [
      "tree_authority",
      "leaf_owner",
      "previous_leaf_delegate",
      "new_leaf_delegate",
      "merkle_tree",
      "log_wrapper",
      "compression_program",
      "system_program",
    ],
  },
  update_compression_destination_v0: {
    program: "1azyuavdMyvsivtNxPoz6SucD18eDHeXzFCUPq5XU7w",
    discriminator: [117, 200, 55, 44, 62, 195, 201, 81],
    accounts: [
      "recipient",
      "owner",
      "destination",
      "merkle_tree",
      "compression_program",
    ],
  },
  remove_entity_from_cron_v0: {
    program: "hcrLPFgFUY6sCUKzqLWxXx5bntDiDCrAZVcrXfx9AHu",
    discriminator: [191, 93, 2, 172, 127, 3, 1, 16],
    accounts: [
      "rent_refund",
      "user_authority",
      "authority",
      "cron_job",
      "cron_job_transaction",
      "system_program",
      "cron_program",
    ],
  },
  close_entity_claim_cron_v0: {
    program: "hcrLPFgFUY6sCUKzqLWxXx5bntDiDCrAZVcrXfx9AHu",
    discriminator: [224, 5, 69, 48, 156, 173, 52, 119],
    accounts: [
      "payer",
      "rent_refund",
      "user_authority",
      "authority",
      "user_cron_jobs",
      "cron_job",
      "cron_job_name_mapping",
      "system_program",
      "tuktuk_program",
      "cron_program",
      "task_return_account_1",
      "task_return_account_2",
    ],
  },
  close_mini_fanout_v0: {
    program: "mfanLprNnaiP4RX9Zz1BMcDosYHCqnG24H1fMEbi9Gn",
    discriminator: [109, 146, 148, 131, 197, 10, 203, 100],
    accounts: [
      "owner",
      "mini_fanout",
      "mint",
      "queue_authority",
      "task_queue_authority",
      "rent_refund",
      "task_queue",
      "next_task",
      "token_account",
      "owner_token_account",
      "next_pre_task",
      "task_rent_refund",
      "tuktuk_program",
      "system_program",
      "token_program",
      "associated_token_program",
    ],
  },
  initialize_mini_fanout_v0: {
    program: "mfanLprNnaiP4RX9Zz1BMcDosYHCqnG24H1fMEbi9Gn",
    discriminator: [12, 208, 96, 31, 251, 243, 182, 247],
    accounts: [
      "payer",
      "owner",
      "namespace",
      "mini_fanout",
      "task_queue",
      "rent_refund",
      "mint",
      "token_account",
      "queue_authority",
      "system_program",
      "associated_token_program",
      "token_program",
    ],
  },
  schedule_task_v0: {
    program: "mfanLprNnaiP4RX9Zz1BMcDosYHCqnG24H1fMEbi9Gn",
    discriminator: [234, 204, 179, 241, 249, 180, 152, 110],
    accounts: [
      "payer",
      "mini_fanout",
      "next_task",
      "next_pre_task",
      "queue_authority",
      "task_queue_authority",
      "task_queue",
      "task",
      "pre_task",
      "tuktuk_program",
      "system_program",
    ],
  },
  close_welcome_pack_v0: {
    program: "we1cGnTxTkDP9Sk49dw1d3T7ik7V2NfnY4qDGCDHXfC",
    discriminator: [220, 222, 184, 125, 100, 243, 243, 172],
    accounts: [
      "owner",
      "welcome_pack",
      "user_welcome_packs",
      "rent_refund",
      "merkle_tree",
      "tree_authority",
      "log_wrapper",
      "compression_program",
      "system_program",
      "bubblegum_program",
      "recipient",
      "lazy_distributor_program",
    ],
  },
};

/**
 * The arguments of initialize_mini_fanout_v0 and their types, copied from the
 * IDL of the program. Anchor encodes the test data with it.
 */
const MINI_FANOUT_ARGS = new BorshInstructionCoder({
  address: IDL.initialize_mini_fanout_v0.program,
  metadata: { name: "mini_fanout", version: "0.1.11", spec: "0.1.0" },
  instructions: [
    {
      name: "initializeMiniFanoutV0",
      discriminator: IDL.initialize_mini_fanout_v0.discriminator,
      accounts: [],
      args: [
        {
          name: "args",
          type: { defined: { name: "initializeMiniFanoutArgsV0" } },
        },
      ],
    },
  ],
  types: [
    {
      name: "initializeMiniFanoutArgsV0",
      type: {
        kind: "struct",
        fields: [
          { name: "schedule", type: "string" },
          {
            name: "shares",
            type: { vec: { defined: { name: "miniFanoutShareArgV0" } } },
          },
          { name: "seed", type: "bytes" },
          {
            name: "preTask",
            type: { option: { defined: { name: "transactionSourceV0" } } },
          },
        ],
      },
    },
    {
      name: "miniFanoutShareArgV0",
      type: {
        kind: "struct",
        fields: [
          { name: "wallet", type: "pubkey" },
          { name: "share", type: { defined: { name: "share" } } },
        ],
      },
    },
    {
      name: "share",
      type: {
        kind: "enum",
        variants: [
          { name: "share", fields: [{ name: "amount", type: "u32" }] },
          { name: "fixed", fields: [{ name: "amount", type: "u64" }] },
        ],
      },
    },
    {
      name: "transactionSourceV0",
      type: {
        kind: "enum",
        variants: [
          {
            name: "compiledV0",
            fields: [{ defined: { name: "compiledTransactionV0" } }],
          },
          {
            name: "remoteV0",
            fields: [
              { name: "url", type: "string" },
              { name: "signer", type: "pubkey" },
            ],
          },
        ],
      },
    },
    {
      name: "compiledTransactionV0",
      type: {
        kind: "struct",
        fields: [
          { name: "numRwSigners", type: "u8" },
          { name: "numRoSigners", type: "u8" },
          { name: "numRw", type: "u8" },
          { name: "accounts", type: { vec: "pubkey" } },
          {
            name: "instructions",
            type: { vec: { defined: { name: "compiledInstructionV0" } } },
          },
          { name: "signerSeeds", type: { vec: { vec: "bytes" } } },
        ],
      },
    },
    {
      name: "compiledInstructionV0",
      type: {
        kind: "struct",
        fields: [
          { name: "programIdIndex", type: "u8" },
          { name: "accounts", type: "bytes" },
          { name: "data", type: "bytes" },
        ],
      },
    },
  ],
} as Idl);

/**
 * An Anchor instruction. An account that is not given gets a new key. Without
 * data, the arguments are four zero bytes.
 */
const anchorIx = (
  name: keyof typeof IDL,
  accounts: Record<string, PublicKey> = {},
  data?: Buffer
) => {
  const idl = IDL[name];
  for (const a of Object.keys(accounts))
    if (!idl.accounts.includes(a)) throw new Error(`${name} has no ${a}`);
  return new TransactionInstruction({
    programId: new PublicKey(idl.program),
    keys: idl.accounts.map((a) => ({
      pubkey: accounts[a] ?? key(),
      isSigner: false,
      isWritable: true,
    })),
    data: data ?? Buffer.from([...idl.discriminator, 0, 0, 0, 0]),
  });
};

/** An instruction of the program that the migrate endpoint does not build. */
const otherIx = (name: keyof typeof IDL) =>
  new TransactionInstruction({
    programId: new PublicKey(IDL[name].program),
    keys: [{ pubkey: source, isSigner: true, isWritable: true }],
    data: Buffer.from([1, 2, 3, 4, 5, 6, 7, 8]),
  });

const sol = (fromPubkey: PublicKey, toPubkey: PublicKey) =>
  SystemProgram.transfer({ fromPubkey, toPubkey, lamports: 5 });

/**
 * A Bubblegum transfer or delegate of the leaf with the nonce. The arguments:
 * root, data hash, creator hash (32 bytes each), nonce (u64), index (u32).
 */
const leafIx = (
  name: "transfer" | "delegate",
  accounts: Record<string, PublicKey>,
  nonce = 7
) => {
  const args = Buffer.alloc(108);
  args.writeBigUInt64LE(BigInt(nonce), 96);
  args.writeUInt32LE(nonce, 104);
  return anchorIx(
    name,
    accounts,
    Buffer.from([...IDL[name].discriminator, ...args])
  );
};

describe("checkRecipients", () => {
  describe("programs", () => {
    it("takes compute budget and memo instructions", () => {
      ok(
        check([
          ComputeBudgetProgram.setComputeUnitLimit({ units: 200_000 }),
          ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 1 }),
          new TransactionInstruction({
            programId: MEMO,
            keys: [{ pubkey: source, isSigner: true, isWritable: false }],
            data: Buffer.alloc(0),
          }),
        ])
      );
    });

    it("refuses a program that is not on the list", () => {
      const programId = key();
      refused(
        check([
          sol(source, destination),
          new TransactionInstruction({
            programId,
            keys: [],
            data: Buffer.alloc(0),
          }),
        ]),
        `tx 1 ix 2: program ${programId.toBase58()} is not allowed`
      );
    });

    it("names the transaction of the instruction it refuses", () => {
      refused(
        checkRecipients(
          [tx([sol(source, destination)]), tx([sol(source, stranger)])],
          {
            source,
            destination,
            feePayer,
            tables: [],
            splits: [],
            destinationMints: [],
            rewardDestinations: [],
          }
        ),
        "tx 2 ix 1 system transfer: the source pays an account that is not the destination"
      );
    });
  });

  describe("system program", () => {
    it("takes SOL from the source to the destination", () => {
      ok(check([sol(source, destination)]));
    });

    it("refuses SOL from the source to any other account", () => {
      for (const to of [stranger, feePayer, JITO_TIP_ACCOUNTS[0]])
        refused(
          check([sol(source, to)]),
          "tx 1 ix 1 system transfer: the source pays an account that is not the destination"
        );
    });

    it("takes a Jito tip from the fee payer, with the source as a third key", () => {
      for (const tipAccount of JITO_TIP_ACCOUNTS) {
        const tip = sol(feePayer, tipAccount);
        tip.keys.push({ pubkey: source, isSigner: true, isWritable: false });
        ok(check([tip]));
      }
    });

    it("refuses SOL from the fee payer to an account that is no tip account", () => {
      refused(
        check([sol(feePayer, stranger)]),
        "tx 1 ix 1 system transfer: the fee payer pays an account that is not a tip account or a new mini fanout"
      );
    });

    it("refuses SOL from a sender that is not the source or the fee payer", () => {
      for (const to of [destination, JITO_TIP_ACCOUNTS[0]])
        refused(
          check([sol(stranger, to)]),
          "tx 1 ix 1 system transfer: the sender is not the source or the fee payer"
        );
    });

    it("refuses a system instruction that is not a transfer", () => {
      refused(
        check([
          SystemProgram.assign({ accountPubkey: source, programId: stranger }),
        ]),
        "tx 1 ix 1: system instruction 1 is not allowed"
      );
      refused(
        check([
          SystemProgram.createAccount({
            fromPubkey: source,
            newAccountPubkey: stranger,
            lamports: 5,
            space: 0,
            programId: SystemProgram.programId,
          }),
        ]),
        "tx 1 ix 1: system instruction 0 is not allowed"
      );
    });
  });

  describe("token program", () => {
    const mint = key();
    const sourceAta = getAssociatedTokenAddressSync(mint, source);
    const destAta = getAssociatedTokenAddressSync(mint, destination);

    it("takes tokens to the destination's token account, then the close", () => {
      ok(
        check([
          createTransferCheckedInstruction(
            sourceAta,
            mint,
            destAta,
            source,
            7,
            8
          ),
          createCloseAccountInstruction(sourceAta, destination, source),
        ])
      );
    });

    it("takes a close that refunds the fee payer for the token account it creates", () => {
      ok(
        check([
          createAssociatedTokenAccountIdempotentInstruction(
            feePayer,
            destAta,
            destination,
            mint
          ),
          createTransferCheckedInstruction(
            sourceAta,
            mint,
            destAta,
            source,
            7,
            8
          ),
          createCloseAccountInstruction(sourceAta, feePayer, source),
        ])
      );
    });

    it("refuses a fee payer refund when the destination had the token account before", () => {
      refused(
        checkRecipients(
          [
            tx([
              createAssociatedTokenAccountIdempotentInstruction(
                feePayer,
                destAta,
                destination,
                mint
              ),
              createTransferCheckedInstruction(
                sourceAta,
                mint,
                destAta,
                source,
                7,
                8
              ),
              createCloseAccountInstruction(sourceAta, feePayer, source),
            ]),
          ],
          {
            source,
            destination,
            feePayer,
            tables: [],
            splits: [],
            destinationMints: [mint.toBase58()],
            rewardDestinations: [],
          }
        ),
        "tx 1 ix 3 token closeAccount: the rent goes to the fee payer for an account that must refund the destination"
      );
    });

    it("takes a close that refunds the fee payer for the position it moves", () => {
      ok(
        check([
          anchorIx("transfer_position_v0", {
            payer: feePayer,
            mint,
            from: source,
            to: destination,
            to_token_account: destAta,
          }),
          createCloseAccountInstruction(sourceAta, feePayer, source),
        ])
      );
    });

    it("refuses a close that refunds the fee payer for any other account", () => {
      const why =
        "token closeAccount: the rent goes to the fee payer for an account that must refund the destination";
      refused(
        check([createCloseAccountInstruction(sourceAta, feePayer, source)]),
        `tx 1 ix 1 ${why}`
      );
      const create = createAssociatedTokenAccountIdempotentInstruction(
        feePayer,
        destAta,
        destination,
        mint
      );
      for (const account of [
        getAssociatedTokenAddressSync(key(), source),
        getAssociatedTokenAddressSync(mint, stranger),
      ])
        refused(
          check([
            create,
            createCloseAccountInstruction(account, feePayer, source),
          ]),
          `tx 1 ix 2 ${why}`
        );
      // A create that is refused gives the fee payer no refund.
      refused(
        check([
          createCloseAccountInstruction(sourceAta, feePayer, source),
          createAssociatedTokenAccountIdempotentInstruction(
            source,
            destAta,
            destination,
            mint
          ),
        ]),
        `tx 1 ix 1 ${why}`
      );
    });

    it("refuses a wrapped SOL close that refunds the fee payer", () => {
      const sourceWsol = getAssociatedTokenAddressSync(NATIVE_MINT, source);
      const create = createAssociatedTokenAccountIdempotentInstruction(
        feePayer,
        getAssociatedTokenAddressSync(NATIVE_MINT, destination),
        destination,
        NATIVE_MINT
      );
      refused(
        check([
          create,
          createCloseAccountInstruction(sourceWsol, feePayer, source),
        ]),
        "tx 1 ix 2 token closeAccount: the rent goes to the fee payer for an account that must refund the destination"
      );
      ok(
        check([
          create,
          createCloseAccountInstruction(sourceWsol, destination, source),
        ])
      );
    });

    it("refuses tokens to any other token account", () => {
      const why =
        "tx 1 ix 1 token transferChecked: the recipient is not the destination's token account for the mint";
      for (const to of [
        getAssociatedTokenAddressSync(mint, stranger),
        getAssociatedTokenAddressSync(key(), destination),
        destination,
      ])
        refused(
          check([
            createTransferCheckedInstruction(sourceAta, mint, to, source, 7, 8),
          ]),
          why
        );
    });

    it("refuses a close that pays the rent to any other account", () => {
      for (const to of [stranger, source])
        refused(
          check([createCloseAccountInstruction(sourceAta, to, source)]),
          "tx 1 ix 1 token closeAccount: the rent goes to an account that is not the destination or the fee payer"
        );
    });

    it("refuses every other token instruction", () => {
      refused(
        check([createTransferInstruction(sourceAta, destAta, source, 7)]),
        "tx 1 ix 1: token instruction 3 is not allowed"
      );
      refused(
        check([createApproveInstruction(sourceAta, stranger, source, 7)]),
        "tx 1 ix 1: token instruction 4 is not allowed"
      );
      refused(
        check([
          createSetAuthorityInstruction(
            sourceAta,
            source,
            AuthorityType.AccountOwner,
            stranger
          ),
        ]),
        "tx 1 ix 1: token instruction 6 is not allowed"
      );
    });
  });

  describe("associated token program", () => {
    const mint = key();
    const destAta = getAssociatedTokenAddressSync(mint, destination);

    it("takes a token account that the fee payer creates for the destination", () => {
      ok(
        check([
          createAssociatedTokenAccountIdempotentInstruction(
            feePayer,
            destAta,
            destination,
            mint
          ),
          createAssociatedTokenAccountInstruction(
            feePayer,
            destAta,
            destination,
            mint
          ),
        ])
      );
    });

    it("refuses a token account for any other owner", () => {
      refused(
        check([
          createAssociatedTokenAccountIdempotentInstruction(
            feePayer,
            getAssociatedTokenAddressSync(mint, stranger),
            stranger,
            mint
          ),
        ]),
        "tx 1 ix 1 associated token create: the owner is not the destination"
      );
    });

    it("refuses a token account that the source pays for", () => {
      refused(
        check([
          createAssociatedTokenAccountIdempotentInstruction(
            source,
            destAta,
            destination,
            mint
          ),
        ]),
        "tx 1 ix 1 associated token create: the payer is not the fee payer"
      );
    });

    it("refuses every other associated token instruction", () => {
      const nested = key();
      refused(
        check([
          createRecoverNestedInstruction(
            getAssociatedTokenAddressSync(nested, destAta, true),
            nested,
            getAssociatedTokenAddressSync(nested, destination),
            destAta,
            mint,
            destination
          ),
        ]),
        "tx 1 ix 1: associated token instruction 2 is not allowed"
      );
    });
  });

  describe("token-2022 program", () => {
    const mint = key();
    const ata = (owner: PublicKey, of = mint) =>
      getAssociatedTokenAddressSync(of, owner, true, TOKEN_2022_PROGRAM_ID);
    const sourceAta = ata(source);
    const destAta = ata(destination);
    const transfer = (to: PublicKey) =>
      createTransferCheckedInstruction(
        sourceAta,
        mint,
        to,
        source,
        7,
        8,
        [],
        TOKEN_2022_PROGRAM_ID
      );
    const close = (to: PublicKey, account = sourceAta) =>
      createCloseAccountInstruction(
        account,
        to,
        source,
        [],
        TOKEN_2022_PROGRAM_ID
      );
    const create = (payer = feePayer, owner = destination) =>
      createAssociatedTokenAccountIdempotentInstruction(
        payer,
        ata(owner),
        owner,
        mint,
        TOKEN_2022_PROGRAM_ID
      );

    it("takes tokens to the destination's Token-2022 account, then the close", () => {
      ok(check([transfer(destAta), close(destination)]));
    });

    it("takes a transfer that leaves the source account open", () => {
      ok(check([create(), transfer(destAta)]));
    });

    it("takes a close that refunds the fee payer for the token account it creates", () => {
      ok(check([create(), transfer(destAta), close(feePayer)]));
    });

    it("refuses tokens to any other token account", () => {
      for (const to of [
        ata(stranger),
        ata(destination, key()),
        getAssociatedTokenAddressSync(mint, destination),
        destination,
      ])
        refused(
          check([transfer(to)]),
          "tx 1 ix 1 token-2022 transferChecked: the recipient is not the destination's token account for the mint"
        );
    });

    it("refuses a token account for any other owner or payer", () => {
      refused(
        check([create(feePayer, stranger)]),
        "tx 1 ix 1 associated token create: the owner is not the destination"
      );
      refused(
        check([create(source)]),
        "tx 1 ix 1 associated token create: the payer is not the fee payer"
      );
    });

    it("refuses a close that pays the rent to any other account", () => {
      for (const to of [stranger, source])
        refused(
          check([close(to)]),
          "tx 1 ix 1 token-2022 closeAccount: the rent goes to an account that is not the destination or the fee payer"
        );
    });

    it("refuses a close that refunds the fee payer for any other account", () => {
      const why =
        "token-2022 closeAccount: the rent goes to the fee payer for an account that must refund the destination";
      refused(check([close(feePayer)]), `tx 1 ix 1 ${why}`);
      for (const account of [
        ata(source, key()),
        ata(stranger),
        getAssociatedTokenAddressSync(mint, source),
      ])
        refused(
          check([create(), close(feePayer, account)]),
          `tx 1 ix 2 ${why}`
        );
    });

    it("takes a harvest of the source account's withheld fees before the close", () => {
      ok(
        check([
          create(),
          transfer(destAta),
          createHarvestWithheldTokensToMintInstruction(
            mint,
            [sourceAta],
            TOKEN_2022_PROGRAM_ID
          ),
          close(feePayer),
        ])
      );
    });

    it("refuses a harvest of an account that is not the source's token account", () => {
      for (const accounts of [[ata(stranger)], [sourceAta, ata(stranger)]])
        refused(
          check([
            createHarvestWithheldTokensToMintInstruction(
              mint,
              accounts,
              TOKEN_2022_PROGRAM_ID
            ),
          ]),
          "tx 1 ix 1 token-2022 harvestWithheldTokensToMint: an account is not the source's token account for the mint"
        );
    });

    it("refuses a harvest under the SPL Token program or with another sub-instruction", () => {
      const harvest = createHarvestWithheldTokensToMintInstruction(
        mint,
        [sourceAta],
        TOKEN_2022_PROGRAM_ID
      );
      refused(
        check([
          new TransactionInstruction({
            programId: TOKEN_PROGRAM_ID,
            keys: harvest.keys,
            data: harvest.data,
          }),
        ]),
        "tx 1 ix 1: token instruction 26 is not allowed"
      );
      refused(
        check([
          new TransactionInstruction({
            programId: TOKEN_2022_PROGRAM_ID,
            keys: harvest.keys,
            data: Buffer.from([26, 3]),
          }),
        ]),
        "tx 1 ix 1: token-2022 instruction 26 is not allowed"
      );
    });

    it("refuses a Token-2022 wrapped SOL close that refunds the fee payer", () => {
      const create2022 = createAssociatedTokenAccountIdempotentInstruction(
        feePayer,
        ata(destination, NATIVE_MINT_2022),
        destination,
        NATIVE_MINT_2022,
        TOKEN_2022_PROGRAM_ID
      );
      refused(
        check([create2022, close(feePayer, ata(source, NATIVE_MINT_2022))]),
        "tx 1 ix 2 token-2022 closeAccount: the rent goes to the fee payer for an account that must refund the destination"
      );
    });

    it("refuses a fee payer refund when the destination had the token account before", () => {
      refused(
        checkRecipients([tx([create(), transfer(destAta), close(feePayer)])], {
          source,
          destination,
          feePayer,
          tables: [],
          splits: [],
          destinationMints: [mint.toBase58()],
          rewardDestinations: [],
        }),
        "tx 1 ix 3 token-2022 closeAccount: the rent goes to the fee payer for an account that must refund the destination"
      );
    });

    it("refuses every other Token-2022 instruction", () => {
      refused(
        check([
          createTransferInstruction(
            sourceAta,
            destAta,
            source,
            7,
            [],
            TOKEN_2022_PROGRAM_ID
          ),
        ]),
        "tx 1 ix 1: token-2022 instruction 3 is not allowed"
      );
      refused(
        check([
          createTransferCheckedWithFeeInstruction(
            sourceAta,
            mint,
            destAta,
            source,
            BigInt(7),
            8,
            BigInt(1)
          ),
        ]),
        "tx 1 ix 1: token-2022 instruction 26 is not allowed"
      );
    });
  });

  describe("wrapped SOL", () => {
    const sourceWsol = getAssociatedTokenAddressSync(NATIVE_MINT, source);

    it("takes the close of the source's wrapped SOL account to the source", () => {
      ok(
        check([
          createCloseAccountInstruction(sourceWsol, source, source),
          sol(source, destination),
        ])
      );
    });

    it("refuses the wrapped SOL close to any other account", () => {
      refused(
        check([createCloseAccountInstruction(sourceWsol, stranger, source)]),
        "tx 1 ix 1 token closeAccount: the rent goes to an account that is not the destination or the fee payer"
      );
    });

    it("refuses a close to the source of any other account", () => {
      for (const account of [
        getAssociatedTokenAddressSync(key(), source),
        getAssociatedTokenAddressSync(NATIVE_MINT, stranger),
        getAssociatedTokenAddressSync(
          NATIVE_MINT,
          source,
          true,
          TOKEN_2022_PROGRAM_ID
        ),
      ])
        refused(
          check([createCloseAccountInstruction(account, source, source)]),
          "tx 1 ix 1 token closeAccount: the rent goes to an account that is not the destination or the fee payer"
        );
    });
  });

  describe("mpl core", () => {
    const CORE = new PublicKey("CoREENxT6tW1HoK8ypY1SxRMZTcVPm7R94rH4PZNhX7d");
    const asset = key();
    const collection = new PublicKey(
      "8Rkh8zZDprVkt652krE5C2iJUCxarEU49WZbwZj1YtEM"
    );
    /** TransferV1 as the endpoint builds it. The program id stands for none. */
    const transferV1 = (
      over: {
        collection?: PublicKey;
        payer?: PublicKey;
        authority?: PublicKey;
        newOwner?: PublicKey;
        data?: number[];
      } = {}
    ) =>
      new TransactionInstruction({
        programId: CORE,
        keys: [
          { pubkey: asset, isSigner: false, isWritable: true },
          {
            pubkey: over.collection ?? CORE,
            isSigner: false,
            isWritable: false,
          },
          { pubkey: over.payer ?? feePayer, isSigner: true, isWritable: true },
          {
            pubkey: over.authority ?? source,
            isSigner: true,
            isWritable: false,
          },
          {
            pubkey: over.newOwner ?? destination,
            isSigner: false,
            isWritable: false,
          },
          { pubkey: CORE, isSigner: false, isWritable: false },
          { pubkey: CORE, isSigner: false, isWritable: false },
        ],
        data: Buffer.from(over.data ?? [14, 0]),
      });

    it("takes a transfer to the destination, with a collection or without", () => {
      ok(check([transferV1()]));
      ok(check([transferV1({ collection })]));
    });

    it("refuses a transfer to any other owner", () => {
      for (const newOwner of [stranger, feePayer, source])
        refused(
          check([transferV1({ newOwner })]),
          "tx 1 ix 1 mpl-core transferV1: the new owner is not the destination"
        );
    });

    it("refuses a transfer that the source pays for", () => {
      refused(
        check([transferV1({ payer: source })]),
        "tx 1 ix 1 mpl-core transferV1: the payer is not the fee payer"
      );
    });

    it("refuses every other MPL Core instruction", () => {
      // 12 is BurnV1, 16 is UpdateV1; a transfer with a proof is no plain one.
      for (const data of [[12, 0], [16, 0, 0, 0], [14, 1], [14]])
        refused(
          check([transferV1({ data })]),
          `tx 1 ix 1: mpl-core instruction ${data
            .slice(0, 2)
            .join(",")} is not allowed`
        );
    });
  });

  describe("voter stake registry", () => {
    const mint = key();
    const good = {
      payer: feePayer,
      mint,
      from: source,
      to: destination,
      to_token_account: getAssociatedTokenAddressSync(mint, destination),
    };
    const at = "tx 1 ix 1 voter-stake-registry transfer_position_v0";

    it("takes a position to the destination", () => {
      ok(check([anchorIx("transfer_position_v0", good)]));
    });

    it("refuses a position to any other owner", () => {
      refused(
        check([anchorIx("transfer_position_v0", { ...good, to: stranger })]),
        `${at}: the new owner is not the destination`
      );
    });

    it("refuses a position to any other token account", () => {
      refused(
        check([
          anchorIx("transfer_position_v0", {
            ...good,
            to_token_account: getAssociatedTokenAddressSync(mint, stranger),
          }),
        ]),
        `${at}: the recipient is not the destination's token account for the mint`
      );
    });

    it("refuses a position transfer that the source pays for", () => {
      refused(
        check([anchorIx("transfer_position_v0", { ...good, payer: source })]),
        `${at}: the payer is not the fee payer`
      );
    });

    it("refuses every other instruction of the program", () => {
      refused(
        check([otherIx("transfer_position_v0")]),
        "tx 1 ix 1: voter-stake-registry instruction 0102030405060708 is not allowed"
      );
    });
  });

  describe("bubblegum", () => {
    const tree = key();
    const transfer = (accounts: Record<string, PublicKey>, nonce = 7) =>
      leafIx(
        "transfer",
        {
          leaf_owner: source,
          new_leaf_owner: destination,
          merkle_tree: tree,
          ...accounts,
        },
        nonce
      );
    const delegate = (accounts: Record<string, PublicKey> = {}, nonce = 7) =>
      leafIx(
        "delegate",
        {
          leaf_owner: source,
          previous_leaf_delegate: stranger,
          new_leaf_delegate: source,
          merkle_tree: tree,
          ...accounts,
        },
        nonce
      );
    const reset = anchorIx("update_compression_destination_v0", {
      owner: source,
      destination: PublicKey.default,
    });
    const otherDelegate =
      "bubblegum transfer: the leaf delegate is not the source after the delegate change";

    it("takes a hotspot to the destination", () => {
      ok(check([transfer({ leaf_delegate: source })]));
    });

    it("takes a hotspot that keeps the leaf delegate of another key", () => {
      ok(check([transfer({ leaf_delegate: stranger })]));
    });

    it("refuses a hotspot to any other owner", () => {
      refused(
        check([
          transfer({ leaf_delegate: destination, new_leaf_owner: stranger }),
        ]),
        "tx 1 ix 1 bubblegum transfer: the new leaf owner is not the destination"
      );
    });

    it("takes a leaf delegate set back to the source, from any key", () => {
      for (const from of [stranger, destination, source])
        ok(check([delegate({ previous_leaf_delegate: from })]));
    });

    it("takes the delegate change, the destination reset and the transfer of a hotspot", () => {
      ok(check([delegate(), reset, transfer({ leaf_delegate: source })]));
    });

    it("refuses a transfer that names another leaf delegate after the delegate change", () => {
      refused(
        check([delegate(), reset, transfer({ leaf_delegate: stranger })]),
        `tx 1 ix 3 ${otherDelegate}`
      );
      refused(
        checkRecipients(
          [tx([delegate()]), tx([transfer({ leaf_delegate: stranger })])],
          {
            source,
            destination,
            feePayer,
            tables: [],
            splits: [],
            destinationMints: [],
            rewardDestinations: [],
          }
        ),
        `tx 2 ix 1 ${otherDelegate}`
      );
    });

    it("binds the leaf delegate only for the leaf of the delegate change", () => {
      ok(
        check([
          delegate(),
          transfer({ leaf_delegate: source }),
          transfer({ leaf_delegate: stranger }, 8),
          transfer({ leaf_delegate: stranger, merkle_tree: key() }),
        ])
      );
      // A refused delegate change binds nothing; it is refused itself.
      refused(
        check([
          transfer({ leaf_delegate: stranger }),
          delegate({ new_leaf_delegate: stranger }),
        ]),
        "tx 1 ix 2 bubblegum delegate: the new leaf delegate is not the source"
      );
    });

    it("refuses leaf arguments that are short", () => {
      refused(
        check([
          anchorIx("transfer", {
            leaf_delegate: source,
            new_leaf_owner: destination,
          }),
        ]),
        "tx 1 ix 1 bubblegum transfer: the leaf arguments are short"
      );
      refused(
        check([
          anchorIx("delegate", {
            leaf_owner: source,
            new_leaf_delegate: source,
          }),
        ]),
        "tx 1 ix 1 bubblegum delegate: the leaf arguments are short"
      );
    });

    it("refuses any other new leaf delegate", () => {
      for (const to of [stranger, destination, feePayer])
        refused(
          check([delegate({ new_leaf_delegate: to })]),
          "tx 1 ix 1 bubblegum delegate: the new leaf delegate is not the source"
        );
    });

    it("refuses a delegate change on a leaf the source does not own", () => {
      refused(
        check([delegate({ leaf_owner: stranger })]),
        "tx 1 ix 1 bubblegum delegate: the leaf owner is not the source"
      );
    });

    it("refuses every other instruction of the program", () => {
      refused(
        check([otherIx("transfer")]),
        "tx 1 ix 1: bubblegum instruction 0102030405060708 is not allowed"
      );
    });

    describe("a hotspot whose rewards destination is the source", () => {
      // The hotspot of the leaf with nonce 7, and its HNT recipient.
      let asset: PublicKey;
      let recipient: PublicKey;
      before(async () => {
        asset = await getLeafAssetId(tree, new BN(7));
        recipient = recipientKey(HNT_LAZY_DISTRIBUTOR, asset)[0];
      });
      const move = transfer({ leaf_delegate: source });
      // What the run read: the hotspot's rewards go to the given key.
      const checkPaying = (
        to: PublicKey,
        instructions: TransactionInstruction[]
      ) =>
        checkRecipients([tx(instructions)], {
          source,
          destination,
          feePayer,
          tables: [],
          splits: [],
          destinationMints: [],
          rewardDestinations: [
            { asset: asset.toBase58(), destination: to.toBase58() },
          ],
        });
      const notReset =
        "bubblegum transfer: the hotspot's rewards destination is not reset";

      it("refuses the transfer without a reset of the rewards destination", () => {
        refused(checkPaying(source, [move]), `tx 1 ix 1 ${notReset}`);
      });

      it("takes the transfer with the reset of the hotspot's rewards destination", () => {
        const resetOf = anchorIx("update_compression_destination_v0", {
          recipient,
          owner: source,
          destination: PublicKey.default,
        });
        ok(checkPaying(source, [resetOf, move]));
      });

      it("refuses the transfer with the reset of another hotspot only", () => {
        // The reset of the bubblegum tests names a recipient of no hotspot.
        refused(checkPaying(source, [reset, move]), `tx 1 ix 2 ${notReset}`);
      });

      it("takes the transfer without a reset when the rewards go to another key", () => {
        ok(checkPaying(stranger, [move]));
        ok(checkPaying(destination, [move]));
      });

      it("takes the transfer with the close of the hotspot's welcome pack", () => {
        // The close sets the default destination on the recipient it names.
        ok(
          checkPaying(source, [
            anchorIx("close_welcome_pack_v0", { owner: source, recipient }),
            move,
          ])
        );
      });

      it("refuses the transfer with the close of another hotspot's welcome pack", () => {
        refused(
          checkPaying(source, [
            anchorIx("close_welcome_pack_v0", { owner: source }),
            move,
          ]),
          `tx 1 ix 2 ${notReset}`
        );
      });

      it("takes the transfer of another hotspot without a reset", () => {
        ok(checkPaying(source, [transfer({ leaf_delegate: source }, 8)]));
        ok(
          checkPaying(source, [
            transfer({ leaf_delegate: source, merkle_tree: key() }),
          ])
        );
      });
    });
  });

  describe("lazy distributor", () => {
    it("takes a rewards destination reset to the default", () => {
      ok(
        check([
          anchorIx("update_compression_destination_v0", {
            owner: source,
            destination: PublicKey.default,
          }),
        ])
      );
    });

    it("refuses any other rewards destination", () => {
      for (const to of [stranger, source, destination, feePayer])
        refused(
          check([
            anchorIx("update_compression_destination_v0", {
              owner: source,
              destination: to,
            }),
          ]),
          "tx 1 ix 1 lazy-distributor update_compression_destination_v0: the rewards destination is not the default or a new mini fanout"
        );
    });

    it("refuses every other instruction of the program", () => {
      refused(
        check([otherIx("update_compression_destination_v0")]),
        "tx 1 ix 1: lazy-distributor instruction 0102030405060708 is not allowed"
      );
    });
  });

  describe("hpl-crons", () => {
    it("takes a cron teardown that refunds the source, then the destination", () => {
      ok(
        check([
          anchorIx("remove_entity_from_cron_v0", {
            rent_refund: source,
            user_authority: source,
          }),
          sol(source, destination),
          anchorIx("close_entity_claim_cron_v0", {
            payer: feePayer,
            rent_refund: destination,
            user_authority: source,
          }),
        ])
      );
    });

    it("refuses a removal that refunds any other account", () => {
      for (const to of [stranger, destination, feePayer])
        refused(
          check([anchorIx("remove_entity_from_cron_v0", { rent_refund: to })]),
          "tx 1 ix 1 hpl-crons remove_entity_from_cron_v0: the rent refund is not the source"
        );
    });

    it("refuses a removal whose rent is not forwarded to the destination", () => {
      const removal = anchorIx("remove_entity_from_cron_v0", {
        rent_refund: source,
      });
      const why =
        "tx 1 ix 1 hpl-crons remove_entity_from_cron_v0: the cron rent is not forwarded to the destination";
      refused(check([removal]), why);
      refused(check([removal, sol(feePayer, JITO_TIP_ACCOUNTS[0])]), why);
      refused(
        check([
          removal,
          anchorIx("close_entity_claim_cron_v0", {
            payer: feePayer,
            rent_refund: destination,
          }),
          sol(source, destination),
        ]),
        why
      );
    });

    describe("refuses a removal followed by", () => {
      const removal = anchorIx("remove_entity_from_cron_v0", {
        rent_refund: source,
      });

      it("an instruction of another program", () => {
        // A memo with the shape of a source to destination transfer.
        const memo = new TransactionInstruction({
          programId: MEMO,
          keys: [source, destination].map((pubkey) => ({
            pubkey,
            isSigner: false,
            isWritable: true,
          })),
          data: Buffer.from([2, 0, 0, 0, 5, 0, 0, 0, 0, 0, 0, 0]),
        });
        refused(
          check([removal, memo]),
          "tx 1 ix 1 hpl-crons remove_entity_from_cron_v0: the cron rent is not forwarded to the destination"
        );
      });

      it("a system instruction that is not a transfer", () => {
        refused(
          check([
            removal,
            SystemProgram.assign({
              accountPubkey: source,
              programId: destination,
            }),
          ]),
          "tx 1 ix 2: system instruction 1 is not allowed"
        );
      });

      it("a transfer to an account that is not the destination", () => {
        refused(
          check([removal, sol(source, stranger)]),
          "tx 1 ix 2 system transfer: the source pays an account that is not the destination"
        );
      });
    });

    it("refuses a close that refunds any other account", () => {
      for (const to of [stranger, source, feePayer])
        refused(
          check([
            anchorIx("close_entity_claim_cron_v0", {
              payer: feePayer,
              rent_refund: to,
            }),
          ]),
          "tx 1 ix 1 hpl-crons close_entity_claim_cron_v0: the rent refund is not the destination"
        );
    });

    it("refuses a close that the source pays for", () => {
      refused(
        check([
          anchorIx("close_entity_claim_cron_v0", {
            payer: source,
            rent_refund: destination,
          }),
        ]),
        "tx 1 ix 1 hpl-crons close_entity_claim_cron_v0: the payer is not the fee payer"
      );
    });

    it("refuses every other instruction of the program", () => {
      refused(
        check([otherIx("remove_entity_from_cron_v0")]),
        "tx 1 ix 1: hpl-crons instruction 0102030405060708 is not allowed"
      );
    });
  });

  describe("mini fanout", () => {
    const asset = key();
    const oldFanout = key();
    const partner = key();
    const fanout = key();
    const U64_MAX = "18446744073709551615";
    const ORACLE = new PublicKey("orc1TYY5L4B4ZWDEMayTqu99ikPM9bQo9fqzoaCPP5Q");
    const SCHEDULE = "0 30 0 * * *";
    const oracleUrl = preTaskUrl(asset.toBase58());
    const oraclePreTask = { remoteV0: { url: oracleUrl, signer: ORACLE } };
    // The closed mini fanout, as the run reads it on chain.
    const splits: RecipientContext["splits"] = [
      {
        asset: asset.toBase58(),
        fanout: oldFanout.toBase58(),
        shares: [
          { wallet: source.toBase58(), kind: "share", amount: "60" },
          { wallet: partner.toBase58(), kind: "fixed", amount: U64_MAX },
        ],
        schedule: SCHEDULE,
        preTaskUrl: oracleUrl,
        preTaskSigner: ORACLE.toBase58(),
      },
    ];
    const share = (wallet: PublicKey, amount: number) => ({
      wallet,
      share: { share: { amount } },
    });
    const fixed = (wallet: PublicKey, amount: string) => ({
      wallet,
      share: { fixed: { amount: new BN(amount) } },
    });
    const newShares = [share(destination, 60), fixed(partner, U64_MAX)];
    const args = (
      shares: unknown[] = newShares,
      seed = asset.toBuffer(),
      rest: { schedule?: string; preTask?: unknown } = {}
    ) =>
      MINI_FANOUT_ARGS.encode("initializeMiniFanoutV0", {
        args: {
          schedule: SCHEDULE,
          shares,
          seed,
          preTask: oraclePreTask,
          ...rest,
        },
      });
    const init = {
      payer: feePayer,
      owner: destination,
      namespace: feePayer,
      mini_fanout: fanout,
      task_queue: TASK_QUEUE_ID,
      rent_refund: feePayer,
      mint: HNT_MINT,
    };
    const initIx = (data = args(), accounts = init) =>
      anchorIx("initialize_mini_fanout_v0", accounts, data);
    const close = anchorIx("close_mini_fanout_v0", {
      owner: source,
      mini_fanout: oldFanout,
    });
    const schedule = { payer: feePayer, mini_fanout: fanout };
    const point = {
      recipient: recipientKey(HNT_LAZY_DISTRIBUTOR, asset)[0],
      owner: source,
      destination: fanout,
    };
    const checkSplit = (
      instructions: TransactionInstruction[],
      read = splits
    ) =>
      checkRecipients([tx(instructions)], {
        source,
        destination,
        feePayer,
        tables: [],
        splits: read,
        destinationMints: [],
        rewardDestinations: [],
      });
    const at = "mini-fanout initialize_mini_fanout_v0";
    const otherShares = `${at}: the shares are not the shares of the closed mini fanout, with the destination for the source`;
    const notClosed = `${at}: the mini fanout it replaces is not one this response closes`;

    it("refuses a close of the source's mini fanout that is not replaced", () => {
      refused(
        checkSplit([close]),
        "tx 1 ix 1 mini-fanout close_mini_fanout_v0: the closed split is not replaced"
      );
      refused(
        checkSplit([close, initIx()]),
        "tx 1 ix 1 mini-fanout close_mini_fanout_v0: the closed split is not replaced"
      );
    });

    it("takes the close of the source's mini fanout with its replacement", () => {
      ok(
        checkSplit([
          close,
          initIx(),
          anchorIx("update_compression_destination_v0", point),
        ])
      );
    });

    it("takes the transfer of a hotspot that paid the source with its split replacement", async () => {
      // The hotspot of the leaf with nonce 7. The run read its rewards
      // destination as the source, and the response points it to the new
      // mini fanout.
      const tree = key();
      const hotspot = await getLeafAssetId(tree, new BN(7));
      const url = preTaskUrl(hotspot.toBase58());
      ok(
        checkRecipients(
          [
            tx([
              close,
              initIx(
                args(newShares, hotspot.toBuffer(), {
                  preTask: { remoteV0: { url, signer: ORACLE } },
                })
              ),
              anchorIx("update_compression_destination_v0", {
                recipient: recipientKey(HNT_LAZY_DISTRIBUTOR, hotspot)[0],
                owner: source,
                destination: fanout,
              }),
              leafIx("transfer", {
                leaf_owner: source,
                leaf_delegate: source,
                new_leaf_owner: destination,
                merkle_tree: tree,
              }),
            ]),
          ],
          {
            source,
            destination,
            feePayer,
            tables: [],
            splits: [
              { ...splits[0], asset: hotspot.toBase58(), preTaskUrl: url },
            ],
            destinationMints: [],
            rewardDestinations: [
              { asset: hotspot.toBase58(), destination: source.toBase58() },
            ],
          }
        )
      );
    });

    it("refuses a close of a mini fanout that is not one of the source's splits", () => {
      refused(
        check([anchorIx("close_mini_fanout_v0", { owner: source })]),
        "tx 1 ix 1 mini-fanout close_mini_fanout_v0: the closed mini fanout is not one of the source's splits"
      );
    });

    const checkTxs = (
      txs: TransactionInstruction[][],
      read = splits
    ): RecipientVerdict =>
      checkRecipients(
        txs.map((instructions) => tx(instructions)),
        {
          source,
          destination,
          feePayer,
          tables: [],
          splits: read,
          destinationMints: [],
          rewardDestinations: [],
        }
      );

    it("refuses a close of a mini fanout that is not a split when the source has other splits", () => {
      refused(
        checkSplit([anchorIx("close_mini_fanout_v0", { owner: source })]),
        "tx 1 ix 1 mini-fanout close_mini_fanout_v0: the closed mini fanout is not one of the source's splits"
      );
    });

    it("refuses a replacement whose rewards destination is not the new mini fanout", () => {
      refused(
        checkSplit([
          close,
          initIx(),
          anchorIx("update_compression_destination_v0", {
            ...point,
            destination: PublicKey.default,
          }),
        ]),
        "tx 1 ix 1 mini-fanout close_mini_fanout_v0: the closed split is not replaced"
      );
    });

    it("refuses a replacement whose rewards destination is set for another hotspot", () => {
      // Two splits whose new mini fanouts share a key. The one rewards
      // destination set is for the first hotspot only.
      const assetB = key();
      const oldFanoutB = key();
      const oracleUrlB = preTaskUrl(assetB.toBase58());
      const twoSplits: RecipientContext["splits"] = [
        ...splits,
        {
          ...splits[0],
          asset: assetB.toBase58(),
          fanout: oldFanoutB.toBase58(),
          preTaskUrl: oracleUrlB,
        },
      ];
      refused(
        checkTxs(
          [
            [
              close,
              anchorIx("close_mini_fanout_v0", {
                owner: source,
                mini_fanout: oldFanoutB,
              }),
            ],
            [initIx()],
            [
              initIx(
                args(newShares, assetB.toBuffer(), {
                  preTask: { remoteV0: { url: oracleUrlB, signer: ORACLE } },
                })
              ),
            ],
            [anchorIx("update_compression_destination_v0", point)],
          ],
          twoSplits
        ),
        "tx 1 ix 2 mini-fanout close_mini_fanout_v0: the closed split is not replaced"
      );
    });

    it("refuses a cron removal followed by a transfer from an account that is not the source", () => {
      // The new mini fanout has the destination's key, so the fee payer can
      // pay the destination.
      refused(
        checkTxs([
          [
            close,
            initIx(args(), { ...init, mini_fanout: destination }),
            anchorIx("update_compression_destination_v0", {
              ...point,
              destination,
            }),
          ],
          [
            anchorIx("remove_entity_from_cron_v0", { rent_refund: source }),
            sol(feePayer, destination),
          ],
        ]),
        "tx 2 ix 1 hpl-crons remove_entity_from_cron_v0: the cron rent is not forwarded to the destination"
      );
    });

    it("takes a new mini fanout with the seven accounts its check reads, not six", () => {
      const withKeys = (n: number) => {
        const ix = initIx();
        return new TransactionInstruction({
          programId: ix.programId,
          keys: ix.keys.slice(0, n),
          data: ix.data,
        });
      };
      const group = (n: number) =>
        checkSplit([
          close,
          withKeys(n),
          anchorIx("update_compression_destination_v0", point),
        ]);
      ok(group(7));
      refused(
        group(6),
        `tx 1 ix 2: mini-fanout instruction ${Buffer.from(
          IDL.initialize_mini_fanout_v0.discriminator
        ).toString("hex")} is not allowed`
      );
    });

    it("takes a new mini fanout of the destination, funded, scheduled and set as the rewards destination", () => {
      ok(
        checkRecipients(
          [
            tx([anchorIx("update_compression_destination_v0", point)]),
            tx([
              initIx(),
              sol(feePayer, fanout),
              anchorIx("schedule_task_v0", schedule),
            ]),
            tx([close]),
          ],
          {
            source,
            destination,
            feePayer,
            tables: [],
            splits,
            destinationMints: [],
            rewardDestinations: [],
          }
        )
      );
      ok(
        checkSplit([
          close,
          initIx(args(), { ...init, rent_refund: destination }),
          anchorIx("update_compression_destination_v0", point),
        ])
      );
    });

    it("takes the shares of the closed mini fanout, with the destination for the source", () => {
      ok(
        checkSplit([
          close,
          initIx(),
          anchorIx("update_compression_destination_v0", point),
        ])
      );
      // The source has no share: the shares stay as they are.
      const kept = [share(partner, 40), fixed(stranger, "7")];
      ok(
        checkSplit(
          [
            close,
            initIx(args(kept)),
            anchorIx("update_compression_destination_v0", point),
          ],
          [
            {
              ...splits[0],
              shares: [
                { wallet: partner.toBase58(), kind: "share", amount: "40" },
                { wallet: stranger.toBase58(), kind: "fixed", amount: "7" },
              ],
            },
          ]
        )
      );
    });

    it("refuses a share for a wallet that the closed mini fanout does not pay", () => {
      for (const shares of [
        [...newShares, share(stranger, 1)],
        [share(destination, 60), fixed(stranger, U64_MAX)],
        [share(stranger, 60), fixed(partner, U64_MAX)],
      ])
        refused(
          checkSplit([close, initIx(args(shares))]),
          `tx 1 ix 2 ${otherShares}`
        );
    });

    it("refuses a share that stays with the source", () => {
      refused(
        checkSplit([
          close,
          initIx(args([share(source, 60), fixed(partner, U64_MAX)])),
        ]),
        `tx 1 ix 2 ${otherShares}`
      );
    });

    it("refuses a share that is not the same in amount, kind or place", () => {
      for (const shares of [
        [share(destination, 61), fixed(partner, U64_MAX)],
        [share(destination, 60), fixed(partner, "5")],
        [fixed(destination, "60"), fixed(partner, U64_MAX)],
        [fixed(partner, U64_MAX), share(destination, 60)],
        [share(destination, 60)],
        [],
      ])
        refused(
          checkSplit([close, initIx(args(shares))]),
          `tx 1 ix 2 ${otherShares}`
        );
    });

    it("refuses a new mini fanout when the response does not close the one it replaces", () => {
      refused(checkSplit([initIx()]), `tx 1 ix 1 ${notClosed}`);
      refused(
        checkSplit([
          anchorIx("close_mini_fanout_v0", { owner: source }),
          initIx(),
        ]),
        `tx 1 ix 2 ${notClosed}`
      );
      // The seed names the hotspot. No split of the source has this one.
      for (const seed of [key().toBuffer(), Buffer.alloc(0), Buffer.alloc(33)])
        refused(
          checkSplit([close, initIx(args(newShares, seed))]),
          `tx 1 ix 2 ${notClosed}`
        );
      refused(checkSplit([close, initIx()], []), `tx 1 ix 2 ${notClosed}`);
    });

    it("refuses a new mini fanout whose arguments do not decode", () => {
      const why = `${at}: the arguments do not decode`;
      refused(
        checkSplit([close, anchorIx("initialize_mini_fanout_v0", init)]),
        `tx 1 ix 2 ${why}`
      );
      // Cut in the second share.
      const cut = args().subarray(0, 8 + 4 + 12 + 4 + 37 + 20);
      refused(checkSplit([close, initIx(cut)]), `tx 1 ix 2 ${why}`);
    });

    it("refuses a new mini fanout of any other owner", () => {
      refused(
        checkSplit([close, initIx(args(), { ...init, owner: stranger })]),
        `tx 1 ix 2 ${at}: the owner is not the destination`
      );
    });

    it("refuses a new mini fanout that the source pays for", () => {
      refused(
        checkSplit([close, initIx(args(), { ...init, payer: source })]),
        `tx 1 ix 2 ${at}: the payer is not the fee payer`
      );
    });

    it("refuses a new mini fanout that refunds its rent to any other account", () => {
      for (const to of [stranger, source])
        refused(
          checkSplit([close, initIx(args(), { ...init, rent_refund: to })]),
          `tx 1 ix 2 ${at}: the rent refund is not the fee payer or the destination`
        );
    });

    it("refuses a new mini fanout with any other namespace", () => {
      refused(
        checkSplit([close, initIx(args(), { ...init, namespace: stranger })]),
        `tx 1 ix 2 ${at}: the namespace is not the fee payer`
      );
    });

    it("refuses a new mini fanout on any other task queue", () => {
      refused(
        checkSplit([close, initIx(args(), { ...init, task_queue: stranger })]),
        `tx 1 ix 2 ${at}: the task queue is not the Helium task queue`
      );
    });

    it("refuses a new mini fanout of any other mint", () => {
      refused(
        checkSplit([close, initIx(args(), { ...init, mint: NATIVE_MINT })]),
        `tx 1 ix 2 ${at}: the fanout mint is not HNT`
      );
    });

    it("refuses SOL from the source to a new mini fanout", () => {
      refused(
        checkSplit([close, initIx(), sol(source, fanout)]),
        "tx 1 ix 3 system transfer: the source pays an account that is not the destination"
      );
    });

    it("refuses a mini fanout that the response does not create", () => {
      refused(
        check([sol(feePayer, fanout)]),
        "tx 1 ix 1 system transfer: the fee payer pays an account that is not a tip account or a new mini fanout"
      );
      refused(
        check([anchorIx("schedule_task_v0", schedule)]),
        "tx 1 ix 1 mini-fanout schedule_task_v0: the mini fanout is not one this response creates"
      );
      refused(
        check([anchorIx("update_compression_destination_v0", point)]),
        "tx 1 ix 1 lazy-distributor update_compression_destination_v0: the rewards destination is not the default or a new mini fanout"
      );
    });

    it("refuses a rewards destination on a mini fanout that is refused", () => {
      for (const refusedInit of [
        initIx(args(), { ...init, owner: stranger }),
        initIx(args([...newShares, share(stranger, 1)])),
      ])
        refused(
          checkSplit([
            anchorIx("update_compression_destination_v0", point),
            close,
            refusedInit,
          ]),
          "tx 1 ix 1 lazy-distributor update_compression_destination_v0: the rewards destination is not the default or a new mini fanout"
        );
    });

    it("takes the delegate change in the last transaction of a split", () => {
      const tree = key();
      ok(
        checkRecipients(
          [
            tx([close]),
            tx([
              initIx(),
              sol(feePayer, fanout),
              anchorIx("schedule_task_v0", schedule),
            ]),
            tx([
              leafIx("delegate", {
                leaf_owner: source,
                previous_leaf_delegate: stranger,
                new_leaf_delegate: source,
                merkle_tree: tree,
              }),
              anchorIx("update_compression_destination_v0", point),
              leafIx("transfer", {
                leaf_owner: source,
                leaf_delegate: source,
                new_leaf_owner: destination,
                merkle_tree: tree,
              }),
            ]),
          ],
          {
            source,
            destination,
            feePayer,
            tables: [],
            splits,
            destinationMints: [],
            rewardDestinations: [],
          }
        )
      );
    });

    it("refuses a new mini fanout as the rewards destination of another hotspot", () => {
      for (const recipient of [
        key(),
        recipientKey(HNT_LAZY_DISTRIBUTOR, key())[0],
      ])
        refused(
          checkSplit([
            close,
            initIx(),
            anchorIx("update_compression_destination_v0", {
              ...point,
              recipient,
            }),
          ]),
          "tx 1 ix 3 lazy-distributor update_compression_destination_v0: the recipient is not the one of the new mini fanout's hotspot"
        );
    });

    it("refuses a new mini fanout with another schedule", () => {
      refused(
        checkSplit([
          close,
          initIx(
            args(newShares, asset.toBuffer(), { schedule: "0 0 0 * * *" })
          ),
        ]),
        `tx 1 ix 2 ${at}: the schedule is not the schedule of the closed mini fanout`
      );
    });

    it("takes no pre task when the closed mini fanout has none of the oracle", () => {
      const none = args(newShares, asset.toBuffer(), { preTask: null });
      for (const read of [
        { preTaskUrl: null, preTaskSigner: null },
        {
          preTaskUrl: "https://elsewhere/task",
          preTaskSigner: ORACLE.toBase58(),
        },
        { preTaskUrl: oracleUrl, preTaskSigner: stranger.toBase58() },
      ])
        ok(
          checkSplit(
            [
              close,
              initIx(none),
              anchorIx("update_compression_destination_v0", point),
            ],
            [{ ...splits[0], ...read }]
          )
        );
    });

    it("refuses a pre task that the endpoint does not carry over", () => {
      const why = `tx 1 ix 2 ${at}: the pre task is not the one the endpoint carries over`;
      const withPreTask = (preTask: unknown) =>
        initIx(args(newShares, asset.toBuffer(), { preTask }));
      // The closed mini fanout has the oracle's pre task.
      for (const preTask of [
        null,
        { remoteV0: { url: "https://elsewhere/task", signer: ORACLE } },
        { remoteV0: { url: oracleUrl, signer: stranger } },
      ])
        refused(checkSplit([close, withPreTask(preTask)]), why);
      // It has none, or one that is not the oracle's.
      const elsewhere = "https://elsewhere/task";
      for (const [read, preTask] of [
        [{ preTaskUrl: null, preTaskSigner: null }, oraclePreTask],
        [
          { preTaskUrl: elsewhere, preTaskSigner: ORACLE.toBase58() },
          { remoteV0: { url: elsewhere, signer: ORACLE } },
        ],
        [
          { preTaskUrl: oracleUrl, preTaskSigner: stranger.toBase58() },
          { remoteV0: { url: oracleUrl, signer: stranger } },
        ],
      ] as const)
        refused(
          checkSplit(
            [close, withPreTask(preTask)],
            [{ ...splits[0], ...read }]
          ),
          why
        );
    });

    it("refuses a compiled pre task and bytes after the arguments", () => {
      const why = `tx 1 ix 2 ${at}: the arguments do not decode`;
      const none = args(newShares, asset.toBuffer(), { preTask: null });
      // Some, then variant 0: a compiled transaction.
      const compiled = Buffer.concat([
        none.subarray(0, none.length - 1),
        Buffer.from([1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]),
      ]);
      refused(checkSplit([close, initIx(compiled)]), why);
      for (const data of [args(), none])
        refused(
          checkSplit([close, initIx(Buffer.concat([data, Buffer.from([0])]))]),
          why
        );
    });

    it("refuses a task that the source pays for", () => {
      refused(
        checkSplit([
          close,
          initIx(),
          anchorIx("schedule_task_v0", { ...schedule, payer: source }),
        ]),
        "tx 1 ix 3 mini-fanout schedule_task_v0: the payer is not the fee payer"
      );
    });

    it("refuses every other instruction of the program", () => {
      refused(
        check([otherIx("close_mini_fanout_v0")]),
        "tx 1 ix 1: mini-fanout instruction 0102030405060708 is not allowed"
      );
    });
  });

  describe("welcome pack", () => {
    it("takes the close of a welcome pack", () => {
      ok(check([anchorIx("close_welcome_pack_v0", { owner: source })]));
    });

    it("refuses every other instruction of the program", () => {
      refused(
        check([otherIx("close_welcome_pack_v0")]),
        "tx 1 ix 1: welcome-pack instruction 0102030405060708 is not allowed"
      );
    });
  });

  describe("lookup tables", () => {
    it("checks a recipient that the message reads from a table", () => {
      ok(check([sol(source, destination)], [table([destination])]));
      const hidden = table([stranger]);
      expect(
        tx([sol(source, stranger)], [hidden]).message.staticAccountKeys.some(
          (k) => k.equals(stranger)
        )
      ).to.equal(false);
      refused(
        check([sol(source, stranger)], [hidden]),
        "tx 1 ix 1 system transfer: the source pays an account that is not the destination"
      );
    });

    it("refuses a message whose table is not given", () => {
      const v = checkRecipients(
        [tx([sol(source, destination)], [table([destination])])],
        {
          source,
          destination,
          feePayer,
          tables: [],
          splits: [],
          destinationMints: [],
          rewardDestinations: [],
        }
      );
      refused(v, "tx 1: lookup tables do not resolve");
    });

    it("refuses a message that reads past the end of its table", () => {
      const at = key();
      const v = checkRecipients(
        [tx([sol(source, destination)], [table([stranger, destination], at)])],
        {
          source,
          destination,
          feePayer,
          tables: [table([stranger], at)],
          splits: [],
          destinationMints: [],
          rewardDestinations: [],
        }
      );
      refused(v, "tx 1: lookup tables do not resolve");
    });
  });
});
