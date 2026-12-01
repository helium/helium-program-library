use anchor_lang::prelude::*;
use anchor_spl::{
  associated_token::AssociatedToken,
  token::{Mint, Token, TokenAccount},
};
use data_credits::{
  cpi::{
    accounts::{BurnCommonV0, BurnWithoutTrackingV0},
    burn_without_tracking_v0,
  },
  program::DataCredits,
  BurnWithoutTrackingArgsV0, DataCreditsV0,
};
use helium_sub_daos::DaoV0;
use tuktuk_program::{
  tuktuk::{
    self,
    cpi::{accounts::DequeueTaskV0, dequeue_task_v0},
    program::Tuktuk,
  },
  TaskQueueAuthorityV0,
};

use crate::{
  auto_top_off_seeds, errors::ErrorCode, queue_authority_seeds, rent_refund_account, state::*,
  task_names,
};

#[derive(Accounts)]
pub struct CloseAutoTopOffV1<'info> {
  #[account(mut)]
  pub authority: Signer<'info>,
  #[account(
    mut,
    close = rent_refund,
    has_one = authority,
    has_one = next_task,
    has_one = next_hnt_task,
    has_one = task_queue,
    has_one = dao,
    has_one = dc_account,
    has_one = dca_mint_account,
    has_one = dca_mint,
    has_one = data_credits,
    has_one = dc_mint,
  )]
  pub auto_top_off: AccountLoader<'info, AutoTopOffV0>,
  /// CHECK: queue authority
  #[account(
    seeds = [b"queue_authority"],
    bump = auto_top_off.load()?.queue_authority_bump,
  )]
  pub queue_authority: UncheckedAccount<'info>,
  /// CHECK: task queue authority
  #[account(
    seeds = [b"task_queue_authority", task_queue.key().as_ref(), queue_authority.key().as_ref()],
    bump = task_queue_authority.bump_seed,
    seeds::program = tuktuk::ID,
  )]
  pub task_queue_authority: Box<Account<'info, TaskQueueAuthorityV0>>,
  #[account(mut)]
  pub rent_refund: SystemAccount<'info>,
  /// CHECK: task queue account
  #[account(mut)]
  pub task_queue: UncheckedAccount<'info>,
  /// CHECK: current task account
  #[account(mut)]
  pub next_task: UncheckedAccount<'info>,
  #[account(has_one = hnt_mint)]
  pub dao: Box<Account<'info, DaoV0>>,
  pub hnt_mint: Box<Account<'info, Mint>>,
  pub dca_mint: Box<Account<'info, Mint>>,
  #[account(
    mut,
    associated_token::mint = hnt_mint,
    associated_token::authority = auto_top_off,
  )]
  pub hnt_account: Box<Account<'info, TokenAccount>>,
  #[account(
    init_if_needed,
    payer = authority,
    associated_token::mint = hnt_mint,
    associated_token::authority = authority,
  )]
  pub authority_hnt_account: Box<Account<'info, TokenAccount>>,
  #[account(mut)]
  pub dc_account: Box<Account<'info, TokenAccount>>,
  #[account(mut)]
  pub dca_mint_account: Box<Account<'info, TokenAccount>>,
  #[account(
    init_if_needed,
    payer = authority,
    associated_token::mint = dca_mint,
    associated_token::authority = authority,
  )]
  pub authority_dca_mint_account: Box<Account<'info, TokenAccount>>,
  /// CHECK: current HNT task account
  #[account(mut)]
  pub next_hnt_task: UncheckedAccount<'info>,
  pub associated_token_program: Program<'info, AssociatedToken>,
  pub token_program: Program<'info, Token>,
  pub tuktuk_program: Program<'info, Tuktuk>,
  pub system_program: Program<'info, System>,
  pub data_credits: Box<Account<'info, DataCreditsV0>>,
  #[account(mut)]
  pub dc_mint: Box<Account<'info, Mint>>,
  pub data_credits_program: Program<'info, DataCredits>,
  /// CHECK: The last DCA the auto top off started, or the default key when it started none.
  /// The handler requires it closed.
  #[account(address = auto_top_off.load()?.dca)]
  pub dca: UncheckedAccount<'info>,
}

/// DC does not transfer, so a DC account's balance is burned before the account closes.
pub fn burn_dc_balance<'info>(
  data_credits_program: AccountInfo<'info>,
  burn_accounts: BurnCommonV0<'info>,
  amount: u64,
  signer_seeds: &[&[&[u8]]],
) -> Result<()> {
  if amount == 0 {
    return Ok(());
  }
  burn_without_tracking_v0(
    CpiContext::new_with_signer(
      data_credits_program,
      BurnWithoutTrackingV0 { burn_accounts },
      signer_seeds,
    ),
    BurnWithoutTrackingArgsV0 { amount },
  )
}

pub fn handler<'info>(ctx: Context<'_, '_, '_, 'info, CloseAutoTopOffV1<'info>>) -> Result<()> {
  // Only this account can close the DCA, so closing it first would strand the DCA's input.
  require!(
    ctx.accounts.dca.key() == Pubkey::default() || ctx.accounts.dca.data_is_empty(),
    ErrorCode::DcaStillOpen
  );
  let auto_top_off = ctx.accounts.auto_top_off.load()?;
  let queue_authority_bump = auto_top_off.queue_authority_bump;
  let remaining_hnt_balance = ctx.accounts.hnt_account.amount;
  let delegated_data_credits = auto_top_off.delegated_data_credits;
  let authority = auto_top_off.authority;
  let bump = auto_top_off.bump;
  let auto_top_off_seeds: &[&[&[u8]]] =
    &[auto_top_off_seeds!(delegated_data_credits, authority, bump)];
  drop(auto_top_off);
  let queue_authority_seeds: &[&[&[u8]]] = &[queue_authority_seeds!(queue_authority_bump)];
  let rent_refund_candidates = [
    ctx.accounts.authority.to_account_info(),
    ctx.accounts.rent_refund.to_account_info(),
    ctx.accounts.task_queue.to_account_info(),
  ];
  if !ctx.accounts.next_task.data_is_empty()
    && ctx.accounts.next_task.key() != ctx.accounts.auto_top_off.key()
    && task_names(&ctx.accounts.next_task, &ctx.accounts.auto_top_off.key())?
  {
    // Dequeue DC topoff task
    let rent_refund = rent_refund_account(
      &ctx.accounts.next_task,
      &rent_refund_candidates,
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
      queue_authority_seeds,
    ))?;
  }
  // Dequeue HNT topoff task
  if !ctx.accounts.next_hnt_task.data_is_empty()
    && ctx.accounts.next_hnt_task.key() != ctx.accounts.auto_top_off.key()
    && task_names(
      &ctx.accounts.next_hnt_task,
      &ctx.accounts.auto_top_off.key(),
    )?
  {
    let rent_refund = rent_refund_account(
      &ctx.accounts.next_hnt_task,
      &rent_refund_candidates,
      ctx.remaining_accounts,
    )?;
    dequeue_task_v0(CpiContext::new_with_signer(
      ctx.accounts.tuktuk_program.to_account_info(),
      DequeueTaskV0 {
        task_queue: ctx.accounts.task_queue.to_account_info(),
        task: ctx.accounts.next_hnt_task.to_account_info(),
        queue_authority: ctx.accounts.queue_authority.to_account_info(),
        rent_refund,
        task_queue_authority: ctx.accounts.task_queue_authority.to_account_info(),
      },
      queue_authority_seeds,
    ))?;
  }

  // Transfer any remaining HNT tokens back to authority
  if remaining_hnt_balance > 0 {
    anchor_spl::token::transfer(
      CpiContext::new_with_signer(
        ctx.accounts.token_program.to_account_info(),
        anchor_spl::token::Transfer {
          from: ctx.accounts.hnt_account.to_account_info(),
          to: ctx.accounts.authority_hnt_account.to_account_info(),
          authority: ctx.accounts.auto_top_off.to_account_info(),
        },
        auto_top_off_seeds,
      ),
      remaining_hnt_balance,
    )?;
  }

  // Transfer any remaining DCA mint tokens back to authority
  let remaining_dca_balance = ctx.accounts.dca_mint_account.amount;
  if remaining_dca_balance > 0 {
    anchor_spl::token::transfer(
      CpiContext::new_with_signer(
        ctx.accounts.token_program.to_account_info(),
        anchor_spl::token::Transfer {
          from: ctx.accounts.dca_mint_account.to_account_info(),
          to: ctx.accounts.authority_dca_mint_account.to_account_info(),
          authority: ctx.accounts.auto_top_off.to_account_info(),
        },
        auto_top_off_seeds,
      ),
      remaining_dca_balance,
    )?;
  }

  // Close the HNT account
  anchor_spl::token::close_account(CpiContext::new_with_signer(
    ctx.accounts.token_program.to_account_info(),
    anchor_spl::token::CloseAccount {
      account: ctx.accounts.hnt_account.to_account_info(),
      destination: ctx.accounts.rent_refund.to_account_info(),
      authority: ctx.accounts.auto_top_off.to_account_info(),
    },
    auto_top_off_seeds,
  ))?;
  burn_dc_balance(
    ctx.accounts.data_credits_program.to_account_info(),
    BurnCommonV0 {
      data_credits: ctx.accounts.data_credits.to_account_info(),
      burner: ctx.accounts.dc_account.to_account_info(),
      owner: ctx.accounts.auto_top_off.to_account_info(),
      dc_mint: ctx.accounts.dc_mint.to_account_info(),
      associated_token_program: ctx.accounts.associated_token_program.to_account_info(),
      token_program: ctx.accounts.token_program.to_account_info(),
      system_program: ctx.accounts.system_program.to_account_info(),
    },
    ctx.accounts.dc_account.amount,
    auto_top_off_seeds,
  )?;
  // Close the DC account
  anchor_spl::token::close_account(CpiContext::new_with_signer(
    ctx.accounts.token_program.to_account_info(),
    anchor_spl::token::CloseAccount {
      account: ctx.accounts.dc_account.to_account_info(),
      destination: ctx.accounts.rent_refund.to_account_info(),
      authority: ctx.accounts.auto_top_off.to_account_info(),
    },
    auto_top_off_seeds,
  ))?;
  // Close the DCA mint account
  anchor_spl::token::close_account(CpiContext::new_with_signer(
    ctx.accounts.token_program.to_account_info(),
    anchor_spl::token::CloseAccount {
      account: ctx.accounts.dca_mint_account.to_account_info(),
      destination: ctx.accounts.rent_refund.to_account_info(),
      authority: ctx.accounts.auto_top_off.to_account_info(),
    },
    auto_top_off_seeds,
  ))?;

  Ok(())
}
