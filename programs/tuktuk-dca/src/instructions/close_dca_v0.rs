use anchor_lang::prelude::*;
use anchor_spl::{
  associated_token::AssociatedToken,
  token::{Mint, Token, TokenAccount},
};
use shared_utils::try_from;
use tuktuk_program::{
  tuktuk::{
    self,
    cpi::{accounts::DequeueTaskV0, dequeue_task_v0},
    program::Tuktuk,
  },
  TaskQueueAuthorityV0, TaskV0,
};

use crate::{
  dca_seeds, errors::ErrorCode, instructions::lend_v0::verify_dca_task, queue_authority_seeds,
  state::*,
};

#[derive(Accounts)]
pub struct CloseDcaV0<'info> {
  #[account(mut)]
  pub authority: Signer<'info>,
  #[account(
    mut,
    close = rent_refund,
    has_one = authority,
    has_one = next_task,
    has_one = task_queue,
    has_one = rent_refund,
    has_one = input_mint,
    has_one = input_account,
  )]
  pub dca: AccountLoader<'info, DcaV0>,
  pub input_mint: Account<'info, Mint>,
  #[account(
    mut,
    associated_token::mint = input_mint,
    associated_token::authority = dca,
  )]
  pub input_account: Account<'info, TokenAccount>,
  #[account(
    init_if_needed,
    payer = authority,
    associated_token::mint = input_mint,
    associated_token::authority = authority,
  )]
  pub authority_input_account: Account<'info, TokenAccount>,
  /// CHECK: queue authority
  #[account(
    seeds = [b"queue_authority"],
    bump,
  )]
  pub queue_authority: UncheckedAccount<'info>,
  /// CHECK: task queue authority
  #[account(
    seeds = [b"task_queue_authority", task_queue.key().as_ref(), queue_authority.key().as_ref()],
    bump = task_queue_authority.bump_seed,
    seeds::program = tuktuk::ID,
  )]
  pub task_queue_authority: Account<'info, TaskQueueAuthorityV0>,
  /// CHECK: Rent refund destination
  #[account(mut)]
  pub rent_refund: SystemAccount<'info>,
  /// CHECK: task queue account
  #[account(mut)]
  pub task_queue: UncheckedAccount<'info>,
  /// CHECK: The task the DCA recorded, matched by `has_one`. Left unparsed so a DCA whose task
  /// has since been closed, dequeued or reused still closes; it is only dequeued below when the
  /// account still holds one.
  #[account(mut)]
  pub next_task: UncheckedAccount<'info>,
  pub tuktuk_program: Program<'info, Tuktuk>,
  pub token_program: Program<'info, Token>,
  pub system_program: Program<'info, System>,
  pub associated_token_program: Program<'info, AssociatedToken>,
}

/// The largest task account this instruction decodes.
const MAX_TASK_LEN: usize = 2048;

/// The account with the key `rent_refund`: one of `candidates`, or a writable account in
/// `remaining_accounts`.
pub fn rent_refund_account<'info>(
  rent_refund: Pubkey,
  candidates: &[AccountInfo<'info>],
  remaining_accounts: &[AccountInfo<'info>],
) -> Result<AccountInfo<'info>> {
  if let Some(account) = candidates.iter().find(|a| a.key() == rent_refund) {
    return Ok(account.clone());
  }
  let account = remaining_accounts
    .iter()
    .find(|a| a.key() == rent_refund)
    .ok_or(ErrorCode::RentRefundAccountMissing)?;
  require!(account.is_writable, ErrorCode::RentRefundAccountNotWritable);
  Ok(account.clone())
}

pub fn handler<'info>(ctx: Context<'_, '_, '_, 'info, CloseDcaV0<'info>>) -> Result<()> {
  let dca = ctx.accounts.dca.load()?;
  let authority = dca.authority;
  let input_mint = dca.input_mint;
  let output_mint = dca.output_mint;
  let index = dca.index;
  let bump = dca.bump;
  drop(dca);

  // Transfer any remaining tokens back to authority
  let remaining_balance = ctx.accounts.input_account.amount;
  if remaining_balance > 0 {
    anchor_spl::token::transfer(
      CpiContext::new_with_signer(
        ctx.accounts.token_program.to_account_info(),
        anchor_spl::token::Transfer {
          from: ctx.accounts.input_account.to_account_info(),
          to: ctx.accounts.authority_input_account.to_account_info(),
          authority: ctx.accounts.dca.to_account_info(),
        },
        &[dca_seeds!(authority, input_mint, output_mint, index, bump)],
      ),
      remaining_balance,
    )?;
  }

  // Close the input token account
  anchor_spl::token::close_account(CpiContext::new_with_signer(
    ctx.accounts.token_program.to_account_info(),
    anchor_spl::token::CloseAccount {
      account: ctx.accounts.input_account.to_account_info(),
      destination: ctx.accounts.rent_refund.to_account_info(),
      authority: ctx.accounts.dca.to_account_info(),
    },
    &[dca_seeds!(authority, input_mint, output_mint, index, bump)],
  ))?;

  // The task is only dequeued while one is actually there: the account points at the DCA itself
  // when nothing was scheduled, and it is empty once the task has been run, dequeued or closed
  // as stale.
  if ctx.accounts.next_task.key() != ctx.accounts.dca.key()
    && !ctx.accounts.next_task.data_is_empty()
  {
    // A task larger than `MAX_TASK_LEN` is not decoded, so it is not dequeued.
    if ctx.accounts.next_task.data_len() > MAX_TASK_LEN {
      return Ok(());
    }
    let next_task = try_from!(Account<TaskV0>, ctx.accounts.next_task)?;
    // A task id can be reused once the original is gone, so only a task queued for this DCA is
    // dequeued.
    if next_task.queued_at != ctx.accounts.dca.load()?.queued_at {
      return Ok(());
    }
    // The queue has other authorities, so a task at this address is the DCA's own only when it
    // is the DCA service's task for this DCA.
    if verify_dca_task(
      ctx.accounts.dca.key(),
      &*ctx.accounts.dca.load()?,
      &next_task,
    )
    .is_err()
    {
      return Ok(());
    }
    let rent_refund = rent_refund_account(
      next_task.rent_refund,
      &[
        ctx.accounts.authority.to_account_info(),
        ctx.accounts.rent_refund.to_account_info(),
        ctx.accounts.task_queue.to_account_info(),
      ],
      ctx.remaining_accounts,
    )?;
    dequeue_task_v0(CpiContext::new_with_signer(
      ctx.accounts.tuktuk_program.to_account_info(),
      DequeueTaskV0 {
        task_queue: ctx.accounts.task_queue.to_account_info(),
        task: ctx.accounts.next_task.to_account_info(),
        queue_authority: ctx.accounts.queue_authority.to_account_info(),
        rent_refund,
        task_queue_authority: ctx.accounts.task_queue_authority.to_account_info(),
      },
      &[queue_authority_seeds!(ctx.bumps.queue_authority)],
    ))?
  }

  Ok(())
}
