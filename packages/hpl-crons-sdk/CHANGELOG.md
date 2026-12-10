# Change Log

## 0.16.0

### Minor Changes

- 5383b18: Add a helper that verifies the on-chain remote task before an oracle signs for it, and a helper that plans the relinquish task queue call for a vote.

### Patch Changes

- 982493b: Breaking: callers move to the new V1 instructions: hpl-crons requeue_entity_claim_cron_v1, queue_relinquish_expired_vote_marker_v1, queue_relinquish_expired_proxy_vote_marker_v1 and return_pyth_task_v1; dc-auto-top close_auto_top_off_v1 and close_legacy_auto_top_off_v1; tuktuk-dca check_repay_v1. The V0 instructions, and welcome-pack claim_welcome_pack_v0, stay in the IDL and fail with the new Deprecated error. close_auto_top_off_v1 also takes the top off's dca account, and fails with DcaStillOpen until close_dca_v0 closes it. start_delegation_claim_bot_v1 now accepts only the position owner; admin tools that restart a bot move to start_delegation_claim_bot_v2, which also takes the epoch tracker. Ship these packages only after the program upgrades.
- Updated dependencies [5848f74]
- Updated dependencies [982493b]
- Updated dependencies [5383b18]
  - @helium/idls@0.13.0
  - @helium/helium-sub-daos-sdk@0.13.3
  - @helium/voter-stake-registry-sdk@0.13.3
  - @helium/spl-utils@0.16.1

## 0.15.2

### Patch Changes

- [#1382](https://github.com/helium/helium-program-library/pull/1382) [`b9f2e83`](https://github.com/helium/helium-program-library/commit/b9f2e83885bcb64d0b4303ca61110a59d732c20e) Thanks [@bryzettler](https://github.com/bryzettler)! - Add `remoteCronTransactionSpace` to price the rent of a cron claim transaction.

- Updated dependencies [[`09bb2ff`](https://github.com/helium/helium-program-library/commit/09bb2ff276f4001bee96a9c9e0cf39a0a8f5b0a9), [`a2c4c17`](https://github.com/helium/helium-program-library/commit/a2c4c1781fde099142fb437825df591d133cb4c3)]:
  - @helium/idls@0.12.3
  - @helium/spl-utils@0.16.0
  - @helium/helium-sub-daos-sdk@0.13.2
  - @helium/voter-stake-registry-sdk@0.13.2

## 0.15.1

### Patch Changes

- Updated dependencies [[`07e6c4c`](https://github.com/helium/helium-program-library/commit/07e6c4c62a62091d290a3b10437ce4d1bcc5b12f), [`ccd06d5`](https://github.com/helium/helium-program-library/commit/ccd06d5f39e90e9f1ef6630fe7608d02f57915c1), [`c0235ed`](https://github.com/helium/helium-program-library/commit/c0235ed8d17e48cd9177dcfd3635352bde70582c), [`6a22e08`](https://github.com/helium/helium-program-library/commit/6a22e08060b9470ae65a8a447c22157f436e7973)]:
  - @helium/idls@0.12.2
  - @helium/spl-utils@0.15.0
  - @helium/helium-sub-daos-sdk@0.13.1
  - @helium/voter-stake-registry-sdk@0.13.1

## 0.15.0

### Minor Changes

- [#1354](https://github.com/helium/helium-program-library/pull/1354) [`5130be3`](https://github.com/helium/helium-program-library/commit/5130be3537db5c7d75b366eb6b52bbbfd728e297) Thanks [@bryzettler](https://github.com/bryzettler)! - Each task dequeue in `dc_auto_top`, `hpl_crons`, `mini_fanout`, and `tuktuk_dca` now refunds the task's rent to the account the task names as its `rent_refund`. The handler selects that account from the writable accounts of the instruction, then from the remaining accounts, where it must be writable. The account lists of the instructions do not change. Each program has two new errors, `RentRefundAccountMissing` and `RentRefundAccountNotWritable`.

  `@helium/hpl-crons-sdk` adds `taskRentRefund(tuktukProgram, task)`. It reads a task and returns its rent refund as one writable remaining account, or an empty list when the task does not exist.

  The governance hooks and the admin CLI commands that close or restart a task append that account when the instruction does not have it.

### Patch Changes

- Updated dependencies [[`5130be3`](https://github.com/helium/helium-program-library/commit/5130be3537db5c7d75b366eb6b52bbbfd728e297), [`5130be3`](https://github.com/helium/helium-program-library/commit/5130be3537db5c7d75b366eb6b52bbbfd728e297)]:
  - @helium/spl-utils@0.14.1
  - @helium/idls@0.12.1

## 0.14.0

### Minor Changes

- [#1345](https://github.com/helium/helium-program-library/pull/1345) [`0888cd5`](https://github.com/helium/helium-program-library/commit/0888cd5ccae217e3b4c07e18459cc9f6ef2dbfc0) Thanks [@bryzettler](https://github.com/bryzettler)! - Move from `@coral-xyz/anchor` to `@anchor-lang/core` 0.31.2, the package Anchor now publishes its TypeScript client under. When a transaction lands and then fails, `sendAndConfirm` and `sendAll` now throw a `SendTransactionError` that holds the program logs and the original error message. Errors from `simulate` now also hold the program logs. With `@solana/web3.js` 1.92 or later, 0.31.1 lost them. Preflight failures are unchanged. `sendAndConfirm` and `sendAll` now fetch the blockhash at `commitment` when `preflightCommitment` is not set. SDK functions typed on `Program` reject a `Program` built from `@coral-xyz/anchor`, so consumers must import `Program` from `@anchor-lang/core`. A provider or IDL from either package is accepted. A pnpm or npm override can alias `@coral-xyz/anchor@^0.31` to `npm:@anchor-lang/core@0.31.2`. This override puts third-party SDKs on the same 0.31.2 code. Under npm, or pnpm with `node-linker=hoisted`, the override installs a second copy of the module, and `setProvider` state and `instanceof` checks do not cross between the two package names. Under the default pnpm linker, both names load one copy.

### Patch Changes

- Updated dependencies [[`0888cd5`](https://github.com/helium/helium-program-library/commit/0888cd5ccae217e3b4c07e18459cc9f6ef2dbfc0), [`6f11300`](https://github.com/helium/helium-program-library/commit/6f11300031422e9468dc9c0ad813fad9eaa76d3c), [`b26c94b`](https://github.com/helium/helium-program-library/commit/b26c94b2447cdc03eb0b997e7efcae7ed2891325), [`a9b1301`](https://github.com/helium/helium-program-library/commit/a9b13019bb52e8e9015f3fcfaabb4308c8aeddc6), [`4dbe762`](https://github.com/helium/helium-program-library/commit/4dbe762512abea5d53f4ca59d96385a158c7f283)]:
  - @helium/anchor-resolvers@0.12.0
  - @helium/helium-sub-daos-sdk@0.13.0
  - @helium/idls@0.12.0
  - @helium/spl-utils@0.14.0
  - @helium/voter-stake-registry-sdk@0.13.0

## 0.13.0

### Minor Changes

- [#1302](https://github.com/helium/helium-program-library/pull/1302) [`7d0fec1`](https://github.com/helium/helium-program-library/commit/7d0fec10a7a979d220f0062dec202ce6372d7071) Thanks [@bryzettler](https://github.com/bryzettler)! - Bump @helium/tuktuk-sdk, @helium/tuktuk-idls and @helium/cron-sdk to ^0.1.1, matching the
  tuktuk 0.2.10 and cron 0.3.1 programs deployed to mainnet in August 2026. The new IDLs decode
  the error codes those releases added and expose queueCronTasksV1 / requeueCronTaskV1.

  `nextAvailableTaskIds` now takes the task queue's `capacity` as a required fourth argument
  (and `random` as the third) so it never returns an id in the bitmap's padding bits past
  capacity, which the program rejects with InvalidTaskId once a queue is nearly full. Every
  call site passes the fetched TaskQueueV0's capacity. `@helium/hpl-crons-sdk` no longer
  ships its own two-argument copy; it re-exports the tuktuk-sdk function.

## 0.12.0

### Minor Changes

- [#1299](https://github.com/helium/helium-program-library/pull/1299) [`1e752e6`](https://github.com/helium/helium-program-library/commit/1e752e6af23e3f0f4eb96978c13b7188d6162943) Thanks [@bryzettler](https://github.com/bryzettler)! - Price account rent from the cluster's Rent sysvar instead of hardcoded lamports.
  The SDKs export the byte sizes of the accounts they own (`entityClaimCronSpaces`,
  `cronJobSpace`, `DELEGATED_POSITION_SPACE`, `DELEGATION_CLAIM_BOT_SPACE`,
  `recipientSpace`, ...). `AUTOMATION_BOT_FEE` and `DELEGATION_FEE` are removed from
  voter-stake-registry-hooks and `RECIPIENT_RENT` / `ATA_RENT` from distributor-oracle;
  `usePositionsFees` and `useAutomateHotspotClaims` now report `loading` while rent is
  being fetched. `usePositionsFees` charges `DelegatedPositionV0` rent per position
  not yet delegated instead of skipping it whenever any position is delegated.
  `useCreatePosition` takes a new `delegating` option (default `true`) so callers
  that lock without delegating pass `delegating: false` and are not quoted
  delegation rent.

### Patch Changes

- Updated dependencies [[`35e7e30`](https://github.com/helium/helium-program-library/commit/35e7e302596eda528af6d8a327e9bfbb285b789c), [`1e752e6`](https://github.com/helium/helium-program-library/commit/1e752e6af23e3f0f4eb96978c13b7188d6162943), [`991210f`](https://github.com/helium/helium-program-library/commit/991210f9290d8fc97166722489ca511dbbb8194e)]:
  - @helium/idls@0.11.27
  - @helium/helium-sub-daos-sdk@0.12.0
  - @helium/spl-utils@0.13.3

## 0.11.19

### Patch Changes

- Updated dependencies [[`79889b1`](https://github.com/helium/helium-program-library/commit/79889b13c1cc3654fa29c02ca5d5a2fc293f0e96), [`580baa2`](https://github.com/helium/helium-program-library/commit/580baa257ffcc4ce593d9caeba9d096ba9a288a1), [`c49ab38`](https://github.com/helium/helium-program-library/commit/c49ab38eb4a710d50bd905465e8b3041a74aeb9a)]:
  - @helium/idls@0.11.22
  - @helium/spl-utils@0.13.0
  - @helium/helium-sub-daos-sdk@0.11.19
  - @helium/voter-stake-registry-sdk@0.12.2

## 0.11.18

### Patch Changes

- Updated dependencies [[`c6e759e`](https://github.com/helium/helium-program-library/commit/c6e759e421db942e69d6ad357c65d735e0ca2bae)]:
  - @helium/spl-utils@0.12.0
  - @helium/helium-sub-daos-sdk@0.11.18
  - @helium/voter-stake-registry-sdk@0.12.1

## 0.11.17

### Patch Changes

- Updated dependencies [[`a5d7e07`](https://github.com/helium/helium-program-library/commit/a5d7e073f3da1ab87816c982ec723c7e2158a5ac)]:
  - @helium/voter-stake-registry-sdk@0.12.0
  - @helium/helium-sub-daos-sdk@0.11.17

All notable changes to this project will be documented in this file.
See [Conventional Commits](https://conventionalcommits.org) for commit guidelines.

## [0.11.16](https://github.com/helium/helium-program-library/compare/v0.11.15...v0.11.16) (2026-03-31)

**Note:** Version bump only for package @helium/hpl-crons-sdk

## [0.11.15](https://github.com/helium/helium-program-library/compare/v0.11.14...v0.11.15) (2026-03-27)

**Note:** Version bump only for package @helium/hpl-crons-sdk

## [0.11.14](https://github.com/helium/helium-program-library/compare/v0.11.13...v0.11.14) (2026-03-24)

**Note:** Version bump only for package @helium/hpl-crons-sdk

## [0.11.13](https://github.com/helium/helium-program-library/compare/v0.11.12...v0.11.13) (2026-03-19)

**Note:** Version bump only for package @helium/hpl-crons-sdk

## [0.11.12](https://github.com/helium/helium-program-library/compare/v0.11.11...v0.11.12) (2026-03-17)

**Note:** Version bump only for package @helium/hpl-crons-sdk

## [0.11.11](https://github.com/helium/helium-program-libary/compare/v0.11.10...v0.11.11) (2026-02-11)

**Note:** Version bump only for package @helium/hpl-crons-sdk

## [0.11.10](https://github.com/helium/helium-program-libary/compare/v0.11.9...v0.11.10) (2026-02-04)

**Note:** Version bump only for package @helium/hpl-crons-sdk

## [0.11.9](https://github.com/helium/helium-program-libary/compare/v0.11.8...v0.11.9) (2026-02-03)

**Note:** Version bump only for package @helium/hpl-crons-sdk

## [0.11.8](https://github.com/helium/helium-program-libary/compare/v0.11.7...v0.11.8) (2026-01-30)

**Note:** Version bump only for package @helium/hpl-crons-sdk

## [0.11.7](https://github.com/helium/helium-program-libary/compare/v0.11.6...v0.11.7) (2025-12-16)

**Note:** Version bump only for package @helium/hpl-crons-sdk

## [0.11.6](https://github.com/helium/helium-program-libary/compare/v0.11.5...v0.11.6) (2025-10-27)

**Note:** Version bump only for package @helium/hpl-crons-sdk

## [0.11.5](https://github.com/helium/helium-program-libary/compare/v0.11.4...v0.11.5) (2025-10-13)

**Note:** Version bump only for package @helium/hpl-crons-sdk

## [0.11.4](https://github.com/helium/helium-program-libary/compare/v0.11.3...v0.11.4) (2025-09-22)

**Note:** Version bump only for package @helium/hpl-crons-sdk

## [0.11.3](https://github.com/helium/helium-program-libary/compare/v0.11.2...v0.11.3) (2025-09-18)

**Note:** Version bump only for package @helium/hpl-crons-sdk

## [0.11.2](https://github.com/helium/helium-program-libary/compare/v0.11.1...v0.11.2) (2025-09-18)

**Note:** Version bump only for package @helium/hpl-crons-sdk

## [0.11.1](https://github.com/helium/helium-program-libary/compare/v0.11.0...v0.11.1) (2025-09-18)

**Note:** Version bump only for package @helium/hpl-crons-sdk

# [0.11.0](https://github.com/helium/helium-program-libary/compare/v0.10.35...v0.11.0) (2025-09-17)

**Note:** Version bump only for package @helium/hpl-crons-sdk

## [0.10.35](https://github.com/helium/helium-program-libary/compare/v0.10.34...v0.10.35) (2025-08-19)

**Note:** Version bump only for package @helium/hpl-crons-sdk

## [0.10.34](https://github.com/helium/helium-program-libary/compare/v0.10.33...v0.10.34) (2025-08-05)

**Note:** Version bump only for package @helium/hpl-crons-sdk

## [0.10.33](https://github.com/helium/helium-program-libary/compare/v0.10.32...v0.10.33) (2025-08-01)

**Note:** Version bump only for package @helium/hpl-crons-sdk

## [0.10.32](https://github.com/helium/helium-program-libary/compare/v0.10.31...v0.10.32) (2025-08-01)

**Note:** Version bump only for package @helium/hpl-crons-sdk

## [0.10.31](https://github.com/helium/helium-program-libary/compare/v0.10.30...v0.10.31) (2025-08-01)

**Note:** Version bump only for package @helium/hpl-crons-sdk

## [0.10.30](https://github.com/helium/helium-program-libary/compare/v0.10.29...v0.10.30) (2025-07-16)

**Note:** Version bump only for package @helium/hpl-crons-sdk

## [0.10.29](https://github.com/helium/helium-program-libary/compare/v0.10.28...v0.10.29) (2025-07-15)

**Note:** Version bump only for package @helium/hpl-crons-sdk

## [0.10.28](https://github.com/helium/helium-program-libary/compare/v0.10.27...v0.10.28) (2025-07-11)

**Note:** Version bump only for package @helium/hpl-crons-sdk

## [0.10.27](https://github.com/helium/helium-program-libary/compare/v0.10.26...v0.10.27) (2025-07-09)

**Note:** Version bump only for package @helium/hpl-crons-sdk

## [0.10.26](https://github.com/helium/helium-program-libary/compare/v0.10.25...v0.10.26) (2025-07-07)

**Note:** Version bump only for package @helium/hpl-crons-sdk

## [0.10.25](https://github.com/helium/helium-program-libary/compare/v0.10.24...v0.10.25) (2025-07-02)

**Note:** Version bump only for package @helium/hpl-crons-sdk

## [0.10.24](https://github.com/helium/helium-program-libary/compare/v0.10.23...v0.10.24) (2025-07-02)

**Note:** Version bump only for package @helium/hpl-crons-sdk

## [0.10.23](https://github.com/helium/helium-program-libary/compare/v0.10.22...v0.10.23) (2025-07-02)

**Note:** Version bump only for package @helium/hpl-crons-sdk

## [0.10.22](https://github.com/helium/helium-program-libary/compare/v0.10.21...v0.10.22) (2025-07-01)

**Note:** Version bump only for package @helium/hpl-crons-sdk

## [0.10.21](https://github.com/helium/helium-program-libary/compare/v0.10.20...v0.10.21) (2025-07-01)

**Note:** Version bump only for package @helium/hpl-crons-sdk

## [0.10.20](https://github.com/helium/helium-program-libary/compare/v0.10.19...v0.10.20) (2025-07-01)

**Note:** Version bump only for package @helium/hpl-crons-sdk

## [0.10.19](https://github.com/helium/helium-program-libary/compare/v0.10.17...v0.10.19) (2025-06-26)

**Note:** Version bump only for package @helium/hpl-crons-sdk

## [0.10.18](https://github.com/helium/helium-program-libary/compare/v0.10.14...v0.10.18) (2025-06-12)

**Note:** Version bump only for package @helium/hpl-crons-sdk

## [0.10.17](https://github.com/helium/helium-program-libary/compare/v0.10.16...v0.10.17) (2025-06-10)

**Note:** Version bump only for package @helium/hpl-crons-sdk

## [0.10.16](https://github.com/helium/helium-program-libary/compare/v0.10.15...v0.10.16) (2025-06-04)

**Note:** Version bump only for package @helium/hpl-crons-sdk

## [0.10.15](https://github.com/helium/helium-program-libary/compare/v0.10.14...v0.10.15) (2025-05-27)

**Note:** Version bump only for package @helium/hpl-crons-sdk

## [0.10.14](https://github.com/helium/helium-program-libary/compare/v0.9.34...v0.10.14) (2025-05-20)

## [0.10.3](https://github.com/helium/helium-program-libary/compare/v0.10.2...v0.10.3) (2025-03-25)

## [0.10.2](https://github.com/helium/helium-program-libary/compare/v0.10.1...v0.10.2) (2025-03-24)

## [0.10.1](https://github.com/helium/helium-program-libary/compare/v0.10.0...v0.10.1) (2025-03-21)

# [0.10.0](https://github.com/helium/helium-program-libary/compare/v0.9.31...v0.10.0) (2025-03-20)

**Note:** Version bump only for package @helium/hpl-crons-sdk

## [0.10.13](https://github.com/helium/helium-program-libary/compare/v0.10.12...v0.10.13) (2025-05-12)

**Note:** Version bump only for package @helium/hpl-crons-sdk

## [0.10.12](https://github.com/helium/helium-program-libary/compare/v0.10.11...v0.10.12) (2025-05-05)

**Note:** Version bump only for package @helium/hpl-crons-sdk

## [0.10.11](https://github.com/helium/helium-program-libary/compare/v0.10.10...v0.10.11) (2025-04-30)

**Note:** Version bump only for package @helium/hpl-crons-sdk

## [0.10.10](https://github.com/helium/helium-program-libary/compare/v0.10.9...v0.10.10) (2025-04-30)

**Note:** Version bump only for package @helium/hpl-crons-sdk

## [0.10.9](https://github.com/helium/helium-program-libary/compare/v0.10.8...v0.10.9) (2025-04-30)

**Note:** Version bump only for package @helium/hpl-crons-sdk

## [0.10.8](https://github.com/helium/helium-program-libary/compare/v0.9.34...v0.10.8) (2025-04-29)

## [0.10.3](https://github.com/helium/helium-program-libary/compare/v0.10.2...v0.10.3) (2025-03-25)

## [0.10.2](https://github.com/helium/helium-program-libary/compare/v0.10.1...v0.10.2) (2025-03-24)

## [0.10.1](https://github.com/helium/helium-program-libary/compare/v0.10.0...v0.10.1) (2025-03-21)

# [0.10.0](https://github.com/helium/helium-program-libary/compare/v0.9.31...v0.10.0) (2025-03-20)

**Note:** Version bump only for package @helium/hpl-crons-sdk

## [0.10.7](https://github.com/helium/helium-program-libary/compare/v0.10.6...v0.10.7) (2025-04-22)

**Note:** Version bump only for package @helium/hpl-crons-sdk

## [0.10.6](https://github.com/helium/helium-program-libary/compare/v0.10.5...v0.10.6) (2025-04-08)

**Note:** Version bump only for package @helium/hpl-crons-sdk

## [0.10.5](https://github.com/helium/helium-program-libary/compare/v0.10.4...v0.10.5) (2025-04-07)

**Note:** Version bump only for package @helium/hpl-crons-sdk

## [0.10.4](https://github.com/helium/helium-program-libary/compare/v0.10.3...v0.10.4) (2025-04-07)

**Note:** Version bump only for package @helium/hpl-crons-sdk

## [0.10.3](https://github.com/helium/helium-program-libary/compare/v0.10.2...v0.10.3) (2025-03-25)

**Note:** Version bump only for package @helium/hpl-crons-sdk

## [0.10.2](https://github.com/helium/helium-program-libary/compare/v0.10.1...v0.10.2) (2025-03-24)

**Note:** Version bump only for package @helium/hpl-crons-sdk

## [0.10.1](https://github.com/helium/helium-program-libary/compare/v0.10.0...v0.10.1) (2025-03-21)

**Note:** Version bump only for package @helium/hpl-crons-sdk

# [0.10.0](https://github.com/helium/helium-program-libary/compare/v0.9.30...v0.10.0) (2025-03-20)

**Note:** Version bump only for package @helium/hpl-crons-sdk

# [0.10.0-alpha.13](https://github.com/helium/helium-program-libary/compare/v0.9.23...v0.10.0-alpha.13) (2025-02-25)

**Note:** Version bump only for package @helium/hpl-crons-sdk

# [0.10.0-alpha.12](https://github.com/helium/helium-program-libary/compare/v0.9.23...v0.10.0-alpha.12) (2025-02-25)

**Note:** Version bump only for package @helium/hpl-crons-sdk

# [0.10.0-alpha.11](https://github.com/helium/helium-program-libary/compare/v0.9.23...v0.10.0-alpha.11) (2025-02-25)

**Note:** Version bump only for package @helium/hpl-crons-sdk

# [0.10.0-alpha.10](https://github.com/helium/helium-program-libary/compare/v0.9.23...v0.10.0-alpha.10) (2025-02-25)

**Note:** Version bump only for package @helium/hpl-crons-sdk

# [0.10.0-alpha.9](https://github.com/helium/helium-program-libary/compare/v0.9.23...v0.10.0-alpha.9) (2025-02-25)

**Note:** Version bump only for package @helium/hpl-crons-sdk

# [0.10.0-alpha.8](https://github.com/helium/helium-program-libary/compare/v0.9.23...v0.10.0-alpha.8) (2025-02-25)

**Note:** Version bump only for package @helium/hpl-crons-sdk

# [0.10.0-alpha.7](https://github.com/helium/helium-program-libary/compare/v0.9.23...v0.10.0-alpha.7) (2025-02-24)

**Note:** Version bump only for package @helium/hpl-crons-sdk

# [0.10.0-alpha.6](https://github.com/helium/helium-program-libary/compare/v0.9.23...v0.10.0-alpha.6) (2025-02-24)

**Note:** Version bump only for package @helium/hpl-crons-sdk

# [0.10.0-alpha.5](https://github.com/helium/helium-program-libary/compare/v0.9.23...v0.10.0-alpha.5) (2025-02-24)

**Note:** Version bump only for package @helium/hpl-crons-sdk

# [0.10.0-alpha.4](https://github.com/helium/helium-program-libary/compare/v0.9.23...v0.10.0-alpha.4) (2025-02-24)

**Note:** Version bump only for package @helium/hpl-crons-sdk

# [0.10.0-alpha.3](https://github.com/helium/helium-program-libary/compare/v0.9.23...v0.10.0-alpha.3) (2025-02-24)

**Note:** Version bump only for package @helium/hpl-crons-sdk

# [0.10.0-alpha.2](https://github.com/helium/helium-program-libary/compare/v0.9.23...v0.10.0-alpha.2) (2025-02-24)

**Note:** Version bump only for package @helium/hpl-crons-sdk

# [0.10.0-alpha.1](https://github.com/helium/helium-program-libary/compare/v0.9.23...v0.10.0-alpha.1) (2025-02-21)

**Note:** Version bump only for package @helium/hpl-crons-sdk
