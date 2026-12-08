# Where production Postgres should live

The owner (Spacesai1or), answering open decision N6 on the production database: "Prisma, but I'm open to migrating if there's a cheaper option. We also need to keep in mind v3's use of redis to avoid high write cost to Prisma." This note estimates v4's statement volume from the ADRs, prices it on Prisma Postgres and five alternatives, and recommends one. All prices were read from the linked official pages on 2026-12-08.

## Recommendation

- **Stay on Prisma Postgres, on the Starter plan ($10 a month).** v4 should send about 50,000 statements a month, and Starter includes 1,000,000. Even at 5× that volume, the bill stays at the $10 floor. Two managed plans are cheaper, and neither is worth a move:
  - **Fly.io Managed Postgres Developer ($4 a month)** has daily backups, like Starter, but only 256 MB of RAM and no published backup retention.
  - **Railway Hobby (about $5 a month)** is a single Postgres container, with no stated version and backups off by default. That makes it close to self-hosting.
  - Either one saves $5–6 a month, about $70 a year, at the cost of a migration with an outage and a new vendor. Staying on Prisma is chosen to avoid that effort, not because Prisma is the cheapest option.
- **Starter has no point-in-time recovery.** Add a nightly `pg_dump` to storage off the VPS, or move to Pro ($49) if losing up to a day of data is not acceptable. Set a spend cap on the workspace.
- **Do not bring Redis back for cost.** Attendance costs about 4,800 statements a month, which would be $0.04 even at Starter's overage rate. Redis would save nothing billable and would bring back the failure modes described in [ADR 0007](../adr/0007-attendance-without-redis.md).
- **Revisit only if the usage dashboard shows more than about 1M operations a month.** Above about 2.2M a month, Neon Launch running all the time is cheaper. A Postgres container on the VPS is always cheapest, but someone has to run it.

## 1. What v4 sends

### How Prisma counts

Prisma Postgres bills per operation: "one SQL statement sent to your database", counted at its proxy, so plain node-postgres and Drizzle pay the same as Prisma ORM ([FAQ](https://www.prisma.io/docs/postgres/faq), [pricing](https://www.prisma.io/pricing?view=full)).

- `BEGIN`, `COMMIT`, `ROLLBACK`, `SELECT 1` and failed statements each count as one operation.
- Opening a connection, and the Parse, Bind and Sync protocol steps, are free.
- So every `ctx.commit` transaction costs 2 operations more than the statements inside it.
- The pool must not run validation queries. node-postgres runs none by default.

### Assumptions

These are guesses, not measurements; AV4-31 and Prisma's usage page will replace them.

- 1,500 guild members.
- 40 events a month, averaging 2 hours with 25 attendees each.
- 100 read commands and 60 autocompletes a day.
- 20 staff actions a day.
- 50 human role changes a day (the echo filter drops the bot's own changes).
- 100 joins a month.
- 10 deploys a month.

### Estimate

The per-unit statement counts come from [ADR 0001](../adr/0001-durable-actions.md)'s statement budget, plus `BEGIN`/`COMMIT`.

| Source                                                                                                  | Per unit           | Units / month   | Statements / month |
| ------------------------------------------------------------------------------------------------------- | ------------------ | --------------- | ------------------ |
| Attendance ticks ([ADR 0007](../adr/0007-attendance-without-redis.md))                                  | 1 per event-minute | 40 × 120 min    | 4,800              |
| Event lifecycle: create, add channel, start, ping, end, 25 review decisions, finalize with 25 attendees | ≈ 230              | 40 events       | 9,200              |
| Read commands (`/rank`, `/merits`, paging) and autocomplete                                             | 3 and 1            | 3,000 and 1,800 | 10,800             |
| Staff actions (merits give, medals, accept, name changes)                                               | ≈ 8                | 600             | 4,800              |
| Gateway actions (`member.roles-changed`, `member.joined`)                                               | ≈ 8                | 1,600           | 12,800             |
| Worker fallback claim and tracker reload, every 15 minutes                                              | 2                  | 2,880           | 5,760              |
| Deploys: 2 minutes of startup claims every 5 s, migration check, tracker reloads                        | ≈ 40               | 10              | 400                |
| Bulk syncs (`/staff rank sync apply` and similar)                                                       | ≈ 50               | 4               | 200                |
| **Total**                                                                                               |                    |                 | **≈ 49,000**       |

- **Margin.** Doubling every assumption gives about 100,000 a month. The 5× case used below is 250,000.
- **Two instances during upgrades.** The overlap adds nothing in steady state ([ADR 0015](../adr/0015-zero-downtime-upgrades.md)). The cost is only the deploy row above.
- **Bulk work.** A large bulk run is small next to the total: finalizing 100 members and then giving all of them medals is about 60 statements.
- **Idle cost.** The biggest fixed cost is the 15-minute fallback, about 12% of the total, and it is what keeps an idle month above zero.

### Storage

- **Biggest new table.** `Action` rows (the steps JSON and the report, about 2 KB each, roughly 3,600 a month) add on the order of 10–20 MB a month with indexes.
- **Small tables.** `ActionItem`, `EventParticipantStat` and merits add far less.
- **Total.** v4 stays well under 1 GB for years, inside every plan's included storage. Measure the real starting size with `pg_database_size` during the AV4-81 rehearsal.

## 2. Options

The estimate is about 50k statements a month, and 5× is about 250k. "Always-on" means one small compute running all 730 hours of a month.

| Host and plan                                                                                                                                                                                             | Billing                        | Cost at 50k / 250k                                                                          | Postgres                                                                               | Backups / PITR                                                                                                                                         | Connections                                           |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ | ------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------- |
| **Prisma Postgres Free** ([pricing](https://www.prisma.io/pricing?view=full))                                                                                                                             | per statement                  | $0 / $0                                                                                     | 17                                                                                     | **none**                                                                                                                                               | 500 pooled / 45 direct                                |
| **Prisma Postgres Starter**                                                                                                                                                                               | per statement                  | **$10 / $10** (1M included, then $8 per million)                                            | 17                                                                                     | daily, 7 days; no PITR ([backups](https://www.prisma.io/docs/postgres/database/backups))                                                               | 1,000 pooled / 45 direct                              |
| Prisma Postgres Pro                                                                                                                                                                                       | per statement                  | $49 / $49 (10M included)                                                                    | 17                                                                                     | daily 7 days + 7-day PITR                                                                                                                              | 5,000 / 245                                           |
| Neon Launch ([pricing](https://neon.com/pricing))                                                                                                                                                         | compute-hours + storage        | about $19.70 / $19.70 always-on (0.25 CU × 730 h × $0.106, + $0.35/GB)                      | 14–19; 18 default ([policy](https://neon.com/docs/postgresql/postgres-version-policy)) | restore window up to 7 days, $0.20/GB-month                                                                                                            | pooler up to 10,000                                   |
| Supabase Pro + Micro ([pricing](https://supabase.com/pricing))                                                                                                                                            | flat + hourly compute          | $25 / $25 (the $10 credit covers Micro)                                                     | 17                                                                                     | daily, 7 days; PITR add-on about $100/month ([backups](https://supabase.com/docs/guides/platform/backups))                                             | 60 direct (IPv6 only without the add-on) / 200 pooler |
| AWS RDS db.t4g.micro, us-east-1 ([price list](https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonRDS/current/us-east-1/index.json), [pricing](https://aws.amazon.com/rds/postgresql/pricing/)) | flat hourly + storage          | about $14 / $14 ($11.68 instance + gp3 at $0.115/GB)                                        | not checked                                                                            | automated, 0–35 days, with PITR ([docs](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/USER_WorkingWithAutomatedBackups.BackupRetention.html)) | instance memory limits it; plenty for a pool of 10    |
| Fly.io Managed Postgres ([pricing](https://fly.io/pricing.md), [docs](https://docs.fly.io/mpg))                                                                                                           | flat                           | $4 Developer (256 MB, no PITR, no pooler); $38 Basic (with PITR)                            | 16, 17 or 18                                                                           | daily on all plans; PITR from Basic; retention not stated                                                                                              | Developer has no pooler                               |
| Railway Hobby ([pricing](https://railway.com/pricing), [backups](https://docs.railway.com/reference/backups))                                                                                             | per-second CPU, RAM and volume | about $5 / $5 (the $5 minimum likely covers a small idle Postgres; footprint not confirmed) | not stated                                                                             | volume backups on a schedule; on by default only for Pro templates                                                                                     | container limits                                      |
| Container on the bot's VPS ([versions](https://www.postgresql.org/support/versioning/))                                                                                                                   | none                           | about $0, plus cents for off-site dump storage                                              | any; use 17 to match dev                                                               | whatever we build: a `pg_dump` cron and an off-site copy                                                                                               | local, no limit that matters                          |

Notes:

- **Prisma Free** fits the estimate with 4× headroom. It is still unfit for production:
  - At 200k operations it blocks every query until the next month, after a one-time 24-hour grace.
  - It has no backups.
- **Neon.**
  - Scale-to-zero would lower the bill only if an open idle pool connection lets the compute suspend. The docs do not say, so that is unconfirmed.
  - Even if it did, the 15-minute fallback would wake the compute 96 times a day.
  - A cold start would also land on the path of read commands.
  - Neon Free's 100 CU-hours do not cover running all month.
- **AWS free tier.** The [free tier page](https://aws.amazon.com/free/) and the RDS pricing page disagree, so the table assumes no free tier.
- **Railway.** Egress through its public TCP proxy is billed at $0.05/GB.
- **Self-hosting.**
  - It puts Postgres back on the VPS that [v3 deficiencies](v3-deficiencies.md) describe as already memory-tight.
  - We would own minor upgrades, disk-full alerts, and proving that restores work.
  - It is the cheapest option, not the cheapest to run.

### When Prisma stops being cheapest

Starter costs $10 + $8 per million operations above 1M.

| Alternative | Monthly cost | Prisma Starter costs more above |
| ----------- | ------------ | ------------------------------- |
| AWS RDS     | about $14    | about 1.5M operations           |
| Neon Launch | about $20    | about 2.2M operations           |
| Supabase    | $25          | about 2.9M operations           |

- Above about 5.9M operations a month, Pro is cheaper than Starter ([pricing](https://www.prisma.io/pricing?view=full)).
- v4 would have to run 20–30× the estimate before any of this applies.

## 3. Is Redis needed for cost?

No.

- **v3.** v3 kept attendance in Redis (an `HINCRBY` per member per tick) so that Postgres saw nothing until the event ended ([v3 deficiencies](v3-deficiencies.md)).
- **v4.** v4 writes one statement per active event per minute, whatever the attendance ([ADR 0007](../adr/0007-attendance-without-redis.md)). At 40 two-hour events that is 4,800 statements a month, about 10% of the total.
- **The extreme case.** Even a per-member design (25 statements per tick) would be 120,000 a month. That is inside Starter's 1M and would cost $0.96 at the overage rate.
- **Other uses.** The other things v3 used Redis for were locks and the active-event set. v4 does both in Postgres at no extra steady-state cost ([ADR 0008](../adr/0008-postgres-locks.md)).
- **Conclusion.** With batching, Redis saves no measurable money, and it would bring back the stranded-event and lost-attendance failures.

## 4. Cutover

### Staying on Prisma Postgres

Nothing moves.

- **Connection strings.**
  - v4 uses the pooled host `pooled.db.prisma.io`, which is PgBouncer in transaction mode. That is safe because [ADR 0008](../adr/0008-postgres-locks.md) uses no session state or `LISTEN`.
  - Migrations and `pg_dump` use the direct host `db.prisma.io:5432`, with Postgres 17 client tools ([direct connections](https://www.prisma.io/docs/postgres/database/direct-connections), [pooling](https://www.prisma.io/docs/postgres/database/connection-pooling)).
  - The pooler closes connections that have been idle for 60 minutes and stops queries after 10 minutes. Both are harmless with node-postgres's pool.
- **Before cutover.**
  - Confirm the workspace is on Starter or above, not Free.
  - Set a spend cap.
  - Add the nightly dump.
- **After cutover.** Record operations per day from Prisma's dashboard for the first week. That replaces the estimate above, which is what N6 asks for.

### Moving to another host

Moving to another host is a stop-and-copy. Two instances on two databases would break exactly-once handling, so the [ADR 0015](../adr/0015-zero-downtime-upgrades.md) overlap cannot be used.

1. Create the target on Postgres 17.
2. Rehearse once: `pg_dump -Fc` from the direct host, `pg_restore` to the target, then compare row counts and `_prisma_migrations`.
3. At cutover, outside any event:
   1. Stop the bot.
   2. Dump and restore. For a database under 1 GB this takes minutes.
   3. Switch `DATABASE_URL`.
   4. Start the bot.

   Expect 5–15 minutes of downtime.

4. Keep the Prisma database read-only for a week as the rollback, then delete it.

Logical replication could cut the downtime to seconds, but Prisma's docs do not mention it, so it is unconfirmed.
