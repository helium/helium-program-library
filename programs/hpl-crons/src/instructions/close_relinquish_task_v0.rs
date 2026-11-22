use anchor_lang::prelude::*;

use crate::{error::ErrorCode, RelinquishTaskV0};

// Anyone can close the relinquish task account of a marker that voter-stake-registry closed.
#[derive(Accounts)]
pub struct CloseRelinquishTaskV0<'info> {
  #[account(
    mut,
    close = rent_refund,
    has_one = marker,
    has_one = rent_refund,
  )]
  pub relinquish_task: Box<Account<'info, RelinquishTaskV0>>,
  /// CHECK: Via has_one. A closed marker holds no data.
  #[account(constraint = marker.data_is_empty() @ ErrorCode::MarkerNotRelinquished)]
  pub marker: UncheckedAccount<'info>,
  /// CHECK: Via has_one
  #[account(mut)]
  pub rent_refund: AccountInfo<'info>,
}

pub fn handler(_: Context<CloseRelinquishTaskV0>) -> Result<()> {
  Ok(())
}
