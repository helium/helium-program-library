# Change Log

## 0.13.0

### Minor Changes

- 982493b: Breaking: callers move to the new V1 instructions: hpl-crons requeue_entity_claim_cron_v1, queue_relinquish_expired_vote_marker_v1, queue_relinquish_expired_proxy_vote_marker_v1 and return_pyth_task_v1; dc-auto-top close_auto_top_off_v1 and close_legacy_auto_top_off_v1; tuktuk-dca check_repay_v1. The V0 instructions, and welcome-pack claim_welcome_pack_v0, stay in the IDL and fail with the new Deprecated error. close_auto_top_off_v1 also takes the top off's dca account, and fails with DcaStillOpen until close_dca_v0 closes it. start_delegation_claim_bot_v1 now accepts only the position owner; admin tools that restart a bot move to start_delegation_claim_bot_v2, which also takes the epoch tracker. Ship these packages only after the program upgrades.

### Patch Changes

- 5848f74: Update the IDLs for the new instructions, accounts, fields and errors in voter-stake-registry, helium-sub-daos, hpl-crons, mini-fanout, tuktuk-dca and dc-auto-top.
- Updated dependencies [5848f74]
- Updated dependencies [982493b]
- Updated dependencies [5383b18]
  - @helium/idls@0.13.0
  - @helium/spl-utils@0.16.1

## 0.12.2

### Patch Changes

- Updated dependencies [[`09bb2ff`](https://github.com/helium/helium-program-library/commit/09bb2ff276f4001bee96a9c9e0cf39a0a8f5b0a9), [`a2c4c17`](https://github.com/helium/helium-program-library/commit/a2c4c1781fde099142fb437825df591d133cb4c3)]:
  - @helium/idls@0.12.3
  - @helium/spl-utils@0.16.0

## 0.12.1

### Patch Changes

- Updated dependencies [[`07e6c4c`](https://github.com/helium/helium-program-library/commit/07e6c4c62a62091d290a3b10437ce4d1bcc5b12f), [`ccd06d5`](https://github.com/helium/helium-program-library/commit/ccd06d5f39e90e9f1ef6630fe7608d02f57915c1), [`c0235ed`](https://github.com/helium/helium-program-library/commit/c0235ed8d17e48cd9177dcfd3635352bde70582c), [`6a22e08`](https://github.com/helium/helium-program-library/commit/6a22e08060b9470ae65a8a447c22157f436e7973)]:
  - @helium/idls@0.12.2
  - @helium/spl-utils@0.15.0

## 0.12.0

### Minor Changes

- [#1345](https://github.com/helium/helium-program-library/pull/1345) [`0888cd5`](https://github.com/helium/helium-program-library/commit/0888cd5ccae217e3b4c07e18459cc9f6ef2dbfc0) Thanks [@bryzettler](https://github.com/bryzettler)! - Move from `@coral-xyz/anchor` to `@anchor-lang/core` 0.31.2, the package Anchor now publishes its TypeScript client under. When a transaction lands and then fails, `sendAndConfirm` and `sendAll` now throw a `SendTransactionError` that holds the program logs and the original error message. Errors from `simulate` now also hold the program logs. With `@solana/web3.js` 1.92 or later, 0.31.1 lost them. Preflight failures are unchanged. `sendAndConfirm` and `sendAll` now fetch the blockhash at `commitment` when `preflightCommitment` is not set. SDK functions typed on `Program` reject a `Program` built from `@coral-xyz/anchor`, so consumers must import `Program` from `@anchor-lang/core`. A provider or IDL from either package is accepted. A pnpm or npm override can alias `@coral-xyz/anchor@^0.31` to `npm:@anchor-lang/core@0.31.2`. This override puts third-party SDKs on the same 0.31.2 code. Under npm, or pnpm with `node-linker=hoisted`, the override installs a second copy of the module, and `setProvider` state and `instanceof` checks do not cross between the two package names. Under the default pnpm linker, both names load one copy.

### Patch Changes

- Updated dependencies [[`0888cd5`](https://github.com/helium/helium-program-library/commit/0888cd5ccae217e3b4c07e18459cc9f6ef2dbfc0), [`6f11300`](https://github.com/helium/helium-program-library/commit/6f11300031422e9468dc9c0ad813fad9eaa76d3c), [`b26c94b`](https://github.com/helium/helium-program-library/commit/b26c94b2447cdc03eb0b997e7efcae7ed2891325), [`a9b1301`](https://github.com/helium/helium-program-library/commit/a9b13019bb52e8e9015f3fcfaabb4308c8aeddc6), [`4dbe762`](https://github.com/helium/helium-program-library/commit/4dbe762512abea5d53f4ca59d96385a158c7f283)]:
  - @helium/anchor-resolvers@0.12.0
  - @helium/idls@0.12.0
  - @helium/spl-utils@0.14.0

## 0.11.18

### Patch Changes

- Updated dependencies [[`79889b1`](https://github.com/helium/helium-program-library/commit/79889b13c1cc3654fa29c02ca5d5a2fc293f0e96), [`580baa2`](https://github.com/helium/helium-program-library/commit/580baa257ffcc4ce593d9caeba9d096ba9a288a1)]:
  - @helium/idls@0.11.22
  - @helium/spl-utils@0.13.0

## 0.11.17

### Patch Changes

- Updated dependencies [[`c6e759e`](https://github.com/helium/helium-program-library/commit/c6e759e421db942e69d6ad357c65d735e0ca2bae)]:
  - @helium/spl-utils@0.12.0

All notable changes to this project will be documented in this file.
See [Conventional Commits](https://conventionalcommits.org) for commit guidelines.

## [0.11.16](https://github.com/helium/helium-program-library/compare/v0.11.15...v0.11.16) (2026-03-31)

**Note:** Version bump only for package @helium/tuktuk-dca-sdk

## [0.11.15](https://github.com/helium/helium-program-library/compare/v0.11.14...v0.11.15) (2026-03-27)

**Note:** Version bump only for package @helium/tuktuk-dca-sdk

## [0.11.14](https://github.com/helium/helium-program-library/compare/v0.11.13...v0.11.14) (2026-03-24)

**Note:** Version bump only for package @helium/tuktuk-dca-sdk

## [0.11.13](https://github.com/helium/helium-program-library/compare/v0.11.12...v0.11.13) (2026-03-19)

**Note:** Version bump only for package @helium/tuktuk-dca-sdk

## [0.11.12](https://github.com/helium/helium-program-library/compare/v0.11.11...v0.11.12) (2026-03-17)

**Note:** Version bump only for package @helium/tuktuk-dca-sdk
