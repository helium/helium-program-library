use anchor_lang::prelude::*;
use shared_utils::try_from;
use tuktuk_program::{TaskV0, TransactionSourceV0};

mod error;
mod instructions;
mod state;
mod task_rent;

pub use instructions::*;
pub use state::*;

declare_id!("hcrLPFgFUY6sCUKzqLWxXx5bntDiDCrAZVcrXfx9AHu");

// A TESTING build substitutes test values for production ones, so it must never be
// mistaken for a deployable program on any cluster. TESTING on its own can arrive from an
// inherited environment; HELIUM_TEST_BUILD is set only by a build that means to be a test
// build. A deployable program refuses to compile when the two disagree.
#[cfg(all(not(feature = "no-entrypoint"), not(feature = "idl-build"), not(test)))]
const _: () = {
  if option_env!("TESTING").is_some() && option_env!("HELIUM_TEST_BUILD").is_none() {
    panic!(
      "TESTING is set without HELIUM_TEST_BUILD; a deployable program must not use test values. A deliberate test build sets both."
    );
  }
};

const TESTING: bool = option_env!("TESTING").is_some();
/// The Helium task queue: tuktuk queue id 0 under config HGBov…, on every cluster.
/// A test build uses the first queue a fresh localnet creates: id 14, because the dumped
/// config tests/fixtures/tuktuk-config-next-queue-14.json has next_task_queue_id = 14.
/// If that fixture changes, recompute this value.
pub const HELIUM_TASK_QUEUE: Pubkey = if TESTING {
  pubkey!("BqeunqUKRY9p9anSvzXmwcfTZUHFWVEJbeei73NGmWPk")
} else {
  pubkey!("H39gEszvsi6AT4rYBiJTuZHJSF5hMHy6CKGTd7wzhsg7")
};

const EPOCH_LENGTH: u64 = 60 * 60 * 24;

pub fn current_epoch(unix_timestamp: i64) -> u64 {
  (unix_timestamp / (EPOCH_LENGTH as i64)).try_into().unwrap()
}

/// The longest a relinquish task may wait for its trigger.
pub const MAX_RELINQUISH_DELAY_SECONDS: i64 = 30 * 24 * 60 * 60;

/// The trigger time of a relinquish task: `requested`, held between `now` and the delay cap.
pub fn relinquish_trigger_ts(now: i64, requested: i64) -> i64 {
  requested.clamp(now, now.saturating_add(MAX_RELINQUISH_DELAY_SECONDS))
}

/// Records `task` as the relinquish task of `marker`. A new relinquish task account takes
/// `payer` as its rent refund. One that exists keeps its rent refund, and takes `task` only when
/// the task it records is not queued. A task address comes from the queue and the task id
/// alone, so the recorded task is queued only when its account holds a task that names
/// `relinquish_task_key`, as each relinquish task does. That account is `task` or one of
/// `remaining_accounts`.
pub fn record_relinquish_task(
  relinquish_task_key: Pubkey,
  relinquish_task: &mut RelinquishTaskV0,
  marker: Pubkey,
  payer: Pubkey,
  bump_seed: u8,
  task: &AccountInfo,
  remaining_accounts: &[AccountInfo],
) -> Result<()> {
  // A new relinquish task account names no marker.
  if relinquish_task.marker == Pubkey::default() {
    relinquish_task.marker = marker;
    relinquish_task.rent_refund = payer;
    relinquish_task.bump_seed = bump_seed;
  } else {
    // An account that does not decode as a task holds no task. A second relinquish task may then
    // run for the marker; the relinquish and close instructions return Ok once the marker or this
    // account is closed.
    let is_queued = |recorded: &AccountInfo| {
      !recorded.data_is_empty() && task_names(recorded, &relinquish_task_key).unwrap_or(false)
    };
    let recorded_is_queued = if task.key() == relinquish_task.task {
      is_queued(task)
    } else {
      is_queued(
        remaining_accounts
          .iter()
          .find(|account| account.key() == relinquish_task.task)
          .ok_or(error::ErrorCode::RelinquishTaskAccountMissing)?,
      )
    };
    require!(!recorded_is_queued, error::ErrorCode::RelinquishTaskQueued);
  }
  relinquish_task.task = task.key();
  Ok(())
}

/// The largest task account these instructions decode.
const MAX_TASK_LEN: usize = 2048;

/// True when `task` holds a compiled transaction whose accounts include `key`.
/// False for a task larger than `MAX_TASK_LEN`, which is not decoded.
pub fn task_names(task: &AccountInfo, key: &Pubkey) -> Result<bool> {
  Ok(named_task(task, key)?.is_some())
}

/// The task that `task` holds, when it is a compiled transaction whose accounts include `key`.
/// None for a task larger than `MAX_TASK_LEN`, which is not decoded.
pub fn named_task(task: &AccountInfo, key: &Pubkey) -> Result<Option<TaskV0>> {
  if task.data_len() > MAX_TASK_LEN {
    return Ok(None);
  }
  let task = try_from!(Account<TaskV0>, task)?.into_inner();
  let names_key = matches!(
    &task.transaction,
    TransactionSourceV0::CompiledV0(transaction) if transaction.accounts.contains(key)
  );
  Ok(names_key.then_some(task))
}

/// The account that `task` names as its rent refund: one of `candidates`, or a writable account
/// in `remaining_accounts`.
pub fn rent_refund_account<'info>(
  task: &AccountInfo,
  candidates: &[AccountInfo<'info>],
  remaining_accounts: &[AccountInfo<'info>],
) -> Result<AccountInfo<'info>> {
  find_rent_refund(
    try_from!(Account<TaskV0>, task)?.rent_refund,
    candidates,
    remaining_accounts,
  )
}

/// The account with the key `rent_refund`: one of `candidates`, or a writable account in
/// `remaining_accounts`.
pub fn find_rent_refund<'info>(
  rent_refund: Pubkey,
  candidates: &[AccountInfo<'info>],
  remaining_accounts: &[AccountInfo<'info>],
) -> Result<AccountInfo<'info>> {
  if let Some(account) = candidates.iter().find(|a| a.key() == rent_refund) {
    return Ok(account.clone());
  }
  let account = remaining_accounts
    .iter()
    .find(|a| a.key() == rent_refund)
    .ok_or(error::ErrorCode::RentRefundAccountMissing)?;
  require!(
    account.is_writable,
    error::ErrorCode::RentRefundAccountNotWritable
  );
  Ok(account.clone())
}

#[program]
pub mod hpl_crons {
  use super::*;

  pub const CIRCUIT_BREAKER_PROGRAM: Pubkey =
    pubkey!("circAbx64bbsscPbQzZAUvuXpHqrCe6fLMzc2uKXz9g");

  pub fn init_epoch_tracker(ctx: Context<InitEpochTracker>) -> Result<()> {
    init_epoch_tracker::handler(ctx)
  }

  pub fn update_epoch_tracker(
    ctx: Context<UpdateEpochTracker>,
    args: UpdateEpochTrackerArgs,
  ) -> Result<()> {
    update_epoch_tracker::handler(ctx, args)
  }

  pub fn init_delegation_claim_bot_v0(ctx: Context<InitDelegationClaimBotV0>) -> Result<()> {
    init_delegation_claim_bot_v0::handler(ctx)
  }

  pub fn close_delegation_claim_bot_v0<'info>(
    ctx: Context<'_, '_, '_, 'info, CloseDelegationClaimBotV0<'info>>,
  ) -> Result<()> {
    close_delegation_claim_bot_v0::handler(ctx)
  }

  pub fn queue_end_epoch(ctx: Context<QueueEndEpoch>) -> Result<tuktuk_program::RunTaskReturnV0> {
    queue_end_epoch::handler(ctx)
  }

  pub fn queue_delegation_claim_v0(
    ctx: Context<QueueDelegationClaimV0>,
  ) -> Result<tuktuk_program::RunTaskReturnV0> {
    queue_delegation_claim_v0::handler(ctx)
  }

  pub fn start_delegation_claim_bot_v0(
    ctx: Context<StartDelegationClaimBotV0>,
    args: StartDelegationClaimBotArgsV0,
  ) -> Result<()> {
    start_delegation_claim_bot_v0::handler(ctx, args)
  }

  pub fn init_entity_claim_cron_v0(
    ctx: Context<InitEntityClaimCronV0>,
    args: InitEntityClaimCronArgsV0,
  ) -> Result<()> {
    init_entity_claim_cron_v0::handler(ctx, args)
  }

  pub fn close_entity_claim_cron_v0(ctx: Context<CloseEntityClaimCronV0>) -> Result<()> {
    close_entity_claim_cron_v0::handler(ctx)
  }

  pub fn add_entity_to_cron_v0(
    ctx: Context<AddEntityToCronV0>,
    args: AddEntityToCronArgsV0,
  ) -> Result<()> {
    add_entity_to_cron_v0::handler(ctx, args)
  }

  pub fn remove_entity_from_cron_v0(
    ctx: Context<RemoveEntityFromCronV0>,
    args: RemoveEntityFromCronArgsV0,
  ) -> Result<()> {
    remove_entity_from_cron_v0::handler(ctx, args)
  }

  pub fn requeue_entity_claim_cron_v0(_ctx: Context<Deprecated>) -> Result<()> {
    err!(error::ErrorCode::Deprecated)
  }

  pub fn requeue_entity_claim_cron_v1(ctx: Context<RequeueEntityClaimCronV1>) -> Result<()> {
    requeue_entity_claim_cron_v1::handler(ctx)
  }

  pub fn queue_relinquish_expired_vote_marker_v0(_ctx: Context<Deprecated>) -> Result<()> {
    err!(error::ErrorCode::Deprecated)
  }

  pub fn queue_relinquish_expired_vote_marker_v1(
    ctx: Context<QueueRelinquishExpiredVoteMarkerV1>,
    args: QueueRelinquishExpiredVoteMarkerArgsV1,
  ) -> Result<()> {
    queue_relinquish_expired_vote_marker_v1::handler(ctx, args)
  }

  pub fn queue_resolve_proposal_v0(
    ctx: Context<QueueResolveProposalV0>,
    args: QueueResolveProposalArgsV0,
  ) -> Result<()> {
    queue_resolve_proposal_v0::handler(ctx, args)
  }

  pub fn queue_proxy_vote_v0(
    ctx: Context<QueueProxyVoteV0>,
    args: QueueProxyVoteArgsV0,
  ) -> Result<()> {
    queue_proxy_vote_v0::handler(ctx, args)
  }

  pub fn requeue_proxy_vote_v0(
    ctx: Context<RequeueProxyVoteV0>,
  ) -> Result<tuktuk_program::RunTaskReturnV0> {
    requeue_proxy_vote_v0::handler(ctx)
  }

  pub fn queue_relinquish_expired_proxy_vote_marker_v0(_ctx: Context<Deprecated>) -> Result<()> {
    err!(error::ErrorCode::Deprecated)
  }

  pub fn queue_relinquish_expired_proxy_vote_marker_v1(
    ctx: Context<QueueRelinquishExpiredProxyVoteMarkerV1>,
    args: QueueRelinquishExpiredProxyVoteMarkerArgsV1,
  ) -> Result<()> {
    queue_relinquish_expired_proxy_vote_marker_v1::handler(ctx, args)
  }

  pub fn queue_wallet_claim_v0(
    ctx: Context<QueueWalletClaimV0>,
    args: QueueWalletClaimArgsV0,
  ) -> Result<()> {
    queue_wallet_claim_v0::handler(ctx, args)
  }

  pub fn requeue_wallet_claim_v0(
    ctx: Context<RequeueWalletClaimV0>,
    args: RequeueWalletClaimArgsV0,
  ) -> Result<tuktuk_program::RunTaskReturnV0> {
    requeue_wallet_claim_v0::handler(ctx, args)
  }

  pub fn requeue_entity_claim_v0(
    ctx: Context<RequeueEntityClaimV0>,
  ) -> Result<tuktuk_program::RunTaskReturnV0> {
    requeue_entity_claim_v0::handler(ctx)
  }

  pub fn add_wallet_to_entity_cron_v0(
    ctx: Context<AddWalletToEntityCronV0>,
    args: AddWalletToEntityCronArgsV0,
  ) -> Result<()> {
    add_wallet_to_entity_cron_v0::handler(ctx, args)
  }

  pub fn requeue_relinquish_expired_vote_marker_v0(
    ctx: Context<RequeueRelinquishExpiredVoteMarkerV0>,
    args: RequeueRelinquishExpiredVoteMarkerArgsV0,
  ) -> Result<tuktuk_program::RunTaskReturnV0> {
    requeue_relinquish_expired_vote_marker_v0::handler(ctx, args)
  }

  pub fn start_delegation_claim_bot_v1<'info>(
    ctx: Context<'_, '_, '_, 'info, StartDelegationClaimBotV1<'info>>,
    args: StartDelegationClaimBotArgsV0,
  ) -> Result<()> {
    start_delegation_claim_bot_v1::handler(ctx, args)
  }

  pub fn start_delegation_claim_bot_v2<'info>(
    ctx: Context<'_, '_, '_, 'info, StartDelegationClaimBotV2<'info>>,
    args: StartDelegationClaimBotArgsV0,
  ) -> Result<()> {
    start_delegation_claim_bot_v2::handler(ctx, args)
  }

  pub fn requeue_entity_claim_v1(
    ctx: Context<RequeueEntityClaimV1>,
  ) -> Result<tuktuk_program::RunTaskReturnV0> {
    requeue_entity_claim_v1::handler(ctx)
  }

  pub fn return_pyth_task_v0(_ctx: Context<Deprecated>) -> Result<()> {
    err!(error::ErrorCode::Deprecated)
  }

  pub fn return_pyth_task_v1(
    ctx: Context<ReturnPythTaskV1>,
    args: ReturnPythTaskArgsV1,
  ) -> Result<tuktuk_program::RunTaskReturnV0> {
    return_pyth_task_v1::handler(ctx, args)
  }

  pub fn close_relinquish_task_v0(ctx: Context<CloseRelinquishTaskV0>) -> Result<()> {
    close_relinquish_task_v0::handler(ctx)
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  const NOW: i64 = 1_800_000_000;

  #[test]
  fn relinquish_trigger_before_now_moves_to_now() {
    assert_eq!(relinquish_trigger_ts(NOW, 0), NOW);
    assert_eq!(relinquish_trigger_ts(NOW, NOW - 1), NOW);
    assert_eq!(relinquish_trigger_ts(NOW, i64::MIN), NOW);
  }

  #[test]
  fn relinquish_trigger_inside_the_window_is_kept() {
    assert_eq!(relinquish_trigger_ts(NOW, NOW), NOW);
    assert_eq!(relinquish_trigger_ts(NOW, NOW + 604_800), NOW + 604_800);
    assert_eq!(
      relinquish_trigger_ts(NOW, NOW + MAX_RELINQUISH_DELAY_SECONDS),
      NOW + MAX_RELINQUISH_DELAY_SECONDS
    );
  }

  #[test]
  fn relinquish_trigger_past_the_cap_moves_to_the_cap() {
    assert_eq!(
      relinquish_trigger_ts(NOW, NOW + MAX_RELINQUISH_DELAY_SECONDS + 1),
      NOW + MAX_RELINQUISH_DELAY_SECONDS
    );
    assert_eq!(
      relinquish_trigger_ts(NOW, i64::MAX),
      NOW + MAX_RELINQUISH_DELAY_SECONDS
    );
  }

  #[test]
  fn relinquish_trigger_cap_does_not_overflow() {
    assert_eq!(relinquish_trigger_ts(i64::MAX - 5, i64::MAX), i64::MAX);
    assert_eq!(relinquish_trigger_ts(i64::MAX - 5, 0), i64::MAX - 5);
  }

  #[test]
  fn relinquish_task_is_replaced_when_the_recorded_account_is_not_a_task() {
    let (recorded_key, new_key) = (Pubkey::new_unique(), Pubkey::new_unique());
    // An account of another program, and a tuktuk account that is not a task.
    for owner in [Pubkey::new_unique(), tuktuk_program::tuktuk::ID] {
      let (mut recorded_lamports, mut recorded_data) = (1, [1u8; 64]);
      let recorded = AccountInfo::new(
        &recorded_key,
        false,
        false,
        &mut recorded_lamports,
        &mut recorded_data,
        &owner,
        false,
        0,
      );
      let (mut new_lamports, mut new_data) = (0, []);
      let new = AccountInfo::new(
        &new_key,
        false,
        true,
        &mut new_lamports,
        &mut new_data,
        &anchor_lang::system_program::ID,
        false,
        0,
      );
      let mut relinquish_task = RelinquishTaskV0 {
        marker: Pubkey::new_unique(),
        task: recorded_key,
        ..Default::default()
      };

      record_relinquish_task(
        Pubkey::new_unique(),
        &mut relinquish_task,
        Pubkey::new_unique(),
        Pubkey::new_unique(),
        255,
        &new,
        &[recorded],
      )
      .unwrap();
      assert_eq!(relinquish_task.task, new_key);
    }
  }
}
