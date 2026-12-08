# Decisions for the owner

The owner is Spacesai1or.

Calls made while you were away that the grill did not settle. Each has the reason and how to reverse it. Nothing here is irreversible: every schema change is additive, and v3 can still run on the database until the contract migration (AV4-96).

Implementers append to section D when a ticket forces a call.

Decisions you made yourself are recorded in the ADRs, not here: the durable action queue and batching for statement count (ADR 0001), a small test suite and a nimble CI (ADR 0010), Codex and Claude as reviewers (ADR 0012), Changesets starting at 4.0.0 (ADR 0013), the tooling setup (ADR 0016).

## Needs you

Nothing below blocks slice 1. N4 matters most: with a small test suite, the dev guild is the only place a command is run end to end.

| # | What | Why it is yours |
| - | ---- | --------------- |
| N2 | **Branch protection** on `main` requiring the check `check`. | Needs repository admin. Waits for AV4-01, which adds the check. Squash-only merges with the PR title and the `production` environment requiring your approval are already set. |
| N3 | **`RELEASE_TOKEN`**: a fine-grained token or GitHub App token for this repository with read and write access to contents and pull requests, as a repository secret. | Without it, CI does not start on the version PR: close and reopen the PR to run `check` ([ADR 0013](../adr/0013-versioning-and-release.md)). The release workflow picks it up when it is set; nothing else changes. |
| N4 | **Dev guild**: its guild ID, a bot application and token with the Server Members intent, and its role IDs for `db/seed/dev-guild.ts`. | Only you can create the application. Until it exists, command wiring is checked by types and review only, and AV4-94 (the first full smoke pass) cannot start. Prerequisites are in the [smoke test](dev-guild-smoke-test.md). |
| N7 | **Deploy access**: the items in the table in [ADR 0014](../adr/0014-deploy-pipeline.md), then `DEPLOY_ENABLED=true`. | The pipeline is inert until you add them. |

## Answered

Your answers of 2026-12-08, in your words.

| # | Question | Answer | What follows |
| - | -------- | ------ | ------------ |
| N1 | Turn Claude review on for `arbiter-v4` with the Manual trigger. | Done. | `@claude review` works as [ADR 0012](../adr/0012-automated-code-review.md) describes. |
| N5 | Is production v4 the same Discord application as v3? | "Same Discord application as v3 (choice 1)" | Badge emojis and v3's posted messages carry over. v4 can edit v3's messages, but their buttons still carry v3's custom IDs (A16). |
| N6 | Production Postgres host, plan and price per statement. | "Prisma, but I'm open to migrating if there's a cheaper option. We also need to keep in mind v3's use of redis to avoid high write cost to Prisma" | The statement budgets stay as designed: v4 has no Redis, so batching and the one-statement tick (A9) are what keep writes cheap. The comparison is in [postgres-hosting.md](../research/postgres-hosting.md): stay on Prisma Postgres Starter, add a nightly dump, no Redis. |
| N8 | Does the host always get one Centurion Host Merit when an event is finalized with merits? | "Yes, the host always gets one Centurion Host Merit (choice 1)" | Kept as v3 has it (AV4-42). |

## A. Architecture

**A1. No framework; routes go straight to discord.js** (ADR 0004). v3's Sapphire preconditions and listeners hid the order of acknowledge, authorise and run, and that order is what v4 has to control. Reverse: AV4-09 gives a verdict after the first real command; the router is one file.

**A2. Every state change is an action, including review buttons and the division selector** (ADR 0001). One path means one place for acknowledgement, retry and reporting. A simple action costs 2 extra statements. Reverse: mark a route `ui` and write directly; the engine does not care.

**A3. Acknowledge first, then record.** Discord gives 3 seconds, and it accepts one acknowledgement per interaction, which is also what makes two instances safe. The cost: if the insert fails after the acknowledgement, the user sees "Not recorded, nothing was changed. Try again." No request is accepted and then lost silently.

**A4. Engine numbers**: 4 actions at once, 1 bulk action at a time, 5 attempts, backoff 5 s, 30 s, 2 min, 10 min, lease 60 s, bulk progress saved every 15 s or 50 results. Reverse: constants in `src/actions/`.

**A5. A `once` effect is never repeated blindly.** A DM, ping or new message interrupted by a crash is reported as "may not have been delivered" instead of being sent again. A missed DM is better than a doubled ping to the whole server.

**A6. Reports go to the reply, then a DM, then storage.** After 15 minutes Discord's reply token is dead, so the report is sent by DM and is always in `/staff actions show`. `/staff actions list|show|cancel` is new.

**A7. Failures of background actions have no alert channel.** A failed member-join or role-change action appears in the logs and in `/staff actions list`. Reverse: add a channel ID to config and post there from the report step.

**A8. Outbound queue numbers** (ADR 0003): 8 calls in flight, at most 2 of them background, at most 4 background starts per second, any rate-limit wait over 5 s fails fast and reschedules. Reverse: constants.

**A9. No Redis.** Attendance is a 60 s tick, one SQL statement per active event, kept in Postgres (ADR 0007). About 60 statements per event-hour. A member is credited per whole tick: no credit for part of an interval, and none while the bot is offline. `trackedSeconds` records how much the bot saw, and the review shows it. Reverse: `EVENT_TRACKING_INTERVAL_SECONDS`.

**A10. Postgres is the only lock** (ADR 0008): unique keys, compare-and-set, the event row lock, and a transaction advisory lock for channel reservation. No in-memory locks, no session locks, no LISTEN/NOTIFY.

**A11. v3's schema is adopted, not copied** (ADR 0005). v3's six migrations are the baseline, verified by checksum against `_prisma_migrations`. Every v4 migration is additive until cutover is proven. New tables and columns use v3's naming.

**A12. `Merit.points` is nullable until the contract migration**, so v3 can still insert during a rollback. Totals are `COALESCE(points, type amount)`. Legacy rows have no source. Retry keys: `manual:<actionId>`, `event:<eventId>:attendee:<userId>`, `event:<eventId>:host` (ADR 0006).

**A13. Deleting a user no longer deletes their history.** The foreign keys from awards and hosted events change from cascade to restrict. Nothing in v3 or v4 deletes users, so this only blocks an accident.

**A14. One package, not a pnpm workspace** (ADR 0016). A workspace would split `db` and `env` into packages, but one bot would be their only consumer. The folders are laid out so the split is a rename later. The rest is the usual setup: versions, tsconfig, oxlint with its custom rules (including no comments in code), prettier and the pre-commit hook, vitest projects, the env check, compose, script names, the CI steps. Also: CI on GitHub-hosted runners, no build step, zod instead of Effect, v3's table naming.

**A15. Config** (ADR 0009): v3's variable names are kept, about 200 are dropped, and division role IDs live only in the `Division` table. `/dev` commands exist only where `DEV_GUILD_ID` equals the guild ID.

**A16. Custom IDs are new.** Buttons on messages v3 posted answer "This control is no longer active." At cutover, open reviews and name requests are finished on v3 first and the division selector is reposted (AV4-95).

**A17. Finished actions are deleted after 90 days.** Awards and events are never deleted. Reverse: a constant.

**A18. Dev environment** (ADR 0011): `./dev` with Postgres 17 in Docker Compose on port 54329, one database per checkout. Homebrew Postgres works by setting two variables. Compose is the default because it is the same on every machine and in CI. `./dev fake` boots the bot with no credentials to prove boot, shutdown and the deploy script; it is not a simulated Discord and cannot run commands.

**A19. Claude reviews on request, not on every PR** (ADR 0012). Codex gates every PR. `@claude review` is used before an architecture review and to settle a disputed finding. Reverse: change the trigger setting (N1); nothing in the repository changes.

**A20. Which PRs are architecture-sensitive** (ADR 0012): engine, router, outbound queue, migrate runner, tracker, deploy, workflows, any migration, any ADR change. Eleven of the planned tickets.

**A21. Release notes follow fixed rules; the version PR is automatic** (ADR 0013). One line per PR starting `Added:`, `Changed:`, `Fixed:`, `Removed:` or `Internal:`, `minor` or `patch`, never `major`, checked by CI. No one runs a script to open the release PR: the Changesets action keeps it open, as you asked. Conventional Commit titles stay, for a readable history.

**A22. No release candidates.** The version PR stays open until AV4-90 merges; then 4.0.0 is released. Fixes from the dev guild test and the rehearsal ship as 4.0.x. Releasing does not deploy. Reverse: `changeset pre enter rc`.

**A23. Images on GHCR**, private, `ghcr.io/evenlegion/arbiter-v4`, one image per release (D52). Reverse: change the registry in one workflow.

**A24. The deploy pipeline ships inert** (ADR 0014): two gates, an unset `DEPLOY_ENABLED` variable and an approval on the `production` environment, with no production secret anywhere.

**A25. Upgrades overlap, with no leader** (ADR 0015). The new container starts beside the old one and the old one stops once the new one is healthy. Every kind of work is already safe for two instances, so no proxy, lease or heartbeat is needed. A crash is not covered: for those seconds interactions fail and ticks are not credited.

**A26. What gets a test** (ADR 0010). A rule gets a unit test. A guarantee only Postgres can prove gets one database test. The engine's guarantees are tested once, in the engine. Routes, views, message text, the live adapter and handlers that only compose tested functions get none, and there is one test that crosses features (AV4-90). FakeDiscord is a recorder of about 150 lines. The cost: a wiring mistake in a command is found in the dev guild, not in CI. Reverse: add tests where the smoke pass keeps finding the same kind of mistake.

**A27. CI is one job.** No image build, container start or deploy rehearsal on a pull request; those are run by hand in AV4-80 and AV4-81 and recorded in the PR. The image is built when `main` changes.

## B. Behaviour that differs from v3

**B1. Discord roles are the truth for divisions that have a role.** The table mirrors them. `/staff division add|remove` changes the role, and the mirror follows. v3 wrote the table, then the next role event reverted it. Divisions without a role are rows only and are never touched by reconciliation.

**B2. Browse ranks counts every non-bot member currently in the server**, on the 36-tier ladder. v3 counted database users, including people who had left.

**B3. `/merits` is always private.** v3 had a `private` option.

**B4. `/event setup`** checks the reservation on the caller's voice channel before creating anything, renames the channel last, and leaves its reply in place. Cancelling does not restore the channel's old name.

**B5. `/event add-channel` offers every unreserved voice channel**, newest first, with no age window.

**B6. Tracked channel rows stay after finalization**, as history. Reservation looks only at draft and active events.

**B7. A voice member the database has never seen gets a user row during the tick** and is credited. v3 dropped them.

**B8. Review buttons set a decision; they do not flip it.** Two reviewers clicking at once end in the state the last one asked for. The minimum-attendance variable is gone; the rule is 50% of the shorter of actual and expected duration.

**B9. Name changes**: one pending request per member, and approval sets the Discord nickname for staff too. v3 allowed several pending requests and skipped staff.

**B10. `/staff member accept` creates the user when missing and can be run again** after a partial failure. v3 rolled back by hand and could leave half of it.

**B11. Account replacement** keeps v3's rules and adds a preview with a **Confirm** button. It is refused while either account has attendance in an active or unreviewed event. When both accounts were awarded for the same event, both awards are kept and the preview names them. The old user is marked `mergedIntoUserId`. The API tables are left alone.

**B12. An event medal run asks for confirmation with the number of recipients**, and keeps going past 15 minutes.

**B13. Bulk commands plan first and touch only members who need a change.** v3's 12-minute cutoff is gone; a run continues until done or cancelled.

**B14. Role changes are handled at once, with no debounce**, and the bot's own changes are ignored. v3 waited on a timer and reacted to its own edits.

**B15. Automatic nickname reconciles still skip staff**, as in v3. `/staff nickname set`, member acceptance and name-change approval include them.

**B16. Finalization no longer reconciles nicknames.** Nicknames stopped depending on merits when the rank symbol was retired.

## C. Not decided, by design

- **The contract migration** (`Merit.points NOT NULL`, removing what only v3 needed) waits until rollback to v3 is retired (AV4-96).
- **The cutover runbook** is written during the rehearsal on a copy of production (AV4-95).

## D. Decisions made during implementation

_Implementers add entries here: the decision, the reason, how to reverse it, the ticket._

**D1. Discord variables are optional only under `DISCORD_FAKE=1`** (AV4-01). Without it, the token, the guild ID, the eight channel IDs and `EVENT_PING_ROLE_ID` are required and startup fails naming each missing one. Under the fake, an unset ID becomes `"0"`, so `./dev fake` boots on a fresh `.env` and `Config` keeps plain string IDs. `./dev` sets `DISCORD_FAKE=0` and `./dev fake` sets `1`, whatever `.env` says. Reverse: the `liveOnly` list in `src/config.ts`.

**D2. The badge variables arrive with AV4-20**, which owns their parser and v3's validation rules. AV4-01's config and `.env.example` hold none of the 73. Reverse: none needed; AV4-20 adds them and teaches `check:env` the pattern.

**D3. The one `major` note is recognised by path and text** (AV4-01). The release-note check rejects `major` except in `.changeset/arbiter-v4.md` with exactly "Changed: Arbiter v4, rewritten on durable actions.", which this PR adds, so CI can pass on the PR that creates it. Reverse: delete `V4_NOTE` from `scripts/release/notes.ts` after 4.0.0 is released.

**D4. PR titles must end with the ticket key** `(AV4-n)` (AV4-01), as AGENTS.md asks; the version PR is exempt. CI also runs when a PR is edited, so fixing a title re-runs the check. Reverse: `scripts/pr-title.ts`.

**D6. Only `feat`, `fix`, `perf` and `refactor` titles need the ticket key.** `docs`, `chore`, `ci`, `build`, `test` and `style` may leave it out, so a contributor can send a docs or tooling fix without a ticket. Narrows D4. Reverse: move the types back to `KEYED_TYPES` in `scripts/pr-title.ts`.

**D5. Scripts may read `process.env`** (AV4-01): the release and title checks read CI's variables. Everything under `src/` reads it only through `src/config.ts`, which also exports `testAdminUrl()` for the database tests. Reverse: `ENV_READERS` in `lint/plugin.ts`.

**D7. Read and ui handlers send their own response; the router sends only refusals and error replies** (AV4-03). A `read` or `ui` route calls `ix.reply`, `ix.update` or `ix.showModal` itself, so paging and modals need no special case, and `reply: "ephemeral" | "public"` is declared only on `action` commands and modals, which the router acknowledges. When a handler throws, the router answers with an ephemeral reply if nothing was sent yet, an edit of a deferred reply, or an ephemeral follow-up after any other response. After an action route is acknowledged, a failure to record answers "Not recorded, nothing was changed. Try again." Components gained an `update` response for paging. Reverse: `src/discord/router.ts`.

**D8. An instance whose acknowledgement is refused as already acknowledged or expired drops the interaction** (AV4-03). Another instance answered it, or Discord's 3 seconds passed, so no error reply is attempted and the drop is logged at info. Discord's "already acknowledged" is the port error kind `already_acknowledged`, the name ADR 0015 uses. Any other failure of the first response (an invalid payload, Discord unavailable) is logged at error and answered with an ephemeral failure, as is a read or ui handler that returns without responding. Autocomplete for an option no route serves answers no choices after the same 1.5 s as unknown controls, and an unauthorised caller gets no choices. Reverse: `src/discord/router.ts`.

**D9. Refusals keep v3's wording** (AV4-03): "Only staff members can perform this action." The event operator refusal names Optios ("Only staff members, Centurions or Optios can perform this action."), because v4's event operators include them (glossary); v3's said "staff members or Centurions". Reverse: `src/discord/replies.ts`.

**D10. `discord-api-types` is a direct dependency** (AV4-03). ADR 0002 types payloads with it, and command options use its enums (`ApplicationCommandOptionType`) at runtime. discord.js already depends on it; the catalog pins the version discord.js resolves. Reverse: none needed.

**D11. What the outbound queue holds** (AV4-06). Reads the live adapter serves from the gateway cache (`getMember`, `listMembers`, `listRoles`, `listVoiceChannels`, `voiceMembers`) bypass the queue; every other port method is queued, `findThread` included because it may fetch archived threads. `editReply` and `followUp` are always `interactive`, even through `discord.as("background")`, since ADR 0003 makes reply edits interactive and a bulk action's progress must not wait behind its own items. Reverse: `queuedDiscord` in `src/discord/outbound-queue.ts`.

**D12. Paused background calls fail fast** (AV4-06). While `background` is paused by a 429 or the invalid-request guard with more than 5 s left, waiting and new `background` calls are refused as `rate_limited` with the time left, so the step is rescheduled instead of holding the bulk slot; a shorter pause is waited out in the queue. ADR 0003 now says so. Reverse: `refuseLongBackgroundWaits`. The tickets that consume the refusal must honour four conditions, each also written into its ticket:
(a) AV4-07: a refusal means the call was not sent, so a `once` step or pre-marked item that gets `rate_limited` clears its mark and is rescheduled, and is never reported as "may not have been delivered";
(b) AV4-10: `ctx.forEachItem` ends the pass on `rate_limited` and reschedules the action at `retryAfterMs`, instead of failing every remaining item;
(c) AV4-10: a bulk action's report-fallback DM goes through the `interactive` handle, so a paused `background` class cannot block the report;
(d) AV4-08: the error mapping always sets `retryAfterMs` on `rate_limited`, because a missing value pauses nothing.

**D13. The invalid-request guard is fed by `queue.invalidResponse()`** (AV4-06). Port errors cannot count invalid responses: discord.js sleeps through short 429s, so the port never sees them, and on a long one it throws the same `RateLimitError` whether or not a request was sent. AV4-08 therefore calls `queue.invalidResponse()` from discord.js's REST `response` event for every 401, 403 or 429, from either priority; its ticket says so. A `cannot_dm` (403) counts, which a count by error kind would miss. The count restarts after the guard trips, so it logs once per pause. Reverse: `invalidResponse` in `src/discord/outbound-queue.ts`.

**D14. The runner's history table is `_arbiter_migrations`** (AV4-02), in `public` beside `_prisma_migrations`: one row per migration with its tag, SHA-256 and whether it was adopted rather than run. Each pending file runs as one multi-statement query, all in one transaction behind `pg_advisory_xact_lock`. Reverse: the constant in `src/db/migrate.ts`, before production adoption.

**D15. A database ahead of the code is accepted** (AV4-02). Rolling back deploys the previous version, whose runner finds migrations it does not know after its own; it applies nothing and reports them as `ahead`. A recorded migration whose file was edited, or a different migration at the same position, stops the runner. Reverse: `plan()` in `src/db/migrate.ts`.

**D16. The 0000 snapshot is generated from the pulled schema, not taken raw from `drizzle-kit pull`** (AV4-02). Pull reports index operator classes wrongly (`text_ops` on integer columns, for example). Diffed once against the raw pull snapshot, the generated one differs only in those operator classes, the spacing of `timestamp (3)` and an implied `schemaTo: "public"`. The schema files drop the operator classes. The baseline database test and `check:migrations` keep schema, snapshot and v3's DDL in step. Reverse: re-pull and keep `.op()` calls.

**D17. Timestamps are `Date`s, set by the client as Prisma did** (AV4-02). `createdAt` keeps its database default and also gets `$defaultFn(() => new Date())`, like Prisma's `@default(now())`, so it never depends on the session time zone; `updatedAt` uses `$onUpdate`. Both read the system clock, not `app.clock`. The database tests run with `TZ=Pacific/Chatham` so a time zone mistake shows up in every one of them. Reverse: `src/db/schema/columns.ts`.

**D18. `db.statements()` counts what Drizzle sends, except transaction control** (AV4-02): `BEGIN`, `COMMIT`, `ROLLBACK`, `SAVEPOINT` and `RELEASE` are not counted, matching ADR 0001's "a commit step adds one write". The migrate runner uses its own connection and is not counted. Reverse: `TRANSACTION_CONTROL` in `src/db/client.ts`.

**D19. Test database names carry their creation time** (AV4-02): clones are `arbiter_test_<base-36 seconds>_c<random>`, templates `…_t<migration hash>_<random>`. The sweep drops only names in exactly that form older than 24 hours; a template is reused for 12 hours. A template is built under a temporary name, closed to connections and renamed, so two runs on one server never see a half-built template and need no lock. Reverse: `src/db/disposable.ts`.

**D20. What `check:migrations` refuses without a `-- contract:` header** (AV4-02): dropping a table, type, schema, view, sequence or column; any `RENAME`; changing a column's type; `SET NOT NULL`; `ADD VALUE` on one of v3's enums; `DELETE FROM` and `TRUNCATE`. Dropping a constraint, a default or `NOT NULL` is allowed (AV4-04 replaces foreign keys). A unique index v3 could violate cannot be told from the SQL and stays a review item. Reverse: `RULES` in `scripts/migrations.ts`.

**D21. `db:setup` names the database after the branch** (AV4-02): `arbiter_dev_<branch slug>`, written into `.env` when `DATABASE_URL` still names the placeholder `arbiter_dev`. `./dev reset` runs `pnpm db:setup --reset`. Seeding is added by AV4-04. Reverse: `scripts/db-setup.ts`.

**D22. esbuild's install script is denied** (AV4-02). drizzle-kit pulls in esbuild, and pnpm 12 fails an install whose build scripts are neither allowed nor denied. esbuild works without it; `allowBuilds: { esbuild: false }` in `pnpm-workspace.yaml` keeps install scripts off, as ADR 0016 asks. Reverse: that line.

**D23. How migration 0001 shapes the new columns** (AV4-04). `Action.status` and `ActionItem.status` are new Postgres enums (`check:migrations` allows adding values to enums v3 does not have); `Action.source` is an enum with ADR 0001's lowercase values; `reportDeliveredVia` is plain text so AV4-07 and AV4-10 can name the channels. `runAt` has no database default and is set by the client, like the other timestamps (AV4-02). Indexes: `(status, runAt)` for the claim, `createdAt` for `/staff actions`, and the partial unique `Action_singletonKey_active_key`. `Event.trackedSeconds` is `NOT NULL DEFAULT 0`, so v3's inserts still work. `User.mergedIntoUserId` references `User.id` with `ON DELETE RESTRICT` and no index. The three foreign keys moved to `RESTRICT` are dropped and re-added in the migration's transaction, validated in place. Reverse: a later additive migration.

**D24. `reviewReadyAt` is backfilled only for finalized events with a `reviewFinalizedAt`** (AV4-04), as the ticket says. An event v3 left in `ENDED_PENDING_REVIEW` keeps `reviewReadyAt` null, and AV4-42 refuses to finalize without it. The cutover runbook (AV4-95) finishes open reviews first, so this matters only for a review v3 ends while rolled back. AV4-40 owns it: on startup the event reload records a `review.ready` system action (`dedupeKey` `review-ready:<eventId>`) for each such event, which inserts the missing default decisions, sets `reviewReadyAt` and syncs the review message. Reverse: a re-runnable backfill in a later migration.

**D25. The seeds** (AV4-04). `seedReference` upserts the 9 merit types, 5 event tiers and 26 divisions in one statement each and sets each division's `discordRoleId` from the map it is given; it never touches emoji columns. `db/seed/dev-guild.ts` maps every division code to `null` until the dev guild exists (N4). The test template is seeded with made-up role IDs (`TEST_ROLE_IDS` in `src/testing/fixtures.ts`), and its hash covers `reference.ts` and `fixtures.ts`, so a changed seed builds a new template. The dev set runs once per database (a marker user): 38 members whose totals are -1, 0 and each of the 36 badge floors, and one finalized event with attendance and host awards. It seeds no draft, active or in-review event: those need a real thread and voice channels in the dev guild, so they are made there with `/event setup`. The badge floors are copied from v3 into `db/seed/dev.ts` until AV4-09 owns them. `--large` adds 3,000 users, 600 finalized events and about 26,000 awards. Reverse: `db/seed/`.

**D26. A port `Member` carries `avatarUrl`, and `ensureUsers` refreshes username and avatar** (AV4-05). `User.discordAvatarUrl` is required, and v3 writes `displayAvatarURL()` on every upsert (EvenLegion/Arbiter@26a28b4 `src/integrations/prisma/user/write.ts`). The one statement inserts new users and, for existing ones, updates `discordUsername`, `discordAvatarUrl` and `updatedAt` but never `discordNickname`. Input is deduplicated by Discord user ID, since Postgres refuses to update one row twice in a statement. Bots are not filtered; callers that refuse bots do so themselves. Reverse: `src/features/members/store.ts`.

**D27. The division cache is `app.divisions`** (AV4-05). `createApp` loads it before the router exists and refreshes it every hour; a lookup by code that misses reloads it at most once a minute. A failed hourly refresh is logged at error and keeps the last loaded divisions: ADR 0009 makes the table a cache, and crashing the bot on a database blip once an hour would be worse. Authorisation reads the snapshot with no I/O, as ADR 0001 asks. Reverse: `src/features/members/divisions.ts`.

**D28. Capabilities** (AV4-05). Staff holds the role of any `STAFF` division; Centurion and Optio hold the role of `CENT` and `OPT`; Legionnaire holds the role of any `LEGIONNAIRE` division; event operator is staff, Centurion or Optio. The `member` requirement admits every caller, because commands are registered to the guild and the router has no other notion of membership. Divisions without a role grant nothing. Reverse: `src/features/members/policy.ts`.

**D29. Until AV4-08, `main.ts` boots only on FakeDiscord** (AV4-05). Without `DISCORD_FAKE=1` it stops with a message pointing at `./dev fake`. The fake boot migrates, opens the pool, loads the division cache, builds the router and logs "Ready: ingress on"; the refresh timer keeps the process running. Readiness file, signals and the live client are AV4-08's. Reverse: `src/main.ts`.

**D35. A port `Member` carries `isOwner`** (AV4-50). v3 skips the server owner by comparing `member.guild.ownerId` with the member's ID; the port is bound to one guild and hides `Guild`, so the live adapter sets `isOwner` on each member it returns. The owner is skipped even with `includeStaff`, since Discord refuses to rename the owner. Reverse: `Member` in `src/discord/port.ts`.

**D36. Nickname inputs come from Postgres, staff from Discord roles** (AV4-50), as in v3 (EvenLegion/Arbiter@26a28b4 `src/lib/services/nickname/guildNicknameRuntime.ts`): the prefix is chosen from the member's `DivisionMembership` rows and the base nickname from `User.discordNickname`, read in one statement; the staff skip reads the member's current roles through the division cache. `reconcileNickname` returns `missing` for a member not in the server and refuses with a `UserError` when the user has no row, since every caller ensures users first. A computed nickname over 32 characters is a `NicknameTooLong` `UserError` naming the nickname and its length. Reverse: `src/features/nicknames/`.

**D37. The readiness file is `arbiter-ready` in the OS temp directory** (AV4-08): `/tmp/arbiter-ready` in the container, holding the process ID. `main.ts` removes a stale one at start, writes it once ingress is on, and removes it when ingress turns off (SIGTERM or SIGINT) and before exiting on an unhandled error. AV4-80's health check tests for it. Reverse: `READY_FILE` in `src/main.ts`.

**D38. discord.js does not retry requests** (AV4-08): `rest.retries` is 0. Its default resends a request after a timeout or a 5xx, which would repeat a DM without a nonce or a new thread, and a resent acknowledgement that had landed comes back as already acknowledged, which the router drops as answered elsewhere. A timeout is mapped to `unavailable` and a 5xx likewise, and the action engine's backoff retries the step ([ADR 0001](../adr/0001-durable-actions.md)). Rate limits are still waited out by discord.js up to 5 s. Reverse: the `rest` options in `src/discord/live/client.ts`.

**D39. The live adapter sends the port's payloads to Discord's REST API as they are** (AV4-08), through discord.js's REST client and `Routes`, instead of discord.js's managers and interaction methods. Payloads are already `discord-api-types` JSON, so nothing is translated, and an interaction response carries no local "already replied" state that could disagree with the router's. Reads come from discord.js's gateway cache, which holds every member: the bot fetches them once at startup. Reverse: `src/discord/live/adapter.ts` and `interactions.ts`.

**D40. Error mapping beyond the ticket's table** (AV4-08): Unknown Channel (10003), Unknown Message (10008), Unknown User (10013, as `unknown_member`), Missing Access (50001, as `permission`), Unknown Webhook (10015) and Invalid Webhook Token (50027, both `token_expired`). Without a known code, 401 and 403 are `permission`, 429 `rate_limited`, other 4xx `invalid` and 5xx `unavailable`. A `rate_limited` error always has `retryAfterMs`: discord.js's own wait (the larger of the retry and sublimit times, at least 1 ms), else Discord's `retry_after`, else 5 s (D12). Errors that are not Discord's pass through unchanged. Reverse: `src/discord/live/errors.ts`.

**D41. Threads as in v3** (AV4-08; EvenLegion/Arbiter@26a28b4 `src/lib/features/ticket/thread/createNameChangeReviewThread.ts`). In a forum channel the thread is created with the message as its post, and the post's ID is the thread's. In a text channel a public thread is created and the message sent in it. Both archive after a week. `findThread` looks in the cached active threads, then in the 50 most recently archived public threads. Reverse: `createThread` and `findThread` in `src/discord/live/adapter.ts`.

**D42. Member events reach `bot.memberEvent`, which only logs them until AV4-51** (AV4-08). `guildMemberUpdate` becomes `memberRolesChanged` only when roles differ, with the added and removed role IDs. Role lists leave out `@everyone`, and `avatarUrl` is the user's `displayAvatarURL()`, as v3 stores it. Reverse: `src/discord/live/client.ts` and `members.ts`.

**D43. An unhandled error stops the process** (AV4-08). An uncaught exception or unhandled rejection is logged at fatal, the readiness file is removed and the process exits 1 for the supervisor to restart; durable actions resume. This includes an interaction whose error reply also failed for a reason other than another instance or expiry, which the router rethrows (D8). discord.js's gateway `error` events are logged, not fatal: discord.js reconnects by itself. Reverse: `exitOnError` in `src/main.ts`.

**D44. An action's input is read from the interaction in one fixed shape** (AV4-07): a command's options as they are, a button's `{ args, messageId }` and a modal's `{ args, fields }`. Ingress checks it with the action's zod schema and stores it unparsed as `Action.payload`, and the run parses it again, so a schema with a transform sees the same input both times and a route names only its action and needs no input builder. A schema that cannot parse the input refuses the interaction with "Not recorded, nothing was changed. Try again." and logs the error. If the insert fails with a lost connection, the insert may have committed, so the engine looks the action up by its dedupe key before answering: found, it carries on as recorded without starting the row itself, since another run may already hold it, and a claim or the lease's expiry (which adds an attempt, keeping the fence) runs it; not found, the caller gets "Not recorded"; and if the lookup fails too, the caller is told "I could not confirm this was recorded. Check `/staff actions` before trying again." instead of being invited to submit a duplicate. Reverse: `inputOf` in `src/actions/worker.ts`.

**D45. Where the report goes** (AV4-07). A command or modal action edits its deferred reply with the report. A button action acknowledged the click with `deferUpdate`, so editing would overwrite the message the button sits on: it sends an ephemeral follow-up instead, and only when the action did not succeed, leaving success to the handler's own message edits. Either is sent only by the run that wins the fenced transition ending the action, which stores `reportDeliveredVia` (`reply` or `followUp`) in the same statement, so a run whose lease expired can never publish a report that disagrees with the stored one, and an ended action never runs again, so a follow-up is never repeated. If Discord refuses the delivery, one more update sets `reportDeliveredVia` back to null; a crash between the transition and the send leaves the report stored but not delivered. `reportDeliveredVia` is therefore written before the send and records an attempt, not proof of delivery; `/staff actions` (AV4-10) must not present it as delivered. An action that did not succeed and whose report was not delivered (no usable token, or the send failed) is logged at error with its report. `reportDeliveredVia` is null when there was no reply to use (an expired token, a gateway event) or the delivery failed, which is logged; AV4-10 adds the DM fallback. Reverse: `deliver` in `src/actions/execute.ts`.

**D46. How a step's error is handled** (AV4-07). In either mode a permanent Discord error marks the step `failed` with its reason. In a `once` step, `rate_limited` and a `UserError` clear the mark, because nothing was sent (D12), and any other error makes the step `unknown`; a failed pre-mark write clears the mark too. A required step that ends `failed` or `unknown` fails the action ("Stopped: … did not complete."); an optional one makes it `PARTIAL`. In a `retry` step every other error goes to the action's backoff. A `rate_limited` refusal reschedules after `retryAfterMs`, at least 1 s, without counting an attempt; once the action has been running for over an hour since it first started, it ends `FAILED` with "Discord kept rate-limiting this action for over an hour, so I stopped." instead of waiting without bound (`RATE_LIMITED_FOR_MS` in `src/actions/errors.ts`). A row whose `steps` cannot be read fails at once as an unexpected error rather than going through five lease expiries. The report lists the done steps whenever the action did not succeed, and says "Nothing was changed." when no step did anything. Reverse: `step` in `src/actions/steps.ts` and `buildReport` in `src/actions/report.ts`.

**D47. Worker slots and the claim** (AV4-07). The bulk slot is one of the four, so at least three are always free for interactive actions. A claim reserves the slots it asks for before it queries, so ingress cannot start actions into them meanwhile, and the end of a bulk action always wakes the worker, because a short claim proves nothing about bulk actions waiting for that slot. One claim statement fills every free slot: one locked subquery per class (`FOR UPDATE SKIP LOCKED`), oldest `runAt` first across both. It compares `runAt` and `leaseUntil` with the app clock's time, passed as a parameter, never Postgres `now()`. The fast poll runs from `actions.start()`, which `main.ts` calls once ingress is on; test apps never start it and use `drain()`. Every write a run makes after its claim (a `once` mark, a commit, the end or a requeue) is fenced by `workerId` and `attempts`. A reclaim always adds an attempt, so a run whose lease expired cannot write again even when the same worker reclaimed it; it stops at its next write. `stop()` lets each running action reach its next step boundary and then returns it to `QUEUED` with its finished steps saved. Reverse: `src/actions/worker.ts` and `claimActions` in `src/actions/store.ts`.

**D48. A step's result comes back through a schema** (AV4-07). `ctx.commit` and `ctx.step` return a value only when given a `result` zod schema. The value is stored as JSON, and on the first run as on a resumed run it is read back through the schema, so a `Date` or other non-JSON value fails at once instead of only after a crash. Reverse: `read` in `src/actions/steps.ts`.

**D49. Failures the worker cannot record** (AV4-07). If the transaction of a commit step failed after its writes were sent, the requeue does not overwrite `steps`, because the commit may have landed with its step record. If that was the last attempt, the report says the step "may have been saved" instead of "Nothing was changed.", and the stored `steps` keep whatever the database has. Likewise, a `retry` step still failing on the last attempt is reported as "may or may not have been done", since Discord may have applied a call whose response was lost; this too is only in the report. If the outcome of a run cannot be written at all, the error is logged and the action stays `RUNNING` until its lease expires and a claim resumes it with `attempts + 1`. In both cases, and when a lookup finds the action `RUNNING` (D44), the worker sets a timer for just after the lease expires, so recovery does not wait for the 15-minute fallback; a retry timer that Node fires a little early re-arms for the remainder instead of claiming too soon. A failed claim is logged and the next poll or wake tries again, as the division refresh does (D27). Neither stops the process (D43): the work is durable in Postgres, and a database outage would otherwise become a restart loop. Reverse: `execute` in `src/actions/execute.ts` and `wake` in `src/actions/worker.ts`.

**D50. The image runs `src/` as TypeScript, for `linux/amd64` only** (AV4-80). Node 26 strips types, so the image is `node:26.13.1-slim` pinned by digest, with production dependencies installed by pnpm in a first stage and `package.json`, `src/` (without tests and test helpers) and `db/migrations/` and `db/v3-baseline/` copied in; there is no build step or bundle. It runs as `node` (uid 1000). The health check is `test -f /tmp/arbiter-ready` every 5 s with a 120 s start period, the limit ADR 0015 gives a new container. Only `linux/amd64` is built, the usual VPS architecture, which keeps the build on one native runner. Reverse: `Dockerfile` and `platforms` in `.github/workflows/release.yml`.

**D51. The version PR keeps Changesets' default title, `Version Packages`** (AV4-80), as ADR 0013 names it. The title check already exempts its branch, so on `main` the release reads `Version Packages (#n)`. Tags and GitHub releases are created through the GitHub API by `changesets/action` v2 from what `changeset tag` reports, and the image job takes the version from the action's `published-packages` output. Reverse: `pr-title` and `commit-message` on the Changesets step.

**D52. Only a release builds and pushes an image** (AV4-80), tagged `:<version>`, `:latest` and `:sha-<short sha>` of the release commit; ordinary pushes to `main` build none, and pull requests never do. The image is private (A23) and the EvenLegion organisation is on GitHub Free, where private packages get 500 MB of storage and 1 GB of transfer a month; an image of about 440 MB on every push to `main` would use that up within days. Package visibility is an organisation setting in the UI, not something the workflow can change. The AV4-81 rehearsal builds its two images locally. Reverse: drop the `if` on the `image` job in `.github/workflows/release.yml` and add `type=edge` to its tags.

**D60. `meritTotals` is keyed by Discord user ID** (AV4-09). `meritTotals(db, discordUserIds?)` returns a map from Discord user ID to total, for the IDs given or, with none, for every user with an award; a user with no award is absent and callers read 0. Callers hold Discord IDs (the actor, guild members), so the join to `User` happens in the one statement instead of in each caller. Reverse: `src/features/merits/store.ts`.

**D61. Badge emoji variables arrive with `/rank`, before AV4-13** (AV4-09). `/rank` shows the badge emoji, so `src/config.ts` declares the 36 `MERIT_BADGE_<LEVEL>_<SECTION>_EMOJI_ID` variables (names generated from the tier list, as v3 does) and exposes them as `config.badges.emojiIds`. Unlike v3, which reports a bad value and carries on, a value that is not a Discord ID stops startup, as for every other ID in ADR 0009; two tiers sharing one emoji is not refused. AV4-13 adds the badge role variables beside them. Reverse: `badgeEmojiEnvName` in `src/config.ts`.

**D62. `/rank` uses v3's badge text from `/merit list`, without the role gate** (AV4-09; EvenLegion/Arbiter@26a28b4 `src/lib/services/merit-rank/meritBadgeMessages.ts`). Fields "Total Merits", "Current Badge" ("No badge yet" when unranked) and "Badge Progress" (the 12-wide `[===---]` bar between the two badge emojis, the percentage, and "N merits to <badge>", or "Highest badge reached"). v3 falls back to the legacy 50-level text until a tier's badge role is configured; v4 has no legacy rank (ADR 0006), so badges always show. The title is "Rank for <name>", the name being the caller's nickname, global name or username.

**D63. Browse ranks** (AV4-09). The button replaces the `/rank` message with the ladder: 9 tiers per page (4 pages, as v3's staff badge list), each with its emoji, member count and percentage to one decimal, then "Unranked" and the member count on every page. The member list is the gateway's cached guild members without bots, so a page costs one statement and no Discord request. There is no button back to the personal view; `/rank` shows it again. Custom IDs are `rank:browse:<page>`; an out-of-range page is clamped. Reverse: `src/features/rank/view.ts`.

**D70. `saveAwards` keeps the first award per retry key and reads back only on a conflict** (AV4-11). `saveAwards(db, awards)` drops later awards that repeat a retry key within one call, writes the rest in one `INSERT … ON CONFLICT ("retryKey") DO NOTHING RETURNING`, and returns one stored row per key in the order given. When every row was new that is the only statement; when any key already existed it reads all the keys back in a second, so a retried action gets the rows the first run stored, even if its input differs. It takes a transaction as well as the pool, so it runs inside `ctx.commit`. Reverse: `src/features/merits/store.ts`.

**D71. Merit history is two statements: a summary and a page** (AV4-11), following v3's `/merit list` (EvenLegion/Arbiter@26a28b4 `src/integrations/prisma/merit/getUserMeritSummary.ts`). `meritSummary` returns the total, the number of awards and the number of distinct linked events in one statement; `meritHistory` returns one page, newest first and then by ID, with each award's points (stored, else the type's amount), type name, reason, event and the giver's nickname, else username. Clamping the page number is left to AV4-12, which has the count from the summary; v3 used five statements for the same page. Reverse: `src/features/merits/store.ts`.

**D72. No index for totals or history** (AV4-11). On the large seed (3,039 users, 26,271 awards) every query the benchmark runs stays under the 50 ms the ticket sets: all totals about 20 ms in Postgres, one total, the summary and a history page about 1 ms each, all through the existing indexes. `pnpm db:benchmark` reruns it against an `arbiter_dev*` database and refuses any other. Reverse: add an index in a later migration if production grows past the large seed.

**D80. Deploys alternate between two Compose projects, `arbiter-v4-blue` and `arbiter-v4-green`** (AV4-81). Compose cannot run two versions of one service in one project, so each slot is a project built from the same `compose.yaml`; `deploy.sh` finds the old slot by its running container and deploys into the other. Redeploying the running version works the same way. With both slots running (a crash between steps 4 and 5) it refuses and names the slot to stop. Reverse: `deploy/deploy.sh`.

**D81. Migrations run in a one-off container, `node src/migrate.ts`** (AV4-81), before the new slot starts, as ADR 0015 orders. `src/migrate.ts` loads the config and calls the same runner `main.ts` calls at boot, where it then finds nothing to do. Reverse: drop step 2 from `deploy/deploy.sh` and rely on the boot.

**D82. The deploy job is a reusable workflow, `deploy.yml`, called by `release.yml`** (AV4-81). A rollback started by hand then runs the deploy job alone, without the Changesets and image jobs. Both entries are gated by `DEPLOY_ENABLED` and the `production` environment, and share one concurrency group so two deploys never overlap. Only a version in `X.Y.Z` form is accepted. Reverse: `.github/workflows/deploy.yml`.

**D83. `deploy.sh` fails fast** (AV4-81): a new container that exits, restarts, reports unhealthy or has no health check fails the deploy at once instead of after 120 s. An `X.Y.Z` image already present on the VPS is not pulled again, since release tags are never reused; any other tag is always pulled. Old images are not pruned. A host lock (`flock` on `.deploy.lock`) keeps two deploys apart; where `flock` is missing (macOS, for the rehearsal) the script warns and runs without it. Reverse: `wait_healthy` in `deploy/deploy.sh`.

**D90. Badge role variables follow v3's rules and stop startup** (AV4-13; EvenLegion/Arbiter@26a28b4 `src/config/meritBadgeRoles.ts`). `src/config.ts` declares the 36 `MERIT_BADGE_<LEVEL>_<SECTION>_ROLE_ID` variables beside the emoji ones (D61) and `MERIT_BADGE_DIVIDER_ROLE_ID`, exposed as `config.badges.roleIds` and `config.badges.dividerRoleId`. As in v3, two tiers may not share a role, and no badge or divider role may reuse another `*_ROLE_ID` variable; a set `MERIT_BADGE_*_ROLE_ID` or `MERIT_BADGE_*_EMOJI_ID` that names no tier is refused too. Unlike v3, which reports these and carries on, each stops startup, as D61 does for a bad ID; two tiers sharing an emoji is still allowed (D61). With no badge role set, badge roles are off and the divider is never touched. This replaces D2: the variables arrive with AV4-13, not AV4-20. Reverse: `badgeRoleIssues` and the unknown-name check in `src/config.ts`.

**D91. The badge role check asks only whether the bot can manage each role** (AV4-13). `checkBadgeRoles` reports a configured badge or divider role that is missing from the guild or that the bot cannot manage. For that the port's `Role` gains `manageable`, which the live adapter reads from discord.js `Role.editable` (the bot has Manage Roles and its highest role sits above the role). v3 also warned when a badge role sat above a staff or moderation role or carried moderation permissions; the ticket asks only for the first check, and the others need role permissions the port does not carry. Reverse: add the warnings to `src/features/badges/policy.ts` and the permissions to `Role`.

**D92. The "badge earned" DM always names the next badge** (AV4-13; EvenLegion/Arbiter@26a28b4 `src/lib/services/merit-rank/meritBadgeMessages.ts`). The text is v3's: the congratulation, "Your badge" with the emoji when the tier has one, the next badge and the merits to it (or "You hold the highest merit badge"), then the total. v3 left the next-badge line out while the next tier had no role, falling back to legacy rank text; v4 has no legacy rank, so, as `/rank` does (D62), it always names the next badge. Reverse: `src/features/badges/view.ts`.

**D93. `reconcileBadge` takes the member and the total it is given** (AV4-13). It reads nothing, so a bulk run (AV4-20) reads every total in one statement and the member list once; it skips bots, as v3 did. It makes v3's calls in v3's order: add the badge, remove every other badge role in ladder order, then add or remove the divider, each with the audit reason "Merit badge sync". It catches nothing: the first failing call throws, so a failed add removes nothing, and the step retries from the member's roles as they then are. Reverse: `src/features/badges/reconcile.ts`.

**D100. `/merits` is v3's `/merit list` with a native picker, always private, and an award count** (AV4-12; EvenLegion/Arbiter@26a28b4 `src/lib/features/merit/read/`). The command takes one option, `member`, Discord's user picker, in place of v3's autocompleted `user_name`; v3's staff-only `private` option is gone because the ticket makes the reply always ephemeral. The text is v3's: title "Merits for <name>", each award as "**+N merits** (type) <time>", "Awarded by", "Event" ("No linked event") and "Reason" ("No reason provided"), "No merit awards found." when empty, and the refusals "Only staff can list merits for another user." and "Selected user was not found.". The header has v3's "Total Merits" and "Merit Awarding Events", plus a "Merit Awards" count the ticket asks for, then the badge fields of `/rank` (D62). Reverse: `src/features/merits/view.ts`.

**D101. A staff lookup needs the member to be in the server** (AV4-12). As in v3, `/merits member:` and its paging answer "Selected user was not found." for a bot or for someone not in the server, even when they have awards, because the name comes from their membership. Reverse: fall back to the stored `User` name in `src/features/merits/routes.ts`.

**D102. Paging re-reads and re-authorises; one or two statements per page** (AV4-12). The buttons are `merits:page:<user>:<page>`, with a disabled `merits:position:<user>:<page>` between them showing "Page N/M". Each press checks again, with the presser's current roles, that they may read that member's history, so a copied or forwarded button grants nothing. A page reads the summary (D71) first, clamps the page to the pages it now has, then reads that page; with no awards the page is not read, so it costs one statement, otherwise two. A malformed button answers "This control is no longer active.". Reverse: `src/features/merits/routes.ts`.

**D120. `/staff division breakdown` is v3's `/merit rank_list` on the badge ladder only** (AV4-21; EvenLegion/Arbiter@26a28b4 `src/lib/features/merit/rank-list/`). Staff only, private unless `public:True`, as in v3. The text is v3's: title "Merit Badge List (<first level>-<last level>)", "Counts are based on current merit totals and DB division memberships.", three fields "Legion / Reserve" (LGN/RES, LGN, RES), "Command" (CENT, OPT) and "Divisions" (NVY, NVY-L, MRN, MRN-L, SUP, SUP-L), each a fixed-width table with a "Badge" column, 9 tiers per page, and Prev, a disabled "Page N/4" and Next. v3's 50-level legacy ladder, shown when a badge role was missing, is gone: badge roles are required at startup (D90). LGN/RES counts a member in either once. Reverse: `src/features/divisions/view.ts`, `src/features/divisions/policy.ts`.

**D121. The breakdown counts database memberships and stored totals, unlike Browse ranks** (AV4-21). As in v3, a member is counted from their `DivisionMembership` rows, so someone who left the server but still has rows is counted, while Browse ranks counts current server members (B2). Totals use each award's `points` when set, as `meritTotals` does (D60); v3's breakdown summed the type's amount only. A user with no award, a total below 1 or no tracked division is in no row. Reverse: `src/features/divisions/store.ts`.

**D122. One statement per view and per page** (AV4-21). `breakdownByDivision` joins tracked memberships to a per-user totals subquery (`meritTotalsByUser`, beside `meritTotals`) and returns one row per user with their tracked codes; the tier and column counts are computed in `policy.ts` from the rank ladder. Each page button re-reads, as v3 did, and is re-authorised as staff. The `/staff` group is declared once in `src/features/index.ts` and `/staff division` in `src/features/divisions/routes.ts`, for AV4-53 to add to. Reverse: `src/features/divisions/`.
