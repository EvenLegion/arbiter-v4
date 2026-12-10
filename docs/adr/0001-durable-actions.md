# 0001: Every state change is a durable action

Status: accepted 2026-12-08. This is the central design; read it first.

## Context

v3 does its work inside the interaction handler. A crash, a slow Discord call or a thrown error leaves work half done, and the caller sees a generic failure or nothing ([v3 deficiencies](../research/v3-deficiencies.md)). The owner (Spacesai1or) asked for replies as soon as possible, every received action processed and retried when that is safe, a proper error otherwise, and bulk work (merits and medals for 100 members) handled gracefully. Production Postgres bills per SQL statement, so the design must batch.

## Decision

### Ingress

Every inbound interaction and gateway event goes through one function, `ingress`, which looks up its route. A route has one of four kinds:

| Kind     | Used for                                                           | Handling                                                                                |
| -------- | ------------------------------------------------------------------ | --------------------------------------------------------------------------------------- |
| `read`   | commands that only read (`/rank`, `/merits`), autocomplete, paging | Run directly. A thrown error becomes a specific ephemeral reply.                        |
| `ui`     | opening a modal, showing a preview with a Confirm button           | Run directly, same error rule. Changes nothing durable.                                 |
| `action` | everything that changes Postgres or Discord                        | Authorise, acknowledge, record an Action row, wake the worker. The handler runs there. |
| `choose` | a command whose options pick a read or an action (`/staff rank sync`) | Runs as `read`, or as `action` with the action its options pick ([ADR 0004](0004-direct-routing-no-framework.md)). |

For an `action` route, in this order:

1. **Authorise** from the interaction payload and the in-memory division cache (no I/O). A refusal replies at once.
2. **Acknowledge**: `deferReply` (commands, modal submits) or `deferUpdate` (buttons). Nothing slower than step 1 runs before this.
3. **Record**: insert one `Action` row holding the validated input, the actor, the interaction ID as `dedupeKey` and the reply token. If the insert fails, edit the reply: "Not recorded, nothing was changed. Try again."
4. **Run**: the worker executes the action's handler.

Gateway events that change state (member joined, member roles changed) skip step 2 and are recorded the same way.

If acknowledging fails, nothing is recorded. Either the interaction expired (Discord has already shown the caller a failure and they will retry), or another bot instance acknowledged it first. Discord accepts exactly one acknowledgement per interaction, so during an upgrade, when two instances are connected, exactly one of them records each action ([ADR 0015](0015-zero-downtime-upgrades.md)).

The guarantee starts at step 3. A crash between 2 and 3 loses the interaction (Discord does not redeliver); that window is one insert wide.

There are no exceptions for "small" writes. Review decision buttons and the division selector are actions too. The Action table is therefore also the audit log of who did what.

### State machine

```
            ┌────────── retry (attempts < max) ──────────┐
            ▼                                            │
(new) ─► QUEUED ─► RUNNING ─► SUCCEEDED                  │
   └───────────────► │ ├────► PARTIAL                    │
                     │ ├────► FAILED                     │
                     │ └──────────────────────────────────┘
QUEUED / RUNNING ─► CANCELLED
```

| From               | To          | Moved by                                                                                    |
| ------------------ | ----------- | ------------------------------------------------------------------------------------------- |
| (new)              | `RUNNING`   | ingress, when the worker has a free slot (saves the claim statement)                         |
| (new)              | `QUEUED`    | ingress, otherwise                                                                          |
| `QUEUED`           | `RUNNING`   | worker claim (`runAt <= now`); claims every free slot in one statement                       |
| `RUNNING`          | `SUCCEEDED` | worker: every step and item done                                                            |
| `RUNNING`          | `PARTIAL`   | worker: the required work is done, and some optional step or some items failed               |
| `RUNNING`          | `FAILED`    | worker: a required step failed for good, or `attempts` reached `maxAttempts`                 |
| `RUNNING`          | `QUEUED`    | worker: retryable error (sets `runAt`), graceful shutdown, or recovery of an expired lease   |
| `FAILED`           | `QUEUED`    | a staff member's retry (ADR 0018, D510): an action that failed for a reason other than a refusal, keeping its finished steps |
| `QUEUED`/`RUNNING` | `CANCELLED` | `/staff actions cancel` sets `cancelRequestedAt`; the worker ends the action at its next step or item boundary after a write returns the request, or when it next claims a queued one |

`SUCCEEDED`, `PARTIAL` and `CANCELLED` are terminal. `FAILED` is too, except for a staff member's retry. Transitions live in one pure table (`src/actions/machine.ts`) and one store function that applies them with compare-and-set (`WHERE id = ? AND status = ?`), so an illegal or raced transition changes no row.

### Steps: what is retried and what stops

A handler does its work in named steps. A step that finished is skipped when the action runs again.

```ts
export const giveMerit = defineAction({
  kind: "merit.give",
  input: z.object({ memberId: z.string(), typeCode: z.string(), reason: z.string().optional() }),
  async run(ctx, input) {
    const award = await ctx.commit("save", (tx) => saveAwards(tx, [{ ...input, retryKey: `manual:${ctx.action.id}` }]));
    await ctx.step("badge", () => syncBadge(ctx, input.memberId), { required: false });
    await ctx.step("dm", () => dmAward(ctx, award), { mode: "once", required: false });
  },
});
```

| Step mode         | Use for                                                                                                                                              | After an error or crash                                                                                                                                             |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `retry` (default) | Database writes keyed by an operation ID. Discord calls that set a state: add or remove a role, set a nickname, edit a known message, rename a channel. | Run again. Applying it twice gives the same result.                                                                                                                 |
| `once`            | Discord calls a human would notice twice: DMs, the event ping, any new message or thread.                                                              | Marked `started` before the call. If the outcome is unknown, it is not repeated: the step becomes `unknown` and the report says "may not have been delivered". |

**The durable write is a commit step.** `ctx.commit(name, (tx) => …)` runs the write in one transaction and records the step as done, with its result, on the `Action` row in that same transaction. The two cannot come apart: after a crash the action either has not committed or resumes at the next step with the stored result. This matters for every write guarded by a state check (finalize an event, end it, review a name change). Run a second time, such a write would find the state already changed and refuse, and the roles, DMs and message edits that follow would never happen. Because the step record names the action that made the change, the owner resumes and any other action is refused.

Creating a thread or message that later steps need (the event thread, the review message) is a `retry` step that checks first: it looks for the stored ID, then for the artifact in Discord, and creates only if neither exists. Every message send carries a deterministic nonce (`<actionId>:<step>`) with `enforce_nonce`.

Errors are classified once, in `src/actions/errors.ts`:

| Error                                                                                   | Meaning                                         | Result                                                                                         |
| --------------------------------------------------------------------------------------- | ----------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `UserError(message, next?)`                                                             | the request cannot be done ("Event is not active") | `FAILED` at once with the message, then the way forward when given. Not logged as an error.   |
| Discord permanent (Missing Permissions, Unknown Member, cannot DM, invalid form)        | retrying will not help                          | the step fails. A required step fails the action; an optional one makes it `PARTIAL`.          |
| Discord or database transient (429 beyond the short wait, 5xx, timeout, connection lost), or `RetryLater(message)` | safe to try later                               | `attempts += 1`, back to `QUEUED` with backoff 5 s, 30 s, 2 min, 10 min. A 429 uses its own `retry_after` and does not count as an attempt; an action still rate-limited an hour after it started fails. On the last attempt, an optional `retry` step that still fails this way is recorded with an unknown outcome ("may or may not have been done", since it may have changed Discord before it failed) and the run goes on, so the action ends `PARTIAL` instead of `FAILED`, unless a later required step fails. For a 429 the last chance is the hour: an optional `retry` step still rate-limited after it is skipped the same way. |
| anything else                                                                           | a bug                                           | treated as transient (steps are idempotent), logged with the stack. After the last attempt the report says "**Failed.** I hit a bug, so I stopped." and ends with the reference line. On the last attempt an optional `retry` step that hits a bug is skipped like a transient failure; the error is logged at error level and the report line names it ("it hit a bug (message), so I skipped it."). |

`maxAttempts` is 5. `attempts` counts failures, not claims.

### Bulk actions

A bulk action (finalising an event, a medal for every attendee, a guild-wide sync) is **one** action. It plans first, then fans out:

```ts
const plan = await ctx.step("plan", () => planBadgeChanges(ctx.db, ctx.discord));   // only members who need a change
await ctx.forEachItem(plan, async (item) => applyBadge(ctx, item));                 // one ActionItem per member
```

- Each member is one `ActionItem` row with a status (`PENDING`, `STARTED`, `DONE`, `WARNED`, `FAILED`, `SKIPPED`) and a note. Members who already match the plan get no item and cost nothing. An item whose work throws `ItemWarning(note)` ends `WARNED` with that note and is not retried (a member who left after their award was saved); a `WARNED` item neither counts toward nor breaks the five identical failures.
- Items are independent: one member's failure never stops the rest. A transient failure is retried in a later pass.
- If the first 5 items fail with the same permanent error, the fan-out stops and reports that error instead of failing 100 times.
- A preflight step checks what can be checked up front (the bot can manage the role, the channel exists).
- `singletonKey` (unique among `QUEUED` and `RUNNING` actions) stops a second copy of the same bulk run; the second caller is told who started the first and when.
- The worker runs up to 4 actions at once and at most 1 bulk action, so a bulk run never blocks interactive ones. Their Discord calls are ordered by [ADR 0003](0003-outbound-queue-and-rate-limits.md).
- The claim takes interactive-priority kinds before background-priority ones (member events, bulk runs), then `runAt` order, in the same one statement, so a command never waits behind queued role events. Background actions run whenever no interactive one is waiting.

### Statement budget

Statement count is a design goal. Rules:

- Bookkeeping for a simple action is 2 statements: the insert (already `RUNNING`) and the final update. Named steps live in the `Action.steps` JSON column and are written with those two statements. A commit step adds one write inside its transaction, and a `once` step adds one before its call.
- A bulk action's statements grow with its duration, not its member count. Items are inserted in one multi-row statement. Results are buffered in memory and flushed every 15 s or 50 results as one multi-row upsert plus one `Action` update (progress, lease, fencing check). `once` effects are pre-marked 25 members at a time.
- A worker adds one lease renewal every 20 s while any of its actions runs, one claim after each action ends, and, after its first five minutes, one read of the next due time per poll or timed claim (D370, D372).
- Domain writes are multi-row too: 100 awards are one `INSERT … ON CONFLICT (retryKey) DO NOTHING`.
- The worker does not poll. Ingress wakes it; delayed retries use an in-memory timer; a fallback query runs every 15 minutes, and every 5 s for the first 5 minutes after startup (to pick up work an older instance handed back; the window outlasts the longest upgrade overlap, [ADR 0015](0015-zero-downtime-upgrades.md)). A failed claim is tried again after 5 s, 30 s, then every 2 minutes, and holds back these automatic wakes meanwhile (D490).
- A crash loses at most one unflushed buffer. Those members are checked again, which is harmless for `retry` effects; pre-marked `once` items become `WARNED`, noted "may not have been delivered".

Rough count for finalising an event with 100 attendees, then giving all of them a medal:

| Work                                                                                   | Statements |
| -------------------------------------------------------------------------------------- | ---------- |
| Finalize: record action                                                                | 1          |
| Finalize: one transaction (lock event, read decisions, insert 101 awards, update event) | 6          |
| Finalize: read totals for badge plan, insert items                                     | 2          |
| Finalize: about 2.5 minutes of role changes and DMs (10 flushes × 2, 5 pre-marks)      | 25         |
| Finalize: finish                                                                       | 1          |
| Medals: record, read recipients, insert items                                          | 3          |
| Medals: about 2 minutes of role changes and DMs (8 flushes × 2, 4 pre-marks)           | 20         |
| Medals: finish                                                                         | 1          |
| **Total**                                                                              | **≈ 60**   |

A per-member design costs several statements per member, 600 or more for the same work. The engine's bulk test and the finalization test assert an upper bound with the statement counter from [ADR 0010](0010-testing.md).

### Reporting

- Each step and item has a human label, so the report is built from recorded outcomes: "Award saved: +2 to @X. Badge role not updated: Missing Permissions (fix the role order, then run `/staff rank sync`). DM not delivered: member has DMs closed."
- While a bulk action runs, the caller's reply is edited about every 15 s when progress changed, and at once on finish. A bulk action started from a button shows the same in an ephemeral follow-up to the presser. An action requeued for more than 5 s (a rate limit, a retry) edits the same reply with the steps already done and when the rest will run; a simple button gets the same as a private note, which the instance that sent it keeps editing (D530). An action still queued after 5 s says what it waits behind, in the reply or, for a button, a private note (STE-2109). Nothing is posted to a channel.
- Delivery of the final report: edit the reply; if the token expired (15 minutes) or the edit fails, DM the caller; in every case store it on the Action. One minute before expiry the reply is edited to say where the result will arrive. A button acknowledged with `deferUpdate` has no reply to edit, so its report goes as an ephemeral follow-up when the action does not succeed, and also on success when the action declares `reportsSuccess` (the division selector, whose member needs to hear what changed) or when this instance sent the presser a queued or waiting note, which the success then edits so the note never stays on "The rest will run".
- `/staff actions` lists recent actions with status and progress, shows one action's report and items, and cancels one. Failed actions with no caller (gateway events) appear there and in the error log.

### Recovery and no silent drops

- The claim query also takes `RUNNING` actions whose lease expired, with `attempts + 1`. An action that crashed the process `maxAttempts` times ends `FAILED` with that reason.
- A running action's 60 s lease is extended by each write it makes and, while it runs, by its worker every 20 s in one statement for all its running actions (STE-2035). A worker never claims an action it is still running. Writes check `workerId`; an instance that lost its lease stops that action.
- A worker claims only the action kinds it knows. An action's input stays backward compatible (new fields optional); a breaking change gets a new kind name. Old and new versions can then share the queue during an upgrade.
- On SIGTERM the bot stops ingress, flushes buffers, returns running actions to `QUEUED` (no attempt counted) and exits.
- `unhandledRejection` and `uncaughtException` log and exit. The supervisor restarts the bot and recovery resumes the work.
- Lint forbids floating promises and empty catch blocks. A catch must rethrow, classify, or record a step failure.

### Tables

`Action`: `id` bigserial (shown as `A-<id>`), `kind`, `status`, `payload` jsonb, `steps` jsonb, `actorDiscordUserId`, `source` (`command`, `button`, `modal`, `event`, `system`), `dedupeKey` unique, `singletonKey` (partial unique where status is `QUEUED` or `RUNNING`), `attempts`, `maxAttempts`, `runAt`, `leaseUntil`, `workerId`, `cancelRequestedAt`, `progress` jsonb, `report` jsonb, `lastError`, `replyToken`, `replyExpiresAt`, `reportDeliveredVia`, `createdAt`, `startedAt`, `finishedAt`, `updatedAt`.

`ActionItem`: primary key (`actionId`, `key`), `status`, `note`, `result` jsonb, `attempts`, `updatedAt`. Cascades from `Action`.

The reply token is cleared when the action ends. Terminal actions are deleted after 90 days.

## Consequences

- One place owns retries, progress, reporting and recovery. A feature writes a handler and its steps.
- A command's first visible response is the acknowledgement; the result follows a moment later through the worker.
- Attendance ticks are not actions. A missed tick must not be replayed ([ADR 0007](0007-attendance-without-redis.md)).
