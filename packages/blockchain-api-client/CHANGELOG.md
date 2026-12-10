# Change Log

## 0.22.0

### Minor Changes

- 5383b18: Breaking: welcome pack and reward contract invites and claims now take a required ephemeralPubkey. The invite is good only for a claim that this claim key signs. Clients must make the key, send its public key with the invite and with the claim, and sign the claim transaction with it.
- 5ab3a65: swap.getInstructions now answers an expired quote with the typed error QUOTE_EXPIRED (status 400) instead of BAD_REQUEST. The message is unchanged and still starts with "Quote expired:". Clients that match on the BAD_REQUEST code must match QUOTE_EXPIRED; clients that match on the message prefix need no change.

### Patch Changes

- 866429f: Reward contract create now returns up to two transactions so contracts with several recipients fit, and a retry after the first one lands returns only the second.

  Create rejects a schedule over 64 characters, a welcome pack with more than 5 recipients, and returns TRANSACTION_TOO_LARGE when a transaction does not fit.

## 0.21.0

### Minor Changes

- [#1399](https://github.com/helium/helium-program-library/pull/1399) [`a64fa1a`](https://github.com/helium/helium-program-library/commit/a64fa1ae46c6342ffb30450e5edd2ef307819f39) Thanks [@bryzettler](https://github.com/bryzettler)! - Mark the ignored getInstructions inputs (dynamicComputeUnitLimit, useSharedAccounts, prioritizationFeeLamports) as deprecated in the schema and the OpenAPI spec, and log the user agent of callers that still send them. dynamicComputeUnitLimit no longer defaults to true, so in the parsed `GetInstructionsInput` type it is now `boolean | undefined`; nothing reads it.

- [#1399](https://github.com/helium/helium-program-library/pull/1399) [`e5046e7`](https://github.com/helium/helium-program-library/commit/e5046e734b96dffe6a5978f24b480e99eef87650) Thanks [@bryzettler](https://github.com/bryzettler)! - Bound Jupiter `/build` routes (maxAccounts 40, maxBytes 1080) so swaps fit one transaction with 100 bytes left for wallet guard instructions. A swap over 1132 bytes is built once more with maxBytes lowered by the exact overshoot, counted from the message even past the packet limit. If that is still too large, or Jupiter finds no route inside the lower bound, getInstructions refuses it with the new TRANSACTION_TOO_LARGE error (422) instead of returning an unsendable transaction. Other retry failures keep their own error. Governance batches share the same 100-byte wallet guard reserve.

## 0.20.0

### Minor Changes

- [#1394](https://github.com/helium/helium-program-library/pull/1394) [`1b3a199`](https://github.com/helium/helium-program-library/commit/1b3a199717f565b1bba4349d7fa7cb8833fc054b) Thanks [@madninja](https://github.com/madninja)! - `swap.getInstructions` builds the swap through Jupiter's Swap V2 `GET /swap/v2/build` instead of `POST /swap/v1/swap-instructions`. `/build` quotes the route again for the quote's input mint, output mint, `inAmount` and `slippageBps`, so the transaction metadata and action metadata carry the output amount `/build` returned. When a `/build` answer's `otherAmountThreshold` (the minimum output enforced on chain) is below the quote's but its `outAmount` still clears it, `/build` is asked once more with the slippage that keeps the quote's minimum, rounded down to whole basis points with a floor of 1 bp, so a re-quote that clears the quote's minimum by less than 1 bp is refused; a swap whose minimum still falls short is refused with `BAD_REQUEST` and a message to refresh the quote. An answer that fails validation is refused with `JUPITER_ERROR`, as are one whose mints or `inAmount` differ from the quote, and one with non-empty `otherInstructions`. The lookup tables `/build` names are read from chain by key. `getInstructions` takes an optional `excludeDexes`, forwarded to `/build` when set, and refuses a built route through one of its labels with `JUPITER_ERROR`. Every `/build` request also excludes `JupiterRfqV2` (Jupiter RFQ v2, whose fills need a market maker's co-signature), merged with the caller's labels without duplicates, and a built route through it is refused with `JUPITER_ERROR`. The balance check counts rent for each associated token account the `/build` setup instructions create with the taker as payer and that does not exist yet (the output account, also when `destinationTokenAccount` is set, intermediate accounts of a multi-hop route, and the wrapped SOL account of a SOL input), sized by its token program: 165 bytes for SPL Token, and for Token-2022 the account extensions the mint requires plus ImmutableOwner. An address that holds lamports but no data counts as not existing, and its lamports count toward its rent. `getInstructions` refuses a quote whose `swapMode` is not `ExactIn`, or whose `otherAmountThreshold` is not a base-10 amount, with `BAD_REQUEST`. `useSharedAccounts`, `dynamicComputeUnitLimit` and `prioritizationFeeLamports` are accepted and ignored: `/build` takes no shared-accounts option, and the server sets the compute unit limit and price itself. `swap.getQuote` quotes through `/build` too, for a placeholder taker, instead of Metis `GET /swap/v1/quote`, refuses an answer whose mints or `inAmount` differ from the request with `JUPITER_ERROR`, and returns only the quote fields: `inputMint`, `inAmount`, `outputMint`, `outAmount`, `otherAmountThreshold`, `swapMode`, `slippageBps`, `priceImpactPct` and `routePlan`. It also refuses a 200 answer that carries `error`, an amount that is not base-10 digits, and a quoted route through an excluded label, with `JUPITER_ERROR`. It no longer sends `excludeRouters=jupiterz`; it excludes `JupiterRfqV2` on top of the caller's `excludeDexes` instead. It refuses an `ExactOut` quote with `BAD_REQUEST`, because `/build` swaps an exact input only. A `/build` answer of `{"error":"No routes found"}` with HTTP 400 comes back as `BAD_REQUEST` from both procedures, not `JUPITER_ERROR`. `swap.getQuote` returns the `excludeDexes` it applied, and `swap.getInstructions` applies them again from the quote.

## 0.19.0

### Minor Changes

- [#1391](https://github.com/helium/helium-program-library/pull/1391) [`7c0e8ff`](https://github.com/helium/helium-program-library/commit/7c0e8ffa6d4e93d1957fd9daf801e16f1558b138) Thanks [@madninja](https://github.com/madninja)! - `getInstructions` takes an optional `useSharedAccounts`, and `getQuote` takes an optional `excludeDexes` (comma-separated Jupiter DEX labels). Each is forwarded to Jupiter only when set, so a caller that omits them sends the requests it sent before. `useSharedAccounts` is forwarded to Jupiter's swap-instructions request as the same-named field. `excludeDexes` is forwarded to Jupiter's quote request as the same-named query parameter, which leaves the named DEXes out of the quoted route, and is part of the quote cache key.

## 0.18.1

### Patch Changes

- [#1390](https://github.com/helium/helium-program-library/pull/1390) [`2fa5b26`](https://github.com/helium/helium-program-library/commit/2fa5b260bcffb17f10e26df67ddfc809519253b9) Thanks [@bryzettler](https://github.com/bryzettler)! - `closePosition` returns BAD_REQUEST for a Constant lockup position. The position must flip to Cliff and decay before it can close.

## 0.18.0

### Minor Changes

- [#1382](https://github.com/helium/helium-program-library/pull/1382) [`b9f2e83`](https://github.com/helium/helium-program-library/commit/b9f2e83885bcb64d0b4303ca61110a59d732c20e) Thanks [@bryzettler](https://github.com/bryzettler)! - Add `createWalletClaimAutomation` and `createEntityClaimAutomation`, which set up an automation and add its claims in one signing round. `getFundingEstimate` takes an optional `claims` input to price them. The cron cost per run now counts one schedule task per 5 claims, so funding for crons with 6 or more claims rises slightly (`createAutomation`, `fundAutomation`, `getAutomationStatus`, `getFundingEstimate`). `createAutomation` now declares `BAD_REQUEST` in its contract. A setup throws it when its transactions do not fit one bundle, including a schedule change whose teardown of the old claims is too large.

## 0.17.0

### Minor Changes

- [#1321](https://github.com/helium/helium-program-library/pull/1321) [`8bca988`](https://github.com/helium/helium-program-library/commit/8bca9885f18b2f9fa877f7ed329631878ef5f5f7) Thanks [@bryzettler](https://github.com/bryzettler)! - Remove fiat and webhooks contracts and schemas (Bridge on-ramp retired)

### Patch Changes

- [#1321](https://github.com/helium/helium-program-library/pull/1321) [`9e6faba`](https://github.com/helium/helium-program-library/commit/9e6faba9e13b7ff5d5dc50b0ce522a4945ecb175) Thanks [@bryzettler](https://github.com/bryzettler)! - Add a `module-sync` export condition so CommonJS consumers on Node 22.12+ can `require()` the client

## 0.16.1

### Patch Changes

- [#1345](https://github.com/helium/helium-program-library/pull/1345) [`d48d673`](https://github.com/helium/helium-program-library/commit/d48d673b802be2db71b2b8807edad8f98048743c) Thanks [@bryzettler](https://github.com/bryzettler)! - Charge the setup rent once on a first-time `createAutomation`. The cron job transfer no longer carries the base rent that `init_entity_claim_cron_v0` already takes from the wallet, so a first setup moves that much less SOL. `createAutomation` now prices its transfers and balance check with the same helper as `getFundingEstimate`.

  Count the task queue's min crank reward that `init_entity_claim_cron_v0` pays its schedule task. `getFundingEstimate`, `getAutomationStatus` and `createAutomation` add it to `rentFee` (and so to `totalSolNeeded`, the balance check and `estimatedSolFee`) when the wallet has no automation yet; existing automations are unchanged.

- [#1345](https://github.com/helium/helium-program-library/pull/1345) [`f766451`](https://github.com/helium/helium-program-library/commit/f7664510c368e1c9f545ff11cc6715c23699bb6b) Thanks [@bryzettler](https://github.com/bryzettler)! - Add an optional `schedule` input to `getFundingEstimate`, the same preset or raw crontab `createAutomation` takes. With it, the setup rent prices the cron job at that crontab's length, as `createAutomation` does, so a raw crontab over 15 characters is no longer under-quoted. Without it, the estimate is unchanged and still assumes the longest preset (15 characters).

## 0.16.0

### Minor Changes

- [#1299](https://github.com/helium/helium-program-library/pull/1299) [`2f6c363`](https://github.com/helium/helium-program-library/commit/2f6c36318d674c6360f2cec411df9e1dffbefdfb) Thanks [@bryzettler](https://github.com/bryzettler)! - governance.getPositions now returns a `delegation` object per position (null
  when not delegated) with the sub-DAO, lastClaimedEpoch, raw expirationTs,
  `claimableEpochCount` (epochs claimDelegationRewards would build instructions
  for right now), `requiredUnclaimedEpochCount` (unclaimed epochs
  close_delegation_v0 requires, issued or not) and `unissuedRequiredEpochCount`
  (the subset of those undelegatePosition is waiting on issuance for). The counts
  come from the same epoch-range and issuance test the claim builder uses, which
  now lives in a shared helper.

  The issuance test now gates HNT-era epochs on `DaoEpochInfoV0.doneIssuingRewards`
  (what claim_rewards_v1 checks) instead of the per-sub-DAO `rewardsIssuedAt`,
  which is set before the last sub-DAO has issued. Claims built in that window
  used to fail on-chain with EpochNotClosed.

  Note for consumers: web-helium-world currently mirrors this epoch range in
  `src/lib/governance/reward-math.ts` (`claimUpperBoundEpoch` /
  `payableUpperBoundEpoch`) and should switch to `claimableEpochCount` /
  `unissuedRequiredEpochCount` once it adopts this version.

## 0.15.2

### Patch Changes

- [#1286](https://github.com/helium/helium-program-library/pull/1286) [`d7b31af`](https://github.com/helium/helium-program-library/commit/d7b31afab5d4441db2a461dddec31d37c4e6e8c7) Thanks [@bryzettler](https://github.com/bryzettler)! - Report the transaction that actually failed a Jito bundle simulation: the error
  data, the Sentry extras and the classifier all use the failing transaction's own
  logs plus its index, instead of a flat concatenation of every transaction's logs.
  `SIMULATION_FAILED` data carries the new optional `failedTransactionIndex`.

- [#1286](https://github.com/helium/helium-program-library/pull/1286) [`d7b31af`](https://github.com/helium/helium-program-library/commit/d7b31afab5d4441db2a461dddec31d37c4e6e8c7) Thanks [@bryzettler](https://github.com/bryzettler)! - Stop resubmitting batches whose blockhash has expired. Expiry is decided from
  each transaction's own blockhash against the cluster's block height before a
  retry slot is consumed, and expired transactions are marked `expired` instead
  of retrying to the cap while Jito answers "bundle contains an expired
  blockhash". Submitting a transaction the cluster no longer accepts returns the
  new `BLOCKHASH_EXPIRED` error, carrying the blockhash and the index of the
  transaction in the batch, instead of a raw Jito message.

- [#1286](https://github.com/helium/helium-program-library/pull/1286) [`d7b31af`](https://github.com/helium/helium-program-library/commit/d7b31afab5d4441db2a461dddec31d37c4e6e8c7) Thanks [@bryzettler](https://github.com/bryzettler)! - Reject a swap quote whose input and output mint are the same. `GetQuoteInput`
  now requires the two mints to differ, so the request fails as a 400 before it
  reaches Jupiter instead of coming back as a `JUPITER_ERROR` 500 carrying
  Jupiter's `CIRCULAR_ARBITRAGE_IS_DISABLED`. Jupiter's client-side error codes
  (`CIRCULAR_ARBITRAGE_IS_DISABLED`, `TOKEN_NOT_TRADABLE`) map to `BAD_REQUEST`
  for both `swap.getQuote` and `swap.getInstructions`, and the swap UI leaves the
  counterpart token out of each picker so the pair can no longer be selected.

## 0.15.1

### Patch Changes

- [#1278](https://github.com/helium/helium-program-library/pull/1278) [`3484cf7`](https://github.com/helium/helium-program-library/commit/3484cf7cbf00ba8d116f4a4121e71808ee5e9b06) Thanks [@bryzettler](https://github.com/bryzettler)! - Fix bugs surfaced in prod logs:
  - Floor fractional proxy `expirationTime` instead of rejecting it
  - Dedupe hotspots across claim-rewards pages so Jito bundles never contain duplicate transactions
  - Refuse to build `closeDelegationV0` while a required epoch has no issued rewards (the program panics otherwise)
  - Serve the stored batch status when the on-chain status check fails instead of returning 500
  - Order the paginated hotspot query by asset so pages are stable, and dedupe within a page as well as across pages
  - Keep the safe-integer bound on proxy `expirationTime` after flooring
  - Rethrow database errors from the batch status check and build the fallback from a pre-check snapshot

## 0.15.0

### Minor Changes

- [#1279](https://github.com/helium/helium-program-library/pull/1279) [`c31dc01`](https://github.com/helium/helium-program-library/commit/c31dc01c35ebef6fd676e75451dddbefdcad5545) Thanks [@madninja](https://github.com/madninja)! - Add a `feePayer` option to `hotspots/update-info` (`"maker"` default, or `"owner"` to build the update here with the owner paying the fee, DC burn, and any mobile_info resize) and an optional third-party `feePayer` to `tokens/transfer` so a drained wallet's transfer can be paid by another account. Also verify delegate signatures and fee payers before the service signs or attributes anything, and require asset ownership on `updateRewardsDestination`, `createSplit`, and `deleteSplit`.

## 0.14.4

### Patch Changes

- [#1276](https://github.com/helium/helium-program-library/pull/1276) [`d917896`](https://github.com/helium/helium-program-library/commit/d917896aeb9defe0a67fe293451ecdb1e9c00418) Thanks [@bryzettler](https://github.com/bryzettler)! - Add `deriveLoadedAccountsDataSizeLimit` opt-out to `withPriorityFees` and `batchInstructionsToTxsWithPriorityFee`, and disable sim-derived loaded-accounts-data-size limits on wallet-signed transactions in blockchain-api, distributor-oracle, and voter-stake-registry-hooks. Wallets append guard instructions (Lighthouse) after sizing, which exceeded the derived limit and failed with `MaxLoadedAccountsDataSizeExceeded`.

## 0.14.3

### Patch Changes

- [#1269](https://github.com/helium/helium-program-library/pull/1269) [`7dcdd47`](https://github.com/helium/helium-program-library/commit/7dcdd47419a0b71eef8f1ef4e5aacf35282d27bd) Thanks [@bryzettler](https://github.com/bryzettler)! - Widen transaction batch tags to TEXT, bound the contract tag at 1000 chars, back off per-batch resubmissions, and clamp migration SOL transfers to the live source balance

## 0.14.2

### Patch Changes

- [#1232](https://github.com/helium/helium-program-library/pull/1232) [`adb63c2`](https://github.com/helium/helium-program-library/commit/adb63c2c5c2e15d45cf5a2a102bbeba6fa2a31a1) Thanks [@madninja](https://github.com/madninja)! - Let a multisig-held wallet use the governance endpoints. A Squads vault owns its assets through a program address, and eleven call sites derived associated token addresses without `allowOwnerOffCurve`, so `getAssociatedTokenAddressSync` threw `TokenOwnerOffCurveError` and failed the whole request rather than one derivation.

  `buildClaimInstructions` is one of them, and the claim, undelegate and delegate procedures all call it first, so claiming delegation rewards, undelegating, and re-delegating an expired position were unavailable to every vault-held veHNT position that had an unclaimed epoch. `delegate.ts` also derived the reward account this way when enabling autoclaim, so a vault could not turn automation back on.

  The derived address is identical either way and the on-chain programs re-validate the account they receive against their own `associated_token::authority` and `token::authority` constraints, so this decides whether a multisig can use an endpoint at all, not who is allowed to do what.

## 0.14.1

### Patch Changes

- [#1229](https://github.com/helium/helium-program-library/pull/1229) [`f64a0ea`](https://github.com/helium/helium-program-library/commit/f64a0ea9df61e2e52710e1cdcee7d4bd3c02e7f9) Thanks [@allenan](https://github.com/allenan)! - Stop tracing middleware in Sentry. The edge runtime's `tracesSampleRate: 1` emitted 155,763 bare `middleware GET` / `middleware POST` transactions in the 2026-07-12 billing period, duplicating timing the route transaction already records. That was 40% of this service's transaction volume and the largest single contributor to exhausting the org's shared 500k quota nine days into a thirty-day period, which rate-limits performance data for every other project in the org. Error reporting from middleware is unaffected.

## 0.14.0

### Minor Changes

- [#1206](https://github.com/helium/helium-program-library/pull/1206) [`77df26b`](https://github.com/helium/helium-program-library/commit/77df26b20ce9922b11f6b6e36b9f45b1a723e8bc) Thanks [@bryzettler](https://github.com/bryzettler)! - Add `governance.getPositions` (GET /positions/wallet/{wallet}) listing a wallet's voter-stake-registry positions with deposited amount, governing mint, and lockup info. Governance and migration contracts now also declare `RATE_LIMITED` errors.

## 0.13.0

### Minor Changes

- [#1224](https://github.com/helium/helium-program-library/pull/1224) [`a5d7e07`](https://github.com/helium/helium-program-library/commit/a5d7e073f3da1ab87816c982ec723c7e2158a5ac) Thanks [@bryzettler](https://github.com/bryzettler)! - Governance vote-building now reports skipped positions instead of silently dropping them. The vote response gains a `skipped: [{ positionMint, reason }]` array (reasons `maxChoicesReached` and `alreadyVotedThisChoice`), and the all-positions-skipped case throws a new `ALL_POSITIONS_SKIPPED` error carrying the same skip report. Additive change — existing consumers keep working.

## 0.12.0

### Minor Changes

- [#1223](https://github.com/helium/helium-program-library/pull/1223) [`9431155`](https://github.com/helium/helium-program-library/commit/943115570fc36650cdc83471fdf1ca66c491e6bb) Thanks [@madninja](https://github.com/madninja)! - Allow veHNT position transfer to a target position owned by another wallet. `positions/transfer` no longer requires the caller to own the target position, matching the on-chain `transferV0` constraint, and adds registrar/voting-mint-config compatibility checks between source and target.

## 0.11.18

### Patch Changes

- [`f290e9b`](https://github.com/helium/helium-program-library/commit/f290e9bd0fe4fe92b1848983aeee80547de1fd2c) Thanks [@ChewingGlass](https://github.com/ChewingGlass)! - Add multi transfer

## 0.11.17

### Patch Changes

- [#1171](https://github.com/helium/helium-program-library/pull/1171) [`97e4704`](https://github.com/helium/helium-program-library/commit/97e4704468ea44b153451b4e0a620db553f188bc) Thanks [@bryzettler](https://github.com/bryzettler)! - Fix Sentry errors with accurate fee calculations and ATA checks, and enrich actionMetadata with hotspot names, split details, and estimated pending rewards

All notable changes to this project will be documented in this file.
See [Conventional Commits](https://conventionalcommits.org) for commit guidelines.

## [0.11.16](https://github.com/helium/helium-program-library/compare/v0.11.15...v0.11.16) (2026-03-31)

**Note:** Version bump only for package @helium/blockchain-api

## [0.11.15](https://github.com/helium/helium-program-library/compare/v0.11.14...v0.11.15) (2026-03-27)

**Note:** Version bump only for package @helium/blockchain-api

## [0.11.14](https://github.com/helium/helium-program-library/compare/v0.11.13...v0.11.14) (2026-03-24)

**Note:** Version bump only for package @helium/blockchain-api

## [0.11.13](https://github.com/helium/helium-program-library/compare/v0.11.12...v0.11.13) (2026-03-19)

**Note:** Version bump only for package @helium/blockchain-api

## [0.11.12](https://github.com/helium/helium-program-library/compare/v0.11.11...v0.11.12) (2026-03-17)

**Note:** Version bump only for package @helium/blockchain-api
