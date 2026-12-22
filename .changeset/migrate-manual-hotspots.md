---
"@helium/blockchain-api": minor
"@helium/blockchain-api-service": minor
---

migration.migrate now returns an optional `manualHotspots` list, `{ entityKey, reason }[]`, with every hotspot that needs a manual migration. Such a hotspot is in no transaction and not in `nextParams`, and a warning still names it. A hotspot whose fanout close rent the source wallet cannot pay is in the list, with that reason. The field is absent when no hotspot needs a manual migration. The new `coreAssets` input takes the MPL Core assets the source owns: skipped ones come back in `manualAssets`, and `nextParams.coreAssets` carries the rest. The new optional `manualAssets` output, `{ id, kind: "token" | "core", reason }[]`, lists the tokens (by mint) and MPL Core assets that the call skips, each with the reason. A later call moves one only after the named cause clears, for example when the mint is unpaused or the account is thawed. `tokens` and `coreAssets` now accept at most 100 entries each; a request with more is rejected, so callers send the rest in a later call.
