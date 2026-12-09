---
"@helium/monitor-service": patch
---

Export `helium_subdao_fall_rate_headroom` and `helium_subdao_vehnt_last_calculated_ts` per sub DAO mint. Headroom is the sub DAO veHNT fall rate minus the fall rate corrections still queued in its epoch infos; below zero, end epoch fails.
