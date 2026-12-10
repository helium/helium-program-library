use anchor_lang::prelude::*;

#[error_code]
pub enum ErrorCode {
  #[msg("Task not due")]
  TaskNotDue,

  #[msg("Invalid schedule")]
  InvalidSchedule,

  #[msg("Invalid CPI context")]
  InvalidCpiContext,

  #[msg("Arithmetic error")]
  ArithmeticError,

  #[msg("Pyth price not found")]
  PythPriceNotFound,

  #[msg("Remote task signer must be the pinned DCA signer")]
  InvalidDcaSigner,

  #[msg("Remote task url must address the pinned DCA service")]
  InvalidDcaUrl,

  #[msg("DCA destination must be the top off's HNT account")]
  InvalidDcaDestination,

  #[msg("Next task must be a free task the run was given")]
  InvalidFreeTask,

  #[msg("DCA interval seconds is below the tuktuk-dca minimum")]
  InvalidDcaInterval,

  #[msg("DCA mint and DCA mint account must be passed together")]
  IncompleteDcaMintChange,

  #[msg("Changing the DCA mint requires the stored DCA account, holding nothing")]
  DcaMintAccountNotEmpty,

  #[msg("The DCA's authority must be this auto top off")]
  InvalidDcaAuthority,

  #[msg("The rent refund of the task is not an account of the instruction")]
  RentRefundAccountMissing,

  #[msg("The rent refund of the task is not writable")]
  RentRefundAccountNotWritable,

  #[msg("The instruction is deprecated")]
  Deprecated,

  #[msg("The DC account holds a balance; close with close_auto_top_off_v1")]
  DcBalanceRequiresV1,

  #[msg("The auto top off has run a DCA; close with close_auto_top_off_v1")]
  DcaRequiresV1,

  #[msg("The DCA of the auto top off is open; close it with close_dca_v0 first")]
  DcaStillOpen,
}
