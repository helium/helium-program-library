---
"@helium/idls": minor
"@helium/hpl-crons-sdk": patch
"@helium/dc-auto-top-sdk": patch
"@helium/tuktuk-dca-sdk": patch
"@helium/welcome-pack-sdk": patch
"@helium/spl-utils": patch
"@helium/voter-stake-registry-hooks": patch
"@helium/automation-hooks": patch
"@helium/blockchain-api-service": patch
"@helium/helium-admin-cli": patch
"@helium/tuktuk-dca-service": patch
"@helium/tuktuk-pyth-service": patch
---

Breaking: callers move to the new V1 instructions: hpl-crons requeue_entity_claim_cron_v1, queue_relinquish_expired_vote_marker_v1, queue_relinquish_expired_proxy_vote_marker_v1 and return_pyth_task_v1; dc-auto-top close_auto_top_off_v1 and close_legacy_auto_top_off_v1; tuktuk-dca check_repay_v1. The V0 instructions, and welcome-pack claim_welcome_pack_v0, stay in the IDL and fail with the new Deprecated error. Ship these packages only after the program upgrades.
