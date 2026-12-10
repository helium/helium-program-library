# Change Log

## 0.11.28

### Patch Changes

- b2b2e13: Export the SOL balance of the hpl-crons DCA swap payer as `solana_account_balance{name="hpl_crons_dca_swap_payer"}`. It is derived from `HPL_CRONS_QUEUE_KEY`.
- 9acc381: Export `helium_subdao_fall_rate_headroom` and `helium_subdao_vehnt_last_calculated_ts` per sub DAO mint. Headroom is the sub DAO veHNT fall rate minus the fall rate corrections still queued in its epoch infos; below zero, end epoch fails.
- Updated dependencies [5848f74]
- Updated dependencies [982493b]
- Updated dependencies [5383b18]
  - @helium/idls@0.13.0
  - @helium/helium-sub-daos-sdk@0.13.3
  - @helium/tuktuk-dca-sdk@0.13.0
  - @helium/dc-auto-top-sdk@0.13.0
  - @helium/spl-utils@0.16.1
  - @helium/circuit-breaker-sdk@0.12.3
  - @helium/data-credits-sdk@0.13.3
  - @helium/helium-entity-manager-sdk@0.12.3
  - @helium/lazy-distributor-sdk@0.13.3
  - @helium/lazy-transactions-sdk@0.12.3
  - @helium/price-oracle-sdk@0.12.3

## 0.11.27

### Patch Changes

- Updated dependencies [[`09bb2ff`](https://github.com/helium/helium-program-library/commit/09bb2ff276f4001bee96a9c9e0cf39a0a8f5b0a9), [`a2c4c17`](https://github.com/helium/helium-program-library/commit/a2c4c1781fde099142fb437825df591d133cb4c3)]:
  - @helium/idls@0.12.3
  - @helium/spl-utils@0.16.0
  - @helium/circuit-breaker-sdk@0.12.2
  - @helium/data-credits-sdk@0.13.2
  - @helium/dc-auto-top-sdk@0.12.2
  - @helium/helium-entity-manager-sdk@0.12.2
  - @helium/helium-sub-daos-sdk@0.13.2
  - @helium/lazy-distributor-sdk@0.13.2
  - @helium/lazy-transactions-sdk@0.12.2
  - @helium/price-oracle-sdk@0.12.2
  - @helium/tuktuk-dca-sdk@0.12.2

## 0.11.26

### Patch Changes

- [#1372](https://github.com/helium/helium-program-library/pull/1372) [`9be1c7a`](https://github.com/helium/helium-program-library/commit/9be1c7a8b0ded7a36853e6586dc79c1b7d40ca69) Thanks [@madninja](https://github.com/madninja)! - Stop monitoring the closed Helium Mobile auto top off. Only the carrier auto top off is monitored, and `HELIUM_MOBILE_AUTO_TOPOFF_KEY` is no longer read.

## 0.11.25

### Patch Changes

- [#1322](https://github.com/helium/helium-program-library/pull/1322) [`eb7ab89`](https://github.com/helium/helium-program-library/commit/eb7ab8923da347ca11ded2a94dd5414cb91e835a) Thanks [@bryzettler](https://github.com/bryzettler)! - Move the service to Fastify 5

## 0.11.24

### Patch Changes

- [#1367](https://github.com/helium/helium-program-library/pull/1367) [`e7a9362`](https://github.com/helium/helium-program-library/commit/e7a936255322fb4e4541d7b43525880a175d20fd) Thanks [@bryzettler](https://github.com/bryzettler)! - Use finalized commitment in place of confirmed now that mainnet runs Alpenglow.

## 0.11.23

### Patch Changes

- Updated dependencies [[`07e6c4c`](https://github.com/helium/helium-program-library/commit/07e6c4c62a62091d290a3b10437ce4d1bcc5b12f), [`ccd06d5`](https://github.com/helium/helium-program-library/commit/ccd06d5f39e90e9f1ef6630fe7608d02f57915c1), [`c0235ed`](https://github.com/helium/helium-program-library/commit/c0235ed8d17e48cd9177dcfd3635352bde70582c), [`6a22e08`](https://github.com/helium/helium-program-library/commit/6a22e08060b9470ae65a8a447c22157f436e7973)]:
  - @helium/idls@0.12.2
  - @helium/spl-utils@0.15.0
  - @helium/circuit-breaker-sdk@0.12.1
  - @helium/data-credits-sdk@0.13.1
  - @helium/dc-auto-top-sdk@0.12.1
  - @helium/helium-entity-manager-sdk@0.12.1
  - @helium/helium-sub-daos-sdk@0.13.1
  - @helium/lazy-distributor-sdk@0.13.1
  - @helium/lazy-transactions-sdk@0.12.1
  - @helium/price-oracle-sdk@0.12.1
  - @helium/tuktuk-dca-sdk@0.12.1

## 0.11.22

### Patch Changes

- Updated dependencies [[`9f99b45`](https://github.com/helium/helium-program-library/commit/9f99b458c442cd11909e7fccb4db33f373c33c8b), [`0888cd5`](https://github.com/helium/helium-program-library/commit/0888cd5ccae217e3b4c07e18459cc9f6ef2dbfc0), [`6f11300`](https://github.com/helium/helium-program-library/commit/6f11300031422e9468dc9c0ad813fad9eaa76d3c), [`7830992`](https://github.com/helium/helium-program-library/commit/78309926e86fd0de14a157d7e4c903fde04b3981), [`b26c94b`](https://github.com/helium/helium-program-library/commit/b26c94b2447cdc03eb0b997e7efcae7ed2891325), [`a9b1301`](https://github.com/helium/helium-program-library/commit/a9b13019bb52e8e9015f3fcfaabb4308c8aeddc6), [`4dbe762`](https://github.com/helium/helium-program-library/commit/4dbe762512abea5d53f4ca59d96385a158c7f283)]:
  - @helium/account-fetch-cache@0.11.17
  - @helium/circuit-breaker-sdk@0.12.0
  - @helium/data-credits-sdk@0.13.0
  - @helium/dc-auto-top-sdk@0.12.0
  - @helium/helium-entity-manager-sdk@0.12.0
  - @helium/helium-sub-daos-sdk@0.13.0
  - @helium/idls@0.12.0
  - @helium/lazy-distributor-sdk@0.13.0
  - @helium/lazy-transactions-sdk@0.12.0
  - @helium/price-oracle-sdk@0.12.0
  - @helium/spl-utils@0.14.0
  - @helium/tuktuk-dca-sdk@0.12.0

## 0.11.21

### Patch Changes

- [#1263](https://github.com/helium/helium-program-library/pull/1263) [`9ac3b40`](https://github.com/helium/helium-program-library/commit/9ac3b40395a6bf740916e7046d1a28e6451fb068) Thanks [@madninja](https://github.com/madninja)! - Add dc-auto-top liveness and DCA-input gauges to monitor-service. `solana_auto_top_off_task_trigger{name,leg}` reports the trigger time of the tuktuk task each leg points at, or 0 when none is scheduled, so `time() - value` detects a leg that has stopped rescheduling itself whatever the cause. Alongside the `dc` and `hnt` legs there is a `dca` leg for the DCA the HNT leg funds, whose series is dropped once that DCA has no orders left. The auto-top-off USDC balances and the USDC/USD pyth feed publish time are now exported too, covering the two inputs the HNT leg's DCA depends on.

- Updated dependencies [[`a1f5f05`](https://github.com/helium/helium-program-library/commit/a1f5f0527696d43b2886e053009794047c41a399), [`02e0531`](https://github.com/helium/helium-program-library/commit/02e0531a8aab694beb31659040c9643e6c3750f0), [`4bafa5a`](https://github.com/helium/helium-program-library/commit/4bafa5ac5fcd1b2ae1b15dd1d1abafbba156f69a), [`7a111ad`](https://github.com/helium/helium-program-library/commit/7a111adf7db3ec693bfd3af74be6860a44769910), [`d9b66ee`](https://github.com/helium/helium-program-library/commit/d9b66eede68b29e57841152a9634f7c1029e02bb), [`1870f9e`](https://github.com/helium/helium-program-library/commit/1870f9e4f3408e69cd21ee1c05748e1876a16164)]:
  - @helium/idls@0.11.29

## 0.11.20

### Patch Changes

- Updated dependencies [[`35e7e30`](https://github.com/helium/helium-program-library/commit/35e7e302596eda528af6d8a327e9bfbb285b789c), [`1e752e6`](https://github.com/helium/helium-program-library/commit/1e752e6af23e3f0f4eb96978c13b7188d6162943), [`991210f`](https://github.com/helium/helium-program-library/commit/991210f9290d8fc97166722489ca511dbbb8194e)]:
  - @helium/idls@0.11.27
  - @helium/helium-sub-daos-sdk@0.12.0
  - @helium/lazy-distributor-sdk@0.12.0
  - @helium/spl-utils@0.13.3
  - @helium/data-credits-sdk@0.12.1
  - @helium/helium-entity-manager-sdk@0.11.19

## 0.11.19

### Patch Changes

- [#1267](https://github.com/helium/helium-program-library/pull/1267) [`cf20cc3`](https://github.com/helium/helium-program-library/commit/cf20cc3405a7373d3b078cf8d4f1c7f17e874ea3) Thanks [@bryzettler](https://github.com/bryzettler)! - Remove the pyth_hnt_legacy_cron SOL-balance gauge; the legacy pyth crank is decommissioned

## 0.11.18

### Patch Changes

- [#1207](https://github.com/helium/helium-program-library/pull/1207) [`580baa2`](https://github.com/helium/helium-program-library/commit/580baa257ffcc4ce593d9caeba9d096ba9a288a1) Thanks [@bryzettler](https://github.com/bryzettler)! - Pyth pro migration service updates: monitor-service gains pyth crank/payer balance and feed publish-time gauges, tuktuk-pyth-service crank hardening, and blockchain-api drops the Hermes ephemeral price-update path from DC mints.

- Updated dependencies [[`79889b1`](https://github.com/helium/helium-program-library/commit/79889b13c1cc3654fa29c02ca5d5a2fc293f0e96), [`580baa2`](https://github.com/helium/helium-program-library/commit/580baa257ffcc4ce593d9caeba9d096ba9a288a1), [`c49ab38`](https://github.com/helium/helium-program-library/commit/c49ab38eb4a710d50bd905465e8b3041a74aeb9a)]:
  - @helium/idls@0.11.22
  - @helium/spl-utils@0.13.0
  - @helium/data-credits-sdk@0.12.0
  - @helium/helium-sub-daos-sdk@0.11.19
  - @helium/circuit-breaker-sdk@0.11.18
  - @helium/helium-entity-manager-sdk@0.11.18
  - @helium/lazy-distributor-sdk@0.11.18
  - @helium/lazy-transactions-sdk@0.11.18
  - @helium/price-oracle-sdk@0.11.18

## 0.11.17

### Patch Changes

- Updated dependencies [[`c6e759e`](https://github.com/helium/helium-program-library/commit/c6e759e421db942e69d6ad357c65d735e0ca2bae)]:
  - @helium/spl-utils@0.12.0
  - @helium/circuit-breaker-sdk@0.11.17
  - @helium/data-credits-sdk@0.11.17
  - @helium/helium-entity-manager-sdk@0.11.17
  - @helium/helium-sub-daos-sdk@0.11.18
  - @helium/lazy-distributor-sdk@0.11.17
  - @helium/lazy-transactions-sdk@0.11.17
  - @helium/price-oracle-sdk@0.11.17

All notable changes to this project will be documented in this file.
See [Conventional Commits](https://conventionalcommits.org) for commit guidelines.

## [0.11.16](https://github.com/helium/helium-program-library/compare/v0.11.15...v0.11.16) (2026-03-31)

**Note:** Version bump only for package @helium/monitor-service

## [0.11.15](https://github.com/helium/helium-program-library/compare/v0.11.14...v0.11.15) (2026-03-27)

**Note:** Version bump only for package @helium/monitor-service

## [0.11.14](https://github.com/helium/helium-program-library/compare/v0.11.13...v0.11.14) (2026-03-24)

### Bug Fixes

- process inner instructions in Solana execution order ([#1153](https://github.com/helium/helium-program-library/issues/1153)) ([6162ddf](https://github.com/helium/helium-program-library/commit/6162ddf3658c91fe853e5826c41f55bbf2be046a))

## [0.11.13](https://github.com/helium/helium-program-library/compare/v0.11.12...v0.11.13) (2026-03-19)

**Note:** Version bump only for package @helium/monitor-service

## [0.11.12](https://github.com/helium/helium-program-library/compare/v0.11.11...v0.11.12) (2026-03-17)

**Note:** Version bump only for package @helium/monitor-service

## [0.11.11](https://github.com/helium/helium-program-libary/compare/v0.11.10...v0.11.11) (2026-02-11)

**Note:** Version bump only for package @helium/monitor-service

## [0.11.10](https://github.com/helium/helium-program-libary/compare/v0.11.9...v0.11.10) (2026-02-04)

**Note:** Version bump only for package @helium/monitor-service

## [0.11.9](https://github.com/helium/helium-program-libary/compare/v0.11.8...v0.11.9) (2026-02-03)

**Note:** Version bump only for package @helium/monitor-service

## [0.11.8](https://github.com/helium/helium-program-libary/compare/v0.11.7...v0.11.8) (2026-01-30)

**Note:** Version bump only for package @helium/monitor-service

## [0.11.7](https://github.com/helium/helium-program-libary/compare/v0.11.6...v0.11.7) (2025-12-16)

**Note:** Version bump only for package @helium/monitor-service

## [0.11.6](https://github.com/helium/helium-program-libary/compare/v0.11.5...v0.11.6) (2025-10-27)

**Note:** Version bump only for package @helium/monitor-service

## [0.11.5](https://github.com/helium/helium-program-libary/compare/v0.11.4...v0.11.5) (2025-10-13)

**Note:** Version bump only for package @helium/monitor-service

## [0.11.4](https://github.com/helium/helium-program-libary/compare/v0.11.3...v0.11.4) (2025-09-22)

**Note:** Version bump only for package @helium/monitor-service

## [0.11.3](https://github.com/helium/helium-program-libary/compare/v0.11.2...v0.11.3) (2025-09-18)

**Note:** Version bump only for package @helium/monitor-service

## [0.11.2](https://github.com/helium/helium-program-libary/compare/v0.11.1...v0.11.2) (2025-09-18)

**Note:** Version bump only for package @helium/monitor-service

## [0.11.1](https://github.com/helium/helium-program-libary/compare/v0.11.0...v0.11.1) (2025-09-18)

**Note:** Version bump only for package @helium/monitor-service

# [0.11.0](https://github.com/helium/helium-program-libary/compare/v0.10.35...v0.11.0) (2025-09-17)

**Note:** Version bump only for package @helium/monitor-service

## [0.10.35](https://github.com/helium/helium-program-libary/compare/v0.10.34...v0.10.35) (2025-08-19)

**Note:** Version bump only for package @helium/monitor-service

## [0.10.34](https://github.com/helium/helium-program-libary/compare/v0.10.33...v0.10.34) (2025-08-05)

**Note:** Version bump only for package @helium/monitor-service

## [0.10.33](https://github.com/helium/helium-program-libary/compare/v0.10.32...v0.10.33) (2025-08-01)

**Note:** Version bump only for package @helium/monitor-service

## [0.10.32](https://github.com/helium/helium-program-libary/compare/v0.10.31...v0.10.32) (2025-08-01)

**Note:** Version bump only for package @helium/monitor-service

## [0.10.31](https://github.com/helium/helium-program-libary/compare/v0.10.30...v0.10.31) (2025-08-01)

**Note:** Version bump only for package @helium/monitor-service

## [0.10.30](https://github.com/helium/helium-program-libary/compare/v0.10.29...v0.10.30) (2025-07-16)

**Note:** Version bump only for package @helium/monitor-service

## [0.10.29](https://github.com/helium/helium-program-libary/compare/v0.10.28...v0.10.29) (2025-07-15)

**Note:** Version bump only for package @helium/monitor-service

## [0.10.28](https://github.com/helium/helium-program-libary/compare/v0.10.27...v0.10.28) (2025-07-11)

**Note:** Version bump only for package @helium/monitor-service

## [0.10.27](https://github.com/helium/helium-program-libary/compare/v0.10.26...v0.10.27) (2025-07-09)

**Note:** Version bump only for package @helium/monitor-service

## [0.10.26](https://github.com/helium/helium-program-libary/compare/v0.10.25...v0.10.26) (2025-07-07)

**Note:** Version bump only for package @helium/monitor-service

## [0.10.25](https://github.com/helium/helium-program-libary/compare/v0.10.24...v0.10.25) (2025-07-02)

**Note:** Version bump only for package @helium/monitor-service

## [0.10.24](https://github.com/helium/helium-program-libary/compare/v0.10.23...v0.10.24) (2025-07-02)

**Note:** Version bump only for package @helium/monitor-service

## [0.10.23](https://github.com/helium/helium-program-libary/compare/v0.10.22...v0.10.23) (2025-07-02)

**Note:** Version bump only for package @helium/monitor-service

## [0.10.22](https://github.com/helium/helium-program-libary/compare/v0.10.21...v0.10.22) (2025-07-01)

**Note:** Version bump only for package @helium/monitor-service

## [0.10.21](https://github.com/helium/helium-program-libary/compare/v0.10.20...v0.10.21) (2025-07-01)

**Note:** Version bump only for package @helium/monitor-service

## [0.10.20](https://github.com/helium/helium-program-libary/compare/v0.10.19...v0.10.20) (2025-07-01)

**Note:** Version bump only for package @helium/monitor-service

## [0.10.19](https://github.com/helium/helium-program-libary/compare/v0.10.17...v0.10.19) (2025-06-26)

**Note:** Version bump only for package @helium/monitor-service

## [0.10.18](https://github.com/helium/helium-program-libary/compare/v0.10.14...v0.10.18) (2025-06-12)

**Note:** Version bump only for package @helium/monitor-service

## [0.10.17](https://github.com/helium/helium-program-libary/compare/v0.10.16...v0.10.17) (2025-06-10)

**Note:** Version bump only for package @helium/monitor-service

## [0.10.16](https://github.com/helium/helium-program-libary/compare/v0.10.15...v0.10.16) (2025-06-04)

**Note:** Version bump only for package @helium/monitor-service

## [0.10.15](https://github.com/helium/helium-program-libary/compare/v0.10.14...v0.10.15) (2025-05-27)

**Note:** Version bump only for package @helium/monitor-service

## [0.10.14](https://github.com/helium/helium-program-libary/compare/v0.9.34...v0.10.14) (2025-05-20)

## [0.10.3](https://github.com/helium/helium-program-libary/compare/v0.10.2...v0.10.3) (2025-03-25)

## [0.10.2](https://github.com/helium/helium-program-libary/compare/v0.10.1...v0.10.2) (2025-03-24)

## [0.10.1](https://github.com/helium/helium-program-libary/compare/v0.10.0...v0.10.1) (2025-03-21)

# [0.10.0](https://github.com/helium/helium-program-libary/compare/v0.9.31...v0.10.0) (2025-03-20)

**Note:** Version bump only for package @helium/monitor-service

## [0.10.13](https://github.com/helium/helium-program-libary/compare/v0.10.12...v0.10.13) (2025-05-12)

**Note:** Version bump only for package @helium/monitor-service

## [0.10.12](https://github.com/helium/helium-program-libary/compare/v0.10.11...v0.10.12) (2025-05-05)

**Note:** Version bump only for package @helium/monitor-service

## [0.10.11](https://github.com/helium/helium-program-libary/compare/v0.10.10...v0.10.11) (2025-04-30)

**Note:** Version bump only for package @helium/monitor-service

## [0.10.10](https://github.com/helium/helium-program-libary/compare/v0.10.9...v0.10.10) (2025-04-30)

**Note:** Version bump only for package @helium/monitor-service

## [0.10.9](https://github.com/helium/helium-program-libary/compare/v0.10.8...v0.10.9) (2025-04-30)

**Note:** Version bump only for package @helium/monitor-service

## [0.10.8](https://github.com/helium/helium-program-libary/compare/v0.9.34...v0.10.8) (2025-04-29)

## [0.10.3](https://github.com/helium/helium-program-libary/compare/v0.10.2...v0.10.3) (2025-03-25)

## [0.10.2](https://github.com/helium/helium-program-libary/compare/v0.10.1...v0.10.2) (2025-03-24)

## [0.10.1](https://github.com/helium/helium-program-libary/compare/v0.10.0...v0.10.1) (2025-03-21)

# [0.10.0](https://github.com/helium/helium-program-libary/compare/v0.9.31...v0.10.0) (2025-03-20)

**Note:** Version bump only for package @helium/monitor-service

## [0.10.7](https://github.com/helium/helium-program-libary/compare/v0.10.6...v0.10.7) (2025-04-22)

**Note:** Version bump only for package @helium/monitor-service

## [0.10.6](https://github.com/helium/helium-program-libary/compare/v0.10.5...v0.10.6) (2025-04-08)

**Note:** Version bump only for package @helium/monitor-service

## [0.10.5](https://github.com/helium/helium-program-libary/compare/v0.10.4...v0.10.5) (2025-04-07)

**Note:** Version bump only for package @helium/monitor-service

## [0.10.4](https://github.com/helium/helium-program-libary/compare/v0.10.3...v0.10.4) (2025-04-07)

**Note:** Version bump only for package @helium/monitor-service

## [0.10.3](https://github.com/helium/helium-program-libary/compare/v0.10.2...v0.10.3) (2025-03-25)

**Note:** Version bump only for package @helium/monitor-service

## [0.10.2](https://github.com/helium/helium-program-libary/compare/v0.10.1...v0.10.2) (2025-03-24)

**Note:** Version bump only for package @helium/monitor-service

## [0.10.1](https://github.com/helium/helium-program-libary/compare/v0.10.0...v0.10.1) (2025-03-21)

**Note:** Version bump only for package @helium/monitor-service

# [0.10.0](https://github.com/helium/helium-program-libary/compare/v0.9.30...v0.10.0) (2025-03-20)

**Note:** Version bump only for package @helium/monitor-service

## [0.9.31](https://github.com/helium/helium-program-libary/compare/v0.9.30...v0.9.31) (2025-03-13)

**Note:** Version bump only for package @helium/monitor-service

## [0.9.30](https://github.com/helium/helium-program-libary/compare/v0.9.29...v0.9.30) (2025-03-06)

**Note:** Version bump only for package @helium/monitor-service

## [0.9.29](https://github.com/helium/helium-program-libary/compare/v0.9.28...v0.9.29) (2025-03-05)

**Note:** Version bump only for package @helium/monitor-service

## [0.9.28](https://github.com/helium/helium-program-libary/compare/v0.9.27...v0.9.28) (2025-03-05)

**Note:** Version bump only for package @helium/monitor-service

## [0.9.27](https://github.com/helium/helium-program-libary/compare/v0.9.26...v0.9.27) (2025-03-04)

**Note:** Version bump only for package @helium/monitor-service

## [0.9.26](https://github.com/helium/helium-program-libary/compare/v0.9.25...v0.9.26) (2025-03-03)

**Note:** Version bump only for package @helium/monitor-service

## [0.9.25](https://github.com/helium/helium-program-libary/compare/v0.9.23...v0.9.25) (2025-02-28)

**Note:** Version bump only for package @helium/monitor-service

## [0.9.24](https://github.com/helium/helium-program-libary/compare/v0.9.23...v0.9.24) (2025-02-26)

**Note:** Version bump only for package @helium/monitor-service

## [0.9.24-alpha.0](https://github.com/helium/helium-program-libary/compare/v0.9.23...v0.9.24-alpha.0) (2025-02-03)

**Note:** Version bump only for package @helium/monitor-service

## [0.9.23](https://github.com/helium/helium-program-libary/compare/v0.9.22...v0.9.23) (2025-01-31)

**Note:** Version bump only for package @helium/monitor-service

## [0.9.22](https://github.com/helium/helium-program-libary/compare/v0.9.21...v0.9.22) (2025-01-30)

**Note:** Version bump only for package @helium/monitor-service

## [0.9.21](https://github.com/helium/helium-program-libary/compare/v0.9.20...v0.9.21) (2025-01-30)

**Note:** Version bump only for package @helium/monitor-service

## [0.9.20](https://github.com/helium/helium-program-libary/compare/v0.9.19...v0.9.20) (2025-01-30)

**Note:** Version bump only for package @helium/monitor-service

## [0.9.19](https://github.com/helium/helium-program-libary/compare/v0.9.16...v0.9.19) (2025-01-07)

**Note:** Version bump only for package @helium/monitor-service

## [0.9.18](https://github.com/helium/helium-program-libary/compare/v0.9.12...v0.9.18) (2024-12-10)

**Note:** Version bump only for package @helium/monitor-service

## [0.9.17](https://github.com/helium/helium-program-libary/compare/v0.9.12...v0.9.17) (2024-12-10)

**Note:** Version bump only for package @helium/monitor-service

## [0.9.16](https://github.com/helium/helium-program-libary/compare/v0.9.15...v0.9.16) (2024-12-09)

**Note:** Version bump only for package @helium/monitor-service

## [0.9.15](https://github.com/helium/helium-program-libary/compare/v0.9.14...v0.9.15) (2024-11-20)

**Note:** Version bump only for package @helium/monitor-service

## [0.9.14](https://github.com/helium/helium-program-libary/compare/v0.9.12...v0.9.14) (2024-11-20)

**Note:** Version bump only for package @helium/monitor-service

## [0.9.13](https://github.com/helium/helium-program-libary/compare/v0.9.12...v0.9.13) (2024-11-18)

**Note:** Version bump only for package @helium/monitor-service

## [0.9.12](https://github.com/helium/helium-program-libary/compare/v0.9.2...v0.9.12) (2024-10-29)

**Note:** Version bump only for package @helium/monitor-service

## [0.9.11](https://github.com/helium/helium-program-libary/compare/v0.9.2...v0.9.11) (2024-10-29)

**Note:** Version bump only for package @helium/monitor-service

## [0.9.10](https://github.com/helium/helium-program-libary/compare/v0.9.8...v0.9.10) (2024-10-28)

**Note:** Version bump only for package @helium/monitor-service

## [0.9.9](https://github.com/helium/helium-program-libary/compare/v0.9.2...v0.9.9) (2024-10-28)

**Note:** Version bump only for package @helium/monitor-service

## [0.9.8](https://github.com/helium/helium-program-libary/compare/v0.9.7...v0.9.8) (2024-10-23)

**Note:** Version bump only for package @helium/monitor-service

## [0.9.7](https://github.com/helium/helium-program-libary/compare/v0.9.5...v0.9.7) (2024-10-04)

**Note:** Version bump only for package @helium/monitor-service

## [0.9.6](https://github.com/helium/helium-program-libary/compare/v0.9.2...v0.9.6) (2024-09-16)

**Note:** Version bump only for package @helium/monitor-service

## [0.9.5](https://github.com/helium/helium-program-libary/compare/v0.9.2...v0.9.5) (2024-09-10)

**Note:** Version bump only for package @helium/monitor-service

## [0.9.4](https://github.com/helium/helium-program-libary/compare/v0.9.0-alpha.9...v0.9.4) (2024-08-09)

**Note:** Version bump only for package @helium/monitor-service

## [0.9.3](https://github.com/helium/helium-program-libary/compare/v0.9.0-alpha.9...v0.9.3) (2024-08-09)

**Note:** Version bump only for package @helium/monitor-service

## [0.9.2](https://github.com/helium/helium-program-libary/compare/v0.9.1...v0.9.2) (2024-08-01)

**Note:** Version bump only for package @helium/monitor-service

## [0.9.1](https://github.com/helium/helium-program-libary/compare/v0.9.0...v0.9.1) (2024-07-30)

**Note:** Version bump only for package @helium/monitor-service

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

**Note:** Version bump only for package @helium/monitor-service

# [0.9.0-alpha.9](https://github.com/helium/helium-program-libary/compare/v0.9.0-alpha.8...v0.9.0-alpha.9) (2024-07-25)

**Note:** Version bump only for package @helium/monitor-service

# [0.9.0-alpha.8](https://github.com/helium/helium-program-libary/compare/v0.9.0-alpha.7...v0.9.0-alpha.8) (2024-07-25)

**Note:** Version bump only for package @helium/monitor-service

# [0.9.0-alpha.7](https://github.com/helium/helium-program-libary/compare/v0.9.0-alpha.6...v0.9.0-alpha.7) (2024-07-24)

**Note:** Version bump only for package @helium/monitor-service

# [0.9.0-alpha.6](https://github.com/helium/helium-program-libary/compare/v0.9.0-alpha.5...v0.9.0-alpha.6) (2024-07-24)

**Note:** Version bump only for package @helium/monitor-service

## [0.8.6](https://github.com/helium/helium-program-libary/compare/v0.8.5...v0.8.6) (2024-06-25)

**Note:** Version bump only for package @helium/monitor-service

## [0.8.5](https://github.com/helium/helium-program-libary/compare/v0.8.4...v0.8.5) (2024-06-25)

**Note:** Version bump only for package @helium/monitor-service

## [0.8.4](https://github.com/helium/helium-program-libary/compare/v0.8.3...v0.8.4) (2024-06-25)

**Note:** Version bump only for package @helium/monitor-service

## [0.8.3](https://github.com/helium/helium-program-libary/compare/v0.8.2...v0.8.3) (2024-06-24)

**Note:** Version bump only for package @helium/monitor-service

## [0.8.2](https://github.com/helium/helium-program-libary/compare/v0.8.1...v0.8.2) (2024-06-18)

**Note:** Version bump only for package @helium/monitor-service

## [0.8.1](https://github.com/helium/helium-program-libary/compare/v0.7.17...v0.8.1) (2024-06-18)

**Note:** Version bump only for package @helium/monitor-service

# [0.8.0](https://github.com/helium/helium-program-libary/compare/v0.7.17...v0.8.0) (2024-06-18)

**Note:** Version bump only for package @helium/monitor-service

## [0.7.17](https://github.com/helium/helium-program-libary/compare/v0.7.16...v0.7.17) (2024-06-05)

**Note:** Version bump only for package @helium/monitor-service

## [0.7.16](https://github.com/helium/helium-program-libary/compare/v0.7.12...v0.7.16) (2024-06-05)

**Note:** Version bump only for package @helium/monitor-service

## [0.7.15](https://github.com/helium/helium-program-libary/compare/v0.7.12...v0.7.15) (2024-06-05)

**Note:** Version bump only for package @helium/monitor-service

## [0.7.14](https://github.com/helium/helium-program-libary/compare/v0.7.12...v0.7.14) (2024-05-08)

**Note:** Version bump only for package @helium/monitor-service

## [0.7.13](https://github.com/helium/helium-program-libary/compare/v0.7.12...v0.7.13) (2024-05-08)

**Note:** Version bump only for package @helium/monitor-service

## [0.7.12](https://github.com/helium/helium-program-libary/compare/v0.7.11...v0.7.12) (2024-04-30)

**Note:** Version bump only for package @helium/monitor-service

## [0.7.11](https://github.com/helium/helium-program-libary/compare/v0.7.10...v0.7.11) (2024-04-29)

**Note:** Version bump only for package @helium/monitor-service

## [0.7.10](https://github.com/helium/helium-program-libary/compare/v0.7.9...v0.7.10) (2024-04-19)

**Note:** Version bump only for package @helium/monitor-service

## [0.7.9](https://github.com/helium/helium-program-libary/compare/v0.7.8...v0.7.9) (2024-04-18)

**Note:** Version bump only for package @helium/monitor-service

## [0.7.8](https://github.com/helium/helium-program-libary/compare/v0.7.7...v0.7.8) (2024-04-18)

**Note:** Version bump only for package @helium/monitor-service

## [0.7.7](https://github.com/helium/helium-program-libary/compare/v0.7.6...v0.7.7) (2024-04-15)

**Note:** Version bump only for package @helium/monitor-service

## [0.7.6](https://github.com/helium/helium-program-libary/compare/v0.7.5...v0.7.6) (2024-04-10)

**Note:** Version bump only for package @helium/monitor-service

## [0.7.5](https://github.com/helium/helium-program-libary/compare/v0.7.4...v0.7.5) (2024-04-10)

**Note:** Version bump only for package @helium/monitor-service

## [0.7.4](https://github.com/helium/helium-program-libary/compare/v0.7.3...v0.7.4) (2024-04-10)

**Note:** Version bump only for package @helium/monitor-service

## [0.7.3](https://github.com/helium/helium-program-libary/compare/v0.7.2...v0.7.3) (2024-04-04)

**Note:** Version bump only for package @helium/monitor-service

## [0.7.2](https://github.com/helium/helium-program-libary/compare/v0.7.1...v0.7.2) (2024-04-04)

**Note:** Version bump only for package @helium/monitor-service

## [0.7.1](https://github.com/helium/helium-program-libary/compare/v0.7.0...v0.7.1) (2024-04-02)

**Note:** Version bump only for package @helium/monitor-service

# [0.7.0](https://github.com/helium/helium-program-libary/compare/v0.6.42...v0.7.0) (2024-03-29)

**Note:** Version bump only for package @helium/monitor-service

## [0.6.42](https://github.com/helium/helium-program-libary/compare/v0.6.41...v0.6.42) (2024-03-19)

**Note:** Version bump only for package @helium/monitor-service

## [0.6.41](https://github.com/helium/helium-program-libary/compare/v0.6.40...v0.6.41) (2024-03-18)

**Note:** Version bump only for package @helium/monitor-service

## [0.6.40](https://github.com/helium/helium-program-libary/compare/v0.6.39...v0.6.40) (2024-03-18)

**Note:** Version bump only for package @helium/monitor-service

## [0.6.39](https://github.com/helium/helium-program-libary/compare/v0.6.38...v0.6.39) (2024-03-13)

**Note:** Version bump only for package @helium/monitor-service

## [0.6.38](https://github.com/helium/helium-program-libary/compare/v0.6.37...v0.6.38) (2024-03-11)

**Note:** Version bump only for package @helium/monitor-service

## [0.6.37](https://github.com/helium/helium-program-libary/compare/v0.6.35...v0.6.37) (2024-03-11)

**Note:** Version bump only for package @helium/monitor-service

## [0.6.36](https://github.com/helium/helium-program-libary/compare/v0.6.27...v0.6.36) (2024-03-08)

### Features

- **#559:** Use pyth oracle for mobile onboarding ([#566](https://github.com/helium/helium-program-libary/issues/566)) ([1b751e9](https://github.com/helium/helium-program-libary/commit/1b751e9a1aabbbe851ce828c4b2dfff46d18615a)), closes [#559](https://github.com/helium/helium-program-libary/issues/559)

## [0.6.35](https://github.com/helium/helium-program-libary/compare/v0.6.34...v0.6.35) (2024-03-04)

**Note:** Version bump only for package @helium/monitor-service

## [0.6.34](https://github.com/helium/helium-program-libary/compare/v0.6.33...v0.6.34) (2024-03-04)

**Note:** Version bump only for package @helium/monitor-service

## [0.6.33](https://github.com/helium/helium-program-libary/compare/v0.6.32...v0.6.33) (2024-03-01)

**Note:** Version bump only for package @helium/monitor-service

## [0.6.32](https://github.com/helium/helium-program-libary/compare/v0.6.31...v0.6.32) (2024-02-28)

**Note:** Version bump only for package @helium/monitor-service

## [0.6.31](https://github.com/helium/helium-program-libary/compare/v0.6.30...v0.6.31) (2024-02-28)

**Note:** Version bump only for package @helium/monitor-service

## [0.6.30](https://github.com/helium/helium-program-libary/compare/v0.6.29...v0.6.30) (2024-02-22)

**Note:** Version bump only for package @helium/monitor-service

## [0.6.29](https://github.com/helium/helium-program-libary/compare/v0.6.28...v0.6.29) (2024-02-06)

**Note:** Version bump only for package @helium/monitor-service

## [0.6.28](https://github.com/helium/helium-program-libary/compare/v0.6.27...v0.6.28) (2024-02-06)

### Features

- **#559:** Use pyth oracle for mobile onboarding ([#566](https://github.com/helium/helium-program-libary/issues/566)) ([1b751e9](https://github.com/helium/helium-program-libary/commit/1b751e9a1aabbbe851ce828c4b2dfff46d18615a)), closes [#559](https://github.com/helium/helium-program-libary/issues/559)

## [0.6.27](https://github.com/helium/helium-program-libary/compare/v0.6.25...v0.6.27) (2024-02-01)

**Note:** Version bump only for package @helium/monitor-service

## [0.6.26](https://github.com/helium/helium-program-libary/compare/v0.6.5...v0.6.26) (2024-01-31)

### Features

- **#495:** Add monitoring for claimable rewards and vehnt ([#507](https://github.com/helium/helium-program-libary/issues/507)) ([efc6813](https://github.com/helium/helium-program-libary/commit/efc6813839be4b323bea8110ad7762423dd13b82)), closes [#495](https://github.com/helium/helium-program-libary/issues/495) [#495](https://github.com/helium/helium-program-libary/issues/495)
- **#525:** Add prom metrics for price oracles, fix distributor oracle total rewards metric ([#528](https://github.com/helium/helium-program-libary/issues/528)) ([13a5cb8](https://github.com/helium/helium-program-libary/commit/13a5cb8d8936d1b5929379dafafd2907322dd473))

## [0.6.25](https://github.com/helium/helium-program-libary/compare/v0.6.24...v0.6.25) (2024-01-29)

**Note:** Version bump only for package @helium/monitor-service

## [0.6.24](https://github.com/helium/helium-program-libary/compare/v0.6.23...v0.6.24) (2024-01-29)

**Note:** Version bump only for package @helium/monitor-service

## [0.6.23](https://github.com/helium/helium-program-libary/compare/v0.6.20...v0.6.23) (2024-01-20)

**Note:** Version bump only for package @helium/monitor-service

## [0.6.22](https://github.com/helium/helium-program-libary/compare/v0.6.5...v0.6.22) (2024-01-19)

### Features

- **#495:** Add monitoring for claimable rewards and vehnt ([#507](https://github.com/helium/helium-program-libary/issues/507)) ([efc6813](https://github.com/helium/helium-program-libary/commit/efc6813839be4b323bea8110ad7762423dd13b82)), closes [#495](https://github.com/helium/helium-program-libary/issues/495) [#495](https://github.com/helium/helium-program-libary/issues/495)
- **#525:** Add prom metrics for price oracles, fix distributor oracle total rewards metric ([#528](https://github.com/helium/helium-program-libary/issues/528)) ([13a5cb8](https://github.com/helium/helium-program-libary/commit/13a5cb8d8936d1b5929379dafafd2907322dd473))

## [0.6.21](https://github.com/helium/helium-program-libary/compare/v0.6.20...v0.6.21) (2024-01-19)

**Note:** Version bump only for package @helium/monitor-service

## [0.6.20](https://github.com/helium/helium-program-libary/compare/v0.6.19...v0.6.20) (2024-01-19)

**Note:** Version bump only for package @helium/monitor-service

## [0.6.19](https://github.com/helium/helium-program-libary/compare/v0.6.17...v0.6.19) (2024-01-19)

**Note:** Version bump only for package @helium/monitor-service

## [0.6.18](https://github.com/helium/helium-program-libary/compare/v0.6.17...v0.6.18) (2024-01-19)

**Note:** Version bump only for package @helium/monitor-service

## [0.6.17](https://github.com/helium/helium-program-libary/compare/v0.6.16...v0.6.17) (2024-01-19)

**Note:** Version bump only for package @helium/monitor-service

## [0.6.16](https://github.com/helium/helium-program-libary/compare/v0.6.15...v0.6.16) (2024-01-16)

**Note:** Version bump only for package @helium/monitor-service

## [0.6.15](https://github.com/helium/helium-program-libary/compare/v0.6.14...v0.6.15) (2024-01-12)

**Note:** Version bump only for package @helium/monitor-service

## [0.6.14](https://github.com/helium/helium-program-libary/compare/v0.6.13...v0.6.14) (2024-01-11)

**Note:** Version bump only for package @helium/monitor-service

## [0.6.13](https://github.com/helium/helium-program-libary/compare/v0.6.12...v0.6.13) (2024-01-05)

**Note:** Version bump only for package @helium/monitor-service

## [0.6.12](https://github.com/helium/helium-program-libary/compare/v0.6.11...v0.6.12) (2024-01-02)

**Note:** Version bump only for package @helium/monitor-service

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

**Note:** Version bump only for package @helium/monitor-service

## [0.6.7](https://github.com/helium/helium-program-libary/compare/v0.6.6...v0.6.7) (2023-12-19)

**Note:** Version bump only for package @helium/monitor-service

## [0.6.6](https://github.com/helium/helium-program-libary/compare/v0.6.5...v0.6.6) (2023-12-13)

### Features

- **#495:** Add monitoring for claimable rewards and vehnt ([#507](https://github.com/helium/helium-program-libary/issues/507)) ([efc6813](https://github.com/helium/helium-program-libary/commit/efc6813839be4b323bea8110ad7762423dd13b82)), closes [#495](https://github.com/helium/helium-program-libary/issues/495) [#495](https://github.com/helium/helium-program-libary/issues/495)

## [0.6.5](https://github.com/helium/helium-program-libary/compare/v0.6.2...v0.6.5) (2023-12-08)

**Note:** Version bump only for package @helium/monitor-service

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

**Note:** Version bump only for package @helium/monitor-service

# [0.6.0](https://github.com/helium/helium-program-libary/compare/v0.5.0...v0.6.0) (2023-11-10)

**Note:** Version bump only for package @helium/monitor-service

# [0.5.0](https://github.com/helium/helium-program-libary/compare/v0.4.6...v0.5.0) (2023-11-09)

**Note:** Version bump only for package @helium/monitor-service

## [0.4.6](https://github.com/helium/helium-program-libary/compare/v0.4.5...v0.4.6) (2023-11-07)

**Note:** Version bump only for package @helium/monitor-service

## [0.4.5](https://github.com/helium/helium-program-libary/compare/v0.4.4...v0.4.5) (2023-11-07)

**Note:** Version bump only for package @helium/monitor-service

## [0.4.4](https://github.com/helium/helium-program-libary/compare/v0.4.1...v0.4.4) (2023-11-07)

**Note:** Version bump only for package @helium/monitor-service

## [0.4.3](https://github.com/helium/helium-program-libary/compare/v0.4.2...v0.4.3) (2023-10-26)

**Note:** Version bump only for package @helium/monitor-service

## [0.4.2](https://github.com/helium/helium-program-libary/compare/v0.4.1...v0.4.2) (2023-10-19)

**Note:** Version bump only for package @helium/monitor-service

## [0.4.1](https://github.com/helium/helium-program-libary/compare/v0.4.0...v0.4.1) (2023-10-12)

**Note:** Version bump only for package @helium/monitor-service

# [0.4.0](https://github.com/helium/helium-program-libary/compare/v0.2.21...v0.4.0) (2023-09-22)

**Note:** Version bump only for package @helium/monitor-service

## [0.3.2](https://github.com/helium/helium-program-libary/compare/v0.2.21...v0.3.2) (2023-09-16)

**Note:** Version bump only for package @helium/monitor-service

## [0.3.1](https://github.com/helium/helium-program-libary/compare/v0.2.21...v0.3.1) (2023-09-15)

**Note:** Version bump only for package @helium/monitor-service

# [0.3.0](https://github.com/helium/helium-program-libary/compare/v0.2.21...v0.3.0) (2023-09-14)

**Note:** Version bump only for package @helium/monitor-service

## [0.2.22](https://github.com/helium/helium-program-libary/compare/v0.2.21...v0.2.22) (2023-09-13)

**Note:** Version bump only for package @helium/monitor-service

## [0.2.15](https://github.com/helium/helium-program-libary/compare/v0.2.14...v0.2.15) (2023-07-31)

**Note:** Version bump only for package @helium/monitor-service

## [0.2.7](https://github.com/helium/helium-program-libary/compare/v0.2.6...v0.2.7) (2023-06-29)

**Note:** Version bump only for package @helium/monitor-service

## [0.2.3](https://github.com/helium/helium-program-libary/compare/v0.1.5...v0.2.3) (2023-06-16)

**Note:** Version bump only for package @helium/monitor-service

## [0.2.2](https://github.com/helium/helium-program-libary/compare/v0.1.5...v0.2.2) (2023-06-08)

**Note:** Version bump only for package @helium/monitor-service

## [0.2.1](https://github.com/helium/helium-program-libary/compare/v0.1.5...v0.2.1) (2023-06-08)

**Note:** Version bump only for package @helium/monitor-service

# [0.2.0](https://github.com/helium/helium-program-libary/compare/v0.1.5...v0.2.0) (2023-06-06)

**Note:** Version bump only for package @helium/monitor-service
