# Change Log

## 0.14.0

### Minor Changes

- 5383b18: Add scripts that set the registrar proposal namespace (proposed through Squads v3 or v4), detect the vote marker namespace, detect veHNT drift and repair a stuck sub-DAO, and extend the welcome pack claim lookup table. Update the hpl-crons, tuktuk-dca and dc-auto-top scripts for the new program interfaces.

### Patch Changes

- 982493b: Breaking: callers move to the new V1 instructions: hpl-crons requeue_entity_claim_cron_v1, queue_relinquish_expired_vote_marker_v1, queue_relinquish_expired_proxy_vote_marker_v1 and return_pyth_task_v1; dc-auto-top close_auto_top_off_v1 and close_legacy_auto_top_off_v1; tuktuk-dca check_repay_v1. The V0 instructions, and welcome-pack claim_welcome_pack_v0, stay in the IDL and fail with the new Deprecated error. close_auto_top_off_v1 also takes the top off's dca account, and fails with DcaStillOpen until close_dca_v0 closes it. start_delegation_claim_bot_v1 now accepts only the position owner; admin tools that restart a bot move to start_delegation_claim_bot_v2, which also takes the epoch tracker. Ship these packages only after the program upgrades.
- Updated dependencies [5383b18]
- Updated dependencies [5383b18]
- Updated dependencies [5848f74]
- Updated dependencies [982493b]
- Updated dependencies [5383b18]
  - @helium/distributor-oracle@0.15.0
  - @helium/hpl-crons-sdk@0.16.0
  - @helium/idls@0.13.0
  - @helium/helium-sub-daos-sdk@0.13.3
  - @helium/voter-stake-registry-sdk@0.13.3
  - @helium/mini-fanout-sdk@0.13.0
  - @helium/tuktuk-dca-sdk@0.13.0
  - @helium/dc-auto-top-sdk@0.13.0
  - @helium/spl-utils@0.16.1
  - @helium/circuit-breaker-sdk@0.12.3
  - @helium/data-credits-sdk@0.13.3
  - @helium/fanout-sdk@0.12.3
  - @helium/helium-entity-manager-sdk@0.12.3
  - @helium/hexboosting-sdk@0.12.3
  - @helium/lazy-distributor-sdk@0.13.3
  - @helium/lazy-transactions-sdk@0.12.3
  - @helium/mobile-entity-manager-sdk@0.12.3
  - @helium/no-emit-sdk@0.12.3
  - @helium/price-oracle-sdk@0.12.3
  - @helium/rewards-oracle-sdk@0.12.3
  - @helium/treasury-management-sdk@0.12.3

## 0.13.5

### Patch Changes

- [#1386](https://github.com/helium/helium-program-library/pull/1386) [`8a68610`](https://github.com/helium/helium-program-library/commit/8a686103458e6785006ac925863849ccade8d7ef) Thanks [@bryzettler](https://github.com/bryzettler)! - Remove the temporary `backfill-entity-claim-wallets` script.

- Updated dependencies [[`8a68610`](https://github.com/helium/helium-program-library/commit/8a686103458e6785006ac925863849ccade8d7ef)]:
  - @helium/idls@0.12.4

## 0.13.4

### Patch Changes

- [#1382](https://github.com/helium/helium-program-library/pull/1382) [`d283819`](https://github.com/helium/helium-program-library/commit/d28381988fad73f840511e1709589a2aa0cea9d6) Thanks [@bryzettler](https://github.com/bryzettler)! - Add the temporary `backfill-entity-claim-wallets` script.

- Updated dependencies [[`b9f2e83`](https://github.com/helium/helium-program-library/commit/b9f2e83885bcb64d0b4303ca61110a59d732c20e), [`09bb2ff`](https://github.com/helium/helium-program-library/commit/09bb2ff276f4001bee96a9c9e0cf39a0a8f5b0a9), [`a2c4c17`](https://github.com/helium/helium-program-library/commit/a2c4c1781fde099142fb437825df591d133cb4c3)]:
  - @helium/hpl-crons-sdk@0.15.2
  - @helium/idls@0.12.3
  - @helium/spl-utils@0.16.0
  - @helium/circuit-breaker-sdk@0.12.2
  - @helium/data-credits-sdk@0.13.2
  - @helium/dc-auto-top-sdk@0.12.2
  - @helium/distributor-oracle@0.14.5
  - @helium/fanout-sdk@0.12.2
  - @helium/helium-entity-manager-sdk@0.12.2
  - @helium/helium-sub-daos-sdk@0.13.2
  - @helium/hexboosting-sdk@0.12.2
  - @helium/lazy-distributor-sdk@0.13.2
  - @helium/lazy-transactions-sdk@0.12.2
  - @helium/mini-fanout-sdk@0.12.2
  - @helium/mobile-entity-manager-sdk@0.12.2
  - @helium/no-emit-sdk@0.12.2
  - @helium/price-oracle-sdk@0.12.2
  - @helium/rewards-oracle-sdk@0.12.2
  - @helium/treasury-management-sdk@0.12.2
  - @helium/tuktuk-dca-sdk@0.12.2
  - @helium/voter-stake-registry-sdk@0.13.2

## 0.13.3

### Patch Changes

- [#1367](https://github.com/helium/helium-program-library/pull/1367) [`e7a9362`](https://github.com/helium/helium-program-library/commit/e7a936255322fb4e4541d7b43525880a175d20fd) Thanks [@bryzettler](https://github.com/bryzettler)! - Use finalized commitment in place of confirmed now that mainnet runs Alpenglow.

- Updated dependencies [[`e7a9362`](https://github.com/helium/helium-program-library/commit/e7a936255322fb4e4541d7b43525880a175d20fd)]:
  - @helium/distributor-oracle@0.14.3

## 0.13.2

### Patch Changes

- [#1364](https://github.com/helium/helium-program-library/pull/1364) [`6a22e08`](https://github.com/helium/helium-program-library/commit/6a22e08060b9470ae65a8a447c22157f436e7973) Thanks [@bryzettler](https://github.com/bryzettler)! - The packing report sizes chunks with the same ComputeBudget placeholders as the batcher.

- [#1364](https://github.com/helium/helium-program-library/pull/1364) [`3a49713`](https://github.com/helium/helium-program-library/commit/3a49713a94d5bf3edca705d2a6c0545659a6e1de) Thanks [@bryzettler](https://github.com/bryzettler)! - `sendInstructionsOrSquadsV4` sends the instructions directly when no multisig is given. Before, the guard tested the `@sqds/multisig` import, which is always set.

- Updated dependencies [[`6a22e08`](https://github.com/helium/helium-program-library/commit/6a22e08060b9470ae65a8a447c22157f436e7973), [`07e6c4c`](https://github.com/helium/helium-program-library/commit/07e6c4c62a62091d290a3b10437ce4d1bcc5b12f), [`ccd06d5`](https://github.com/helium/helium-program-library/commit/ccd06d5f39e90e9f1ef6630fe7608d02f57915c1), [`c0235ed`](https://github.com/helium/helium-program-library/commit/c0235ed8d17e48cd9177dcfd3635352bde70582c), [`6a22e08`](https://github.com/helium/helium-program-library/commit/6a22e08060b9470ae65a8a447c22157f436e7973)]:
  - @helium/distributor-oracle@0.14.2
  - @helium/idls@0.12.2
  - @helium/spl-utils@0.15.0
  - @helium/circuit-breaker-sdk@0.12.1
  - @helium/data-credits-sdk@0.13.1
  - @helium/dc-auto-top-sdk@0.12.1
  - @helium/fanout-sdk@0.12.1
  - @helium/helium-entity-manager-sdk@0.12.1
  - @helium/helium-sub-daos-sdk@0.13.1
  - @helium/hexboosting-sdk@0.12.1
  - @helium/hpl-crons-sdk@0.15.1
  - @helium/lazy-distributor-sdk@0.13.1
  - @helium/lazy-transactions-sdk@0.12.1
  - @helium/mini-fanout-sdk@0.12.1
  - @helium/mobile-entity-manager-sdk@0.12.1
  - @helium/no-emit-sdk@0.12.1
  - @helium/price-oracle-sdk@0.12.1
  - @helium/rewards-oracle-sdk@0.12.1
  - @helium/treasury-management-sdk@0.12.1
  - @helium/tuktuk-dca-sdk@0.12.1
  - @helium/voter-stake-registry-sdk@0.13.1

## 0.13.1

### Patch Changes

- [#1354](https://github.com/helium/helium-program-library/pull/1354) [`5130be3`](https://github.com/helium/helium-program-library/commit/5130be3537db5c7d75b366eb6b52bbbfd728e297) Thanks [@bryzettler](https://github.com/bryzettler)! - Each task dequeue in `dc_auto_top`, `hpl_crons`, `mini_fanout`, and `tuktuk_dca` now refunds the task's rent to the account the task names as its `rent_refund`. The handler selects that account from the writable accounts of the instruction, then from the remaining accounts, where it must be writable. The account lists of the instructions do not change. Each program has two new errors, `RentRefundAccountMissing` and `RentRefundAccountNotWritable`.

  `@helium/hpl-crons-sdk` adds `taskRentRefund(tuktukProgram, task)`. It reads a task and returns its rent refund as one writable remaining account, or an empty list when the task does not exist.

  The governance hooks and the admin CLI commands that close or restart a task append that account when the instruction does not have it.

- Updated dependencies [[`5130be3`](https://github.com/helium/helium-program-library/commit/5130be3537db5c7d75b366eb6b52bbbfd728e297), [`5130be3`](https://github.com/helium/helium-program-library/commit/5130be3537db5c7d75b366eb6b52bbbfd728e297)]:
  - @helium/spl-utils@0.14.1
  - @helium/hpl-crons-sdk@0.15.0
  - @helium/idls@0.12.1
  - @helium/distributor-oracle@0.14.1

## 0.13.0

### Minor Changes

- [#1345](https://github.com/helium/helium-program-library/pull/1345) [`0888cd5`](https://github.com/helium/helium-program-library/commit/0888cd5ccae217e3b4c07e18459cc9f6ef2dbfc0) Thanks [@bryzettler](https://github.com/bryzettler)! - Move from `@coral-xyz/anchor` to `@anchor-lang/core` 0.31.2, the package Anchor now publishes its TypeScript client under. When a transaction lands and then fails, `sendAndConfirm` and `sendAll` now throw a `SendTransactionError` that holds the program logs and the original error message. Errors from `simulate` now also hold the program logs. With `@solana/web3.js` 1.92 or later, 0.31.1 lost them. Preflight failures are unchanged. `sendAndConfirm` and `sendAll` now fetch the blockhash at `commitment` when `preflightCommitment` is not set. SDK functions typed on `Program` reject a `Program` built from `@coral-xyz/anchor`, so consumers must import `Program` from `@anchor-lang/core`. A provider or IDL from either package is accepted. A pnpm or npm override can alias `@coral-xyz/anchor@^0.31` to `npm:@anchor-lang/core@0.31.2`. This override puts third-party SDKs on the same 0.31.2 code. Under npm, or pnpm with `node-linker=hoisted`, the override installs a second copy of the module, and `setProvider` state and `instanceof` checks do not cross between the two package names. Under the default pnpm linker, both names load one copy.

### Patch Changes

- [#1345](https://github.com/helium/helium-program-library/pull/1345) [`8cd0cd0`](https://github.com/helium/helium-program-library/commit/8cd0cd0cb159e3739f7c192b39f0bb212a18111f) Thanks [@bryzettler](https://github.com/bryzettler)! - `create-dao` and `create-data-only-config` now round the stored `new_tree_fee_lamports` up, as `issue_data_only_entity_v0` does when it derives the tree fee, instead of down.

- [#1345](https://github.com/helium/helium-program-library/pull/1345) [`4dbe762`](https://github.com/helium/helium-program-library/commit/4dbe762512abea5d53f4ca59d96385a158c7f283) Thanks [@bryzettler](https://github.com/bryzettler)! - `@helium/spl-utils` now builds v1 transactions when the node and a keypair-backed signer support them. Wallet adapters stay on v0 unless a per-call `version` forces a version. `HPL_TX_VERSION=v0` forces v0. `HPL_TX_VERSION=v1` skips node detection, but a signer without v1 support still gets v0. Any `HPL_TX_VERSION` value other than `v0`, `v1` or `auto` throws. `sendInstructions` falls back to v0 when the instructions exceed the v1 limits, and takes an optional `version`. The batchers pick v1 or v0 for each transaction. Both batchers now throw when a single instruction group fits in no transaction version, instead of sending an oversize transaction. The `executeRemoteTxn` family, `executeBig`, `BigInstructionResult`, `sendMultipleInstructions` and `createNft` are no longer exported; `createNft` moved to the tests. `stringToTransaction` and `bufferToTransaction` are deprecated. `createAtaAndMint` and `createAtaAndTransfer` now honour only `commitment` from their `ConfirmOptions`. `mintTo`, `createMint` and `createAtaAndMint` now send through `sendInstructions` with preflight skipped. `@helium/sus` now simulates and prices v1 transactions. `TransactionCompletionQueue` now removes its websocket signature subscription when a confirmation wait resolves, fails or times out, instead of leaving it open on the shared connection. `bulkSendTransactions` and `bulkSendRawTransactions` no longer resend a transaction with an unsigned required signer until expiry. They send the signed ones, then throw "Missing signature for public key …". When an on-chain failure or blockhash expiry ends the call first, its error also names the missing signers found so far. `@helium/distributor-oracle` `minRent` now rejects, and does not cache, a rent of 0 from an RPC error body.

- Updated dependencies [[`9f99b45`](https://github.com/helium/helium-program-library/commit/9f99b458c442cd11909e7fccb4db33f373c33c8b), [`0888cd5`](https://github.com/helium/helium-program-library/commit/0888cd5ccae217e3b4c07e18459cc9f6ef2dbfc0), [`6f11300`](https://github.com/helium/helium-program-library/commit/6f11300031422e9468dc9c0ad813fad9eaa76d3c), [`7830992`](https://github.com/helium/helium-program-library/commit/78309926e86fd0de14a157d7e4c903fde04b3981), [`b26c94b`](https://github.com/helium/helium-program-library/commit/b26c94b2447cdc03eb0b997e7efcae7ed2891325), [`a9b1301`](https://github.com/helium/helium-program-library/commit/a9b13019bb52e8e9015f3fcfaabb4308c8aeddc6), [`4dbe762`](https://github.com/helium/helium-program-library/commit/4dbe762512abea5d53f4ca59d96385a158c7f283)]:
  - @helium/account-fetch-cache@0.11.17
  - @helium/circuit-breaker-sdk@0.12.0
  - @helium/data-credits-sdk@0.13.0
  - @helium/dc-auto-top-sdk@0.12.0
  - @helium/distributor-oracle@0.14.0
  - @helium/fanout-sdk@0.12.0
  - @helium/helium-entity-manager-sdk@0.12.0
  - @helium/helium-sub-daos-sdk@0.13.0
  - @helium/hexboosting-sdk@0.12.0
  - @helium/hpl-crons-sdk@0.14.0
  - @helium/idls@0.12.0
  - @helium/lazy-distributor-sdk@0.13.0
  - @helium/lazy-transactions-sdk@0.12.0
  - @helium/mini-fanout-sdk@0.12.0
  - @helium/mobile-entity-manager-sdk@0.12.0
  - @helium/no-emit-sdk@0.12.0
  - @helium/price-oracle-sdk@0.12.0
  - @helium/rewards-oracle-sdk@0.12.0
  - @helium/spl-utils@0.14.0
  - @helium/treasury-management-sdk@0.12.0
  - @helium/tuktuk-dca-sdk@0.12.0
  - @helium/voter-stake-registry-sdk@0.13.0

## 0.12.1

### Patch Changes

- [#1317](https://github.com/helium/helium-program-library/pull/1317) [`02e0531`](https://github.com/helium/helium-program-library/commit/02e0531a8aab694beb31659040c9643e6c3750f0) Thanks [@madninja](https://github.com/madninja)! - Price the DCA repay floor in output minor units. `DcaV0` now records `input_decimals` and `output_decimals` (taken from the two reserved bytes), and `check_repay_v0` scales the oracle price ratio by the mint decimal difference as well as the Pyth exponent difference. `check_repay_v0` also requires that it is running inside the DCA's own tuktuk task. `close_dca_v0` no longer parses the recorded task, so a DCA whose task is gone can still be closed. dc-auto-top gains `close_dca_v0` for the DCAs its HNT refill leg creates, reachable from the new `close-auto-top-off-dca` admin command. Adds the `MissingNextTask` error code to tuktuk-dca and `InvalidDcaAuthority` to dc-auto-top.

- [#1312](https://github.com/helium/helium-program-library/pull/1312) [`7a111ad`](https://github.com/helium/helium-program-library/commit/7a111adf7db3ec693bfd3af74be6860a44769910) Thanks [@madninja](https://github.com/madninja)! - `EpochTrackerV0` gains a `task_queue` field naming the tuktuk queue allowed to advance its epoch, `queue_end_epoch` requires the passed queue to match it, `init_epoch_tracker` takes the queue, and `update_epoch_tracker` can set it.

- [#1318](https://github.com/helium/helium-program-library/pull/1318) [`1870f9e`](https://github.com/helium/helium-program-library/commit/1870f9e4f3408e69cd21ee1c05748e1876a16164) Thanks [@madninja](https://github.com/madninja)! - Size the dc-auto-top HNT refill to what it can pay for and finish in one slot, and stop an update from stranding the leg. `top_off_hnt_v0` buys `min(gap, balance / swap amount, ceil(slot seconds / interval))` orders instead of skipping the whole DCA when the balance is short, and prices HNT against the pinned feed constant rather than the stored field, `update_auto_top_off_v0` leaves both task fields on the "nothing scheduled" sentinel after dequeuing, takes `dca_mint` and `dca_mint_account` as an optional pair and refuses a mint change while the account it spends from still holds a balance, and no longer writes `hnt_price_oracle`; `UpdateAutoTopOffArgsV0` drops that field and `TopOffDcV0` drops its `has_one`, since data-credits pins the feed itself.

- Updated dependencies [[`a1f5f05`](https://github.com/helium/helium-program-library/commit/a1f5f0527696d43b2886e053009794047c41a399), [`02e0531`](https://github.com/helium/helium-program-library/commit/02e0531a8aab694beb31659040c9643e6c3750f0), [`4bafa5a`](https://github.com/helium/helium-program-library/commit/4bafa5ac5fcd1b2ae1b15dd1d1abafbba156f69a), [`7a111ad`](https://github.com/helium/helium-program-library/commit/7a111adf7db3ec693bfd3af74be6860a44769910), [`d9b66ee`](https://github.com/helium/helium-program-library/commit/d9b66eede68b29e57841152a9634f7c1029e02bb), [`1870f9e`](https://github.com/helium/helium-program-library/commit/1870f9e4f3408e69cd21ee1c05748e1876a16164)]:
  - @helium/idls@0.11.29

## 0.12.0

### Minor Changes

- [#1302](https://github.com/helium/helium-program-library/pull/1302) [`7d0fec1`](https://github.com/helium/helium-program-library/commit/7d0fec10a7a979d220f0062dec202ce6372d7071) Thanks [@bryzettler](https://github.com/bryzettler)! - Bump @helium/tuktuk-sdk, @helium/tuktuk-idls and @helium/cron-sdk to ^0.1.1, matching the
  tuktuk 0.2.10 and cron 0.3.1 programs deployed to mainnet in August 2026. The new IDLs decode
  the error codes those releases added and expose queueCronTasksV1 / requeueCronTaskV1.

  `nextAvailableTaskIds` now takes the task queue's `capacity` as a required fourth argument
  (and `random` as the third) so it never returns an id in the bitmap's padding bits past
  capacity, which the program rejects with InvalidTaskId once a queue is nearly full. Every
  call site passes the fetched TaskQueueV0's capacity. `@helium/hpl-crons-sdk` no longer
  ships its own two-argument copy; it re-exports the tuktuk-sdk function.

### Patch Changes

- Updated dependencies [[`7d0fec1`](https://github.com/helium/helium-program-library/commit/7d0fec10a7a979d220f0062dec202ce6372d7071)]:
  - @helium/distributor-oracle@0.13.0
  - @helium/hpl-crons-sdk@0.13.0

## 0.11.21

### Patch Changes

- [#1299](https://github.com/helium/helium-program-library/pull/1299) [`991210f`](https://github.com/helium/helium-program-library/commit/991210f9290d8fc97166722489ca511dbbb8194e) Thanks [@bryzettler](https://github.com/bryzettler)! - Request `maxSupportedTransactionVersion: 1` on getTransaction / getTransactions / getParsedTransaction(s) calls and bump @solana/web3.js to 1.99.0 so version 1 transactions decode after Agave 4.2.

- Updated dependencies [[`35e7e30`](https://github.com/helium/helium-program-library/commit/35e7e302596eda528af6d8a327e9bfbb285b789c), [`1e752e6`](https://github.com/helium/helium-program-library/commit/1e752e6af23e3f0f4eb96978c13b7188d6162943), [`991210f`](https://github.com/helium/helium-program-library/commit/991210f9290d8fc97166722489ca511dbbb8194e)]:
  - @helium/idls@0.11.27
  - @helium/hpl-crons-sdk@0.12.0
  - @helium/helium-sub-daos-sdk@0.12.0
  - @helium/lazy-distributor-sdk@0.12.0
  - @helium/distributor-oracle@0.12.0
  - @helium/spl-utils@0.13.3
  - @helium/data-credits-sdk@0.12.1
  - @helium/helium-entity-manager-sdk@0.11.19
  - @helium/hexboosting-sdk@0.11.19

## 0.11.20

### Patch Changes

- [#1207](https://github.com/helium/helium-program-library/pull/1207) [`580baa2`](https://github.com/helium/helium-program-library/commit/580baa257ffcc4ce593d9caeba9d096ba9a288a1) Thanks [@bryzettler](https://github.com/bryzettler)! - Point the common-LUT and tuktuk-dca-LUT creation scripts at the pro HNT price feed so a future re-run doesn't bake the retired legacy feed back in.

- Updated dependencies [[`79889b1`](https://github.com/helium/helium-program-library/commit/79889b13c1cc3654fa29c02ca5d5a2fc293f0e96), [`580baa2`](https://github.com/helium/helium-program-library/commit/580baa257ffcc4ce593d9caeba9d096ba9a288a1), [`c49ab38`](https://github.com/helium/helium-program-library/commit/c49ab38eb4a710d50bd905465e8b3041a74aeb9a)]:
  - @helium/idls@0.11.22
  - @helium/spl-utils@0.13.0
  - @helium/data-credits-sdk@0.12.0
  - @helium/helium-sub-daos-sdk@0.11.19
  - @helium/circuit-breaker-sdk@0.11.18
  - @helium/dc-auto-top-sdk@0.11.18
  - @helium/distributor-oracle@0.11.19
  - @helium/fanout-sdk@0.11.18
  - @helium/helium-entity-manager-sdk@0.11.18
  - @helium/hexboosting-sdk@0.11.18
  - @helium/hpl-crons-sdk@0.11.19
  - @helium/lazy-distributor-sdk@0.11.18
  - @helium/lazy-transactions-sdk@0.11.18
  - @helium/mini-fanout-sdk@0.11.18
  - @helium/mobile-entity-manager-sdk@0.11.18
  - @helium/no-emit-sdk@0.11.18
  - @helium/price-oracle-sdk@0.11.18
  - @helium/rewards-oracle-sdk@0.11.18
  - @helium/treasury-management-sdk@0.11.18
  - @helium/tuktuk-dca-sdk@0.11.18
  - @helium/voter-stake-registry-sdk@0.12.2

## 0.11.19

### Patch Changes

- [#1201](https://github.com/helium/helium-program-library/pull/1201) [`2022672`](https://github.com/helium/helium-program-library/commit/2022672309d34fb95d20b6b45f6ac88b72755ef2) Thanks [@bryzettler](https://github.com/bryzettler)! - Drop the hardcoded 500k compute-unit limits from `create-council-fanout`, `queue-hotspot-claims`, `queue-position-claims`, and `requeue-hotspot-claims`; limits now come from spl-utils' measured compute-unit table, so these commands stop paying for CU they never use.

- Updated dependencies [[`c6e759e`](https://github.com/helium/helium-program-library/commit/c6e759e421db942e69d6ad357c65d735e0ca2bae)]:
  - @helium/spl-utils@0.12.0
  - @helium/circuit-breaker-sdk@0.11.17
  - @helium/data-credits-sdk@0.11.17
  - @helium/dc-auto-top-sdk@0.11.17
  - @helium/distributor-oracle@0.11.17
  - @helium/fanout-sdk@0.11.17
  - @helium/helium-entity-manager-sdk@0.11.17
  - @helium/helium-sub-daos-sdk@0.11.18
  - @helium/hexboosting-sdk@0.11.17
  - @helium/hpl-crons-sdk@0.11.18
  - @helium/lazy-distributor-sdk@0.11.17
  - @helium/lazy-transactions-sdk@0.11.17
  - @helium/mini-fanout-sdk@0.11.17
  - @helium/mobile-entity-manager-sdk@0.11.17
  - @helium/no-emit-sdk@0.11.17
  - @helium/price-oracle-sdk@0.11.17
  - @helium/rewards-oracle-sdk@0.11.17
  - @helium/treasury-management-sdk@0.11.17
  - @helium/tuktuk-dca-sdk@0.11.17
  - @helium/voter-stake-registry-sdk@0.12.1

## 0.11.18

### Patch Changes

- Updated dependencies [[`a5d7e07`](https://github.com/helium/helium-program-library/commit/a5d7e073f3da1ab87816c982ec723c7e2158a5ac)]:
  - @helium/voter-stake-registry-sdk@0.12.0
  - @helium/helium-sub-daos-sdk@0.11.17
  - @helium/hpl-crons-sdk@0.11.17

## 0.11.17

### Patch Changes

- [#1211](https://github.com/helium/helium-program-library/pull/1211) [`884e874`](https://github.com/helium/helium-program-library/commit/884e874cd9cb71b09dd34bceeca05715fd1dc340) Thanks [@bryzettler](https://github.com/bryzettler)! - HIP 149 CLI updates: end-epoch, update-subdao-vehnt, start-cron, and create-council-fanout changes

All notable changes to this project will be documented in this file.
See [Conventional Commits](https://conventionalcommits.org) for commit guidelines.

## [0.11.16](https://github.com/helium/helium-program-library/compare/v0.11.15...v0.11.16) (2026-03-31)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.11.15](https://github.com/helium/helium-program-library/compare/v0.11.14...v0.11.15) (2026-03-27)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.11.14](https://github.com/helium/helium-program-library/compare/v0.11.13...v0.11.14) (2026-03-24)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.11.13](https://github.com/helium/helium-program-library/compare/v0.11.12...v0.11.13) (2026-03-19)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.11.12](https://github.com/helium/helium-program-library/compare/v0.11.11...v0.11.12) (2026-03-17)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.11.11](https://github.com/helium/helium-program-libary/compare/v0.11.10...v0.11.11) (2026-02-11)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.11.10](https://github.com/helium/helium-program-libary/compare/v0.11.9...v0.11.10) (2026-02-04)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.11.9](https://github.com/helium/helium-program-libary/compare/v0.11.8...v0.11.9) (2026-02-03)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.11.8](https://github.com/helium/helium-program-libary/compare/v0.11.7...v0.11.8) (2026-01-30)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.11.7](https://github.com/helium/helium-program-libary/compare/v0.11.6...v0.11.7) (2025-12-16)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.11.6](https://github.com/helium/helium-program-libary/compare/v0.11.5...v0.11.6) (2025-10-27)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.11.5](https://github.com/helium/helium-program-libary/compare/v0.11.4...v0.11.5) (2025-10-13)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.11.4](https://github.com/helium/helium-program-libary/compare/v0.11.3...v0.11.4) (2025-09-22)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.11.3](https://github.com/helium/helium-program-libary/compare/v0.11.2...v0.11.3) (2025-09-18)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.11.2](https://github.com/helium/helium-program-libary/compare/v0.11.1...v0.11.2) (2025-09-18)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.11.1](https://github.com/helium/helium-program-libary/compare/v0.11.0...v0.11.1) (2025-09-18)

**Note:** Version bump only for package @helium/helium-admin-cli

# [0.11.0](https://github.com/helium/helium-program-libary/compare/v0.10.35...v0.11.0) (2025-09-17)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.10.35](https://github.com/helium/helium-program-libary/compare/v0.10.34...v0.10.35) (2025-08-19)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.10.34](https://github.com/helium/helium-program-libary/compare/v0.10.33...v0.10.34) (2025-08-05)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.10.33](https://github.com/helium/helium-program-libary/compare/v0.10.32...v0.10.33) (2025-08-01)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.10.32](https://github.com/helium/helium-program-libary/compare/v0.10.31...v0.10.32) (2025-08-01)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.10.31](https://github.com/helium/helium-program-libary/compare/v0.10.30...v0.10.31) (2025-08-01)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.10.30](https://github.com/helium/helium-program-libary/compare/v0.10.29...v0.10.30) (2025-07-16)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.10.29](https://github.com/helium/helium-program-libary/compare/v0.10.28...v0.10.29) (2025-07-15)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.10.28](https://github.com/helium/helium-program-libary/compare/v0.10.27...v0.10.28) (2025-07-11)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.10.27](https://github.com/helium/helium-program-libary/compare/v0.10.26...v0.10.27) (2025-07-09)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.10.26](https://github.com/helium/helium-program-libary/compare/v0.10.25...v0.10.26) (2025-07-07)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.10.25](https://github.com/helium/helium-program-libary/compare/v0.10.24...v0.10.25) (2025-07-02)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.10.24](https://github.com/helium/helium-program-libary/compare/v0.10.23...v0.10.24) (2025-07-02)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.10.23](https://github.com/helium/helium-program-libary/compare/v0.10.22...v0.10.23) (2025-07-02)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.10.22](https://github.com/helium/helium-program-libary/compare/v0.10.21...v0.10.22) (2025-07-01)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.10.21](https://github.com/helium/helium-program-libary/compare/v0.10.20...v0.10.21) (2025-07-01)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.10.20](https://github.com/helium/helium-program-libary/compare/v0.10.19...v0.10.20) (2025-07-01)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.10.19](https://github.com/helium/helium-program-libary/compare/v0.10.17...v0.10.19) (2025-06-26)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.10.18](https://github.com/helium/helium-program-libary/compare/v0.10.14...v0.10.18) (2025-06-12)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.10.17](https://github.com/helium/helium-program-libary/compare/v0.10.16...v0.10.17) (2025-06-10)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.10.16](https://github.com/helium/helium-program-libary/compare/v0.10.15...v0.10.16) (2025-06-04)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.10.15](https://github.com/helium/helium-program-libary/compare/v0.10.14...v0.10.15) (2025-05-27)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.10.14](https://github.com/helium/helium-program-libary/compare/v0.9.34...v0.10.14) (2025-05-20)

## [0.10.3](https://github.com/helium/helium-program-libary/compare/v0.10.2...v0.10.3) (2025-03-25)

## [0.10.2](https://github.com/helium/helium-program-libary/compare/v0.10.1...v0.10.2) (2025-03-24)

## [0.10.1](https://github.com/helium/helium-program-libary/compare/v0.10.0...v0.10.1) (2025-03-21)

# [0.10.0](https://github.com/helium/helium-program-libary/compare/v0.9.31...v0.10.0) (2025-03-20)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.10.13](https://github.com/helium/helium-program-libary/compare/v0.10.12...v0.10.13) (2025-05-12)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.10.12](https://github.com/helium/helium-program-libary/compare/v0.10.11...v0.10.12) (2025-05-05)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.10.11](https://github.com/helium/helium-program-libary/compare/v0.10.10...v0.10.11) (2025-04-30)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.10.10](https://github.com/helium/helium-program-libary/compare/v0.10.9...v0.10.10) (2025-04-30)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.10.9](https://github.com/helium/helium-program-libary/compare/v0.10.8...v0.10.9) (2025-04-30)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.10.8](https://github.com/helium/helium-program-libary/compare/v0.9.34...v0.10.8) (2025-04-29)

## [0.10.3](https://github.com/helium/helium-program-libary/compare/v0.10.2...v0.10.3) (2025-03-25)

## [0.10.2](https://github.com/helium/helium-program-libary/compare/v0.10.1...v0.10.2) (2025-03-24)

## [0.10.1](https://github.com/helium/helium-program-libary/compare/v0.10.0...v0.10.1) (2025-03-21)

# [0.10.0](https://github.com/helium/helium-program-libary/compare/v0.9.31...v0.10.0) (2025-03-20)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.10.7](https://github.com/helium/helium-program-libary/compare/v0.10.6...v0.10.7) (2025-04-22)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.10.6](https://github.com/helium/helium-program-libary/compare/v0.10.5...v0.10.6) (2025-04-08)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.10.5](https://github.com/helium/helium-program-libary/compare/v0.10.4...v0.10.5) (2025-04-07)

## [0.9.34](https://github.com/helium/helium-program-libary/compare/v0.9.33...v0.9.34) (2025-04-03)

## [0.9.33](https://github.com/helium/helium-program-libary/compare/v0.9.32...v0.9.33) (2025-03-28)

## [0.9.32](https://github.com/helium/helium-program-libary/compare/v0.10.3...v0.9.32) (2025-03-28)

## [0.9.31](https://github.com/helium/helium-program-libary/compare/v0.9.30...v0.9.31) (2025-03-13)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.10.4](https://github.com/helium/helium-program-libary/compare/v0.10.3...v0.10.4) (2025-04-07)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.10.3](https://github.com/helium/helium-program-libary/compare/v0.10.2...v0.10.3) (2025-03-25)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.10.2](https://github.com/helium/helium-program-libary/compare/v0.10.1...v0.10.2) (2025-03-24)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.10.1](https://github.com/helium/helium-program-libary/compare/v0.10.0...v0.10.1) (2025-03-21)

**Note:** Version bump only for package @helium/helium-admin-cli

# [0.10.0](https://github.com/helium/helium-program-libary/compare/v0.9.30...v0.10.0) (2025-03-20)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.9.31](https://github.com/helium/helium-program-libary/compare/v0.9.30...v0.9.31) (2025-03-13)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.9.30](https://github.com/helium/helium-program-libary/compare/v0.9.29...v0.9.30) (2025-03-06)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.9.29](https://github.com/helium/helium-program-libary/compare/v0.9.28...v0.9.29) (2025-03-05)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.9.28](https://github.com/helium/helium-program-libary/compare/v0.9.27...v0.9.28) (2025-03-05)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.9.27](https://github.com/helium/helium-program-libary/compare/v0.9.26...v0.9.27) (2025-03-04)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.9.26](https://github.com/helium/helium-program-libary/compare/v0.9.25...v0.9.26) (2025-03-03)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.9.25](https://github.com/helium/helium-program-libary/compare/v0.9.23...v0.9.25) (2025-02-28)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.9.24](https://github.com/helium/helium-program-libary/compare/v0.9.23...v0.9.24) (2025-02-26)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.9.24-alpha.0](https://github.com/helium/helium-program-libary/compare/v0.9.23...v0.9.24-alpha.0) (2025-02-03)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.9.23](https://github.com/helium/helium-program-libary/compare/v0.9.22...v0.9.23) (2025-01-31)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.9.22](https://github.com/helium/helium-program-libary/compare/v0.9.21...v0.9.22) (2025-01-30)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.9.21](https://github.com/helium/helium-program-libary/compare/v0.9.20...v0.9.21) (2025-01-30)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.9.20](https://github.com/helium/helium-program-libary/compare/v0.9.19...v0.9.20) (2025-01-30)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.9.19](https://github.com/helium/helium-program-libary/compare/v0.9.16...v0.9.19) (2025-01-07)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.9.18](https://github.com/helium/helium-program-libary/compare/v0.9.12...v0.9.18) (2024-12-10)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.9.17](https://github.com/helium/helium-program-libary/compare/v0.9.12...v0.9.17) (2024-12-10)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.9.16](https://github.com/helium/helium-program-libary/compare/v0.9.15...v0.9.16) (2024-12-09)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.9.15](https://github.com/helium/helium-program-libary/compare/v0.9.14...v0.9.15) (2024-11-20)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.9.14](https://github.com/helium/helium-program-libary/compare/v0.9.12...v0.9.14) (2024-11-20)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.9.13](https://github.com/helium/helium-program-libary/compare/v0.9.12...v0.9.13) (2024-11-18)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.9.12](https://github.com/helium/helium-program-libary/compare/v0.9.2...v0.9.12) (2024-10-29)

### Reverts

- Revert "Add temp endpoint to fix mobile hotspots (#683)" (#685) ([3f5a4be](https://github.com/helium/helium-program-libary/commit/3f5a4be5fc7da0dcbcd10c0ade199831fc538a9b)), closes [#683](https://github.com/helium/helium-program-libary/issues/683) [#685](https://github.com/helium/helium-program-libary/issues/685) [#683](https://github.com/helium/helium-program-libary/issues/683)

## [0.9.11](https://github.com/helium/helium-program-libary/compare/v0.9.2...v0.9.11) (2024-10-29)

### Reverts

- Revert "Add temp endpoint to fix mobile hotspots (#683)" (#685) ([3f5a4be](https://github.com/helium/helium-program-libary/commit/3f5a4be5fc7da0dcbcd10c0ade199831fc538a9b)), closes [#683](https://github.com/helium/helium-program-libary/issues/683) [#685](https://github.com/helium/helium-program-libary/issues/685) [#683](https://github.com/helium/helium-program-libary/issues/683)

## [0.9.10](https://github.com/helium/helium-program-libary/compare/v0.9.8...v0.9.10) (2024-10-28)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.9.9](https://github.com/helium/helium-program-libary/compare/v0.9.2...v0.9.9) (2024-10-28)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.9.8](https://github.com/helium/helium-program-libary/compare/v0.9.7...v0.9.8) (2024-10-23)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.9.7](https://github.com/helium/helium-program-libary/compare/v0.9.5...v0.9.7) (2024-10-04)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.9.6](https://github.com/helium/helium-program-libary/compare/v0.9.2...v0.9.6) (2024-09-16)

### Reverts

- Revert "Add temp endpoint to fix mobile hotspots (#683)" (#685) ([3f5a4be](https://github.com/helium/helium-program-libary/commit/3f5a4be5fc7da0dcbcd10c0ade199831fc538a9b)), closes [#683](https://github.com/helium/helium-program-libary/issues/683) [#685](https://github.com/helium/helium-program-libary/issues/685) [#683](https://github.com/helium/helium-program-libary/issues/683)

## [0.9.5](https://github.com/helium/helium-program-libary/compare/v0.9.2...v0.9.5) (2024-09-10)

### Reverts

- Revert "Add temp endpoint to fix mobile hotspots (#683)" (#685) ([3f5a4be](https://github.com/helium/helium-program-libary/commit/3f5a4be5fc7da0dcbcd10c0ade199831fc538a9b)), closes [#683](https://github.com/helium/helium-program-libary/issues/683) [#685](https://github.com/helium/helium-program-libary/issues/685) [#683](https://github.com/helium/helium-program-libary/issues/683)

## [0.9.4](https://github.com/helium/helium-program-libary/compare/v0.9.0-alpha.9...v0.9.4) (2024-08-09)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.9.3](https://github.com/helium/helium-program-libary/compare/v0.9.0-alpha.9...v0.9.3) (2024-08-09)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.9.2](https://github.com/helium/helium-program-libary/compare/v0.9.1...v0.9.2) (2024-08-01)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.9.1](https://github.com/helium/helium-program-libary/compare/v0.9.0...v0.9.1) (2024-07-30)

**Note:** Version bump only for package @helium/helium-admin-cli

# [0.9.0](https://github.com/helium/helium-program-libary/compare/v0.8.8...v0.9.0) (2024-07-30)

# [0.9.0-alpha.9](https://github.com/helium/helium-program-libary/compare/v0.9.0-alpha.8...v0.9.0-alpha.9) (2024-07-25)

# [0.9.0-alpha.8](https://github.com/helium/helium-program-libary/compare/v0.9.0-alpha.7...v0.9.0-alpha.8) (2024-07-25)

# [0.9.0-alpha.7](https://github.com/helium/helium-program-libary/compare/v0.9.0-alpha.6...v0.9.0-alpha.7) (2024-07-24)

# [0.9.0-alpha.5](https://github.com/helium/helium-program-libary/compare/v0.9.0-alpha.4...v0.9.0-alpha.5) (2024-07-16)

# [0.9.0-alpha.4](https://github.com/helium/helium-program-libary/compare/v0.9.0-alpha.3...v0.9.0-alpha.4) (2024-07-16)

# [0.9.0-alpha.3](https://github.com/helium/helium-program-libary/compare/v0.9.0-alpha.2...v0.9.0-alpha.3) (2024-07-08)

# [0.9.0-alpha.2](https://github.com/helium/helium-program-libary/compare/v0.9.0-alpha.1...v0.9.0-alpha.2) (2024-07-03)

# [0.9.0-alpha.1](https://github.com/helium/helium-program-libary/compare/v0.9.0-alpha.0...v0.9.0-alpha.1) (2024-07-03)

# [0.9.0-alpha.0](https://github.com/helium/helium-program-libary/compare/v0.8.6...v0.9.0-alpha.0) (2024-06-27)

**Note:** Version bump only for package @helium/helium-admin-cli

# [0.9.0-alpha.9](https://github.com/helium/helium-program-libary/compare/v0.9.0-alpha.8...v0.9.0-alpha.9) (2024-07-25)

**Note:** Version bump only for package @helium/helium-admin-cli

# [0.9.0-alpha.8](https://github.com/helium/helium-program-libary/compare/v0.9.0-alpha.7...v0.9.0-alpha.8) (2024-07-25)

**Note:** Version bump only for package @helium/helium-admin-cli

# [0.9.0-alpha.7](https://github.com/helium/helium-program-libary/compare/v0.9.0-alpha.6...v0.9.0-alpha.7) (2024-07-24)

**Note:** Version bump only for package @helium/helium-admin-cli

# [0.9.0-alpha.6](https://github.com/helium/helium-program-libary/compare/v0.9.0-alpha.5...v0.9.0-alpha.6) (2024-07-24)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.8.6](https://github.com/helium/helium-program-libary/compare/v0.8.5...v0.8.6) (2024-06-25)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.8.5](https://github.com/helium/helium-program-libary/compare/v0.8.4...v0.8.5) (2024-06-25)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.8.4](https://github.com/helium/helium-program-libary/compare/v0.8.3...v0.8.4) (2024-06-25)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.8.3](https://github.com/helium/helium-program-libary/compare/v0.8.2...v0.8.3) (2024-06-24)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.8.2](https://github.com/helium/helium-program-libary/compare/v0.8.1...v0.8.2) (2024-06-18)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.8.1](https://github.com/helium/helium-program-libary/compare/v0.7.17...v0.8.1) (2024-06-18)

**Note:** Version bump only for package @helium/helium-admin-cli

# [0.8.0](https://github.com/helium/helium-program-libary/compare/v0.7.17...v0.8.0) (2024-06-18)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.7.17](https://github.com/helium/helium-program-libary/compare/v0.7.16...v0.7.17) (2024-06-05)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.7.16](https://github.com/helium/helium-program-libary/compare/v0.7.12...v0.7.16) (2024-06-05)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.7.15](https://github.com/helium/helium-program-libary/compare/v0.7.12...v0.7.15) (2024-06-05)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.7.14](https://github.com/helium/helium-program-libary/compare/v0.7.12...v0.7.14) (2024-05-08)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.7.13](https://github.com/helium/helium-program-libary/compare/v0.7.12...v0.7.13) (2024-05-08)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.7.12](https://github.com/helium/helium-program-libary/compare/v0.7.11...v0.7.12) (2024-04-30)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.7.11](https://github.com/helium/helium-program-libary/compare/v0.7.10...v0.7.11) (2024-04-29)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.7.10](https://github.com/helium/helium-program-libary/compare/v0.7.9...v0.7.10) (2024-04-19)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.7.9](https://github.com/helium/helium-program-libary/compare/v0.7.8...v0.7.9) (2024-04-18)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.7.8](https://github.com/helium/helium-program-libary/compare/v0.7.7...v0.7.8) (2024-04-18)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.7.7](https://github.com/helium/helium-program-libary/compare/v0.7.6...v0.7.7) (2024-04-15)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.7.6](https://github.com/helium/helium-program-libary/compare/v0.7.5...v0.7.6) (2024-04-10)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.7.5](https://github.com/helium/helium-program-libary/compare/v0.7.4...v0.7.5) (2024-04-10)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.7.4](https://github.com/helium/helium-program-libary/compare/v0.7.3...v0.7.4) (2024-04-10)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.7.3](https://github.com/helium/helium-program-libary/compare/v0.7.2...v0.7.3) (2024-04-04)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.7.2](https://github.com/helium/helium-program-libary/compare/v0.7.1...v0.7.2) (2024-04-04)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.7.1](https://github.com/helium/helium-program-libary/compare/v0.7.0...v0.7.1) (2024-04-02)

**Note:** Version bump only for package @helium/helium-admin-cli

# [0.7.0](https://github.com/helium/helium-program-libary/compare/v0.6.42...v0.7.0) (2024-03-29)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.6.42](https://github.com/helium/helium-program-libary/compare/v0.6.41...v0.6.42) (2024-03-19)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.6.41](https://github.com/helium/helium-program-libary/compare/v0.6.40...v0.6.41) (2024-03-18)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.6.40](https://github.com/helium/helium-program-libary/compare/v0.6.39...v0.6.40) (2024-03-18)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.6.39](https://github.com/helium/helium-program-libary/compare/v0.6.38...v0.6.39) (2024-03-13)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.6.38](https://github.com/helium/helium-program-libary/compare/v0.6.37...v0.6.38) (2024-03-11)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.6.37](https://github.com/helium/helium-program-libary/compare/v0.6.35...v0.6.37) (2024-03-11)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.6.36](https://github.com/helium/helium-program-libary/compare/v0.6.27...v0.6.36) (2024-03-08)

### Features

- **#559:** Use pyth oracle for mobile onboarding ([#566](https://github.com/helium/helium-program-libary/issues/566)) ([1b751e9](https://github.com/helium/helium-program-libary/commit/1b751e9a1aabbbe851ce828c4b2dfff46d18615a)), closes [#559](https://github.com/helium/helium-program-libary/issues/559)

## [0.6.35](https://github.com/helium/helium-program-libary/compare/v0.6.34...v0.6.35) (2024-03-04)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.6.34](https://github.com/helium/helium-program-libary/compare/v0.6.33...v0.6.34) (2024-03-04)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.6.33](https://github.com/helium/helium-program-libary/compare/v0.6.32...v0.6.33) (2024-03-01)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.6.32](https://github.com/helium/helium-program-libary/compare/v0.6.31...v0.6.32) (2024-02-28)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.6.31](https://github.com/helium/helium-program-libary/compare/v0.6.30...v0.6.31) (2024-02-28)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.6.30](https://github.com/helium/helium-program-libary/compare/v0.6.29...v0.6.30) (2024-02-22)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.6.29](https://github.com/helium/helium-program-libary/compare/v0.6.28...v0.6.29) (2024-02-06)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.6.28](https://github.com/helium/helium-program-libary/compare/v0.6.27...v0.6.28) (2024-02-06)

### Features

- **#559:** Use pyth oracle for mobile onboarding ([#566](https://github.com/helium/helium-program-libary/issues/566)) ([1b751e9](https://github.com/helium/helium-program-libary/commit/1b751e9a1aabbbe851ce828c4b2dfff46d18615a)), closes [#559](https://github.com/helium/helium-program-libary/issues/559)

## [0.6.27](https://github.com/helium/helium-program-libary/compare/v0.6.25...v0.6.27) (2024-02-01)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.6.26](https://github.com/helium/helium-program-libary/compare/v0.6.5...v0.6.26) (2024-01-31)

### Features

- **#494:** Implement HIP-96 wifi onboarding fees ([#506](https://github.com/helium/helium-program-libary/issues/506)) ([50471c3](https://github.com/helium/helium-program-libary/commit/50471c33d06ba7f55e605ed7dbba02119af5e3cd)), closes [#494](https://github.com/helium/helium-program-libary/issues/494)
- **#495:** Add monitoring for claimable rewards and vehnt ([#507](https://github.com/helium/helium-program-libary/issues/507)) ([efc6813](https://github.com/helium/helium-program-libary/commit/efc6813839be4b323bea8110ad7762423dd13b82)), closes [#495](https://github.com/helium/helium-program-libary/issues/495) [#495](https://github.com/helium/helium-program-libary/issues/495)
- **#525:** Add prom metrics for price oracles, fix distributor oracle total rewards metric ([#528](https://github.com/helium/helium-program-libary/issues/528)) ([13a5cb8](https://github.com/helium/helium-program-libary/commit/13a5cb8d8936d1b5929379dafafd2907322dd473))
- **#526:** Remove digit shift from VSR ([#527](https://github.com/helium/helium-program-libary/issues/527)) ([651e629](https://github.com/helium/helium-program-libary/commit/651e62905e53cbf67f4c4318ca683396b5511b14)), closes [#526](https://github.com/helium/helium-program-libary/issues/526)

## [0.6.25](https://github.com/helium/helium-program-libary/compare/v0.6.24...v0.6.25) (2024-01-29)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.6.24](https://github.com/helium/helium-program-libary/compare/v0.6.23...v0.6.24) (2024-01-29)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.6.23](https://github.com/helium/helium-program-libary/compare/v0.6.20...v0.6.23) (2024-01-20)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.6.22](https://github.com/helium/helium-program-libary/compare/v0.6.5...v0.6.22) (2024-01-19)

### Features

- **#494:** Implement HIP-96 wifi onboarding fees ([#506](https://github.com/helium/helium-program-libary/issues/506)) ([50471c3](https://github.com/helium/helium-program-libary/commit/50471c33d06ba7f55e605ed7dbba02119af5e3cd)), closes [#494](https://github.com/helium/helium-program-libary/issues/494)
- **#495:** Add monitoring for claimable rewards and vehnt ([#507](https://github.com/helium/helium-program-libary/issues/507)) ([efc6813](https://github.com/helium/helium-program-libary/commit/efc6813839be4b323bea8110ad7762423dd13b82)), closes [#495](https://github.com/helium/helium-program-libary/issues/495) [#495](https://github.com/helium/helium-program-libary/issues/495)
- **#525:** Add prom metrics for price oracles, fix distributor oracle total rewards metric ([#528](https://github.com/helium/helium-program-libary/issues/528)) ([13a5cb8](https://github.com/helium/helium-program-libary/commit/13a5cb8d8936d1b5929379dafafd2907322dd473))
- **#526:** Remove digit shift from VSR ([#527](https://github.com/helium/helium-program-libary/issues/527)) ([651e629](https://github.com/helium/helium-program-libary/commit/651e62905e53cbf67f4c4318ca683396b5511b14)), closes [#526](https://github.com/helium/helium-program-libary/issues/526)

## [0.6.21](https://github.com/helium/helium-program-libary/compare/v0.6.20...v0.6.21) (2024-01-19)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.6.20](https://github.com/helium/helium-program-libary/compare/v0.6.19...v0.6.20) (2024-01-19)

### Features

- **#526:** Remove digit shift from VSR ([#527](https://github.com/helium/helium-program-libary/issues/527)) ([651e629](https://github.com/helium/helium-program-libary/commit/651e62905e53cbf67f4c4318ca683396b5511b14)), closes [#526](https://github.com/helium/helium-program-libary/issues/526)

## [0.6.19](https://github.com/helium/helium-program-libary/compare/v0.6.17...v0.6.19) (2024-01-19)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.6.18](https://github.com/helium/helium-program-libary/compare/v0.6.17...v0.6.18) (2024-01-19)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.6.17](https://github.com/helium/helium-program-libary/compare/v0.6.16...v0.6.17) (2024-01-19)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.6.16](https://github.com/helium/helium-program-libary/compare/v0.6.15...v0.6.16) (2024-01-16)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.6.15](https://github.com/helium/helium-program-libary/compare/v0.6.14...v0.6.15) (2024-01-12)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.6.14](https://github.com/helium/helium-program-libary/compare/v0.6.13...v0.6.14) (2024-01-11)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.6.13](https://github.com/helium/helium-program-libary/compare/v0.6.12...v0.6.13) (2024-01-05)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.6.12](https://github.com/helium/helium-program-libary/compare/v0.6.11...v0.6.12) (2024-01-02)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.6.11](https://github.com/helium/helium-program-libary/compare/v0.6.8...v0.6.11) (2023-12-27)

### Features

- **#525:** Add prom metrics for price oracles, fix distributor oracle total rewards metric ([#528](https://github.com/helium/helium-program-libary/issues/528)) ([13a5cb8](https://github.com/helium/helium-program-libary/commit/13a5cb8d8936d1b5929379dafafd2907322dd473))

## [0.6.10](https://github.com/helium/helium-program-libary/compare/v0.6.5...v0.6.10) (2023-12-22)

### Features

- **#494:** Implement HIP-96 wifi onboarding fees ([#506](https://github.com/helium/helium-program-libary/issues/506)) ([50471c3](https://github.com/helium/helium-program-libary/commit/50471c33d06ba7f55e605ed7dbba02119af5e3cd)), closes [#494](https://github.com/helium/helium-program-libary/issues/494)
- **#495:** Add monitoring for claimable rewards and vehnt ([#507](https://github.com/helium/helium-program-libary/issues/507)) ([efc6813](https://github.com/helium/helium-program-libary/commit/efc6813839be4b323bea8110ad7762423dd13b82)), closes [#495](https://github.com/helium/helium-program-libary/issues/495) [#495](https://github.com/helium/helium-program-libary/issues/495)

## [0.6.9](https://github.com/helium/helium-program-libary/compare/v0.6.5...v0.6.9) (2023-12-21)

### Features

- **#494:** Implement HIP-96 wifi onboarding fees ([#506](https://github.com/helium/helium-program-libary/issues/506)) ([50471c3](https://github.com/helium/helium-program-libary/commit/50471c33d06ba7f55e605ed7dbba02119af5e3cd)), closes [#494](https://github.com/helium/helium-program-libary/issues/494)
- **#495:** Add monitoring for claimable rewards and vehnt ([#507](https://github.com/helium/helium-program-libary/issues/507)) ([efc6813](https://github.com/helium/helium-program-libary/commit/efc6813839be4b323bea8110ad7762423dd13b82)), closes [#495](https://github.com/helium/helium-program-libary/issues/495) [#495](https://github.com/helium/helium-program-libary/issues/495)

## [0.6.8](https://github.com/helium/helium-program-libary/compare/v0.6.7...v0.6.8) (2023-12-21)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.6.7](https://github.com/helium/helium-program-libary/compare/v0.6.6...v0.6.7) (2023-12-19)

### Features

- **#494:** Implement HIP-96 wifi onboarding fees ([#506](https://github.com/helium/helium-program-libary/issues/506)) ([50471c3](https://github.com/helium/helium-program-libary/commit/50471c33d06ba7f55e605ed7dbba02119af5e3cd)), closes [#494](https://github.com/helium/helium-program-libary/issues/494)

## [0.6.6](https://github.com/helium/helium-program-libary/compare/v0.6.5...v0.6.6) (2023-12-13)

### Features

- **#495:** Add monitoring for claimable rewards and vehnt ([#507](https://github.com/helium/helium-program-libary/issues/507)) ([efc6813](https://github.com/helium/helium-program-libary/commit/efc6813839be4b323bea8110ad7762423dd13b82)), closes [#495](https://github.com/helium/helium-program-libary/issues/495) [#495](https://github.com/helium/helium-program-libary/issues/495)

## [0.6.5](https://github.com/helium/helium-program-libary/compare/v0.6.2...v0.6.5) (2023-12-08)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.6.4](https://github.com/helium/helium-program-libary/compare/v0.6.0...v0.6.4) (2023-12-06)

### Features

- **#483:** Create a burn rewardable entity as a sink for unused service provider reward ([#487](https://github.com/helium/helium-program-libary/issues/487)) ([2b8ff5b](https://github.com/helium/helium-program-libary/commit/2b8ff5b885c6d2484f227033cfbe978daa404941)), closes [#483](https://github.com/helium/helium-program-libary/issues/483) [#483](https://github.com/helium/helium-program-libary/issues/483)

## [0.6.3](https://github.com/helium/helium-program-libary/compare/v0.6.0...v0.6.3) (2023-12-01)

### Features

- **#483:** Create a burn rewardable entity as a sink for unused service provider reward ([#487](https://github.com/helium/helium-program-libary/issues/487)) ([2b8ff5b](https://github.com/helium/helium-program-libary/commit/2b8ff5b885c6d2484f227033cfbe978daa404941)), closes [#483](https://github.com/helium/helium-program-libary/issues/483) [#483](https://github.com/helium/helium-program-libary/issues/483)

## [0.6.2](https://github.com/helium/helium-program-libary/compare/v0.6.1...v0.6.2) (2023-11-17)

### Features

- **#483:** Create a burn rewardable entity as a sink for unused service provider reward ([#487](https://github.com/helium/helium-program-libary/issues/487)) ([2b8ff5b](https://github.com/helium/helium-program-libary/commit/2b8ff5b885c6d2484f227033cfbe978daa404941)), closes [#483](https://github.com/helium/helium-program-libary/issues/483) [#483](https://github.com/helium/helium-program-libary/issues/483)

## [0.6.1](https://github.com/helium/helium-program-libary/compare/v0.6.0...v0.6.1) (2023-11-10)

**Note:** Version bump only for package @helium/helium-admin-cli

# [0.6.0](https://github.com/helium/helium-program-libary/compare/v0.5.0...v0.6.0) (2023-11-10)

**Note:** Version bump only for package @helium/helium-admin-cli

# [0.5.0](https://github.com/helium/helium-program-libary/compare/v0.4.6...v0.5.0) (2023-11-09)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.4.6](https://github.com/helium/helium-program-libary/compare/v0.4.5...v0.4.6) (2023-11-07)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.4.5](https://github.com/helium/helium-program-libary/compare/v0.4.4...v0.4.5) (2023-11-07)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.4.4](https://github.com/helium/helium-program-libary/compare/v0.4.1...v0.4.4) (2023-11-07)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.4.3](https://github.com/helium/helium-program-libary/compare/v0.4.2...v0.4.3) (2023-10-26)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.4.2](https://github.com/helium/helium-program-libary/compare/v0.4.1...v0.4.2) (2023-10-19)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.4.1](https://github.com/helium/helium-program-libary/compare/v0.4.0...v0.4.1) (2023-10-12)

**Note:** Version bump only for package @helium/helium-admin-cli

# [0.4.0](https://github.com/helium/helium-program-libary/compare/v0.2.21...v0.4.0) (2023-09-22)

### Features

- **#376:** Replace lazy transactions markers with a bitmap to reclaim rent ([#380](https://github.com/helium/helium-program-libary/issues/380)) ([a691257](https://github.com/helium/helium-program-libary/commit/a6912570d4e3d89869cd13c5cfc8ce8c4355148e)), closes [#376](https://github.com/helium/helium-program-libary/issues/376) [#376](https://github.com/helium/helium-program-libary/issues/376)

### Reverts

- Revert "Add back mobile genesis fix for devnet" ([93e9a2c](https://github.com/helium/helium-program-libary/commit/93e9a2c370ba77a49b02efc2590ddf3039465ed6))

## [0.3.2](https://github.com/helium/helium-program-libary/compare/v0.2.21...v0.3.2) (2023-09-16)

### Features

- **#376:** Replace lazy transactions markers with a bitmap to reclaim rent ([#380](https://github.com/helium/helium-program-libary/issues/380)) ([a691257](https://github.com/helium/helium-program-libary/commit/a6912570d4e3d89869cd13c5cfc8ce8c4355148e)), closes [#376](https://github.com/helium/helium-program-libary/issues/376) [#376](https://github.com/helium/helium-program-libary/issues/376)

### Reverts

- Revert "Add back mobile genesis fix for devnet" ([93e9a2c](https://github.com/helium/helium-program-libary/commit/93e9a2c370ba77a49b02efc2590ddf3039465ed6))

## [0.3.1](https://github.com/helium/helium-program-libary/compare/v0.2.21...v0.3.1) (2023-09-15)

### Features

- **#376:** Replace lazy transactions markers with a bitmap to reclaim rent ([#380](https://github.com/helium/helium-program-libary/issues/380)) ([a691257](https://github.com/helium/helium-program-libary/commit/a6912570d4e3d89869cd13c5cfc8ce8c4355148e)), closes [#376](https://github.com/helium/helium-program-libary/issues/376) [#376](https://github.com/helium/helium-program-libary/issues/376)

### Reverts

- Revert "Add back mobile genesis fix for devnet" ([93e9a2c](https://github.com/helium/helium-program-libary/commit/93e9a2c370ba77a49b02efc2590ddf3039465ed6))

# [0.3.0](https://github.com/helium/helium-program-libary/compare/v0.2.21...v0.3.0) (2023-09-14)

### Features

- **#376:** Replace lazy transactions markers with a bitmap to reclaim rent ([#380](https://github.com/helium/helium-program-libary/issues/380)) ([a691257](https://github.com/helium/helium-program-libary/commit/a6912570d4e3d89869cd13c5cfc8ce8c4355148e)), closes [#376](https://github.com/helium/helium-program-libary/issues/376) [#376](https://github.com/helium/helium-program-libary/issues/376)

### Reverts

- Revert "Add back mobile genesis fix for devnet" ([93e9a2c](https://github.com/helium/helium-program-libary/commit/93e9a2c370ba77a49b02efc2590ddf3039465ed6))

## [0.2.22](https://github.com/helium/helium-program-libary/compare/v0.2.21...v0.2.22) (2023-09-13)

### Features

- **#376:** Replace lazy transactions markers with a bitmap to reclaim rent ([#380](https://github.com/helium/helium-program-libary/issues/380)) ([a691257](https://github.com/helium/helium-program-libary/commit/a6912570d4e3d89869cd13c5cfc8ce8c4355148e)), closes [#376](https://github.com/helium/helium-program-libary/issues/376) [#376](https://github.com/helium/helium-program-libary/issues/376)

### Reverts

- Revert "Add back mobile genesis fix for devnet" ([93e9a2c](https://github.com/helium/helium-program-libary/commit/93e9a2c370ba77a49b02efc2590ddf3039465ed6))

## [0.2.15](https://github.com/helium/helium-program-libary/compare/v0.2.14...v0.2.15) (2023-07-31)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.2.7](https://github.com/helium/helium-program-libary/compare/v0.2.6...v0.2.7) (2023-06-29)

**Note:** Version bump only for package @helium/helium-admin-cli

## [0.2.3](https://github.com/helium/helium-program-libary/compare/v0.1.5...v0.2.3) (2023-06-16)

### Reverts

- Revert "Add support for data only hotspots (#246)" ([1728939](https://github.com/helium/helium-program-libary/commit/17289397ff60de603fbd9cd90b2649373721511f)), closes [#246](https://github.com/helium/helium-program-libary/issues/246)

## [0.2.2](https://github.com/helium/helium-program-libary/compare/v0.1.5...v0.2.2) (2023-06-08)

### Reverts

- Revert "Add support for data only hotspots (#246)" ([1728939](https://github.com/helium/helium-program-libary/commit/17289397ff60de603fbd9cd90b2649373721511f)), closes [#246](https://github.com/helium/helium-program-libary/issues/246)

## [0.2.1](https://github.com/helium/helium-program-libary/compare/v0.1.5...v0.2.1) (2023-06-08)

### Reverts

- Revert "Add support for data only hotspots (#246)" ([1728939](https://github.com/helium/helium-program-libary/commit/17289397ff60de603fbd9cd90b2649373721511f)), closes [#246](https://github.com/helium/helium-program-libary/issues/246)

# [0.2.0](https://github.com/helium/helium-program-libary/compare/v0.1.5...v0.2.0) (2023-06-06)

### Reverts

- Revert "Add support for data only hotspots (#246)" ([66247c7](https://github.com/helium/helium-program-libary/commit/66247c739ad743b9eda2776c80a1e199900dd896)), closes [#246](https://github.com/helium/helium-program-libary/issues/246)
