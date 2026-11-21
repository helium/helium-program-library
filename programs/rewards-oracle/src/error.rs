use anchor_lang::prelude::*;

#[error_code]
pub enum ErrorCode {
  #[msg("The key to asset is not from the Helium DAO")]
  InvalidDao,
}
