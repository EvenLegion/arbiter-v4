# 0003: One outbound queue for Discord side effects

Status: accepted 2026-12-08.

## Context

In v3 each bulk job paces itself with its own one-second sleep, counts other jobs' 429s as its own, and competes with interactive replies. discord.js already queues requests per route bucket and waits out 429s, but it has no priorities: once 100 role changes are handed to it, an interactive role change waits behind all of them.

## Decision

Every outbound REST call made through the port passes through one `OutboundQueue` in front of discord.js REST. discord.js stays the authority on buckets, the global limit and `retry_after`. The queue adds what it lacks:

| Rule                 | Value                                                                                                                                                              |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Priority classes     | `interactive` (the default) and `background` (bulk actions and gateway-event actions). `interactive` always dequeues first.                                         |
| Concurrency          | At most 8 calls in flight; at most 2 of them `background`.                                                                                                         |
| Background pacing    | At most 4 `background` calls start per second.                                                                                                                     |
| Backlog              | Waiting calls are held in our queue, never in discord.js, so priority still applies to them.                                                                       |
| Short rate limits    | A wait of 5 s or less is slept through by discord.js.                                                                                                              |
| Long rate limits     | A wait over 5 s fails fast as `rate_limited` with `retryAfterMs` (`rejectOnRateLimit`). The step is rescheduled for that time and no attempt is counted.            |
| Pause on 429         | A `rate_limited` result on a `background` call pauses the `background` class until `retryAfterMs` passes. `interactive` keeps going. While a pause has more than 5 s left, `background` calls fail fast as `rate_limited` with the time left.                                |
| Invalid-request guard | More than 300 responses with status 401, 403 or 429 in one minute (the live adapter reports each from discord.js's REST `response` event) pauses `background` for 5 minutes and logs an error, well below Discord's 10,000 per 10 minutes ban. |

Not queued:

- Interaction acknowledgements (`deferReply`, `deferUpdate`, `reply`, `showModal`, autocomplete). They go straight out; nothing may delay them.
- Reads served from the gateway cache (members, roles, voice states).

Reply edits (progress and final reports) are `interactive`.

The worker gives `discord.as("background")` to an action whose definition sets `priority: "background"`: every bulk action, by default, and the gateway-event actions `member.joined` and `member.roles-changed`, and `review.ready`, which startup records for reviews v3 ended and for recently ended events whose review message was never posted. Every other action and every direct route uses `interactive`.

The limits are constants in `src/discord/outbound-queue.ts`. Tune them after the smoke test's bulk run.

## Consequences

- A guild-wide sync cannot starve `/staff merits give`: at most 2 background calls are ever ahead of an interactive one.
- Channel renames (Discord allows 2 per 10 minutes per channel) no longer hang a handler; the step is rescheduled.
- The queue is a scheduler over an injected clock, so priority, pausing and rescheduling are unit-tested with fake timers and no Discord.

A DM and a thread in a text channel are one start in the queue but two requests to Discord (opening the DM channel or creating the thread, then posting), so a bulk DM run sends up to twice the background rate. That is still far under Discord's 50 requests a second (STE-2071).
