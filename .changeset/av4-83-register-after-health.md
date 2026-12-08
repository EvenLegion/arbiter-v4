---
"arbiter": patch
---

Internal: `deploy.sh` registers the slash commands only after the old slot has stopped, so a failed deploy leaves the old command set in place, and the image includes the reference data the bot needs to start (AV4-83).
