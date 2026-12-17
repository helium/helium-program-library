---
"@helium/blockchain-api": minor
---

migration.migrate now returns an optional `manualHotspots` list, `{ entityKey, reason }[]`, with every hotspot that needs a manual migration. Such a hotspot is in no transaction and not in `nextParams`, and a warning still names it. A hotspot whose fanout close rent the source wallet cannot pay is in the list, with that reason. The field is absent when no hotspot needs a manual migration. The new `coreAssets` input takes the MPL Core assets the source owns: skipped ones come back in `manualAssets`, and `nextParams.coreAssets` carries the rest. The new optional `manualAssets` output, `{ id, kind: "token" | "core", reason }[]`, lists the tokens (by mint) and MPL Core assets that the call skips and a retry cannot move.
