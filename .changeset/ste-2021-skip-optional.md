---
"arbiter": patch
---

Changed: on an action's last attempt, an optional step that hits a bug is skipped and named in the report, and one still rate-limited after an hour is skipped too, so the steps after it still run and the action ends partly done (STE-2021).
