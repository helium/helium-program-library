---
"@helium/blockchain-api": patch
"@helium/blockchain-api-service": patch
---

Reward contract create now returns up to two transactions so contracts with several recipients fit, and a retry after the first one lands returns only the second.

Create rejects a schedule over 64 characters, a welcome pack with more than 5 recipients, and returns TRANSACTION_TOO_LARGE when a transaction does not fit.
