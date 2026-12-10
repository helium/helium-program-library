use anchor_lang::prelude::*;
#[cfg(not(feature = "no-entrypoint"))]
use {default_env::default_env, solana_security_txt::security_txt};

// A TESTING build substitutes test values for production ones, so it must never be
// mistaken for a deployable program on any cluster. TESTING on its own can arrive from an
// inherited environment; HELIUM_TEST_BUILD is set only by a build that means to be a test
// build. A deployable program refuses to compile when the two disagree.
#[cfg(all(not(feature = "no-entrypoint"), not(feature = "idl-build"), not(test)))]
const _: () = {
  if option_env!("TESTING").is_some() && option_env!("HELIUM_TEST_BUILD").is_none() {
    panic!(
      "TESTING is set without HELIUM_TEST_BUILD; a deployable program must not use test values. A deliberate test build sets both."
    );
  }
};

pub mod error;
pub mod instructions;

pub use instructions::*;

declare_id!("rorcfdX4h9m9swCKgcypaHJ8NGYVANBpmV9EHn3cYrF");

// Canonical bump for the static ["oracle_signer"] PDA under this program id,
// hardcoded to skip find_program_address grinding on every wrapper call.
pub const ORACLE_SIGNER_BUMP: u8 = 251;
pub const ORACLE_SIGNER_SEED: &[u8] = b"oracle_signer";
pub const ORACLE_SIGNER_SEEDS: &[&[u8]] = &[ORACLE_SIGNER_SEED, &[ORACLE_SIGNER_BUMP]];

pub const TESTING: bool = std::option_env!("TESTING").is_some();

// The only DAO whose key to assets the wrappers accept: the helium-sub-daos DAO of the HNT
// mint. Any DAO can issue a key to asset, so the wrappers pin this one. A TESTING build pins
// the DAO of the fixed test HNT mint in tests/keypairs/hnt-mint-test.json.
pub const HELIUM_DAO: Pubkey = if TESTING {
  pubkey!("9McSqGrJq15e1HTAydwQYhbGb7UvyXiygLDfmowoGgKK")
} else {
  pubkey!("BQ3MCuTT5zVBhNfQ4SjMh3NPVhFy73MPV8rjfq5d1zie")
};

#[cfg(not(feature = "no-entrypoint"))]
security_txt! {
  name: "Rewards Oracle",
  project_url: "http://helium.com",
  contacts: "email:hello@helium.foundation",
  policy: "https://github.com/helium/helium-program-library/tree/master/SECURITY.md",

  // Optional Fields
  preferred_languages: "en",
  source_code: "https://github.com/helium/helium-program-library/tree/master/programs/rewards-oracle",
  source_revision: default_env!("GITHUB_SHA", ""),
  source_release: default_env!("GITHUB_REF_NAME", ""),
  auditors: "Sec3"
}

#[program]
pub mod rewards_oracle {
  use super::*;

  pub fn set_current_rewards_wrapper_v0(
    ctx: Context<SetCurrentRewardsWrapperV0>,
    args: SetCurrentRewardsWrapperArgsV0,
  ) -> Result<()> {
    set_current_rewards_wrapper_v0::handler(ctx, args)
  }

  pub fn set_current_rewards_wrapper_v1(
    ctx: Context<SetCurrentRewardsWrapperV1>,
    args: SetCurrentRewardsWrapperArgsV1,
  ) -> Result<()> {
    set_current_rewards_wrapper_v1::handler(ctx, args)
  }

  pub fn set_current_rewards_wrapper_v2<'info>(
    ctx: Context<'_, '_, 'info, 'info, SetCurrentRewardsWrapperV2<'info>>,
    args: SetCurrentRewardsWrapperArgsV1,
  ) -> Result<()> {
    set_current_rewards_wrapper_v2::handler(ctx, args)
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn oracle_signer_bump_is_canonical() {
    assert_eq!(
      Pubkey::find_program_address(&[ORACLE_SIGNER_SEED], &crate::ID).1,
      ORACLE_SIGNER_BUMP
    );
  }

  // Derives the DAO from its HNT mint and does not restate the constant, so a mistyped address
  // fails here. A TESTING build checks the DAO of the fixed test mint.
  #[test]
  fn helium_dao_is_the_dao_of_the_hnt_mint() {
    const HELIUM_SUB_DAOS_PROGRAM: Pubkey = pubkey!("hdaoVTCqhfHHo75XdAMxBKdUqvq1i5bF23sisBqVgGR");
    let hnt_mint = if TESTING {
      pubkey!("3m2uDehwVrkqa1zYNd5ujgaLSLqn8FAvcBQn5io8zGyV")
    } else {
      pubkey!("hntyVP6YFm1Hg25TN9WGLqM12b8TQmcknKrdu1oxWux")
    };

    assert_eq!(
      HELIUM_DAO,
      Pubkey::find_program_address(&[b"dao", hnt_mint.as_ref()], &HELIUM_SUB_DAOS_PROGRAM).0
    );
  }
}
