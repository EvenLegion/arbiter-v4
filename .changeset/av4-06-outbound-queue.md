---
"arbiter": patch
---

Internal: Discord side effects go through an outbound queue that puts interactive replies ahead of bulk work, paces background calls and pauses them on rate limits (AV4-06).
