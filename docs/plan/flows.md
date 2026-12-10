# Flows

Every command, button, action kind and background job, as the state machine it is ([ADR 0018](../adr/0018-state-machines-replies-and-the-error-channel.md)). For each state that is not an end state, the tables name what moves it on: a person, a timer or a retry.

Use it as the review checklist for a new flow:

- A new action kind gets a row under "Every action kind": its steps, which are required, and what the caller sees in each outcome.
- A new state that waits for a person names who moves it, and appears in the daily digest when it has waited too long.
- A failure that only a log line reports is a review finding: either the caller is told, or the error channel is.

File names point at the code; open them for the current detail. When a change moves a state, update its row in the same pull request.

## The machines everything else is built from

### Interaction ingress (every command, button, modal, autocomplete)

`src/discord/router.ts`

```mermaid
stateDiagram-v2
    [*] --> Routed: route found
    [*] --> Unknown: no route
    [*] --> Refused: another server
    Unknown --> [*]: after 1.5 s "This button is out of date…" or "I do not know this command any more…"
    Routed --> Refused: not allowed / not the dev guild
    Refused --> [*]: ephemeral refusal
    Routed --> Direct: read or ui route
    Direct --> [*]: handler defers, then edits its reply (modal openers and autocomplete answer at once)
    Direct --> Errored: handler throws
    Routed --> Acknowledged: action route, deferReply or deferUpdate
    Routed --> Lost: acknowledgement refused (answered elsewhere or expired)
    Lost --> [*]: dropped, info log
    Acknowledged --> Recorded: Action row inserted
    Acknowledged --> Errored: insert failed
    Recorded --> [*]: the action machine takes over
    Errored --> [*]: error reply (reply, edit or follow-up)
```

| State | Moved by | The user sees |
|---|---|---|
| Unknown | timer (1.5 s, so a newer version can answer first) | a button: "This button is out of date. Run the command again to get a current one." A command: "I do not know this command any more. It may have been removed in an update. Restart Discord to refresh the command list." |
| Refused | nothing; terminal | "Only staff members can perform this action.", "This command can only be used in the Even Legion server." and the like |
| Acknowledged | the router | "Arbiter is thinking…" (command, modal); nothing (button) |
| Lost | the other instance, or Discord's 3 s limit | Discord's own "interaction failed", or the other instance's answer. Logged at info, or at warn when the token expired |
| Errored | nothing; terminal | a `UserError`'s text; Discord's refusal, or for anything else a failure text ("Something went wrong" until STE-2096 names the cause), each with the interaction ID as reference; "Not recorded, nothing was changed. Try again."; or, when the insert may have committed, "I could not confirm this was recorded. Check `/staff actions` before trying again." If the error reply itself fails, it is logged and the interaction ends. |

Terminal: every state ends the interaction. After Errored, the reply gives the way forward by cause: a refusal says its own; Discord or the database being busy or not responding says "Try again in a minute."; an expired interaction and "Not recorded" say to run the command again; a request Discord refused as invalid and a bug give only the reference, since the same command would fail the same way. After "I could not confirm this was recorded", check `/staff actions list` first, because the action may already be running, and a second command is a second action.

### Action

`src/actions/machine.ts`, `store.ts`, `execute.ts`, `worker.ts`

```mermaid
stateDiagram-v2
    [*] --> RUNNING: ingress, a slot is free
    [*] --> QUEUED: ingress, no slot
    QUEUED --> RUNNING: worker claim (runAt due, or lease expired)
    RUNNING --> SUCCEEDED: every step and item done
    RUNNING --> PARTIAL: required work done, something optional failed
    RUNNING --> FAILED: refusal, required step failed, attempts used up
    RUNNING --> QUEUED: retry with backoff, rate limit, shutdown
    QUEUED --> CANCELLED: /staff actions cancel
    RUNNING --> CANCELLED: /staff actions cancel, at the next boundary
    SUCCEEDED --> [*]
    PARTIAL --> [*]
    FAILED --> QUEUED: /staff actions retry (D510, D540), not after a refusal
    FAILED --> [*]
    CANCELLED --> [*]
```

| State | Moved by | The caller sees |
|---|---|---|
| QUEUED (new) | worker claim; fallback poll (5 s for 5 min after start, then 15 min); after a failed claim, a retry at 5 s, 30 s, then every 2 min (D490) | after 5 s, if a caller is waiting: "Queued behind another bulk run (A-9). It starts when that one ends. (A-12)" or "Queued. It starts as soon as a slot is free. (A-12)"; one minute before the reply expires, that the result will arrive by DM (D530) |
| QUEUED (retry) | in-memory timer at `runAt`; fallback poll | commands: "Not finished yet. Done so far: … The rest will run in 2 minutes." when the wait is over 5 s. Simple buttons: the same in a private note, which later waits and the final result edit (D530) |
| RUNNING | the handler | bulk: "Working on it: 40 of 100 handled. (A-12)" every 15 s. Others: nothing until the end |
| SUCCEEDED | terminal | the handler's headline, or "Done." Simple buttons: nothing (the message they sit on changes) |
| PARTIAL | terminal | the headline, then "X: done." / "Y: not done. reason" lines |
| FAILED | terminal | the refusal text, or "Stopped: X did not complete.", or "Discord or the database did not respond, and I stopped retrying. (ref A-12)", or "Unexpected error, ref A-12.", plus the done lines |
| CANCELLED | terminal | "Cancelled with `/staff actions cancel`." |

Retry budget: 5 attempts, backoff 5 s, 30 s, 2 min, 10 min (about 13 minutes). A rate limit waits its own time and uses no attempt, up to one hour.

### Step (inside an action)

`src/actions/steps.ts`

```mermaid
stateDiagram-v2
    [*] --> done: ran
    [*] --> started: once step, marked before the call
    started --> done: Discord answered
    started --> unknown: crash or unclear answer (never sent again)
    [*] --> failed: Discord refused for good
    [*] --> unknown_commit: the save may have happened
    done --> [*]
    failed --> [*]
    unknown --> [*]
```

A `retry` step that throws anything but a permanent refusal or a refusal (`UserError`) is not recorded; the whole action goes back to QUEUED. A `retry` step interrupted when the action runs out of attempts is reported `unknown`. An optional `retry` step that still fails on the last attempt, with a temporary error or a bug, or that is still rate-limited an hour after the action started, is recorded `unknown` and skipped, and the action ends PARTIAL (D670).

| Step state | Line in the report |
|---|---|
| done | "Label: done." (only when the action did not succeed) |
| failed | "Label: not done. I am missing a Discord permission for that." |
| unknown (once) | "Label: may not have been delivered." |
| unknown (commit) | "Label: may have been saved; the database did not confirm it. Check before trying again." |
| unknown (retry) | "Label: may or may not have been done; it did not complete before I stopped retrying." |
| unknown (retry, skipped for a bug) | "Label: may or may not have been done; it hit a bug (message), so I skipped it." |

### Item (one member of a bulk run)

`src/actions/items.ts`

```mermaid
stateDiagram-v2
    [*] --> PENDING
    PENDING --> STARTED: once mode, marked 25 at a time
    STARTED --> PENDING: rate limited, or released unattempted when the run stops
    PENDING --> DONE
    STARTED --> DONE
    STARTED --> WARNED: crash, or unclear answer ("may not have been delivered")
    PENDING --> WARNED: ItemWarning (member left)
    PENDING --> FAILED: permanent refusal, or 5 failed tries
    STARTED --> FAILED: permanent refusal
    PENDING --> PENDING: temporary failure, tried again in a later pass
    PENDING --> SKIPPED: run cancelled, stopped because the first 5 tried failed the same way, or ended early
```

Terminal: DONE, WARNED, FAILED, SKIPPED. The caller sees counts in the progress line and, at the end, "Label: 96 of 100 done, 3 failed, 1 may not have been delivered." with up to 20 problem lines and `problems.csv` beyond that.

### Report delivery

`src/actions/delivery.ts`, `execute.ts`

```mermaid
stateDiagram-v2
    [*] --> Reply: command or modal, token alive
    [*] --> FollowUp: button, token alive (non-success, bulk, or reportsSuccess)
    [*] --> Dm: token expired
    [*] --> Stored: gateway event or system action
    Reply --> Dm: edit refused
    FollowUp --> Dm: follow-up refused
    Dm --> Stored: DM refused
    Reply --> [*]
    FollowUp --> [*]
    Dm --> [*]
    Stored --> [*]: only /staff actions show and the log
```

"Stored" is a dead end: only `/staff actions show` and the log hold the report. ADR 0018 makes the error channel the last target (STE-2103).

## Domain machines

### Event

`src/features/events/policy.ts`; every change is a compare-and-set inside a commit step.

```mermaid
stateDiagram-v2
    [*] --> DRAFT: /event setup
    DRAFT --> ACTIVE: Start Event
    DRAFT --> CANCELLED: Cancel Event, or setup could not make the thread
    ACTIVE --> ENDED_PENDING_REVIEW: End Event
    ENDED_PENDING_REVIEW --> FINALIZED_WITH_MERITS: Submit With Merits
    ENDED_PENDING_REVIEW --> FINALIZED_NO_MERITS: Submit Without Merits
    CANCELLED --> [*]
    FINALIZED_WITH_MERITS --> [*]
    FINALIZED_NO_MERITS --> [*]
```

| State | Moved by | What Discord shows |
|---|---|---|
| DRAFT | an event operator's button. No timer | summary in the thread and the voice channel's chat with **Start Event** and **Cancel Event**; voice channel renamed "Tier \| name" |
| ACTIVE | End button. The tracker ticks every interval. No timer ends it | summary with **End Event** and **Event Ping**; timeline line "started by" |
| ENDED_PENDING_REVIEW, review not ready | `review.ready` at startup (events v3 ended, and events ended in the last 7 days whose review message was never posted), or `/staff event resync` | summary without buttons |
| ENDED_PENDING_REVIEW, ready | an event operator's Submit button. No timer | review message with a decision button per attendee, paging and two Submit buttons; voice channel renamed "Post Event Hangout" |
| FINALIZED_* | terminal | summary and review without action buttons; timeline line; host line; badge roles and promotion DMs |
| CANCELLED | terminal | summary without buttons; timeline line |

Nothing moves an event but a person. A draft nobody starts keeps its voice channel reserved for ever; an event nobody ends is tracked for ever; a review nobody submits waits for ever. None is a failure, and none is reported yet (STE-2112).

### Event Ping (sub-state of an ACTIVE event)

`src/features/events/ping.ts`, `store.ts` (`claimPing`, `releasePing`)

```mermaid
stateDiagram-v2
    [*] --> Unsent
    Unsent --> Claimed: Event Ping pressed (commit sets eventPingSentAt)
    Claimed --> Sent: Discord accepted the announcement
    Claimed --> Unsent: Discord refused it for certain (claim released)
    Claimed --> Unconfirmed: unclear answer or crash
    Sent --> [*]
    Unconfirmed --> Sent: the ping is in the ping channel
    Unconfirmed --> Unsent: the ping is not there (claim released)
    Unconfirmed --> [*]: the check could not run; button stays disabled
```

The presser sees "Event Ping sent successfully.", or "Event Ping failed before Discord accepted it: reason Nothing was sent; please try again.", or "Event Ping was not sent: Discord did not confirm it, and it is not in #channel. Event Ping works again…", or, when the ping channel could not be read, "Ping not confirmed… Check #channel…" with the button left disabled (STE-2084, D302).

### Review decision

`MERIT` ⇄ `NO_MERIT` per attendee while the review is open. Each button carries the value it sets, so a double press sets the same value. Locked when the event is finalized. The presser sees the review message change.

### Name change request

`src/features/names/store.ts`

```mermaid
stateDiagram-v2
    [*] --> PENDING_no_thread: /ticket name_change (commit)
    PENDING_no_thread --> PENDING: review thread created and linked
    PENDING --> PENDING: Edit Name (staff)
    PENDING --> APPROVED: Approve (staff)
    PENDING --> DENIED: Deny (staff)
    APPROVED --> [*]
    DENIED --> [*]
```

| State | Moved by | Who sees what |
|---|---|---|
| PENDING, no thread | the same action's next step; if it fails, the member's next request resumes it (D161) | member: "Your name change request is still being set up. Try again in a minute." |
| PENDING | staff buttons in the thread. No timer | member: "Name change request created. Review thread: #…"; staff: the embed with Approve, Deny, Edit Name |
| APPROVED / DENIED | terminal | thread: "@member, your request was approved by @staff."; embed with disabled buttons; thread archived |

A pending request whose thread was deleted locks the member out (STE-2032).

### Member in the server

There is no member state machine, on purpose: the bot reconciles from current state.

| Event | What happens | Seen in Discord |
|---|---|---|
| Join | `member.joined`: save the user, restore the badge role (optional), post the welcome (once, optional) | the welcome message |
| Roles change | `member.roles-changed`: unless it is the bot's own echo; reconcile divisions, nickname and badge | nickname and badge role change; nothing else |
| Leave | nothing. No handler exists, as in v3 (v3 has only `handleGuildMemberAdd` and `handleGuildMemberUpdate`) | nothing. Stale memberships are STE-2052 |
| Account replaced | `member.replace` moves history; the old user stays, marked merged; every later reconcile leaves it alone | "… is a replaced account, so … were left alone." |

### Deploy overlap (ADR 0015)

```mermaid
stateDiagram-v2
    [*] --> OldOnly
    OldOnly --> Both: new container starts, becomes healthy (up to 120 s)
    Both --> NewOnly: old gets SIGTERM, hands back running actions (up to 45 s)
    Both --> Both: old will not stop (deploy job fails, STE-2047, STE-2048)
    NewOnly --> [*]: commands registered
```

Effect on each flow while Both:

| Flow | Effect |
|---|---|
| Interactions | one instance acknowledges and records; the other drops it quietly |
| Unknown buttons and commands | each instance waits 1.5 s before answering "out of date" or "do not know this command", so the newer one can answer |
| Queued actions | either instance claims a kind it knows; a kind only the new one knows waits for it |
| Running actions on the old instance | handed back to QUEUED with no attempt counted; the new one resumes them; progress continues in the same reply; a bulk button's follow-up is posted anew |
| Member join | recorded once (`join:<user>:<joinedAt>`) when Discord gives `joinedAt`; without it both instances may record it |
| Role change | may be recorded twice; the second changes nothing |
| Attendance ticks | Postgres lets one tick per interval through |
| Bulk runs | one per singleton key |
| Interim "not finished yet" edits | not fenced: may overwrite a report in the reply (D270, accepted) |

## Every action kind

Legend: **C** commit (saved with the step record), **R** retry step, **O** once step, **F** fan-out over items. `*` marks a required step; the rest are optional. "No rerun" means the first commit is guarded, so running the command or pressing the button again is refused once it has saved.

| Kind | Started by | Steps in order | Success shown as | If it ends FAILED after the first save |
|---|---|---|---|---|
| `merit.give` | `/staff merits give` | C save* · R badge · O dm | "+N to @member (total T)" | rerun would award twice; report says "Award: done." |
| `medal.give` | `/staff medals give member:` | C check* · R role* · O dm | "Gave **Medal** to @member." | rerun is safe |
| `medal.give-event` (bulk) | Confirm button on the preview | R plan* · F roles* · F confirm · F dms (once) | follow-up: progress, then "Gave **Medal** to N members for **event**." | rerun is safe (plans only who lacks it); DMs not sent stay unsent |
| `name.request` | `/ticket name_change` | C save* · R thread* · C link* | "Name change request created. Review thread: #…" | the member's next request resumes it |
| `name.review` | Approve / Deny | C review* · R nickname · R embed · O notify · R archive | the embed changes; notice in the thread | no rerun ("already been reviewed") |
| `name.edit` | Edit Name modal | C edit* · R embed · O announce | "Requested name updated from **a** to **b**." | a new submission writes again and announces again; check the request first |
| `member.joined` | gateway | C user* · R badge · O welcome | the welcome message | **nobody is told** |
| `member.roles-changed` | gateway | R member* · C divisions* (up to 3 rounds) · R nickname · R badge | nickname and badge change | **nobody is told**; the next role change that touches a division reconciles again (a change of other roles only takes the badge path) |
| `member.accept` | `/staff member accept` | C save* · R role* · R member* · C divisions* · R nickname | "Accepted @member into the org as **PFX \| name**." | rerun is safe |
| `nickname.set` | `/staff nickname set` | R member* · C save* · divisions* · R nickname | "Updated the stored nickname … and synced …" | rerun is safe |
| `nickname.sync-member` | `/staff nickname sync member: apply:` | R nickname* | "Set @member's nickname to **x**." | rerun is safe |
| `nickname.sync` (bulk) | `/staff nickname sync apply:` | R plan* · F members* · R confirm | progress, then "Nickname sync finished: …" | rerun is safe |
| `event.setup` | `/event setup` | R caller* · C draft* · R thread* · C thread-saved* · R summary* · R voice-summary · O timeline · R rename | "Event draft **name** is ready in #thread." | a thread or summary step Discord refused for good cancels the draft and says so; retries that run out, and other failures, leave a draft that holds its voice channel with no way to finish its setup |
| `event.start` | Start Event | C start* · R summary · O timeline | summary shows Active with End | no rerun ("no longer in Draft state") |
| `event.cancel` | Cancel Event | C cancel* · R summary · O timeline | summary shows Cancelled | no rerun |
| `event.ping` | Event Ping | C claim* · O ping* · R summary · (C release) · O audit | follow-up "Event Ping sent successfully." | see the Event Ping machine |
| `event.end` | End Event | C end* · R summary · O timeline · O feedback · R review · R rename | summary without buttons; review message appears | no rerun ("no longer in Active state"); `/staff event resync` posts a missing summary or review message |
| `event.add-channel` | `/event add-channel` | R channel* · C child* · R summary · O notices ×3 · R rename | "Added #x as a sub channel under Main channel #y for **name**." | rerun says "already tracked" and skips the notices |
| `review.ready` | startup, for events v3 ended and recent events whose review message was never posted | C ready* · R review* | the review message appears | **nobody is told**; `/staff event resync` repairs it |
| `event.resync` | `/staff event resync event:<id>` | R summary · C ready* · R review* (the last two only while Ended Pending Review) | the summary and review message are posted or updated | rerun is safe |
| `review.decide` | decision button | C decide* · R review | the review message changes | rerun is safe (sets a value) |
| `event.finalize` (bulk) | Submit With Merits | C finalize* · R summary · O timeline · O host · R review · R plan* · F badges · F confirm · F dms (once) | follow-up: progress, then "Review of **name** submitted: merits awarded to N members." | no rerun ("already been finalized"); badges by `/staff rank sync apply:True`; DMs lost |
| `event.finalize` | Submit Without Merits | C finalize* · R summary · O timeline · R review | the review closes; its own headline | no rerun ("already been finalized") |
| `member.replace` | Confirm on the preview | R accounts* · C replace* · R role ×n · divisions* · R nickname · R badge · R badge:old · R preview | the preview is edited to the result | rerun works (takes the "already replaced" path) |
| `division.post-selector` | `/staff division post-selector` | O post* | "Division selection message posted in #x." | rerun; check the channel first |
| `division.select` | selector button | C plan* · R role edits (first required) · divisions* · R nickname | follow-up "You have joined the Navy division." | press again, unless the role change was done: then the press answers "already a member" and staff use `/staff division add` |
| `division.add` / `division.remove` | `/staff division add`, `remove` | (C membership*) or R role edit* · divisions* · R nickname | "Added **Navy** to @member. Nickname synced to …" | rerun is safe (STE-2054 for the wording) |
| `rank.reconcile` (bulk) | `/staff rank sync apply:` | R plan* · F members* · F confirm | progress, then "Rank sync finished. N members needed a badge role change." | rerun is safe |
| `rank.reconcile-member` | `/staff rank sync member: apply:` | R plan* · R badge* | "Updated @member's badge role." | rerun is safe |
| `admin.cancel` | `/staff actions cancel` | C cancel* | "A-n will stop at its next checkpoint…" | rerun is safe |
| `admin.retry` | `/staff actions retry` | C retry* | "A-n is queued again. Already done and kept: …"; the retried action's report goes by DM to its original caller | a second retry is refused, since the action is no longer FAILED |
| `admin.prune` | daily timer | C prune* | nothing | **nobody is told**; tomorrow's run prunes |
| `dev.members-sync` (bulk) | `/dev members sync apply:` | C members* · R plan* · F nicknames* · R confirm · badges (as rank.reconcile) | progress, then a summary | rerun is safe |
| `dev.nickname-transform` (bulk) | `/dev nickname transform apply:` | R plan* · F nicknames* | progress, then a summary | rerun is safe |

## Every direct route (no action; nothing changes)

| Route | Kind | Reply | If it throws |
|---|---|---|---|
| `/rank`; `rank:browse` button | read | rank card; ladder page (message updated) | error reply |
| `/merits`; `merits:page` | read | history embed with Prev / Next | "Only staff can list merits for another user.", "Selected user was not found.", or the error reply |
| `/staff division breakdown`; `divisions:breakdown` | read | breakdown embed, public on request | error reply |
| `/staff actions list`, `show` | read | 15 latest actions; one action's header and report | "There is no action A-n." |
| `review:page` | read | the review message at another page | "Event session not found." |
| `/staff member migrate` | ui | preview with blockers and a Confirm button | "`old_id` must be a Discord user ID or a mention of one." |
| `names:edit` | ui | the Edit Name modal, or "This request has already been reviewed." | error reply |
| `/staff rank sync`, `/staff nickname sync`, `/staff medals give event:`, `/dev …` without `apply` or `member` | choose → read | deferred, then the preview (with CSV) | error reply as an edit |
| 8 autocompletes (merit type and event, medal and event, division ×2, add-channel event and channel) | read | up to 25 choices | an empty list, with no explanation (STE-2100) |

## Background work that is not an action

| Work | States | Moved by | Seen in Discord today |
|---|---|---|---|
| Tracker tick (`tracker.ts`) | due → sampled → credited; or failed after sampling → retried twice with the same sample → dropped; a failed sample is dropped at once | 5 s check timer | nothing during the event; "Tracked 50 of 60 min" on the review when at least two intervals were missed |
| Tracker reload | loaded; failed → next reload | startup, after any event action, every tracking interval (at most 60 s) for 5 min, then 15 min | nothing |
| Worker claim | idle → claiming → launched; or failed → next wake | ingress, a finished action, a retry timer, the poll | nothing |
| Outbound queue | open ⇄ background paused (a 429 on background work: its retry delay; over 30 responses with status 401, 403 or 429 in a minute: 5 minutes) | Discord's answers | bulk progress stalls; nothing says why |
| Division cache | loaded → refreshed hourly; failed refresh keeps the old list | timer | nothing |
| Gateway | ready ⇄ reconnecting; session replaced | discord.js | nothing (STE-2024, STE-2034) |
| Process | starting → ready (ready file) → stopping → stopped; or fatal exit, restarted by Docker | signals, errors | nothing |
