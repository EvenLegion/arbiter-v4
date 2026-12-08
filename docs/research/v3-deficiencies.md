# What v3 gets wrong, and what v4 does instead

The owner (Spacesai1or) asked for a study of v3's deficiencies before v4's design was fixed. Three audits read `EvenLegion/Arbiter` at `26a28b4` on 2026-12-08, one per section below. Every `path:line` was opened at that commit; paths are relative to the v3 repository root. Each finding ends with the v4 decision that answers it.

This is background for the owner and for anyone asking why v4 is shaped the way it is. Implementers do not need it to build a ticket.

The short version:

- v3 does its work inside the interaction handler, so a crash, a slow Discord call or a thrown error leaves work half done and the caller with a generic message. Nothing is retried and nothing has an operation key. v4 records every state change as a durable action first ([ADR 0001](../adr/0001-durable-actions.md)).
- Live attendance and the list of active events live in Redis. v4 keeps both in Postgres ([ADR 0007](../adr/0007-attendance-without-redis.md)).
- Bulk work paces itself with sleeps, stops after 12 minutes and forgets its progress. v4 runs it as one resumable action through a shared, prioritised queue ([ADR 0003](../adr/0003-outbound-queue-and-rate-limits.md)).
- A button press crosses up to 14 files, and no test drives a command through to the database. v4 has one route table, one folder per feature, and a small suite aimed at the guarantees: unit tests for rules, and tests on a real database for what only Postgres can prove ([ADR 0004](../adr/0004-direct-routing-no-framework.md), [ADR 0010](../adr/0010-testing.md)).

## Failure handling and Discord interactions

### Retrying a failed manual merit awards it twice
- **Evidence:** `src/lib/services/manual-merit/manualMeritService.ts:135`, `src/lib/services/manual-merit/manualMeritService.ts:319`, `src/lib/features/merit/manual-award/handleGiveMerit.ts:95`
- **What goes wrong:** The merit row is committed first, then the workflow reads the new total, syncs the nickname and badge, and sends the DM. If anything after the insert throws (for example the total read), staff see "Failed to process manual merit award", but the merit is already saved. `Merit` has no unique key or operation ID (`prisma/schema/05_merit.prisma:25`), so the natural retry writes a second merit and sends a second DM.
- **v4 answer:** The award is written once under a unique retry key, and the follow-up badge and DM steps are separate recorded steps of the same action, so a retry skips what is done (ADR-0006, ADR-0001).

### Event finalization commits awards, then can report failure and refuse the retry
- **Evidence:** `src/lib/services/event-lifecycle/finalizeEventReviewLifecycle.ts:76`, `src/lib/features/event-merit/review/buttons/handleEventReviewButton.ts:74`, `src/lib/features/event-merit/review/actions/eventReviewActionResultPresenter.ts:53`
- **What goes wrong:** After `finalizeReview` commits every award, the same click runs nickname sync, rank-up DMs, two summary syncs, timeline posts, a channel-row delete, the review message refresh and badge sync, all in sequence. A throw in any of them shows "Failed to process this review action", and a failed review-message refresh shows "Please try again". Either retry gets "already finalized", and the steps that had not run yet never run.
- **v4 answer:** Finalization is one action whose award write and each Discord update are separate recorded steps, retried with backoff and re-queued at startup, with a final report that says what was committed (ADR-0001).

### End Event does all of its work before acknowledging the button
- **Evidence:** `src/lib/features/event-merit/session/buttons/handleEventStartButton.ts:65`, `src/lib/services/event-lifecycle/transitionEventSession.ts:312`, `src/lib/features/event-merit/presentation/syncEventLifecyclePresentation.ts:39`
- **What goes wrong:** The Start, End and Cancel buttons take the Redis lock, change the database state and update Redis tracking. On End they also rename the voice channel, and only then call `deferUpdate`. Discord allows two channel renames per ten minutes and the client waits out the 429 (`src/index.ts:10` sets no REST options), so the 3-second window passes and the click shows "This interaction failed" even though the event ended. If Redis `stopTracking` throws after the commit, nothing catches it, so there is no reply, the summary still shows the old buttons, and a second click is rejected as invalid state.
- **v4 answer:** Every button is acknowledged immediately and the transition runs as a recorded action whose report always reaches the staff member (ADR-0001).

### Event Ping can ping the whole role twice
- **Evidence:** `src/lib/features/event-merit/presentation/eventDiscordMessageGateway.ts:110`, `src/lib/features/event-merit/session/event-ping/eventPingResultPresenter.ts:11`, `src/lib/services/event-ping/eventPingService.ts:128`
- **What goes wrong:** Any error from `channel.send` becomes `null`, including a timeout after Discord had already posted the ping. Staff are then told "failed before Discord accepted it. Please try again", and the retry pings the role again. If the ping is posted but `markEventPingSent` fails, `eventPingSentAt` stays empty. The only guard against a second ping is a message asking staff not to retry.
- **v4 answer:** The ping is an emit-once step that is recorded before it is sent and is never repeated without an operator decision (ADR-0001).

### Name-change approval saves APPROVED before the base nickname
- **Evidence:** `src/lib/services/name-change/nameChangeService.ts:409`, `src/lib/services/name-change/nameChangeService.ts:426`, `src/lib/features/ticket/review/handlers/reviewNameChangeAction.ts:127`
- **What goes wrong:** The request status is committed as APPROVED in one write, and the stored base nickname is updated in a separate write after it, followed by the Discord nickname. If either later step fails, the reviewer sees "reviewed, but nickname sync failed. Please contact TECH", the review thread is never updated, and clicking again returns "already reviewed". TECH has to set the stored nickname and the Discord nickname by hand.
- **v4 answer:** The status and the stored nickname are written in one transaction, and the Discord nickname is an idempotent step that is retried until it succeeds or is reported (ADR-0001, ADR-0008).

### org_accept undoes its own writes by hand, and the undo can fail silently
- **Evidence:** `src/lib/features/staff/org-accept/handleStaffOrgAccept.ts:178`, `src/lib/features/staff/org-accept/handleStaffOrgAccept.ts:271`, `src/lib/features/staff/org-accept/handleStaffOrgAccept.ts:284`
- **What goes wrong:** The stored nickname and INT membership are committed, then the INT role is added. If adding the role fails, a separate rollback restores the values read earlier. That rollback skips the nickname when the old value was empty, can overwrite a change made in the meantime, and only logs its own failure. Every case shows staff the same "unexpected error", so they cannot tell whether the database was rolled back.
- **v4 answer:** The role grant is a retried idempotent step of a recorded action instead of a reason to undo committed data, and a partial result is reported as PARTIAL (ADR-0001).

### user_migrate merges accounts with no preview, then reports post-commit errors as failure
- **Evidence:** `src/lib/features/staff/user-migration/handleStaffUserMigrate.ts:62`, `src/lib/features/staff/user-migration/handleStaffUserMigrate.ts:177`, `src/lib/features/staff/user-migration/handleStaffUserMigrate.ts:357`
- **What goes wrong:** One command merges every record from the old account into the new one, with no preview or confirmation, so a mistyped ID cannot be undone. Role copy, badge sync and nickname sync run after the commit. A throw in any of them shows "Failed to complete user migration" even though the data has already moved, and every failed role copy is reported as a permissions or hierarchy problem whatever the real cause.
- **v4 answer:** Staff see a preview and confirm it; the replacement is then an action whose role copies are retried one by one and reported by name (ADR-0001).

### /event start renames the channel first and does not undo it
- **Evidence:** `src/lib/services/event-lifecycle/createEventDraft.ts:63`, `src/lib/services/event-lifecycle/createEventDraft.ts:78`, `src/lib/services/event-lifecycle/createEventDraft.ts:136`
- **What goes wrong:** The voice channel is renamed before the tracking thread exists. If thread creation fails, the command returns `tracking_thread_failed` and the channel keeps the event name. If a later step fails after the draft row is committed, only the thread is deleted, so the draft row stays and points at a thread that no longer exists.
- **v4 answer:** The draft is a recorded action whose steps run in order, so a failure leaves a visible PARTIAL or FAILED action that can be resumed, instead of half-applied Discord state (ADR-0001).

### Division selection can leave a member with no division
- **Evidence:** `src/lib/services/division-selection/divisionSelectionService.ts:89`, `src/lib/services/division-selection/divisionSelectionService.ts:92`, `src/lib/features/division-selection/handlers/handleDivisionSelectionButton.ts:112`
- **What goes wrong:** Switching divisions removes the old division role first and adds the new one second. If the add fails, the member is left with neither role. The reply is a generic "There was an error processing your selection", which does not say that the old role is gone.
- **v4 answer:** The new role is added before the old one is removed, both as retried "set state" steps, and the final report says what the member now holds (ADR-0001).

### Final reports are lost when the interaction token expires
- **Evidence:** `src/lib/discord/interactions/interactionResponder.ts:156`, `src/lib/services/merit-badge/meritBadgeBulkSyncService.ts:355`, `src/lib/features/staff/medal/handleStaffMedalGive.ts:390`
- **What goes wrong:** Every final reply goes through `safeEditReply`, which logs a failure and returns. There is no DM fallback and no stored copy. Bulk runs check their 12-minute deadline only between members, while discord.js waits out 429s inside a single call, so a run can pass the 15-minute token limit and its summary of processed, failed and remaining members disappears.
- **v4 answer:** The final report is always stored and shown in /staff actions, and is delivered by editing the reply or, failing that, by DM (ADR-0001).

### Bulk jobs have no checkpoint, no shared rate budget and guards that are lost on restart
- **Evidence:** `src/lib/services/merit-badge/meritBadgeBulkSyncService.ts:444`, `src/lib/features/staff/medal/handleStaffMedalGive.ts:32`, `src/lib/features/staff/nickname-sync/createStaffBulkNicknameSyncDeps.ts:31`
- **What goes wrong:** Badge sync and medal grants each guard against duplicate runs with an in-memory flag or Set that a restart clears, and bulk nickname sync has no guard at all. Each job paces itself with its own fixed 1-second sleep. Each one counts every 429 the client sees, including 429s caused by other jobs, toward its own stop limit. Medal grants do not watch for 429s at all. A stopped or restarted run tells staff to "rerun to continue" from the top, and interactive replies get no priority over these jobs.
- **v4 answer:** All Discord calls pass through one prioritised, concurrency-bounded queue that pauses background work on a 429, and bulk runs are durable actions with one recorded item per member and a database-enforced single run (ADR-0003, ADR-0001).

### Finalization drops nickname and rank-up failures into the logs
- **Evidence:** `src/lib/features/event-merit/gateways/nicknameRankSyncGateway.ts:60`, `src/lib/features/event-merit/gateways/nicknameRankSyncGateway.ts:126`, `src/lib/services/event-lifecycle/finalizeEventReviewLifecycle.ts:117`
- **What goes wrong:** If the batch read of member totals fails, it becomes an empty map and every attendee's rank-up DM is skipped. Per-member nickname failures are only logged, and badge sync failures are discarded with `.catch(() => undefined)`. The reviewer gets no report of which attendees were missed, and nothing retries them.
- **v4 answer:** Finalization fans out into per-member items with retries and a partial-failure report that names every member left unsynced (ADR-0001).

### Errors are routinely downgraded to log lines
- **Evidence:** `src/lib/services/event-ping/eventPingService.ts:119`, `src/lib/features/event-merit/session/shared/voiceChannelGateway.ts:55`, `src/lib/features/event-merit/session/lifecycle/eventSessionTransitionRuntime.ts:195`
- **What goes wrong:** `src/` contains 67 `.catch(` handlers and 86 `try/catch` blocks. 14 of the `.catch(` handlers turn any error into a constant such as `false`, `null` or `undefined`, and most of the rest log and continue. Post-event channel renames and review initialization fail this way, and the actor sees success or nothing. Staff are told to "contact TECH with requestId", so TECH must rebuild what happened from logs.
- **v4 answer:** Every step's outcome is recorded on the action, so a failure is a visible PARTIAL or FAILED state instead of a log line (ADR-0001).

### A restart silently drops in-flight work and missed gateway events
- **Evidence:** `src/index.ts:45`, `src/listeners/guildMemberUpdate.ts:31`, `src/listeners/ready.ts:28`
- **What goes wrong:** `src/` registers no shutdown or process handlers. A deploy or crash during a bulk run, finalization or migration ends it with no reply and no record of how far it got. Role-change events that arrive while the bot is down, or whose handler throws, are logged once and lost. Startup only loads the division cache and checks badge settings, so database memberships drift from Discord roles until someone runs a manual sync.
- **v4 answer:** Gateway events are recorded as actions before any work, in-flight actions are re-queued at startup, and an unhandled error crashes the process instead of continuing in an unknown state (ADR-0001).

## Events, attendance and data

### An event can go live without ever being tracked
- **Evidence:** `src/lib/services/event-lifecycle/transitionEventSession.ts:242`, `src/lib/services/event-lifecycle/transitionEventSession.ts:293`, `src/lib/services/event-tracking/eventTrackingService.ts:100`
- **What goes wrong:** Start commits the event as ACTIVE in Postgres first and only afterwards adds it to the Redis active-session set, while every tick takes its list of events from that Redis set alone. If the bot restarts or Redis errors between the two steps, the event shows as running but no tick ever credits anyone. Pressing Start again is rejected because the event is no longer DRAFT, and at End the review opens with zero attendees.
- **v4 answer:** Postgres is the only registry of active events, so the tick selects ACTIVE Event rows directly and activation is one committed state change with nothing to register afterwards (ADR-0007).

### Attendance exists only in Redis until the event ends
- **Evidence:** `src/integrations/redis/eventTracking/applyTrackingTick.ts:35`, `src/integrations/redis/eventTracking/getTrackingParticipantsSnapshot.ts:18`, `src/lib/services/event-lifecycle/initializeEventReviewState.ts:75`
- **What goes wrong:** Every credited second is an HINCRBY on a Redis hash, and Postgres receives nothing until End reads that hash. If Redis is flushed, recreated or loses its volume mid-event, the hash and the active set are gone. Ticks stop silently, and End then reads an empty hash and opens a review with no attendees and no error. Members lose the event's merits and nobody can reconstruct who attended.
- **v4 answer:** Each 60-second tick writes one batched upsert into EventParticipantStat, so attendance is durable in Postgres from the first minute (ADR-0007).

### Review setup fails closed and only a one-off command could fix it
- **Evidence:** `src/lib/services/event-lifecycle/initializeEventReviewState.ts:86`, `src/lib/features/event-merit/session/lifecycle/eventSessionTransitionRuntime.ts:184`, `src/lib/features/guild-member/handlers/handleGuildMemberAdd.ts:28`
- **What goes wrong:** If any tracked voice member has no User row, review setup returns `unresolved_participants` and saves nothing. The event sits in ENDED_PENDING_REVIEW with no review message, and the only caller is the End button, so nothing retries. User rows are created only by guildMemberAdd (a failure there is caught and logged) or the manual `/dev sync_guild_members`. The guildMemberUpdate path never upserts, so a member who joined while the bot was down stays missing. The IAE launch event (1011, 75 attendees) ended in this stuck state and needed `/debug recover_iae_event`, a command built for that one event and pinned to a hashed snapshot (`src/lib/services/event-recovery/iaeEventRecovery.ts:5`, `website/docs/operations/iae-event-recovery.md:54`).
- **v4 answer:** The tick upserts a User row for every voice member it sees, and End is a durable Action that commits attendance, default decisions and reviewReadyAt in one transaction and is re-queued after a crash (ADR-0007, ADR-0001).

### Ticks credit a fixed 60 seconds whatever time has passed
- **Evidence:** `src/lib/features/event-merit/tracking/createEventTrackingServiceDeps.ts:34`, `src/scheduled-tasks/eventTrackingTick.ts:17`, `src/lib/services/event-lifecycle/initializeEventReviewState.ts:49`
- **What goes wrong:** Every run of the BullMQ-scheduled task adds exactly EVENT_TRACKING_INTERVAL_SECONDS to each member. The stored `lastTickAtMs` is written but never used for crediting. A tick skipped during a restart or while the gateway is not ready credits nothing, but the event duration (endedAt − startedAt) still counts the gap, so members' attendance share drops and they can fall below the threshold to a default NO_MERIT. A late or doubled run credits a full interval regardless, and the review clamps only to the whole event length.
- **v4 answer:** Each tick is guarded by Event.trackingLastTickAt so a restart can neither double-credit nor invent offline time, and Event.trackedSeconds shows staff how much of the event was actually observed (ADR-0007).

### Two events can claim the same voice channel
- **Evidence:** `src/lib/features/event-merit/session/draft/resolveEventStartCommand.ts:54`, `src/lib/services/event-lifecycle/addTrackedChannel.ts:122`, `src/lib/services/event-tracking/eventTrackingService.ts:139`
- **What goes wrong:** `/event start` takes the host's current voice channel as the primary channel without the reservation check that `/event add_vc` runs. Two hosts in the same channel can each start an event on it. Every tick then credits the same members to both events, and both reviews can award merits for one stretch of time.
- **v4 answer:** Setup and add-channel lock the channel and check the reservation, primary channel included, inside the transaction that writes the rows (ADR-0008).

### Review edits and finalization are not serialised, and buttons flip
- **Evidence:** `src/integrations/redis/eventTracking/acquireReviewLock.ts:48`, `src/lib/features/event-merit/review/actions/runRecordEventReviewDecisionAction.ts:65`, `src/lib/services/event-review/eventReviewService.ts:84`
- **What goes wrong:** The per-event review lock is exported but no code calls it. A decision button reads the current effective decision and saves the opposite, so a double click, or two reviewers correcting the same row from stale messages, flips it back. The state check and the upsert run outside any lock, and finalization reads MERIT decisions without locking the Event row. A click that commits during finalization is saved but ignored by the awards, and the review message shows a decision that never took effect.
- **v4 answer:** SELECT … FOR UPDATE on the Event row serialises review edits and finalize, and each button sets a target decision instead of flipping (ADR-0008).

### Changing a merit type's amount rewrites everyone's history
- **Evidence:** `src/integrations/prisma/merit/getUserTotalMerits.ts:8`, `prisma/schema/05_merit.prisma:18`, `prisma/seeders/meritTypes.ts:86`
- **What goes wrong:** A Merit row stores only its type, and totals are computed by summing the type's current `meritAmount` at read time. Re-running the seed after editing an amount (the seed upsert overwrites it) changes every member's past total, rank and badge eligibility at once, with no record of what they had before.
- **v4 answer:** Each award stores its own signed points and its source, so history no longer depends on the type's current amount (ADR-0006).

### Division reconciliation deletes memberships and undoes staff edits
- **Evidence:** `src/lib/services/division-membership/reconcileDivisionMemberships.ts:37`, `src/lib/services/division-membership/divisionMembershipService.ts:90`, `src/integrations/prisma/division/write.ts:41`
- **What goes wrong:** On any role change, reconciliation removes every membership not backed by a Discord role, including memberships in divisions that have no role at all. `/staff division_membership add|remove` writes only the database, so the next role change for that member reverts the staff edit. For a member with no User row the insert matches nothing, yet reconciliation still reports the division as added. `MEMBER_ROLE_SYNC_DEBOUNCE_MS` (`.env.example:125`) is read by no code.
- **v4 answer:** Discord roles are the source of truth for divisions that have a role, staff add/remove changes the role and the mirror together, and reconciliation leaves divisions with no role alone (decision B1 in docs/plan/decisions-for-owner.md).

### Ending or pinging an event depends on Redis being up
- **Evidence:** `src/lib/services/event-lifecycle/transitionEventSession.ts:123`, `src/lib/features/event-merit/session/lifecycle/eventSessionTransitionRuntime.ts:50`, `src/lib/services/event-ping/eventPingService.ts:134`
- **What goes wrong:** End and Ping both need the Redis operation lock, and a Redis error returns `coordination_unavailable`. While Redis is down, staff cannot end an event, ticks also fail, and the event clock keeps running and lowers everyone's attendance share. If the ping announcement is sent but writing `eventPingSentAt` fails, the result is `receipt_failed` and the next press pings everyone again.
- **v4 answer:** A Postgres row lock on the Event serialises ping and end, and the ping receipt is recorded as a step of a durable Action so a retry cannot resend it (ADR-0008, ADR-0001).

### Merit rows have no retry key, and `skipDuplicates` dedupes nothing
- **Evidence:** `src/integrations/prisma/event/review/finalizeEventReviewTransactionHelpers.ts:159`, `prisma/schema/05_merit.prisma:40`, `src/integrations/prisma/merit/write.ts:49`
- **What goes wrong:** Merit's only unique constraint is its autoincrement id, so `createMany … skipDuplicates` at finalization cannot skip anything. Only the Event state compare-and-set stops a second finalization. A manual `/merit give` re-run after a timeout inserts a second award. The host-merit backfill script had to dedupe in application code (`prisma/migration/backfillCenturionHostMerits.ts:64`).
- **v4 answer:** Every award carries a unique retry key and a recorded source (manual, attendance, host), so a repeated delivery cannot insert a second award (ADR-0006).

### Deleting a User row silently deletes awards and events
- **Evidence:** `prisma/schema/05_merit.prisma:35`, `prisma/schema/05_merit.prisma:36`, `prisma/schema/06_event.prisma:55`
- **What goes wrong:** Merit (both recipient and awarder), Event host, EventParticipantStat, EventReviewDecision and NameChangeRequest all reference User with ON DELETE CASCADE. Deleting one staff member's row removes every merit they ever awarded to anyone, plus every event they hosted with its attendance and decisions. `/staff user_purge` counts references before deleting (`src/integrations/prisma/repositories/userMigrationRepository.ts:344`), but the database enforces nothing, so a console DELETE or any future script wipes history without warning.
- **v4 answer:** v4 never deletes a user, and its first migration changes the award and host foreign keys from CASCADE to RESTRICT (ADR-0005).

### Draft and channel handling leaves debris and loses history
- **Evidence:** `src/lib/services/event-lifecycle/createEventDraft.ts:63`, `src/lib/services/event-lifecycle/createEventDraft.ts:136`, `src/lib/services/event-lifecycle/finalizeEventReviewLifecycle.ts:99`
- **What goes wrong:** The host's voice channel is renamed before the tracking thread exists and is never restored if the thread fails or the draft is cancelled. If a later draft step fails, only the thread is deleted. The DRAFT Event and its PARENT_VC row remain, reserving the channel against `/event add_vc`, with no thread left to cancel from. At finalization all PARENT_VC/CHILD_VC rows are deleted, so nobody can later tell which channels an event tracked.
- **v4 answer:** Draft creation is an action that checks the reservation, creates the thread, commits the rows and only then renames the channel, and channel rows are kept as history (ADR-0001, ADR-0007).

### The Optio migration nulls the role and emoji, so the seed must be re-run
- **Evidence:** `prisma/schema/migrations/20260323063000_add_optio_division/migration.sql:21`, `prisma/schema/migrations/20260323063000_add_optio_division/migration.sql:33`, `prisma/seeders/divisions.ts:75`
- **What goes wrong:** The migration upserts OPT with NULL `discordRoleId` and emoji, and its ON CONFLICT clause overwrites values the seed had already set. Until the seed is re-run, Optio has no role, so the next role change for each Optio member deletes their Optio membership through reconciliation. The same migration sets `showRank`, a column no code under `src` reads.
- **v4 answer:** The baseline is v3's migration SQL verbatim, and later changes are additive migrations that never overwrite environment-specific values with NULL (ADR-0005).

### Single-run guards live in process memory
- **Evidence:** `src/lib/features/staff/medal/handleStaffMedalGive.ts:32`, `src/lib/services/merit-badge/meritBadgeMemberLock.ts:11`, `src/lib/services/merit-badge/meritBadgeBulkSyncService.ts:445`
- **What goes wrong:** The medal-run Set, the per-member badge lock and the bulk badge-sync flag exist only in memory, and their comments say they coordinate nothing across processes. A restart during a medal or badge run leaves no record that a run was in progress or which members remain, and a second process during a deploy is not blocked.
- **v4 answer:** Runs become Action rows guarded by unique keys and compare-and-set in Postgres, and in-flight Actions are re-queued at startup (ADR-0008, ADR-0001).

## Structure, tests and setup

### Integration tests report success when they did not run
- **Evidence:** `scripts/test-integration.mjs:17-19` (`if (!hasContainerRuntime) { console.log('Skipping integration tests because no container runtime was detected.'); process.exit(0); }`); `vitest.config.ts:4-10` (drops `tests/integration/**/*.test.ts` unless `DOCKER_HOST` is set or `/var/run/docker.sock` exists); `.github/workflows/ci.yml:57-58` (CI runs only `pnpm check`, declares no Postgres or Redis service, and never checks that integration tests ran).
- **What goes wrong:** Without a reachable Docker or Podman, `pnpm test:integration` and `pnpm check` exit 0 with no integration coverage, and plain `pnpm test` silently drops all 25 integration files. The docs ask the contributor to read the log for the skip line instead of failing.
- **v4 answer:** The local runner and CI fail when Postgres is unavailable instead of skipping (ADR-0010).

### No test drives a command or button through to the database
- **Evidence:** `tests/unit/lib/features/event-merit/review/runFinalizeEventReviewAction.test.ts:9-18` (mocks the service, the deps factory and the presenter, then asserts the mocks were called); `tests/integration/services/manualMeritService.test.ts:6` (calls the service directly, skipping the handler and the deps factory); measured: 0 of 25 integration files import a command, interaction handler, listener or scheduled task and 1 imports any feature file (`git grep -lE "src/(lib/features|commands|interaction-handlers|listeners|scheduled-tasks)" -- tests/integration`), 0 tests reference `handleGiveMerit`, and tests hold 152 `vi.mock`/`vi.doMock` calls in 47 files plus 847 `vi.fn()` calls (`git grep -oE 'vi\.(do)?[mM]ock\(' -- tests packages apps | wc -l`).
- **What goes wrong:** The code that breaks in production (preflight, deps factories, presenters, Discord side effects) is replaced by mocks in every test that touches it, so renaming a dependency or changing its shape keeps the suite green. Neither `/merit give` nor "Submit With Merits" has a test that starts at the handler and ends at a database row.
- **v4 answer:** Nothing is mocked module by module. Rules are pure functions with unit tests, each database guarantee has a test on a real Postgres, and each command is run end to end in the dev guild from a written checklist (ADR-0010).

### Services take discord.js objects, so tests hand-build fake guilds
- **Evidence:** `src/lib/services/event-tracking/eventTrackingService.ts:2` and `:18-19` (the service's deps take a discord.js `Guild`); `src/lib/features/merit/manual-award/createManualMeritWorkflowDeps.ts:1` and `:17-18` (takes `Guild` and `GuildMember`); `tests/unit/lib/services/merit-badge/createMeritBadgeSyncRuntime.test.ts:43-53` (a per-file `fakeGuild`/`fakeMember`); measured: 122 of 304 `src/` files import discord.js, including 16 of 56 service files and 75 of 118 feature files (`git grep -l "from 'discord.js'" -- src/lib/services | wc -l`); tests cast stubs 161 times with `as never` in 49 files and 11 times with `as unknown as` in 8 files.
- **What goes wrong:** There is no shared fake Discord (`tests/support/` holds only `env.ts` and `logger.ts`), so each test invents the subset of `Guild` it needs and casts it past the type checker. A stub that omits a field the code later reads fails only in production, and Discord limits (message length, rate limits, role hierarchy) are never enforced in tests.
- **v4 answer:** Feature code talks to a narrow Discord port and takes plain values, and tests share one small in-memory recorder of that port. Discord's own limits are checked in the dev guild (ADR-0002).

### `/merit give` and "Submit With Merits" each cross 9 to 14 files
- **Evidence:** `/merit give`, 9 files, 8 hops, 1,283 lines to the transaction: `src/commands/merit.ts:120` → `src/lib/features/merit/manual-award/handleGiveMerit.ts` → `src/lib/discord/interactions/interactionPreflight.ts` → `src/lib/discord/actor/actorResolver.ts` → `src/lib/features/merit/manual-award/createManualMeritWorkflowDeps.ts` → `src/lib/services/manual-merit/manualMeritService.ts` → `src/integrations/prisma/repositories/index.ts` → `src/integrations/prisma/repositories/meritRepository.ts` → `src/integrations/prisma/merit/write.ts:32`, plus 6 side files (634 lines: member resolver, nickname effects, badge sync runtime, DM gateway, result presenter, responder). "Submit With Merits", 14 files, 13 hops, 1,305 lines: `src/interaction-handlers/eventReviewButtons.ts` → `src/lib/discord/interactions/routedInteractionHandler.ts` → `src/lib/features/event-merit/review/buttons/eventReviewButtonProtocol.ts` → `handleEventReviewButton.ts` → `interactionPreflight.ts` → `actorResolver.ts` → `dispatchEventReviewButton.ts` → `src/lib/features/event-merit/review/actions/runFinalizeEventReviewAction.ts` → `createFinalizeEventReviewLifecycleDeps.ts` → `src/lib/services/event-lifecycle/index.ts` → `finalizeEventReviewLifecycle.ts` → `src/integrations/prisma/repositories/index.ts` → `eventReviewRepository.ts` → `src/integrations/prisma/event/review/finalizeEventReviewTransaction.ts:31`; one function carries three names on the way (`src/integrations/prisma/repositories/eventReviewRepository.ts:3` imports `finalizeEventReviewTransaction as finalizeEventReview`, `:18` exports it as `finalizeReview`, `createFinalizeEventReviewLifecycleDeps.ts:27-28` wraps it again).
- **What goes wrong:** To learn what one button does, a contributor opens 14 files across 5 layers before reaching the SQL, and the deps factory fans out to 5 more gateway and presentation files for the side effects. Each rename or signature change ripples through the handler, factory, service type and repository object.
- **v4 answer:** A feature is one folder (routes, actions, policy, store, view) reached from one route table, with no gateway, presenter or deps-factory layers (ADR-0004).

### The same rule is checked in up to three layers
- **Evidence:** `src/lib/features/staff/merit-badges/handleStaffMeritBadgeSync.ts:45` (comment: "`/staff` has the StaffOnly precondition; this re-checks the staff capability"); `src/lib/services/manual-merit/manualMeritService.ts:196` (re-checks `isStaff` after `handleGiveMerit.ts:63` already required `'staff'`); `src/lib/services/event-lifecycle/transitionEventSession.ts:70` (the event state transition table, copied verbatim in `src/integrations/prisma/event/session/updateEventSessionState.ts:13`); measured: 23 permission checks, made of 2 Sapphire preconditions, 10 `capabilityRequirement` calls in handlers and 11 capability checks in services (`git grep -nE "capabilityRequirement: '(staff|staff-or-centurion)'" -- src/lib/features`).
- **What goes wrong:** Changing who may do something means finding and editing the precondition, the handler preflight and the service guard, and missing one leaves a path that is stricter or looser than intended. The two transition tables can drift apart, so the service and the repository disagree about which state changes are legal.
- **v4 answer:** Permission is checked once at the router and event states live in one state machine (ADR-0004, ADR-0001).

### Layer scaffolding is heavy and still not followed
- **Evidence:** measured: 12 `create*Deps` factories, 15 gateway files, 25 presenter or presentation files and 7 runtime files (`git ls-files src | grep -E 'create[A-Za-z]*Deps\.ts$' | wc -l`, `git ls-files src | grep -iE 'gateway' | wc -l`); `src/lib/features/staff/medal/handleStaffMedalGive.ts:6` (a 556-line handler that imports the repository directly, reads interaction options at `:51` and fetches guild roles at `:341`, with no service); `src/lib/discord/guild/divisions.ts:35-45` (functions that only forward to the Prisma cache with the same arguments).
- **What goes wrong:** 31 feature files call repositories directly, so the service layer is optional and a reader cannot predict where logic lives. The src tree is 304 files and 28,541 lines: features 118 files / 12,269 lines, services 56 / 6,969, integrations/prisma 56 / 3,628, lib/discord 15 / 2,123, commands 6 / 840, integrations/redis 12 / 596, interaction-handlers 8 / 302.
- **v4 answer:** Each feature is one folder with routes, actions, policy, store and view, and no gateway, presenter or deps-factory files (ADR-0004).

### Sapphire hides the control flow and keeps dead code loaded
- **Evidence:** `src/index.ts:11` (`baseUserDirectory: __dirname` auto-loads 29 files: 6 commands, 8 interaction handlers, 6 listeners, 2 scheduled tasks, 2 preconditions, 5 utilities); `src/preconditions/StaffOnly.ts:41-45` (a `declare module` block makes the string `'StaffOnly'` in `src/commands/staff.ts:20` resolve to this class; 9 such blocks in `src/`); `src/integrations/sapphire/runtimeGateway.ts:16` (the only use of `container.utilities` outside `src/utilities/`).
- **What goes wrong:** No file lists what runs on a click: each of the 7 button handlers decodes every button press and returns `none()` if the custom ID is not its own, and preconditions are found by string. Four of the 5 utilities (`guild`, `member`, `userDirectory`, `divisionRolePolicy`, 296 lines) have no caller outside `src/utilities/`, and `src/utilities/guild.ts:13` reimplements `src/lib/discord/guild/configuredGuild.ts:7`.
- **v4 answer:** Direct discord.js with one explicit route table and no filesystem auto-loading (ADR-0004).

### Division role IDs live in both .env and the Division table
- **Evidence:** `src/config/env/discord.ts:20-47` (17 division role IDs required at boot); `prisma/seeders/divisions.ts:105` (`discordRoleId: requiredEnv('EXEC_ROLE_ID')` copies the same env values into `Division.discordRoleId`, `prisma/schema/03_divisions.prisma:22`); `src/lib/discord/interactions/interactionPreflight.ts:68` (reads `CENT_ROLE_ID` from env while the Division table also stores it).
- **What goes wrong:** 78 of the 217 active variables in `.env.example` are 26 divisions times role ID, emoji ID and emoji name. When a role changes in Discord, the operator must edit `.env`, rerun the seed and restart, and if they do only one, the env-based checks and the table-based checks disagree.
- **v4 answer:** Division role IDs live only in the Division table (ADR-0009).

### .env.example has 256 names, dead settings and four validators
- **Evidence:** measured: 217 active and 39 commented variables (`grep -cE '^[A-Z][A-Z0-9_]*=' .env.example`; `grep -cE '^# ?[A-Z][A-Z0-9_]*=' .env.example`); `.env.example:125` (`MEMBER_ROLE_SYNC_DEBOUNCE_MS`, which `git grep MEMBER_ROLE_SYNC_DEBOUNCE_MS` finds in no other file); `src/config/env/test.ts:5-24` (validates `NODE_ENV`, `POSTGRES_DOCKER_VERSION` and 4 `TEST_*` variables, and no file imports it).
- **What goes wrong:** Of the 217 active variables, 32 are required at bot boot with no default, 61 are read only by the seed script, 28 belong to the API (`API_*`) and 73 are optional merit badge tiers, so a contributor cannot tell which ones matter. The same safeParse-then-throw block is copied into `config.ts:46-51`, `db.ts:9-14` and `discord.ts:57-62`, the seed has its own `requiredEnv`, and `src/lib/setup.ts:16` reads `process.env` directly.
- **v4 answer:** One validated config module and a short .env with only what the bot reads (ADR-0009).

### Following the README does not produce a running bot
- **Evidence:** `README.md:14-21` (boot steps with no `pnpm db:seed`); `.env.example:151-152` (`EVENT_PING_CHANNEL_ID=` and `EVENT_PING_ROLE_ID=` ship blank, as does `LGN_SALUTE_EMOJI_ID=` at `:138`); `src/config/env/discord.ts:51-52` (both are `.min(1)` and required, so `cp .env.example .env` fails validation at boot).
- **What goes wrong:** The three setup docs disagree: the README omits the seed, `website/docs/onboarding/getting-started.md:53` requires it, and `website/docs/local-development/environment-and-services.md:33` calls it optional, yet without it `/merit give` throws `MeritType not seeded` (`src/integrations/prisma/merit/write.ts:43`). The seed itself requires 38 Discord IDs (26 role IDs and 12 emoji fields), so a contributor with a test guild must create those roles and emojis first, then run Docker, 2 of the 5 Compose files, migrate, seed and a domain-package build before `pnpm dev` starts.
- **v4 answer:** `./dev` takes a fresh clone to a running bot, with a short .env and division data seeded into the Division table (ADR-0011, ADR-0009).

### The destructive /dev command is gated by NODE_ENV, which defaults to development
- **Evidence:** `src/commands/dev.ts:21` (`enabled: ENV_CONFIG.NODE_ENV === 'development'`); `src/lib/setup.ts:2` (`process.env.NODE_ENV ??= 'development'`); `src/config/env/config.ts:7` (`.default('development')`).
- **What goes wrong:** A deploy that runs `pnpm start` or `node dist/index.js` without setting `NODE_ENV=production` registers `/dev sync_guild_members` and the bulk nickname rewrites for every staff member in the live guild. Only the Dockerfile (`Dockerfile:43`) and the production Compose file set it, so safety depends on the launch method, not on which guild the command is in.
- **v4 answer:** Dev-only routes are registered only in the configured dev guild, and every run checks the guild ID again (ADR-0004, ADR-0009).

### Integration tests run serially, one container per file, mostly on `db push`
- **Evidence:** `vitest.integration.config.ts:28` (`fileParallelism: false`); `tests/integration/setup/testcontainers.ts:47-52` (starts a new Postgres container on each call; 18 test files call it in `beforeAll`); `tests/integration/setup/database.ts:37-38` (`execFileSync('pnpm', ['exec', 'prisma', 'db', 'push'])`, used by 17 files).
- **What goes wrong:** Each file pays for a container start and a `prisma db push` subprocess, one after another. Of the 21 bot integration files, 17 build the schema with `db push` and 1 applies the real migrations (the other 4 migration users test the API), so a broken migration still passes the suite.
- **v4 answer:** Command-level tests share one real Postgres built from the real migrations (ADR-0010).

### The workspace carries an API, portal and docs site the bot never imports, plus build steps
- **Evidence:** `package.json:84` (`test:bot` builds `@arbiter/domain` and `@arbiter/api-contracts` before `vitest run`); `packages/domain/package.json:7` and `:11` (types come from `src/`, runtime from `dist/`, so tests fail until it is built); `package.json:67` (`postinstall: prisma generate`, repeated in `Dockerfile:23` and `:31`); measured: 71 scripts in `package.json`, 9 of them rebuild `@arbiter/domain` first, 11 exist only for the API, portal, contracts or docs and 20 mention them; `apps/api`, `apps/portal` and `packages/api-contracts` hold 8,807 lines that `src/` imports 0 times (`git grep -n "@arbiter/api\|@arbiter/portal" -- src`).
- **What goes wrong:** `pnpm check` (`package.json:80`) builds the Docusaurus site and checks the OpenAPI reference on every CI run, 17 of the 19 package tests cover the API, portal and contracts, and 1,329 of the 3,587 lines in `website/docs` document the API. The bot itself ships as CommonJS compiled by `tsc` (`package.json:9`, `:70`, `:92`) while `pnpm dev` runs it through `tsx` (`:96`), so dev and production execute different output.
- **v4 answer:** One package that Node runs as TypeScript directly, Drizzle with no generation step, and no API, portal or docs site, with `pnpm check` running everything (ADR-0005, ADR-0009).

### Production Compose runs seven services for one bot
- **Evidence:** `docker-compose.prod.yml:37-40` (the bot waits for Loki and Alloy to start); `docker-compose.prod.yml:58` (`API_PUBLIC_URL: ${API_PUBLIC_URL:?API_PUBLIC_URL is required}`, so `pnpm prod:up` fails until the API is configured); `docker-compose.prod.yml:182-185` (Grafana defaults to admin password `admin` and publishes port 3001; Loki publishes 3100 at `:143`).
- **What goes wrong:** A single VPS must run migrate, bot, API, Redis, Loki, Alloy and Grafana, with memory limits totalling 3,200 MB of which the bot is 768 MB. The bot writes logs to a file (`src/integrations/pino.ts:23`) that Alloy tails into Loki, so seeing an error requires three extra services to be healthy.
- **v4 answer:** One bot container and Postgres, with no Redis, no API and no portal, deployed by one script (ADR-0009, ADR-0014).

## Checked and not a problem

The audits also looked for these and found v3 sound. v4 keeps the behaviour.

- Slash commands acknowledge before doing work (`src/lib/discord/interactions/prepareGuildInteraction.ts:45`). The late acknowledgements are on buttons.
- A second finalize click cannot award twice: the event state compare-and-set stops it (`src/integrations/prisma/event/review/finalizeEventReviewTransaction.ts:38-47`).
- The account merge and `org_accept`'s database writes each run in one transaction.
- `/staff user_purge` counts every reference before deleting.
- Redis runs with AOF in production, so only a flush or a lost volume erases attendance, not a plain restart.
- The IAE event (1011) failed on a slow per-attendee transaction; the `unresolved_participants` guard arrived with that hotfix. Missing User rows are a current risk, not that incident's cause.
- CI does run the integration tests, because GitHub's runners have Docker. The defect is that it would still pass if they were skipped.
- The pure rules (badge floors, attendance threshold, nickname priority, name validation) are well tested in v3. v4 copies those rules and their test tables.
