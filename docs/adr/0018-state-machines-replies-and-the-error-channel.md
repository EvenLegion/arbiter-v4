# 0018: State machines, replies and the error channel

Status: proposed 2026-12-08. Changes from v3 are in [ADR 0017](0017-changes-from-v3.md). Drafted while the owner (Spacesai1or) was away; they answered the four open choices on 2026-12-10 (D710, D711).

## Context

The owner (Spacesai1or) asked on 2026-12-08:

> "Also I want to make sure everything Arbiter does is a complete state machine where it makes sense. Nothing should lead to a dead end, any errors should allow retry or have handling, replies back to the user on discord are always helpful and shed light on what's going on. I shouldn't have to dig through Arbiter logs to figure out what's going on, whether that's a cmd a status update or figuring out why something didn't work. We will have a channel for Arbiter to post errors to so prepare that work while I'm gone"

A review of every command, button, modal, action kind and background job at `74d3c04` found the engine of [ADR 0001](0001-durable-actions.md) sound: actions, steps, items and events each have one transition table and compare-and-set writes. The gaps were at its edges:

- `FAILED` was final. Where an action's first step is a guarded save (End Event, Approve, Finalize), the command could not be repeated either, so the remaining steps were lost.
- An action with no caller (a member joining, a role change, a system job) reported only to the log. So did the attendance tracker, the outbound queue, the gateway and the process itself.
- A reply said what failed but rarely what to do. Most failures carried no reference, an unexpected error in a read command carried one nobody could look up, and a partly done action began with its success text.
- A queued action, and a button's action that was waiting to retry, showed nothing.

Options considered for reporting problems:

- **A table of incidents** in Postgres with a worker that posts them. Durable, and it dedupes across instances, but it costs statements for every problem on a database billed per statement, and a database outage is one of the problems to report.
- **An action per incident.** Reuses the engine, at two or more statements each; a failing incident action would itself be an incident.
- **A log shipper** outside the bot that forwards error lines. No code in the bot, but it cannot add buttons, cannot know which instance owns a problem, and forwards raw log text, which [ADR 0009](0009-config.md) and the log rules keep out of Discord.
- **In-memory, best-effort posts** through the Discord port. No statements; lost in a crash.

Options considered for getting a failed action moving:

- **A new action that repeats the command.** Refused by the guards that make commands safe to repeat ("no longer in Active state").
- **A repair command per flow.** Needed anyway for messages that drift, but there are more than thirty kinds.
- **Start the same action again.** Its steps are recorded, so it continues where it stopped, which is the path every handler is already tested for after a crash.

## Decision

### 1. Every flow is a state machine with a way out of each state

Each flow has named states, and for every state that is not an end state the documentation names what moves it on: a person, a timer or a retry. The inventory is [docs/plan/flows.md](../plan/flows.md), the review checklist for new flows:

- A new action kind lists its steps, which are required, and what the caller sees in each outcome.
- A new state that waits for a person appears in the daily digest when it has waited too long.
- A new failure that only a log line reports is a review finding. Either the caller is told, or the error channel is.

### 2. A failed action can be started again

`/staff actions retry action:<n>` and the Retry button on an error-channel post move an action from `FAILED` to `QUEUED`. Any staff member may use them, as for `/staff actions cancel` (Q858).

- Allowed when the action is `FAILED`, its stored cause is one a retry can fix (not a refusal or a give-up), and it did not stop at a `once` step whose outcome is unknown.
- Kept: every `done` step and its result; every `once` step that is `started` or `unknown`, so nothing is sent twice; every `DONE` and `WARNED` item.
- Cleared: `failed` steps of either mode (Discord refused them, so nothing happened); `unknown` retry steps; `FAILED` and `SKIPPED` items (back to `PENDING`), together with the record of their fan-out, so the fan-out runs again over what is left.
- Reset: attempts, the start time, the run time and the cancel request.
- The change is a compare-and-set on `status = 'FAILED'`. A held `singletonKey` refuses it and names the holder.
- The staff member is told what was kept. The original caller gets the final report by direct message, and the error channel gets the outcome.

`FAILED → QUEUED` is the only new transition, and only this command makes it. `SUCCEEDED`, `PARTIAL` and `CANCELLED` stay final.

A `PARTIAL` action is not retried. Its handler ran to the end around the failed optional steps, which is not a state the handlers are tested in. Each of its "not done" lines names a repair instead (section 3).

### 3. The reply standard

Every message about something Arbiter was asked to do:

1. Says what happened and to what, the state now, and what happens next or what the reader can do. "Nothing more to do." when that is the case.
2. Starts with its outcome: the headline for a success, "Partly done.", "Failed.", "Cancelled.", or the refusal itself.
3. Carries the action's reference (`A-n`) whenever it is not a plain success, in one closing line that also names `/staff actions show action:n`.
4. Names the cause in plain words. It never says only that something went wrong.
5. Says "try again" only when trying again can work. Otherwise it names the fix, the retry command, or that staff have been told.
6. Lists what is done and what is not, line by line, and gives each "not done" line its repair.
7. For long work, reports four moments: acknowledged; queued, with the reason, after 5 s; progress or the wait before a retry; the final outcome.
8. Uses the words on the screen and in the glossary. No SQL, stack traces, tokens or raw error text.

Where messages go:

| Caller                    | While running                                  | Final outcome                                                          |
| ------------------------- | ---------------------------------------------- | ---------------------------------------------------------------------- |
| Command or modal          | edit of the original reply                     | edit of the original reply                                             |
| Simple button             | private follow-up, only when queued or waiting | the button's message changes; a private follow-up unless a plain success |
| Bulk button               | private follow-up, edited                      | the same follow-up                                                     |
| Reply expired             | none                                           | direct message                                                         |
| Nobody (gateway, system)  | none                                           | the error channel, unless a success                                    |
| Nobody could be reached   |                                                | the error channel                                                      |

The standard is enforced in three places rather than by review:

- The stored report records its outcome, its cause and its reference, and `renderReport` adds the opening words and the reference line. Every action's reply already passes through it.
- A step may carry a `remedy`, stored on a `failed` or `unknown` step record and printed after the reason.
- `UserError` takes the refusal and the way forward as two arguments, so the compiler asks every author for both.

This changes D134 and D270: a simple button now gets a private note while its action is queued or waiting to retry. The owner kept it (Q859).

### 4. The error channel

Arbiter posts problems to one staff channel, named by `ERROR_CHANNEL_ID`. A post is an **incident**. With the variable unset the feature is inert.

**What is posted:**

- an action that ended `FAILED` for any reason but a refusal;
- an action that ended `PARTIAL`, unless every problem is an expected one, the caller was told and it is not a bulk run;
- a bulk run with failed or warned items, as one summary;
- a non-success report that reached nobody;
- an unexpected error outside an action, and an action that could not be recorded;
- a member event that could not be recorded;
- lost attendance: a dropped tick, a missing tracked channel;
- background Discord work paused by the guard of [ADR 0003](0003-outbound-queue-and-rate-limits.md);
- repeated failures to claim actions; the gateway down for over a minute;
- one line when an instance is ready and one when it stops; a crash; what the startup self-check finds;
- a daily digest of things that have waited too long for a person.

Refusals are answers, not problems, and are not posted, except a setup problem: a refusal only the bot's owner can fix, such as a missing merit type or division role. It is posted once per problem under the key `setup:<what>`, in red, naming where it is set, and the reply says whether the owner was told.

**What a post holds:** what failed; who or what triggered it; the action's reference and the command that shows it; the step; the cause in plain words; attempts; what to do; and Retry, Show and Cancel buttons where pressing is safe. It is built from the stored report, never from the raw error. It never holds a reply token, a secret, SQL, statement values or an action's payload. Member mentions and Discord IDs are allowed (Q856).

**Who is pinged:** with `ERROR_PING_ROLE_ID` set, a post about a new problem (an error or a warning) mentions that role, and its `allowed_mentions` allow that role only. A repeats line, an `info` post (the ready and stopping lines, the daily summary, a recovery such as "Connected to Discord again") and anything else never pings. Unset, nothing pings (Q857).

**Incidents are best-effort and live in memory.** Posting one never changes, delays or fails the work it describes, and writes nothing to Postgres. The incident sender is the one place that catches an error and only logs it. The log still records everything, so the channel adds to the log and does not replace it. A crash between an action ending and its post loses the post; the daily digest's count of failed and partly done actions covers that.

**Noise control:**

| Control         | Value                                                                                   |
| --------------- | --------------------------------------------------------------------------------------- |
| Key             | one per incident; actions with no caller share a key per kind, step and reason          |
| Dedupe          | 10 minutes per key; repeats are counted and reported once when the window closes        |
| Rate            | 5 posts a minute                                                                        |
| Backlog         | 50 incidents; beyond that one summary by title                                          |
| Circuit breaker | 3 failed posts in a row suspend posting for 10 minutes, then one post says what was missed |

**Delivery** is through the Discord port and the outbound queue at interactive priority. Background priority is the class the guard pauses, and that pause is one of the incidents.

**With two instances** ([ADR 0015](0015-zero-downtime-upgrades.md)):

| Incident                                  | Why it is posted once                                                                            |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------ |
| An action's outcome                       | posted after the fenced transition that ends the action, by the instance that made it            |
| An interaction's failure                  | an action route fails only on the instance whose acknowledgement Discord accepted; a read route uses the nonce of the next row |
| Process-level (tracker, queue, gateway)   | both instances compute the same nonce from the key and its 5-minute slot; Discord keeps one message |
| Lifecycle: ready, crashed                 | the key names the version, so two versions in a deploy each post, and a crash loop posts one of each per slot |
| Lifecycle: stopping                       | a fresh nonce per instance, since each instance's stop is its own event and carries its own hand-back count |
| The digest                                | a system action with `dedupeKey = digest:<day>`                                                  |
| Buttons on a post                         | ingress: one acknowledgement, one action                                                         |

An instance never posts about work it did not do: not an action it did not end, a kind it does not know, or a queued action it cannot claim. Handing actions back on SIGTERM and losing a lease are not incidents. The digest ignores anything younger than 30 minutes.

### 5. Seeing the bot's state from Discord

- `/staff actions show` lists the steps of an action that has not ended, when it will next be tried and what staff can do.
- `/staff status` shows the version, the gateway, running and queued actions, active events with their last tick, whether background work is paused and whether the error channel is reachable.
- A startup self-check reports unreachable channels and roles the bot cannot manage to the error channel. It stops nothing.

## Rules this places on the code

- A step that can fail in a way a person can repair gives a `remedy`.
- A refusal gives its way forward, or `NOTHING_MORE`.
- Code that catches a failure and continues reports it through the incident reporter. A bare `log.error` for a failure nobody is told about is a review finding.
- An incident is built from a report or a classified error. It never takes an error object, a payload or a token.
- The incident reporter never throws, never awaits a send on the caller's path and never writes to the database. The one exception is `flushNow`, used only on the way out (the stopping and crashed lines): it sends at once and is awaited for at most 3 s, so the line is sent before the process exits, and a failure or a timeout is logged and the exit goes ahead.
- New process-level incidents use a key that both instances compute alike, except the stopping line, which is per instance (see the delivery table).
- The retry transition stays the only way out of `FAILED`, and nothing leaves `SUCCEEDED`, `PARTIAL` or `CANCELLED`.

## Consequences

- Two more columns on `Action` (`retries`, `retriedByDiscordUserId`), added by an expand-only migration.
- One optional environment variable, `ERROR_CHANNEL_ID`, and an optional `ERROR_PING_ROLE_ID`, the role a new problem pings (Q857).
- Staff can restart a failed action that may be retried (any staff member, Q858), as they can already cancel any action.
- A crash can lose an incident. The digest and the log cover it.
- D43 (an unhandled error stops the process) stands, but a failed error reply no longer counts as one, and a crash is posted before the exit when Discord still answers.
- D322 (a failed deploy is reported by its job) stands. The ready and stopping lines add what happened on the server.
- D134 and D270 change as section 3 says.
