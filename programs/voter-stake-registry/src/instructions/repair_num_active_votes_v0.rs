use anchor_lang::prelude::*;

use crate::{error::VsrError, state::*};

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Default)]
pub struct RepairNumActiveVotesArgsV0 {
  pub num_active_votes: u16,
  pub expected_num_active_votes: u16,
}

#[derive(Accounts)]
pub struct RepairNumActiveVotesV0<'info> {
  pub realm_authority: Signer<'info>,
  #[account(
    has_one = realm_authority,
  )]
  pub registrar: Box<Account<'info, Registrar>>,
  #[account(
    mut,
    has_one = registrar,
  )]
  pub position: Box<Account<'info, PositionV0>>,
}

pub fn handler(
  ctx: Context<RepairNumActiveVotesV0>,
  args: RepairNumActiveVotesArgsV0,
) -> Result<()> {
  let position = &mut ctx.accounts.position;
  msg!(
    "Repairing num_active_votes from {} to {}",
    position.num_active_votes,
    args.num_active_votes
  );
  require_eq!(
    position.num_active_votes,
    args.expected_num_active_votes,
    VsrError::NumActiveVotesChanged
  );
  require!(
    args.num_active_votes <= position.num_active_votes,
    VsrError::NumActiveVotesRaised
  );
  position.num_active_votes = args.num_active_votes;

  Ok(())
}
