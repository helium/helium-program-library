use anchor_lang::prelude::*;

pub mod check_repay_v1;
pub mod close_dca_v0;
pub mod deprecated;
pub mod initialize_dca_v0;
pub mod lend_v0;
pub mod swap_v0;

pub use check_repay_v1::*;
pub use close_dca_v0::*;
pub use deprecated::*;
pub use initialize_dca_v0::*;
pub use lend_v0::*;
pub use swap_v0::*;

// Re-export nested version
pub use initialize_dca_v0::InitializeDcaNestedV0;

pub const ASSOCIATED_TOKEN_PROGRAM_ID: Pubkey =
  pubkey!("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");

// The program whose accounts are the authority of a DCA that `initialize_dca_nested_v0` creates.
pub const DC_AUTO_TOP_ID: Pubkey = pubkey!("topqqzQZroCyRrgyM5zVq6xkFDVnfF13iixSjajydgU");

// Use localhost when TESTING environment variable is set
pub const TESTING: bool = std::option_env!("TESTING").is_some();

// The only key a DCA's remote transaction is signed by.
pub const DCA_SIGNER: Pubkey = if TESTING {
  pubkey!("AKnL4NNf3DGWZJS6cPknBuEGnVsV4A4m5tgebLHaRSZ9")
} else {
  pubkey!("dcauByvWqZMRAhPr7Qoadag4XqVS75JyR5zsvqWPWJS")
};

// The only url a DCA's remote transaction is fetched from; the stored url is exactly this value.
pub const DCA_URL: &str = if TESTING {
  "http://localhost:8123/dca"
} else {
  #[cfg(feature = "devnet")]
  {
    "https://tuktuk-dca.web.test-helium.com/dca"
  }
  #[cfg(not(feature = "devnet"))]
  {
    "https://tuktuk-dca.web.helium.io/dca"
  }
};

// The url is copied into fixed 128-byte fields (`DcaV0::dca_url`, `AutoTopOffV0::dca_url`).
const _: () = assert!(DCA_URL.len() <= 128);

// 10000 bps is the whole input, so slippage must stay below it for the swap to have a floor.
pub const MAX_SLIPPAGE_BPS_FROM_ORACLE: u16 = 10000;

// Every order is a task run that the task queue pays a crank turner for, so a DCA is bounded in
// how often it runs, how many orders it holds, and how small an order is.
//
// One minute: sized for a DCA of 300-second orders, with a factor of five to spare. A TESTING
// build lets the suites run orders a second apart.
pub const MIN_INTERVAL_SECONDS: u64 = if TESTING { 1 } else { 60 };
// A DCA at the minimum interval ends within 17 hours (1000 x 60 seconds), and a DCA that spans
// a day at 300-second orders needs 288 orders. A full DCA prepays 999 crank rewards: under
// 0.015 SOL, sized for a crank reward of 15,000 lamports.
pub const MAX_NUM_ORDERS: u32 = 1000;
// One base unit: an order of zero moves nothing. Mints differ in decimals and price, so no
// higher floor holds for every mint; MAX_NUM_ORDERS and the prepaid crank rewards bound what a
// DCA of small orders costs the queue.
pub const MIN_SWAP_AMOUNT_PER_ORDER: u64 = 1;

// The only program a DCA swap may run against. `swap_v0` forwards instruction data it does not
// interpret, so the callee is fixed here rather than taken from that data. A TESTING build
// swaps through the token program, which is what the test server's stand-in swap uses.
pub const SWAP_PROGRAM: Pubkey = if TESTING {
  pubkey!("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA")
} else {
  pubkey!("JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4")
};
