---
"@helium/migration-service": patch
---

`/top-wallets` now returns one page per request (`limit`, `offset`). Every paged route caps `limit` at 1000.
