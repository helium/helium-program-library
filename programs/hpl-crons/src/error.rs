use anchor_lang::prelude::*;

#[error_code]
pub enum ErrorCode {
  #[msg("Task already exists")]
  TaskAlreadyExists,
  #[msg("Cron job not removed from queue")]
  CronJobNotRemovedFromQueue,
  #[msg("Proposal is not in voting state")]
  NotVoting,
  #[msg("Must claim IOT/MOBILE delegation rewards before enabling automation")]
  UnclaimedIotMobileRewards,
  #[msg("Invalid task for pyth")]
  InvalidTaskForPyth,
  #[msg("Too many accounts to index a compiled transaction")]
  TooManyAccounts,
  #[msg("Free tasks exceeds the maximum for this instruction")]
  TooManyFreeTasks,
  #[msg("Task queue is not the Helium task queue")]
  InvalidTaskQueue,
  #[msg("The rent refund of the task is not an account of the instruction")]
  RentRefundAccountMissing,
  #[msg("The rent refund of the task is not writable")]
  RentRefundAccountNotWritable,
  #[msg("The marker is not relinquished")]
  MarkerNotRelinquished,
  #[msg("Task queue is full")]
  TaskQueueFull,
  #[msg("The relinquish task of the marker is still queued")]
  RelinquishTaskQueued,
  #[msg("The queued relinquish task of the marker is not an account of the instruction")]
  RelinquishTaskAccountMissing,
  #[msg("The signer is neither the position authority nor the epoch tracker authority")]
  Unauthorized,
  #[msg("The bot's task is queued for a later trigger")]
  TaskAlreadyQueued,
  #[msg("The pyth step does not follow the running step or exceeds the step limit")]
  InvalidPythStep,
  #[msg("The proposal is not in the Helium namespace")]
  ProposalNotInNamespace,
  #[msg("The instruction is deprecated")]
  Deprecated,
}
