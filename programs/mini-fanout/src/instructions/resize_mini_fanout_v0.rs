use anchor_lang::{
  prelude::*,
  system_program::{transfer, Transfer},
  Discriminator,
};

use crate::state::*;

#[derive(Accounts)]
pub struct ResizeMiniFanoutV0<'info> {
  #[account(mut)]
  pub payer: Signer<'info>,
  /// CHECK: Too short to load before the resize. The handler checks the discriminator.
  #[account(mut, owner = crate::ID)]
  pub mini_fanout: UncheckedAccount<'info>,
  pub system_program: Program<'info, System>,
}

/// Grows a fanout created before `next_distribution_at` that has no spare bytes for it. A fanout
/// that already loads is left as it is.
pub fn handler(ctx: Context<ResizeMiniFanoutV0>) -> Result<()> {
  let mini_fanout = ctx.accounts.mini_fanout.to_account_info();
  let loads = || MiniFanoutV0::try_deserialize(&mut &mini_fanout.try_borrow_data()?[..]);
  require!(
    mini_fanout
      .try_borrow_data()?
      .starts_with(MiniFanoutV0::DISCRIMINATOR),
    ErrorCode::AccountDiscriminatorMismatch
  );
  if loads().is_ok() {
    return Ok(());
  }

  let new_size = mini_fanout.data_len() + 8;
  let lamports_diff = Rent::get()?
    .minimum_balance(new_size)
    .saturating_sub(mini_fanout.lamports());
  if lamports_diff > 0 {
    transfer(
      CpiContext::new(
        ctx.accounts.system_program.to_account_info(),
        Transfer {
          from: ctx.accounts.payer.to_account_info(),
          to: mini_fanout.clone(),
        },
      ),
      lamports_diff,
    )?;
  }
  mini_fanout.realloc(new_size, true)?;
  loads()?;

  Ok(())
}
