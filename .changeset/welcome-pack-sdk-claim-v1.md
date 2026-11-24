---
"@helium/welcome-pack-sdk": minor
---

Breaking: claimWelcomePack calls claim_welcome_pack_v1. It takes a required claimApprover, the claim key that the approval names and that signs the claim. The approval is bound to the pack and to that key. Claim task ids are now picked at random.
