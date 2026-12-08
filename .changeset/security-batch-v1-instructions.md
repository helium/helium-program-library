---
"@helium/idls": minor
"@helium/hpl-crons-sdk": patch
"@helium/dc-auto-top-sdk": minor
"@helium/tuktuk-dca-sdk": minor
"@helium/welcome-pack-sdk": patch
"@helium/spl-utils": patch
"@helium/voter-stake-registry-hooks": patch
"@helium/automation-hooks": patch
"@helium/blockchain-api-service": patch
"@helium/helium-admin-cli": patch
"@helium/tuktuk-dca-service": patch
"@helium/tuktuk-pyth-service": patch
---

Breaking: callers move to the new V1 instructions: hpl-crons requeue_entity_claim_cron_v1, queue_relinquish_expired_vote_marker_v1, queue_relinquish_expired_proxy_vote_marker_v1 and return_pyth_task_v1; dc-auto-top close_auto_top_off_v1 and close_legacy_auto_top_off_v1; tuktuk-dca check_repay_v1. The V0 instructions, and welcome-pack claim_welcome_pack_v0, stay in the IDL and fail with the new Deprecated error. close_auto_top_off_v1 also takes the top off's dca account, and fails with DcaStillOpen until close_dca_v0 closes it. start_delegation_claim_bot_v1 now accepts only the position owner; admin tools that restart a bot move to start_delegation_claim_bot_v2, which also takes the epoch tracker. Ship these packages only after the program upgrades.
