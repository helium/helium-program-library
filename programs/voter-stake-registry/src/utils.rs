use anchor_lang::{
  prelude::*,
  system_program::{transfer, Transfer},
};
use shared_utils::{resize_to_fit_pda, IgnoreWriter};

/// Resizes the account to the size of the struct. The registrar pays for the growth only with
/// the lamports above its own rent exempt minimum, and the payer pays for the remainder.
/// Returns the lamports difference of the registrar.
pub fn resize_to_fit_pda_with_fallback<
  'info,
  T: AccountSerialize + AccountDeserialize + Owner + Clone,
>(
  registrar: &AccountInfo<'info>,
  payer: &AccountInfo<'info>,
  system_program: &AccountInfo<'info>,
  account: &Account<'info, T>,
) -> Result<i64> {
  let rent = Rent::get()?;
  let writer = &mut IgnoreWriter { total: 0 };
  account.try_serialize(writer)?;
  // Same size as resize_to_fit_pda
  let lamports_diff = rent
    .minimum_balance(writer.total + 64)
    .saturating_sub(account.to_account_info().lamports());
  let registrar_spare = registrar
    .lamports()
    .saturating_sub(rent.minimum_balance(registrar.data_len()));
  let payer_lamports = lamports_diff.saturating_sub(registrar_spare);
  if payer_lamports > 0 {
    transfer(
      CpiContext::new(
        system_program.clone(),
        Transfer {
          from: payer.clone(),
          to: account.to_account_info(),
        },
      ),
      payer_lamports,
    )?;
  }

  resize_to_fit_pda(registrar, account)
}
