use anchor_lang::prelude::*;
use shared_utils::try_from;
use tuktuk_program::TaskQueueV0;

use crate::{error::ErrorCode, named_task, RelinquishTaskV0, HELIUM_TASK_QUEUE};

// Anyone can close the relinquish task account of a marker that voter-stake-registry closed,
// once the task it records is no longer queued.
#[derive(Accounts)]
pub struct CloseRelinquishTaskV0<'info> {
  /// CHECK: Loaded in the handler. It can already be closed.
  #[account(mut)]
  pub relinquish_task: UncheckedAccount<'info>,
  /// CHECK: Matched to the relinquish task in the handler. A closed marker holds no data.
  #[account(constraint = marker.data_is_empty() @ ErrorCode::MarkerNotRelinquished)]
  pub marker: UncheckedAccount<'info>,
  /// CHECK: Matched to the relinquish task in the handler
  #[account(mut)]
  pub rent_refund: AccountInfo<'info>,
  /// CHECK: Matched to the relinquish task in the handler. It can already be closed.
  pub task: UncheckedAccount<'info>,
  #[account(constraint = task_queue.key() == HELIUM_TASK_QUEUE @ ErrorCode::InvalidTaskQueue)]
  pub task_queue: Box<Account<'info, TaskQueueV0>>,
}

pub fn handler(ctx: Context<CloseRelinquishTaskV0>) -> Result<()> {
  if ctx.accounts.relinquish_task.data_is_empty()
    || ctx.accounts.relinquish_task.owner != &crate::ID
  {
    return Ok(());
  }
  let relinquish_task = try_from!(Account<RelinquishTaskV0>, ctx.accounts.relinquish_task)?;
  require_keys_eq!(relinquish_task.marker, ctx.accounts.marker.key());
  require_keys_eq!(relinquish_task.rent_refund, ctx.accounts.rent_refund.key());
  require_keys_eq!(relinquish_task.task, ctx.accounts.task.key());

  // The recorded task is queued while its account holds a task that names this relinquish task
  // and the queue marks that task's id as in use. tuktuk clears the id before it runs a task,
  // so the task's own close instruction finds it not queued.
  let task = &ctx.accounts.task;
  let is_queued = !task.data_is_empty()
    && named_task(task, &ctx.accounts.relinquish_task.key())
      .unwrap_or(None)
      .is_some_and(|task| ctx.accounts.task_queue.task_exists(task.id));
  require!(!is_queued, ErrorCode::RelinquishTaskQueued);

  relinquish_task.close(ctx.accounts.rent_refund.to_account_info())
}
