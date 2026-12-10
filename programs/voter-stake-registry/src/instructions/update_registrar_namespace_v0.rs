use crate::state::*;
use anchor_lang::prelude::*;
use shared_utils::resize_to_fit;

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Default)]
pub struct UpdateRegistrarNamespaceArgsV0 {
  pub proposal_namespace: Pubkey,
}

#[derive(Accounts)]
pub struct UpdateRegistrarNamespaceV0<'info> {
  #[account(
    mut,
    has_one = realm_authority,
  )]
  pub registrar: Box<Account<'info, Registrar>>,
  pub realm_authority: Signer<'info>,
  #[account(mut)]
  pub payer: Signer<'info>,
  pub system_program: Program<'info, System>,
}

/// Sets the proposal namespace that the registrar accepts votes on. The default key accepts
/// every namespace.
///
/// Allow-listing a namespace trusts its organization.authority and every proposal_config it can
/// pick or update.
pub fn handler(
  ctx: Context<UpdateRegistrarNamespaceV0>,
  args: UpdateRegistrarNamespaceArgsV0,
) -> Result<()> {
  ctx.accounts.registrar.proposal_namespace = args.proposal_namespace;

  resize_to_fit(
    &ctx.accounts.payer.to_account_info(),
    &ctx.accounts.system_program.to_account_info(),
    &ctx.accounts.registrar,
  )?;

  Ok(())
}
