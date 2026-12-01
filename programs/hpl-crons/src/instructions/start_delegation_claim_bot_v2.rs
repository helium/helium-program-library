use anchor_lang::prelude::*;

use super::start_delegation_claim_bot_v1::*;
use crate::{EpochTrackerV0, StartDelegationClaimBotArgsV0};

/// V1's accounts with the epoch tracker after them, so the payer may be the tracker's authority
/// in place of the position authority. The tracker is required, so a rent refund in the
/// remaining accounts is never read as it.
#[derive(Accounts)]
pub struct StartDelegationClaimBotV2<'info> {
  pub common: StartDelegationClaimBotV1<'info>,
  #[account(
    seeds = [b"epoch_tracker", common.dao.key().as_ref()],
    bump = epoch_tracker.bump_seed,
  )]
  pub epoch_tracker: Box<Account<'info, EpochTrackerV0>>,
}

pub fn handler<'info>(
  ctx: Context<'_, '_, '_, 'info, StartDelegationClaimBotV2<'info>>,
  args: StartDelegationClaimBotArgsV0,
) -> Result<()> {
  let admin_signed = ctx.accounts.epoch_tracker.authority == ctx.accounts.common.payer.key();
  start_delegation_claim_bot(
    &mut ctx.accounts.common,
    &ctx.bumps.common,
    ctx.remaining_accounts,
    args,
    admin_signed,
  )
}
