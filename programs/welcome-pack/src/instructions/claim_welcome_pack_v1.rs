use account_compression_cpi::{account_compression::program::SplAccountCompression, Noop};
use anchor_lang::{
  prelude::*,
  solana_program::{instruction::Instruction, program::invoke_signed},
  system_program::{transfer, Transfer},
};
use anchor_spl::{
  associated_token::AssociatedToken,
  token::{Mint, Token},
};
use brine_ed25519::sig_verify;
use bubblegum_cpi::{bubblegum::program::Bubblegum, get_asset_id};
use lazy_distributor::{
  cpi::{accounts::UpdateCompressionDestinationV0, update_compression_destination_v0},
  program::LazyDistributor,
  RecipientV0, UpdateCompressionDestinationArgsV0,
};
use mini_fanout::{
  cpi::{
    accounts::{InitializeMiniFanoutV0, ScheduleTaskV0},
    initialize_mini_fanout_v0, schedule_task_v0,
  },
  program::MiniFanout,
  InitializeMiniFanoutArgsV0, MiniFanoutShareArgV0, MiniFanoutV0, ScheduleTaskArgsV0,
};
use shared_utils::{ORACLE_SIGNER, ORACLE_URL};
use tuktuk_program::{tuktuk::program::Tuktuk, TransactionSourceV0};

use crate::{error::ErrorCode, welcome_pack_seeds, WelcomePackV0, ATA_SIZE, FANOUT_FUNDING_AMOUNT};

/// How much of an approval's window may still be ahead of it when it is claimed, so no approval
/// is ever live for longer than this. Measured from the claim rather than from the signature,
/// which carries no issuance time. The client offers a shorter window; this is the bound every
/// approval is held to whatever offered it.
const MAX_CLAIM_APPROVAL_SECONDS: i64 = 30 * 24 * 60 * 60;

/// An approval is claimable while its expiry is ahead of now and no further ahead than the
/// window allows.
fn check_approval_window(expiration_timestamp: i64, now: i64) -> Result<()> {
  require_gt!(expiration_timestamp, now, ErrorCode::ClaimApprovalExpired);
  // The end of the window has to be representable, so a clock leaving no room for one refuses.
  let latest = now
    .checked_add(MAX_CLAIM_APPROVAL_SECONDS)
    .ok_or_else(|| error!(ErrorCode::ClaimApprovalTooLong))?;
  require_gte!(
    latest,
    expiration_timestamp,
    ErrorCode::ClaimApprovalTooLong
  );

  Ok(())
}

/// The message a pack's owner signs to approve one claim of `welcome_pack`, made under the
/// `claim_approver` key, until `expiration_timestamp`. Pubkeys are base58.
fn claim_approval_message(
  welcome_pack: &Pubkey,
  unique_id: u32,
  claim_approver: &Pubkey,
  expiration_timestamp: i64,
) -> String {
  format!(
    "Approve welcome pack {} invite {} for key {} expiring {}",
    welcome_pack, unique_id, claim_approver, expiration_timestamp
  )
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct ClaimWelcomePackArgsV1 {
  pub data_hash: [u8; 32],
  pub creator_hash: [u8; 32],
  pub root: [u8; 32],
  pub index: u32,
  pub approval_expiration_timestamp: i64,
  pub claim_signature: [u8; 64],
  pub task_id: u16,
  pub pre_task_id: u16,
}

#[derive(Accounts)]
#[instruction(args: ClaimWelcomePackArgsV1)]
pub struct ClaimWelcomePackV1<'info> {
  #[account(mut)]
  pub claimer: Signer<'info>,
  /// The claim key that the owner's approval names.
  pub claim_approver: Signer<'info>,
  /// CHECK: Rent refund
  #[account(
    mut,
    // If rent_refund is Pubkey::default, that indicates we want to send the asset to the claimer
    // otherwise send to the rent_refund
    constraint = (welcome_pack.rent_refund != Pubkey::default() && rent_refund.key() == welcome_pack.rent_refund) || (welcome_pack.rent_refund == Pubkey::default() && rent_refund.key() == claimer.key()) @ ErrorCode::InvalidRentRefund
  )]
  pub rent_refund: AccountInfo<'info>,
  /// CHECK: by constraint
  #[account(
    // If asset_return_address is Pubkey::default, that indicates we want to send the asset to the claimer
    // otherwise send to the asset_return_address
    constraint =  (welcome_pack.asset_return_address != Pubkey::default() && asset_return_address.key() == welcome_pack.asset_return_address) || (welcome_pack.asset_return_address == Pubkey::default() && asset_return_address.key() == claimer.key()) @ ErrorCode::InvalidAssetReturnAddress
  )]
  pub asset_return_address: AccountInfo<'info>,
  /// CHECK: Just needed for setting the ownwer of the mini fanout
  pub owner: AccountInfo<'info>,
  #[account(
    mut,
    has_one = owner,
    has_one = rewards_mint,
    constraint = recipient.lazy_distributor == welcome_pack.lazy_distributor
  )]
  pub welcome_pack: Box<Account<'info, WelcomePackV0>>,
  pub rewards_mint: Account<'info, Mint>,
  #[account(
    mut,
    constraint = recipient.asset == get_asset_id(&merkle_tree.key(), args.index as u64) @ ErrorCode::InvalidAsset
  )]
  pub recipient: Box<Account<'info, RecipientV0>>,
  /// CHECK: This should either be the fanout wallet or the address if single recipient.
  #[account(mut)]
  pub rewards_recipient: AccountInfo<'info>,
  /// CHECK: Needed if initializing a fanout
  #[account(mut)]
  pub token_account: AccountInfo<'info>,
  /// CHECK: Just needed for CPI into mini fanout program
  pub queue_authority: AccountInfo<'info>,
  /// CHECK: Just needed for CPI into mini fanout program
  #[account(mut)]
  pub task_queue: AccountInfo<'info>,
  /// CHECK: Just needed for CPI into mini fanout program
  pub task_queue_authority: AccountInfo<'info>,
  /// CHECK: Used in CPI into mini fanout program
  #[account(mut)]
  pub task: AccountInfo<'info>,
  /// CHECK: Used in CPI into mini fanout program
  #[account(mut)]
  pub pre_task: AccountInfo<'info>,
  /// CHECK: Checked by cpi
  pub tree_authority: AccountInfo<'info>,
  /// CHECK: Checked by cpi
  #[account(mut)]
  pub merkle_tree: AccountInfo<'info>,
  pub log_wrapper: Program<'info, Noop>,
  pub compression_program: Program<'info, SplAccountCompression>,
  pub system_program: Program<'info, System>,
  pub mini_fanout_program: Program<'info, MiniFanout>,
  pub associated_token_program: Program<'info, AssociatedToken>,
  pub token_program: Program<'info, Token>,
  pub bubblegum_program: Program<'info, Bubblegum>,
  pub tuktuk_program: Program<'info, Tuktuk>,
  pub lazy_distributor_program: Program<'info, LazyDistributor>,
}

pub fn handler<'info>(
  ctx: Context<'_, '_, '_, 'info, ClaimWelcomePackV1<'info>>,
  args: ClaimWelcomePackArgsV1,
) -> Result<()> {
  check_approval_window(
    args.approval_expiration_timestamp,
    Clock::get()?.unix_timestamp,
  )?;
  let msg = claim_approval_message(
    &ctx.accounts.welcome_pack.key(),
    ctx.accounts.welcome_pack.unique_id,
    &ctx.accounts.claim_approver.key(),
    args.approval_expiration_timestamp,
  );
  sig_verify(
    &ctx.accounts.welcome_pack.owner.key().to_bytes(),
    &args.claim_signature,
    msg.as_bytes(),
  )
  .map_err(|e| {
    msg!("Invalid claim approval signature: {:?}", e);
    error!(ErrorCode::InvalidClaimApprovalSignature)
  })?;

  let welcome_pack = &mut ctx.accounts.welcome_pack;
  let asset_id = get_asset_id(&ctx.accounts.merkle_tree.key(), args.index as u64);
  require_keys_eq!(asset_id, welcome_pack.asset, ErrorCode::InvalidAsset);
  let mapped_shares: Vec<MiniFanoutShareArgV0> = welcome_pack
    .rewards_split
    .iter()
    .map(|f| MiniFanoutShareArgV0 {
      wallet: if f.wallet == Pubkey::default() {
        ctx.accounts.claimer.key()
      } else {
        f.wallet
      },
      share: f.share.clone(),
    })
    .collect();

  let fanout_args = InitializeMiniFanoutArgsV0 {
    seed: asset_id.to_bytes().to_vec(),
    schedule: welcome_pack.rewards_schedule.clone(),
    shares: mapped_shares.clone(),
    pre_task: Some(TransactionSourceV0::RemoteV0 {
      url: format!("{}/v1/tuktuk/asset/{}", ORACLE_URL, asset_id,),
      signer: ORACLE_SIGNER,
    }),
  };
  let rent = Rent::get()?;
  let fanout_cost = rent.minimum_balance(MiniFanoutV0::size(&fanout_args))
    + rent.minimum_balance(ATA_SIZE)
    + FANOUT_FUNDING_AMOUNT;

  let needs_fanout = welcome_pack.rewards_split.len() > 1;

  let mut ld_destination = mapped_shares[0].wallet;
  if needs_fanout {
    ld_destination = ctx.accounts.rewards_recipient.key();
  }
  require_eq!(
    ctx.accounts.rewards_recipient.key(),
    ld_destination,
    ErrorCode::InvalidRewardsRecipient
  );
  update_compression_destination_v0(
    CpiContext::new_with_signer(
      ctx.accounts.lazy_distributor_program.to_account_info(),
      UpdateCompressionDestinationV0 {
        owner: welcome_pack.to_account_info().clone(),
        destination: ctx.accounts.rewards_recipient.to_account_info(),
        merkle_tree: ctx.accounts.merkle_tree.clone(),
        compression_program: ctx.accounts.compression_program.to_account_info(),
        recipient: ctx.accounts.recipient.to_account_info(),
      },
      &[welcome_pack_seeds!(welcome_pack)],
    )
    .with_remaining_accounts(ctx.remaining_accounts.to_vec()),
    UpdateCompressionDestinationArgsV0 {
      data_hash: args.data_hash,
      creator_hash: args.creator_hash,
      root: args.root,
      index: args.index,
    },
  )?;

  let remaining_accounts = ctx.remaining_accounts.to_vec();
  let transfer_accounts = bubblegum_cpi::bubblegum::cpi::accounts::Transfer {
    tree_authority: ctx.accounts.tree_authority.clone(),
    leaf_owner: welcome_pack.to_account_info(),
    leaf_delegate: welcome_pack.to_account_info(),
    new_leaf_owner: ctx.accounts.asset_return_address.to_account_info(),
    merkle_tree: ctx.accounts.merkle_tree.clone(),
    log_wrapper: ctx.accounts.log_wrapper.to_account_info(),
    compression_program: ctx.accounts.compression_program.to_account_info(),
    system_program: ctx.accounts.system_program.to_account_info(),
  };
  // Transfer the asset back
  let mut account_metas = transfer_accounts.to_account_metas(None);
  account_metas.extend(remaining_accounts.iter().map(|acc| AccountMeta {
    pubkey: acc.key(),
    is_signer: false,
    is_writable: false,
  }));
  account_metas[1].is_signer = true;

  // Serialize instruction data: discriminator + args
  let mut data = vec![163, 52, 200, 231, 140, 3, 69, 186];
  data.extend_from_slice(&args.root);
  data.extend_from_slice(&args.data_hash);
  data.extend_from_slice(&args.creator_hash);
  data.extend_from_slice(&(args.index as u64).to_le_bytes());
  data.extend_from_slice(&args.index.to_le_bytes());

  invoke_signed(
    &Instruction {
      program_id: ctx.accounts.bubblegum_program.key(),
      accounts: account_metas,
      data,
    },
    &[transfer_accounts.to_account_infos(), remaining_accounts].concat(),
    &[welcome_pack_seeds!(welcome_pack)],
  )?;

  // Refund excess rent only after update_compression_destination_v0 and the
  // bubblegum transfer. The runtime syncs only a CPI's own accounts back before
  // the call, so a welcome_pack debit paired with a credit to a rent_refund
  // that the CPI does not pass leaves the caller unbalanced and fails with
  // UnbalancedInstruction.
  let rent_refunded_amount = welcome_pack
    .get_lamports()
    .saturating_sub(if needs_fanout { fanout_cost } else { 0 })
    .saturating_sub(welcome_pack.sol_amount);
  if rent_refunded_amount > 0 {
    welcome_pack.sub_lamports(rent_refunded_amount)?;
    ctx
      .accounts
      .rent_refund
      .add_lamports(rent_refunded_amount)?;
  }

  welcome_pack.close(ctx.accounts.claimer.to_account_info())?;

  if needs_fanout {
    // Create a fanout
    initialize_mini_fanout_v0(
      CpiContext::new_with_signer(
        ctx.accounts.mini_fanout_program.to_account_info(),
        InitializeMiniFanoutV0 {
          payer: ctx.accounts.claimer.to_account_info(),
          namespace: welcome_pack.to_account_info().clone(),
          owner: ctx.accounts.owner.to_account_info(),
          mini_fanout: ctx.accounts.rewards_recipient.to_account_info(),
          task_queue: ctx.accounts.task_queue.to_account_info(),
          rent_refund: ctx.accounts.rent_refund.to_account_info(),
          mint: ctx.accounts.rewards_mint.to_account_info(),
          token_account: ctx.accounts.token_account.to_account_info(),
          queue_authority: ctx.accounts.queue_authority.to_account_info(),
          system_program: ctx.accounts.system_program.to_account_info(),
          associated_token_program: ctx.accounts.associated_token_program.to_account_info(),
          token_program: ctx.accounts.token_program.to_account_info(),
        },
        &[welcome_pack_seeds!(welcome_pack)],
      ),
      fanout_args,
    )?;

    // Schedule the task
    schedule_task_v0(
      CpiContext::new(
        ctx.accounts.mini_fanout_program.to_account_info(),
        ScheduleTaskV0 {
          payer: ctx.accounts.claimer.to_account_info(),
          mini_fanout: ctx.accounts.rewards_recipient.to_account_info(),
          next_task: ctx.accounts.rewards_recipient.to_account_info(),
          queue_authority: ctx.accounts.queue_authority.to_account_info(),
          task_queue_authority: ctx.accounts.task_queue_authority.to_account_info(),
          task_queue: ctx.accounts.task_queue.to_account_info(),
          task: ctx.accounts.task.to_account_info(),
          next_pre_task: ctx.accounts.rewards_recipient.to_account_info(),
          pre_task: ctx.accounts.pre_task.to_account_info(),
          tuktuk_program: ctx.accounts.tuktuk_program.to_account_info(),
          system_program: ctx.accounts.system_program.to_account_info(),
        },
      ),
      ScheduleTaskArgsV0 {
        task_id: args.task_id,
        pre_task_id: args.pre_task_id,
      },
    )?;

    // Fund the fanout so it can schedule tasks
    transfer(
      CpiContext::new(
        ctx.accounts.system_program.to_account_info(),
        Transfer {
          from: ctx.accounts.claimer.to_account_info(),
          to: ctx.accounts.rewards_recipient.to_account_info(),
        },
      ),
      FANOUT_FUNDING_AMOUNT.saturating_sub(ctx.accounts.task.lamports()),
    )?;
  }

  Ok(())
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn an_approval_is_claimable_inside_its_window_only() {
    let now = 1_800_000_000;

    check_approval_window(now + 1, now).expect("a second of window left");
    check_approval_window(now + MAX_CLAIM_APPROVAL_SECONDS, now).expect("the whole window");

    // Expired, and expiring exactly now, which is no window at all.
    assert!(check_approval_window(now, now).is_err());
    assert!(check_approval_window(now - 1, now).is_err());
    // Further ahead than the window reaches.
    assert!(check_approval_window(now + MAX_CLAIM_APPROVAL_SECONDS + 1, now).is_err());
    // A clock near the end of time still refuses rather than wrapping into acceptance.
    assert!(check_approval_window(i64::MAX, i64::MAX - 1).is_err());
  }

  #[test]
  fn the_approval_message_names_the_pack_and_the_claim_key() {
    let welcome_pack = Pubkey::new_from_array([1; 32]);
    let claim_approver = Pubkey::new_from_array([2; 32]);

    assert_eq!(
      claim_approval_message(&welcome_pack, 7, &claim_approver, 1_800_000_000).as_bytes(),
      "Approve welcome pack 4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi invite 7 for key \
       8qbHbw2BbbTHBW1sbeqakYXVKRQM8Ne7pLK7m6CVfeR expiring 1800000000"
        .as_bytes()
    );
  }
}
