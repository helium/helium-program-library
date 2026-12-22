---
"@helium/migration-service": patch
---

Page `/migrate` over ids before joining the wide rows, and end queries after 30 s, so deep offsets no longer spill GBs of temp files on the database.
