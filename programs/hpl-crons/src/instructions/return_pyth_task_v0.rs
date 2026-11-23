use anchor_lang::{
  prelude::*,
  system_program::{transfer, Transfer},
};
use tuktuk_program::{
  verify_running_remote_task, RunTaskReturnV0, TaskQueueV0, TaskReturnV0, TaskV0,
  TransactionSourceV0, TriggerV0,
};

use crate::error::ErrorCode;

/// Passthrough: Just returns the tasks passed to it as args.
/// This is useful for remote transactions to schedule themselves.
#[derive(Accounts)]
pub struct ReturnPythTaskV0<'info> {
  pub task_queue: Account<'info, TaskQueueV0>,
  // The handler funds the returned task by transferring into this account, so it must be
  // writable even for direct (non-run_task) invocations built from the IDL.
  #[account(mut, has_one = task_queue)]
  pub task: Account<'info, TaskV0>,
  #[account(mut)]
  pub payer: Signer<'info>,
  pub system_program: Program<'info, System>,
  /// CHECK: address check
  #[account(address = anchor_lang::solana_program::sysvar::instructions::ID)]
  pub sysvar_instructions: UncheckedAccount<'info>,
}

/// The base URL of a pyth chain and the step a task URL names: the value of `i` in a `?i=<step>`
/// query, or 0 when the URL has no query. None when the URL has a query that names no step.
fn pyth_task_url(url: &str) -> Option<(&str, u8)> {
  match url.split_once('?') {
    None => Some((url, 0)),
    Some((base_url, query)) => Some((base_url, query.strip_prefix("i=")?.parse().ok()?)),
  }
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Default)]
pub struct ReturnPythTaskArgsV0 {
  pub index: u8,
  pub free_tasks: u8,
}

pub fn handler(
  ctx: Context<ReturnPythTaskV0>,
  args: ReturnPythTaskArgsV0,
) -> Result<RunTaskReturnV0> {
  // A pyth verification chain hands the next step back to the queue one step at a time, so a
  // single returned task is all this instruction ever needs.
  const MAX_FREE_TASKS: u8 = 1;
  require_gte!(MAX_FREE_TASKS, args.free_tasks, ErrorCode::TooManyFreeTasks);

  let (signer, url) = match &ctx.accounts.task.transaction {
    TransactionSourceV0::CompiledV0(_) => return Err(ErrorCode::InvalidTaskForPyth.into()),
    TransactionSourceV0::RemoteV0 { signer, url } => (signer, url),
  };
  // Only the task tuktuk is running returns the next step of its own chain.
  verify_running_remote_task(
    &ctx.accounts.sysvar_instructions.to_account_info(),
    &ctx.accounts.task.to_account_info(),
    signer,
  )
  .map_err(|_| error!(ErrorCode::InvalidTaskForPyth))?;

  // A full price update is at most nine instructions: close the old encoded VAA, create it,
  // initialize it, four writes of a VAA with 19 guardian signatures, verify it, post the price.
  // The service returns one step per instruction, so nine steps is the maximum today. Twelve
  // leaves room for three more instructions: a chain that reaches the cap fails its task, and the
  // spare steps keep a longer update away from it.
  const MAX_PYTH_STEPS: u8 = 12;
  // Each returned step comes after the running one, so a chain only moves forward and ends.
  let (base_url, current) =
    pyth_task_url(url).ok_or_else(|| error!(ErrorCode::InvalidTaskForPyth))?;
  require_gt!(args.index, current, ErrorCode::InvalidPythStep);
  require_gt!(MAX_PYTH_STEPS, args.index, ErrorCode::InvalidPythStep);

  transfer(
    CpiContext::new(
      ctx.accounts.system_program.to_account_info(),
      Transfer {
        from: ctx.accounts.payer.to_account_info(),
        to: ctx.accounts.task.to_account_info(),
      },
    ),
    args.free_tasks as u64 * ctx.accounts.task_queue.min_crank_reward,
  )?;
  Ok(RunTaskReturnV0 {
    tasks: vec![TaskReturnV0 {
      trigger: TriggerV0::Now {},
      description: format!("verify {}", args.index),
      transaction: TransactionSourceV0::RemoteV0 {
        signer: *signer,
        url: format!("{}?i={}", base_url, args.index),
      },
      crank_reward: None,
      free_tasks: args.free_tasks,
    }],
    accounts: vec![],
  })
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn a_url_without_a_query_is_step_zero() {
    assert_eq!(
      pyth_task_url("https://example.com/pyth"),
      Some(("https://example.com/pyth", 0))
    );
  }

  #[test]
  fn the_i_query_value_is_the_step() {
    assert_eq!(
      pyth_task_url("https://example.com/pyth?i=0"),
      Some(("https://example.com/pyth", 0))
    );
    assert_eq!(
      pyth_task_url("https://example.com/pyth?i=5"),
      Some(("https://example.com/pyth", 5))
    );
  }

  #[test]
  fn a_query_without_a_valid_step_names_none() {
    assert_eq!(pyth_task_url("https://example.com/pyth?i=abc"), None);
    assert_eq!(pyth_task_url("https://example.com/pyth?x=1"), None);
  }
}
