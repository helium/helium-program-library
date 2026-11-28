use crate::{
  error::ErrorCode,
  record_relinquish_task, relinquish_trigger_ts,
  task_rent::{queue_authority_can_pay, task_space},
  RelinquishTaskV0, HELIUM_TASK_QUEUE,
};
use anchor_lang::{
  prelude::*,
  system_program::{self, transfer, Transfer},
  InstructionData,
};
use spl_token::solana_program::instruction::Instruction;
use tuktuk_program::{
  compile_transaction,
  tuktuk::{
    cpi::{accounts::QueueTaskV0, queue_task_v0},
    program::Tuktuk,
  },
  types::QueueTaskArgsV0,
  TaskQueueAuthorityV0, TaskQueueV0, TransactionSourceV0, TriggerV0,
};
use voter_stake_registry::state::{PositionV0, VoteMarkerV0};

#[derive(AnchorSerialize, AnchorDeserialize)]
pub struct QueueRelinquishExpiredVoteMarkerArgsV1 {
  pub free_task_id: u16,
  pub trigger_ts: i64,
}

#[derive(Accounts)]
pub struct QueueRelinquishExpiredVoteMarkerV1<'info> {
  #[account(mut)]
  pub payer: Signer<'info>,
  pub voter: Signer<'info>,
  #[account(
    has_one = voter,
  )]
  pub marker: Box<Account<'info, VoteMarkerV0>>,
  #[account(
    constraint = position.mint == marker.mint
  )]
  pub position: Box<Account<'info, PositionV0>>,
  /// CHECK: Via seeds
  #[account(
    mut,
    seeds = [b"queue_authority"],
    bump,
  )]
  pub queue_authority: AccountInfo<'info>,
  #[account(mut, constraint = task_queue.key() == HELIUM_TASK_QUEUE @ ErrorCode::InvalidTaskQueue)]
  pub task_queue: Box<Account<'info, TaskQueueV0>>,
  #[account(
    seeds = [b"task_queue_authority", task_queue.key().as_ref(), queue_authority.key().as_ref()],
    bump = task_queue_authority.bump_seed,
    seeds::program = tuktuk_program.key(),
  )]
  pub task_queue_authority: Box<Account<'info, TaskQueueAuthorityV0>>,
  #[account(mut)]
  /// CHECK: via cpi
  pub task: AccountInfo<'info>,
  pub tuktuk_program: Program<'info, Tuktuk>,
  pub system_program: Program<'info, System>,
  #[account(
    init_if_needed,
    payer = payer,
    space = 8 + 60 + RelinquishTaskV0::INIT_SPACE,
    seeds = [b"relinquish_task", marker.key().as_ref()],
    bump,
  )]
  pub relinquish_task: Box<Account<'info, RelinquishTaskV0>>,
}

pub fn handler(
  ctx: Context<QueueRelinquishExpiredVoteMarkerV1>,
  args: QueueRelinquishExpiredVoteMarkerArgsV1,
) -> Result<()> {
  record_relinquish_task(
    ctx.accounts.relinquish_task.key(),
    &mut ctx.accounts.relinquish_task,
    ctx.accounts.marker.key(),
    ctx.accounts.payer.key(),
    ctx.bumps.relinquish_task,
    &ctx.accounts.task,
    ctx.remaining_accounts,
  )?;

  let (compiled_tx, _) = compile_transaction(
    vec![
      Instruction {
        program_id: voter_stake_registry::ID,
        accounts: voter_stake_registry::accounts::RelinquishExpiredVoteV0 {
          marker: ctx.accounts.marker.key(),
          position: ctx.accounts.position.key(),
          proposal: ctx.accounts.marker.proposal.key(),
          system_program: system_program::ID,
          rent_refund: ctx.accounts.marker.rent_refund.key(),
        }
        .to_account_metas(None)
        .to_vec(),
        data: voter_stake_registry::instruction::RelinquishExpiredVoteV0 {}.data(),
      },
      Instruction {
        program_id: crate::ID,
        accounts: crate::__client_accounts_close_relinquish_task_v0::CloseRelinquishTaskV0 {
          relinquish_task: ctx.accounts.relinquish_task.key(),
          marker: ctx.accounts.marker.key(),
          rent_refund: ctx.accounts.relinquish_task.rent_refund,
          task: ctx.accounts.task.key(),
          task_queue: ctx.accounts.task_queue.key(),
        }
        .to_account_metas(None)
        .to_vec(),
        data: crate::instruction::CloseRelinquishTaskV0.data(),
      },
    ],
    vec![],
  )
  .unwrap();

  // The queue authority pays the task's rent when it can do so and stay rent exempt;
  // otherwise the payer does. This makes voting cheaper for users.
  let mut payer = ctx.accounts.payer.to_account_info();
  let description = "relinquish expired vote marker".to_string();
  let transaction = TransactionSourceV0::CompiledV0(compiled_tx);
  let space = task_space(&transaction, &description);
  if queue_authority_can_pay(
    ctx.accounts.queue_authority.lamports(),
    space,
    &Rent::get()?,
  ) {
    payer = ctx.accounts.queue_authority.to_account_info();
    transfer(
      CpiContext::new_with_signer(
        ctx.accounts.system_program.to_account_info(),
        Transfer {
          from: ctx.accounts.payer.to_account_info(),
          to: ctx.accounts.queue_authority.to_account_info(),
        },
        &[&["queue_authority".as_bytes(), &[ctx.bumps.queue_authority]]],
      ),
      ctx.accounts.task_queue.min_crank_reward,
    )?;
  }
  queue_task_v0(
    CpiContext::new_with_signer(
      ctx.accounts.tuktuk_program.to_account_info(),
      QueueTaskV0 {
        payer,
        queue_authority: ctx.accounts.queue_authority.to_account_info(),
        task_queue: ctx.accounts.task_queue.to_account_info(),
        task_queue_authority: ctx.accounts.task_queue_authority.to_account_info(),
        task: ctx.accounts.task.to_account_info(),
        system_program: ctx.accounts.system_program.to_account_info(),
      },
      &[&["queue_authority".as_bytes(), &[ctx.bumps.queue_authority]]],
    ),
    QueueTaskArgsV0 {
      trigger: TriggerV0::Timestamp(relinquish_trigger_ts(
        Clock::get()?.unix_timestamp,
        args.trigger_ts,
      )),
      transaction,
      crank_reward: None,
      free_tasks: 0,
      id: args.free_task_id,
      description,
    },
  )?;

  Ok(())
}
