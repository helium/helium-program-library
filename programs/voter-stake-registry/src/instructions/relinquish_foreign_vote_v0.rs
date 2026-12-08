use anchor_lang::prelude::*;
use anchor_spl::token::{Mint, TokenAccount};
use modular_governance::proposal::accounts::ProposalV0;
use shared_utils::resize_to_fit_pda;

use crate::{error::VsrError, state::*};

// Lets the position owner leave a vote on a proposal outside the proposal namespace of the
// registrar. It does not call the proposal program, so the proposal cannot block it.
#[derive(Accounts)]
pub struct RelinquishForeignVoteV0<'info> {
  #[account(mut)]
  pub registrar: Box<Account<'info, Registrar>>,
  #[account(
    mut,
    has_one = mint,
    has_one = registrar
  )]
  pub position: Box<Account<'info, PositionV0>>,
  pub mint: Box<Account<'info, Mint>>,
  #[account(
    token::mint = mint,
    token::authority = owner,
    constraint = token_account.amount == 1,
  )]
  pub token_account: Box<Account<'info, TokenAccount>>,
  pub owner: Signer<'info>,
  #[account(
    mut,
    seeds = [b"marker", mint.key().as_ref(), proposal.key().as_ref()],
    bump = marker.bump_seed,
    has_one = rent_refund,
    close = rent_refund,
    constraint = marker.proposal == proposal.key(),
  )]
  pub marker: Box<Account<'info, VoteMarkerV0>>,
  pub proposal: Box<Account<'info, ProposalV0>>,
  /// CHECK: has one on the marker gets this
  #[account(mut)]
  pub rent_refund: AccountInfo<'info>,
  pub system_program: Program<'info, System>,
}

pub fn handler(ctx: Context<RelinquishForeignVoteV0>) -> Result<()> {
  let proposal_namespace = ctx.accounts.registrar.proposal_namespace;
  require!(
    proposal_namespace != Pubkey::default()
      && ctx.accounts.proposal.namespace != proposal_namespace,
    VsrError::ProposalNamespaceNotForeign
  );

  if !ctx.accounts.marker._deprecated_relinquished {
    ctx.accounts.position.num_active_votes = ctx
      .accounts
      .position
      .num_active_votes
      .checked_sub(ctx.accounts.marker.choices.len() as u16)
      .ok_or(VsrError::ArithmeticError)?;
  }
  ctx
    .accounts
    .position
    .remove_recent_proposal(ctx.accounts.proposal.key());
  ctx.accounts.position.registrar_paid_rent = u64::try_from(
    i64::try_from(ctx.accounts.position.registrar_paid_rent)
      .map_err(|_| VsrError::ArithmeticError)?
      + resize_to_fit_pda(
        &ctx.accounts.registrar.to_account_info(),
        &ctx.accounts.position,
      )?,
  )
  .map_err(|_| VsrError::ArithmeticError)?;

  Ok(())
}
