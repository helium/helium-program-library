---
"@helium/blockchain-api": minor
---

Breaking: welcome pack and reward contract invites and claims now take a required ephemeralPubkey. The invite is good only for a claim that this claim key signs. Clients must make the key, send its public key with the invite and with the claim, and sign the claim transaction with it.
