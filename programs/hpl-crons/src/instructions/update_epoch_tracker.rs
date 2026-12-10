use anchor_lang::prelude::*;

use crate::{error::ErrorCode, EpochTrackerV0, HELIUM_TASK_QUEUE};
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Default)]
pub struct UpdateEpochTrackerArgs {
  pub epoch: Option<u64>,
  pub authority: Option<Pubkey>,
  pub task_queue: Option<Pubkey>,
}

#[derive(Accounts)]
pub struct UpdateEpochTracker<'info> {
  pub authority: Signer<'info>,
  #[account(mut, has_one = authority)]
  pub epoch_tracker: Box<Account<'info, EpochTrackerV0>>,
}

pub fn handler(ctx: Context<UpdateEpochTracker>, args: UpdateEpochTrackerArgs) -> Result<()> {
  if let Some(epoch) = args.epoch {
    ctx.accounts.epoch_tracker.epoch = epoch;
  }
  if let Some(authority) = args.authority {
    ctx.accounts.epoch_tracker.authority = authority;
  }
  if let Some(task_queue) = args.task_queue {
    // The default key names no queue, which stands the tracker down.
    require!(
      task_queue == HELIUM_TASK_QUEUE || task_queue == Pubkey::default(),
      ErrorCode::InvalidTaskQueue
    );
    ctx.accounts.epoch_tracker.task_queue = task_queue;
  }

  Ok(())
}
