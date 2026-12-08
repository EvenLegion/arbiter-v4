# 0006: Awards store their points and a retry key

Status: accepted 2026-12-08. Implements the direction the owner (Spacesai1or) accepted on 2026-12-02.

## Context

In v3 a `Merit` row stores only its type. Totals sum the type's current `meritAmount` at read time, so changing a type's amount rewrites history. `Merit` has no unique key, so a retried `/merit give` inserts a second award.

## Decision

Three nullable columns on `Merit`:

| Column     | Type                                     | Meaning                                                                                      |
| ---------- | ---------------------------------------- | -------------------------------------------------------------------------------------------- |
| `points`   | `int`                                    | Signed points of this award, copied from the merit type when the award is made.              |
| `source`   | enum `MeritSource`: `MANUAL`, `ATTENDANCE`, `HOST` | How the award was made. `NULL` on rows written before v4 or by v3.                 |
| `retryKey` | `text`, unique                           | Identity of the logical award. `NULL` on legacy rows.                                        |

Retry keys:

| Award                                   | `retryKey`                              |
| --------------------------------------- | --------------------------------------- |
| `/staff merits give`                    | `manual:<actionId>`                     |
| Attendance award at finalize            | `event:<eventId>:attendee:<userId>`     |
| Host award at finalize                  | `event:<eventId>:host`                  |

- Awards are written with one multi-row `INSERT … ON CONFLICT ("retryKey") DO NOTHING` and then read back by key, so running the write twice yields the same rows.
- A new command is a new action and therefore a new key: giving the same member the same merit twice on purpose still works, and so do several manual awards linked to one event.
- Zero-point awards (Tier 0) are still written.
- All existing rows are kept. The migration backfills `points` from the merit type for rows where it is `NULL`; the backfill is safe to re-run.

### Totals

`total = SUM(COALESCE(Merit.points, MeritType.meritAmount))`, in `src/features/merits/store.ts`: `meritTotals`, and `meritTotalsByUser` as a subquery, share one `COALESCE` expression. Every read of a total goes through them.

The `COALESCE` exists because v3 may write rows with no `points` if the owner rolls back after cutover. Merit type amounts must not be edited while rollback is possible. The contract migration (slice 8) re-runs the backfill, sets `points` `NOT NULL` and drops the join.

### Ranks

A member's rank is the highest badge tier whose floor is at or below their total (36 tiers, floors copied from v3's `packages/domain/src/meritBadge.ts`). It is computed, never stored. The legacy 50-level table survives only as the list of circled-number symbols stripped from nicknames and rejected in name requests.

## Consequences

- AV4-11 must prove parity on a v3-shaped fixture: for every member, award count, total and badge tier are equal before and after the backfill, including demerits and zero-point awards.
- Indexes and caches for totals are added only after the benchmark in AV4-11 shows a need.
