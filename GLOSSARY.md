# Arbiter

The Even Legion Discord bot. It records merits, shows ranks, tracks event attendance, and keeps members' divisions and nicknames consistent between Discord and Postgres.

## Language

### People

**Member**:
A non-bot account currently in the Even Legion Discord server.
_Avoid_: user (for the person), player

**User**:
The database row for a Discord account (`User`), with a stable ID. It outlives the account's time in the server and is never deleted.
_Avoid_: member (for the row), account

**Base nickname**:
The member's own name as stored on the User (`discordNickname`), without any prefix. In practice their Star Citizen handle.
_Avoid_: name, username

**Nickname**:
What Discord shows for the member: `PREFIX | base nickname`, computed from the base nickname and the member's divisions. Never typed by hand.
_Avoid_: display name

**Division**:
A group a member belongs to (Navy, Marines, Legionnaire, Command…), usually backed by one Discord role. It has a kind and may supply the nickname prefix.
_Avoid_: role (for the group), team, unit

**Division kind**:
The category of a division: `STAFF`, `SPECIAL`, `LANCEARIUS`, `NAVY`, `MARINES`, `SUPPORT`, `RESERVE`, `LEGIONNAIRE`, `INITIATE`. Kinds decide permissions and prefix priority.

**Division membership**:
The record that a user is in a division. For a division with a role, the Discord role is the truth and the row mirrors it.

**Staff**:
A member holding the role of any `STAFF` division. May use `/staff` commands.
_Avoid_: admin, moderator

**Event operator**:
Staff, a Centurion or an Optio. May create and run events and review them.

**Centurion**, **Optio**:
Members of the special divisions `CENT` and `OPT`.

### Merits and ranks

**Merit**:
A point of recognition. A member's standing is their total merits.

**Award**:
One grant of merits to one member: a row in `Merit` with signed points, a type, who gave it and an optional event.
_Avoid_: merit (for the row), grant

**Merit type**:
The catalog entry an award is made from (`TIER_1`, `COMMANDER_MERIT`, `DEMERIT`…). It sets the default points and whether staff can give it by hand.

**Demerit**:
An award with negative points.

**Total**:
The sum of a member's award points. Always computed, never stored.

**Award source**:
How an award was made: `MANUAL` (a staff command), `ATTENDANCE` (event finalization) or `HOST` (the host award).

**Retry key**:
The unique identity of a logical award. Writing the same key twice stores one award.
_Avoid_: idempotency key (in domain talk)

**Rank**:
A member's position on the ladder of 36 tiers, derived from their total.
_Avoid_: level (alone), legacy rank

**Unranked**:
A member whose total is 0 or below, so below the first floor (Ferrum I at 1 merit). Counted with everyone else in the share of members at each rank.

**Badge**:
The name of a rank: a level and a section, such as "Adamas II". Levels run from Ferrum to Supra Omnia, sections I to III.

**Badge role**:
The Discord role that shows a member's badge. A member holds at most one.

**Divider role**:
An optional Discord role given to every member who holds a badge role, used to group roles in the member list.

**Legacy rank symbol**:
A circled number (① to ㊿) from the retired 50-level scheme. Only stripped from nicknames and rejected in name requests.

**Medal**:
A Discord role whose name starts with `Medal:`, given to one member or to everyone who earned merits at an event. Medals carry no merits and have no table.

### Events

**Event**:
A scheduled operation run in voice channels, with a tier, a host and an expected duration. States: `DRAFT`, `ACTIVE`, `ENDED_PENDING_REVIEW`, `FINALIZED_WITH_MERITS`, `FINALIZED_NO_MERITS`, `CANCELLED`.
_Avoid_: session, op (in code)

**Event tier**:
The event's difficulty class (Tier 0 to 3, Training). It names the merit type attendees receive.

**Host**:
The member who created the event.

**Tracking thread**:
The Discord thread created for an event, holding its summary, timeline and review.
In code, `trackingThread(ctx, eventId)` in `src/features/events/thread.ts` shows the event in it: handlers commit their change, then ask it to update the summary or post a line, and it records each as the right step. `reviewThread` in `src/features/review/thread.ts` adds the review message to it.

**Tracked channel**:
A voice channel whose occupants count as attending: the parent channel the event started in, plus child channels added later. A channel is reserved by at most one draft or active event.

**Attendance**:
The seconds a member was seen in an event's tracked channels (`attendedSeconds`).

**Tick**:
One attendance sample, once per tracking interval (`EVENT_TRACKING_INTERVAL_SECONDS`, 60 by default), crediting that interval to each member present. Postgres counts at most one tick per interval, whichever instance sends it.

**Tracker**:
The in-process timer that ticks each active event when its interval is due. It is not an action; Postgres decides which tick counts.

**Attendance sample**:
Who is in an event's tracked channels at one moment, and how many channels were read. `createAttendance` in `src/features/events/attendance.ts` takes a sample and credits it as one tick; the tracker and **End Event** both use it, so they cannot disagree on what a tick credits.

**Tracked seconds**:
How much of an event the bot actually observed. Less than the event's duration when the bot was offline.

**Review**:
The step after an event ends where event operators confirm who receives merits.

**Decision**:
A per-attendee choice in a review: `MERIT` or `NO_MERIT`. Defaults to `MERIT` for attendance of at least half the event, measured against the shorter of its actual and expected durations. Its button carries the value it sets, so pressing it twice sets the same value.

**Review ready**:
The moment an ended event's attendance and default decisions are committed together (`reviewReadyAt`). An empty review can be ready.

**Finalize**:
Close a review, with merits (each `MERIT` decision becomes an attendance award) or without.

**Host award**:
The Centurion Host Merit the host receives when an event is finalized with merits.

**Event ping**:
The one-time announcement of an active event to the ping role.

### Membership workflows

**Member acceptance**:
Staff admitting a member to the org: store the base nickname, add the Initiate division, set the nickname.

**Division selector**:
The public message whose buttons let a Legionnaire pick exactly one of Navy, Marines or Support.

**Name change request**:
A member's request for a new base nickname, reviewed by staff in a thread: `PENDING`, `APPROVED` or `DENIED`.
_Avoid_: ticket (for the record)

**Account replacement**:
Moving a person's history from an old Discord account's user to a new one (`/staff member migrate`). The old user stays, marked as merged.
_Avoid_: merge (in member-facing text), purge

**Reconcile**:
Read the truth, compare with the other side, apply the difference. Used for divisions (Discord → Postgres), badge roles and nicknames (Postgres → Discord).
Settling repeats it for the members that still changed, at most 3 rounds, then gives up (`settle`). A bulk reconcile applies a plan to each member, drops the ones that failed, and confirms the rest by settling them again, in batches of 20 or, for nicknames, as one step (`applyAndConfirm`); both live in `src/actions/reconcile.ts`.
_Avoid_: sync (in code names for new work)

**Member-event intake**:
Turns a member join or role change from Discord into a recorded action: it decides whether the event is relevant, retries a database that did not answer, and posts an incident when it cannot record it. At shutdown it waits up to 10 s for events still being recorded (`src/member-event-intake.ts`).

**Echo**:
A role change event caused by the bot's own role edit in the last minute. It records no action.

### The machine

**Action**:
The durable record of one thing the bot was asked to do, and the unit the worker runs. States: `QUEUED`, `RUNNING`, `SUCCEEDED`, `PARTIAL`, `FAILED`, `CANCELLED`.
_Avoid_: job, task, command (for the record)

**Setup problem**:
A refusal caused by the bot's setup, not by what the person did: a missing merit type, division role or badge role variable. The reply says so and that the owner was told; the error channel gets one red post naming where to fix it. Its cause is `setup`, and `/staff actions retry` refuses it; after the fix, the person runs the command again.
_Avoid_: config error

**Incident**:
A problem the bot posts to the error channel: a failure nobody else is told about, or one staff should see. Best-effort and kept in memory; the log still has everything.
_Avoid_: alert, error (for the post)

**Error channel**:
The staff channel named by `ERROR_CHANNEL_ID` where incidents are posted. Unset means nothing is posted.

**Process lifecycle**:
The order an instance starts, stops and crashes in: it goes live only after its worker starts and reviews are readied; on SIGTERM it closes ingress and the ready file, stops its timers, settles what is in flight, hands back its actions, posts that it is stopping, then closes Discord and the database. A crash before the incident reporter exists exits at once with status 1; a later one closes ingress, stops taking actions, tries one crash post for up to 3 s, then exits with status 1 (`src/process-lifecycle.ts`).

**Housekeeping**:
The timers an instance runs once it is live: the daily prune of old actions and the daily summary, and the hourly reload of the division list. Each posts one warning when it fails 3 times in a row (`src/housekeeping.ts`).

**Daily summary**:
One error-channel post a day listing work that waits on a person: drafts never started, events past their planned length, reviews not submitted, name requests and actions left waiting, and the count of failed or partial actions. Nothing is posted when nothing waits. Each action left waiting gets a **Cancel** button.

**Incident buttons**:
The buttons under an incident about an action: **Retry** when it failed and a retry can fix it, **Show** always, and **Cancel** on the daily summary. Each does what its `/staff actions` command does, for staff only. After a Retry press the post says who retried it and the button is greyed out.

**Step**:
A named stage of an action whose completion is recorded. Mode `retry` may run again; mode `once` is never repeated blindly.

**Item**:
One member's share of a bulk action (or one batch of members, for a confirm), with its own status (`PENDING`, `STARTED`, `DONE`, `WARNED`, `FAILED`, `SKIPPED`) and note. `WARNED` is a deliberate outcome that is not retried, such as an award whose member has left.

**Bulk action**:
One action that plans changes for many members and applies them item by item.

**Report**:
The specific, final account of what an action did, delivered to the caller and stored on the action. When a button's presser was sent a private queued or waiting note, the report edits that note.

**Outcome**:
What an ended action means, decided from its status, its cause and its steps: whether it was a refusal, whether a retry can fix it, whether it needs attention, whether the error channel hears of it, and the words for its cause. One table per cause in `src/actions/outcome.ts`; every reply, report, incident and `/staff actions show` asks it.

**Remedy**:
The way to repair one "not done" line of a report, given by the step: what to fix and what to run after. Stored with a failed or unknown step and printed after its reason; a step that gives none gets a default by the Discord error, such as "Nothing more to do." for closed DMs (ADR 0018).

**Setup check**:
The check the bot runs once after it starts: each channel setting points at a channel it can use for its purpose, it can assign every badge and division role, and every configured badge emoji is one it can use and is not animated. Its findings are logged and posted as one error-channel incident; it never stops startup (D470).

**Retry (of an action)**:
Starting a `FAILED` action again with `/staff actions retry`: it keeps every finished step and continues where it stopped. Not the same as a step's automatic retries inside one run (ADR 0018, proposed).

**Ingress**:
The single entry point for interactions and gateway events. It authorises, acknowledges and records.

**Route**:
The definition of one command, button, modal or autocomplete: its kind (`read`, `ui`, `action`, or `choose` for a command whose options pick a read or one of its actions), who may use it and what runs.

**Port**:
The interface the bot uses to talk to Discord. The live adapter and FakeDiscord both implement it.

**Message parts**:
The generic pieces of a message payload, shared by every feature in `src/discord/message-parts.ts`: the embed colour, a button row, an inline field, a page button, clipping text to a limit with a marker, an autocomplete choice name, the message length limit, a plural count and the "Preview only" note. A feature's own wording stays in its `view.ts`.

**Control**:
One family of button or modal custom IDs, defined once with `control(route, args)`, usually in a feature's `controls.ts`: the view builds the ID with `id`, and the handler reads it back with `read`, which refuses an ID it cannot parse as out of date, or validates it with `args` in an action's input.

**FakeDiscord**:
The small in-memory implementation of the port used by tests. It returns data the test supplied and records every call. It does not simulate Discord.

**Outbound queue**:
The prioritised queue all Discord side effects pass through. `interactive` work goes before `background` work.

**Dev guild**:
The Arbiter development Discord server. `/dev` commands exist only there.
