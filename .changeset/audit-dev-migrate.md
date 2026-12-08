---
"arbiter": patch
---

Internal: a migration waits at most 30 seconds for the migration lock, `pnpm commands:register` reads `.env`, each checkout gets its own dev database, and first-time setup no longer prints the database URL (STE-2067, STE-2072, STE-2074).
