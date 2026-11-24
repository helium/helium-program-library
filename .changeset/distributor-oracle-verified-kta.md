---
"@helium/distributor-oracle": minor
---

Breaking: the Database interface has a new required getKeyToAsset(address, dao) method, and getRewardableEntities and getRewardableEntitiesByDestination take an optional createIfMissing flag. The oracle now signs only for key to assets it finds in its database under the expected DAO, and verifies the on-chain remote task before it signs a tuktuk reward update.
