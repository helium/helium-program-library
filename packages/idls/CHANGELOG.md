# Change Log

## 0.13.0

### Minor Changes

- 5848f74: Update the IDLs for the new instructions, accounts, fields and errors in voter-stake-registry, helium-sub-daos, hpl-crons, mini-fanout, tuktuk-dca and dc-auto-top.
- 982493b: Breaking: callers move to the new V1 instructions: hpl-crons requeue_entity_claim_cron_v1, queue_relinquish_expired_vote_marker_v1, queue_relinquish_expired_proxy_vote_marker_v1 and return_pyth_task_v1; dc-auto-top close_auto_top_off_v1 and close_legacy_auto_top_off_v1; tuktuk-dca check_repay_v1. The V0 instructions, and welcome-pack claim_welcome_pack_v0, stay in the IDL and fail with the new Deprecated error. close_auto_top_off_v1 also takes the top off's dca account, and fails with DcaStillOpen until close_dca_v0 closes it. start_delegation_claim_bot_v1 now accepts only the position owner; admin tools that restart a bot move to start_delegation_claim_bot_v2, which also takes the epoch tracker. Ship these packages only after the program upgrades.

## 0.12.4

### Patch Changes

- [#1386](https://github.com/helium/helium-program-library/pull/1386) [`8a68610`](https://github.com/helium/helium-program-library/commit/8a686103458e6785006ac925863849ccade8d7ef) Thanks [@bryzettler](https://github.com/bryzettler)! - Remove the `backfillEntityClaimWalletV0` instruction and the `CronJobHasClaims` error from the hpl-crons IDL.

## 0.12.3

### Patch Changes

- [#1382](https://github.com/helium/helium-program-library/pull/1382) [`09bb2ff`](https://github.com/helium/helium-program-library/commit/09bb2ff276f4001bee96a9c9e0cf39a0a8f5b0a9) Thanks [@bryzettler](https://github.com/bryzettler)! - Add the `backfillEntityClaimWalletV0` instruction and the `CronJobHasClaims` error to the hpl-crons IDL.

## 0.12.2

### Patch Changes

- [#1363](https://github.com/helium/helium-program-library/pull/1363) [`07e6c4c`](https://github.com/helium/helium-program-library/commit/07e6c4c62a62091d290a3b10437ce4d1bcc5b12f) Thanks [@bryzettler](https://github.com/bryzettler)! - The `lazy_distributor` IDL adds the error `InvalidMerkleTree`.

- [#1364](https://github.com/helium/helium-program-library/pull/1364) [`ccd06d5`](https://github.com/helium/helium-program-library/commit/ccd06d5f39e90e9f1ef6630fe7608d02f57915c1) Thanks [@bryzettler](https://github.com/bryzettler)! - mini-fanout `schedule_task_v0` and `distribute_v0` fail with `InvalidSchedule` when the fanout's schedule does not parse or has no future time. Before, both cases failed with `InvalidDataIncrease`.

## 0.12.1

### Patch Changes

- [#1354](https://github.com/helium/helium-program-library/pull/1354) [`5130be3`](https://github.com/helium/helium-program-library/commit/5130be3537db5c7d75b366eb6b52bbbfd728e297) Thanks [@bryzettler](https://github.com/bryzettler)! - Each task dequeue in `dc_auto_top`, `hpl_crons`, `mini_fanout`, and `tuktuk_dca` now refunds the task's rent to the account the task names as its `rent_refund`. The handler selects that account from the writable accounts of the instruction, then from the remaining accounts, where it must be writable. The account lists of the instructions do not change. Each program has two new errors, `RentRefundAccountMissing` and `RentRefundAccountNotWritable`.

  `@helium/hpl-crons-sdk` adds `taskRentRefund(tuktukProgram, task)`. It reads a task and returns its rent refund as one writable remaining account, or an empty list when the task does not exist.

  The governance hooks and the admin CLI commands that close or restart a task append that account when the instruction does not have it.

## 0.12.0

### Minor Changes

- [#1345](https://github.com/helium/helium-program-library/pull/1345) [`0888cd5`](https://github.com/helium/helium-program-library/commit/0888cd5ccae217e3b4c07e18459cc9f6ef2dbfc0) Thanks [@bryzettler](https://github.com/bryzettler)! - Move from `@coral-xyz/anchor` to `@anchor-lang/core` 0.31.2, the package Anchor now publishes its TypeScript client under. When a transaction lands and then fails, `sendAndConfirm` and `sendAll` now throw a `SendTransactionError` that holds the program logs and the original error message. Errors from `simulate` now also hold the program logs. With `@solana/web3.js` 1.92 or later, 0.31.1 lost them. Preflight failures are unchanged. `sendAndConfirm` and `sendAll` now fetch the blockhash at `commitment` when `preflightCommitment` is not set. SDK functions typed on `Program` reject a `Program` built from `@coral-xyz/anchor`, so consumers must import `Program` from `@anchor-lang/core`. A provider or IDL from either package is accepted. A pnpm or npm override can alias `@coral-xyz/anchor@^0.31` to `npm:@anchor-lang/core@0.31.2`. This override puts third-party SDKs on the same 0.31.2 code. Under npm, or pnpm with `node-linker=hoisted`, the override installs a second copy of the module, and `setProvider` state and `instanceof` checks do not cross between the two package names. Under the default pnpm linker, both names load one copy.

### Patch Changes

- [#1345](https://github.com/helium/helium-program-library/pull/1345) [`b26c94b`](https://github.com/helium/helium-program-library/commit/b26c94b2447cdc03eb0b997e7efcae7ed2891325) Thanks [@bryzettler](https://github.com/bryzettler)! - Derive the data-only tree fee in helium-entity-manager's `issue_data_only_entity_v0` from the Rent sysvar at issue time: `ceil(Rent::get().minimum_balance(new_tree_space) / 2^new_tree_depth)`. The fee was `DataOnlyConfigV0.new_tree_fee_lamports`, fixed at DAO bootstrap under the old rent and changeable by no instruction, so as SIMD-0437 lowers rent it over-collects from onboarding wallets (69,215 stored vs 50,520 derived at mainnet rent in September 2026, about 10x at the last step) and strands the surplus in the tree escrow, whose only outflow is the exact rent reimbursement at tree rotation. The fee is priced at issue-time rent. If rent rises before rotation, the escrow's surplus covers the difference; if it does not, `update_data_only_tree_v0`'s reimbursement fails and issuance stops once the tree fills until the escrow is topped up. `new_tree_fee_lamports` and the `new_tree_fee_lamports` init argument keep their layout and are no longer read.

## 0.11.33

### Patch Changes

- [#1340](https://github.com/helium/helium-program-library/pull/1340) [`6382fde`](https://github.com/helium/helium-program-library/commit/6382fde9a155564851b6096a2bc698759b4c4977) Thanks [@madninja](https://github.com/madninja)! - Add `close_carrier_v0` and `close_incentive_program_v0` to `mobile-entity-manager`, and fix `swap_carrier_stake` to record the escrow it moves the stake to.

  A carrier had no way to release its stake. `revoke_carrier_v0` only sets `approved = false`, and `swap_carrier_stake` is a collateral migration rather than a release: it returns the legacy DNT stake and posts `CARRIER_STAKE_AMOUNT` of HNT in the same instruction, so the collateral posted never falls.

  `close_carrier_v0` transfers the escrow out, closes it, and closes the `CarrierV0`. It is signed by `sub_dao.authority`, matching approve and revoke, while `destination` is constrained to a token account owned by `carrier.update_authority`, so retiring a carrier cannot move its stake anywhere the carrier does not control. `!carrier.approved` is required. Close every `IncentiveEscrowProgramV0` under a carrier before the carrier itself: they are reached through the `CarrierV0` and cannot be closed once it is gone.

  `close_incentive_program_v0` retires an incentive escrow program whose window has passed, signed by `issuing_authority`.

  `swap_carrier_stake` previously left `carrier.escrow` naming the account it had just closed, which put the new stake beyond the reach of any instruction that resolves the escrow through that field. It now records the new escrow.

## 0.11.32

### Patch Changes

- [#1332](https://github.com/helium/helium-program-library/pull/1332) [`d5f9a16`](https://github.com/helium/helium-program-library/commit/d5f9a167e99ee6797c31e0b91359d7993cb06305) Thanks [@madninja](https://github.com/madninja)! - Run a DCA's swap through tuktuk-dca rather than as an instruction `run_task_v0` invokes directly. `run_task_v0` reads the return data slot after each instruction it invokes and, when the program it invoked is the one that set it, requires the bytes to be a `RunTaskReturnV0`; a Jupiter route sets its own eight-byte out-amount, so a route invoked directly fails the run with `BorshIoError` after the swap has already executed. The new `swap_v0` CPIs a callee pinned by address, which makes the swap program a child whose return data `run_task_v0` ignores, leaving `check_repay_v0` as the only return the run makes. Adds the `swap_v0` instruction.

## 0.11.31

### Patch Changes

- [#1328](https://github.com/helium/helium-program-library/pull/1328) [`5c26876`](https://github.com/helium/helium-program-library/commit/5c2687630c4dcd0e926b8aca82b30b3cc4daca80) Thanks [@madninja](https://github.com/madninja)! - Reject trailing instructions re-labelled as signer seeds in lazy-transactions `execute_transaction_v0`. Every caller-supplied signer seed set must derive an address the transaction actually uses, and seeds that do not derive a program address are a typed error rather than a panic. Adds the `InvalidSignerSeeds` and `UnusedSignerSeeds` error codes.

## 0.11.30

### Patch Changes

- [#1323](https://github.com/helium/helium-program-library/pull/1323) [`74910dc`](https://github.com/helium/helium-program-library/commit/74910dcea4a8991b64479fa6c8f8181064b525c5) Thanks [@madninja](https://github.com/madninja)! - Bind the lazy-distributor RemoteV0 reward path to the running task and the signed reward. `set_current_rewards_v1` recomputes the tuktuk verification hash over the running task, its `queued_at`, and `run_task_v0`'s account list and requires it to equal the oracle-signed hash, then requires the signed transaction to carry an instruction ending in this call's `(oracle_index, current_rewards)`. A signature issued for another task, run over other accounts, or paired with a different amount is rejected. Adds the `RemoteTaskHashMismatch` and `RemoteRewardNotSigned` error codes.

## 0.11.29

### Patch Changes

- [#1313](https://github.com/helium/helium-program-library/pull/1313) [`a1f5f05`](https://github.com/helium/helium-program-library/commit/a1f5f0527696d43b2886e053009794047c41a399) Thanks [@madninja](https://github.com/madninja)! - Bind the dc-auto-top HNT refill to the schedule and accounts it was queued for. `AutoTopOffV0` gains `next_task_time` and `next_hnt_task_time`, each leg refuses to run before its recorded time, `top_off_hnt_v0` requires the DCA destination to be the top off's own HNT account, and the DCA swap payer is pinned to the task queue's `dca_swap_payer` custom signer.

- [#1317](https://github.com/helium/helium-program-library/pull/1317) [`02e0531`](https://github.com/helium/helium-program-library/commit/02e0531a8aab694beb31659040c9643e6c3750f0) Thanks [@madninja](https://github.com/madninja)! - Price the DCA repay floor in output minor units. `DcaV0` now records `input_decimals` and `output_decimals` (taken from the two reserved bytes), and `check_repay_v0` scales the oracle price ratio by the mint decimal difference as well as the Pyth exponent difference. `check_repay_v0` also requires that it is running inside the DCA's own tuktuk task. `close_dca_v0` no longer parses the recorded task, so a DCA whose task is gone can still be closed. dc-auto-top gains `close_dca_v0` for the DCAs its HNT refill leg creates, reachable from the new `close-auto-top-off-dca` admin command. Adds the `MissingNextTask` error code to tuktuk-dca and `InvalidDcaAuthority` to dc-auto-top.

- [#1310](https://github.com/helium/helium-program-library/pull/1310) [`4bafa5a`](https://github.com/helium/helium-program-library/commit/4bafa5ac5fcd1b2ae1b15dd1d1abafbba156f69a) Thanks [@madninja](https://github.com/madninja)! - Pin the DCA remote task's signer and url. tuktuk-dca and dc-auto-top now reject a `dca_signer` other than the production DCA signer, a `dca_url` other than the pinned DCA service url, and slippage of a whole 100%. Adds the `InvalidDcaSigner`, `InvalidDcaUrl` and `InvalidSlippage` error codes.

- [#1312](https://github.com/helium/helium-program-library/pull/1312) [`7a111ad`](https://github.com/helium/helium-program-library/commit/7a111adf7db3ec693bfd3af74be6860a44769910) Thanks [@madninja](https://github.com/madninja)! - `EpochTrackerV0` gains a `task_queue` field naming the tuktuk queue allowed to advance its epoch, `queue_end_epoch` requires the passed queue to match it, `init_epoch_tracker` takes the queue, and `update_epoch_tracker` can set it.

- [#1314](https://github.com/helium/helium-program-library/pull/1314) [`d9b66ee`](https://github.com/helium/helium-program-library/commit/d9b66eede68b29e57841152a9634f7c1029e02bb) Thanks [@madninja](https://github.com/madninja)! - Remove the finished migration instructions and their hardcoded authority from helium-sub-daos (`temp_update_sub_dao_epoch_info`, `temp_backfill_dao_recent_proposals`, `temp_claim_buggy_rewards`), helium-entity-manager (`temp_backfill_mobile_info`), lazy-distributor (`temp_update_matching_destination`) and voter-stake-registry (`temp_release_position_v0`). The IDLs for those four programs no longer expose these instructions.

- [#1318](https://github.com/helium/helium-program-library/pull/1318) [`1870f9e`](https://github.com/helium/helium-program-library/commit/1870f9e4f3408e69cd21ee1c05748e1876a16164) Thanks [@madninja](https://github.com/madninja)! - Size the dc-auto-top HNT refill to what it can pay for and finish in one slot, and stop an update from stranding the leg. `top_off_hnt_v0` buys `min(gap, balance / swap amount, ceil(slot seconds / interval))` orders instead of skipping the whole DCA when the balance is short, and prices HNT against the pinned feed constant rather than the stored field, `update_auto_top_off_v0` leaves both task fields on the "nothing scheduled" sentinel after dequeuing, takes `dca_mint` and `dca_mint_account` as an optional pair and refuses a mint change while the account it spends from still holds a balance, and no longer writes `hnt_price_oracle`; `UpdateAutoTopOffArgsV0` drops that field and `TopOffDcV0` drops its `has_one`, since data-credits pins the feed itself.

## 0.11.28

### Patch Changes

- [#1306](https://github.com/helium/helium-program-library/pull/1306) [`60c388a`](https://github.com/helium/helium-program-library/commit/60c388a6754e8018eb184102768772e20fa4fa0a) Thanks [@bryzettler](https://github.com/bryzettler)! - Regenerate the lazy-distributor IDL with the new `InvalidRemoteTask` error variant.

## 0.11.27

### Patch Changes

- [#1299](https://github.com/helium/helium-program-library/pull/1299) [`35e7e30`](https://github.com/helium/helium-program-library/commit/35e7e302596eda528af6d8a327e9bfbb285b789c) Thanks [@bryzettler](https://github.com/bryzettler)! - mini-fanout: `distribute_v0` fails with a new `BelowRentExempt` error when the fanout sits under the current rent minimum, so the task stays queued and resumes once it is topped up, and crank reward math is overflow-checked.

## 0.11.26

### Patch Changes

- [`7c98844`](https://github.com/helium/helium-program-library/commit/7c98844cf1c888e5998d4c947c8927e3c248bd82) Thanks [@bryzettler](https://github.com/bryzettler)! - Sync IDL metadata versions with the mainnet-deployed programs: helium-sub-daos 0.2.48, fanout 0.1.3, mini-fanout 0.1.6.

## 0.11.25

### Patch Changes

- [#1290](https://github.com/helium/helium-program-library/pull/1290) [`4db01cb`](https://github.com/helium/helium-program-library/commit/4db01cb1d32ac3860b1422e2666752c79897403e) Thanks [@madninja](https://github.com/madninja)! - mini-fanout: record `next_pre_task` only when a pre task occupies the second free task slot, and declare `free_tasks` to match the number of tasks a distribution returns. Sum share weights into a `u128`, the width the divisor already uses. Settle what a share member is still owed off the top, the way a fixed payout is settled. Adds a `MissingFreeTask` error.

## 0.11.24

### Patch Changes

- [#1288](https://github.com/helium/helium-program-library/pull/1288) [`5dbcf98`](https://github.com/helium/helium-program-library/commit/5dbcf9859d1cb60daad853655f731d1faa30d0c7) Thanks [@madninja](https://github.com/madninja)! - Fanout: fold a vault arrival into the accumulator at the staked-share count in force when it is folded, and seed a new voucher's watermark from `fanout.total_inflow` rather than the token account balance, so joining does not dilute the vouchers already staked. A fold takes as much of an arrival as the accumulator has room for and leaves the rest pending. `unstake_v0` removes `voucher.shares` from `total_staked_shares` and releases what the closing voucher was owed back to the vouchers that remain. `initialize_fanout_v0` starts the accumulator empty, so a balance already in the vault is the first fold's arrival. Adds `TooManyShares`, `InvalidDestination`, `ZeroStake` and `NoShares`.

## 0.11.23

### Patch Changes

- [#1271](https://github.com/helium/helium-program-library/pull/1271) [`a51205a`](https://github.com/helium/helium-program-library/commit/a51205a1b1c1c6b64386fd26a8ba693d41ada14e) Thanks [@madninja](https://github.com/madninja)! - Seed the dc-auto-top DCA PDA from a per-account `dca_index` instead of a hardcoded `0`, so a DCA that fails to drain and close no longer occupies the slot the next top-off needs. `dca_index` is carved out of `AutoTopOffV0.reserved`, leaving every other field at its existing byte offset.

## 0.11.22

### Patch Changes

- [#1207](https://github.com/helium/helium-program-library/pull/1207) [`79889b1`](https://github.com/helium/helium-program-library/commit/79889b13c1cc3654fa29c02ca5d5a2fc293f0e96) Thanks [@bryzettler](https://github.com/bryzettler)! - Regenerate IDLs for the Pyth pro migration — `data_credits` IDL changes from dropping the Hermes ephemeral price-update path.

## 0.11.21

### Patch Changes

- [#1254](https://github.com/helium/helium-program-library/pull/1254) [`c8ef518`](https://github.com/helium/helium-program-library/commit/c8ef518b4df8af9334808dcf092333be10a868c2) Thanks [@madninja](https://github.com/madninja)! - `helium-sub-daos`, `mini-fanout`, `helium-entity-manager` and `welcome-pack` build their errors
  only where they are raised. An `AnchorError` owns its name and message as `String`s, so passing
  one to `ok_or` allocates on every call rather than only on the ones that fail, and the heap a
  program runs on never gives that memory back.

## 0.11.20

### Patch Changes

- [#1248](https://github.com/helium/helium-program-library/pull/1248) [`a136ccd`](https://github.com/helium/helium-program-library/commit/a136ccd393a5e761883ad02ee8395902f89ac397) Thanks [@madninja](https://github.com/madninja)! - `mini-fanout` stores and queues a pre task only when it is one of two shapes: a remote
  transaction the Helium oracle signs, or a compiled transaction carrying no signer seeds.
  Anything else fails with a new `InvalidPreTask` error.

  `mini-fanout` also reserves a new fanout the space its contents need. The arithmetic covered
  seven of the account's eight pubkeys and undercounted a compiled pre task, so a new fanout
  carrying a pre task is 32 bytes larger than before plus what that pre task takes, and one
  carrying none is 31. Existing accounts are unaffected.

  `welcome-pack` holds a claim approval to a maximum window of 30 days, with a new
  `ClaimApprovalTooLong` error. An approval expiring further out than that is refused at claim
  time; the owner signs a fresh one.

  `hpl-crons` derives a cron job's transaction records under the cron program, which is where
  they live, so `requeue_entity_claim_cron_v0` names the accounts that exist.

## 0.11.19

### Patch Changes

- [#1244](https://github.com/helium/helium-program-library/pull/1244) [`a5ed28a`](https://github.com/helium/helium-program-library/commit/a5ed28a1bc040b31f1173aad00235acc329df3bf) Thanks [@madninja](https://github.com/madninja)! - Queue-returned tasks carry the task queue's minimum crank reward. `hpl-crons`
  gains a `TooManyFreeTasks` error, and `tuktuk-dca` drops `crank_reward` from
  `InitializeDcaArgsV0` and from the `DcaV0` account.

## 0.11.18

### Patch Changes

- [#1235](https://github.com/helium/helium-program-library/pull/1235) [`a20f94e`](https://github.com/helium/helium-program-library/commit/a20f94e41f8f49eefcd7332ddd02b043cfbd56c4) Thanks [@madninja](https://github.com/madninja)! - hpl-crons gains a `TooManyAccounts` error, so the generated IDL changes and the published types
  need a republish.

  `queue_end_epoch` compiles its task transactions with pre-sized buffers rather than
  `tuktuk_program::compile_transaction`, which spends ~8,600 bytes more than the pre-sized path to
  produce the same ~1.2KB transaction: two HashMaps growing from empty by doubling, plus a
  `remaining_accounts` Vec this caller discards. The SBF heap is bump-allocated and never reuses
  freed memory, so every intermediate table stayed resident, and the instruction had already
  exhausted that heap in production once.

  Indices and the privilege counts in a compiled transaction are `u8`. Past 255 accounts they would
  truncate silently and point instructions at the wrong accounts rather than failing, so the new
  error refuses that case instead. The end-epoch set uses 32.

## 0.11.17

### Patch Changes

- [#1215](https://github.com/helium/helium-program-library/pull/1215) [`efb402a`](https://github.com/helium/helium-program-library/commit/efb402a0c58ab014767110777627a0348cd68a0e) Thanks [@bryzettler](https://github.com/bryzettler)! - Republish IDL types with the HIP 149 changes from #1197: `queue_end_epoch` now requires the `hnt_price_oracle` account and `calculate_utility_score_v0` accepts an optional `hnt_price_oracle`

All notable changes to this project will be documented in this file.
See [Conventional Commits](https://conventionalcommits.org) for commit guidelines.

## [0.11.16](https://github.com/helium/helium-program-library/compare/v0.11.15...v0.11.16) (2026-03-31)

**Note:** Version bump only for package @helium/idls

## [0.11.15](https://github.com/helium/helium-program-library/compare/v0.11.14...v0.11.15) (2026-03-27)

**Note:** Version bump only for package @helium/idls

## [0.11.14](https://github.com/helium/helium-program-library/compare/v0.11.13...v0.11.14) (2026-03-24)

**Note:** Version bump only for package @helium/idls

## [0.11.13](https://github.com/helium/helium-program-library/compare/v0.11.12...v0.11.13) (2026-03-19)

**Note:** Version bump only for package @helium/idls

## [0.11.12](https://github.com/helium/helium-program-library/compare/v0.11.11...v0.11.12) (2026-03-17)

**Note:** Version bump only for package @helium/idls

## [0.11.11](https://github.com/helium/helium-program-library/compare/v0.11.10...v0.11.11) (2026-02-11)

**Note:** Version bump only for package @helium/idls

## [0.11.10](https://github.com/helium/helium-program-library/compare/v0.11.9...v0.11.10) (2026-02-04)

**Note:** Version bump only for package @helium/idls

## [0.11.9](https://github.com/helium/helium-program-library/compare/v0.11.8...v0.11.9) (2026-02-03)

**Note:** Version bump only for package @helium/idls

## [0.11.8](https://github.com/helium/helium-program-library/compare/v0.11.7...v0.11.8) (2026-01-30)

**Note:** Version bump only for package @helium/idls

## [0.11.7](https://github.com/helium/helium-program-library/compare/v0.11.6...v0.11.7) (2025-12-16)

**Note:** Version bump only for package @helium/idls

## [0.11.6](https://github.com/helium/helium-program-library/compare/v0.11.5...v0.11.6) (2025-10-27)

**Note:** Version bump only for package @helium/idls

## [0.11.5](https://github.com/helium/helium-program-library/compare/v0.11.4...v0.11.5) (2025-10-13)

**Note:** Version bump only for package @helium/idls

## [0.11.4](https://github.com/helium/helium-program-library/compare/v0.11.3...v0.11.4) (2025-09-22)

**Note:** Version bump only for package @helium/idls

## [0.11.3](https://github.com/helium/helium-program-library/compare/v0.11.2...v0.11.3) (2025-09-18)

**Note:** Version bump only for package @helium/idls

## [0.11.2](https://github.com/helium/helium-program-library/compare/v0.11.1...v0.11.2) (2025-09-18)

**Note:** Version bump only for package @helium/idls

## [0.11.1](https://github.com/helium/helium-program-library/compare/v0.11.0...v0.11.1) (2025-09-18)

**Note:** Version bump only for package @helium/idls

# [0.11.0](https://github.com/helium/helium-program-library/compare/v0.10.35...v0.11.0) (2025-09-17)

**Note:** Version bump only for package @helium/idls

## [0.10.35](https://github.com/helium/helium-program-library/compare/v0.10.34...v0.10.35) (2025-08-19)

**Note:** Version bump only for package @helium/idls

## [0.10.34](https://github.com/helium/helium-program-library/compare/v0.10.33...v0.10.34) (2025-08-05)

**Note:** Version bump only for package @helium/idls

## [0.10.33](https://github.com/helium/helium-program-library/compare/v0.10.32...v0.10.33) (2025-08-01)

**Note:** Version bump only for package @helium/idls

## [0.10.32](https://github.com/helium/helium-program-library/compare/v0.10.31...v0.10.32) (2025-08-01)

**Note:** Version bump only for package @helium/idls

## [0.10.31](https://github.com/helium/helium-program-library/compare/v0.10.30...v0.10.31) (2025-08-01)

**Note:** Version bump only for package @helium/idls

## [0.10.30](https://github.com/helium/helium-program-library/compare/v0.10.29...v0.10.30) (2025-07-16)

**Note:** Version bump only for package @helium/idls

## [0.10.29](https://github.com/helium/helium-program-library/compare/v0.10.28...v0.10.29) (2025-07-15)

**Note:** Version bump only for package @helium/idls

## [0.10.28](https://github.com/helium/helium-program-library/compare/v0.10.27...v0.10.28) (2025-07-11)

**Note:** Version bump only for package @helium/idls

## [0.10.27](https://github.com/helium/helium-program-library/compare/v0.10.26...v0.10.27) (2025-07-09)

**Note:** Version bump only for package @helium/idls

## [0.10.26](https://github.com/helium/helium-program-library/compare/v0.10.25...v0.10.26) (2025-07-07)

**Note:** Version bump only for package @helium/idls

## [0.10.25](https://github.com/helium/helium-program-library/compare/v0.10.24...v0.10.25) (2025-07-02)

**Note:** Version bump only for package @helium/idls

## [0.10.24](https://github.com/helium/helium-program-library/compare/v0.10.23...v0.10.24) (2025-07-02)

**Note:** Version bump only for package @helium/idls

## [0.10.23](https://github.com/helium/helium-program-library/compare/v0.10.22...v0.10.23) (2025-07-02)

**Note:** Version bump only for package @helium/idls

## [0.10.22](https://github.com/helium/helium-program-library/compare/v0.10.21...v0.10.22) (2025-07-01)

**Note:** Version bump only for package @helium/idls

## [0.10.21](https://github.com/helium/helium-program-library/compare/v0.10.20...v0.10.21) (2025-07-01)

**Note:** Version bump only for package @helium/idls

## [0.10.20](https://github.com/helium/helium-program-library/compare/v0.10.19...v0.10.20) (2025-07-01)

**Note:** Version bump only for package @helium/idls

## [0.10.19](https://github.com/helium/helium-program-library/compare/v0.10.17...v0.10.19) (2025-06-26)

**Note:** Version bump only for package @helium/idls

## [0.10.18](https://github.com/helium/helium-program-library/compare/v0.10.14...v0.10.18) (2025-06-12)

**Note:** Version bump only for package @helium/idls

## [0.10.17](https://github.com/helium/helium-program-library/compare/v0.10.16...v0.10.17) (2025-06-10)

**Note:** Version bump only for package @helium/idls

## [0.10.16](https://github.com/helium/helium-program-library/compare/v0.10.15...v0.10.16) (2025-06-04)

**Note:** Version bump only for package @helium/idls

## [0.10.15](https://github.com/helium/helium-program-library/compare/v0.10.14...v0.10.15) (2025-05-27)

**Note:** Version bump only for package @helium/idls

## [0.10.14](https://github.com/helium/helium-program-library/compare/v0.9.34...v0.10.14) (2025-05-20)

## [0.10.2](https://github.com/helium/helium-program-library/compare/v0.10.1...v0.10.2) (2025-03-24)

## [0.10.1](https://github.com/helium/helium-program-library/compare/v0.10.0...v0.10.1) (2025-03-21)

# [0.10.0](https://github.com/helium/helium-program-library/compare/v0.9.31...v0.10.0) (2025-03-20)

**Note:** Version bump only for package @helium/idls

## [0.10.13](https://github.com/helium/helium-program-library/compare/v0.10.12...v0.10.13) (2025-05-12)

**Note:** Version bump only for package @helium/idls

## [0.10.12](https://github.com/helium/helium-program-library/compare/v0.10.11...v0.10.12) (2025-05-05)

**Note:** Version bump only for package @helium/idls

## [0.10.11](https://github.com/helium/helium-program-library/compare/v0.10.10...v0.10.11) (2025-04-30)

**Note:** Version bump only for package @helium/idls

## [0.10.10](https://github.com/helium/helium-program-library/compare/v0.10.9...v0.10.10) (2025-04-30)

**Note:** Version bump only for package @helium/idls

## [0.10.9](https://github.com/helium/helium-program-library/compare/v0.10.8...v0.10.9) (2025-04-30)

**Note:** Version bump only for package @helium/idls

## [0.10.8](https://github.com/helium/helium-program-library/compare/v0.9.34...v0.10.8) (2025-04-29)

## [0.10.2](https://github.com/helium/helium-program-library/compare/v0.10.1...v0.10.2) (2025-03-24)

## [0.10.1](https://github.com/helium/helium-program-library/compare/v0.10.0...v0.10.1) (2025-03-21)

# [0.10.0](https://github.com/helium/helium-program-library/compare/v0.9.31...v0.10.0) (2025-03-20)

**Note:** Version bump only for package @helium/idls

## [0.10.7](https://github.com/helium/helium-program-library/compare/v0.10.6...v0.10.7) (2025-04-22)

**Note:** Version bump only for package @helium/idls

## [0.10.6](https://github.com/helium/helium-program-library/compare/v0.10.5...v0.10.6) (2025-04-08)

**Note:** Version bump only for package @helium/idls

## [0.10.5](https://github.com/helium/helium-program-library/compare/v0.10.4...v0.10.5) (2025-04-07)

**Note:** Version bump only for package @helium/idls

## [0.10.4](https://github.com/helium/helium-program-library/compare/v0.10.3...v0.10.4) (2025-04-07)

**Note:** Version bump only for package @helium/idls

## [0.10.3](https://github.com/helium/helium-program-library/compare/v0.10.2...v0.10.3) (2025-03-25)

**Note:** Version bump only for package @helium/idls

## [0.10.2](https://github.com/helium/helium-program-library/compare/v0.10.1...v0.10.2) (2025-03-24)

**Note:** Version bump only for package @helium/idls

## [0.10.1](https://github.com/helium/helium-program-library/compare/v0.10.0...v0.10.1) (2025-03-21)

**Note:** Version bump only for package @helium/idls

# [0.10.0](https://github.com/helium/helium-program-library/compare/v0.9.30...v0.10.0) (2025-03-20)

**Note:** Version bump only for package @helium/idls

## [0.9.31](https://github.com/helium/helium-program-library/compare/v0.9.30...v0.9.31) (2025-03-13)

**Note:** Version bump only for package @helium/idls

## [0.9.30](https://github.com/helium/helium-program-library/compare/v0.9.29...v0.9.30) (2025-03-06)

**Note:** Version bump only for package @helium/idls

## [0.9.29](https://github.com/helium/helium-program-library/compare/v0.9.28...v0.9.29) (2025-03-05)

**Note:** Version bump only for package @helium/idls

## [0.9.28](https://github.com/helium/helium-program-library/compare/v0.9.27...v0.9.28) (2025-03-05)

**Note:** Version bump only for package @helium/idls

## [0.9.27](https://github.com/helium/helium-program-library/compare/v0.9.26...v0.9.27) (2025-03-04)

**Note:** Version bump only for package @helium/idls

## [0.9.26](https://github.com/helium/helium-program-library/compare/v0.9.25...v0.9.26) (2025-03-03)

**Note:** Version bump only for package @helium/idls

## [0.9.25](https://github.com/helium/helium-program-library/compare/v0.9.23...v0.9.25) (2025-02-28)

**Note:** Version bump only for package @helium/idls

## [0.9.24](https://github.com/helium/helium-program-library/compare/v0.9.23...v0.9.24) (2025-02-26)

**Note:** Version bump only for package @helium/idls

## [0.9.24-alpha.0](https://github.com/helium/helium-program-library/compare/v0.9.23...v0.9.24-alpha.0) (2025-02-03)

**Note:** Version bump only for package @helium/idls

## [0.9.23](https://github.com/helium/helium-program-library/compare/v0.9.22...v0.9.23) (2025-01-31)

**Note:** Version bump only for package @helium/idls

## [0.9.22](https://github.com/helium/helium-program-library/compare/v0.9.21...v0.9.22) (2025-01-30)

**Note:** Version bump only for package @helium/idls

## [0.9.21](https://github.com/helium/helium-program-library/compare/v0.9.20...v0.9.21) (2025-01-30)

**Note:** Version bump only for package @helium/idls

## [0.9.20](https://github.com/helium/helium-program-library/compare/v0.9.19...v0.9.20) (2025-01-30)

**Note:** Version bump only for package @helium/idls

## [0.9.19](https://github.com/helium/helium-program-library/compare/v0.9.16...v0.9.19) (2025-01-07)

**Note:** Version bump only for package @helium/idls

## [0.9.18](https://github.com/helium/helium-program-library/compare/v0.9.12...v0.9.18) (2024-12-10)

**Note:** Version bump only for package @helium/idls

## [0.9.17](https://github.com/helium/helium-program-library/compare/v0.9.12...v0.9.17) (2024-12-10)

**Note:** Version bump only for package @helium/idls

## [0.9.16](https://github.com/helium/helium-program-library/compare/v0.9.15...v0.9.16) (2024-12-09)

**Note:** Version bump only for package @helium/idls

## [0.9.15](https://github.com/helium/helium-program-library/compare/v0.9.14...v0.9.15) (2024-11-20)

**Note:** Version bump only for package @helium/idls

## [0.9.14](https://github.com/helium/helium-program-library/compare/v0.9.12...v0.9.14) (2024-11-20)

**Note:** Version bump only for package @helium/idls

## [0.9.13](https://github.com/helium/helium-program-library/compare/v0.9.12...v0.9.13) (2024-11-18)

**Note:** Version bump only for package @helium/idls

## [0.9.12](https://github.com/helium/helium-program-library/compare/v0.9.2...v0.9.12) (2024-10-29)

**Note:** Version bump only for package @helium/idls

## [0.9.11](https://github.com/helium/helium-program-library/compare/v0.9.2...v0.9.11) (2024-10-29)

**Note:** Version bump only for package @helium/idls

## [0.9.10](https://github.com/helium/helium-program-library/compare/v0.9.8...v0.9.10) (2024-10-28)

**Note:** Version bump only for package @helium/idls

## [0.9.9](https://github.com/helium/helium-program-library/compare/v0.9.2...v0.9.9) (2024-10-28)

**Note:** Version bump only for package @helium/idls

## [0.9.8](https://github.com/helium/helium-program-library/compare/v0.9.7...v0.9.8) (2024-10-23)

**Note:** Version bump only for package @helium/idls

## [0.9.7](https://github.com/helium/helium-program-library/compare/v0.9.5...v0.9.7) (2024-10-04)

**Note:** Version bump only for package @helium/idls

## [0.9.6](https://github.com/helium/helium-program-library/compare/v0.9.2...v0.9.6) (2024-09-16)

**Note:** Version bump only for package @helium/idls

## [0.9.5](https://github.com/helium/helium-program-library/compare/v0.9.2...v0.9.5) (2024-09-10)

**Note:** Version bump only for package @helium/idls

## [0.9.4](https://github.com/helium/helium-program-library/compare/v0.9.0-alpha.9...v0.9.4) (2024-08-09)

**Note:** Version bump only for package @helium/idls

## [0.9.3](https://github.com/helium/helium-program-library/compare/v0.9.0-alpha.9...v0.9.3) (2024-08-09)

**Note:** Version bump only for package @helium/idls

## [0.9.2](https://github.com/helium/helium-program-library/compare/v0.9.1...v0.9.2) (2024-08-01)

**Note:** Version bump only for package @helium/idls

## [0.9.1](https://github.com/helium/helium-program-library/compare/v0.9.0...v0.9.1) (2024-07-30)

**Note:** Version bump only for package @helium/idls

# [0.9.0](https://github.com/helium/helium-program-library/compare/v0.8.8...v0.9.0) (2024-07-30)

# [0.9.0-alpha.9](https://github.com/helium/helium-program-library/compare/v0.9.0-alpha.8...v0.9.0-alpha.9) (2024-07-25)

# [0.9.0-alpha.8](https://github.com/helium/helium-program-library/compare/v0.9.0-alpha.7...v0.9.0-alpha.8) (2024-07-25)

# [0.9.0-alpha.7](https://github.com/helium/helium-program-library/compare/v0.9.0-alpha.6...v0.9.0-alpha.7) (2024-07-24)

# [0.9.0-alpha.1](https://github.com/helium/helium-program-library/compare/v0.9.0-alpha.0...v0.9.0-alpha.1) (2024-07-03)

# [0.9.0-alpha.0](https://github.com/helium/helium-program-library/compare/v0.8.6...v0.9.0-alpha.0) (2024-06-27)

**Note:** Version bump only for package @helium/idls

# [0.9.0-alpha.9](https://github.com/helium/helium-program-library/compare/v0.9.0-alpha.8...v0.9.0-alpha.9) (2024-07-25)

**Note:** Version bump only for package @helium/idls

# [0.9.0-alpha.8](https://github.com/helium/helium-program-library/compare/v0.9.0-alpha.7...v0.9.0-alpha.8) (2024-07-25)

**Note:** Version bump only for package @helium/idls

# [0.9.0-alpha.7](https://github.com/helium/helium-program-library/compare/v0.9.0-alpha.6...v0.9.0-alpha.7) (2024-07-24)

**Note:** Version bump only for package @helium/idls

# [0.9.0-alpha.6](https://github.com/helium/helium-program-library/compare/v0.9.0-alpha.5...v0.9.0-alpha.6) (2024-07-24)

**Note:** Version bump only for package @helium/idls

## [0.8.6](https://github.com/helium/helium-program-library/compare/v0.8.5...v0.8.6) (2024-06-25)

**Note:** Version bump only for package @helium/idls

## [0.8.5](https://github.com/helium/helium-program-library/compare/v0.8.4...v0.8.5) (2024-06-25)

**Note:** Version bump only for package @helium/idls

## [0.8.4](https://github.com/helium/helium-program-library/compare/v0.8.3...v0.8.4) (2024-06-25)

**Note:** Version bump only for package @helium/idls

## [0.8.3](https://github.com/helium/helium-program-library/compare/v0.8.2...v0.8.3) (2024-06-24)

**Note:** Version bump only for package @helium/idls

## [0.8.2](https://github.com/helium/helium-program-library/compare/v0.8.1...v0.8.2) (2024-06-18)

**Note:** Version bump only for package @helium/idls

## [0.8.1](https://github.com/helium/helium-program-library/compare/v0.7.17...v0.8.1) (2024-06-18)

**Note:** Version bump only for package @helium/idls

# [0.8.0](https://github.com/helium/helium-program-library/compare/v0.7.17...v0.8.0) (2024-06-18)

**Note:** Version bump only for package @helium/idls

## [0.7.17](https://github.com/helium/helium-program-library/compare/v0.7.16...v0.7.17) (2024-06-05)

**Note:** Version bump only for package @helium/idls

## [0.7.16](https://github.com/helium/helium-program-library/compare/v0.7.12...v0.7.16) (2024-06-05)

**Note:** Version bump only for package @helium/idls

## [0.7.15](https://github.com/helium/helium-program-library/compare/v0.7.12...v0.7.15) (2024-06-05)

**Note:** Version bump only for package @helium/idls

## [0.7.14](https://github.com/helium/helium-program-library/compare/v0.7.12...v0.7.14) (2024-05-08)

**Note:** Version bump only for package @helium/idls

## [0.7.13](https://github.com/helium/helium-program-library/compare/v0.7.12...v0.7.13) (2024-05-08)

**Note:** Version bump only for package @helium/idls

## [0.7.12](https://github.com/helium/helium-program-library/compare/v0.7.11...v0.7.12) (2024-04-30)

**Note:** Version bump only for package @helium/idls

## [0.7.11](https://github.com/helium/helium-program-library/compare/v0.7.10...v0.7.11) (2024-04-29)

**Note:** Version bump only for package @helium/idls

## [0.7.10](https://github.com/helium/helium-program-library/compare/v0.7.9...v0.7.10) (2024-04-19)

**Note:** Version bump only for package @helium/idls

## [0.7.9](https://github.com/helium/helium-program-library/compare/v0.7.8...v0.7.9) (2024-04-18)

**Note:** Version bump only for package @helium/idls

## [0.7.8](https://github.com/helium/helium-program-library/compare/v0.7.7...v0.7.8) (2024-04-18)

**Note:** Version bump only for package @helium/idls

## [0.7.7](https://github.com/helium/helium-program-library/compare/v0.7.6...v0.7.7) (2024-04-15)

**Note:** Version bump only for package @helium/idls

## [0.7.6](https://github.com/helium/helium-program-library/compare/v0.7.5...v0.7.6) (2024-04-10)

**Note:** Version bump only for package @helium/idls

## [0.7.5](https://github.com/helium/helium-program-library/compare/v0.7.4...v0.7.5) (2024-04-10)

**Note:** Version bump only for package @helium/idls

## [0.7.4](https://github.com/helium/helium-program-library/compare/v0.7.3...v0.7.4) (2024-04-10)

**Note:** Version bump only for package @helium/idls

## [0.7.3](https://github.com/helium/helium-program-library/compare/v0.7.2...v0.7.3) (2024-04-04)

**Note:** Version bump only for package @helium/idls

## [0.7.2](https://github.com/helium/helium-program-library/compare/v0.7.1...v0.7.2) (2024-04-04)

**Note:** Version bump only for package @helium/idls

## [0.7.1](https://github.com/helium/helium-program-library/compare/v0.7.0...v0.7.1) (2024-04-02)

**Note:** Version bump only for package @helium/idls

# [0.7.0](https://github.com/helium/helium-program-library/compare/v0.6.42...v0.7.0) (2024-03-29)

**Note:** Version bump only for package @helium/idls

## [0.6.42](https://github.com/helium/helium-program-library/compare/v0.6.41...v0.6.42) (2024-03-19)

**Note:** Version bump only for package @helium/idls

## [0.6.41](https://github.com/helium/helium-program-library/compare/v0.6.40...v0.6.41) (2024-03-18)

**Note:** Version bump only for package @helium/idls

## [0.6.40](https://github.com/helium/helium-program-library/compare/v0.6.39...v0.6.40) (2024-03-18)

**Note:** Version bump only for package @helium/idls

## [0.6.39](https://github.com/helium/helium-program-library/compare/v0.6.38...v0.6.39) (2024-03-13)

**Note:** Version bump only for package @helium/idls

## [0.6.38](https://github.com/helium/helium-program-library/compare/v0.6.37...v0.6.38) (2024-03-11)

**Note:** Version bump only for package @helium/idls

## [0.6.37](https://github.com/helium/helium-program-library/compare/v0.6.35...v0.6.37) (2024-03-11)

**Note:** Version bump only for package @helium/idls

## [0.6.36](https://github.com/helium/helium-program-library/compare/v0.6.27...v0.6.36) (2024-03-08)

**Note:** Version bump only for package @helium/idls

## [0.6.35](https://github.com/helium/helium-program-library/compare/v0.6.34...v0.6.35) (2024-03-04)

**Note:** Version bump only for package @helium/idls

## [0.6.34](https://github.com/helium/helium-program-library/compare/v0.6.33...v0.6.34) (2024-03-04)

**Note:** Version bump only for package @helium/idls

## [0.6.33](https://github.com/helium/helium-program-library/compare/v0.6.32...v0.6.33) (2024-03-01)

**Note:** Version bump only for package @helium/idls

## [0.6.32](https://github.com/helium/helium-program-library/compare/v0.6.31...v0.6.32) (2024-02-28)

**Note:** Version bump only for package @helium/idls

## [0.6.31](https://github.com/helium/helium-program-library/compare/v0.6.30...v0.6.31) (2024-02-28)

**Note:** Version bump only for package @helium/idls

## [0.6.30](https://github.com/helium/helium-program-library/compare/v0.6.29...v0.6.30) (2024-02-22)

**Note:** Version bump only for package @helium/idls

## [0.6.29](https://github.com/helium/helium-program-library/compare/v0.6.28...v0.6.29) (2024-02-06)

**Note:** Version bump only for package @helium/idls

## [0.6.28](https://github.com/helium/helium-program-library/compare/v0.6.27...v0.6.28) (2024-02-06)

**Note:** Version bump only for package @helium/idls

## [0.6.27](https://github.com/helium/helium-program-library/compare/v0.6.25...v0.6.27) (2024-02-01)

**Note:** Version bump only for package @helium/idls

## [0.6.26](https://github.com/helium/helium-program-library/compare/v0.6.5...v0.6.26) (2024-01-31)

**Note:** Version bump only for package @helium/idls

## [0.6.25](https://github.com/helium/helium-program-library/compare/v0.6.24...v0.6.25) (2024-01-29)

**Note:** Version bump only for package @helium/idls

## [0.6.24](https://github.com/helium/helium-program-library/compare/v0.6.23...v0.6.24) (2024-01-29)

**Note:** Version bump only for package @helium/idls

## [0.6.23](https://github.com/helium/helium-program-library/compare/v0.6.20...v0.6.23) (2024-01-20)

**Note:** Version bump only for package @helium/idls

## [0.6.22](https://github.com/helium/helium-program-library/compare/v0.6.5...v0.6.22) (2024-01-19)

**Note:** Version bump only for package @helium/idls

## [0.6.21](https://github.com/helium/helium-program-library/compare/v0.6.20...v0.6.21) (2024-01-19)

**Note:** Version bump only for package @helium/idls

## [0.6.20](https://github.com/helium/helium-program-library/compare/v0.6.19...v0.6.20) (2024-01-19)

**Note:** Version bump only for package @helium/idls

## [0.6.19](https://github.com/helium/helium-program-library/compare/v0.6.17...v0.6.19) (2024-01-19)

**Note:** Version bump only for package @helium/idls

## [0.6.18](https://github.com/helium/helium-program-library/compare/v0.6.17...v0.6.18) (2024-01-19)

**Note:** Version bump only for package @helium/idls

## [0.6.17](https://github.com/helium/helium-program-library/compare/v0.6.16...v0.6.17) (2024-01-19)

**Note:** Version bump only for package @helium/idls

## [0.6.16](https://github.com/helium/helium-program-library/compare/v0.6.15...v0.6.16) (2024-01-16)

**Note:** Version bump only for package @helium/idls

## [0.6.15](https://github.com/helium/helium-program-library/compare/v0.6.14...v0.6.15) (2024-01-12)

**Note:** Version bump only for package @helium/idls

## [0.6.14](https://github.com/helium/helium-program-library/compare/v0.6.13...v0.6.14) (2024-01-11)

**Note:** Version bump only for package @helium/idls

## [0.6.13](https://github.com/helium/helium-program-library/compare/v0.6.12...v0.6.13) (2024-01-05)

**Note:** Version bump only for package @helium/idls

## [0.6.12](https://github.com/helium/helium-program-library/compare/v0.6.11...v0.6.12) (2024-01-02)

**Note:** Version bump only for package @helium/idls

## [0.6.11](https://github.com/helium/helium-program-library/compare/v0.6.8...v0.6.11) (2023-12-27)

**Note:** Version bump only for package @helium/idls

## [0.6.10](https://github.com/helium/helium-program-library/compare/v0.6.5...v0.6.10) (2023-12-22)

**Note:** Version bump only for package @helium/idls

## [0.6.9](https://github.com/helium/helium-program-library/compare/v0.6.5...v0.6.9) (2023-12-21)

**Note:** Version bump only for package @helium/idls

## [0.6.8](https://github.com/helium/helium-program-library/compare/v0.6.7...v0.6.8) (2023-12-21)

**Note:** Version bump only for package @helium/idls

## [0.6.7](https://github.com/helium/helium-program-library/compare/v0.6.6...v0.6.7) (2023-12-19)

**Note:** Version bump only for package @helium/idls

## [0.6.6](https://github.com/helium/helium-program-library/compare/v0.6.5...v0.6.6) (2023-12-13)

**Note:** Version bump only for package @helium/idls

## [0.6.5](https://github.com/helium/helium-program-library/compare/v0.6.2...v0.6.5) (2023-12-08)

**Note:** Version bump only for package @helium/idls

## [0.6.4](https://github.com/helium/helium-program-library/compare/v0.6.0...v0.6.4) (2023-12-06)

**Note:** Version bump only for package @helium/idls

## [0.6.3](https://github.com/helium/helium-program-library/compare/v0.6.0...v0.6.3) (2023-12-01)

**Note:** Version bump only for package @helium/idls

## [0.6.2](https://github.com/helium/helium-program-library/compare/v0.6.1...v0.6.2) (2023-11-17)

**Note:** Version bump only for package @helium/idls

## [0.6.1](https://github.com/helium/helium-program-library/compare/v0.6.0...v0.6.1) (2023-11-10)

**Note:** Version bump only for package @helium/idls

# [0.6.0](https://github.com/helium/helium-program-library/compare/v0.5.0...v0.6.0) (2023-11-10)

**Note:** Version bump only for package @helium/idls

# [0.5.0](https://github.com/helium/helium-program-library/compare/v0.4.6...v0.5.0) (2023-11-09)

**Note:** Version bump only for package @helium/idls

## [0.4.6](https://github.com/helium/helium-program-library/compare/v0.4.5...v0.4.6) (2023-11-07)

**Note:** Version bump only for package @helium/idls

## [0.4.5](https://github.com/helium/helium-program-library/compare/v0.4.4...v0.4.5) (2023-11-07)

**Note:** Version bump only for package @helium/idls

## [0.4.4](https://github.com/helium/helium-program-library/compare/v0.4.1...v0.4.4) (2023-11-07)

**Note:** Version bump only for package @helium/idls

## [0.4.3](https://github.com/helium/helium-program-library/compare/v0.4.2...v0.4.3) (2023-10-26)

**Note:** Version bump only for package @helium/idls

## [0.4.2](https://github.com/helium/helium-program-library/compare/v0.4.1...v0.4.2) (2023-10-19)

**Note:** Version bump only for package @helium/idls

## [0.4.1](https://github.com/helium/helium-program-library/compare/v0.4.0...v0.4.1) (2023-10-12)

**Note:** Version bump only for package @helium/idls

# [0.4.0](https://github.com/helium/helium-program-library/compare/v0.2.21...v0.4.0) (2023-09-22)

**Note:** Version bump only for package @helium/idls

## [0.3.2](https://github.com/helium/helium-program-library/compare/v0.2.21...v0.3.2) (2023-09-16)

**Note:** Version bump only for package @helium/idls

## [0.3.1](https://github.com/helium/helium-program-library/compare/v0.2.21...v0.3.1) (2023-09-15)

**Note:** Version bump only for package @helium/idls

# [0.3.0](https://github.com/helium/helium-program-library/compare/v0.2.21...v0.3.0) (2023-09-14)

**Note:** Version bump only for package @helium/idls

## [0.2.22](https://github.com/helium/helium-program-library/compare/v0.2.21...v0.2.22) (2023-09-13)

**Note:** Version bump only for package @helium/idls

## [0.2.15](https://github.com/helium/helium-program-library/compare/v0.2.14...v0.2.15) (2023-07-31)

**Note:** Version bump only for package @helium/idls

## [0.2.3](https://github.com/helium/helium-program-library/compare/v0.1.5...v0.2.3) (2023-06-16)

**Note:** Version bump only for package @helium/idls

## [0.2.2](https://github.com/helium/helium-program-library/compare/v0.1.5...v0.2.2) (2023-06-08)

**Note:** Version bump only for package @helium/idls

## [0.2.1](https://github.com/helium/helium-program-library/compare/v0.1.5...v0.2.1) (2023-06-08)

**Note:** Version bump only for package @helium/idls

# [0.2.0](https://github.com/helium/helium-program-library/compare/v0.1.5...v0.2.0) (2023-06-06)

**Note:** Version bump only for package @helium/idls

## [3.10.2](https://github.com/helium/helium-program-library/compare/v3.10.1...v3.10.2) (2022-08-10)

**Note:** Version bump only for package @strata-foundation/spl-utils

# [3.10.0](https://github.com/helium/helium-program-library/compare/v3.9.12...v3.10.0) (2022-08-04)

**Note:** Version bump only for package @strata-foundation/spl-utils

## [3.9.5](https://github.com/helium/helium-program-library/compare/v3.9.4...v3.9.5) (2022-07-26)

**Note:** Version bump only for package @strata-foundation/spl-utils

## [3.9.3](https://github.com/helium/helium-program-library/compare/v3.9.2...v3.9.3) (2022-07-25)

**Note:** Version bump only for package @strata-foundation/spl-utils

# [3.9.0](https://github.com/helium/helium-program-library/compare/v3.8.2...v3.9.0) (2022-07-11)

**Note:** Version bump only for package @strata-foundation/spl-utils

## [3.8.2](https://github.com/helium/helium-program-library/compare/v3.8.1...v3.8.2) (2022-06-19)

**Note:** Version bump only for package @strata-foundation/spl-utils

## [3.8.1](https://github.com/helium/helium-program-library/compare/v3.8.0...v3.8.1) (2022-06-18)

**Note:** Version bump only for package @strata-foundation/spl-utils

# [3.7.0](https://github.com/helium/helium-program-library/compare/v3.5.5...v3.7.0) (2022-06-02)

### Bug Fixes

- **transactions:** remove subscription if available ([#230](https://github.com/helium/helium-program-library/issues/230)) ([e99f05c](https://github.com/helium/helium-program-library/commit/e99f05c02dd1f0176c8303608ea4859c68774cf4))

## [3.6.1](https://github.com/helium/helium-program-library/compare/v3.6.0...v3.6.1) (2022-05-21)

**Note:** Version bump only for package @strata-foundation/spl-utils

## [3.5.7](https://github.com/helium/helium-program-library/compare/v3.5.5...v3.5.7) (2022-05-07)

### Bug Fixes

- **transactions:** remove subscription if available ([#230](https://github.com/helium/helium-program-library/issues/230)) ([e99f05c](https://github.com/helium/helium-program-library/commit/e99f05c02dd1f0176c8303608ea4859c68774cf4))

## [3.5.5](https://github.com/helium/helium-program-library/compare/v3.5.4...v3.5.5) (2022-04-19)

**Note:** Version bump only for package @strata-foundation/spl-utils

## [3.5.4](https://github.com/helium/helium-program-library/compare/v3.5.2...v3.5.4) (2022-04-18)

**Note:** Version bump only for package @strata-foundation/spl-utils

## [3.5.3](https://github.com/helium/helium-program-library/compare/v3.5.2...v3.5.3) (2022-04-18)

**Note:** Version bump only for package @strata-foundation/spl-utils

## [3.4.5](https://github.com/helium/helium-program-library/compare/v3.4.1...v3.4.5) (2022-03-29)

**Note:** Version bump only for package @strata-foundation/spl-utils

## [3.4.3](https://github.com/helium/helium-program-library/compare/v3.4.1...v3.4.3) (2022-03-26)

**Note:** Version bump only for package @strata-foundation/spl-utils

## [3.4.2](https://github.com/helium/helium-program-library/compare/v3.4.1...v3.4.2) (2022-03-26)

**Note:** Version bump only for package @strata-foundation/spl-utils

## [3.4.1](https://github.com/helium/helium-program-library/compare/v3.4.0...v3.4.1) (2022-03-25)

**Note:** Version bump only for package @strata-foundation/spl-utils

# [3.4.0](https://github.com/helium/helium-program-library/compare/v3.3.6...v3.4.0) (2022-03-25)

**Note:** Version bump only for package @strata-foundation/spl-utils

## [3.3.6](https://github.com/helium/helium-program-library/compare/v3.3.4...v3.3.6) (2022-03-16)

**Note:** Version bump only for package @strata-foundation/spl-utils

## [3.3.5](https://github.com/helium/helium-program-library/compare/v3.3.4...v3.3.5) (2022-03-16)

**Note:** Version bump only for package @strata-foundation/spl-utils

## [3.3.4](https://github.com/helium/helium-program-library/compare/v3.3.2...v3.3.4) (2022-03-16)

**Note:** Version bump only for package @strata-foundation/spl-utils

## [3.3.3](https://github.com/helium/helium-program-library/compare/v3.3.2...v3.3.3) (2022-03-16)

**Note:** Version bump only for package @strata-foundation/spl-utils

# [3.3.0](https://github.com/helium/helium-program-library/compare/v3.2.6...v3.3.0) (2022-03-04)

**Note:** Version bump only for package @strata-foundation/spl-utils

## [3.2.6](https://github.com/helium/helium-program-library/compare/v3.0.0...v3.2.6) (2022-03-03)

**Note:** Version bump only for package @strata-foundation/spl-utils

## [3.2.4](https://github.com/helium/helium-program-library/compare/v3.2.4-alpha.5...v3.2.4) (2022-02-12)

**Note:** Version bump only for package @strata-foundation/spl-utils

## [3.2.3](https://github.com/helium/helium-program-library/compare/v3.2.2...v3.2.3) (2022-02-09)

**Note:** Version bump only for package @strata-foundation/spl-utils

## [3.2.2](https://github.com/helium/helium-program-library/compare/v3.2.1...v3.2.2) (2022-02-08)

**Note:** Version bump only for package @strata-foundation/spl-utils

## [3.2.1](https://github.com/helium/helium-program-library/compare/v3.2.0...v3.2.1) (2022-02-08)

**Note:** Version bump only for package @strata-foundation/spl-utils

# [3.2.0](https://github.com/helium/helium-program-library/compare/v3.1.0...v3.2.0) (2022-02-03)

**Note:** Version bump only for package @strata-foundation/spl-utils

# [3.1.0](https://github.com/helium/helium-program-library/compare/v3.0.0...v3.1.0) (2022-01-29)

**Note:** Version bump only for package @strata-foundation/spl-utils

# [3.0.0](https://github.com/helium/helium-program-library/compare/v2.2.0...v3.0.0) (2022-01-26)

**Note:** Version bump only for package @strata-foundation/spl-utils

# [2.2.0](https://github.com/helium/helium-program-library/compare/v2.1.11...v2.2.0) (2022-01-25)

**Note:** Version bump only for package @strata-foundation/spl-utils

## [2.1.7](https://github.com/helium/helium-program-library/compare/v2.1.6...v2.1.7) (2022-01-20)

**Note:** Version bump only for package @strata-foundation/spl-utils

## [2.1.2](https://github.com/helium/helium-program-library/compare/v2.1.1...v2.1.2) (2022-01-17)

**Note:** Version bump only for package @strata-foundation/spl-utils

## [2.1.1](https://github.com/helium/helium-program-library/compare/v2.1.0...v2.1.1) (2022-01-12)

**Note:** Version bump only for package @strata-foundation/spl-utils

# [2.1.0](https://github.com/helium/helium-program-library/compare/v2.0.6...v2.1.0) (2022-01-11)

**Note:** Version bump only for package @strata-foundation/spl-utils

# [2.0.0](https://github.com/helium/helium-program-library/compare/v1.3.2...v2.0.0) (2021-12-24)

**Note:** Version bump only for package @strata-foundation/spl-utils

## [1.3.2](https://github.com/helium/helium-program-library/compare/v0.7.0...v1.3.2) (2021-12-15)

**Note:** Version bump only for package @strata-foundation/spl-utils
