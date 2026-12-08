---
"arbiter": patch
---

Fixed: `/staff member migrate` refuses a half-written mention, reads both members fresh for its preview, keeps the role warning in a long preview, notes when both accounts have a pending name request, and copies no roles to an account replaced since; name change requests no longer get a second pending request, a stale review message or a wrong recovered thread, and event setup no longer adopts a stray thread of the same name (STE-2077, STE-2078, STE-2091).
