# Change Log

## 0.15.0

### Minor Changes

- 5383b18: Breaking: the Database interface has a new required getKeyToAsset(address, dao) method, and getRewardableEntities and getRewardableEntitiesByDestination take an optional createIfMissing flag. The oracle now signs only for key to assets it finds in its database under the expected DAO, and verifies the on-chain remote task before it signs a tuktuk reward update.

### Patch Changes

- Updated dependencies [5383b18]
- Updated dependencies [5848f74]
- Updated dependencies [982493b]
- Updated dependencies [5383b18]
  - @helium/hpl-crons-sdk@0.16.0
  - @helium/idls@0.13.0
  - @helium/helium-sub-daos-sdk@0.13.3
  - @helium/spl-utils@0.16.1
  - @helium/helium-entity-manager-sdk@0.12.3
  - @helium/lazy-distributor-sdk@0.13.3
  - @helium/rewards-oracle-sdk@0.12.3

## 0.14.5

### Patch Changes

- Updated dependencies [[`b9f2e83`](https://github.com/helium/helium-program-library/commit/b9f2e83885bcb64d0b4303ca61110a59d732c20e), [`09bb2ff`](https://github.com/helium/helium-program-library/commit/09bb2ff276f4001bee96a9c9e0cf39a0a8f5b0a9), [`a2c4c17`](https://github.com/helium/helium-program-library/commit/a2c4c1781fde099142fb437825df591d133cb4c3)]:
  - @helium/hpl-crons-sdk@0.15.2
  - @helium/idls@0.12.3
  - @helium/spl-utils@0.16.0
  - @helium/helium-entity-manager-sdk@0.12.2
  - @helium/helium-sub-daos-sdk@0.13.2
  - @helium/lazy-distributor-sdk@0.13.2
  - @helium/rewards-oracle-sdk@0.12.2

## 0.14.4

### Patch Changes

- [#1322](https://github.com/helium/helium-program-library/pull/1322) [`96a3fb1`](https://github.com/helium/helium-program-library/commit/96a3fb1d56993cc9ee769f5f80b6c7992182cc8d) Thanks [@bryzettler](https://github.com/bryzettler)! - Move the oracle server to Fastify 5 (`fastify` ^5.12.5, `@fastify/cors` ^11.0.1)

## 0.14.3

### Patch Changes

- [#1367](https://github.com/helium/helium-program-library/pull/1367) [`e7a9362`](https://github.com/helium/helium-program-library/commit/e7a936255322fb4e4541d7b43525880a175d20fd) Thanks [@bryzettler](https://github.com/bryzettler)! - Use finalized commitment in place of confirmed now that mainnet runs Alpenglow.

## 0.14.2

### Patch Changes

- [#1364](https://github.com/helium/helium-program-library/pull/1364) [`6a22e08`](https://github.com/helium/helium-program-library/commit/6a22e08060b9470ae65a8a447c22157f436e7973) Thanks [@bryzettler](https://github.com/bryzettler)! - Declare the recipient wallet as fee payer and the oracle as a v0-only co-signer with `signing`, in place of the `version: 0` and `deriveLoadedAccountsDataSizeLimit: false` pins.

- Updated dependencies [[`07e6c4c`](https://github.com/helium/helium-program-library/commit/07e6c4c62a62091d290a3b10437ce4d1bcc5b12f), [`ccd06d5`](https://github.com/helium/helium-program-library/commit/ccd06d5f39e90e9f1ef6630fe7608d02f57915c1), [`c0235ed`](https://github.com/helium/helium-program-library/commit/c0235ed8d17e48cd9177dcfd3635352bde70582c), [`6a22e08`](https://github.com/helium/helium-program-library/commit/6a22e08060b9470ae65a8a447c22157f436e7973)]:
  - @helium/idls@0.12.2
  - @helium/spl-utils@0.15.0
  - @helium/helium-entity-manager-sdk@0.12.1
  - @helium/helium-sub-daos-sdk@0.13.1
  - @helium/hpl-crons-sdk@0.15.1
  - @helium/lazy-distributor-sdk@0.13.1
  - @helium/rewards-oracle-sdk@0.12.1

## 0.14.1

### Patch Changes

- Updated dependencies [[`5130be3`](https://github.com/helium/helium-program-library/commit/5130be3537db5c7d75b366eb6b52bbbfd728e297), [`5130be3`](https://github.com/helium/helium-program-library/commit/5130be3537db5c7d75b366eb6b52bbbfd728e297)]:
  - @helium/spl-utils@0.14.1
  - @helium/hpl-crons-sdk@0.15.0
  - @helium/idls@0.12.1

## 0.14.0

### Minor Changes

- [#1345](https://github.com/helium/helium-program-library/pull/1345) [`0888cd5`](https://github.com/helium/helium-program-library/commit/0888cd5ccae217e3b4c07e18459cc9f6ef2dbfc0) Thanks [@bryzettler](https://github.com/bryzettler)! - Move from `@coral-xyz/anchor` to `@anchor-lang/core` 0.31.2, the package Anchor now publishes its TypeScript client under. When a transaction lands and then fails, `sendAndConfirm` and `sendAll` now throw a `SendTransactionError` that holds the program logs and the original error message. Errors from `simulate` now also hold the program logs. With `@solana/web3.js` 1.92 or later, 0.31.1 lost them. Preflight failures are unchanged. `sendAndConfirm` and `sendAll` now fetch the blockhash at `commitment` when `preflightCommitment` is not set. SDK functions typed on `Program` reject a `Program` built from `@coral-xyz/anchor`, so consumers must import `Program` from `@anchor-lang/core`. A provider or IDL from either package is accepted. A pnpm or npm override can alias `@coral-xyz/anchor@^0.31` to `npm:@anchor-lang/core@0.31.2`. This override puts third-party SDKs on the same 0.31.2 code. Under npm, or pnpm with `node-linker=hoisted`, the override installs a second copy of the module, and `setProvider` state and `instanceof` checks do not cross between the two package names. Under the default pnpm linker, both names load one copy.

### Patch Changes

- [#1345](https://github.com/helium/helium-program-library/pull/1345) [`4dbe762`](https://github.com/helium/helium-program-library/commit/4dbe762512abea5d53f4ca59d96385a158c7f283) Thanks [@bryzettler](https://github.com/bryzettler)! - `@helium/spl-utils` now builds v1 transactions when the node and a keypair-backed signer support them. Wallet adapters stay on v0 unless a per-call `version` forces a version. `HPL_TX_VERSION=v0` forces v0. `HPL_TX_VERSION=v1` skips node detection, but a signer without v1 support still gets v0. Any `HPL_TX_VERSION` value other than `v0`, `v1` or `auto` throws. `sendInstructions` falls back to v0 when the instructions exceed the v1 limits, and takes an optional `version`. The batchers pick v1 or v0 for each transaction. Both batchers now throw when a single instruction group fits in no transaction version, instead of sending an oversize transaction. The `executeRemoteTxn` family, `executeBig`, `BigInstructionResult`, `sendMultipleInstructions` and `createNft` are no longer exported; `createNft` moved to the tests. `stringToTransaction` and `bufferToTransaction` are deprecated. `createAtaAndMint` and `createAtaAndTransfer` now honour only `commitment` from their `ConfirmOptions`. `mintTo`, `createMint` and `createAtaAndMint` now send through `sendInstructions` with preflight skipped. `@helium/sus` now simulates and prices v1 transactions. `TransactionCompletionQueue` now removes its websocket signature subscription when a confirmation wait resolves, fails or times out, instead of leaving it open on the shared connection. `bulkSendTransactions` and `bulkSendRawTransactions` no longer resend a transaction with an unsigned required signer until expiry. They send the signed ones, then throw "Missing signature for public key …". When an on-chain failure or blockhash expiry ends the call first, its error also names the missing signers found so far. `@helium/distributor-oracle` `minRent` now rejects, and does not cache, a rent of 0 from an RPC error body.

- Updated dependencies [[`9f99b45`](https://github.com/helium/helium-program-library/commit/9f99b458c442cd11909e7fccb4db33f373c33c8b), [`0888cd5`](https://github.com/helium/helium-program-library/commit/0888cd5ccae217e3b4c07e18459cc9f6ef2dbfc0), [`6f11300`](https://github.com/helium/helium-program-library/commit/6f11300031422e9468dc9c0ad813fad9eaa76d3c), [`7830992`](https://github.com/helium/helium-program-library/commit/78309926e86fd0de14a157d7e4c903fde04b3981), [`b26c94b`](https://github.com/helium/helium-program-library/commit/b26c94b2447cdc03eb0b997e7efcae7ed2891325), [`a9b1301`](https://github.com/helium/helium-program-library/commit/a9b13019bb52e8e9015f3fcfaabb4308c8aeddc6), [`4dbe762`](https://github.com/helium/helium-program-library/commit/4dbe762512abea5d53f4ca59d96385a158c7f283)]:
  - @helium/account-fetch-cache@0.11.17
  - @helium/helium-entity-manager-sdk@0.12.0
  - @helium/helium-sub-daos-sdk@0.13.0
  - @helium/hpl-crons-sdk@0.14.0
  - @helium/idls@0.12.0
  - @helium/lazy-distributor-sdk@0.13.0
  - @helium/rewards-oracle-sdk@0.12.0
  - @helium/spl-utils@0.14.0

## 0.13.1

### Patch Changes

- [#1306](https://github.com/helium/helium-program-library/pull/1306) [`60c388a`](https://github.com/helium/helium-program-library/commit/60c388a6754e8018eb184102768772e20fa4fa0a) Thanks [@bryzettler](https://github.com/bryzettler)! - Pass the running tuktuk task to `setCurrentRewardsWrapperV2` as a remaining account. lazy-distributor 0.3.9 requires that task to be a RemoteV0 task signed by the oracle, which binds the oracle signature to the task it was issued for and rejects it under any other task.

- Updated dependencies [[`60c388a`](https://github.com/helium/helium-program-library/commit/60c388a6754e8018eb184102768772e20fa4fa0a)]:
  - @helium/idls@0.11.28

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

### Patch Changes

- Updated dependencies [[`7d0fec1`](https://github.com/helium/helium-program-library/commit/7d0fec10a7a979d220f0062dec202ce6372d7071)]:
  - @helium/hpl-crons-sdk@0.13.0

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
  - @helium/hpl-crons-sdk@0.12.0
  - @helium/helium-sub-daos-sdk@0.12.0
  - @helium/lazy-distributor-sdk@0.12.0
  - @helium/spl-utils@0.13.3
  - @helium/helium-entity-manager-sdk@0.11.19

## 0.11.20

### Patch Changes

- [#1276](https://github.com/helium/helium-program-library/pull/1276) [`d917896`](https://github.com/helium/helium-program-library/commit/d917896aeb9defe0a67fe293451ecdb1e9c00418) Thanks [@bryzettler](https://github.com/bryzettler)! - Add `deriveLoadedAccountsDataSizeLimit` opt-out to `withPriorityFees` and `batchInstructionsToTxsWithPriorityFee`, and disable sim-derived loaded-accounts-data-size limits on wallet-signed transactions in blockchain-api, distributor-oracle, and voter-stake-registry-hooks. Wallets append guard instructions (Lighthouse) after sizing, which exceeded the derived limit and failed with `MaxLoadedAccountsDataSizeExceeded`.

- Updated dependencies [[`d917896`](https://github.com/helium/helium-program-library/commit/d917896aeb9defe0a67fe293451ecdb1e9c00418)]:
  - @helium/spl-utils@0.13.1

## 0.11.19

### Patch Changes

- Updated dependencies [[`79889b1`](https://github.com/helium/helium-program-library/commit/79889b13c1cc3654fa29c02ca5d5a2fc293f0e96), [`580baa2`](https://github.com/helium/helium-program-library/commit/580baa257ffcc4ce593d9caeba9d096ba9a288a1), [`c49ab38`](https://github.com/helium/helium-program-library/commit/c49ab38eb4a710d50bd905465e8b3041a74aeb9a)]:
  - @helium/idls@0.11.22
  - @helium/spl-utils@0.13.0
  - @helium/helium-sub-daos-sdk@0.11.19
  - @helium/helium-entity-manager-sdk@0.11.18
  - @helium/hpl-crons-sdk@0.11.19
  - @helium/lazy-distributor-sdk@0.11.18
  - @helium/rewards-oracle-sdk@0.11.18

## 0.11.18

### Patch Changes

- [`a2a5d22`](https://github.com/helium/helium-program-library/commit/a2a5d221b4bf736a7c532745f3622191c50794e1) Thanks [@bryzettler](https://github.com/bryzettler)! - Fix `/metrics` 500ing with "column reward_index.address must appear in the GROUP BY clause": the dao filter join added to `getTotalRewards` made Sequelize select the primary key and joined columns alongside the `SUM` aggregate. Exclude the join's attributes and query raw so only the aggregate is selected.

## 0.11.17

### Patch Changes

- Updated dependencies [[`c6e759e`](https://github.com/helium/helium-program-library/commit/c6e759e421db942e69d6ad357c65d735e0ca2bae)]:
  - @helium/spl-utils@0.12.0
  - @helium/helium-entity-manager-sdk@0.11.17
  - @helium/helium-sub-daos-sdk@0.11.18
  - @helium/hpl-crons-sdk@0.11.18
  - @helium/lazy-distributor-sdk@0.11.17
  - @helium/rewards-oracle-sdk@0.11.17

All notable changes to this project will be documented in this file.
See [Conventional Commits](https://conventionalcommits.org) for commit guidelines.

## [0.11.16](https://github.com/helium/helium-program-library/compare/v0.11.15...v0.11.16) (2026-03-31)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.11.15](https://github.com/helium/helium-program-library/compare/v0.11.14...v0.11.15) (2026-03-27)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.11.14](https://github.com/helium/helium-program-library/compare/v0.11.13...v0.11.14) (2026-03-24)

### Bug Fixes

- process inner instructions in Solana execution order ([#1153](https://github.com/helium/helium-program-library/issues/1153)) ([6162ddf](https://github.com/helium/helium-program-library/commit/6162ddf3658c91fe853e5826c41f55bbf2be046a))

## [0.11.13](https://github.com/helium/helium-program-library/compare/v0.11.12...v0.11.13) (2026-03-19)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.11.12](https://github.com/helium/helium-program-library/compare/v0.11.11...v0.11.12) (2026-03-17)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.11.11](https://github.com/helium/helium-program-libary/compare/v0.11.10...v0.11.11) (2026-02-11)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.11.10](https://github.com/helium/helium-program-libary/compare/v0.11.9...v0.11.10) (2026-02-04)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.11.9](https://github.com/helium/helium-program-libary/compare/v0.11.8...v0.11.9) (2026-02-03)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.11.8](https://github.com/helium/helium-program-libary/compare/v0.11.7...v0.11.8) (2026-01-30)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.11.7](https://github.com/helium/helium-program-libary/compare/v0.11.6...v0.11.7) (2025-12-16)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.11.6](https://github.com/helium/helium-program-libary/compare/v0.11.5...v0.11.6) (2025-10-27)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.11.5](https://github.com/helium/helium-program-libary/compare/v0.11.4...v0.11.5) (2025-10-13)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.11.4](https://github.com/helium/helium-program-libary/compare/v0.11.3...v0.11.4) (2025-09-22)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.11.3](https://github.com/helium/helium-program-libary/compare/v0.11.2...v0.11.3) (2025-09-18)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.11.2](https://github.com/helium/helium-program-libary/compare/v0.11.1...v0.11.2) (2025-09-18)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.11.1](https://github.com/helium/helium-program-libary/compare/v0.11.0...v0.11.1) (2025-09-18)

**Note:** Version bump only for package @helium/distributor-oracle

# [0.11.0](https://github.com/helium/helium-program-libary/compare/v0.10.35...v0.11.0) (2025-09-17)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.10.35](https://github.com/helium/helium-program-libary/compare/v0.10.34...v0.10.35) (2025-08-19)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.10.34](https://github.com/helium/helium-program-libary/compare/v0.10.33...v0.10.34) (2025-08-05)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.10.33](https://github.com/helium/helium-program-libary/compare/v0.10.32...v0.10.33) (2025-08-01)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.10.32](https://github.com/helium/helium-program-libary/compare/v0.10.31...v0.10.32) (2025-08-01)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.10.31](https://github.com/helium/helium-program-libary/compare/v0.10.30...v0.10.31) (2025-08-01)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.10.30](https://github.com/helium/helium-program-libary/compare/v0.10.29...v0.10.30) (2025-07-16)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.10.29](https://github.com/helium/helium-program-libary/compare/v0.10.28...v0.10.29) (2025-07-15)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.10.28](https://github.com/helium/helium-program-libary/compare/v0.10.27...v0.10.28) (2025-07-11)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.10.27](https://github.com/helium/helium-program-libary/compare/v0.10.26...v0.10.27) (2025-07-09)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.10.26](https://github.com/helium/helium-program-libary/compare/v0.10.25...v0.10.26) (2025-07-07)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.10.25](https://github.com/helium/helium-program-libary/compare/v0.10.24...v0.10.25) (2025-07-02)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.10.24](https://github.com/helium/helium-program-libary/compare/v0.10.23...v0.10.24) (2025-07-02)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.10.23](https://github.com/helium/helium-program-libary/compare/v0.10.22...v0.10.23) (2025-07-02)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.10.22](https://github.com/helium/helium-program-libary/compare/v0.10.21...v0.10.22) (2025-07-01)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.10.21](https://github.com/helium/helium-program-libary/compare/v0.10.20...v0.10.21) (2025-07-01)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.10.20](https://github.com/helium/helium-program-libary/compare/v0.10.19...v0.10.20) (2025-07-01)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.10.19](https://github.com/helium/helium-program-libary/compare/v0.10.17...v0.10.19) (2025-06-26)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.10.18](https://github.com/helium/helium-program-libary/compare/v0.10.14...v0.10.18) (2025-06-12)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.10.17](https://github.com/helium/helium-program-libary/compare/v0.10.16...v0.10.17) (2025-06-10)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.10.16](https://github.com/helium/helium-program-libary/compare/v0.10.15...v0.10.16) (2025-06-04)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.10.15](https://github.com/helium/helium-program-libary/compare/v0.10.14...v0.10.15) (2025-05-27)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.10.14](https://github.com/helium/helium-program-libary/compare/v0.9.34...v0.10.14) (2025-05-20)

## [0.10.3](https://github.com/helium/helium-program-libary/compare/v0.10.2...v0.10.3) (2025-03-25)

## [0.10.2](https://github.com/helium/helium-program-libary/compare/v0.10.1...v0.10.2) (2025-03-24)

## [0.10.1](https://github.com/helium/helium-program-libary/compare/v0.10.0...v0.10.1) (2025-03-21)

# [0.10.0](https://github.com/helium/helium-program-libary/compare/v0.9.31...v0.10.0) (2025-03-20)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.10.13](https://github.com/helium/helium-program-libary/compare/v0.10.12...v0.10.13) (2025-05-12)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.10.12](https://github.com/helium/helium-program-libary/compare/v0.10.11...v0.10.12) (2025-05-05)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.10.11](https://github.com/helium/helium-program-libary/compare/v0.10.10...v0.10.11) (2025-04-30)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.10.10](https://github.com/helium/helium-program-libary/compare/v0.10.9...v0.10.10) (2025-04-30)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.10.9](https://github.com/helium/helium-program-libary/compare/v0.10.8...v0.10.9) (2025-04-30)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.10.8](https://github.com/helium/helium-program-libary/compare/v0.9.34...v0.10.8) (2025-04-29)

## [0.10.3](https://github.com/helium/helium-program-libary/compare/v0.10.2...v0.10.3) (2025-03-25)

## [0.10.2](https://github.com/helium/helium-program-libary/compare/v0.10.1...v0.10.2) (2025-03-24)

## [0.10.1](https://github.com/helium/helium-program-libary/compare/v0.10.0...v0.10.1) (2025-03-21)

# [0.10.0](https://github.com/helium/helium-program-libary/compare/v0.9.31...v0.10.0) (2025-03-20)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.10.7](https://github.com/helium/helium-program-libary/compare/v0.10.6...v0.10.7) (2025-04-22)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.10.6](https://github.com/helium/helium-program-libary/compare/v0.10.5...v0.10.6) (2025-04-08)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.10.5](https://github.com/helium/helium-program-libary/compare/v0.10.4...v0.10.5) (2025-04-07)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.10.4](https://github.com/helium/helium-program-libary/compare/v0.10.3...v0.10.4) (2025-04-07)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.10.3](https://github.com/helium/helium-program-libary/compare/v0.10.2...v0.10.3) (2025-03-25)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.10.2](https://github.com/helium/helium-program-libary/compare/v0.10.1...v0.10.2) (2025-03-24)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.10.1](https://github.com/helium/helium-program-libary/compare/v0.10.0...v0.10.1) (2025-03-21)

**Note:** Version bump only for package @helium/distributor-oracle

# [0.10.0](https://github.com/helium/helium-program-libary/compare/v0.9.30...v0.10.0) (2025-03-20)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.9.31](https://github.com/helium/helium-program-libary/compare/v0.9.30...v0.9.31) (2025-03-13)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.9.30](https://github.com/helium/helium-program-libary/compare/v0.9.29...v0.9.30) (2025-03-06)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.9.29](https://github.com/helium/helium-program-libary/compare/v0.9.28...v0.9.29) (2025-03-05)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.9.28](https://github.com/helium/helium-program-libary/compare/v0.9.27...v0.9.28) (2025-03-05)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.9.27](https://github.com/helium/helium-program-libary/compare/v0.9.26...v0.9.27) (2025-03-04)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.9.26](https://github.com/helium/helium-program-libary/compare/v0.9.25...v0.9.26) (2025-03-03)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.9.25](https://github.com/helium/helium-program-libary/compare/v0.9.23...v0.9.25) (2025-02-28)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.9.24](https://github.com/helium/helium-program-libary/compare/v0.9.23...v0.9.24) (2025-02-26)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.9.24-alpha.0](https://github.com/helium/helium-program-libary/compare/v0.9.23...v0.9.24-alpha.0) (2025-02-03)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.9.23](https://github.com/helium/helium-program-libary/compare/v0.9.22...v0.9.23) (2025-01-31)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.9.22](https://github.com/helium/helium-program-libary/compare/v0.9.21...v0.9.22) (2025-01-30)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.9.21](https://github.com/helium/helium-program-libary/compare/v0.9.20...v0.9.21) (2025-01-30)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.9.20](https://github.com/helium/helium-program-libary/compare/v0.9.19...v0.9.20) (2025-01-30)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.9.19](https://github.com/helium/helium-program-libary/compare/v0.9.16...v0.9.19) (2025-01-07)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.9.18](https://github.com/helium/helium-program-libary/compare/v0.9.12...v0.9.18) (2024-12-10)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.9.17](https://github.com/helium/helium-program-libary/compare/v0.9.12...v0.9.17) (2024-12-10)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.9.16](https://github.com/helium/helium-program-libary/compare/v0.9.15...v0.9.16) (2024-12-09)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.9.15](https://github.com/helium/helium-program-libary/compare/v0.9.14...v0.9.15) (2024-11-20)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.9.14](https://github.com/helium/helium-program-libary/compare/v0.9.12...v0.9.14) (2024-11-20)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.9.13](https://github.com/helium/helium-program-libary/compare/v0.9.12...v0.9.13) (2024-11-18)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.9.12](https://github.com/helium/helium-program-libary/compare/v0.9.2...v0.9.12) (2024-10-29)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.9.11](https://github.com/helium/helium-program-libary/compare/v0.9.2...v0.9.11) (2024-10-29)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.9.10](https://github.com/helium/helium-program-libary/compare/v0.9.8...v0.9.10) (2024-10-28)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.9.9](https://github.com/helium/helium-program-libary/compare/v0.9.2...v0.9.9) (2024-10-28)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.9.8](https://github.com/helium/helium-program-libary/compare/v0.9.7...v0.9.8) (2024-10-23)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.9.7](https://github.com/helium/helium-program-libary/compare/v0.9.5...v0.9.7) (2024-10-04)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.9.6](https://github.com/helium/helium-program-libary/compare/v0.9.2...v0.9.6) (2024-09-16)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.9.5](https://github.com/helium/helium-program-libary/compare/v0.9.2...v0.9.5) (2024-09-10)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.9.4](https://github.com/helium/helium-program-libary/compare/v0.9.0-alpha.9...v0.9.4) (2024-08-09)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.9.3](https://github.com/helium/helium-program-libary/compare/v0.9.0-alpha.9...v0.9.3) (2024-08-09)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.9.2](https://github.com/helium/helium-program-libary/compare/v0.9.1...v0.9.2) (2024-08-01)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.9.1](https://github.com/helium/helium-program-libary/compare/v0.9.0...v0.9.1) (2024-07-30)

**Note:** Version bump only for package @helium/distributor-oracle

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

**Note:** Version bump only for package @helium/distributor-oracle

# [0.9.0-alpha.9](https://github.com/helium/helium-program-libary/compare/v0.9.0-alpha.8...v0.9.0-alpha.9) (2024-07-25)

**Note:** Version bump only for package @helium/distributor-oracle

# [0.9.0-alpha.8](https://github.com/helium/helium-program-libary/compare/v0.9.0-alpha.7...v0.9.0-alpha.8) (2024-07-25)

**Note:** Version bump only for package @helium/distributor-oracle

# [0.9.0-alpha.7](https://github.com/helium/helium-program-libary/compare/v0.9.0-alpha.6...v0.9.0-alpha.7) (2024-07-24)

**Note:** Version bump only for package @helium/distributor-oracle

# [0.9.0-alpha.6](https://github.com/helium/helium-program-libary/compare/v0.9.0-alpha.5...v0.9.0-alpha.6) (2024-07-24)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.8.6](https://github.com/helium/helium-program-libary/compare/v0.8.5...v0.8.6) (2024-06-25)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.8.5](https://github.com/helium/helium-program-libary/compare/v0.8.4...v0.8.5) (2024-06-25)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.8.4](https://github.com/helium/helium-program-libary/compare/v0.8.3...v0.8.4) (2024-06-25)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.8.3](https://github.com/helium/helium-program-libary/compare/v0.8.2...v0.8.3) (2024-06-24)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.8.2](https://github.com/helium/helium-program-libary/compare/v0.8.1...v0.8.2) (2024-06-18)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.8.1](https://github.com/helium/helium-program-libary/compare/v0.7.17...v0.8.1) (2024-06-18)

**Note:** Version bump only for package @helium/distributor-oracle

# [0.8.0](https://github.com/helium/helium-program-libary/compare/v0.7.17...v0.8.0) (2024-06-18)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.7.17](https://github.com/helium/helium-program-libary/compare/v0.7.16...v0.7.17) (2024-06-05)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.7.16](https://github.com/helium/helium-program-libary/compare/v0.7.12...v0.7.16) (2024-06-05)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.7.15](https://github.com/helium/helium-program-libary/compare/v0.7.12...v0.7.15) (2024-06-05)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.7.14](https://github.com/helium/helium-program-libary/compare/v0.7.12...v0.7.14) (2024-05-08)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.7.13](https://github.com/helium/helium-program-libary/compare/v0.7.12...v0.7.13) (2024-05-08)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.7.12](https://github.com/helium/helium-program-libary/compare/v0.7.11...v0.7.12) (2024-04-30)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.7.11](https://github.com/helium/helium-program-libary/compare/v0.7.10...v0.7.11) (2024-04-29)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.7.10](https://github.com/helium/helium-program-libary/compare/v0.7.9...v0.7.10) (2024-04-19)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.7.9](https://github.com/helium/helium-program-libary/compare/v0.7.8...v0.7.9) (2024-04-18)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.7.8](https://github.com/helium/helium-program-libary/compare/v0.7.7...v0.7.8) (2024-04-18)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.7.7](https://github.com/helium/helium-program-libary/compare/v0.7.6...v0.7.7) (2024-04-15)

### Features

- **#629:** Add configurable destination for lazy distributor ([#630](https://github.com/helium/helium-program-libary/issues/630)) ([c64972f](https://github.com/helium/helium-program-libary/commit/c64972fd7d228ee5cdb6b64904bfad3ace64d433)), closes [#629](https://github.com/helium/helium-program-libary/issues/629)

## [0.7.6](https://github.com/helium/helium-program-libary/compare/v0.7.5...v0.7.6) (2024-04-10)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.7.5](https://github.com/helium/helium-program-libary/compare/v0.7.4...v0.7.5) (2024-04-10)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.7.4](https://github.com/helium/helium-program-libary/compare/v0.7.3...v0.7.4) (2024-04-10)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.7.3](https://github.com/helium/helium-program-libary/compare/v0.7.2...v0.7.3) (2024-04-04)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.7.2](https://github.com/helium/helium-program-libary/compare/v0.7.1...v0.7.2) (2024-04-04)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.7.1](https://github.com/helium/helium-program-libary/compare/v0.7.0...v0.7.1) (2024-04-02)

**Note:** Version bump only for package @helium/distributor-oracle

# [0.7.0](https://github.com/helium/helium-program-libary/compare/v0.6.42...v0.7.0) (2024-03-29)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.6.42](https://github.com/helium/helium-program-libary/compare/v0.6.41...v0.6.42) (2024-03-19)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.6.41](https://github.com/helium/helium-program-libary/compare/v0.6.40...v0.6.41) (2024-03-18)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.6.40](https://github.com/helium/helium-program-libary/compare/v0.6.39...v0.6.40) (2024-03-18)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.6.39](https://github.com/helium/helium-program-libary/compare/v0.6.38...v0.6.39) (2024-03-13)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.6.38](https://github.com/helium/helium-program-libary/compare/v0.6.37...v0.6.38) (2024-03-11)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.6.37](https://github.com/helium/helium-program-libary/compare/v0.6.35...v0.6.37) (2024-03-11)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.6.36](https://github.com/helium/helium-program-libary/compare/v0.6.27...v0.6.36) (2024-03-08)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.6.35](https://github.com/helium/helium-program-libary/compare/v0.6.34...v0.6.35) (2024-03-04)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.6.34](https://github.com/helium/helium-program-libary/compare/v0.6.33...v0.6.34) (2024-03-04)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.6.33](https://github.com/helium/helium-program-libary/compare/v0.6.32...v0.6.33) (2024-03-01)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.6.32](https://github.com/helium/helium-program-libary/compare/v0.6.31...v0.6.32) (2024-02-28)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.6.31](https://github.com/helium/helium-program-libary/compare/v0.6.30...v0.6.31) (2024-02-28)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.6.30](https://github.com/helium/helium-program-libary/compare/v0.6.29...v0.6.30) (2024-02-22)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.6.29](https://github.com/helium/helium-program-libary/compare/v0.6.28...v0.6.29) (2024-02-06)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.6.28](https://github.com/helium/helium-program-libary/compare/v0.6.27...v0.6.28) (2024-02-06)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.6.27](https://github.com/helium/helium-program-libary/compare/v0.6.25...v0.6.27) (2024-02-01)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.6.26](https://github.com/helium/helium-program-libary/compare/v0.6.5...v0.6.26) (2024-01-31)

### Features

- **#495:** Add monitoring for claimable rewards and vehnt ([#507](https://github.com/helium/helium-program-libary/issues/507)) ([efc6813](https://github.com/helium/helium-program-libary/commit/efc6813839be4b323bea8110ad7762423dd13b82)), closes [#495](https://github.com/helium/helium-program-libary/issues/495) [#495](https://github.com/helium/helium-program-libary/issues/495)
- **#525:** Add prom metrics for price oracles, fix distributor oracle total rewards metric ([#528](https://github.com/helium/helium-program-libary/issues/528)) ([13a5cb8](https://github.com/helium/helium-program-libary/commit/13a5cb8d8936d1b5929379dafafd2907322dd473))

## [0.6.25](https://github.com/helium/helium-program-libary/compare/v0.6.24...v0.6.25) (2024-01-29)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.6.24](https://github.com/helium/helium-program-libary/compare/v0.6.23...v0.6.24) (2024-01-29)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.6.23](https://github.com/helium/helium-program-libary/compare/v0.6.20...v0.6.23) (2024-01-20)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.6.22](https://github.com/helium/helium-program-libary/compare/v0.6.5...v0.6.22) (2024-01-19)

### Features

- **#495:** Add monitoring for claimable rewards and vehnt ([#507](https://github.com/helium/helium-program-libary/issues/507)) ([efc6813](https://github.com/helium/helium-program-libary/commit/efc6813839be4b323bea8110ad7762423dd13b82)), closes [#495](https://github.com/helium/helium-program-libary/issues/495) [#495](https://github.com/helium/helium-program-libary/issues/495)
- **#525:** Add prom metrics for price oracles, fix distributor oracle total rewards metric ([#528](https://github.com/helium/helium-program-libary/issues/528)) ([13a5cb8](https://github.com/helium/helium-program-libary/commit/13a5cb8d8936d1b5929379dafafd2907322dd473))

## [0.6.21](https://github.com/helium/helium-program-libary/compare/v0.6.20...v0.6.21) (2024-01-19)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.6.20](https://github.com/helium/helium-program-libary/compare/v0.6.19...v0.6.20) (2024-01-19)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.6.19](https://github.com/helium/helium-program-libary/compare/v0.6.17...v0.6.19) (2024-01-19)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.6.18](https://github.com/helium/helium-program-libary/compare/v0.6.17...v0.6.18) (2024-01-19)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.6.17](https://github.com/helium/helium-program-libary/compare/v0.6.16...v0.6.17) (2024-01-19)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.6.16](https://github.com/helium/helium-program-libary/compare/v0.6.15...v0.6.16) (2024-01-16)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.6.15](https://github.com/helium/helium-program-libary/compare/v0.6.14...v0.6.15) (2024-01-12)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.6.14](https://github.com/helium/helium-program-libary/compare/v0.6.13...v0.6.14) (2024-01-11)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.6.13](https://github.com/helium/helium-program-libary/compare/v0.6.12...v0.6.13) (2024-01-05)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.6.12](https://github.com/helium/helium-program-libary/compare/v0.6.11...v0.6.12) (2024-01-02)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.6.11](https://github.com/helium/helium-program-libary/compare/v0.6.8...v0.6.11) (2023-12-27)

### Features

- **#525:** Add prom metrics for price oracles, fix distributor oracle total rewards metric ([#528](https://github.com/helium/helium-program-libary/issues/528)) ([13a5cb8](https://github.com/helium/helium-program-libary/commit/13a5cb8d8936d1b5929379dafafd2907322dd473))

## [0.6.10](https://github.com/helium/helium-program-libary/compare/v0.6.5...v0.6.10) (2023-12-22)

### Features

- **#495:** Add monitoring for claimable rewards and vehnt ([#507](https://github.com/helium/helium-program-libary/issues/507)) ([efc6813](https://github.com/helium/helium-program-libary/commit/efc6813839be4b323bea8110ad7762423dd13b82)), closes [#495](https://github.com/helium/helium-program-libary/issues/495) [#495](https://github.com/helium/helium-program-libary/issues/495)

## [0.6.9](https://github.com/helium/helium-program-libary/compare/v0.6.5...v0.6.9) (2023-12-21)

### Features

- **#495:** Add monitoring for claimable rewards and vehnt ([#507](https://github.com/helium/helium-program-libary/issues/507)) ([efc6813](https://github.com/helium/helium-program-libary/commit/efc6813839be4b323bea8110ad7762423dd13b82)), closes [#495](https://github.com/helium/helium-program-libary/issues/495) [#495](https://github.com/helium/helium-program-libary/issues/495)

## [0.6.8](https://github.com/helium/helium-program-libary/compare/v0.6.7...v0.6.8) (2023-12-21)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.6.7](https://github.com/helium/helium-program-libary/compare/v0.6.6...v0.6.7) (2023-12-19)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.6.6](https://github.com/helium/helium-program-libary/compare/v0.6.5...v0.6.6) (2023-12-13)

### Features

- **#495:** Add monitoring for claimable rewards and vehnt ([#507](https://github.com/helium/helium-program-libary/issues/507)) ([efc6813](https://github.com/helium/helium-program-libary/commit/efc6813839be4b323bea8110ad7762423dd13b82)), closes [#495](https://github.com/helium/helium-program-libary/issues/495) [#495](https://github.com/helium/helium-program-libary/issues/495)

## [0.6.5](https://github.com/helium/helium-program-libary/compare/v0.6.2...v0.6.5) (2023-12-08)

**Note:** Version bump only for package @helium/distributor-oracle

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

**Note:** Version bump only for package @helium/distributor-oracle

# [0.6.0](https://github.com/helium/helium-program-libary/compare/v0.5.0...v0.6.0) (2023-11-10)

**Note:** Version bump only for package @helium/distributor-oracle

# [0.5.0](https://github.com/helium/helium-program-libary/compare/v0.4.6...v0.5.0) (2023-11-09)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.4.6](https://github.com/helium/helium-program-libary/compare/v0.4.5...v0.4.6) (2023-11-07)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.4.5](https://github.com/helium/helium-program-libary/compare/v0.4.4...v0.4.5) (2023-11-07)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.4.4](https://github.com/helium/helium-program-libary/compare/v0.4.1...v0.4.4) (2023-11-07)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.4.3](https://github.com/helium/helium-program-libary/compare/v0.4.2...v0.4.3) (2023-10-26)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.4.2](https://github.com/helium/helium-program-libary/compare/v0.4.1...v0.4.2) (2023-10-19)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.4.1](https://github.com/helium/helium-program-libary/compare/v0.4.0...v0.4.1) (2023-10-12)

**Note:** Version bump only for package @helium/distributor-oracle

# [0.4.0](https://github.com/helium/helium-program-libary/compare/v0.2.21...v0.4.0) (2023-09-22)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.3.2](https://github.com/helium/helium-program-libary/compare/v0.2.21...v0.3.2) (2023-09-16)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.3.1](https://github.com/helium/helium-program-libary/compare/v0.2.21...v0.3.1) (2023-09-15)

**Note:** Version bump only for package @helium/distributor-oracle

# [0.3.0](https://github.com/helium/helium-program-libary/compare/v0.2.21...v0.3.0) (2023-09-14)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.2.22](https://github.com/helium/helium-program-libary/compare/v0.2.21...v0.2.22) (2023-09-13)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.2.15](https://github.com/helium/helium-program-libary/compare/v0.2.14...v0.2.15) (2023-07-31)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.2.7](https://github.com/helium/helium-program-libary/compare/v0.2.6...v0.2.7) (2023-06-29)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.2.3](https://github.com/helium/helium-program-libary/compare/v0.1.5...v0.2.3) (2023-06-16)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.2.2](https://github.com/helium/helium-program-libary/compare/v0.1.5...v0.2.2) (2023-06-08)

**Note:** Version bump only for package @helium/distributor-oracle

## [0.2.1](https://github.com/helium/helium-program-libary/compare/v0.1.5...v0.2.1) (2023-06-08)

**Note:** Version bump only for package @helium/distributor-oracle

# [0.2.0](https://github.com/helium/helium-program-libary/compare/v0.1.5...v0.2.0) (2023-06-06)

**Note:** Version bump only for package @helium/distributor-oracle
