import {
  createApproveInstruction,
  createAssociatedTokenAccountIdempotentInstruction,
  createAssociatedTokenAccountInstruction,
  createCloseAccountInstruction,
  createRecoverNestedInstruction,
  createSetAuthorityInstruction,
  createTransferCheckedInstruction,
  createTransferInstruction,
  AuthorityType,
  getAssociatedTokenAddressSync,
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
import bs58 from "bs58";
import { expect } from "chai";
import {
  checkRecipients,
  JITO_TIP_ACCOUNTS,
  RecipientVerdict,
} from "../src/force-migrate/recipients";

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

/** An Anchor instruction. An account that is not given gets a new key. */
const anchorIx = (
  name: keyof typeof IDL,
  accounts: Record<string, PublicKey> = {}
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
    data: Buffer.from([...idl.discriminator, 0, 0, 0, 0]),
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
          { source, destination, feePayer, tables: [] }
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
      ok(check([createCloseAccountInstruction(sourceAta, feePayer, source)]));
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
    it("takes a hotspot to the destination", () => {
      ok(
        check([
          anchorIx("transfer", {
            leaf_owner: source,
            leaf_delegate: source,
            new_leaf_owner: destination,
          }),
        ])
      );
    });

    it("refuses a hotspot to any other owner", () => {
      refused(
        check([
          anchorIx("transfer", {
            leaf_owner: source,
            leaf_delegate: destination,
            new_leaf_owner: stranger,
          }),
        ]),
        "tx 1 ix 1 bubblegum transfer: the new leaf owner is not the destination"
      );
    });

    it("takes a leaf delegate set back to the source", () => {
      ok(
        check([
          anchorIx("delegate", {
            leaf_owner: source,
            previous_leaf_delegate: stranger,
            new_leaf_delegate: source,
          }),
        ])
      );
    });

    it("refuses any other new leaf delegate", () => {
      for (const to of [stranger, destination, feePayer])
        refused(
          check([
            anchorIx("delegate", {
              leaf_owner: source,
              previous_leaf_delegate: source,
              new_leaf_delegate: to,
            }),
          ]),
          "tx 1 ix 1 bubblegum delegate: the new leaf delegate is not the source"
        );
    });

    it("refuses a delegate change on a leaf the source does not own", () => {
      refused(
        check([
          anchorIx("delegate", {
            leaf_owner: stranger,
            previous_leaf_delegate: stranger,
            new_leaf_delegate: source,
          }),
        ]),
        "tx 1 ix 1 bubblegum delegate: the leaf owner is not the source"
      );
    });

    it("refuses every other instruction of the program", () => {
      refused(
        check([otherIx("transfer")]),
        "tx 1 ix 1: bubblegum instruction 0102030405060708 is not allowed"
      );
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
    it("takes a cron teardown that refunds the destination", () => {
      ok(
        check([
          anchorIx("remove_entity_from_cron_v0", {
            rent_refund: destination,
            user_authority: source,
          }),
          anchorIx("close_entity_claim_cron_v0", {
            payer: feePayer,
            rent_refund: destination,
            user_authority: source,
          }),
        ])
      );
    });

    it("refuses a removal that refunds any other account", () => {
      for (const to of [stranger, source, feePayer])
        refused(
          check([anchorIx("remove_entity_from_cron_v0", { rent_refund: to })]),
          "tx 1 ix 1 hpl-crons remove_entity_from_cron_v0: the rent refund is not the destination"
        );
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
    const fanout = key();
    const init = {
      payer: feePayer,
      owner: destination,
      mini_fanout: fanout,
      rent_refund: feePayer,
    };
    const schedule = { payer: feePayer, mini_fanout: fanout };
    const point = { owner: source, destination: fanout };

    it("takes the close of the source's mini fanout", () => {
      ok(check([anchorIx("close_mini_fanout_v0", { owner: source })]));
    });

    it("takes a new mini fanout of the destination, funded, scheduled and set as the rewards destination", () => {
      ok(
        checkRecipients(
          [
            tx([anchorIx("update_compression_destination_v0", point)]),
            tx([
              anchorIx("initialize_mini_fanout_v0", init),
              sol(feePayer, fanout),
              anchorIx("schedule_task_v0", schedule),
            ]),
          ],
          { source, destination, feePayer, tables: [] }
        )
      );
      ok(
        check([
          anchorIx("initialize_mini_fanout_v0", {
            ...init,
            rent_refund: destination,
          }),
        ])
      );
    });

    it("refuses a new mini fanout of any other owner", () => {
      refused(
        check([
          anchorIx("initialize_mini_fanout_v0", { ...init, owner: stranger }),
        ]),
        "tx 1 ix 1 mini-fanout initialize_mini_fanout_v0: the owner is not the destination"
      );
    });

    it("refuses a new mini fanout that the source pays for", () => {
      refused(
        check([
          anchorIx("initialize_mini_fanout_v0", { ...init, payer: source }),
        ]),
        "tx 1 ix 1 mini-fanout initialize_mini_fanout_v0: the payer is not the fee payer"
      );
    });

    it("refuses a new mini fanout that refunds its rent to any other account", () => {
      for (const to of [stranger, source])
        refused(
          check([
            anchorIx("initialize_mini_fanout_v0", { ...init, rent_refund: to }),
          ]),
          "tx 1 ix 1 mini-fanout initialize_mini_fanout_v0: the rent refund is not the fee payer or the destination"
        );
    });

    it("refuses SOL from the source to a new mini fanout", () => {
      refused(
        check([
          anchorIx("initialize_mini_fanout_v0", init),
          sol(source, fanout),
        ]),
        "tx 1 ix 2 system transfer: the source pays an account that is not the destination"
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

    it("refuses a rewards destination on a mini fanout of any other owner", () => {
      refused(
        check([
          anchorIx("update_compression_destination_v0", point),
          anchorIx("initialize_mini_fanout_v0", { ...init, owner: stranger }),
        ]),
        "tx 1 ix 1 lazy-distributor update_compression_destination_v0: the rewards destination is not the default or a new mini fanout"
      );
    });

    it("refuses a task that the source pays for", () => {
      refused(
        check([
          anchorIx("initialize_mini_fanout_v0", init),
          anchorIx("schedule_task_v0", { ...schedule, payer: source }),
        ]),
        "tx 1 ix 2 mini-fanout schedule_task_v0: the payer is not the fee payer"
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
        { source, destination, feePayer, tables: [] }
      );
      refused(v, "tx 1: lookup tables do not resolve");
    });

    it("refuses a message that reads past the end of its table", () => {
      const at = key();
      const v = checkRecipients(
        [tx([sol(source, destination)], [table([stranger, destination], at)])],
        { source, destination, feePayer, tables: [table([stranger], at)] }
      );
      refused(v, "tx 1: lookup tables do not resolve");
    });
  });
});
