# 0017: Changes from v3

Status: accepted 2026-12-10.

## Context

v4 keeps what members and staff see in v3 (EvenLegion/Arbiter@26a28b4), but not everything. The owner (Spacesai1or) wants every deliberate change of command behaviour in one place. Until now the record was spread over the other ADRs and about sixty entries in [decisions-for-owner.md](../plan/decisions-for-owner.md), and some changes were recorded nowhere. An audit found seven changes nobody had decided; the owner answered each on 2026-12-10 (Q841 to Q847, below).

## Decision

This ADR lists every deliberate difference from v3 that a member or staff member can notice, grouped by command or feature. Each line names where the detail lives: an ADR, or a decision (`Dn`, `An`, `Bn`) in the decision log. A difference not listed here is a bug unless its decision says otherwise. Differences that are accidental have their own tickets and are not listed.

### Command names: the staff note for cutover

Eighteen of v3's 21 subcommands were renamed or moved, two were removed, and some commands are new. Staff who type v3's names find nothing; this table is what to type instead. Member options are Discord's user picker instead of text with suggestions (D100, D140, D190, D204, D220, D260 to D264, D282, D341).

| v3                                                                   | v4                                                       |
| -------------------------------------------------------------------- | -------------------------------------------------------- |
| `/event start tier_level event_name expected_event_duration`        | `/event setup tier name expected_duration`               |
| `/event add_vc event_selection voice_channel rename_channel_to`     | `/event add-channel event channel rename`                |
| `/merit give player_name merit_type reason existing_event`          | `/staff merits give member type reason event`            |
| `/merit list user_name private`                                      | `/merits member` (always private)                        |
| `/merit rank_list public`                                            | `/staff division breakdown public`                       |
| `/staff merit_badges sync user dry_run`                              | `/staff rank sync member apply`                          |
| `/staff medal_give medal_name event_name user_name`                  | `/staff medals give medal member event`                  |
| `/staff org_accept star_citizen_username user_id user_name`          | `/staff member accept member name`                       |
| `/staff user_migrate old_user_id new_user_id`                        | `/staff member migrate old_id member`                    |
| `/staff user_purge user_id`                                          | removed                                                  |
| `/staff post_division_message`                                       | `/staff division post-selector channel`                  |
| `/staff division_membership add division_name nickname sync_nickname` | `/staff division add member division sync_nickname`    |
| `/staff division_membership remove division_name nickname sync_nickname` | `/staff division remove member division sync_nickname` |
| `/staff sync_nickname user include_staff dry_run`                    | `/staff nickname sync member include_staff apply`        |
| `/staff update_nickname existing_user new_nickname`                  | `/staff nickname set member name`                        |
| `/dev sync_guild_members`                                            | `/dev members sync apply`                                |
| `/dev nickname remove-prefix user`, `remove-suffix`, `reset`              | `/dev nickname transform action member apply`                  |
| `/debug recover_iae_event apply`                                     | removed                                                  |
| `/ticket name_change requested_name reason`                          | unchanged                                                |

Where v3 had `dry_run`, and for the two `/dev` commands, which v3 applied at once, v4 previews unless `apply` is True. New in v4: `/rank` and its Browse ranks button (B2, D62, D63), `/staff actions list|show|cancel|retry` (ADR 0001, ADR 0018), `/staff status` (ADR 0018), `/staff division sync` (D383) and `/staff event resync` (D363).

### Removed

- **`/staff user_purge`.** Spacesai1or, 2026-12-08: "We decided to remove user purge and recover iae cmds as no longer needed." Replacing an account keeps the old user row and marks it merged (B11, D110, D112), so nothing is left to purge. v4 deletes no users.
- **`/debug recover_iae_event`**, a one-off repair of one event. Same answer.
- **v3's HTTP API and staff portal.** Spacesai1or, 2026-12-08: "Not used any more: drop them at cutover". Their tables stay, unused (ADR 0005), and their variables are gone (ADR 0009). The cutover runbook switches them off (AV4-95 in [tickets.md](../plan/tickets.md)).

### Every command

- **Commands are durable actions.** The interaction is acknowledged at once, and the work runs as an action with a stored report, delivered by the reply, else a DM, else `/staff actions show` (ADR 0001; A2 to A7, D45, D134 to D138). A Discord call a human would notice twice is sent at most once; after a crash its report says it may not have been delivered (A5, D46).
- **Bulk commands** plan first, save each member's result, can be cancelled and have no 12-minute cutoff (ADR 0001; B13, D130 to D139). Finished actions are pruned after 90 days (A17, D139).
- **Replies follow one standard**: what was and was not done, why, and what to do next, with a reference for anything unexpected; v3's `requestId=` and "contact TECH" lines are gone (ADR 0018). Staff and event-operator rules are unchanged; the event-operator refusal now names Optios (D9).
- **Buttons on v3's messages** answer "This button is out of date. Run the command again to get a current one." The division selector is reposted and open name reviews are finished in v3 before cutover (ADR 0004, ADR 0015; A16, D200).
- **Rate limits.** Every Discord call goes through one queue with priorities, and background work pauses after a burst of refusals (ADR 0003; A8, D11 to D13).
- **Problems are posted to an error channel**, with Retry and Cancel where they help, plus a daily summary and a startup setup check that reports unusable channels, roles and badge emojis (ADR 0018; D690). v3 logged them only.
- **Slash commands** are registered by the deploy, not at startup (ADR 0004, ADR 0015; D320). `/dev` exists only where `DEV_GUILD_ID` equals the guild ID; v3 enabled it by `NODE_ENV` (ADR 0004, ADR 0009; D280).

### Configuration, storage and operations

- Postgres through Drizzle on v3's schema, migrated forward on start, expand only (ADR 0005, ADR 0006; A11 to A13). Deleting a user no longer deletes their history (A13). Every award stores its points and a retry key (ADR 0006; A12).
- Redis, BullMQ and file logs are gone: locks, attendance and scheduling live in Postgres and in-process timers, and logs are JSON lines on stdout (ADR 0007, ADR 0008, ADR 0009; A9, A10).
- Division role IDs come from the `Division` table, reloaded hourly (ADR 0009; A15, D27). About 110 environment variables are gone and a few are new (ADR 0009, ADR 0018; D1, D294).
- A badge role or emoji variable that is not a Discord ID, or names no tier, stops startup; v3 warned and dropped the tier (D61, D90). Values are not trimmed.
- Releases and deploys: Changesets, an image, and two instances that overlap during an upgrade (ADR 0013 to ADR 0016).

### Members and divisions

- A join is the action `member.joined`, deduplicated by user and join time. A join whose user save fails posts no welcome; v3 logged it and welcomed anyway (ADR 0001, ADR 0015; B14, D174, D175).
- A role change is the action `member.roles-changed`. The bot's own edits and other bots' changes record nothing (B14, D173, D174). A change that touches a badge role but no division role only settles the badge (D176). A replaced account's role changes change nothing (D172, D180).
- Division memberships mirror the roles of divisions that have one; reconciles repeat until a fresh read agrees, and a computed nickname over 32 characters ends the action partial (B1, D171, D176 to D178). Automatic nickname reconciles skip staff, as in v3; staff commands include them (B15).
- `/staff member accept` creates the user, refuses bots, replaced accounts and a nickname that would be too long, and finishes on a rerun rather than rolling back (B10, D190, D191).
- `/staff division post-selector` refuses when no division has a role (D203). The selector's buttons are one action; a switch adds the new division before removing the old (A2, D200 to D202, D206).
- `/staff division add|remove` change the Discord role when the division has one, run even when nothing needs changing, need the member in the server, and refuse a replaced account (B1, D204 to D206).
- `/staff member migrate` shows a preview with a Confirm button, is refused during open events and for a new account that was itself replaced, keeps the old user marked merged, and moves stranded awards on a rerun (ADR 0001, ADR 0005; B11, D110 to D115, D210 to D214).

### Events and reviews

- `/event setup`: the tier is a fixed list of five choices (D155); a host with no user row gets one, where v3 refused; the caller's voice channel must not be reserved (ADR 0007; B4). The draft is saved before its thread exists and a dead setup stops reserving its channel (B4, D151 to D153, D156).
- **Restored (Q846):** a failed `/event setup` posts why in its thread and archives it, where v3 deleted it (D695).
- `/event add-channel` takes an event ID, hides abandoned drafts and offers every unreserved voice channel, newest first (ADR 0007, ADR 0008; B5, D152, D250 to D252).
- Event lines, notices, the feedback message and the finalize lines ping nobody (D295, D354). The feedback link comes from `EVENT_FEEDBACK_FORM_URL` (ADR 0009; D294).
- Event Ping is claimed once per event; refused presses are not written to the thread (ADR 0008; D300 to D302).
- Attendance is one statement per event per interval in Postgres, aligned to the event's start; time nobody observed is credited to nobody (ADR 0007, ADR 0015; A9, B7, D240 to D245, D310, D311).
- With no expected duration, the default decision uses 50% of the actual duration; the minimum-attendance variable and the 60-second grace are gone (B8, D291, D332).
- The review has its own footer, a "Tracked" field ("170 of 180 min"), and pages of 10 attendees, finalized or not; v3 allowed up to 25 once finalized (default 10) (ADR 0007; D293, D332). Its attendance percentage rounds down, so a member just under the threshold no longer shows "50%" beside a correct No Merit (D332).
- Review buttons set a decision instead of flipping it, and say "still being prepared" until the review is ready. A review v3 ended is made ready at startup (ADR 0008; B8, D24, D292, D331, D333).
- Finalize is a bulk action: an award needs a Merit decision and an attendance row, nicknames are not reconciled, a badge DM goes out on crossing a floor, and a member who has left is a warning (ADR 0006; B6, B16, D350 to D354, D362).

### Medals

- `/staff medals give` takes the medal's role, not a typed name (D340, D341). An event run shows a preview and a Confirm button and has no cutoff (B12, B13, D340).
- One-member eligibility comes from stored attendance; the `member` option is Discord's user picker, so it no longer lists the event's eligible attendees, and the reply no longer names the event (D341).
- Two single-medal grants to one member at once can both send the DM (D341).

### Merits, rank and badges

- `/staff merits give` replies "+N to @member (total T)", refuses a bot with its own text, and does not resync the nickname (ADR 0006; B16, D140 to D145). The award DM names badges on the 36-tier ladder only (D92, D143).
- **Restored (Q842):** the merit type search matches the code, name or description, and the event search matches the event or its tier (D691).
- **Kept (Q843):** the award DM names the giver by their current server nickname, where v3 computed it from the stored name and divisions. Spacesai1or: "Keep v4's behaviour (record it in ADR 0017): use the giver's current server nickname." (D692).
- `/merits` is always private, shows an award count, and needs the target in the server (B3, D100 to D102). `/staff division breakdown` shows the badge ladder only (D120 to D122).
- `/staff rank sync` previews unless `apply`, and strips a replaced account's badge (B13, D91, D220 to D225).
- **Restored (Q841):** badge roles and emojis are checked once at startup and problems logged, now through the setup check (D690).
- **Restored (Q847):** each badge role change's audit-log reason names its cause, such as "Staff merit badge sync" or "Merit badge sync after manual merit" (D696).

### Nicknames and name changes

- `/staff nickname sync` previews unless `apply`; the bulk run has no pace or cutoff of its own, and replaced accounts are counted and left alone (B13, D260 to D263).
- `/staff nickname set` creates the user row and refuses a too-long result before saving (B15, D264).
- `/ticket name_change` allows one pending request per member; approval works when the requester has left; the notice pings only the requester (B9, D160 to D164, D181).
- **Refused (Q844):** the server owner's request is refused with the reason and a next step, because Discord does not let the bot set the owner's nickname. v3 exempted the owner from the length check (D693). Spacesai1or: "We can refuse with a meaningful error msg."

### `/dev`

- `/dev members sync` previews unless `apply` (D281, D283). **Restored (Q845):** it refreshes the division list first (D694).
- `/dev nickname transform` skips the server owner, bots and replaced accounts (D282).

## The owner's answers, 2026-12-10

| Question | Change                                         | Answer                         | Decision |
| -------- | ---------------------------------------------- | ------------------------------ | -------- |
| Q841     | Badge role and emoji check at startup           | Restored                       | D690     |
| Q842     | `/staff merits give` searches                   | Restored                       | D691     |
| Q843     | Giver's name in the award DM                    | Kept as a deliberate change    | D692     |
| Q844     | Server owner's name change request              | Refused, with the reason       | D693     |
| Q845     | `/dev members sync` refreshes divisions first   | Restored                       | D694     |
| Q846     | Failed `/event setup` leaves its thread         | Restored, as an archive        | D695     |
| Q847     | Cause in the badge audit-log reason             | Restored                       | D696     |

## Consequences

- A change of member- or staff-facing behaviour from v3 adds a line here in the same pull request, as well as its decision.
- Staff get the command table above at cutover.
