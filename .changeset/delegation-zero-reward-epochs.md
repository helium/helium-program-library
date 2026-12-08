---
"@helium/voter-stake-registry-hooks": patch
"@helium/blockchain-api-service": patch
---

Claim an epoch that issued no delegation rewards instead of skipping it. The claim pays zero and marks the epoch claimed, so it no longer blocks a delegation change or close.
