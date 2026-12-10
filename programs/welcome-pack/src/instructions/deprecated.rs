use anchor_lang::prelude::*;

// The accounts of an instruction kept only to fail. Anchor's CPI client needs a lifetime, so the
// struct holds one optional account; old clients pass their own accounts and get Deprecated.
#[derive(Accounts)]
pub struct Deprecated<'info> {
  /// CHECK: Not read.
  pub unused: Option<UncheckedAccount<'info>>,
}
