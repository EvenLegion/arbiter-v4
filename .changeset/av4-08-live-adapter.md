---
"arbiter": patch
---

Internal: the bot connects to Discord through the live adapter, registers its guild commands, writes a readiness file once ingress is on and stops cleanly on SIGTERM (AV4-08).
