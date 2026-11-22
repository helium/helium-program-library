use anchor_lang::prelude::*;
use helium_sub_daos::DaoV0;
use tuktuk_program::TaskQueueV0;

use crate::{current_epoch, error::ErrorCode, EpochTrackerV0, HELIUM_TASK_QUEUE};

#[derive(Accounts)]
pub struct InitEpochTracker<'info> {
  #[account(mut)]
  pub payer: Signer<'info>,
  #[account(
    init,
    payer = payer,
    seeds = [b"epoch_tracker", dao.key().as_ref()],
    bump,
    space = 8 + EpochTrackerV0::INIT_SPACE + 60,
  )]
  pub epoch_tracker: Box<Account<'info, EpochTrackerV0>>,
  pub dao: Box<Account<'info, DaoV0>>,
  /// CHECK: The authority to set
  pub authority: AccountInfo<'info>,
  /// Stored as the only task queue allowed to advance this tracker's epoch.
  #[account(constraint = task_queue.key() == HELIUM_TASK_QUEUE @ ErrorCode::InvalidTaskQueue)]
  pub task_queue: Box<Account<'info, TaskQueueV0>>,
  pub system_program: Program<'info, System>,
}

pub fn handler(ctx: Context<InitEpochTracker>) -> Result<()> {
  ctx.accounts.epoch_tracker.set_inner(EpochTrackerV0 {
    dao: ctx.accounts.dao.key(),
    epoch: current_epoch(Clock::get().unwrap().unix_timestamp) - 1,
    bump_seed: ctx.bumps.epoch_tracker,
    authority: ctx.accounts.authority.key(),
    task_queue: ctx.accounts.task_queue.key(),
  });
  Ok(())
}
