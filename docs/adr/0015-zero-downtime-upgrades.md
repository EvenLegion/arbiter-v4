# 0015: Upgrade by overlap: start the new instance, then stop the old

Status: accepted 2026-12-08.

## Context

The owner (Spacesai1or) wants to upgrade the bot while it is in use, including during an active event. Two instances with the same token both receive every gateway event and interaction, so each piece of work must be handled exactly once. Options considered:

- **An HTTP interactions endpoint** behind a proxy, with a gateway connection only for voice and member events. Needs a public HTTPS endpoint, a proxy and a second code path for interactions.
- **A leader lease** in Postgres with a handoff. Needs a heartbeat (statements all day, on a database billed per statement) or a session lock (not safe through a pooler), plus a handoff protocol.
- **Overlap with no leader.** Make every piece of work safe to be attempted by two instances, then deploy by starting the new one and stopping the old.

## Decision

Overlap with no leader. It needs no new infrastructure, because the designs in ADRs 0001, 0007 and 0008 already make each kind of work safe when two instances try it:

| Work                         | Why exactly one instance does it                                                                                                                                                                                   |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Interactions                 | Discord accepts one acknowledgement per interaction. Ingress acknowledges before it records, so only the instance whose acknowledgement succeeded records the action. The other gets `already_acknowledged` and drops it. |
| Reads, autocomplete, modals  | Both answer; Discord keeps the first.                                                                                                                                                                              |
| Member joined                | Recorded with `dedupeKey = join:<userId>:<joinedAt>`; the second insert is a no-op.                                                                                                                                 |
| Member roles changed         | May be recorded twice. Reconciliation reads current state and converges, so the second run changes nothing.                                                                                                         |
| Actions in the queue         | Claimed by compare-and-set with a lease and `workerId` fencing. Steps are idempotent; `once` effects are recorded before they are sent.                                                                              |
| Attendance ticks             | The tick statement's guard on `trackingLastTickAt` lets one tick per interval through, whichever instance sends it. An active event loses no observed time.                                                          |
| One bulk run per kind        | `singletonKey` is enforced by the database.                                                                                                                                                                         |

### Where each row is proved

| Work                        | Test                                                                                                                                                                                                                                                                                                                                                         |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Interactions                | The upgrade drill on the [smoke checklist](../plan/dev-guild-smoke-test.md), the only check of one acknowledgement per interaction. `src/discord/router.test.ts`: "acknowledges an action route before recording it", "records nothing when the acknowledgement fails". `src/actions/worker.db.test.ts`: "recording the same interaction twice stores one action". |
| Reads, autocomplete, modals | The upgrade drill. `src/discord/router.test.ts`: "answers an unknown custom ID after 1.5 s".                                                                                                                                                                                                                                                                 |
| Member joined               | `src/overlap.db.test.ts`: "a member join recorded by both instances stores one action and sends one welcome".                                                                                                                                                                                                                                                 |
| Member roles changed        | `src/features/divisions/reconcile.db.test.ts`: "a reconcile is one transaction of multi-row statements, and a second changes nothing".                                                                                                                                                                                                                         |
| Actions in the queue        | `src/actions/worker.db.test.ts`: "two claimers on one database never claim the same action", "an expired lease is reclaimed with attempts + 1, fencing out the earlier run, and an unknown kind is never claimed". `src/actions/items.db.test.ts`: "a crash mid-run resumes without redoing finished items, and pre-marked DMs become WARNED". `src/actions/steps.db.test.ts`: "an interrupted once step becomes unknown, is not repeated, and the report says so". |
| Attendance ticks            | `src/features/events/tick.db.test.ts`: "a second tick in the same interval credits nothing, whichever instance sends it". `src/overlap.db.test.ts`: "with both instances ticking an active event while one starts and the other stops, every interval is credited once", "an event started by the first instance after the second loaded its list is ticked by the second once the first stops, with no interval lost". |
| One bulk run per kind       | `src/actions/items.db.test.ts`: "a second launch with the same singletonKey is refused until the first has ended".                                                                                                                                                                                                                                            |
| The handover on SIGTERM     | `src/actions/worker.db.test.ts`: "stop() returns running actions to QUEUED with no attempt counted". `src/overlap.db.test.ts`: "a bulk action claimed by the first instance is handed back when it stops and finished by the second, each item done once".                                                                                                    |

The tests in `src/overlap.db.test.ts` start two apps with `createTestApp()` on one database, each with its own FakeDiscord and clock where the test needs to tell them apart, and call the tracker's checks and reloads at the periods its timers use (D310). `src/startup-window.db.test.ts` runs those timers on fake time: it proves the startup window's claim and reload periods, and that the window outlasts the overlap `deploy.sh` allows.

### Upgrade sequence (`deploy/deploy.sh`)

1. Pull the new image.
2. Run migrations with the new image. They are expand-only, so the old instance keeps working.
3. Start the new container beside the old one.
4. Wait until the new container is healthy: gateway ready, guild and voice states cached, division cache loaded, ingress on. Time out after 120 s; on timeout remove the new container and fail the deploy.
5. Send SIGTERM to the old container (grace 45 s). It stops ingress, flushes buffers, returns its running actions to `QUEUED` and exits.
6. Register the new version's slash commands, by running `src/register-commands.ts` in the new image (D320). Until this step the guild keeps the old command set, so a deploy that fails at step 4 or 5 leaves the commands the old instance knows. For the few seconds between steps 5 and 6 the new instance serves the old set: a command the release removes is answered "I do not know this command any more…", and a command it adds is not offered yet.
7. The new instance picks up what the old one left. For its first 5 minutes an instance assumes an older one may still be running: it runs the claim query every 5 s (less often while a failed claim is being retried, D490) and reloads the list of active events every 60 s, or every tracking interval if that is shorter (D311). That window is longer than the longest overlap this script allows (120 s to become healthy plus 45 s of grace), so actions handed back at the last moment and events the old instance started during the overlap are always found. Progress keeps appearing in the same reply, because the reply token is stored on the action.

Both instances are fully active for a second or two between steps 4 and 5. That is safe by the table above.

### Rules this places on the code

- Ingress never records an action whose acknowledgement failed.
- An instance answers an unknown command or custom ID ("I do not know this command any more…", "This button is out of date…") only after waiting 1.5 s, so a newer instance that knows the route can answer first.
- A worker claims only kinds it knows, and action inputs stay backward compatible ([ADR 0001](0001-durable-actions.md)). After a rollback, an action of a kind only the newer version knows waits until that version returns; if it was recorded more than a day earlier and has done nothing, it is then dropped as `CANCELLED` (STE-2046).
- The tracker reloads the list of active events at startup, every 60 s (or every tracking interval, if shorter) for the first 5 minutes, after any event action it runs and after each of that action's commits (D242), and on the 15-minute fallback. The startup window must stay longer than the overlap `deploy.sh` allows; change the two together. `src/startup-window.db.test.ts` reads `deploy.sh` and fails when they drift apart.
- Migrations are expand-only ([ADR 0005](0005-schema-adoption.md)); CI checks them.
- Nothing may rely on a single process for correctness ([ADR 0008](0008-postgres-locks.md)).
- The health check is a file the bot writes when ingress turns on and removes when it turns off.

### What this does not cover

- A crash is not an upgrade. The supervisor restarts the container; for those seconds interactions fail in Discord, and ticks that fall in the gap are not credited (`trackedSeconds` shows it). Recovery resumes queued and in-flight actions.
- The first production start of v4 replaces v3 and is done between events (slice 8).

### Accepted during the overlap

These can happen only while two instances run, or because the overlap did not end as planned. None changes stored data wrongly, and none is fixed here:

- A requeue's interim reply edit is not fenced (D270). If the other instance picks up the action and ends it before that edit lands, the interim text can replace the report in the reply. The report is still stored and shown by `/staff actions show`.
- Each instance ranks its claim by the interactive kinds it knows (D230). A kind the release adds or reprioritises is ranked by each version's own rule, and a kind only the new version knows waits for it, so a command may wait behind background work for those seconds. Nothing runs twice or is lost.
- If the old slot fails to stop (`deploy.sh` reports it and exits), the overlap has no end. After its first 5 minutes the new instance reloads active events only every 15 minutes, so an event the old instance starts after that is ticked only by the old one, and if the old one then dies, up to 15 minutes of ticks are lost. The deploy job then fails, so GitHub notifies the owner, and its summary leads with the command that stops the old slot (`deploy/failure-summary.sh`, D322); the next deploy refuses to run until one slot is stopped.
- The outbound queue's caps, background pacing and 429 pause ([ADR 0003](0003-outbound-queue-and-rate-limits.md)) are per process, so during the overlap the two instances together may send up to twice the rate. That is acceptable for seconds: discord.js in each process still waits out every 429 Discord returns, and Discord stays the authority on limits.

## Consequences

- No leader, no proxy. While actions run, each worker renews their leases with one statement every 20 s (D370); idle, there are no extra statements beyond the polls.
- The rows of the table that Postgres decides (claims, ticks, dedupe keys, the handover on SIGTERM) are database tests with two instances on one database (AV4-82). The row Discord decides, one acknowledgement per interaction, is checked by the smoke test's upgrade drill.
- During the overlap an interaction may be handled by either version. A release that changes what a route means must keep both meanings valid for those seconds.
