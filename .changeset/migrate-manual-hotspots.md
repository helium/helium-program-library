---
"@helium/blockchain-api": minor
---

migration.migrate now returns an optional `manualHotspots` list, `{ entityKey, reason }[]`, with every hotspot the call leaves out on purpose. Such a hotspot is in no transaction and not in `nextParams`, and a warning still names it. The field is absent when the call leaves no hotspot out.
