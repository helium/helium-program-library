use anchor_lang::prelude::*;
use shared_utils::try_from;

use crate::{error::ErrorCode, RelinquishTaskV0};

// Anyone can close the relinquish task account of a marker that voter-stake-registry closed.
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
  relinquish_task.close(ctx.accounts.rent_refund.to_account_info())
}
