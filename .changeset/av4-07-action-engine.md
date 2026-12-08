---
"arbiter": patch
---

Internal: Every action is recorded before it runs and goes through a durable engine that retries safe steps, never repeats a DM or new message blindly, resumes after a restart and reports what was and was not done (AV4-07).
