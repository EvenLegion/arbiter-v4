---
"arbiter": patch
---

Fixed: When claiming queued actions fails, the bot tries again after 5 seconds, then 30 seconds, then every 2 minutes, instead of waiting up to 15 minutes for the next poll (STE-2098).
