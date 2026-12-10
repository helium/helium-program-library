use anchor_lang::{
  prelude::{Pubkey, *},
  solana_program::{
    hash::hash,
    instruction::Instruction,
    sysvar::instructions::{load_current_index_checked, load_instruction_at_checked, ID as IX_ID},
  },
  Discriminator,
};
use shared_utils::resize_to_fit;
use tuktuk_program::{
  client::args::RunTaskV0, tuktuk, verify_running_remote_task, TaskV0, VerifyRunningRemoteTaskError,
};

use crate::{ed25519::*, error::ErrorCode, state::*, SetCurrentRewardsArgsV0};

#[derive(Accounts)]
#[instruction(args: SetCurrentRewardsArgsV0)]
pub struct SetCurrentRewardsV1<'info> {
  #[account(mut)]
  pub payer: Signer<'info>,
  #[account(
    constraint = args.oracle_index < lazy_distributor.oracles.len() as u16 @ ErrorCode::InvalidOracleIndex,
  )]
  pub lazy_distributor: Box<Account<'info, LazyDistributorV0>>,
  #[account(
    mut,
    has_one = lazy_distributor
  )]
  pub recipient: Box<Account<'info, RecipientV0>>,
  /// CHECK: The address check is needed because otherwise
  /// the supplied Sysvar could be anything else.
  /// The Instruction Sysvar has not been implemented
  /// in the Anchor framework yet, so this is the safe approach.
  #[account(address = IX_ID)]
  pub sysvar_instructions: AccountInfo<'info>,
  pub system_program: Program<'info, System>,
}

// The caller of this instruction needs to either
// 1. Call it with a signed compiled transaction (tuktuk)
// 2. Call it with a signed set current rewards transaction

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Default)]
pub struct CompiledInstructionV0 {
  /// Index into the transaction keys array indicating the program account that executes this instruction.
  pub program_id_index: u8,
  /// Ordered indices into the transaction keys array indicating which accounts to pass to the program.
  pub accounts: Vec<u8>,
  /// The program input data.
  pub data: Vec<u8>,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Default)]
pub struct CompiledTransactionV0 {
  // Accounts are ordered as follows:
  // 1. Writable signer accounts
  // 2. Read only signer accounts
  // 3. writable accounts
  // 4. read only accounts
  pub num_rw_signers: u8,
  pub num_ro_signers: u8,
  pub num_rw: u8,
  pub accounts: Vec<Pubkey>,
  pub instructions: Vec<CompiledInstructionV0>,
  /// Additional signer seeds. Should include bump. Useful for things like initializing a mint where
  /// you cannot pass a keypair.
  /// Note that these seeds will be prefixed with "custom", task_queue.key
  /// and the bump you pass and account should be consistent with this. But to save space
  /// in the instruction, they should be ommitted here. See tests for examples
  pub signer_seeds: Vec<Vec<Vec<u8>>>,
}

// This isn't actually an account, but we want anchor to put it in the IDL and serialize it with a discriminator
#[account]
#[derive(Default)]
pub struct RemoteTaskTransactionV0 {
  // A hash of [task, task_queued_at, ...remaining_accounts]
  pub verification_hash: [u8; 32],
  // NOTE: The `.accounts` should be empty here, it's instead done via
  // remaining_accounts_hash
  pub transaction: CompiledTransactionV0,
}

// This isn't actually an account, but we want anchor to put it in the IDL and serialize it with a discriminator
#[account]
#[derive(Default, Debug)]
pub struct SetCurrentRewardsTransactionV0 {
  pub lazy_distributor: Pubkey,
  pub oracle_index: u16,
  pub current_rewards: u64,
  pub asset: Pubkey,
}

pub fn handler(ctx: Context<SetCurrentRewardsV1>, args: SetCurrentRewardsArgsV0) -> Result<()> {
  let signer = ctx.accounts.lazy_distributor.oracles[usize::from(args.oracle_index)].oracle;
  let ix_index = load_current_index_checked(&ctx.accounts.sysvar_instructions.to_account_info())?;
  let ix: Instruction = load_instruction_at_checked(
    ix_index.checked_sub(1).unwrap() as usize,
    &ctx.accounts.sysvar_instructions,
  )?;

  let data = verify_ed25519_ix(&ix, signer.to_bytes().as_slice())?;
  let discriminator: [u8; 8] = data[..8].try_into().unwrap();

  if discriminator == SetCurrentRewardsTransactionV0::DISCRIMINATOR {
    let sign_args = SetCurrentRewardsTransactionV0::try_deserialize(&mut &data[..])?;
    require_eq!(
      sign_args.oracle_index,
      args.oracle_index,
      ErrorCode::InvalidOracleIndex
    );
    require_eq!(
      sign_args.current_rewards,
      args.current_rewards,
      ErrorCode::InvalidCurrentRewards
    );
    require_eq!(
      sign_args.asset,
      ctx.accounts.recipient.asset,
      ErrorCode::InvalidAsset
    );
    require_eq!(
      sign_args.lazy_distributor,
      ctx.accounts.lazy_distributor.key(),
      ErrorCode::InvalidLazyDistributor
    );
  } else if discriminator == RemoteTaskTransactionV0::DISCRIMINATOR {
    // The running task must be a RemoteV0 task signed by this oracle, and the signed message must
    // bind that task's key, its `queued_at`, the hashed accounts, this lazy distributor, this
    // recipient and this `(oracle_index, current_rewards)`. The reasons are on the two helpers below.
    let (task_key, task, run_task_ix) = running_remote_task(
      &ctx.accounts.sysvar_instructions,
      ctx.remaining_accounts,
      &signer,
    )?;
    verify_remote_reward_binding(
      &run_task_ix,
      task_key,
      task.queued_at,
      &data,
      &args,
      ctx.accounts.lazy_distributor.key(),
      ctx.accounts.recipient.key(),
    )?;
  } else {
    return Err(error!(ErrorCode::InvalidDiscriminator));
  }

  // if lazy distributor has an approver, expect it as the first remaining_account
  if let Some(expected_approver) = ctx.accounts.lazy_distributor.approver {
    require!(
      !ctx.remaining_accounts.is_empty(),
      ErrorCode::InvalidApproverSignature
    );
    let approver = &ctx.remaining_accounts[0];
    require!(
      approver.key() == expected_approver,
      ErrorCode::InvalidApproverSignature
    );
    require!(approver.is_signer, ErrorCode::InvalidApproverSignature);
  }

  if ctx.accounts.recipient.current_config_version != ctx.accounts.lazy_distributor.version {
    ctx.accounts.recipient.current_config_version = ctx.accounts.lazy_distributor.version;
    ctx.accounts.recipient.current_rewards =
      vec![None; ctx.accounts.lazy_distributor.oracles.len()];
  }

  let oracle_index = usize::from(args.oracle_index);
  if let Some(current_rewards) = ctx.accounts.recipient.current_rewards[oracle_index] {
    require_gte!(
      args.current_rewards,
      current_rewards,
      ErrorCode::InvalidCurrentRewards
    );
  }

  ctx.accounts.recipient.current_rewards[oracle_index] = Some(args.current_rewards);

  resize_to_fit(
    &ctx.accounts.payer.to_account_info(),
    &ctx.accounts.system_program.to_account_info(),
    &ctx.accounts.recipient,
  )?;

  Ok(())
}

/// Position of the task account in `run_task_v0`'s account list.
const RUN_TASK_TASK_ACCOUNT: usize = 3;
/// Number of named accounts `run_task_v0` takes ahead of its remaining accounts.
const RUN_TASK_HEADER_ACCOUNTS: usize = 6;

/// The rewards oracle program. It depends on this crate, so its id is restated here.
const REWARDS_ORACLE_ID: Pubkey = pubkey!("rorcfdX4h9m9swCKgcypaHJ8NGYVANBpmV9EHn3cYrF");
/// sha256("global:set_current_rewards_wrapper_v2")[..8]
const SET_CURRENT_REWARDS_WRAPPER_V2_DISC: [u8; 8] = [251, 147, 241, 180, 37, 151, 13, 127];
/// Position of the lazy distributor in `set_current_rewards_wrapper_v2`'s account list.
const WRAPPER_LAZY_DISTRIBUTOR_ACCOUNT: usize = 1;
/// Position of the recipient in `set_current_rewards_wrapper_v2`'s account list.
const WRAPPER_RECIPIENT_ACCOUNT: usize = 2;

/// Finds the task `run_task_v0` is running among `remaining_accounts` and verifies it is a
/// `RemoteV0` task signed by `signer`. Returns the task and the `run_task_v0` instruction.
///
/// The running task is the remaining account whose key is `run_task_v0`'s task account (account 3).
fn running_remote_task(
  sysvar_instructions: &AccountInfo,
  remaining_accounts: &[AccountInfo],
  signer: &Pubkey,
) -> Result<(Pubkey, TaskV0, Instruction)> {
  let index = load_current_index_checked(sysvar_instructions)?;
  let run_task_ix = load_instruction_at_checked(index as usize, sysvar_instructions)?;
  require_keys_eq!(
    run_task_ix.program_id,
    tuktuk::ID,
    VerifyRunningRemoteTaskError::NotRunningAsTask
  );
  require!(
    run_task_ix.data.starts_with(RunTaskV0::DISCRIMINATOR),
    VerifyRunningRemoteTaskError::NotRunningAsTask
  );
  let running_task = run_task_ix
    .accounts
    .get(RUN_TASK_TASK_ACCOUNT)
    .ok_or_else(|| error!(VerifyRunningRemoteTaskError::NotRunningAsTask))?
    .pubkey;
  let task_info = remaining_accounts
    .iter()
    .find(|account| account.key() == running_task)
    .ok_or_else(|| error!(VerifyRunningRemoteTaskError::TaskMismatch))?;
  let task = verify_running_remote_task(sysvar_instructions, task_info, signer)?;
  Ok((running_task, task, run_task_ix))
}

/// Re-derives, from the oracle-signed `RemoteTaskTransactionV0`, that the signature authorizes this
/// call's reward under the task `run_task_v0` is running.
///
/// tuktuk only binds a RemoteV0 oracle signature to a task and its accounts, via a
/// `verification_hash` over the task key, its `queued_at`, and the account list `run_task_v0` was
/// invoked with. It performs that binding only for a task it reads as RemoteV0; a task it runs as
/// CompiledV0 gets no such check yet can leave its account reading as RemoteV0. This recomputes the
/// same hash from the running task and requires it to equal the signed one, so a signature issued
/// for any other task, or run over any other accounts, is rejected. It then requires the signed
/// transaction to carry the rewards oracle's `set_current_rewards_wrapper_v2` instruction for this
/// call: that program, that discriminator and exactly this call's `(oracle_index, current_rewards)`
/// as its data, with this call's lazy distributor and recipient at their positions in its account
/// list. The amount written is then one the oracle signed for this recipient under this lazy
/// distributor, and no other signed instruction can stand in for the wrapper.
fn verify_remote_reward_binding(
  run_task_ix: &Instruction,
  task_key: Pubkey,
  task_queued_at: i64,
  message: &[u8],
  args: &SetCurrentRewardsArgsV0,
  lazy_distributor: Pubkey,
  recipient: Pubkey,
) -> Result<()> {
  let remote_tx = RemoteTaskTransactionV0::try_deserialize(&mut &message[..])?;
  let tx = &remote_tx.transaction;

  // The number of accounts tuktuk hashes: one past the highest index any instruction references,
  // over both account operands and the program id.
  let max_index = tx
    .instructions
    .iter()
    .flat_map(|ix| {
      ix.accounts
        .iter()
        .copied()
        .chain(std::iter::once(ix.program_id_index))
    })
    .max()
    .ok_or_else(|| error!(ErrorCode::InvalidRemoteTask))?;
  let num_accounts = usize::from(max_index) + 1;

  // `run_task_ix` is the current top-level instruction, `run_task_v0` (verified by
  // `running_remote_task`), whose accounts are [crank_turner, rent_refund, task_queue, task,
  // system_program, sysvar_instructions, ..remaining]. The signed verification hash is over the
  // remaining accounts.
  let hashed_accounts = run_task_ix
    .accounts
    .get(RUN_TASK_HEADER_ACCOUNTS..RUN_TASK_HEADER_ACCOUNTS + num_accounts)
    .ok_or_else(|| error!(ErrorCode::InvalidRemoteTask))?;

  // Each account is hashed as pubkey ++ writable ++ signer. Writability is derived from the
  // account's position in the compiled ordering (writable signers, read-only signers, writable,
  // read-only), and the signer byte is always 0. This is how the oracle produced the hash, so it
  // matches by construction regardless of any runtime privilege escalation (e.g. an account that is
  // also one of run_task_v0's named writable accounts).
  let rw_signers = usize::from(tx.num_rw_signers);
  let ro_signers = usize::from(tx.num_ro_signers);
  let rw = usize::from(tx.num_rw);

  let mut preimage = Vec::with_capacity(32 + 8 + num_accounts * 34);
  preimage.extend_from_slice(task_key.as_ref());
  preimage.extend_from_slice(&task_queued_at.to_le_bytes());
  for (i, meta) in hashed_accounts.iter().enumerate() {
    preimage.extend_from_slice(meta.pubkey.as_ref());
    let writable =
      i < rw_signers || (i >= rw_signers + ro_signers && i < rw_signers + ro_signers + rw);
    preimage.push(u8::from(writable));
    preimage.push(0u8);
  }
  require!(
    hash(&preimage).to_bytes() == remote_tx.verification_hash,
    ErrorCode::RemoteTaskHashMismatch
  );

  let mut wrapper_data = [0u8; 18];
  wrapper_data[..8].copy_from_slice(&SET_CURRENT_REWARDS_WRAPPER_V2_DISC);
  wrapper_data[8..10].copy_from_slice(&args.oracle_index.to_le_bytes());
  wrapper_data[10..].copy_from_slice(&args.current_rewards.to_le_bytes());
  let key_at = |index: Option<&u8>| {
    index
      .and_then(|&i| hashed_accounts.get(usize::from(i)))
      .map(|meta| meta.pubkey)
  };
  require!(
    tx.instructions.iter().any(|ix| {
      key_at(Some(&ix.program_id_index)) == Some(REWARDS_ORACLE_ID)
        && ix.data == wrapper_data
        && key_at(ix.accounts.get(WRAPPER_LAZY_DISTRIBUTOR_ACCOUNT)) == Some(lazy_distributor)
        && key_at(ix.accounts.get(WRAPPER_RECIPIENT_ACCOUNT)) == Some(recipient)
    }),
    ErrorCode::RemoteRewardNotSigned
  );

  Ok(())
}

#[cfg(test)]
mod tests {
  use anchor_lang::solana_program::{
    hash::hash,
    instruction::{AccountMeta, Instruction},
    sysvar::instructions::{
      construct_instructions_data, BorrowedAccountMeta, BorrowedInstruction, ID as IX_ID,
    },
  };

  use super::*;

  const ORACLE_INDEX: u16 = 0;
  const CURRENT_REWARDS: u64 = 5_000_000;

  // Positions of the hashed accounts, in the compiled ordering: the writable signer, the writable
  // account, then the read-only ones.
  const PAYER: u8 = 0;
  const RECIPIENT: u8 = 1;
  const LAZY_DISTRIBUTOR: u8 = 2;
  const REWARDS_ORACLE: u8 = 3;
  // The wrapper's key to asset, and the program of any instruction that is not the wrapper.
  const OTHER: u8 = 4;

  // A run_task_v0 instruction whose trailing accounts are the ones the reward task references. Only
  // the account list matters to the binding; verify_running_remote_task validates the program and
  // discriminator, which this unit exercises in isolation from.
  fn run_task_ix(task: Pubkey, hashed: &[Pubkey]) -> Instruction {
    let mut accounts: Vec<AccountMeta> = vec![
      AccountMeta::new(Pubkey::new_unique(), true), // crank_turner
      AccountMeta::new(Pubkey::new_unique(), false), // rent_refund
      AccountMeta::new(Pubkey::new_unique(), false), // task_queue
      AccountMeta::new_readonly(task, false),       // task
      AccountMeta::new_readonly(Pubkey::new_unique(), false), // system_program
      AccountMeta::new_readonly(IX_ID, false),      // sysvar_instructions
    ];
    accounts.extend(
      hashed
        .iter()
        .map(|key| AccountMeta::new_readonly(*key, false)),
    );
    Instruction {
      program_id: Pubkey::new_unique(),
      accounts,
      data: vec![0u8; 8],
    }
  }

  fn sysvar_holding(ix: &Instruction) -> Vec<u8> {
    let borrowed = BorrowedInstruction {
      program_id: &ix.program_id,
      accounts: ix
        .accounts
        .iter()
        .map(|m| BorrowedAccountMeta {
          pubkey: &m.pubkey,
          is_signer: m.is_signer,
          is_writable: m.is_writable,
        })
        .collect(),
      data: &ix.data,
    };
    let mut data = construct_instructions_data(&[borrowed]);
    // Current instruction index -> 0 (the run_task_v0 instruction above).
    let end = data.len() - 2;
    data[end..].copy_from_slice(&0u16.to_le_bytes());
    data
  }

  // The instruction the oracle signs: set_current_rewards_wrapper_v2 over the accounts [payer,
  // lazy_distributor, recipient, key_to_asset, ..], with args (oracle_index, current_rewards).
  fn wrapper_ix() -> CompiledInstructionV0 {
    let mut data = SET_CURRENT_REWARDS_WRAPPER_V2_DISC.to_vec();
    data.extend_from_slice(&ORACLE_INDEX.to_le_bytes());
    data.extend_from_slice(&CURRENT_REWARDS.to_le_bytes());
    CompiledInstructionV0 {
      program_id_index: REWARDS_ORACLE,
      accounts: vec![PAYER, LAZY_DISTRIBUTOR, RECIPIENT, OTHER],
      data,
    }
  }

  // The oracle-signed message: `instructions`, which must reference all five hashed accounts, and a
  // verification hash independently derived here the way tuktuk's run_task_v0 derives it.
  fn signed_message(
    task: Pubkey,
    queued_at: i64,
    hashed: &[Pubkey; 5],
    instructions: Vec<CompiledInstructionV0>,
  ) -> Vec<u8> {
    let mut preimage = Vec::new();
    preimage.extend_from_slice(task.as_ref());
    preimage.extend_from_slice(&queued_at.to_le_bytes());
    // The payer and the recipient are writable, the rest are read-only. The signer byte is always 0.
    for (key, writable) in hashed.iter().zip([1, 1, 0, 0, 0]) {
      preimage.extend_from_slice(key.as_ref());
      preimage.extend_from_slice(&[writable, 0]);
    }

    let remote_tx = RemoteTaskTransactionV0 {
      verification_hash: hash(&preimage).to_bytes(),
      transaction: CompiledTransactionV0 {
        num_rw_signers: 1,
        num_ro_signers: 0,
        num_rw: 1,
        accounts: vec![],
        instructions,
        signer_seeds: vec![],
      },
    };
    let mut message = Vec::new();
    remote_tx
      .try_serialize(&mut message)
      .expect("serialize message");
    message
  }

  struct Case {
    task: Pubkey,
    queued_at: i64,
    hashed: [Pubkey; 5],
    task_arg: Pubkey,
    lazy_distributor: Pubkey,
    recipient: Pubkey,
    message: Vec<u8>,
    args: SetCurrentRewardsArgsV0,
  }

  impl Case {
    fn valid() -> Self {
      Self::signing(vec![wrapper_ix()])
    }

    // The valid call, over a signed transaction that carries `instructions`.
    fn signing(instructions: Vec<CompiledInstructionV0>) -> Self {
      let task = Pubkey::new_unique();
      let queued_at = 42;
      let mut hashed = [(); 5].map(|_| Pubkey::new_unique());
      hashed[usize::from(REWARDS_ORACLE)] = REWARDS_ORACLE_ID;
      Case {
        task,
        queued_at,
        hashed,
        task_arg: task,
        lazy_distributor: hashed[usize::from(LAZY_DISTRIBUTOR)],
        recipient: hashed[usize::from(RECIPIENT)],
        message: signed_message(task, queued_at, &hashed, instructions),
        args: SetCurrentRewardsArgsV0 {
          oracle_index: ORACLE_INDEX,
          current_rewards: CURRENT_REWARDS,
        },
      }
    }

    fn run(self) -> Result<()> {
      let ix = run_task_ix(self.task, &self.hashed);
      verify_remote_reward_binding(
        &ix,
        self.task_arg,
        self.queued_at,
        &self.message,
        &self.args,
        self.lazy_distributor,
        self.recipient,
      )
    }
  }

  fn err_code(err: Error) -> u32 {
    match err {
      Error::AnchorError(e) => e.error_code_number,
      _ => panic!("expected an anchor error"),
    }
  }

  #[test]
  fn accepts_reward_the_oracle_signed_for_this_task() {
    Case::valid().run().expect("valid binding");
  }

  #[test]
  fn rejects_a_signature_for_a_different_task() {
    let mut case = Case::valid();
    // The signature was issued for `case.task`; the task actually running is someone else's.
    case.task_arg = Pubkey::new_unique();
    let ix = run_task_ix(case.task_arg, &case.hashed);
    let err = verify_remote_reward_binding(
      &ix,
      case.task_arg,
      case.queued_at,
      &case.message,
      &case.args,
      case.lazy_distributor,
      case.recipient,
    )
    .expect_err("must reject a foreign task");
    assert_eq!(
      err_code(err),
      ErrorCode::RemoteTaskHashMismatch as u32 + 6000
    );
  }

  #[test]
  fn rejects_a_run_over_different_accounts() {
    let mut case = Case::valid();
    // The reward's recipient is swapped for an account the oracle never signed over.
    case.hashed[usize::from(RECIPIENT)] = Pubkey::new_unique();
    let err = case.run().expect_err("must reject swapped accounts");
    assert_eq!(
      err_code(err),
      ErrorCode::RemoteTaskHashMismatch as u32 + 6000
    );
  }

  #[test]
  fn rejects_an_amount_the_oracle_did_not_sign() {
    let mut case = Case::valid();
    // Hash still matches (it does not cover the amount); the amount binding must catch this.
    case.args.current_rewards = CURRENT_REWARDS + 1;
    let err = case.run().expect_err("must reject an unsigned amount");
    assert_eq!(
      err_code(err),
      ErrorCode::RemoteRewardNotSigned as u32 + 6000
    );
  }

  #[test]
  fn rejects_a_reward_written_to_an_unsigned_recipient() {
    let mut case = Case::valid();
    // The signed instruction names its own recipient; writing to any other recipient is not
    // authorized, even though the amount matches and the account hash is valid.
    case.recipient = Pubkey::new_unique();
    let err = case.run().expect_err("must reject an unbound recipient");
    assert_eq!(
      err_code(err),
      ErrorCode::RemoteRewardNotSigned as u32 + 6000
    );
  }

  fn expect_reward_not_signed(case: Case) {
    let err = case.run().expect_err("must reject the signed transaction");
    assert_eq!(
      err_code(err),
      ErrorCode::RemoteRewardNotSigned as u32 + 6000
    );
  }

  #[test]
  fn rejects_a_distribute_instruction_whose_data_ends_in_the_amount() {
    // Another program's instruction over the same accounts, whose longer data ends in
    // (oracle_index, current_rewards).
    let mut data = vec![9u8; 100];
    data.extend_from_slice(&ORACLE_INDEX.to_le_bytes());
    data.extend_from_slice(&CURRENT_REWARDS.to_le_bytes());
    expect_reward_not_signed(Case::signing(vec![CompiledInstructionV0 {
      program_id_index: OTHER,
      data,
      ..wrapper_ix()
    }]));
  }

  #[test]
  fn rejects_wrapper_data_with_extra_bytes() {
    // One more byte, ahead of the args or behind them: 19 bytes, not the wrapper's 18.
    for extra_at in [8, 18] {
      let mut data = wrapper_ix().data;
      data.insert(extra_at, 0);
      expect_reward_not_signed(Case::signing(vec![CompiledInstructionV0 {
        data,
        ..wrapper_ix()
      }]));
    }
  }

  #[test]
  fn rejects_another_rewards_oracle_instruction_with_the_same_args() {
    // set_current_rewards_wrapper_v1 takes the same args, under its own discriminator.
    let mut data = wrapper_ix().data;
    data[..8].copy_from_slice(&[162, 91, 235, 68, 36, 45, 155, 54]);
    expect_reward_not_signed(Case::signing(vec![CompiledInstructionV0 {
      data,
      ..wrapper_ix()
    }]));
  }

  #[test]
  fn rejects_a_wrapper_for_another_lazy_distributor() {
    let mut case = Case::valid();
    // The oracle signed a reward under one lazy distributor; this call writes under another.
    case.lazy_distributor = Pubkey::new_unique();
    expect_reward_not_signed(case);
  }

  #[test]
  fn rejects_recipient_in_a_slot_other_than_2() {
    expect_reward_not_signed(Case::signing(vec![CompiledInstructionV0 {
      accounts: vec![PAYER, LAZY_DISTRIBUTOR, OTHER, RECIPIENT],
      ..wrapper_ix()
    }]));
  }

  #[test]
  fn rejects_a_wrapper_with_no_account_2() {
    expect_reward_not_signed(Case::signing(vec![
      CompiledInstructionV0 {
        accounts: vec![RECIPIENT, LAZY_DISTRIBUTOR],
        ..wrapper_ix()
      },
      CompiledInstructionV0 {
        program_id_index: OTHER,
        accounts: vec![],
        data: vec![],
      },
    ]));
  }

  #[test]
  fn rejects_another_program_with_the_wrapper_discriminator() {
    expect_reward_not_signed(Case::signing(vec![CompiledInstructionV0 {
      program_id_index: OTHER,
      ..wrapper_ix()
    }]));
  }

  // rewards-oracle depends on this crate, so its id and the wrapper's discriminator are restated
  // here. This holds them to the rewards oracle's source and to the instruction's name.
  #[test]
  fn pins_rewards_oracle_id_and_discriminator() {
    assert!(include_str!("../../../rewards-oracle/src/lib.rs")
      .contains(&format!("declare_id!(\"{REWARDS_ORACLE_ID}\");")));
    assert_eq!(
      hash(b"global:set_current_rewards_wrapper_v2").to_bytes()[..8],
      SET_CURRENT_REWARDS_WRAPPER_V2_DISC
    );
  }

  #[test]
  fn run_task_v0_shape() {
    use anchor_lang::ToAccountMetas;
    use tuktuk_program::tuktuk::client::accounts::RunTaskV0;

    let task = Pubkey::new_unique();
    let metas = RunTaskV0 {
      crank_turner: Pubkey::new_unique(),
      rent_refund: Pubkey::new_unique(),
      task_queue: Pubkey::new_unique(),
      task,
      system_program: Pubkey::new_unique(),
      sysvar_instructions: Pubkey::new_unique(),
    }
    .to_account_metas(None);
    assert_eq!(metas[RUN_TASK_TASK_ACCOUNT].pubkey, task);
    assert_eq!(metas.len(), RUN_TASK_HEADER_ACCOUNTS);
  }

  const FREE_TASKS: usize = 6;

  // A top-level instruction whose account 3 is `task_key`: tuktuk run_task_v0 unless the program
  // or data say otherwise.
  fn top_level_ix(program_id: Pubkey, data: &[u8], task_key: Pubkey) -> Instruction {
    Instruction {
      program_id,
      accounts: (0..RUN_TASK_HEADER_ACCOUNTS)
        .map(|i| {
          AccountMeta::new_readonly(
            if i == RUN_TASK_TASK_ACCOUNT {
              task_key
            } else {
              Pubkey::new_unique()
            },
            false,
          )
        })
        .collect(),
      data: data.to_vec(),
    }
  }

  // Runs `running_remote_task` with `top_level` as the current instruction and remaining accounts
  // laid out as set_current_rewards_wrapper_v2 passes them: [approver, task, free_0..free_5].
  fn find_running_task(
    top_level: &Instruction,
    task_key: Pubkey,
    signer: Pubkey,
  ) -> Result<(Pubkey, TaskV0)> {
    use tuktuk_program::{TransactionSourceV0, TriggerV0};

    let mut sysvar_data = sysvar_holding(top_level);
    let mut sysvar_lamports = 0u64;
    let sysvar_owner = Pubkey::default();
    let sysvar = AccountInfo::new(
      &IX_ID,
      false,
      false,
      &mut sysvar_lamports,
      &mut sysvar_data,
      &sysvar_owner,
      false,
      0,
    );

    let mut task_data = Vec::new();
    TaskV0 {
      task_queue: Pubkey::new_unique(),
      rent_amount: 0,
      crank_reward: 0,
      id: 0,
      trigger: TriggerV0::Now,
      rent_refund: Pubkey::new_unique(),
      transaction: TransactionSourceV0::RemoteV0 {
        url: "https://example.com".to_string(),
        signer,
      },
      queued_at: 0,
      bump_seed: 0,
      free_tasks: FREE_TASKS as u8,
      description: String::new(),
    }
    .try_serialize(&mut task_data)
    .expect("serialize task");

    let tuktuk_id = tuktuk::ID;
    let system_id = Pubkey::default();
    let keys: Vec<Pubkey> = (0..2 + FREE_TASKS).map(|_| Pubkey::new_unique()).collect();
    let mut lamports = vec![0u64; keys.len()];
    let mut datas: Vec<Vec<u8>> = (0..keys.len()).map(|_| Vec::new()).collect();
    datas[1] = task_data;
    let remaining: Vec<AccountInfo> = keys
      .iter()
      .zip(lamports.iter_mut())
      .zip(datas.iter_mut())
      .enumerate()
      .map(|(i, ((key, lamports), data))| {
        let (key, owner) = if i == 1 {
          (&task_key, &tuktuk_id)
        } else {
          (key, &system_id)
        };
        AccountInfo::new(key, i == 0, i > 1, lamports, data, owner, false, 0)
      })
      .collect();

    running_remote_task(&sysvar, &remaining, &signer).map(|(key, task, _)| (key, task))
  }

  // run_task_v0 hands each CPI the task's free-task accounts after the instruction's own, so the
  // running task is not the last remaining account when the task has free tasks.
  #[test]
  fn finds_the_running_task_ahead_of_free_task_accounts() {
    let task_key = Pubkey::new_unique();
    let run_task = top_level_ix(tuktuk::ID, RunTaskV0::DISCRIMINATOR, task_key);
    let (found, task) = find_running_task(&run_task, task_key, Pubkey::new_unique())
      .unwrap_or_else(|err| panic!("finds the running task: {err:?}"));
    assert_eq!(found, task_key);
    assert_eq!(task.free_tasks as usize, FREE_TASKS);
  }

  #[test]
  fn rejects_a_top_level_instruction_that_is_not_run_task_v0() {
    use tuktuk_program::client::args::QueueTaskV0;

    // Account 3 of the top-level instruction is not among the remaining accounts, so the shape
    // check has to come before the task lookup.
    for top_level in [
      top_level_ix(Pubkey::new_unique(), &[0u8; 8], Pubkey::new_unique()),
      top_level_ix(
        Pubkey::new_unique(),
        RunTaskV0::DISCRIMINATOR,
        Pubkey::new_unique(),
      ),
      top_level_ix(tuktuk::ID, QueueTaskV0::DISCRIMINATOR, Pubkey::new_unique()),
    ] {
      let err =
        find_running_task(&top_level, Pubkey::new_unique(), Pubkey::new_unique()).unwrap_err();
      assert_eq!(
        err,
        Error::from(VerifyRunningRemoteTaskError::NotRunningAsTask)
      );
    }
  }
}
