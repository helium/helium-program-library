use anchor_lang::prelude::*;
use shared_utils::{ORACLE_SIGNER, ORACLE_URL};
use tuktuk_program::TransactionSourceV0;

use crate::errors::ErrorCode;

// ["fanout", hash(name)]
#[account]
#[derive(Default)]
pub struct MiniFanoutV0 {
  /// The authority that can modify the fanout configuration
  pub owner: Pubkey,
  pub namespace: Pubkey,
  pub mint: Pubkey,
  pub token_account: Pubkey,
  pub task_queue: Pubkey,
  // If next task is set to mini_fanout.key(), it means there's no next task.
  // The reason we do this is because you can't set Pubkey::default() as mutable,
  // which means on `close` you'd need conditional mutability logic, which plays horribly with idls.
  pub next_task: Pubkey,
  pub rent_refund: Pubkey,
  /// Bump seed for PDA derivation
  pub bump: u8,
  pub schedule: String,
  /// Bump seed for queue authority PDA derivation
  pub queue_authority_bump: u8,
  pub shares: Vec<MiniFanoutShareV0>,
  pub seed: Vec<u8>,
  // Set to mini_fanout.key() when there is no next pre task, for the same reason as
  // next_task above. A fanout that queues no pre task holds this value.
  pub next_pre_task: Pubkey,
  pub pre_task: Option<TransactionSourceV0>,
  // The first time the next distribution may run. Zero until the first distribution.
  pub next_distribution_at: i64,
}

/// The oracle route that claims the rewards of the asset a fanout is seeded with: the one URL a
/// pre task of that fanout may fetch. A seed that is not an asset id has no route.
fn oracle_pre_task_url(seed: &[u8]) -> Option<String> {
  let asset = Pubkey::try_from(seed).ok()?;

  Some(format!("{}/v1/tuktuk/asset/{}", ORACLE_URL, asset))
}

/// The one shape a pre task may take: a remote transaction the Helium oracle signs, fetched from
/// the oracle route of the asset the fanout is seeded with. A compiled transaction is refused.
/// Storing one holds it to this rule so the mistake is refused where it is made; queuing holds a
/// remote transaction to it again, which is what covers a pre task already on an account.
pub(crate) fn validate_pre_task(pre_task: &TransactionSourceV0, seed: &[u8]) -> Result<()> {
  match pre_task {
    TransactionSourceV0::RemoteV0 { url, signer } => {
      require_keys_eq!(*signer, ORACLE_SIGNER, ErrorCode::InvalidPreTask);
      require!(
        oracle_pre_task_url(seed).as_ref() == Some(url),
        ErrorCode::InvalidPreTask
      );
    }
    TransactionSourceV0::CompiledV0(_) => return err!(ErrorCode::InvalidPreTask),
  }

  Ok(())
}

impl MiniFanoutV0 {
  /// The pre task to queue this cycle. Every path that queues one reads it through here rather
  /// than off the field, so the rule holds whenever the pre task was stored. A compiled pre task,
  /// or a remote one with another URL or with the oracle URL and another signer, stored before
  /// they were refused reads as no pre task.
  pub fn pre_task_to_queue(&self) -> Result<Option<TransactionSourceV0>> {
    let Some(pre_task) = &self.pre_task else {
      return Ok(None);
    };
    match pre_task {
      TransactionSourceV0::CompiledV0(_) => Ok(None),
      TransactionSourceV0::RemoteV0 { url, signer } => {
        if oracle_pre_task_url(&self.seed).as_ref() != Some(url) {
          return Ok(None);
        }
        if *signer != ORACLE_SIGNER {
          return Ok(None);
        }

        Ok(Some(pre_task.clone()))
      }
    }
  }
}

#[account]
#[derive(Default, Debug, Eq, PartialEq)]
pub struct MiniFanoutShareV0 {
  pub wallet: Pubkey,
  pub delegate: Pubkey,
  pub share: Share,
  // dust is the amount of tokens that are not divisible by the total shares. Taken to 12 additional decimal places, we attempt to add these back in to the mix
  pub total_dust: u64,
  // total owed is the amount we weren't able to transfer due to ATA not existing
  pub total_owed: u64,
}

impl MiniFanoutShareV0 {
  pub fn destination(&self) -> Pubkey {
    if self.delegate == Pubkey::default() {
      self.wallet
    } else {
      self.delegate
    }
  }
}

#[derive(AnchorSerialize, AnchorDeserialize, Debug, Eq, PartialEq, Clone)]
pub enum Share {
  Share { amount: u32 },
  Fixed { amount: u64 },
}

impl Default for Share {
  fn default() -> Self {
    Share::Share { amount: 0 }
  }
}

#[macro_export]
macro_rules! fanout_seeds {
  ($fanout:expr) => {
    &[
      b"mini_fanout",
      $fanout.namespace.as_ref(),
      $fanout.seed.as_slice(),
      &[$fanout.bump],
    ]
  };
}

#[macro_export]
macro_rules! queue_authority_seeds {
  ($fanout:expr) => {
    &[b"queue_authority", &[$fanout.queue_authority_bump]]
  };
}

#[cfg(test)]
mod tests {
  use tuktuk_program::CompiledTransactionV0;

  use super::*;

  // The base58 of the bytes 1..=32 and of 32 sevens, worked out apart from the program.
  const ASSET: &str = "4wBqpZM9xaSheZzJSMawUKKwhdpChKbZ5eu5ky4Vigw";
  const OTHER_ASSET: &str = "US517G5965aydkZ46HS38QLi7UQiSojurfbQfKCELFx";

  fn asset_seed() -> Vec<u8> {
    (1..=32).collect()
  }

  fn remote_at(url: String, signer: Pubkey) -> TransactionSourceV0 {
    TransactionSourceV0::RemoteV0 { url, signer }
  }

  fn remote(signer: Pubkey) -> TransactionSourceV0 {
    remote_at(
      format!("https://hnt-rewards.oracle.helium.io/v1/tuktuk/asset/{ASSET}"),
      signer,
    )
  }

  // Each URL the oracle signs for, or could, that is not the asset route of `asset_seed`.
  fn other_urls() -> Vec<String> {
    vec![
      format!("https://hnt-rewards.oracle.helium.io/v1/tuktuk/asset/{OTHER_ASSET}"),
      format!("https://hnt-rewards.oracle.helium.io/v1/tuktuk/wallet/{ASSET}"),
      format!("https://hnt-rewards.oracle.helium.io/v1/tuktuk/asset/{ASSET}?batchNumber=1"),
      format!("https://hnt-rewards.oracle.helium.io/v1/tuktuk/asset/{ASSET}/"),
      format!("https://example.com/v1/tuktuk/asset/{ASSET}"),
      String::new(),
    ]
  }

  fn compiled(signer_seeds: Vec<Vec<Vec<u8>>>) -> TransactionSourceV0 {
    TransactionSourceV0::CompiledV0(CompiledTransactionV0 {
      signer_seeds,
      ..Default::default()
    })
  }

  #[test]
  fn a_pre_task_is_a_remote_transaction_the_oracle_signs() {
    let seed = asset_seed();
    validate_pre_task(&remote(ORACLE_SIGNER), &seed).expect("the oracle's remote transaction");

    assert!(validate_pre_task(&remote(Pubkey::new_unique()), &seed).is_err());
    assert!(validate_pre_task(&compiled(vec![]), &seed).is_err());
    assert!(
      validate_pre_task(&compiled(vec![vec![b"helium".to_vec(), vec![253]]]), &seed).is_err()
    );
  }

  #[test]
  fn a_pre_task_fetches_the_oracle_route_of_the_asset_the_fanout_is_seeded_with() {
    let seed = asset_seed();
    for url in other_urls() {
      assert!(
        validate_pre_task(&remote_at(url.clone(), ORACLE_SIGNER), &seed).is_err(),
        "{url}"
      );
    }

    // The route of another asset is the right one for the fanout seeded with that asset.
    let other = remote_at(
      format!("https://hnt-rewards.oracle.helium.io/v1/tuktuk/asset/{OTHER_ASSET}"),
      ORACLE_SIGNER,
    );
    validate_pre_task(&other, &[7; 32]).expect("the route of the other asset");

    // A seed that is not an asset id has no route.
    assert!(validate_pre_task(&remote(ORACLE_SIGNER), b"a name").is_err());
    assert!(validate_pre_task(&remote(ORACLE_SIGNER), &[]).is_err());
    assert!(validate_pre_task(&remote(ORACLE_SIGNER), &[&seed[..], &[33]].concat()).is_err());
  }

  #[test]
  fn queuing_holds_a_stored_pre_task_to_the_same_rule() {
    let stored = |pre_task| MiniFanoutV0 {
      pre_task,
      seed: asset_seed(),
      ..Default::default()
    };

    assert!(stored(None)
      .pre_task_to_queue()
      .expect("no pre task")
      .is_none());
    assert!(stored(Some(remote(ORACLE_SIGNER)))
      .pre_task_to_queue()
      .expect("the oracle's remote transaction")
      .is_some());
    // A compiled pre task stored before they were refused reads as no pre task.
    assert!(stored(Some(compiled(vec![])))
      .pre_task_to_queue()
      .expect("a stored compiled transaction")
      .is_none());
    assert!(
      stored(Some(compiled(vec![vec![b"helium".to_vec(), vec![253]]])))
        .pre_task_to_queue()
        .expect("a stored compiled transaction with seeds")
        .is_none()
    );

    // A pre task on the oracle route with another signer reads as no pre task.
    assert!(stored(Some(remote(Pubkey::new_unique())))
      .pre_task_to_queue()
      .expect("a stored remote transaction with another signer")
      .is_none());
  }

  #[test]
  fn queuing_reads_a_stored_remote_pre_task_with_another_url_as_no_pre_task() {
    let stored = |pre_task, seed| MiniFanoutV0 {
      pre_task: Some(pre_task),
      seed,
      ..Default::default()
    };

    for url in other_urls() {
      assert!(
        stored(remote_at(url.clone(), ORACLE_SIGNER), asset_seed())
          .pre_task_to_queue()
          .expect("a stored remote transaction with another url")
          .is_none(),
        "{url}"
      );
    }
    // Stored before the seed was held to an asset id.
    assert!(stored(remote(ORACLE_SIGNER), b"a name".to_vec())
      .pre_task_to_queue()
      .expect("a stored remote transaction on a fanout with no asset")
      .is_none());

    assert!(stored(remote(ORACLE_SIGNER), asset_seed())
      .pre_task_to_queue()
      .expect("the oracle's remote transaction")
      .is_some());
  }
}
