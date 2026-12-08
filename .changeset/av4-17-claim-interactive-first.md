---
"arbiter": patch
---

Changed: the worker starts waiting commands before queued member events and bulk runs, so a command no longer waits behind a burst of role events (AV4-17).
