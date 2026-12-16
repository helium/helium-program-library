---
"@helium/blockchain-api": minor
---

migration.migrate now returns an optional `manualHotspots` list, `{ entityKey, reason }[]`, with every hotspot that needs a manual migration. Such a hotspot is in no transaction and not in `nextParams`, and a warning still names it. A hotspot that the call skips for a retry is not in the list: when the source wallet cannot pay the fanout close rent, a warning names the hotspot, and the caller sends it again in a later call. The field is absent when no hotspot needs a manual migration.
