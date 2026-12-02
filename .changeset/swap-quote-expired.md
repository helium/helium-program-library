---
"@helium/blockchain-api": minor
---

swap.getInstructions now answers an expired quote with the typed error QUOTE_EXPIRED (status 400) instead of BAD_REQUEST. The message is unchanged and still starts with "Quote expired:". Clients that match on the BAD_REQUEST code must match QUOTE_EXPIRED; clients that match on the message prefix need no change.
