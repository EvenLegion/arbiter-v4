---
"arbiter": patch
---

Fixed: a slow action is no longer run twice, database connections have a connect deadline and keepalive, a cancel just before a DM stops it, a bulk run's last save is recorded correctly, retries after a restart run on time, actions that never started within a day are dropped, a cancelled queued action ends at once with clearer wording, and closed DMs no longer pause background work (STE-2035, STE-2037, STE-2043, STE-2044, STE-2045, STE-2046, STE-2069, STE-2071).
