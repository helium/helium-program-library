use anchor_lang::prelude::*;
use tuktuk_program::{
  cron::{
    accounts::CronJobV0,
    cpi::{accounts::RequeueCronTaskV1, requeue_cron_task_v1},
    program::Cron,
    types::RequeueCronTaskArgsV1,
  },
  tuktuk::program::Tuktuk,
  TaskQueueAuthorityV0, TaskQueueV0,
};

use crate::{error::ErrorCode, HELIUM_TASK_QUEUE};

#[derive(Accounts)]
pub struct RequeueEntityClaimCronV0<'info> {
  #[account(mut)]
  pub payer: Signer<'info>,
  #[account(
    seeds = [b"queue_authority"],
    bump,
  )]
  /// CHECK: Via seeds
  pub queue_authority: AccountInfo<'info>,
  #[account(
        seeds = [b"task_queue_authority", task_queue.key().as_ref(), queue_authority.key().as_ref()],
        bump = task_queue_authority.bump_seed,
        seeds::program = tuktuk_program.key(),
    )]
  pub task_queue_authority: Box<Account<'info, TaskQueueAuthorityV0>>,
  pub user_authority: Signer<'info>,
  #[account(
    seeds = [b"entity_cron_authority", user_authority.key().as_ref()],
    bump,
  )]
  /// CHECK: Via seeds
  pub authority: AccountInfo<'info>,
  #[account(
    mut,
    seeds = [b"user_cron_jobs", authority.key().as_ref()],
    bump,
    seeds::program = cron_program.key(),
  )]
  /// CHECK: unused, kept for client compatibility
  pub user_cron_jobs: UncheckedAccount<'info>,
  #[account(
    mut,
    has_one = authority,
    constraint = cron_job.removed_from_queue @ ErrorCode::CronJobNotRemovedFromQueue,
  )]
  pub cron_job: Account<'info, CronJobV0>,
  #[account(mut)]
  /// CHECK: unused, kept for client compatibility
  pub cron_job_name_mapping: AccountInfo<'info>,
  #[account(mut, constraint = task_queue.key() == HELIUM_TASK_QUEUE @ ErrorCode::InvalidTaskQueue)]
  pub task_queue: Box<Account<'info, TaskQueueV0>>,
  /// CHECK: Initialized in CPI
  #[account(mut)]
  pub task: AccountInfo<'info>,
  /// CHECK: Used to write return data
  #[account(
    mut,
    seeds = [b"task_return_account_1", cron_job.key().as_ref()],
    bump,
    seeds::program = cron_program.key()
  )]
  pub task_return_account_1: AccountInfo<'info>,
  /// CHECK: Used to write return data
  #[account(
    mut,
    seeds = [b"task_return_account_2", cron_job.key().as_ref()],
    bump,
    seeds::program = cron_program.key()
  )]
  pub task_return_account_2: AccountInfo<'info>,
  pub system_program: Program<'info, System>,
  pub tuktuk_program: Program<'info, Tuktuk>,
  pub cron_program: Program<'info, Cron>,
  /// CHECK: The task the cron job last recorded. The cron program requires that it holds nothing.
  #[account(address = cron_job.next_schedule_task)]
  pub next_schedule_task: UncheckedAccount<'info>,
}

pub fn handler(ctx: Context<RequeueEntityClaimCronV0>) -> Result<()> {
  requeue_cron_task_v1(
    CpiContext::new_with_signer(
      ctx.accounts.cron_program.to_account_info(),
      RequeueCronTaskV1 {
        payer: ctx.accounts.payer.to_account_info(),
        authority: ctx.accounts.authority.to_account_info(),
        queue_authority: ctx.accounts.queue_authority.to_account_info(),
        task_queue_authority: ctx.accounts.task_queue_authority.to_account_info(),
        cron_job: ctx.accounts.cron_job.to_account_info(),
        task_queue: ctx.accounts.task_queue.to_account_info(),
        task: ctx.accounts.task.to_account_info(),
        task_return_account_1: ctx.accounts.task_return_account_1.to_account_info(),
        task_return_account_2: ctx.accounts.task_return_account_2.to_account_info(),
        system_program: ctx.accounts.system_program.to_account_info(),
        tuktuk_program: ctx.accounts.tuktuk_program.to_account_info(),
        next_schedule_task: ctx.accounts.next_schedule_task.to_account_info(),
      },
      &[
        &[
          b"entity_cron_authority",
          ctx.accounts.user_authority.key().as_ref(),
          &[ctx.bumps.authority],
        ],
        &[b"queue_authority", &[ctx.bumps.queue_authority]],
      ],
    ),
    RequeueCronTaskArgsV1 {
      task_id: ctx
        .accounts
        .task_queue
        .next_available_task_id()
        .ok_or(ErrorCode::TaskQueueFull)?,
    },
  )?;
  Ok(())
}
