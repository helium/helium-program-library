use anchor_lang::prelude::*;

#[error_code]
pub enum ErrorCode {
  #[msg("Error in arithmetic")]
  ArithmeticError,
  #[msg("Invalid data increase")]
  InvalidDataIncrease,
  #[msg("Rewards not claimed")]
  RewardsNotClaimed,
  #[msg("Invalid schedule")]
  InvalidSchedule,
  #[msg("Invalid shares")]
  InvalidShares,
  #[msg("Task not due yet. Fanout can only distribute once per schedule.")]
  TaskNotDue,
  #[msg("Invalid wallet")]
  InvalidWallet,
  #[msg("Invalid index")]
  InvalidIndex,
  #[msg("Invalid token account owner")]
  InvalidOwner,
  #[msg("Pre task not run")]
  PreTaskNotRun,
  #[msg("Invalid CPI context - must be called via tuktuk for next_task")]
  InvalidCpiContext,
  #[msg("Invalid pre task")]
  InvalidPreTask,
  #[msg("Missing a free task account for a task being returned")]
  MissingFreeTask,
  #[msg("Fanout balance is below the current rent-exempt minimum; top it up")]
  BelowRentExempt,
  #[msg("The rent refund of the task is not an account of the instruction")]
  RentRefundAccountMissing,
  #[msg("The rent refund of the task is not writable")]
  RentRefundAccountNotWritable,
  #[msg("Recipient is not the associated token account of the share destination")]
  InvalidRecipient,
}
