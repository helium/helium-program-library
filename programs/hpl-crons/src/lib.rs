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
/// config accounts/HGBovqKte26DbEMBma3T1TvvdmAFYSSgjncRoKECqfXq.json has next_task_queue_id = 14.
/// If that dump is refreshed, recompute this value.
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

/// The largest task account these instructions decode.
const MAX_TASK_LEN: usize = 2048;

/// True when `task` holds a compiled transaction whose accounts include `key`.
/// False for a task larger than `MAX_TASK_LEN`, which is not decoded.
pub fn task_names(task: &AccountInfo, key: &Pubkey) -> Result<bool> {
  if task.data_len() > MAX_TASK_LEN {
    return Ok(false);
  }
  let task = try_from!(Account<TaskV0>, task)?;
  Ok(matches!(
    &task.transaction,
    TransactionSourceV0::CompiledV0(transaction) if transaction.accounts.contains(key)
  ))
}

/// The account that `task` names as its rent refund: one of `candidates`, or a writable account
/// in `remaining_accounts`.
pub fn rent_refund_account<'info>(
  task: &AccountInfo,
  candidates: &[AccountInfo<'info>],
  remaining_accounts: &[AccountInfo<'info>],
) -> Result<AccountInfo<'info>> {
  let rent_refund = try_from!(Account<TaskV0>, task)?.rent_refund;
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

  pub fn requeue_entity_claim_cron_v0(ctx: Context<RequeueEntityClaimCronV0>) -> Result<()> {
    requeue_entity_claim_cron_v0::handler(ctx)
  }

  pub fn queue_relinquish_expired_vote_marker_v0(
    ctx: Context<QueueRelinquishExpiredVoteMarkerV0>,
    args: QueueRelinquishExpiredVoteMarkerArgsV0,
  ) -> Result<()> {
    queue_relinquish_expired_vote_marker_v0::handler(ctx, args)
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

  pub fn queue_relinquish_expired_proxy_vote_marker_v0(
    ctx: Context<QueueRelinquishExpiredProxyVoteMarkerV0>,
    args: QueueRelinquishExpiredProxyVoteMarkerArgsV0,
  ) -> Result<()> {
    queue_relinquish_expired_proxy_vote_marker_v0::handler(ctx, args)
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

  pub fn requeue_entity_claim_v1(
    ctx: Context<RequeueEntityClaimV1>,
  ) -> Result<tuktuk_program::RunTaskReturnV0> {
    requeue_entity_claim_v1::handler(ctx)
  }

  pub fn return_pyth_task_v0(
    ctx: Context<ReturnPythTaskV0>,
    args: ReturnPythTaskArgsV0,
  ) -> Result<tuktuk_program::RunTaskReturnV0> {
    return_pyth_task_v0::handler(ctx, args)
  }

  pub fn close_relinquish_task_v0(ctx: Context<CloseRelinquishTaskV0>) -> Result<()> {
    close_relinquish_task_v0::handler(ctx)
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  const NOW: i64 = 1_800_000_000;
  // 30 days of 86 400 seconds.
  const CAP: i64 = 2_592_000;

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
    assert_eq!(relinquish_trigger_ts(NOW, NOW + CAP), NOW + CAP);
  }

  #[test]
  fn relinquish_trigger_past_the_cap_moves_to_the_cap() {
    assert_eq!(relinquish_trigger_ts(NOW, NOW + CAP + 1), NOW + CAP);
    assert_eq!(relinquish_trigger_ts(NOW, i64::MAX), NOW + CAP);
  }

  #[test]
  fn relinquish_trigger_cap_does_not_overflow() {
    assert_eq!(relinquish_trigger_ts(i64::MAX - 5, i64::MAX), i64::MAX);
    assert_eq!(relinquish_trigger_ts(i64::MAX - 5, 0), i64::MAX - 5);
  }
}
