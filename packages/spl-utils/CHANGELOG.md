# Change Log

## 0.16.1

### Patch Changes

- 982493b: Breaking: callers move to the new V1 instructions: hpl-crons requeue_entity_claim_cron_v1, queue_relinquish_expired_vote_marker_v1, queue_relinquish_expired_proxy_vote_marker_v1 and return_pyth_task_v1; dc-auto-top close_auto_top_off_v1 and close_legacy_auto_top_off_v1; tuktuk-dca check_repay_v1. The V0 instructions, and welcome-pack claim_welcome_pack_v0, stay in the IDL and fail with the new Deprecated error. close_auto_top_off_v1 also takes the top off's dca account, and fails with DcaStillOpen until close_dca_v0 closes it. start_delegation_claim_bot_v1 now accepts only the position owner; admin tools that restart a bot move to start_delegation_claim_bot_v2, which also takes the epoch tracker. Ship these packages only after the program upgrades.
- 5383b18: Sync the IDL copies with the program builds, and raise the compute unit entries to the measured maxima for the changed instructions.

## 0.16.0

### Minor Changes

- [#1382](https://github.com/helium/helium-program-library/pull/1382) [`a2c4c17`](https://github.com/helium/helium-program-library/commit/a2c4c1781fde099142fb437825df591d133cb4c3) Thanks [@bryzettler](https://github.com/bryzettler)! - DAS calls in spl-utils now retry dropped connections and 429/502/503/504 twice with backoff. spl-utils exports `withTransientRetry` and `fetchRetryingTransientErrors`, a `fetch` for read-only web3.js `Connection`s. blockchain-api uses it for the key-to-asset lookup without Postgres.

## 0.15.0

### Minor Changes

- [#1364](https://github.com/helium/helium-program-library/pull/1364) [`6a22e08`](https://github.com/helium/helium-program-library/commit/6a22e08060b9470ae65a8a447c22157f436e7973) Thanks [@bryzettler](https://github.com/bryzettler)! - Add a `signing` option to `withPriorityFees`, the batchers and `sendInstructionsWithPriorityFee`, and export `WALLET_SIGNED`. `signing` is `{ feePayer, coSigners? }`, and each signer is `"wallet"`, `"keypair"` or `{ versions }`. In the batchers, `sendInstructionsWithPriorityFee` and `resolveTxVersion`, `signing` decides the transaction version: any wallet signer caps it at v0. In `withPriorityFees`, `signing` decides only whether the loaded-accounts data size limit is derived: it is not derived when any signer is a wallet. Default change: the batchers and `sendInstructionsWithPriorityFee` read `signing` from `provider.wallet` when it is not given, so callers with an adapter wallet and no `signing` no longer get a derived data-size limit. This includes callers outside this repo, and `useAutomateHotspotClaims` in `@helium/automation-hooks`. `deriveLoadedAccountsDataSizeLimit` is deprecated, and the packer no longer scales the table CU bound by `computeScaleUp`.

### Patch Changes

- [#1364](https://github.com/helium/helium-program-library/pull/1364) [`c0235ed`](https://github.com/helium/helium-program-library/commit/c0235ed8d17e48cd9177dcfd3635352bde70582c) Thanks [@bryzettler](https://github.com/bryzettler)! - `batchParallelInstructionsWithPriorityFee` now passes `extraSigners` to the batcher, so it signs each transaction with the extra signers its instructions need.

## 0.14.3

### Patch Changes

- [#1360](https://github.com/helium/helium-program-library/pull/1360) [`ce2c2e5`](https://github.com/helium/helium-program-library/commit/ce2c2e5ad0907999fb5b5ffd2ae89e2a67c5743b) Thanks [@bryzettler](https://github.com/bryzettler)! - Point `HELIUM_COMMON_LUT` at `Gfnhg9cf97YGLxvHK785zuK5GKEuBw8Y1W1YPo1i3QjL`. It holds the 53 addresses of `43eY9L2spbM2b1MPDFFBStUiFGt29ziZ1nc1xbpzsfVt` at the same indexes, plus the hpl-crons `queue_authority` PDA at index 53.

## 0.14.2

### Patch Changes

- [#1357](https://github.com/helium/helium-program-library/pull/1357) [`efbc00f`](https://github.com/helium/helium-program-library/commit/efbc00f50e051366b2186b722d187312dfb12f18) Thanks [@bryzettler](https://github.com/bryzettler)! - Cap the `getRecentPrioritizationFees` fallback of `estimatePrioritizationFee` at `maxPriorityFee`, as the `getPriorityFeeEstimate` path already does.

## 0.14.1

### Patch Changes

- [#1354](https://github.com/helium/helium-program-library/pull/1354) [`5130be3`](https://github.com/helium/helium-program-library/commit/5130be3537db5c7d75b366eb6b52bbbfd728e297) Thanks [@bryzettler](https://github.com/bryzettler)! - Raise the compute unit table rows of six instructions that dequeue a task (`dc_auto_top`, `hpl_crons`, `mini_fanout`, `tuktuk_dca`) to the highest measured sample.

## 0.14.0

### Minor Changes

- [#1345](https://github.com/helium/helium-program-library/pull/1345) [`0888cd5`](https://github.com/helium/helium-program-library/commit/0888cd5ccae217e3b4c07e18459cc9f6ef2dbfc0) Thanks [@bryzettler](https://github.com/bryzettler)! - Move from `@coral-xyz/anchor` to `@anchor-lang/core` 0.31.2, the package Anchor now publishes its TypeScript client under. When a transaction lands and then fails, `sendAndConfirm` and `sendAll` now throw a `SendTransactionError` that holds the program logs and the original error message. Errors from `simulate` now also hold the program logs. With `@solana/web3.js` 1.92 or later, 0.31.1 lost them. Preflight failures are unchanged. `sendAndConfirm` and `sendAll` now fetch the blockhash at `commitment` when `preflightCommitment` is not set. SDK functions typed on `Program` reject a `Program` built from `@coral-xyz/anchor`, so consumers must import `Program` from `@anchor-lang/core`. A provider or IDL from either package is accepted. A pnpm or npm override can alias `@coral-xyz/anchor@^0.31` to `npm:@anchor-lang/core@0.31.2`. This override puts third-party SDKs on the same 0.31.2 code. Under npm, or pnpm with `node-linker=hoisted`, the override installs a second copy of the module, and `setProvider` state and `instanceof` checks do not cross between the two package names. Under the default pnpm linker, both names load one copy.

- [#1345](https://github.com/helium/helium-program-library/pull/1345) [`4dbe762`](https://github.com/helium/helium-program-library/commit/4dbe762512abea5d53f4ca59d96385a158c7f283) Thanks [@bryzettler](https://github.com/bryzettler)! - `@helium/spl-utils` now builds v1 transactions when the node and a keypair-backed signer support them. Wallet adapters stay on v0 unless a per-call `version` forces a version. `HPL_TX_VERSION=v0` forces v0. `HPL_TX_VERSION=v1` skips node detection, but a signer without v1 support still gets v0. Any `HPL_TX_VERSION` value other than `v0`, `v1` or `auto` throws. `sendInstructions` falls back to v0 when the instructions exceed the v1 limits, and takes an optional `version`. The batchers pick v1 or v0 for each transaction. Both batchers now throw when a single instruction group fits in no transaction version, instead of sending an oversize transaction. The `executeRemoteTxn` family, `executeBig`, `BigInstructionResult`, `sendMultipleInstructions` and `createNft` are no longer exported; `createNft` moved to the tests. `stringToTransaction` and `bufferToTransaction` are deprecated. `createAtaAndMint` and `createAtaAndTransfer` now honour only `commitment` from their `ConfirmOptions`. `mintTo`, `createMint` and `createAtaAndMint` now send through `sendInstructions` with preflight skipped. `@helium/sus` now simulates and prices v1 transactions. `TransactionCompletionQueue` now removes its websocket signature subscription when a confirmation wait resolves, fails or times out, instead of leaving it open on the shared connection. `bulkSendTransactions` and `bulkSendRawTransactions` no longer resend a transaction with an unsigned required signer until expiry. They send the signed ones, then throw "Missing signature for public key …". When an on-chain failure or blockhash expiry ends the call first, its error also names the missing signers found so far. `@helium/distributor-oracle` `minRent` now rejects, and does not cache, a rent of 0 from an RPC error body.

### Patch Changes

- [#1345](https://github.com/helium/helium-program-library/pull/1345) [`6f11300`](https://github.com/helium/helium-program-library/commit/6f11300031422e9468dc9c0ad813fad9eaa76d3c) Thanks [@bryzettler](https://github.com/bryzettler)! - `bulkSendTransactions` and `bulkSendRawTransactions` now throw a `BulkSendError` for an on-chain failure, a missing signer, or any error after a transaction landed. Its `landedSignatures` field lists the signatures of the transactions that landed before the throw, ordered by confirmation, so a caller can skip them on a resend. Read the field instead of using `instanceof`, because the CJS and ESM builds each define the class. The message keeps its old text. When an on-chain failure or blockhash expiry ends the call and a required signer is missing, the message names the failure, then the missing signers found so far. The original error is on `cause`. An error thrown before anything landed and with no missing signer is rethrown unchanged. `sendInstructions` throws it, with no landed signatures, for a missing signer. `onProgress` in `bulkSendTransactions` now counts only the transactions it sends in `totalTxs`, like `bulkSendRawTransactions`.

- [#1345](https://github.com/helium/helium-program-library/pull/1345) [`a9b1301`](https://github.com/helium/helium-program-library/commit/a9b13019bb52e8e9015f3fcfaabb4308c8aeddc6) Thanks [@bryzettler](https://github.com/bryzettler)! - Regenerate the bundled helium_entity_manager IDL that `fetchBackwardsCompatibleIdl` falls back to, so it matches the program (adds `serial` on `WifiInfoV0`), and add an `update-hem-idl` script that rebuilds it from the program.

- Updated dependencies [[`9f99b45`](https://github.com/helium/helium-program-library/commit/9f99b458c442cd11909e7fccb4db33f373c33c8b), [`0888cd5`](https://github.com/helium/helium-program-library/commit/0888cd5ccae217e3b4c07e18459cc9f6ef2dbfc0), [`4dbe762`](https://github.com/helium/helium-program-library/commit/4dbe762512abea5d53f4ca59d96385a158c7f283)]:
  - @helium/account-fetch-cache@0.11.17
  - @helium/anchor-resolvers@0.12.0

## 0.13.5

### Patch Changes

- [#1340](https://github.com/helium/helium-program-library/pull/1340) [`6382fde`](https://github.com/helium/helium-program-library/commit/6382fde9a155564851b6096a2bc698759b4c4977) Thanks [@madninja](https://github.com/madninja)! - Add `close_carrier_v0` and `close_incentive_program_v0` to `mobile-entity-manager`, and fix `swap_carrier_stake` to record the escrow it moves the stake to.

  A carrier had no way to release its stake. `revoke_carrier_v0` only sets `approved = false`, and `swap_carrier_stake` is a collateral migration rather than a release: it returns the legacy DNT stake and posts `CARRIER_STAKE_AMOUNT` of HNT in the same instruction, so the collateral posted never falls.

  `close_carrier_v0` transfers the escrow out, closes it, and closes the `CarrierV0`. It is signed by `sub_dao.authority`, matching approve and revoke, while `destination` is constrained to a token account owned by `carrier.update_authority`, so retiring a carrier cannot move its stake anywhere the carrier does not control. `!carrier.approved` is required. Close every `IncentiveEscrowProgramV0` under a carrier before the carrier itself: they are reached through the `CarrierV0` and cannot be closed once it is gone.

  `close_incentive_program_v0` retires an incentive escrow program whose window has passed, signed by `issuing_authority`.

  `swap_carrier_stake` previously left `carrier.escrow` naming the account it had just closed, which put the new stake beyond the reach of any instruction that resolves the escrow through that field. It now records the new escrow.

## 0.13.4

### Patch Changes

- [#1332](https://github.com/helium/helium-program-library/pull/1332) [`d5f9a16`](https://github.com/helium/helium-program-library/commit/d5f9a167e99ee6797c31e0b91359d7993cb06305) Thanks [@madninja](https://github.com/madninja)! - Run a DCA's swap through tuktuk-dca rather than as an instruction `run_task_v0` invokes directly. `run_task_v0` reads the return data slot after each instruction it invokes and, when the program it invoked is the one that set it, requires the bytes to be a `RunTaskReturnV0`; a Jupiter route sets its own eight-byte out-amount, so a route invoked directly fails the run with `BorshIoError` after the swap has already executed. The new `swap_v0` CPIs a callee pinned by address, which makes the swap program a child whose return data `run_task_v0` ignores, leaving `check_repay_v0` as the only return the run makes. Adds the `swap_v0` instruction.

## 0.13.3

### Patch Changes

- [#1299](https://github.com/helium/helium-program-library/pull/1299) [`991210f`](https://github.com/helium/helium-program-library/commit/991210f9290d8fc97166722489ca511dbbb8194e) Thanks [@bryzettler](https://github.com/bryzettler)! - Request `maxSupportedTransactionVersion: 1` on getTransaction / getTransactions / getParsedTransaction(s) calls and bump @solana/web3.js to 1.99.0 so version 1 transactions decode after Agave 4.2.

## 0.13.2

### Patch Changes

- [#1286](https://github.com/helium/helium-program-library/pull/1286) [`d7b31af`](https://github.com/helium/helium-program-library/commit/d7b31afab5d4441db2a461dddec31d37c4e6e8c7) Thanks [@bryzettler](https://github.com/bryzettler)! - Size every Jito bundle producer's compute unit limits from the static CU table.
  Standalone simulation cannot see the state earlier transactions in a bundle
  leave behind, so a later claim or delegate transaction could exceed its limit
  and fail the bundle with `ProgramFailedToComplete`. `buildVersionedTransaction`
  and `buildBatchedTransactions` take `useTableComputeUnits`, on by default for
  batched builds, and the governance bundle endpoints (claim, delegate,
  undelegate, vote, relinquish, proxy assign and unassign, create position) use
  it. `tableComputeUnitsForInstructions` gains `throwOnMiss`, so a bundle
  carrying an untabled instruction fails the build naming the missing key instead
  of quietly requesting 1.4M CU. The table gains mainnet-measured entries for the
  nft_proxy, hpl_crons vote-queue and voter_stake_registry expired-vote
  instructions, and re-measures `vote_v0` and `relinquish_vote_v1` from mainnet.

## 0.13.1

### Patch Changes

- [#1276](https://github.com/helium/helium-program-library/pull/1276) [`d917896`](https://github.com/helium/helium-program-library/commit/d917896aeb9defe0a67fe293451ecdb1e9c00418) Thanks [@bryzettler](https://github.com/bryzettler)! - Add `deriveLoadedAccountsDataSizeLimit` opt-out to `withPriorityFees` and `batchInstructionsToTxsWithPriorityFee`, and disable sim-derived loaded-accounts-data-size limits on wallet-signed transactions in blockchain-api, distributor-oracle, and voter-stake-registry-hooks. Wallets append guard instructions (Lighthouse) after sizing, which exceeded the derived limit and failed with `MaxLoadedAccountsDataSizeExceeded`.

## 0.13.0

### Minor Changes

- [#1207](https://github.com/helium/helium-program-library/pull/1207) [`580baa2`](https://github.com/helium/helium-program-library/commit/580baa257ffcc4ce593d9caeba9d096ba9a288a1) Thanks [@bryzettler](https://github.com/bryzettler)! - Migrate to Pyth pro (sponsored push) HNT price feed. The HNT feed constant now points at the pro feed account `He5mhwVQQNvjFxqjEjFDb7enJWFwFJ7Rq7zknqBz89A5`; Hermes ephemeral price updates are no longer fetched or posted — the `priceUpdates` return field and `PYTH_HERMES_URL` exports are removed. No Pyth configuration is needed by consumers; the returned `{txs}` shape is unchanged.

## 0.12.0

### Minor Changes

- [#1201](https://github.com/helium/helium-program-library/pull/1201) [`c6e759e`](https://github.com/helium/helium-program-library/commit/c6e759e421db942e69d6ad357c65d735e0ca2bae) Thanks [@bryzettler](https://github.com/bryzettler)! - Add a measured compute-unit table (`computeUnitTable`) and CU sampler, and use them in `sendInstructionsWithPriorityFee`/transaction building to set tight per-instruction compute budgets instead of fixed limits, reducing CU price paid under SIMD-0553.

  New exports for consumers building their own transactions: `estimateComputeBudget`, `prependComputeBudgetIxs`, `setLoadedAccountsDataSizeLimit`, `tableComputeUnitsForInstructions`, `MAX_COMPUTE_UNITS`, `DEFAULT_LOADED_ACCOUNTS_DATA_SIZE_LIMIT`, and the `COMPUTE_BUDGET_IX_*` instruction discriminants. Also adds `sample-cu` and `check-cu-table` scripts for regenerating and validating the table against real traffic.

## 0.11.18

### Patch Changes

- [#1237](https://github.com/helium/helium-program-library/pull/1237) [`bc60ae4`](https://github.com/helium/helium-program-library/commit/bc60ae4c5564a560de1bda46df76c269d90a1d98) Thanks [@bryzettler](https://github.com/bryzettler)! - Fix batchInstructionsToTxsWithPriorityFee mutating the caller's instruction group arrays when starting a new transaction after overflow, which corrupted groups across repeated batch calls and produced oversized transactions. Also catch simulateTransaction rejections in estimateComputeUnits and fall back to max compute units instead of propagating the error.

## 0.11.17

### Patch Changes

- [#1171](https://github.com/helium/helium-program-library/pull/1171) [`97e4704`](https://github.com/helium/helium-program-library/commit/97e4704468ea44b153451b4e0a620db553f188bc) Thanks [@bryzettler](https://github.com/bryzettler)! - Fix Sentry errors with accurate fee calculations and ATA checks, and enrich actionMetadata with hotspot names, split details, and estimated pending rewards

All notable changes to this project will be documented in this file.
See [Conventional Commits](https://conventionalcommits.org) for commit guidelines.

## [0.11.16](https://github.com/helium/helium-program-library/compare/v0.11.15...v0.11.16) (2026-03-31)

**Note:** Version bump only for package @helium/spl-utils

## [0.11.15](https://github.com/helium/helium-program-library/compare/v0.11.14...v0.11.15) (2026-03-27)

**Note:** Version bump only for package @helium/spl-utils

## [0.11.14](https://github.com/helium/helium-program-library/compare/v0.11.13...v0.11.14) (2026-03-24)

**Note:** Version bump only for package @helium/spl-utils

## [0.11.13](https://github.com/helium/helium-program-library/compare/v0.11.12...v0.11.13) (2026-03-19)

**Note:** Version bump only for package @helium/spl-utils

## [0.11.12](https://github.com/helium/helium-program-library/compare/v0.11.11...v0.11.12) (2026-03-17)

**Note:** Version bump only for package @helium/spl-utils

## [0.11.11](https://github.com/helium/helium-program-library/compare/v0.11.10...v0.11.11) (2026-02-11)

**Note:** Version bump only for package @helium/spl-utils

## [0.11.10](https://github.com/helium/helium-program-library/compare/v0.11.9...v0.11.10) (2026-02-04)

**Note:** Version bump only for package @helium/spl-utils

## [0.11.9](https://github.com/helium/helium-program-library/compare/v0.11.8...v0.11.9) (2026-02-03)

**Note:** Version bump only for package @helium/spl-utils

## [0.11.8](https://github.com/helium/helium-program-library/compare/v0.11.7...v0.11.8) (2026-01-30)

**Note:** Version bump only for package @helium/spl-utils

## [0.11.7](https://github.com/helium/helium-program-library/compare/v0.11.6...v0.11.7) (2025-12-16)

**Note:** Version bump only for package @helium/spl-utils

## [0.11.6](https://github.com/helium/helium-program-library/compare/v0.11.5...v0.11.6) (2025-10-27)

**Note:** Version bump only for package @helium/spl-utils

## [0.11.5](https://github.com/helium/helium-program-library/compare/v0.11.4...v0.11.5) (2025-10-13)

**Note:** Version bump only for package @helium/spl-utils

## [0.11.4](https://github.com/helium/helium-program-library/compare/v0.11.3...v0.11.4) (2025-09-22)

**Note:** Version bump only for package @helium/spl-utils

## [0.11.3](https://github.com/helium/helium-program-library/compare/v0.11.2...v0.11.3) (2025-09-18)

**Note:** Version bump only for package @helium/spl-utils

## [0.11.2](https://github.com/helium/helium-program-library/compare/v0.11.1...v0.11.2) (2025-09-18)

**Note:** Version bump only for package @helium/spl-utils

## [0.11.1](https://github.com/helium/helium-program-library/compare/v0.11.0...v0.11.1) (2025-09-18)

**Note:** Version bump only for package @helium/spl-utils

# [0.11.0](https://github.com/helium/helium-program-library/compare/v0.10.35...v0.11.0) (2025-09-17)

**Note:** Version bump only for package @helium/spl-utils

## [0.10.35](https://github.com/helium/helium-program-library/compare/v0.10.34...v0.10.35) (2025-08-19)

**Note:** Version bump only for package @helium/spl-utils

## [0.10.34](https://github.com/helium/helium-program-library/compare/v0.10.33...v0.10.34) (2025-08-05)

**Note:** Version bump only for package @helium/spl-utils

## [0.10.33](https://github.com/helium/helium-program-library/compare/v0.10.32...v0.10.33) (2025-08-01)

**Note:** Version bump only for package @helium/spl-utils

## [0.10.32](https://github.com/helium/helium-program-library/compare/v0.10.31...v0.10.32) (2025-08-01)

**Note:** Version bump only for package @helium/spl-utils

## [0.10.31](https://github.com/helium/helium-program-library/compare/v0.10.30...v0.10.31) (2025-08-01)

**Note:** Version bump only for package @helium/spl-utils

## [0.10.30](https://github.com/helium/helium-program-library/compare/v0.10.29...v0.10.30) (2025-07-16)

**Note:** Version bump only for package @helium/spl-utils

## [0.10.29](https://github.com/helium/helium-program-library/compare/v0.10.28...v0.10.29) (2025-07-15)

**Note:** Version bump only for package @helium/spl-utils

## [0.10.28](https://github.com/helium/helium-program-library/compare/v0.10.27...v0.10.28) (2025-07-11)

**Note:** Version bump only for package @helium/spl-utils

## [0.10.27](https://github.com/helium/helium-program-library/compare/v0.10.26...v0.10.27) (2025-07-09)

**Note:** Version bump only for package @helium/spl-utils

## [0.10.26](https://github.com/helium/helium-program-library/compare/v0.10.25...v0.10.26) (2025-07-07)

**Note:** Version bump only for package @helium/spl-utils

## [0.10.25](https://github.com/helium/helium-program-library/compare/v0.10.24...v0.10.25) (2025-07-02)

**Note:** Version bump only for package @helium/spl-utils

## [0.10.24](https://github.com/helium/helium-program-library/compare/v0.10.23...v0.10.24) (2025-07-02)

**Note:** Version bump only for package @helium/spl-utils

## [0.10.23](https://github.com/helium/helium-program-library/compare/v0.10.22...v0.10.23) (2025-07-02)

**Note:** Version bump only for package @helium/spl-utils

## [0.10.22](https://github.com/helium/helium-program-library/compare/v0.10.21...v0.10.22) (2025-07-01)

**Note:** Version bump only for package @helium/spl-utils

## [0.10.21](https://github.com/helium/helium-program-library/compare/v0.10.20...v0.10.21) (2025-07-01)

**Note:** Version bump only for package @helium/spl-utils

## [0.10.20](https://github.com/helium/helium-program-library/compare/v0.10.19...v0.10.20) (2025-07-01)

**Note:** Version bump only for package @helium/spl-utils

## [0.10.19](https://github.com/helium/helium-program-library/compare/v0.10.17...v0.10.19) (2025-06-26)

**Note:** Version bump only for package @helium/spl-utils

## [0.10.18](https://github.com/helium/helium-program-library/compare/v0.10.14...v0.10.18) (2025-06-12)

**Note:** Version bump only for package @helium/spl-utils

## [0.10.17](https://github.com/helium/helium-program-library/compare/v0.10.16...v0.10.17) (2025-06-10)

**Note:** Version bump only for package @helium/spl-utils

## [0.10.16](https://github.com/helium/helium-program-library/compare/v0.10.15...v0.10.16) (2025-06-04)

**Note:** Version bump only for package @helium/spl-utils

## [0.10.15](https://github.com/helium/helium-program-library/compare/v0.10.14...v0.10.15) (2025-05-27)

**Note:** Version bump only for package @helium/spl-utils

## [0.10.14](https://github.com/helium/helium-program-library/compare/v0.9.34...v0.10.14) (2025-05-20)

## [0.10.3](https://github.com/helium/helium-program-library/compare/v0.10.2...v0.10.3) (2025-03-25)

## [0.10.2](https://github.com/helium/helium-program-library/compare/v0.10.1...v0.10.2) (2025-03-24)

## [0.10.1](https://github.com/helium/helium-program-library/compare/v0.10.0...v0.10.1) (2025-03-21)

# [0.10.0](https://github.com/helium/helium-program-library/compare/v0.9.31...v0.10.0) (2025-03-20)

**Note:** Version bump only for package @helium/spl-utils

## [0.10.13](https://github.com/helium/helium-program-library/compare/v0.10.12...v0.10.13) (2025-05-12)

**Note:** Version bump only for package @helium/spl-utils

## [0.10.12](https://github.com/helium/helium-program-library/compare/v0.10.11...v0.10.12) (2025-05-05)

**Note:** Version bump only for package @helium/spl-utils

## [0.10.11](https://github.com/helium/helium-program-library/compare/v0.10.10...v0.10.11) (2025-04-30)

**Note:** Version bump only for package @helium/spl-utils

## [0.10.10](https://github.com/helium/helium-program-library/compare/v0.10.9...v0.10.10) (2025-04-30)

**Note:** Version bump only for package @helium/spl-utils

## [0.10.9](https://github.com/helium/helium-program-library/compare/v0.10.8...v0.10.9) (2025-04-30)

**Note:** Version bump only for package @helium/spl-utils

## [0.10.8](https://github.com/helium/helium-program-library/compare/v0.9.34...v0.10.8) (2025-04-29)

## [0.10.3](https://github.com/helium/helium-program-library/compare/v0.10.2...v0.10.3) (2025-03-25)

## [0.10.2](https://github.com/helium/helium-program-library/compare/v0.10.1...v0.10.2) (2025-03-24)

## [0.10.1](https://github.com/helium/helium-program-library/compare/v0.10.0...v0.10.1) (2025-03-21)

# [0.10.0](https://github.com/helium/helium-program-library/compare/v0.9.31...v0.10.0) (2025-03-20)

**Note:** Version bump only for package @helium/spl-utils

## [0.10.7](https://github.com/helium/helium-program-library/compare/v0.10.6...v0.10.7) (2025-04-22)

**Note:** Version bump only for package @helium/spl-utils

## [0.10.6](https://github.com/helium/helium-program-library/compare/v0.10.5...v0.10.6) (2025-04-08)

**Note:** Version bump only for package @helium/spl-utils

## [0.10.5](https://github.com/helium/helium-program-library/compare/v0.10.4...v0.10.5) (2025-04-07)

## [0.9.34](https://github.com/helium/helium-program-library/compare/v0.9.33...v0.9.34) (2025-04-03)

## [0.9.33](https://github.com/helium/helium-program-library/compare/v0.9.32...v0.9.33) (2025-03-28)

## [0.9.32](https://github.com/helium/helium-program-library/compare/v0.10.3...v0.9.32) (2025-03-28)

## [0.9.31](https://github.com/helium/helium-program-library/compare/v0.9.30...v0.9.31) (2025-03-13)

**Note:** Version bump only for package @helium/spl-utils

## [0.10.4](https://github.com/helium/helium-program-library/compare/v0.10.3...v0.10.4) (2025-04-07)

**Note:** Version bump only for package @helium/spl-utils

## [0.10.3](https://github.com/helium/helium-program-library/compare/v0.10.2...v0.10.3) (2025-03-25)

**Note:** Version bump only for package @helium/spl-utils

## [0.10.2](https://github.com/helium/helium-program-library/compare/v0.10.1...v0.10.2) (2025-03-24)

**Note:** Version bump only for package @helium/spl-utils

## [0.10.1](https://github.com/helium/helium-program-library/compare/v0.10.0...v0.10.1) (2025-03-21)

**Note:** Version bump only for package @helium/spl-utils

# [0.10.0](https://github.com/helium/helium-program-library/compare/v0.9.30...v0.10.0) (2025-03-20)

**Note:** Version bump only for package @helium/spl-utils

## [0.9.31](https://github.com/helium/helium-program-library/compare/v0.9.30...v0.9.31) (2025-03-13)

**Note:** Version bump only for package @helium/spl-utils

## [0.9.30](https://github.com/helium/helium-program-library/compare/v0.9.29...v0.9.30) (2025-03-06)

**Note:** Version bump only for package @helium/spl-utils

## [0.9.29](https://github.com/helium/helium-program-library/compare/v0.9.28...v0.9.29) (2025-03-05)

**Note:** Version bump only for package @helium/spl-utils

## [0.9.28](https://github.com/helium/helium-program-library/compare/v0.9.27...v0.9.28) (2025-03-05)

**Note:** Version bump only for package @helium/spl-utils

## [0.9.27](https://github.com/helium/helium-program-library/compare/v0.9.26...v0.9.27) (2025-03-04)

**Note:** Version bump only for package @helium/spl-utils

## [0.9.26](https://github.com/helium/helium-program-library/compare/v0.9.25...v0.9.26) (2025-03-03)

**Note:** Version bump only for package @helium/spl-utils

## [0.9.25](https://github.com/helium/helium-program-library/compare/v0.9.23...v0.9.25) (2025-02-28)

**Note:** Version bump only for package @helium/spl-utils

## [0.9.24](https://github.com/helium/helium-program-library/compare/v0.9.23...v0.9.24) (2025-02-26)

**Note:** Version bump only for package @helium/spl-utils

## [0.9.24-alpha.0](https://github.com/helium/helium-program-library/compare/v0.9.23...v0.9.24-alpha.0) (2025-02-03)

**Note:** Version bump only for package @helium/spl-utils

## [0.9.23](https://github.com/helium/helium-program-library/compare/v0.9.22...v0.9.23) (2025-01-31)

**Note:** Version bump only for package @helium/spl-utils

## [0.9.22](https://github.com/helium/helium-program-library/compare/v0.9.21...v0.9.22) (2025-01-30)

**Note:** Version bump only for package @helium/spl-utils

## [0.9.21](https://github.com/helium/helium-program-library/compare/v0.9.20...v0.9.21) (2025-01-30)

**Note:** Version bump only for package @helium/spl-utils

## [0.9.20](https://github.com/helium/helium-program-library/compare/v0.9.19...v0.9.20) (2025-01-30)

**Note:** Version bump only for package @helium/spl-utils

## [0.9.19](https://github.com/helium/helium-program-library/compare/v0.9.16...v0.9.19) (2025-01-07)

**Note:** Version bump only for package @helium/spl-utils

## [0.9.18](https://github.com/helium/helium-program-library/compare/v0.9.12...v0.9.18) (2024-12-10)

**Note:** Version bump only for package @helium/spl-utils

## [0.9.17](https://github.com/helium/helium-program-library/compare/v0.9.12...v0.9.17) (2024-12-10)

**Note:** Version bump only for package @helium/spl-utils

## [0.9.16](https://github.com/helium/helium-program-library/compare/v0.9.15...v0.9.16) (2024-12-09)

**Note:** Version bump only for package @helium/spl-utils

## [0.9.15](https://github.com/helium/helium-program-library/compare/v0.9.14...v0.9.15) (2024-11-20)

**Note:** Version bump only for package @helium/spl-utils

## [0.9.14](https://github.com/helium/helium-program-library/compare/v0.9.12...v0.9.14) (2024-11-20)

**Note:** Version bump only for package @helium/spl-utils

## [0.9.13](https://github.com/helium/helium-program-library/compare/v0.9.12...v0.9.13) (2024-11-18)

**Note:** Version bump only for package @helium/spl-utils

## [0.9.12](https://github.com/helium/helium-program-library/compare/v0.9.2...v0.9.12) (2024-10-29)

**Note:** Version bump only for package @helium/spl-utils

## [0.9.11](https://github.com/helium/helium-program-library/compare/v0.9.2...v0.9.11) (2024-10-29)

**Note:** Version bump only for package @helium/spl-utils

## [0.9.10](https://github.com/helium/helium-program-library/compare/v0.9.8...v0.9.10) (2024-10-28)

**Note:** Version bump only for package @helium/spl-utils

## [0.9.9](https://github.com/helium/helium-program-library/compare/v0.9.2...v0.9.9) (2024-10-28)

**Note:** Version bump only for package @helium/spl-utils

## [0.9.8](https://github.com/helium/helium-program-library/compare/v0.9.7...v0.9.8) (2024-10-23)

**Note:** Version bump only for package @helium/spl-utils

## [0.9.7](https://github.com/helium/helium-program-library/compare/v0.9.5...v0.9.7) (2024-10-04)

**Note:** Version bump only for package @helium/spl-utils

## [0.9.6](https://github.com/helium/helium-program-library/compare/v0.9.2...v0.9.6) (2024-09-16)

**Note:** Version bump only for package @helium/spl-utils

## [0.9.5](https://github.com/helium/helium-program-library/compare/v0.9.2...v0.9.5) (2024-09-10)

**Note:** Version bump only for package @helium/spl-utils

## [0.9.4](https://github.com/helium/helium-program-library/compare/v0.9.0-alpha.9...v0.9.4) (2024-08-09)

**Note:** Version bump only for package @helium/spl-utils

## [0.9.3](https://github.com/helium/helium-program-library/compare/v0.9.0-alpha.9...v0.9.3) (2024-08-09)

**Note:** Version bump only for package @helium/spl-utils

## [0.9.2](https://github.com/helium/helium-program-library/compare/v0.9.1...v0.9.2) (2024-08-01)

**Note:** Version bump only for package @helium/spl-utils

## [0.9.1](https://github.com/helium/helium-program-library/compare/v0.9.0...v0.9.1) (2024-07-30)

**Note:** Version bump only for package @helium/spl-utils

# [0.9.0](https://github.com/helium/helium-program-library/compare/v0.8.8...v0.9.0) (2024-07-30)

# [0.9.0-alpha.9](https://github.com/helium/helium-program-library/compare/v0.9.0-alpha.8...v0.9.0-alpha.9) (2024-07-25)

# [0.9.0-alpha.8](https://github.com/helium/helium-program-library/compare/v0.9.0-alpha.7...v0.9.0-alpha.8) (2024-07-25)

# [0.9.0-alpha.7](https://github.com/helium/helium-program-library/compare/v0.9.0-alpha.6...v0.9.0-alpha.7) (2024-07-24)

# [0.9.0-alpha.5](https://github.com/helium/helium-program-library/compare/v0.9.0-alpha.4...v0.9.0-alpha.5) (2024-07-16)

# [0.9.0-alpha.4](https://github.com/helium/helium-program-library/compare/v0.9.0-alpha.3...v0.9.0-alpha.4) (2024-07-16)

# [0.9.0-alpha.2](https://github.com/helium/helium-program-library/compare/v0.9.0-alpha.1...v0.9.0-alpha.2) (2024-07-03)

# [0.9.0-alpha.1](https://github.com/helium/helium-program-library/compare/v0.9.0-alpha.0...v0.9.0-alpha.1) (2024-07-03)

# [0.9.0-alpha.0](https://github.com/helium/helium-program-library/compare/v0.8.6...v0.9.0-alpha.0) (2024-06-27)

**Note:** Version bump only for package @helium/spl-utils

# [0.9.0-alpha.9](https://github.com/helium/helium-program-library/compare/v0.9.0-alpha.8...v0.9.0-alpha.9) (2024-07-25)

**Note:** Version bump only for package @helium/spl-utils

# [0.9.0-alpha.8](https://github.com/helium/helium-program-library/compare/v0.9.0-alpha.7...v0.9.0-alpha.8) (2024-07-25)

**Note:** Version bump only for package @helium/spl-utils

# [0.9.0-alpha.7](https://github.com/helium/helium-program-library/compare/v0.9.0-alpha.6...v0.9.0-alpha.7) (2024-07-24)

**Note:** Version bump only for package @helium/spl-utils

# [0.9.0-alpha.6](https://github.com/helium/helium-program-library/compare/v0.9.0-alpha.5...v0.9.0-alpha.6) (2024-07-24)

**Note:** Version bump only for package @helium/spl-utils

## [0.8.6](https://github.com/helium/helium-program-library/compare/v0.8.5...v0.8.6) (2024-06-25)

**Note:** Version bump only for package @helium/spl-utils

## [0.8.5](https://github.com/helium/helium-program-library/compare/v0.8.4...v0.8.5) (2024-06-25)

**Note:** Version bump only for package @helium/spl-utils

## [0.8.4](https://github.com/helium/helium-program-library/compare/v0.8.3...v0.8.4) (2024-06-25)

**Note:** Version bump only for package @helium/spl-utils

## [0.8.3](https://github.com/helium/helium-program-library/compare/v0.8.2...v0.8.3) (2024-06-24)

**Note:** Version bump only for package @helium/spl-utils

## [0.8.2](https://github.com/helium/helium-program-library/compare/v0.8.1...v0.8.2) (2024-06-18)

**Note:** Version bump only for package @helium/spl-utils

## [0.8.1](https://github.com/helium/helium-program-library/compare/v0.7.17...v0.8.1) (2024-06-18)

**Note:** Version bump only for package @helium/spl-utils

# [0.8.0](https://github.com/helium/helium-program-library/compare/v0.7.17...v0.8.0) (2024-06-18)

**Note:** Version bump only for package @helium/spl-utils

## [0.7.17](https://github.com/helium/helium-program-library/compare/v0.7.16...v0.7.17) (2024-06-05)

**Note:** Version bump only for package @helium/spl-utils

## [0.7.16](https://github.com/helium/helium-program-library/compare/v0.7.12...v0.7.16) (2024-06-05)

**Note:** Version bump only for package @helium/spl-utils

## [0.7.15](https://github.com/helium/helium-program-library/compare/v0.7.12...v0.7.15) (2024-06-05)

**Note:** Version bump only for package @helium/spl-utils

## [0.7.14](https://github.com/helium/helium-program-library/compare/v0.7.12...v0.7.14) (2024-05-08)

**Note:** Version bump only for package @helium/spl-utils

## [0.7.13](https://github.com/helium/helium-program-library/compare/v0.7.12...v0.7.13) (2024-05-08)

**Note:** Version bump only for package @helium/spl-utils

## [0.7.12](https://github.com/helium/helium-program-library/compare/v0.7.11...v0.7.12) (2024-04-30)

**Note:** Version bump only for package @helium/spl-utils

## [0.7.11](https://github.com/helium/helium-program-library/compare/v0.7.10...v0.7.11) (2024-04-29)

**Note:** Version bump only for package @helium/spl-utils

## [0.7.10](https://github.com/helium/helium-program-library/compare/v0.7.9...v0.7.10) (2024-04-19)

**Note:** Version bump only for package @helium/spl-utils

## [0.7.9](https://github.com/helium/helium-program-library/compare/v0.7.8...v0.7.9) (2024-04-18)

**Note:** Version bump only for package @helium/spl-utils

## [0.7.8](https://github.com/helium/helium-program-library/compare/v0.7.7...v0.7.8) (2024-04-18)

**Note:** Version bump only for package @helium/spl-utils

## [0.7.7](https://github.com/helium/helium-program-library/compare/v0.7.6...v0.7.7) (2024-04-15)

**Note:** Version bump only for package @helium/spl-utils

## [0.7.6](https://github.com/helium/helium-program-library/compare/v0.7.5...v0.7.6) (2024-04-10)

**Note:** Version bump only for package @helium/spl-utils

## [0.7.5](https://github.com/helium/helium-program-library/compare/v0.7.4...v0.7.5) (2024-04-10)

**Note:** Version bump only for package @helium/spl-utils

## [0.7.4](https://github.com/helium/helium-program-library/compare/v0.7.3...v0.7.4) (2024-04-10)

**Note:** Version bump only for package @helium/spl-utils

## [0.7.3](https://github.com/helium/helium-program-library/compare/v0.7.2...v0.7.3) (2024-04-04)

**Note:** Version bump only for package @helium/spl-utils

## [0.7.2](https://github.com/helium/helium-program-library/compare/v0.7.1...v0.7.2) (2024-04-04)

**Note:** Version bump only for package @helium/spl-utils

## [0.7.1](https://github.com/helium/helium-program-library/compare/v0.7.0...v0.7.1) (2024-04-02)

**Note:** Version bump only for package @helium/spl-utils

# [0.7.0](https://github.com/helium/helium-program-library/compare/v0.6.42...v0.7.0) (2024-03-29)

**Note:** Version bump only for package @helium/spl-utils

## [0.6.42](https://github.com/helium/helium-program-library/compare/v0.6.41...v0.6.42) (2024-03-19)

**Note:** Version bump only for package @helium/spl-utils

## [0.6.41](https://github.com/helium/helium-program-library/compare/v0.6.40...v0.6.41) (2024-03-18)

**Note:** Version bump only for package @helium/spl-utils

## [0.6.40](https://github.com/helium/helium-program-library/compare/v0.6.39...v0.6.40) (2024-03-18)

**Note:** Version bump only for package @helium/spl-utils

## [0.6.39](https://github.com/helium/helium-program-library/compare/v0.6.38...v0.6.39) (2024-03-13)

**Note:** Version bump only for package @helium/spl-utils

## [0.6.38](https://github.com/helium/helium-program-library/compare/v0.6.37...v0.6.38) (2024-03-11)

**Note:** Version bump only for package @helium/spl-utils

## [0.6.37](https://github.com/helium/helium-program-library/compare/v0.6.35...v0.6.37) (2024-03-11)

**Note:** Version bump only for package @helium/spl-utils

## [0.6.36](https://github.com/helium/helium-program-library/compare/v0.6.27...v0.6.36) (2024-03-08)

**Note:** Version bump only for package @helium/spl-utils

## [0.6.35](https://github.com/helium/helium-program-library/compare/v0.6.34...v0.6.35) (2024-03-04)

**Note:** Version bump only for package @helium/spl-utils

## [0.6.34](https://github.com/helium/helium-program-library/compare/v0.6.33...v0.6.34) (2024-03-04)

**Note:** Version bump only for package @helium/spl-utils

## [0.6.33](https://github.com/helium/helium-program-library/compare/v0.6.32...v0.6.33) (2024-03-01)

**Note:** Version bump only for package @helium/spl-utils

## [0.6.32](https://github.com/helium/helium-program-library/compare/v0.6.31...v0.6.32) (2024-02-28)

**Note:** Version bump only for package @helium/spl-utils

## [0.6.31](https://github.com/helium/helium-program-library/compare/v0.6.30...v0.6.31) (2024-02-28)

**Note:** Version bump only for package @helium/spl-utils

## [0.6.30](https://github.com/helium/helium-program-library/compare/v0.6.29...v0.6.30) (2024-02-22)

**Note:** Version bump only for package @helium/spl-utils

## [0.6.29](https://github.com/helium/helium-program-library/compare/v0.6.28...v0.6.29) (2024-02-06)

**Note:** Version bump only for package @helium/spl-utils

## [0.6.28](https://github.com/helium/helium-program-library/compare/v0.6.27...v0.6.28) (2024-02-06)

**Note:** Version bump only for package @helium/spl-utils

## [0.6.27](https://github.com/helium/helium-program-library/compare/v0.6.25...v0.6.27) (2024-02-01)

**Note:** Version bump only for package @helium/spl-utils

## [0.6.26](https://github.com/helium/helium-program-library/compare/v0.6.5...v0.6.26) (2024-01-31)

### Features

- **#504:** Parallelize claim delegation rewards ([#509](https://github.com/helium/helium-program-library/issues/509)) ([01b5f3d](https://github.com/helium/helium-program-library/commit/01b5f3dbd35345302e5fc6a83667b5e5e017d4ec)), closes [#504](https://github.com/helium/helium-program-library/issues/504)

## [0.6.25](https://github.com/helium/helium-program-library/compare/v0.6.24...v0.6.25) (2024-01-29)

**Note:** Version bump only for package @helium/spl-utils

## [0.6.24](https://github.com/helium/helium-program-library/compare/v0.6.23...v0.6.24) (2024-01-29)

**Note:** Version bump only for package @helium/spl-utils

## [0.6.23](https://github.com/helium/helium-program-library/compare/v0.6.20...v0.6.23) (2024-01-20)

**Note:** Version bump only for package @helium/spl-utils

## [0.6.22](https://github.com/helium/helium-program-library/compare/v0.6.5...v0.6.22) (2024-01-19)

### Features

- **#504:** Parallelize claim delegation rewards ([#509](https://github.com/helium/helium-program-library/issues/509)) ([01b5f3d](https://github.com/helium/helium-program-library/commit/01b5f3dbd35345302e5fc6a83667b5e5e017d4ec)), closes [#504](https://github.com/helium/helium-program-library/issues/504)

## [0.6.21](https://github.com/helium/helium-program-library/compare/v0.6.20...v0.6.21) (2024-01-19)

**Note:** Version bump only for package @helium/spl-utils

## [0.6.20](https://github.com/helium/helium-program-library/compare/v0.6.19...v0.6.20) (2024-01-19)

**Note:** Version bump only for package @helium/spl-utils

## [0.6.19](https://github.com/helium/helium-program-library/compare/v0.6.17...v0.6.19) (2024-01-19)

**Note:** Version bump only for package @helium/spl-utils

## [0.6.18](https://github.com/helium/helium-program-library/compare/v0.6.17...v0.6.18) (2024-01-19)

**Note:** Version bump only for package @helium/spl-utils

## [0.6.17](https://github.com/helium/helium-program-library/compare/v0.6.16...v0.6.17) (2024-01-19)

**Note:** Version bump only for package @helium/spl-utils

## [0.6.16](https://github.com/helium/helium-program-library/compare/v0.6.15...v0.6.16) (2024-01-16)

**Note:** Version bump only for package @helium/spl-utils

## [0.6.15](https://github.com/helium/helium-program-library/compare/v0.6.14...v0.6.15) (2024-01-12)

**Note:** Version bump only for package @helium/spl-utils

## [0.6.14](https://github.com/helium/helium-program-library/compare/v0.6.13...v0.6.14) (2024-01-11)

**Note:** Version bump only for package @helium/spl-utils

## [0.6.13](https://github.com/helium/helium-program-library/compare/v0.6.12...v0.6.13) (2024-01-05)

**Note:** Version bump only for package @helium/spl-utils

## [0.6.12](https://github.com/helium/helium-program-library/compare/v0.6.11...v0.6.12) (2024-01-02)

**Note:** Version bump only for package @helium/spl-utils

## [0.6.11](https://github.com/helium/helium-program-library/compare/v0.6.8...v0.6.11) (2023-12-27)

**Note:** Version bump only for package @helium/spl-utils

## [0.6.10](https://github.com/helium/helium-program-library/compare/v0.6.5...v0.6.10) (2023-12-22)

### Features

- **#504:** Parallelize claim delegation rewards ([#509](https://github.com/helium/helium-program-library/issues/509)) ([01b5f3d](https://github.com/helium/helium-program-library/commit/01b5f3dbd35345302e5fc6a83667b5e5e017d4ec)), closes [#504](https://github.com/helium/helium-program-library/issues/504)

## [0.6.9](https://github.com/helium/helium-program-library/compare/v0.6.5...v0.6.9) (2023-12-21)

### Features

- **#504:** Parallelize claim delegation rewards ([#509](https://github.com/helium/helium-program-library/issues/509)) ([01b5f3d](https://github.com/helium/helium-program-library/commit/01b5f3dbd35345302e5fc6a83667b5e5e017d4ec)), closes [#504](https://github.com/helium/helium-program-library/issues/504)

## [0.6.8](https://github.com/helium/helium-program-library/compare/v0.6.7...v0.6.8) (2023-12-21)

**Note:** Version bump only for package @helium/spl-utils

## [0.6.7](https://github.com/helium/helium-program-library/compare/v0.6.6...v0.6.7) (2023-12-19)

### Features

- **#504:** Parallelize claim delegation rewards ([#509](https://github.com/helium/helium-program-library/issues/509)) ([01b5f3d](https://github.com/helium/helium-program-library/commit/01b5f3dbd35345302e5fc6a83667b5e5e017d4ec)), closes [#504](https://github.com/helium/helium-program-library/issues/504)

## [0.6.6](https://github.com/helium/helium-program-library/compare/v0.6.5...v0.6.6) (2023-12-13)

**Note:** Version bump only for package @helium/spl-utils

## [0.6.5](https://github.com/helium/helium-program-library/compare/v0.6.2...v0.6.5) (2023-12-08)

**Note:** Version bump only for package @helium/spl-utils

## [0.6.4](https://github.com/helium/helium-program-library/compare/v0.6.0...v0.6.4) (2023-12-06)

**Note:** Version bump only for package @helium/spl-utils

## [0.6.3](https://github.com/helium/helium-program-library/compare/v0.6.0...v0.6.3) (2023-12-01)

**Note:** Version bump only for package @helium/spl-utils

## [0.6.2](https://github.com/helium/helium-program-library/compare/v0.6.1...v0.6.2) (2023-11-17)

**Note:** Version bump only for package @helium/spl-utils

## [0.6.1](https://github.com/helium/helium-program-library/compare/v0.6.0...v0.6.1) (2023-11-10)

**Note:** Version bump only for package @helium/spl-utils

# [0.6.0](https://github.com/helium/helium-program-library/compare/v0.5.0...v0.6.0) (2023-11-10)

**Note:** Version bump only for package @helium/spl-utils

# [0.5.0](https://github.com/helium/helium-program-library/compare/v0.4.6...v0.5.0) (2023-11-09)

**Note:** Version bump only for package @helium/spl-utils

## [0.4.6](https://github.com/helium/helium-program-library/compare/v0.4.5...v0.4.6) (2023-11-07)

**Note:** Version bump only for package @helium/spl-utils

## [0.4.5](https://github.com/helium/helium-program-library/compare/v0.4.4...v0.4.5) (2023-11-07)

**Note:** Version bump only for package @helium/spl-utils

## [0.4.4](https://github.com/helium/helium-program-library/compare/v0.4.1...v0.4.4) (2023-11-07)

**Note:** Version bump only for package @helium/spl-utils

## [0.4.3](https://github.com/helium/helium-program-library/compare/v0.4.2...v0.4.3) (2023-10-26)

**Note:** Version bump only for package @helium/spl-utils

## [0.4.2](https://github.com/helium/helium-program-library/compare/v0.4.1...v0.4.2) (2023-10-19)

**Note:** Version bump only for package @helium/spl-utils

## [0.4.1](https://github.com/helium/helium-program-library/compare/v0.4.0...v0.4.1) (2023-10-12)

**Note:** Version bump only for package @helium/spl-utils

# [0.4.0](https://github.com/helium/helium-program-library/compare/v0.2.21...v0.4.0) (2023-09-22)

### Features

- **#376:** Replace lazy transactions markers with a bitmap to reclaim rent ([#380](https://github.com/helium/helium-program-library/issues/380)) ([a691257](https://github.com/helium/helium-program-library/commit/a6912570d4e3d89869cd13c5cfc8ce8c4355148e)), closes [#376](https://github.com/helium/helium-program-library/issues/376) [#376](https://github.com/helium/helium-program-library/issues/376)

## [0.3.2](https://github.com/helium/helium-program-library/compare/v0.2.21...v0.3.2) (2023-09-16)

### Features

- **#376:** Replace lazy transactions markers with a bitmap to reclaim rent ([#380](https://github.com/helium/helium-program-library/issues/380)) ([a691257](https://github.com/helium/helium-program-library/commit/a6912570d4e3d89869cd13c5cfc8ce8c4355148e)), closes [#376](https://github.com/helium/helium-program-library/issues/376) [#376](https://github.com/helium/helium-program-library/issues/376)

## [0.3.1](https://github.com/helium/helium-program-library/compare/v0.2.21...v0.3.1) (2023-09-15)

### Features

- **#376:** Replace lazy transactions markers with a bitmap to reclaim rent ([#380](https://github.com/helium/helium-program-library/issues/380)) ([a691257](https://github.com/helium/helium-program-library/commit/a6912570d4e3d89869cd13c5cfc8ce8c4355148e)), closes [#376](https://github.com/helium/helium-program-library/issues/376) [#376](https://github.com/helium/helium-program-library/issues/376)

# [0.3.0](https://github.com/helium/helium-program-library/compare/v0.2.21...v0.3.0) (2023-09-14)

### Features

- **#376:** Replace lazy transactions markers with a bitmap to reclaim rent ([#380](https://github.com/helium/helium-program-library/issues/380)) ([a691257](https://github.com/helium/helium-program-library/commit/a6912570d4e3d89869cd13c5cfc8ce8c4355148e)), closes [#376](https://github.com/helium/helium-program-library/issues/376) [#376](https://github.com/helium/helium-program-library/issues/376)

## [0.2.22](https://github.com/helium/helium-program-library/compare/v0.2.21...v0.2.22) (2023-09-13)

### Features

- **#376:** Replace lazy transactions markers with a bitmap to reclaim rent ([#380](https://github.com/helium/helium-program-library/issues/380)) ([a691257](https://github.com/helium/helium-program-library/commit/a6912570d4e3d89869cd13c5cfc8ce8c4355148e)), closes [#376](https://github.com/helium/helium-program-library/issues/376) [#376](https://github.com/helium/helium-program-library/issues/376)

## [0.2.15](https://github.com/helium/helium-program-library/compare/v0.2.14...v0.2.15) (2023-07-31)

**Note:** Version bump only for package @helium/spl-utils

## [0.2.3](https://github.com/helium/helium-program-library/compare/v0.1.5...v0.2.3) (2023-06-16)

**Note:** Version bump only for package @helium/spl-utils

## [0.2.2](https://github.com/helium/helium-program-library/compare/v0.1.5...v0.2.2) (2023-06-08)

**Note:** Version bump only for package @helium/spl-utils

## [0.2.1](https://github.com/helium/helium-program-library/compare/v0.1.5...v0.2.1) (2023-06-08)

**Note:** Version bump only for package @helium/spl-utils

# [0.2.0](https://github.com/helium/helium-program-library/compare/v0.1.5...v0.2.0) (2023-06-06)

**Note:** Version bump only for package @helium/spl-utils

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
