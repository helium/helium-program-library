---
"@helium/helium-vote-service": patch
---

The proxies static route no longer serves dotfiles, so the proxies clone's `.git` folder returns 404.
