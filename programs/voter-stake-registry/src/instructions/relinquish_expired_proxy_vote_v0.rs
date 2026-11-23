use anchor_lang::prelude::*;
use modular_governance::proposal::{accounts::ProposalV0, types::ProposalState};
use shared_utils::try_from;

use crate::state::*;

// Allow anyone to permissionlessly close expired votes and refund to user
#[derive(Accounts)]
pub struct RelinquishExpiredProxyVoteV0<'info> {
  /// CHECK: Destination for refunded rent
  #[account(mut)]
  pub rent_refund: AccountInfo<'info>,
  /// CHECK: Account may or may not be initialized (could already have been closed)
  #[account(mut)]
  pub marker: UncheckedAccount<'info>,
  #[account(
    constraint = !matches!(proposal.state, ProposalState::Voting { .. })
  )]
  pub proposal: Box<Account<'info, ProposalV0>>,
  pub system_program: Program<'info, System>,
}

pub fn handler(ctx: Context<RelinquishExpiredProxyVoteV0>) -> Result<()> {
  if ctx.accounts.marker.data_is_empty() {
    msg!("Marker account has already been closed, skipping");
    return Ok(());
  }

  let marker = try_from!(Account<ProxyMarkerV0>, ctx.accounts.marker)?;
  require_keys_eq!(marker.proposal, ctx.accounts.proposal.key());
  require_keys_eq!(marker.rent_refund, ctx.accounts.rent_refund.key());
  marker.close(ctx.accounts.rent_refund.to_account_info())
}
