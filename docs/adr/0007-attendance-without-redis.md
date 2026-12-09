# 0007: Attendance is checkpointed to Postgres; no Redis

Status: accepted 2026-12-08.

## Context

v3 keeps live attendance in Redis until the event ends and learns which events are active from a Redis set. An interruption between committing `ACTIVE` and registering in Redis strands the event, a Redis loss erases attendance, and each tick credits a fixed interval whatever time has passed. Redis was added to avoid billed Postgres writes. The owner (Spacesai1or) accepted keeping v3's sampling and award rules, checkpointing progress, resuming from saved totals and leaving unobserved time uncounted.

## Decision

Drop Redis. Postgres is the only registry of active events and the only store of attendance.

### The tick

- The tracker is an in-process timer, not an action. Every 5 s it checks in memory which `ACTIVE` events are due (`trackingLastTickAt + 60 s`). No statement runs unless a tick is due.
- A due tick reads the non-bot members of the event's parent and child voice channels from the gateway cache (each member once) and runs **one statement** that does all of this atomically:
  1. advance `Event.trackingLastTickAt` to the last whole interval boundary at or before now (so ticks stay aligned to the start and a gap is skipped, not credited) and add 60 to `Event.trackedSeconds`, only if the event is still `ACTIVE` and the stored `trackingLastTickAt` is at least 60 s old;
  2. if that update matched, add 60 to `EventParticipantStat.attendedSeconds` for every present member (multi-row upsert, user IDs resolved by joining `User` on `discordUserId`).
- This statement is handwritten SQL (a data-modifying CTE) in `src/features/events/tick.sql.ts`. It is the hottest write in the bot, and one statement is both the cheapest and the only way to make the guard and the credit atomic without a transaction.
- Voice members with no `User` row are upserted first (one multi-row statement, only when an unseen ID appears; seen IDs are remembered in memory).
- Cost: 1 statement per active event per minute. A three-hour event is about 180 statements.
- End Event applies an interval that has come due but not yet been ticked through the same statement, inside its end commit (D385), so End never loses the race with the tracker.

The checkpoint interval equals the sample interval (60 s, `EVENT_TRACKING_INTERVAL_SECONDS`, at least 10: each 5 s check credits one interval, so a shorter one undercounts). Nothing is held in memory between ticks, so there is nothing to lose.

### What the guard gives

- **Restart**: the new process loads `ACTIVE` events and their `trackingLastTickAt` and ticks when due. Time the bot was down is credited to nobody. A tick that runs up to 59 s late still credits the boundary it is due for, so a restart shorter than one interval loses nothing; a longer one loses every boundary that passed while the bot was down except the last (a 3-minute outage loses 2 intervals).
- **Two instances during an upgrade**: both try; the guard lets exactly one tick per interval through ([ADR 0015](0015-zero-downtime-upgrades.md)).
- **Start**: sets `ACTIVE`, `startedAt` and `trackingLastTickAt = startedAt` in one update. There is no second registration step.
- **End**: no partial-interval credit. As in v3, a member is credited whole intervals only, and each stat is capped at the event's actual duration.
- **Gateway disconnected**: while the guild's shard is not ready, no tick runs, because the voice cache keeps its last state. That time is unobserved, as during a restart, and shows in "Tracked" (STE-2034). `Client.isReady()` does not change on a disconnect, so the port reads the shard's status. A connection that dies silently still reads as ready until discord.js misses a heartbeat, so up to one interval may be credited from the frozen cache.
- **Changed channel list**: each tick passes the number of tracked channels its sample read, and the guard applies nothing when the stored count differs. That instance reloads its list and samples again, so an instance that missed an add-channel during an upgrade does not credit the interval without the new channel (STE-2056).
- If a tick's statement fails, it is retried twice within the interval with the same sample and the sample's time (D243), then dropped and logged as an error.

`trackedSeconds` tells staff how much of the event was observed. The review header shows "Tracked 170 of 180 min" when they differ, and staff adjust decisions by hand. Thresholds are not changed automatically.

### Ending an event

The end action commits in one transaction: lock the `Event` row, set `ENDED_PENDING_REVIEW` and `endedAt`, cap every stat at the duration, insert a default decision for every stat that has none, and set `reviewReadyAt`. A review with no attendees is valid and ready. The review message is posted by a later step of the same action.

Default decision, unchanged from v3: `MERIT` when `attendedSeconds / min(actualSeconds, expectedEventDuration × 60) >= 0.5`. Every v4 event has an expected duration, so v3's legacy threshold setting is not carried over.

### Channel reservation

A voice channel belongs to at most one `DRAFT` or `ACTIVE` event. Setup and add-channel check this inside their transaction ([ADR 0008](0008-postgres-locks.md)). Unlike v3, the check also covers the primary channel, and channel rows are kept after finalization as history.

## Consequences

- One fewer service to run, and an event can no longer be active without being tracked.
- Tick times are aligned to each event's start rather than a global clock, so a member's credit can differ from v3's by up to one interval for each continuous stay in voice.
- AV4-31 measures statements per event-hour and restart loss, and records both in the PR.
