---
"@helium/blockchain-api": patch
---

Reward contract create now returns up to two transactions so contracts with several recipients fit, and a retry after the first one lands returns only the second.
