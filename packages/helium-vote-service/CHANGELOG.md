# Change Log

## 0.11.29

### Patch Changes

- ecccf0b: The proxy vote route keeps the crank reward in BN up to the transfer, and the task URL origin check now comes from hpl-crons-sdk.
- Updated dependencies [5383b18]
- Updated dependencies [5848f74]
- Updated dependencies [982493b]
- Updated dependencies [5383b18]
  - @helium/hpl-crons-sdk@0.16.0
  - @helium/idls@0.13.0
  - @helium/helium-sub-daos-sdk@0.13.3
  - @helium/voter-stake-registry-sdk@0.13.3
  - @helium/spl-utils@0.16.1
  - @helium/no-emit-sdk@0.12.3

## 0.11.28

### Patch Changes

- Updated dependencies [[`b9f2e83`](https://github.com/helium/helium-program-library/commit/b9f2e83885bcb64d0b4303ca61110a59d732c20e), [`09bb2ff`](https://github.com/helium/helium-program-library/commit/09bb2ff276f4001bee96a9c9e0cf39a0a8f5b0a9), [`a2c4c17`](https://github.com/helium/helium-program-library/commit/a2c4c1781fde099142fb437825df591d133cb4c3)]:
  - @helium/hpl-crons-sdk@0.15.2
  - @helium/idls@0.12.3
  - @helium/spl-utils@0.16.0
  - @helium/helium-sub-daos-sdk@0.13.2
  - @helium/no-emit-sdk@0.12.2
  - @helium/voter-stake-registry-sdk@0.13.2

## 0.11.27

### Patch Changes

- [#1322](https://github.com/helium/helium-program-library/pull/1322) [`eb7ab89`](https://github.com/helium/helium-program-library/commit/eb7ab8923da347ca11ded2a94dd5414cb91e835a) Thanks [@bryzettler](https://github.com/bryzettler)! - Move the service to Fastify 5

## 0.11.26

### Patch Changes

- [#1367](https://github.com/helium/helium-program-library/pull/1367) [`e7a9362`](https://github.com/helium/helium-program-library/commit/e7a936255322fb4e4541d7b43525880a175d20fd) Thanks [@bryzettler](https://github.com/bryzettler)! - Use finalized commitment in place of confirmed now that mainnet runs Alpenglow.

## 0.11.25

### Patch Changes

- Updated dependencies [[`07e6c4c`](https://github.com/helium/helium-program-library/commit/07e6c4c62a62091d290a3b10437ce4d1bcc5b12f), [`ccd06d5`](https://github.com/helium/helium-program-library/commit/ccd06d5f39e90e9f1ef6630fe7608d02f57915c1), [`c0235ed`](https://github.com/helium/helium-program-library/commit/c0235ed8d17e48cd9177dcfd3635352bde70582c), [`6a22e08`](https://github.com/helium/helium-program-library/commit/6a22e08060b9470ae65a8a447c22157f436e7973)]:
  - @helium/idls@0.12.2
  - @helium/spl-utils@0.15.0
  - @helium/helium-sub-daos-sdk@0.13.1
  - @helium/hpl-crons-sdk@0.15.1
  - @helium/no-emit-sdk@0.12.1
  - @helium/voter-stake-registry-sdk@0.13.1

## 0.11.24

### Patch Changes

- Updated dependencies [[`5130be3`](https://github.com/helium/helium-program-library/commit/5130be3537db5c7d75b366eb6b52bbbfd728e297), [`5130be3`](https://github.com/helium/helium-program-library/commit/5130be3537db5c7d75b366eb6b52bbbfd728e297)]:
  - @helium/spl-utils@0.14.1
  - @helium/hpl-crons-sdk@0.15.0
  - @helium/idls@0.12.1

## 0.11.23

### Patch Changes

- Updated dependencies [[`9f99b45`](https://github.com/helium/helium-program-library/commit/9f99b458c442cd11909e7fccb4db33f373c33c8b), [`0888cd5`](https://github.com/helium/helium-program-library/commit/0888cd5ccae217e3b4c07e18459cc9f6ef2dbfc0), [`6f11300`](https://github.com/helium/helium-program-library/commit/6f11300031422e9468dc9c0ad813fad9eaa76d3c), [`b26c94b`](https://github.com/helium/helium-program-library/commit/b26c94b2447cdc03eb0b997e7efcae7ed2891325), [`a9b1301`](https://github.com/helium/helium-program-library/commit/a9b13019bb52e8e9015f3fcfaabb4308c8aeddc6), [`4dbe762`](https://github.com/helium/helium-program-library/commit/4dbe762512abea5d53f4ca59d96385a158c7f283)]:
  - @helium/account-fetch-cache@0.11.17
  - @helium/helium-sub-daos-sdk@0.13.0
  - @helium/hpl-crons-sdk@0.14.0
  - @helium/idls@0.12.0
  - @helium/no-emit-sdk@0.12.0
  - @helium/spl-utils@0.14.0
  - @helium/voter-stake-registry-sdk@0.13.0

## 0.11.22

### Patch Changes

- [#1302](https://github.com/helium/helium-program-library/pull/1302) [`7d0fec1`](https://github.com/helium/helium-program-library/commit/7d0fec10a7a979d220f0062dec202ce6372d7071) Thanks [@bryzettler](https://github.com/bryzettler)! - Bump @helium/tuktuk-sdk, @helium/tuktuk-idls and @helium/cron-sdk to ^0.1.1. The delegate
  endpoint keeps returning BAD_REQUEST when the automation task queue has fewer free slots
  than positions, now that `nextAvailableTaskIds` throws instead of returning a short list.
- Updated dependencies [[`7d0fec1`](https://github.com/helium/helium-program-library/commit/7d0fec10a7a979d220f0062dec202ce6372d7071)]:
  - @helium/hpl-crons-sdk@0.13.0

## 0.11.21

### Patch Changes

- Updated dependencies [[`35e7e30`](https://github.com/helium/helium-program-library/commit/35e7e302596eda528af6d8a327e9bfbb285b789c), [`1e752e6`](https://github.com/helium/helium-program-library/commit/1e752e6af23e3f0f4eb96978c13b7188d6162943), [`991210f`](https://github.com/helium/helium-program-library/commit/991210f9290d8fc97166722489ca511dbbb8194e)]:
  - @helium/idls@0.11.27
  - @helium/hpl-crons-sdk@0.12.0
  - @helium/helium-sub-daos-sdk@0.12.0
  - @helium/spl-utils@0.13.3

## 0.11.20

### Patch Changes

- Updated dependencies [[`79889b1`](https://github.com/helium/helium-program-library/commit/79889b13c1cc3654fa29c02ca5d5a2fc293f0e96), [`580baa2`](https://github.com/helium/helium-program-library/commit/580baa257ffcc4ce593d9caeba9d096ba9a288a1), [`c49ab38`](https://github.com/helium/helium-program-library/commit/c49ab38eb4a710d50bd905465e8b3041a74aeb9a)]:
  - @helium/idls@0.11.22
  - @helium/spl-utils@0.13.0
  - @helium/helium-sub-daos-sdk@0.11.19
  - @helium/hpl-crons-sdk@0.11.19
  - @helium/no-emit-sdk@0.11.18
  - @helium/voter-stake-registry-sdk@0.12.2

## 0.11.19

### Patch Changes

- Updated dependencies [[`c6e759e`](https://github.com/helium/helium-program-library/commit/c6e759e421db942e69d6ad357c65d735e0ca2bae)]:
  - @helium/spl-utils@0.12.0
  - @helium/helium-sub-daos-sdk@0.11.18
  - @helium/hpl-crons-sdk@0.11.18
  - @helium/no-emit-sdk@0.11.17
  - @helium/voter-stake-registry-sdk@0.12.1

## 0.11.18

### Patch Changes

- [`fa33546`](https://github.com/helium/helium-program-library/commit/fa3354666d48ddac4825b5a0d6fc1a23d3b27e42) Thanks [@bryzettler](https://github.com/bryzettler)! - Resolve positions_with_vetokens.sql and the helium-vote-proxies dir relative to the package root instead of keying off NODE_ENV and cwd, fixing ENOENT crash when running the compiled build without NODE_ENV=production

## 0.11.17

### Patch Changes

- Updated dependencies [[`a5d7e07`](https://github.com/helium/helium-program-library/commit/a5d7e073f3da1ab87816c982ec723c7e2158a5ac)]:
  - @helium/voter-stake-registry-sdk@0.12.0
  - @helium/helium-sub-daos-sdk@0.11.17
  - @helium/hpl-crons-sdk@0.11.17

All notable changes to this project will be documented in this file.
See [Conventional Commits](https://conventionalcommits.org) for commit guidelines.

## [0.11.16](https://github.com/helium/helium-program-library/compare/v0.11.15...v0.11.16) (2026-03-31)

**Note:** Version bump only for package @helium/helium-vote-service

## [0.11.15](https://github.com/helium/helium-program-library/compare/v0.11.14...v0.11.15) (2026-03-27)

**Note:** Version bump only for package @helium/helium-vote-service

## [0.11.14](https://github.com/helium/helium-program-library/compare/v0.11.13...v0.11.14) (2026-03-24)

### Bug Fixes

- process inner instructions in Solana execution order ([#1153](https://github.com/helium/helium-program-library/issues/1153)) ([6162ddf](https://github.com/helium/helium-program-library/commit/6162ddf3658c91fe853e5826c41f55bbf2be046a))

## [0.11.13](https://github.com/helium/helium-program-library/compare/v0.11.12...v0.11.13) (2026-03-19)

**Note:** Version bump only for package @helium/helium-vote-service

## [0.11.12](https://github.com/helium/helium-program-library/compare/v0.11.11...v0.11.12) (2026-03-17)

**Note:** Version bump only for package @helium/helium-vote-service

## [0.11.11](https://github.com/helium/helium-program-libary/compare/v0.11.10...v0.11.11) (2026-02-11)

**Note:** Version bump only for package @helium/helium-vote-service

## [0.11.10](https://github.com/helium/helium-program-libary/compare/v0.11.9...v0.11.10) (2026-02-04)

**Note:** Version bump only for package @helium/helium-vote-service

## [0.11.9](https://github.com/helium/helium-program-libary/compare/v0.11.8...v0.11.9) (2026-02-03)

**Note:** Version bump only for package @helium/helium-vote-service

## [0.11.8](https://github.com/helium/helium-program-libary/compare/v0.11.7...v0.11.8) (2026-01-30)

**Note:** Version bump only for package @helium/helium-vote-service

## [0.11.7](https://github.com/helium/helium-program-libary/compare/v0.11.6...v0.11.7) (2025-12-16)

**Note:** Version bump only for package @helium/helium-vote-service

## [0.11.6](https://github.com/helium/helium-program-libary/compare/v0.11.5...v0.11.6) (2025-10-27)

**Note:** Version bump only for package @helium/helium-vote-service

## [0.11.5](https://github.com/helium/helium-program-libary/compare/v0.11.4...v0.11.5) (2025-10-13)

**Note:** Version bump only for package @helium/helium-vote-service

## [0.11.4](https://github.com/helium/helium-program-libary/compare/v0.11.3...v0.11.4) (2025-09-22)

**Note:** Version bump only for package @helium/helium-vote-service

## [0.11.3](https://github.com/helium/helium-program-libary/compare/v0.11.2...v0.11.3) (2025-09-18)

**Note:** Version bump only for package @helium/helium-vote-service

## [0.11.2](https://github.com/helium/helium-program-libary/compare/v0.11.1...v0.11.2) (2025-09-18)

**Note:** Version bump only for package @helium/helium-vote-service

## [0.11.1](https://github.com/helium/helium-program-libary/compare/v0.11.0...v0.11.1) (2025-09-18)

**Note:** Version bump only for package @helium/helium-vote-service

# [0.11.0](https://github.com/helium/helium-program-libary/compare/v0.10.35...v0.11.0) (2025-09-17)

**Note:** Version bump only for package @helium/helium-vote-service

## [0.10.35](https://github.com/helium/helium-program-libary/compare/v0.10.34...v0.10.35) (2025-08-19)

**Note:** Version bump only for package @helium/helium-vote-service

## [0.10.34](https://github.com/helium/helium-program-libary/compare/v0.10.33...v0.10.34) (2025-08-05)

**Note:** Version bump only for package @helium/helium-vote-service

## [0.10.33](https://github.com/helium/helium-program-libary/compare/v0.10.32...v0.10.33) (2025-08-01)

**Note:** Version bump only for package @helium/helium-vote-service

## [0.10.32](https://github.com/helium/helium-program-libary/compare/v0.10.31...v0.10.32) (2025-08-01)

**Note:** Version bump only for package @helium/helium-vote-service

## [0.10.31](https://github.com/helium/helium-program-libary/compare/v0.10.30...v0.10.31) (2025-08-01)

**Note:** Version bump only for package @helium/helium-vote-service

## [0.10.30](https://github.com/helium/helium-program-libary/compare/v0.10.29...v0.10.30) (2025-07-16)

**Note:** Version bump only for package @helium/helium-vote-service

## [0.10.29](https://github.com/helium/helium-program-libary/compare/v0.10.28...v0.10.29) (2025-07-15)

**Note:** Version bump only for package @helium/helium-vote-service

## [0.10.28](https://github.com/helium/helium-program-libary/compare/v0.10.27...v0.10.28) (2025-07-11)

**Note:** Version bump only for package @helium/helium-vote-service

## [0.10.27](https://github.com/helium/helium-program-libary/compare/v0.10.26...v0.10.27) (2025-07-09)

**Note:** Version bump only for package @helium/helium-vote-service

## [0.10.26](https://github.com/helium/helium-program-libary/compare/v0.10.25...v0.10.26) (2025-07-07)

**Note:** Version bump only for package @helium/helium-vote-service

## [0.10.25](https://github.com/helium/helium-program-libary/compare/v0.10.24...v0.10.25) (2025-07-02)

**Note:** Version bump only for package @helium/helium-vote-service

## [0.10.24](https://github.com/helium/helium-program-libary/compare/v0.10.23...v0.10.24) (2025-07-02)

**Note:** Version bump only for package @helium/helium-vote-service

## [0.10.23](https://github.com/helium/helium-program-libary/compare/v0.10.22...v0.10.23) (2025-07-02)

**Note:** Version bump only for package @helium/helium-vote-service

## [0.10.22](https://github.com/helium/helium-program-libary/compare/v0.10.21...v0.10.22) (2025-07-01)

**Note:** Version bump only for package @helium/helium-vote-service

## [0.10.21](https://github.com/helium/helium-program-libary/compare/v0.10.20...v0.10.21) (2025-07-01)

**Note:** Version bump only for package @helium/helium-vote-service

## [0.10.20](https://github.com/helium/helium-program-libary/compare/v0.10.19...v0.10.20) (2025-07-01)

**Note:** Version bump only for package @helium/helium-vote-service

## [0.10.19](https://github.com/helium/helium-program-libary/compare/v0.10.17...v0.10.19) (2025-06-26)

**Note:** Version bump only for package @helium/helium-vote-service

## [0.10.18](https://github.com/helium/helium-program-libary/compare/v0.10.14...v0.10.18) (2025-06-12)

**Note:** Version bump only for package @helium/helium-vote-service

## [0.10.17](https://github.com/helium/helium-program-libary/compare/v0.10.16...v0.10.17) (2025-06-10)

**Note:** Version bump only for package @helium/helium-vote-service

## [0.10.16](https://github.com/helium/helium-program-libary/compare/v0.10.15...v0.10.16) (2025-06-04)

**Note:** Version bump only for package @helium/helium-vote-service

## [0.10.15](https://github.com/helium/helium-program-libary/compare/v0.10.14...v0.10.15) (2025-05-27)

**Note:** Version bump only for package @helium/helium-vote-service

## [0.10.14](https://github.com/helium/helium-program-libary/compare/v0.9.34...v0.10.14) (2025-05-20)

## [0.10.3](https://github.com/helium/helium-program-libary/compare/v0.10.2...v0.10.3) (2025-03-25)

## [0.10.2](https://github.com/helium/helium-program-libary/compare/v0.10.1...v0.10.2) (2025-03-24)

## [0.10.1](https://github.com/helium/helium-program-libary/compare/v0.10.0...v0.10.1) (2025-03-21)

# [0.10.0](https://github.com/helium/helium-program-libary/compare/v0.9.31...v0.10.0) (2025-03-20)

**Note:** Version bump only for package @helium/helium-vote-service

## [0.10.13](https://github.com/helium/helium-program-libary/compare/v0.10.12...v0.10.13) (2025-05-12)

**Note:** Version bump only for package @helium/helium-vote-service

## [0.10.12](https://github.com/helium/helium-program-libary/compare/v0.10.11...v0.10.12) (2025-05-05)

**Note:** Version bump only for package @helium/helium-vote-service

## [0.10.11](https://github.com/helium/helium-program-libary/compare/v0.10.10...v0.10.11) (2025-04-30)

**Note:** Version bump only for package @helium/helium-vote-service

## [0.10.10](https://github.com/helium/helium-program-libary/compare/v0.10.9...v0.10.10) (2025-04-30)

**Note:** Version bump only for package @helium/helium-vote-service

## [0.10.9](https://github.com/helium/helium-program-libary/compare/v0.10.8...v0.10.9) (2025-04-30)

**Note:** Version bump only for package @helium/helium-vote-service

## [0.10.8](https://github.com/helium/helium-program-libary/compare/v0.9.34...v0.10.8) (2025-04-29)

## [0.10.3](https://github.com/helium/helium-program-libary/compare/v0.10.2...v0.10.3) (2025-03-25)

## [0.10.2](https://github.com/helium/helium-program-libary/compare/v0.10.1...v0.10.2) (2025-03-24)

## [0.10.1](https://github.com/helium/helium-program-libary/compare/v0.10.0...v0.10.1) (2025-03-21)

# [0.10.0](https://github.com/helium/helium-program-libary/compare/v0.9.31...v0.10.0) (2025-03-20)

**Note:** Version bump only for package @helium/helium-vote-service

## [0.10.7](https://github.com/helium/helium-program-libary/compare/v0.10.6...v0.10.7) (2025-04-22)

**Note:** Version bump only for package @helium/helium-vote-service

## [0.10.6](https://github.com/helium/helium-program-libary/compare/v0.10.5...v0.10.6) (2025-04-08)

**Note:** Version bump only for package @helium/helium-vote-service

## [0.10.5](https://github.com/helium/helium-program-libary/compare/v0.10.4...v0.10.5) (2025-04-07)

**Note:** Version bump only for package @helium/helium-vote-service

## [0.10.4](https://github.com/helium/helium-program-libary/compare/v0.10.3...v0.10.4) (2025-04-07)

**Note:** Version bump only for package @helium/helium-vote-service

## [0.10.3](https://github.com/helium/helium-program-libary/compare/v0.10.2...v0.10.3) (2025-03-25)

**Note:** Version bump only for package @helium/helium-vote-service

## [0.10.2](https://github.com/helium/helium-program-libary/compare/v0.10.1...v0.10.2) (2025-03-24)

**Note:** Version bump only for package @helium/helium-vote-service

## [0.10.1](https://github.com/helium/helium-program-libary/compare/v0.10.0...v0.10.1) (2025-03-21)

**Note:** Version bump only for package @helium/helium-vote-service

# [0.10.0](https://github.com/helium/helium-program-libary/compare/v0.9.30...v0.10.0) (2025-03-20)

**Note:** Version bump only for package @helium/helium-vote-service

## [0.9.31](https://github.com/helium/helium-program-libary/compare/v0.9.30...v0.9.31) (2025-03-13)

**Note:** Version bump only for package @helium/helium-vote-service

## [0.9.30](https://github.com/helium/helium-program-libary/compare/v0.9.29...v0.9.30) (2025-03-06)

**Note:** Version bump only for package @helium/helium-vote-service

## [0.9.29](https://github.com/helium/helium-program-libary/compare/v0.9.28...v0.9.29) (2025-03-05)

**Note:** Version bump only for package @helium/helium-vote-service

## [0.9.28](https://github.com/helium/helium-program-libary/compare/v0.9.27...v0.9.28) (2025-03-05)

**Note:** Version bump only for package @helium/helium-vote-service

## [0.9.27](https://github.com/helium/helium-program-libary/compare/v0.9.26...v0.9.27) (2025-03-04)

**Note:** Version bump only for package @helium/helium-vote-service

## [0.9.26](https://github.com/helium/helium-program-libary/compare/v0.9.25...v0.9.26) (2025-03-03)

**Note:** Version bump only for package @helium/helium-vote-service

## [0.9.25](https://github.com/helium/helium-program-libary/compare/v0.9.23...v0.9.25) (2025-02-28)

**Note:** Version bump only for package @helium/helium-vote-service

## [0.9.24](https://github.com/helium/helium-program-libary/compare/v0.9.23...v0.9.24) (2025-02-26)

**Note:** Version bump only for package @helium/helium-vote-service

## [0.9.24-alpha.0](https://github.com/helium/helium-program-libary/compare/v0.9.23...v0.9.24-alpha.0) (2025-02-03)

**Note:** Version bump only for package @helium/helium-vote-service

## [0.9.23](https://github.com/helium/helium-program-libary/compare/v0.9.22...v0.9.23) (2025-01-31)

**Note:** Version bump only for package @helium/helium-vote-service

## [0.9.22](https://github.com/helium/helium-program-libary/compare/v0.9.21...v0.9.22) (2025-01-30)

**Note:** Version bump only for package @helium/helium-vote-service

## [0.9.21](https://github.com/helium/helium-program-libary/compare/v0.9.20...v0.9.21) (2025-01-30)

**Note:** Version bump only for package @helium/helium-vote-service

## [0.9.20](https://github.com/helium/helium-program-libary/compare/v0.9.19...v0.9.20) (2025-01-30)

**Note:** Version bump only for package @helium/helium-vote-service

## [0.9.19](https://github.com/helium/helium-program-libary/compare/v0.9.16...v0.9.19) (2025-01-07)

**Note:** Version bump only for package @helium/helium-vote-service

## [0.9.18](https://github.com/helium/helium-program-libary/compare/v0.9.12...v0.9.18) (2024-12-10)

**Note:** Version bump only for package @helium/helium-vote-service

## [0.9.17](https://github.com/helium/helium-program-libary/compare/v0.9.12...v0.9.17) (2024-12-10)

**Note:** Version bump only for package @helium/helium-vote-service

## [0.9.16](https://github.com/helium/helium-program-libary/compare/v0.9.15...v0.9.16) (2024-12-09)

**Note:** Version bump only for package @helium/helium-vote-service

## [0.9.15](https://github.com/helium/helium-program-libary/compare/v0.9.14...v0.9.15) (2024-11-20)

**Note:** Version bump only for package @helium/helium-vote-service

## [0.9.14](https://github.com/helium/helium-program-libary/compare/v0.9.12...v0.9.14) (2024-11-20)

**Note:** Version bump only for package @helium/helium-vote-service

## [0.9.13](https://github.com/helium/helium-program-libary/compare/v0.9.12...v0.9.13) (2024-11-18)

**Note:** Version bump only for package @helium/helium-vote-service

## [0.9.12](https://github.com/helium/helium-program-libary/compare/v0.9.2...v0.9.12) (2024-10-29)

**Note:** Version bump only for package @helium/helium-vote-service

## [0.9.11](https://github.com/helium/helium-program-libary/compare/v0.9.2...v0.9.11) (2024-10-29)

**Note:** Version bump only for package @helium/helium-vote-service

## [0.9.10](https://github.com/helium/helium-program-libary/compare/v0.9.8...v0.9.10) (2024-10-28)

**Note:** Version bump only for package @helium/helium-vote-service

## [0.9.9](https://github.com/helium/helium-program-libary/compare/v0.9.2...v0.9.9) (2024-10-28)

**Note:** Version bump only for package @helium/helium-vote-service

## [0.9.8](https://github.com/helium/helium-program-libary/compare/v0.9.7...v0.9.8) (2024-10-23)

**Note:** Version bump only for package @helium/helium-vote-service

## [0.9.7](https://github.com/helium/helium-program-libary/compare/v0.9.5...v0.9.7) (2024-10-04)

**Note:** Version bump only for package @helium/helium-vote-service

## [0.9.6](https://github.com/helium/helium-program-libary/compare/v0.9.2...v0.9.6) (2024-09-16)

**Note:** Version bump only for package @helium/helium-vote-service

## [0.9.5](https://github.com/helium/helium-program-libary/compare/v0.9.2...v0.9.5) (2024-09-10)

**Note:** Version bump only for package @helium/helium-vote-service

## [0.9.4](https://github.com/helium/helium-program-libary/compare/v0.9.0-alpha.9...v0.9.4) (2024-08-09)

**Note:** Version bump only for package @helium/helium-vote-service

## [0.9.3](https://github.com/helium/helium-program-libary/compare/v0.9.0-alpha.9...v0.9.3) (2024-08-09)

**Note:** Version bump only for package @helium/helium-vote-service

## [0.9.2](https://github.com/helium/helium-program-libary/compare/v0.9.1...v0.9.2) (2024-08-01)

**Note:** Version bump only for package @helium/helium-vote-service

## [0.9.1](https://github.com/helium/helium-program-libary/compare/v0.9.0...v0.9.1) (2024-07-30)

**Note:** Version bump only for package @helium/helium-vote-service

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

**Note:** Version bump only for package @helium/helium-vote-service

# [0.9.0-alpha.9](https://github.com/helium/helium-program-libary/compare/v0.9.0-alpha.8...v0.9.0-alpha.9) (2024-07-25)

**Note:** Version bump only for package @helium/helium-vote-service

# [0.9.0-alpha.8](https://github.com/helium/helium-program-libary/compare/v0.9.0-alpha.7...v0.9.0-alpha.8) (2024-07-25)

**Note:** Version bump only for package @helium/helium-vote-service

# [0.9.0-alpha.7](https://github.com/helium/helium-program-libary/compare/v0.9.0-alpha.6...v0.9.0-alpha.7) (2024-07-24)

**Note:** Version bump only for package @helium/helium-vote-service

# [0.9.0-alpha.6](https://github.com/helium/helium-program-libary/compare/v0.9.0-alpha.5...v0.9.0-alpha.6) (2024-07-24)

**Note:** Version bump only for package @helium/helium-vote-service
