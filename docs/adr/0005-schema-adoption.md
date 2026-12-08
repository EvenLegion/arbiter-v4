# 0005: Adopt v3's schema with Drizzle; expand-only migrations

Status: accepted 2026-12-08.

## Context

The owner (Spacesai1or) chose Drizzle and the existing production database, IDs and migration history as the baseline. v3's history is six Prisma migrations (15 tables, plain DDL plus division seed rows; nothing an ORM schema cannot express). v3 must be able to resume against the database after v4 has written to it, and v4 must upgrade without downtime ([ADR 0015](0015-zero-downtime-upgrades.md)).

## Decision

### Baseline

- `db/v3-baseline/` holds v3's six `migration.sql` files, byte for byte, and `checksums.json` with each file's SHA-256 (the value Prisma stores in `_prisma_migrations.checksum`). Never edit this folder.
- Drizzle migration `0000_v3_baseline.sql` is those six files concatenated in order. A fresh database is therefore built from the same DDL as production. The Drizzle schema (`src/db/schema/`) and the 0000 snapshot come from `drizzle-kit pull` against a database built that way.
- v4 keeps v3's names: PascalCase tables, camelCase columns, `timestamp(3)` in UTC. New tables and columns follow the same convention. The dormant tables (`Healthcheck`, `ApiIntegration`, `ApiCredential`) stay declared in `schema/dormant.ts` so generated diffs never drop them; no code uses them.
- Prisma did two things in the client that Drizzle must repeat: `updatedAt` has no database default (use `$onUpdate`), and string IDs are client-generated UUIDs in `text` columns (use `$defaultFn`).

### Migrate runner

`src/db/migrate.ts` is our own small runner: it takes a transaction-scoped advisory lock, refuses edited or unknown migrations by hash, and applies pending ones in one transaction. On a database with no Drizzle history it decides:

| Database state                           | What the runner does                                                                                                                          |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Empty                                    | Runs 0000 and everything after it.                                                                                                            |
| Has `_prisma_migrations` (a v3 database) | Checks that the finished Prisma migrations are exactly the six in `checksums.json`. If so, records 0000 as applied without running it, then applies the rest. If not, stops and lists the difference. |
| Anything else                            | Stops.                                                                                                                                        |

`_prisma_migrations` is never modified. Local rehearsal of both paths is part of AV4-02; production adoption is slice 8.

- Adoption verifies v3's migration history, not the live schema. A hotfix applied by hand or a `prisma db push` on production is adopted silently, so the cutover rehearsal (AV4-95) diffs the production copy's schema against a freshly replayed v3 database. A checksum Prisma stored for a CRLF copy of a file differs from ours; the runner refuses and lists it, which is safe.
- The runner waits at most 30 s for the advisory lock (`lock_timeout` set before taking it) and then fails with "Another migration is running", so a migrate session stuck holding the lock cannot hang every later deploy and start (STE-2072). After taking the lock the runner sets `lock_timeout` to 5 s. A migration that queues behind an open transaction fails the deploy at the migrate step, while the old instance keeps serving, instead of stalling every query on the table.
- Everything runs in one transaction, so a migration cannot use `CREATE INDEX CONCURRENTLY` or its own `BEGIN`/`COMMIT`; `check:migrations` refuses the latter. At this data size a plain index build takes moments.

### Expand-only

Until a later release removes the need, every migration must be safe for the previous version of the bot, and for v3, to keep running against:

- Allowed: new tables, new nullable columns or columns with defaults, new indexes, new enum types, backfills that are safe to re-run, loosening a constraint.
- Not allowed: dropping or renaming a table or column, changing a type, `SET NOT NULL`, adding a value to an existing v3 enum (Prisma fails on unknown enum values), a unique index that v3's writes can violate.
- A contract migration (the cleanup) ships in a later release than the code that stopped using the old shape, and carries a `-- contract:` header naming that release. `scripts/check-migrations.ts` fails CI on a forbidden statement without the header.
- One migration PR is open at a time. Migration tickets are serialised in [tickets.md](../plan/tickets.md).

### v4's first additive migration (AV4-04)

- `Action`, `ActionItem` ([ADR 0001](0001-durable-actions.md)).
- `Merit.points`, `Merit.source`, `Merit.retryKey` with a backfill ([ADR 0006](0006-award-points-and-retry-keys.md)).
- `Event.trackingLastTickAt`, `Event.trackedSeconds`, `Event.reviewReadyAt` ([ADR 0007](0007-attendance-without-redis.md)).
- `User.mergedIntoUserId`, `User.mergedAt` (account replacement history).
- Foreign keys `Merit.userId`, `Merit.awardedByUserId` and `Event.hostUserId` change from `ON DELETE CASCADE` to `RESTRICT`, so deleting a user row can no longer delete awards or hosted events.

### Reference data

Merit types, event tiers and divisions are rows, not migrations. `db/seed/reference.ts` upserts them for dev and test databases only. Production already has them and is never seeded by v4.

## Consequences

- Handwritten SQL is limited to migrations, the migrate runner, and the few statements where one statement is the guarantee: the tick (ADR 0007), the channel lock (ADR 0008), and event setup, end and finalize.
- Reads of merit totals keep a join until the contract migration ([ADR 0006](0006-award-points-and-retry-keys.md)).
- Drizzle and drizzle-kit versions are pinned to the versions in [ADR 0016](0016-tooling.md); AV4-02 follows that version's migration folder format.
