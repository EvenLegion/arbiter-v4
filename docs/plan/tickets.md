# Tickets

The build, slice by slice. One ticket is one PR.

- **Size**: S up to 150 changed lines, M 150 to 400, L 400 to 700. Lockfile and generated migration files do not count.
- **Effort**: the reasoning-effort setting for the worker. `medium` for routine work, `high` for concurrency, data and engine work.
- **Tests** is the whole list of tests for the ticket ([ADR 0010](../adr/0010-testing.md)). "unit" is a `*.test.ts`, "db" a `*.db.test.ts`. Do not add a suite per command. Where a ticket lists none, it needs none.
- **Smoke** means lines added to the [smoke checklist](dev-guild-smoke-test.md) for what only Discord can prove. Every ticket that adds a command or a port method adds them, whether or not the ticket says so.
- **Status**: `merged #n` names the pull request that shipped the ticket; `blocked` waits on the owner.
- **v3**: where to read v3's behaviour, relative to the v3 repository root. Copy rules and message text, not structure.
- Every ticket also needs `pnpm check` green and a release note ([AGENTS.md](../../AGENTS.md)).
- Only AV4-04 adds a migration. If another ticket finds it needs one, it says so in its PR and a maintainer serialises it.
- **Architecture-sensitive** tickets get an architecture review before merge ([ADR 0012](../adr/0012-automated-code-review.md)): AV4-02, 03, 04, 06, 07, 10, 31, 42, 60, 81, 82.

## Order and parallel groups

Tickets in the same wave can run at the same time once the earlier waves they depend on are merged.

| Wave | Tickets                        |
| ---- | ------------------------------ |
| A    | 01                             |
| B    | 02, 03                         |
| C    | 04, 05, 06                     |
| D    | 07, 08, 09, 11, 50             |
| E    | 10, 12, 13, 21, 30, 55, 60, 80 |
| F    | 14, 16, 20, 31, 32, 51, 54, 81 |
| G    | 17, 33, 40, 52, 53, 56, 61, 62, 82 |
| H    | 41, 43                         |
| I    | 42                             |
| J    | 90                             |

`src/features/index.ts` and the smoke checklist are append-only lists that many tickets touch; rebase before merge.

| Key    | Title                                              | Slice    | Depends on     | Size | Effort  | Status        |
| ------ | -------------------------------------------------- | -------- | -------------- | ---- | ------- | ------------- |
| AV4-01 | Scaffold, tooling, CI, `./dev`                     | 1        | —              | M    | medium  | merged #2     |
| AV4-02 | Database baseline, migrate runner, test databases  | 1        | 01             | L    | high    | merged #7     |
| AV4-03 | Discord port, FakeDiscord, router and ingress      | 1        | 01             | M    | high    | merged #6     |
| AV4-04 | v4 additive migration, reference seed, fixtures    | 1        | 02             | M    | high    | merged #9     |
| AV4-05 | App wiring and members core                        | 1        | 02, 03         | M    | medium  | merged #10    |
| AV4-06 | Outbound queue                                     | 1        | 03             | M    | high    | merged #8     |
| AV4-07 | Action engine core                                 | 1        | 04, 05         | L    | high    | merged #14    |
| AV4-08 | Live adapter, command registration, boot, shutdown | 1        | 05, 06         | M    | medium  | merged #12    |
| AV4-09 | `/rank`                                            | 1        | 04, 05         | M    | medium  | merged #15    |
| AV4-10 | Bulk items, progress, reports, `/staff actions`    | 1        | 06, 07         | L    | high    | merged #26, #27 |
| AV4-16 | Reply on long requeue                              | 1        | 10             | S    | medium  | merged #35    |
| AV4-11 | Award store, totals, parity, benchmark             | 2        | 04, 05         | M    | high    | merged #17    |
| AV4-12 | `/merits`                                          | 2        | 09, 11         | S    | medium  | merged #20    |
| AV4-13 | Badge role reconcile                               | 2        | 05, 06, 11     | M    | high    | merged #19    |
| AV4-14 | `/staff merits give`                               | 2        | 07, 11, 13     | M    | high    | merged #23    |
| AV4-17 | Claim interactive actions first                    | 1        | 10, 51         | S    | medium  | merged #33    |
| AV4-20 | `/staff rank sync`                                 | 3        | 10, 13         | M    | high    | merged #34    |
| AV4-21 | `/staff division breakdown`                        | 3        | 09, 11         | S    | medium  | merged #21    |
| AV4-30 | Event core, `/event setup`, cancel                 | 4        | 07             | L    | high    | merged #25    |
| AV4-31 | Start and the attendance tracker                   | 4        | 30             | M    | high    | merged #38    |
| AV4-32 | `/event add-channel`                               | 4        | 30             | M    | medium  | merged #36    |
| AV4-33 | Event ping                                         | 4        | 31             | S    | medium  | merged #40    |
| AV4-40 | End event and review readiness                     | 5        | 31             | M    | high    | merged #42    |
| AV4-41 | Review paging and decisions                        | 5        | 40             | M    | high    | merged #45    |
| AV4-42 | Finalize                                           | 5        | 10, 11, 13, 41 | L    | high    | merged #47    |
| AV4-43 | `/staff medals give`                               | 5        | 10, 40         | M    | high    | merged #44    |
| AV4-50 | Nickname policy and reconcile                      | 6        | 05, 06         | M    | medium  | merged #11    |
| AV4-51 | Division reconcile and member events               | 6        | 07, 13, 50     | L    | high    | merged #29    |
| AV4-52 | `/staff member accept`                             | 6        | 51             | S    | medium  | merged #30    |
| AV4-53 | Division selector and staff corrections            | 6        | 51             | M    | medium  | merged #32    |
| AV4-54 | `/staff nickname set` and `sync`                   | 6        | 10, 50         | M    | high    | merged #37    |
| AV4-55 | `/ticket name_change`                              | 6        | 07, 50         | L    | high    | merged #24    |
| AV4-56 | `/dev` tools                                       | 6        | 51, 54         | M    | medium  | merged #39    |
| AV4-60 | Account replacement store                          | 7        | 11             | M    | high    | merged #22    |
| AV4-61 | `/staff member migrate`                            | 7        | 13, 51, 60     | M    | high    | merged #31    |
| AV4-62 | Writes resolve merged users                        | 7        | 60             | S    | medium  | merged #28    |
| AV4-80 | Release automation and image                       | delivery | 08             | M    | medium  | merged #13    |
| AV4-81 | Deploy pipeline, inert                             | delivery | 80             | M    | medium  | merged #18    |
| AV4-82 | Zero-downtime overlap                              | delivery | 10, 31, 81     | S    | high    | merged #41    |
| AV4-83 | Register commands after health                     | delivery | 82             | S    | medium  | merged #43    |
| AV4-84 | Alert when the old slot outlives the overlap       | delivery | 82             | S    | medium  | merged #46    |
| AV4-90 | Lifecycle test and docs refresh                    | wrap-up  | all above      | S    | medium  | merged #48    |
| AV4-94 | First dev guild smoke pass                         | blocked  | owner (N4)     | —    | blocked | blocked       |
| AV4-95 | Cutover rehearsal                                  | 8        | owner          | —    | blocked | blocked       |
| AV4-96 | Contract migration                                 | 8        | rollback retired | —  | blocked | blocked       |

---

## Slice 1: foundation

### AV4-01 Scaffold, tooling, CI, `./dev`

**Scope.** One ESM package at the root with the tooling exactly as [ADR 0016](../adr/0016-tooling.md) lists it: `.nvmrc`, `engines`, `packageManager`, `pnpm-workspace.yaml` with the `catalog:`, `tsconfig.base.json` and `tsconfig.json`, `.oxlintrc.json`, `lint/plugin.ts` with `arbiter/no-comments`, `arbiter/no-direct-env` and `arbiter/discord-js-only-in-live`, prettier with lint-staged and the pre-commit hook, `vitest.config.ts` with projects `unit` and `db`, `compose.yaml`, `.env.example` with `scripts/check-env-example.ts`, `CLAUDE.md`. Do not redesign it. Add discord.js 14, zod and pino to the catalog. `src/config.ts` ([ADR 0009](../adr/0009-config.md)), `src/clock.ts` (real, and one a test can set), the logger. `./dev` ([ADR 0011](../adr/0011-dev-environment.md)); steps for later tickets are stubs. Release notes as [ADR 0013](../adr/0013-versioning-and-release.md): `@changesets/cli`, `.changeset/config.json` and `README.md`, `package.json` named `arbiter` at `3.8.0`, the one `major` note, and `scripts/release/` with `check-pr`. `scripts/check-pr-title.ts`. `.github/workflows/ci.yml`: one job `check` on `ubuntu-latest` with a Postgres 17 service, the step order of ADR 0016, and a shell lint step. README of ten lines pointing at AGENTS.md.

**Tests.** unit: each lint rule fails on a bad fixture and passes a good one; the release-note rules (missing note, wrong prefix, `major`, the exempt branch); the title rule; the env example check. One db test that runs `select 1`.

**Done when.**
- From a fresh clone, `./dev test` passes. The db test fails, not skips, with Postgres stopped.
- `pnpm changeset status` reports the next version as 4.0.0.
- CI is green on the PR and the PR states how long the job took.

**v3.** None.

### AV4-02 Database baseline, migrate runner, test databases

**Scope.** Everything in [ADR 0005](../adr/0005-schema-adoption.md) up to "Expand-only": `db/v3-baseline/` with checksums, migration 0000, the Drizzle schema from `drizzle-kit pull` (including `schema/dormant.ts`, `$onUpdate` and `$defaultFn`), `src/db/client.ts` (pg pool, Drizzle, a statement counter), `src/db/migrate.ts` with the adoption table, `scripts/check-migrations.ts` behind `pnpm check:migrations`, `src/db/testing/` ([ADR 0010](../adr/0010-testing.md): template per run, one clone per test file, a sweep of stale databases), `scripts/db-setup.ts` behind `pnpm db:setup`, and `db:generate`.

**Tests.**
- db: an empty database migrated by the runner has the same schema as one built by replaying v3's six files.
- db: a v3-shaped database (six rows in `_prisma_migrations` with the right checksums, some data) is adopted without running 0000; row counts and sequences are unchanged and `_prisma_migrations` is untouched. A wrong checksum or an unknown Prisma migration stops the runner with a message naming it.
- db: round trip through Drizzle for `User`, `Merit` and `Event`: `updatedAt` is set on insert and update, the UUID is generated, and a timestamp reads back as the same UTC instant with the process in another time zone.
- unit: `check-migrations` fails a fixture containing `DROP COLUMN` and passes it with the `-- contract:` header. The sweep decides to keep a recent database and a database without the test prefix.

**Done when.** `pnpm check:migrations` also fails when `drizzle-kit generate` would produce a migration for the unchanged schema.

**v3.** `prisma/schema/*.prisma`, `prisma/schema/migrations/`.

### AV4-03 Discord port, FakeDiscord, router and ingress

**Scope.** [ADR 0002](../adr/0002-discord-port-and-fake.md) and [ADR 0004](../adr/0004-direct-routing-no-framework.md): `port.ts`, `interactions.ts`, `DiscordError`, `custom-id.ts`, route definitions (`command`, `button`, `modal`, `autocomplete`), slash-command JSON generation, the router with ingress for `read` and `ui` routes and its error boundary, an injected `authorize` and an injected `recordAction` (stubbed until AV4-07), and the delayed answer for unknown routes. `fake.ts` as the ADR describes it: supplied data, recorded calls, `failNext`, about 150 lines. `src/testing/interaction.ts`: a plain interaction whose responses are recorded.

**Tests.** unit only:
- Ingress order: an action route acknowledges before `recordAction` is called, and does not call it when the acknowledgement fails.
- An unauthorised caller is refused without the handler running. A thrown error becomes a specific ephemeral reply.
- An unknown custom ID is answered after 1.5 s (fake timers).
- Custom IDs round-trip, and one over 100 characters is rejected when built.
- Generated command JSON is right for nested subcommand groups.

**Done when.** The fake has no knowledge of Discord's limits, the gateway or interaction timing.

### AV4-04 v4 additive migration, reference seed, fixtures

**Scope.** Migration `0001` with every addition listed in [ADR 0005](../adr/0005-schema-adoption.md) ("v4's first additive migration"), including the `Merit.points` backfill and `Event.reviewReadyAt = reviewFinalizedAt` for finalized events. `db/seed/reference.ts` (9 merit types, 5 event tiers, 26 divisions with kind and prefix, copied from v3's seeders), `db/seed/dev-guild.ts` (role IDs; placeholders until the dev guild exists), `db/seed/dev.ts` (small deterministic set; `--large` for the benchmark), `src/testing/fixtures.ts` (builders for user, member, award, event).

**Tests.**
- db: on a v3-shaped fixture with awards, every `Merit.points` equals its type's amount after migrating; re-running the backfill changes nothing.
- db: inserts shaped like v3's (no new columns) still succeed on `Merit` and `Event`. Deleting a `User` that has awards or hosted events fails.
- unit: the seed and reset guard refuses a database name that does not start with `arbiter_dev` or the test prefix.

**v3.** `prisma/seeders/`.

### AV4-05 App wiring and members core

**Scope.** `src/app.ts` (`createApp`) and `createTestApp`. `features/members/`: the division cache, `capabilities(roleIds)` (staff, event operator, Centurion, Optio, Legionnaire), the router's `authorize`, and `ensureUsers(members)` as one multi-row upsert that never overwrites an existing base nickname (a new row uses nickname, else global name, else username). The `DISCORD_FAKE=1` boot path. `./dev` completed. Attach `pool.on("error", …)` (`src/db/client.ts`) to the logger, so an idle client dropped by a database restart or failover does not crash the process.

**Tests.**
- unit: a table of capabilities for a staff division role, `CENT`, `OPT` and none.
- db: `ensureUsers` for 50 members is one statement and keeps existing base nicknames.

**Done when.** `./dev fake` on a clean clone logs that it is ready.

### AV4-06 Outbound queue

**Scope.** `src/discord/outbound-queue.ts` and `discord.as(priority)` exactly as [ADR 0003](../adr/0003-outbound-queue-and-rate-limits.md), wrapped around the live adapter.

**Tests.** unit, one file, with fake timers:
- An interactive call queued behind 50 background calls starts before the third background call.
- Never more than 8 calls in flight, 2 of them background, and at most 4 background starts per second.
- A `rate_limited` result with 30 s on a background call pauses background for 30 s while interactive calls proceed. A long wait fails fast with `retryAfterMs`.
- The invalid-request guard trips on the 31st in a minute.

**Smoke.** The rate-limit drill.

### AV4-07 Action engine core

**Scope.** [ADR 0001](../adr/0001-durable-actions.md) without bulk items: `machine.ts`, `store.ts` (insert as `RUNNING` or `QUEUED`, batched claim of known kinds including expired leases, compare-and-set transitions), `worker.ts` (4 slots, 1 bulk, wake, retry timers, startup fast poll, fallback), `steps.ts` (`ctx.commit`, `ctx.step` in both modes, the `steps` column), `errors.ts` (classification, backoff), `defineAction`, the router's `recordAction`, the final reply edit, recovery, `actions.stop()` and `actions.drain()`. A `rate_limited` refusal from the outbound queue means the call was not sent: a `once` step that gets one clears its mark and is rescheduled, and is never reported as "may not have been delivered" (D12). `runAt` is written from the app clock, so the claim query compares it with the app clock passed as a parameter, never Postgres `now()`: clock skew between the two would strand fresh `QUEUED` rows until the 15-minute fallback.

**Tests.**
- unit: the transition table is exhaustive: every pair not in the ADR's table is rejected.
- unit: error classification and the backoff sequence (5 s, 30 s, 2 min, 10 min, then `FAILED`). `UserError` fails at once with its message. `rate_limited` reschedules at `retryAfterMs` and counts no attempt.
- db: recording the same interaction twice stores one action. A simple action's bookkeeping is 2 statements, 3 with a commit step.
- db: two claimers on one database never claim the same action. An expired lease is reclaimed with `attempts + 1`. An unknown kind is never claimed. `stop()` returns running actions to `QUEUED` with no attempt counted.
- db, with a sample action whose commit step is a compare-and-set: a crash after the transaction resumes at the next step and does not run the transaction again; a crash before it leaves nothing written; a second action attempting the same change is refused.
- db, with a sample action: a finished step is skipped on re-run; an interrupted `once` step becomes `unknown`, is not repeated, and the report says so; a permanent Discord error in an optional step ends `PARTIAL`.
- unit: a failed insert edits the reply to "Not recorded, nothing was changed. Try again."

### AV4-08 Live adapter, command registration, boot, shutdown

**Scope.** `src/discord/live/`: the client (intents Guilds, GuildMembers, GuildVoiceStates), the adapter over discord.js with `rejectOnRateLimit` for waits over 5 s, mapping of Discord errors to `DiscordError` kinds (`rate_limited` always carries `retryAfterMs`, D12), the REST `response` event calling `queue.invalidResponse()` for each 401, 403 or 429 (D13), the outbound queue wrapped around the adapter with `queuedDiscord`, translation of interactions and of `guildMemberAdd` and `guildMemberUpdate` (role difference only), guild command registration with the `/dev` rule. `src/main.ts`: boot order, the readiness file, SIGTERM, exit on unhandled errors.

**Tests.** unit: the error mapping table (50013, 10007, 50007, 40060, 10062, 429, 5xx) and the role difference, both as pure functions. Nothing else: the adapter has no logic.

**Done when.**
- Types prove the adapter implements the port.
- Booting with `DISCORD_FAKE=1` writes the readiness file once ingress is on and removes it on SIGTERM; the PR shows the log.
- The PR states plainly that nothing here has run against Discord.

**Smoke.** One line per adapter method in the port coverage table.

### AV4-09 `/rank`

**Scope.** `features/rank/`: `policy.ts` (the 36 tiers, tier for a total, progress, promotion); `meritTotals` in `features/merits/store.ts`; `/rank` (read, ephemeral): badge with emoji, total, progress bar, merits to the next rank; the **Browse ranks** button: the paged ladder with the number and percentage of members at each rank and unranked. The denominator is every non-bot member currently in the server. No division breakdown.

**Tests.**
- unit: for each of the 36 floors, `floor - 1`, `floor` and `floor + 1`; totals of 0 and below are unranked; the top rank shows 100%. Rank counts over a list of members ignore users who are not members.
- db: `meritTotals` for one user and for all users is one statement each and is right with a demerit.

**Done when.** The PR gives a verdict on [ADR 0004](../adr/0004-direct-routing-no-framework.md): was the route easy to write and follow.

**v3.** `packages/domain/src/meritBadge.ts`, `src/lib/features/merit/read/buildMeritListPayload.ts`.

### AV4-10 Bulk items, progress, reports, `/staff actions`

**Scope.** The rest of [ADR 0001](../adr/0001-durable-actions.md): `items.ts` (`ctx.forEachItem`: one insert, buffered flushes, pre-marks for `once` effects, retry passes, the five-identical-failures stop, cancel), `singletonKey` at ingress, the progress reporter, report delivery (reply, DM, stored), report rendering (failed members: the first 20 inline, a CSV beyond that), `features/admin/` with `/staff actions list`, `show` and `cancel`, and the daily prune. On a `rate_limited` refusal `ctx.forEachItem` ends the pass and reschedules the action at `retryAfterMs` instead of failing the remaining items, a pre-marked item that was refused clears its mark, and the report-fallback DM uses the `interactive` handle (D12).

**Tests.**
- db, with a sample bulk action over 100 members: items are written in one insert and flushed in batches, and the run stays within the statement bound the ADR states. Three members failing permanently give `PARTIAL` and a report naming them.
- db: a crash mid-run resumes without redoing finished items; pre-marked `once` effects become `WARNED` "may not have been delivered". A second launch with the same `singletonKey` is refused, and accepted once the first has ended. Cancel leaves the rest `SKIPPED` and the action `CANCELLED`.
- unit: five identical permanent failures stop the run. The report shows 20 failures inline and a CSV beyond. Progress is sent only when it changed. Delivery falls back from the reply to a DM when the token has expired.
- unit: the worker gives a free slot to an interactive action while a bulk one runs.
- db: the claim's interactive-plus-bulk union branch: with both kinds queued and both classes free, one statement claims the bulk action and the interactive ones, and never a second bulk one.

**Engine additions later tickets need** (from AV4-07's architecture review). AV4-07 does not yet provide: `singletonKey` at insert (this ticket); a `runAt` on `submit`, or inserting a follow-on action inside a commit's transaction, for scheduled or follow-on actions (the first ticket that needs one adds it); and `background` priority for a non-bulk action, since the engine gives `discord.as("background")` only to `bulk: true` definitions (AV4-51 adds a priority option to `defineAction`). `reportDeliveredVia` records an attempt, not proof of delivery (D45): `/staff actions` shows it as such.

**Smoke.** The crash drill and the expired-reply drill.

### AV4-16 Reply on long requeue

**Scope.** A `rate_limited` refusal requeues the whole action (`src/actions/execute.ts`), so the caller's deferred reply waits until the action ends, up to ten minutes for a channel rename (D153), even when the work they asked for is done. When an action is requeued for longer than a few seconds, edit the reply with the steps already finished and when the rest will run; the final report replaces it as usual.

**Tests.** unit: a requeue longer than the threshold produces the interim reply listing the finished steps; a shorter one produces none.

## Slice 2: merit history and awards

### AV4-11 Award store, totals, parity, benchmark

**Scope.** [ADR 0006](../adr/0006-award-points-and-retry-keys.md): `saveAwards(db, awards)` (one multi-row insert, returns the rows whether new or existing), `meritTotals` for one, many or all users, the history query, and `scripts/benchmark.ts` on the large seed (query plans and timings for all totals, one total, a history page and rank counts). The benchmark is run by hand, not in CI.

**Tests.** db:
- Saving the same keys twice leaves one row each and returns the same rows. 101 awards are one insert.
- Totals are right for a mix of legacy rows (no points) and new rows, including a demerit and a zero-point award.
- Parity on a v3-shaped fixture: every member's award count, total and rank are the same before and after the backfill.

**Done when.** The PR contains the benchmark numbers. An index is added only for a query over 50 ms on the large set.

### AV4-12 `/merits`

**Scope.** Read route, always ephemeral. Own history by default; the `member` option is staff only. Five awards per page, newest first: signed points, type, reason, event, who gave it. Header: total, number of awards, number of events, badge and progress. Paging buttons carry the target user and are authorised again. At most 3 statements per page.

**Tests.** unit: who may read whose history (a member their own, staff anyone, a member never another's, and the same rule on paging).

**v3.** `src/lib/features/merit/read/`.

### AV4-13 Badge role reconcile

**Scope.** `features/badges/`: parse the badge role and emoji variables with v3's rules; `planBadge(total, heldRoleIds)` (pure: the highest configured tier at or below the earned one; add, swap or remove; the divider role); `reconcileBadge(ctx, member, total)` (add first, then remove the others, then the divider); `checkBadgeRoles` (the bot can manage every configured role); the text of the "badge earned" DM.

**Tests.** unit:
- `planBadge`: nothing configured (off), a partly configured ladder (fallback), demotion, the divider added and removed, a correct member (no changes), a hand-removed badge (put back).
- `reconcileBadge` with FakeDiscord: the add comes before the removes, and when the add fails nothing is removed.

**v3.** `src/lib/services/merit-badge/`, `src/config/meritBadgeRoles.ts`, `src/lib/services/merit-rank/meritBadgeMessages.ts`.

### AV4-14 `/staff merits give`

**Scope.** Staff route with `member` (native picker), `type` (autocomplete of manually awardable types, highest amount first), `reason` (up to 100 characters), `event` (autocomplete of events created in the last 5 days, newest first). Action `merit.give`: save (ensure both users; the type must be manually awardable, the event within 5 days, the target not a bot; retry key `manual:<actionId>`), badge (optional), DM (`once`, optional; v3's text, with the badge message in the same DM). The report reads "+N to @member (total T)"; a badge or DM failure reads "Award saved. Badge role not updated: …". At most 8 statements; 9 when the badge role changes (D142).

**Tests.**
- unit: the refusals (a type that cannot be given by hand, a stale event, a bot).
- db: running the action twice with the same action ID leaves one award and records one DM.

**v3.** `src/lib/services/manual-merit/manualMeritService.ts` (DM text at lines 367 to 418).

### AV4-17 Claim interactive actions first

**Scope.** The worker's claim (`claimActions` in `src/actions/store.ts`) takes actions in `runAt` order today, so a burst of background-priority actions (`member.roles-changed` from a rank sync during an upgrade overlap, say) queues commands behind it (D170). Make the claim take interactive-priority kinds before background-priority and member-event kinds, in the same one statement, so a command never waits behind role events; background actions still run when no interactive one is waiting.

**Tests.** db: with background actions queued ahead of an interactive one and one free slot, the claim takes the interactive one.

## Slice 3: staff rank tools

### AV4-20 `/staff rank sync`

**Scope.** `/staff rank sync [member] [apply]`. Without `apply`: a preview with the count of each planned change, a histogram by tier, the role check, and a CSV. With `apply`: one member is a simple action; the whole server is a bulk action (`singletonKey` `rank-sync`) whose plan holds only members who need a change. A role the bot cannot manage fails the run before any change. No DMs.

**Note (AV4-10).** `ctx.forEachItem`'s `work` returns nothing and items store no result, so D144's "members it changed" is the planned members minus the fan-out's problems (its `FAILED` and `WARNED` items, in the summary `forEachItem` returns).

**Tests.** unit: the plan for 200 members of whom 40 need a change has 40 items, and none on a second pass. CSV cells that a spreadsheet could run as formulas are escaped.

**v3.** `src/lib/services/merit-badge/meritBadgeBulkSyncService.ts`, `src/lib/features/staff/merit-badges/`.

### AV4-21 `/staff division breakdown`

**Scope.** Staff read route: members per rank by division, with v3's columns (LGN/RES, LGN, RES, CENT, OPT, NVY, NVY-L, MRN, MRN-L, SUP, SUP-L), on the 36-tier ladder, 9 rows per page, from one grouped query.

**Tests.** db: the grouped query matches a fixture in one statement.

**v3.** `src/integrations/prisma/merit/getMeritRankBreakdown.ts`, `src/lib/features/merit/rank-list/`.

## Slice 4: event setup and tracking

### AV4-30 Event core, `/event setup`, cancel

**Scope.** `features/events/`: `policy.ts` (the event state transitions), `store.ts`, the summary view with its buttons per state, and `syncEventMessages(eventId)` (edit the stored message references; create a missing one). `/event setup tier name expected_duration` for event operators; the caller must be in a voice channel. Action `event.setup`, in this order: commit the draft `Event` and the parent channel row under the channel lock ([ADR 0008](../adr/0008-postgres-locks.md)), refusing when the channel is reserved; create the thread (check first); store the thread row; rename the voice channel; post the summary in the thread and the voice channel's chat; post the timeline line. Nothing is created in Discord for a setup that is refused. If the thread cannot be created, the action cancels its draft, which frees the channel, and says so. **Cancel** button: action `event.cancel`.

**Tests.**
- unit: the event transition table.
- db: two setups on the same voice channel at once: one commits and the other is refused before any Discord call. Cancel frees the channel.
- db: re-running `event.setup` after its commit writes no second event, and after the thread was created reuses the thread.

**Known limits.** `findMessage` reads a channel's last 50 messages, so after a long chat a takeover of an unstored summary reposts it (D157). Accepted.

**v3.** `src/lib/services/event-lifecycle/createEventDraft.ts`, `src/lib/features/event-merit/session/draft/`, `src/lib/features/event-merit/presentation/shared/buildEventTrackingSummaryPayload.ts`.

### AV4-31 Start and the attendance tracker

**Scope.** **Start** button: action `event.start`. The tracker and the tick statement exactly as [ADR 0007](../adr/0007-attendance-without-redis.md).

**Tests.**
- unit: the due check. The voice snapshot counts a member in two tracked channels once and leaves out bots.
- db, the tick statement: present members are credited one interval; a second tick in the same interval credits nothing, whichever instance sends it; a voice member with no user row gets one and is credited; an event that is no longer `ACTIVE` credits nothing; a tick is 1 statement, 2 when unseen members appear.
- db: after three minutes with no ticks, the next tick credits one interval and `trackedSeconds` is short by the gap.

**Done when.** The PR records statements per event-hour.

**v3.** `src/lib/services/event-tracking/`.

### AV4-32 `/event add-channel`

**Scope.** Options: `event` (autocomplete of draft and active events, most recently updated first, joined on `summaryMark` and passed through `liveEvents` in `src/features/events/store.ts`, so a draft whose setup was abandoned is left out (D152)), `channel` (autocomplete of unreserved voice and stage channels, newest first, filtered by the typed text; defaults to the caller's current channel), `rename` (optional). Action: lock, reservation check, add the child row, rename, sync the summary, post notices in the thread, the child and the parent. A channel that is already a child reports "already tracked", still applies the rename and posts no notices.

**Tests.**
- db: the parent channel and a channel reserved by another event are refused; adding the same child twice leaves one row.
- unit: the autocomplete order and filter.

**v3.** `src/lib/services/event-lifecycle/addTrackedChannel.ts`.

### AV4-33 Event ping

**Scope.** The **Event Ping** button on an active event's summary, disabled once sent. Action `event.ping` as [ADR 0008](../adr/0008-postgres-locks.md): claim the ping on the event (`eventPingSentAt`) in its own transaction, then send. The message goes to the ping channel, mentions only the ping role, and uses nonce `event-ping-<id>`; an audit line goes to the thread. A second press reports "already sent". An unknown outcome keeps the claim; a definite refusal releases it.

**Tests.**
- db: the ping is claimed once; a second claim, from the same or another action, and a claim on an ended event are refused. Releasing works only for the claim that was made.
- unit: a refused send releases the claim; an unknown outcome does not.
- unit: the message's allowed mentions name only the ping role, whatever the event is called.

**v3.** `src/lib/services/event-ping/eventPingService.ts`.

## Slice 5: review, event awards, medals

### AV4-40 End event and review readiness

**Scope.** **End** button: action `event.end`. The transaction of [ADR 0007](../adr/0007-attendance-without-redis.md) ("Ending an event"), `features/review/policy.ts` (the default decision), then: rename the parent channel to "Post Event Hangout", sync the summary, post the timeline line, post the feedback message in tracked channels (`once`, when the form URL is set), post the review message (check first). An event v3 ended during the rollback window is in `ENDED_PENDING_REVIEW` with no `reviewReadyAt` (D24 in [decisions-for-owner.md](decisions-for-owner.md)). On startup, the event reload records a `system` action `review.ready` (`dedupeKey` `review-ready:<eventId>`) for each such event: one commit step inserts the missing default decisions and sets `reviewReadyAt`, then the review message is synced (check first). v4 can then finalize it. The tracker (AV4-31) is built before `actions` in `src/app.ts`, so this startup recording goes in `app.ts`, not in the tracker's reload.

**Tests.**
- unit: exactly half the denominator is `MERIT`, one second less is `NO_MERIT`; the denominator is the smaller of actual and expected; zero duration is `NO_MERIT`.
- db, the end transaction: stats are capped at the duration, every stat has a decision, decisions that already exist are kept, an event nobody attended is ready, and running it twice changes nothing.
- db, `review.ready` on an event v3 ended: missing decisions are inserted with the default, existing ones are kept, `reviewReadyAt` is set, and running it twice (or recording it twice) changes nothing.

**Note from AV4-30.** When the review message needs `syncEventMessages`, pass the claim, look-up and post core (`syncSummary` in `src/features/events/messages.ts`) the review message's target instead of writing a second one.

**v3.** `src/lib/services/event-lifecycle/initializeEventReviewState.ts`, `src/lib/services/event-review/eventAttendancePolicy.ts`.

### AV4-41 Review paging and decisions

**Scope.** The review view: duration, attendee count, tracked time when it differs from the duration, state; ten attendees per page by attended seconds; rows like "3. @member - 42 min (70%) - Merit". Paging is a read route. Decision buttons carry their target and run action `review.decide` under the event row lock. A finalized review shows paging only. Callers who are not event operators are refused. At most 5 statements per decision.

**Tests.** db: setting the same decision twice gives the same result; two different targets leave the last one stored; after finalization a decision changes nothing and is reported as closed.

**v3.** `src/lib/features/event-merit/review/`.

### AV4-42 Finalize

**Scope.** **Submit With Merits** and **Submit Without Merits**: bulk action `event.finalize` (`singletonKey` `finalize:<eventId>`). One commit step (`ctx.commit`, [ADR 0001](../adr/0001-durable-actions.md)): lock the event, require `ENDED_PENDING_REVIEW` and `reviewReadyAt`, set the final state and finalizer, and with merits insert one attendance award per `MERIT` decision (the tier's type, "Awarded for attending") plus the host award ("Awarded for hosting") in one statement. Then: read the awarded members' totals once, and for each member reconcile the badge and send the promotion DM (`once`; v3's condition). Then the timeline lines, the host line, and the summary and review messages. A member who left the server is `WARNED`; their award stands. v3's nickname sync at this point is dropped: nicknames no longer depend on merits.

**Note (AV4-10).** `ctx.forEachItem`'s `work` returns nothing and items store no result, so D144's "members it changed" is the planned members minus the fan-out's problems (its `FAILED` and `WARNED` items, in the summary `forEachItem` returns). The engine shows the presser progress and the final report in an ephemeral follow-up on the Submit button (D134); the handler sends neither.

**Tests.** db:
- 100 attendees and a host are 101 awards from one insert, and the whole action stays within 45 statements.
- A crash after the commit resumes the same action: the badge and DM steps still run and no award is written twice. A second submit, by any other action, is refused as already finalized.
- Without merits, no award is written. A Tier 0 event writes zero-point awards.
- A decision made while finalization holds the lock is either counted or refused.

**Smoke.** Finalize in the dev guild, and two reviewers submitting at once.

**v3.** `src/integrations/prisma/event/review/finalizeEventReviewTransactionHelpers.ts`, `src/lib/services/event-lifecycle/finalizeEventReviewLifecycle.ts`, `src/lib/services/merit-rank/notifyMeritRankUp.ts`.

### AV4-43 `/staff medals give`

**Scope.** Options: `medal` (autocomplete of roles named `Medal:…`), `member` (native picker, optional), `event` (autocomplete of events from the last 7 days that are active, in review or finalized). One member: v3's eligibility rules. Event only: the event must be finalized with merits; a `ui` preview states the medal, the event and the number of recipients (members with a `MERIT` decision who lack the role) with a **Confirm** button; then a bulk action (`singletonKey` `medal:<roleId>`): add the role, DM "You were awarded the **Medal:X** medal." (`once`). A medal role above the bot's fails before any change. The plan is 2 statements whatever the number of recipients. The engine shows the presser progress and the final report in an ephemeral follow-up on **Confirm** (D134); the handler sends neither.

**Tests.** unit: the recipients are members with a `MERIT` decision who lack the role; v3's eligibility rules for one member.

**v3.** `src/lib/features/staff/medal/handleStaffMedalGive.ts`, `src/integrations/prisma/staff/medal/read.ts`.

## Slice 6: membership, names, dev tools

### AV4-50 Nickname policy and reconcile

**Scope.** `features/nicknames/policy.ts`: `buildNickname` with v3's prefix priority, code priority (QRM, CMDN, CMDM, CMDS, CMD), stripping of a legacy rank symbol, and an error over 32 characters (never truncate). `planNickname(member, { includeStaff })`: skip the server owner, skip staff unless asked, no change when it already matches. `reconcileNickname` applies the plan.

**Tests.** unit: v3's cases against `buildNickname`; the three skips in `planNickname`.

**v3.** `src/lib/services/nickname/buildUserNickname.ts` and its unit tests.

### AV4-51 Division reconcile and member events

**Scope.** `features/divisions/reconcile.ts`: mirror Discord roles into `DivisionMembership` for divisions that have a role, in one transaction, after `ensureUsers`; divisions without a role are left alone. Action `member.joined` (ensure the user, restore the badge, post v3's welcome message once; `dedupeKey` from the join time). Action `member.roles-changed` (reconcile divisions, then nickname without staff, then badge; when only badge or divider roles changed, badge only). The bot's own recent role changes are ignored. Both run at background priority, which needs a priority option on `defineAction`: AV4-07 gives `background` only to `bulk: true` actions.

**Tests.**
- unit: the membership plan adds and removes for divisions with a role and never touches one without. Which reconciles a role change needs. The echo filter.
- db: applying a plan is one transaction of multi-row statements, and a second apply changes nothing.

**Smoke.** The join test and the manual role change test.

**v3.** `src/lib/features/guild-member/`, `src/lib/services/guild-member-change/`, `src/lib/services/division-membership/`.

### AV4-52 `/staff member accept`

**Scope.** Options `member` (native picker) and `name` (the base nickname, 1 to 32 characters). Action: refuse if the computed nickname would exceed 32; save the base nickname (creating the user if needed); add the Initiate role; reconcile divisions; reconcile the nickname including staff. If the role cannot be added, the report says the base nickname was saved and the role was not, and a re-run finishes the job.

**Tests.** unit: a name whose computed nickname is too long is refused.

**v3.** `src/lib/features/staff/org-accept/handleStaffOrgAccept.ts`.

### AV4-53 Division selector and staff corrections

**Scope.** `/staff division post-selector` posts v3's selector message. Its buttons run action `division.select`: Legionnaires only; join adds the chosen role, then removes the other two; leave removes all three; then reconcile and nickname. `/staff division add|remove member division [sync_nickname]`: change the Discord role when the division has one, otherwise the row; then reconcile and nickname including staff.

**Tests.** unit: the selection plan adds before it removes, so a failed add leaves the member where they were; a non-Legionnaire is refused.

**v3.** `src/lib/services/division-selection/`, `src/lib/features/division-selection/`, `src/lib/services/division-membership/divisionMembershipService.ts`.

### AV4-54 `/staff nickname set` and `sync`

**Scope.** `set member name`: save the base nickname, then reconcile including staff. `sync [member] [include_staff] [apply]`: a preview by default (counts, ten samples, v3's CSV); with `apply`, a bulk action (`singletonKey` `nickname-sync`) over members whose computed nickname differs.

**Tests.** unit, the sync plan: only members whose nickname differs; staff skipped unless included; a nickname that would be too long is a failed item; a user who is not in the server is counted as missing.

**v3.** `src/lib/services/bulk-nickname/bulkNicknameService.ts`, `src/lib/features/staff/nickname-sync/`.

### AV4-55 `/ticket name_change`

**Scope.** `features/names/`: `policy.ts` with v3's six validation rules. `/ticket name_change requested_name reason`: action `name.request` (refuse when the member already has a pending request and link it; save the request; create the review thread in the requests channel, forum or text, check first; ping the SEC, CMD and TIR roles; embed with **Approve**, **Deny**, **Edit Name**; store the thread ID). Approve: action `name.review`, one transaction that sets `APPROVED`, the reviewer, the time and the user's base nickname together; then reconcile the nickname including staff, edit the embed, notify the requester (`once`), archive the thread. Deny: the same without the nickname. Edit: a modal, then action `name.edit`. If Discord refuses the nickname the result is `PARTIAL`, and the message says the stored name changed and the Discord nickname did not.

**Tests.**
- unit: the validation table.
- db: approval sets status, reviewer and base nickname together; a second review is refused as already reviewed; a second pending request is refused.

**v3.** `src/lib/services/name-change/`, `src/lib/features/ticket/`.

**Follow-up from AV4-30.** The port has both `findThread` (this ticket) and `listThreads` (AV4-30). The next ticket that touches `features/names/` folds `listThreads` into `findThread`.

### AV4-56 `/dev` tools

**Scope.** The dev-guild rule of [ADR 0009](../adr/0009-config.md). `/dev members sync`: preview, then a bulk action that ensures users and reconciles divisions, nickname and badge for every non-bot member. `/dev nickname transform action [member]` with `strip-prefix`, `strip-suffix` and `reset`: preview, then apply.

**Tests.** unit: the three transforms pass v3's cases. The registration JSON has no `/dev` unless `DEV_GUILD_ID` equals the configured guild, and the guard refuses any other guild.

**v3.** `src/lib/services/guild-member-sync/`, `src/lib/services/bulk-nickname/nicknameTransform.ts`.

## Slice 7: account replacement

### AV4-60 Account replacement store

**Scope.** `features/replacement/store.ts`. `previewReplacement(oldUser, newUser)`: counts per table, overlaps, blockers. `replaceAccount(tx, …)` with v3's rules: move name change requests (requester and reviewer), awards (recipient and awarder), events (host and finalizer) and channel rows (added by) to the new user; unite division memberships; for a stat on the same event keep the larger; for a decision on the same event keep `MERIT` if either is; copy the old base nickname when the new one differs and the old is not empty; set `mergedIntoUserId` and `mergedAt` on the old user; leave the API tables alone. Blocked when either user has a stat in an event that is active or in review, when both are the same user, or when the old user is already merged into a different user. When the old user is already merged into this same new user, it moves nothing and reports that, so the command can be run again to finish the Discord work.

**Tests.** db:
- Every foreign key to `User.id` in the schema is either handled or on the explicit "left alone" list; the test fails for one that is neither.
- On an overlap fixture: the new total is the sum of both; attendance awards for the same event are both kept and named in the preview; stats, decisions and memberships follow the rules.
- One transaction, at most 15 statements. Each blocker refuses. A second run for the same pair writes nothing and is not refused.

**v3.** `src/integrations/prisma/repositories/userMigrationRepository.ts`.

### AV4-61 `/staff member migrate`

**Scope.** Options `old_id` (a Discord user ID; the old account may have left) and `member` (native picker for the new account). A `ui` preview: counts, overlaps, blockers, the roles that will be copied, and **Confirm**. Action `member.replace`: commit (AV4-60); copy each role the old member has and the new one lacks, except @everyone, managed, badge and divider roles; reconcile divisions; reconcile badges (new account, then old if present); reconcile the nickname including staff. A role that cannot be copied is named. The preview's merit history calls `meritTotals` for both accounts, because its `awards` count mixes awards received and given (D113). Running the command again for the same pair is the repair path: the history is already moved, so the commit writes nothing, and the Discord steps run again and copy only what is missing.

**Tests.** unit: the roles to copy, including when the old account is not in the server and when some were copied by an earlier run.

**v3.** `src/lib/features/staff/user-migration/handleStaffUserMigrate.ts`.

### AV4-62 Writes resolve merged users

**Scope.** After an account replacement the old account's `User` row stays, marked with `mergedIntoUserId` (AV4-60). `ensureUsers` returns `coalesce("mergedIntoUserId", "id")` as each user's ID, in the same one statement, so every v4 write that names a member by Discord ID (awards, attendance, decisions, memberships, name change requests) lands on the new user. Chains are one link long (D115). Decide whether division reconcile skips a merged account that is still in the server, since its roles would otherwise rewrite the new user's memberships, and log it.

**Tests.** db: `ensureUsers` for a merged account returns the user it was merged into, in one statement.

## Delivery

### AV4-80 Release automation and image

**Scope.** [ADR 0013](../adr/0013-versioning-and-release.md): `Dockerfile` (Node 26 slim, non-root, production install, health check on the readiness file), `.dockerignore`, `.github/workflows/release.yml` (`changesets/action` keeping the **Version Packages** PR open; when a release is published, build and push the version tag, `:latest` and `:sha-…`; no image on other pushes to `main`, D52). The image is not built on pull requests. The version PR is not merged before AV4-90.

**Tests.** None.

**Done when.** Run by hand, with the output in the PR: on a scratch copy, `changeset version` then `changeset tag` give `package.json` at 4.0.0, a `CHANGELOG.md` entry and the tag `v4.0.0`; `docker build` succeeds and a container with `DISCORD_FAKE=1` becomes healthy. The workflow needs no secret beyond `GITHUB_TOKEN` and uses `RELEASE_TOKEN` when it is set.

### AV4-81 Deploy pipeline, inert

**Scope.** [ADR 0014](../adr/0014-deploy-pipeline.md): `deploy/compose.prod.yaml`, `deploy/deploy.sh` (with `--dry-run`), `deploy/rehearse.sh` (runs `deploy.sh` against the local Docker with a throwaway Postgres and two fake-mode images), the `deploy` job behind `DEPLOY_ENABLED` and the `production` environment, `workflow_dispatch` with a version for rollback, and `deploy/README.md` (what the owner provides, first-time VPS setup, rollback).

**Tests.** None in CI beyond the shell lint step.

**Done when.** `rehearse.sh`, run by hand with the output in the PR, shows: an upgrade from one image to the next succeeds; when the new image never becomes healthy, the old one is still running and the script exits non-zero. In a real workflow run the deploy job is skipped. No production host or secret appears anywhere.

### AV4-82 Zero-downtime overlap

**Scope.** [ADR 0015](../adr/0015-zero-downtime-upgrades.md). For each row of its table, name the test that proves it, and add the ones that are missing. Fix what they find in the engine, tracker and router.

**Tests.** db, with `createTestApp()` called twice on one database:
- A bulk action claimed by the first instance is handed back when it stops and is finished by the second; every item is done once and the statement bound holds.
- With both instances ticking an active event while one starts and the other stops, every interval is credited exactly once.
- A member join recorded by both instances stores one action.
- An event started by the first instance after the second has loaded its list is ticked by the second once the first stops, with no interval lost.

**Smoke.** The upgrade drill, which is the only check of "one acknowledgement per interaction".

### AV4-83 Register commands after health

**Scope.** From the AV4-82 review ([ADR 0015](../adr/0015-zero-downtime-upgrades.md), "Accepted during the overlap"). `src/main.ts` registers the guild's slash commands before the instance is healthy, so after a failed deploy the old version answers a command only the new version defines with "This control is no longer active". Register only once `deploy.sh` has stopped the old slot, or have the deploy register them after that step, so a failed deploy leaves the old command set in place. A rollback by deploying the previous version registers its own set again.

**Tests.** None in CI. `deploy/rehearse.sh`, run by hand with the output in the PR, shows the registered command set unchanged after a deploy whose new image never becomes healthy.

**Smoke.** A line under the upgrade drill: a failed upgrade leaves `/` listing the old commands.

### AV4-84 Alert when the old slot outlives the overlap

**Scope.** From the AV4-82 review ([ADR 0015](../adr/0015-zero-downtime-upgrades.md), "Accepted during the overlap"). When the old slot fails to stop, `deploy.sh` reports it and exits, and the two instances overlap with no end; after its first 5 minutes the new one reloads active events only every 15 minutes, so ticks can be lost if the old one later dies. Make that state impossible to miss: the deploy job fails with the stop command in its summary, and the owner is notified. Anything the bot itself checks adds no poll or heartbeat ([CODING_STANDARDS.md](../../CODING_STANDARDS.md)).

**Tests.** unit for any pure rule it adds; otherwise none in CI. `deploy/rehearse.sh`, run by hand with the output in the PR, shows the error when the old slot is kept running.

## Wrap-up

### AV4-90 Lifecycle test and docs refresh

**Scope.** One database test that runs the actions of an event in order (setup, start, three ticks, end, one overridden decision, finalize with merits) and checks the awards, totals and ranks. It is the only test that crosses features. Bring README, glossary, ADRs and the smoke checklist in line with the code, and check that every command has its smoke lines. Check that every call made along the way is in [decisions-for-owner.md](decisions-for-owner.md). Delete tests that duplicate others, and report CI's duration.

**Done when.** The test passes, the docs match the code, and CI still runs in about two minutes. After it merges, a maintainer may merge the version PR: that is release 4.0.0.

## Blocked on the owner (Spacesai1or)

- **AV4-94 First dev guild smoke pass.** Needs the dev guild and bot credentials (N4 in [decisions-for-owner.md](decisions-for-owner.md)). Run the whole [smoke checklist](dev-guild-smoke-test.md), including the failure drills. This is the first time any command meets Discord, so expect wiring fixes; each ships as its own small PR and a 4.0.x release. It can start as soon as the credentials exist, in step with the slices.
- **AV4-95 Cutover rehearsal.** On an authorised, isolated copy of production: adopt the schema, diff the copy's schema (`describeSchema`) against a freshly replayed v3 database, run the parity checks (award counts, totals, ranks, IDs and sequences, memberships, legacy event reads), run v3 against the migrated copy to prove rollback, and write the cutover runbook (finish open reviews and requests, repost the selector, switch between events). After any rollback to v3, the runbook checks for rows that name a merged user and reruns `/staff member migrate` for each such pair, which moves stranded awards (D110); rows in other tables are reported to the owner. Before starting v3 after a rollback, the runbook cancels drafts whose `threadId` starts with `setup:` or whose thread summary's `messageId` starts with `pending:`: v3 would show them as reserving their channel with no way to cancel them (D151, D152). The production `.env` sets `EVENT_FEEDBACK_FORM_URL` to v3's link ending `&usp=pp_url&entry.85184095={event}` (D294, STE-2051); v4 warns at startup when it is missing. Before cutover and after any rollback, the runbook lists events in `ENDED_PENDING_REVIEW` with no `EventParticipantStat` row and checks each with staff before it is reviewed: v3 may have ended it without importing its attendance (STE-2057). No event may be draft or active at cutover: check (`select "id", "state" from "Event" where "state" in ('DRAFT', 'ACTIVE')`) before switching, because v3 keeps an event's attendance in Redis, which v4 does not read (ADR 0007) (STE-2088). v3's API and staff portal are switched off at cutover; Spacesai1or confirmed on 2026-12-08 that nobody uses them (STE-2088). Before cutover, start v4's config parse against the production env file (in the deploy directory, `ARBITER_VERSION=<release> docker compose -p arbiter-v4-check run --rm --no-deps -T arbiter node -e "import('./src/config.ts').then((c) => c.loadConfig())"`, then `docker compose -p arbiter-v4-check down`, so Compose expands the env file as it does for the bot; this checks the env parse only, and the check that no badge role is a division's role runs at first boot), since v4 does not trim values and stops on a bad badge emoji ID where v3 warned (STE-2076). v4 goes to production only after AV4-41 and AV4-42 have shipped: before them, a review v3 or v4 ended cannot be decided or finalized in v4 (D293).
- **AV4-96 Contract migration.** Once rollback to v3 is retired: re-run the points backfill, set `Merit.points` `NOT NULL`, drop the join from `meritTotals`, and remove what v3 alone needed.
