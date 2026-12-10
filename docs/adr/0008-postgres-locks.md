# 0008: Concurrency is controlled in Postgres

Status: accepted 2026-12-08.

## Context

v3 serialises work with a Redis lock (shared by End and Event Ping), a review lock that exists but is never called, and in-memory flags that a restart clears. v4 has no Redis, may briefly run two instances ([ADR 0015](0015-zero-downtime-upgrades.md)), and its production database may sit behind a pooler.

## Decision

Correctness never depends on there being one process or one worker. Use these tools, in this order of preference:

| Tool                                              | Used for                                                                                                                                              |
| ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Unique key + `ON CONFLICT DO NOTHING`             | Award retry keys, `Action.dedupeKey`, `Action.singletonKey` (one bulk run of a kind), `ActionItem` rows.                                                |
| Compare-and-set (`UPDATE … WHERE state = …`)      | Action status transitions, the attendance tick guard, event state transitions, name-change review (`WHERE status = 'PENDING'`), `eventPingSentAt IS NULL`. |
| Row lock on the `Event` row                       | Everything that reads then writes one event. End, finalize and the ping claim are compare-and-set `UPDATE`s, which hold the row lock until commit; setting a review decision takes `SELECT … FOR UPDATE` and checks the state. Finalize and decision edits therefore never interleave. |
| Transaction-scoped advisory lock                  | Voice channel reservation: `pg_advisory_xact_lock` on the channel ID, then check, then insert. Also the migrate runner.                                 |
| In-process keyed mutex                            | None in use. Allowed only to avoid wasted Discord calls (two badge syncs for one member in the same process). Never for correctness.                                         |

Rules:

- No session-level advisory locks, no `LISTEN/NOTIFY`, no session state. Everything must work through a transaction pooler.
- Keep transactions short: no Discord call inside a transaction.
- A review decision button carries its target (`MERIT` or `NO_MERIT`); it sets, it does not flip. A double click or two reviewers therefore converge.
- Setting a decision checks the event state under the row lock; after finalization it changes nothing and reports that the review is closed.
- The event ping is claimed on the event before anything is sent. One conditional `UPDATE` sets `eventPingSentAt` where the event is `ACTIVE` and `eventPingSentAt IS NULL`. Only then is the message sent, as a `once` step with a deterministic nonce. The claim belongs to the event, not to the action, so a second button press or a second action finds it and reports "already sent". If the send's outcome is unknown, the bot reads one page of the ping channel after the claim time and looks for its own ping for that event: found, the ping counts as sent; missing, the claim is released and Event Ping works again. The nonce makes a press again within Discord's nonce window return the original message; outside it a ping that landed late can be sent twice, a small risk the owner accepted over a missed ping (D302). A send that Discord definitely refused also releases the claim. Both releases are compare-and-set on the claimed time.

## Consequences

- No lock service to run, and no lock that a restart forgets.
- Handwritten SQL stays in the few statements [ADR 0005](0005-schema-adoption.md) names, among them the advisory lock call here and the tick statement in [ADR 0007](0007-attendance-without-redis.md).
