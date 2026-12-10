# Dev guild smoke test

CI tests the rules and the database guarantees ([ADR 0010](../adr/0010-testing.md)). This checklist is the only end-to-end check of each command: the live adapter, permissions, rate limits and what a human sees. Run all of it in the Arbiter dev guild once bot credentials exist, and again before cutover. After that, a PR that changes a command runs that command's lines and says so. Never run it against production.

Each ticket that adds a command or a port method adds its line here in the same PR.

## Before you start

- [ ] A bot application for the dev guild, with the **Server Members** privileged intent enabled. Gateway intents used: Guilds, GuildMembers, GuildVoiceStates.
- [ ] The bot is invited with scopes `bot` and `applications.commands` and these permissions: View Channels, Send Messages, Send Messages in Threads, Create Public Threads, Manage Threads, Embed Links, Attach Files, Read Message History, Mention Everyone (to ping the event role), Manage Roles, Manage Nicknames, Manage Channels.
- [ ] The bot's role sits above every badge, divider, division and `Medal:` role.
- [ ] The guild has: a welcome channel, a requests channel (forum or text), an event tracking channel, an event ping channel and role, an error channel and a tech role for `ERROR_PING_ROLE_ID`, at least three voice channels, roles for the divisions in `db/seed/dev-guild.ts`, at least three badge roles and one `Medal: Test` role.
- [ ] `db/seed/dev-guild.ts` holds the dev guild's real role IDs, and `./dev reset` has been run since.
- [ ] `.env` has `DISCORD_TOKEN`, `DISCORD_GUILD_ID`, `DEV_GUILD_ID` (the same value) and the channel and role IDs from `.env.example`.
- [ ] Three human test accounts besides the bot: one staff, one Centurion, one plain Legionnaire. One of them has DMs from server members turned off.
- [ ] `./dev` starts, logs "ingress on", and the slash commands appear in the guild.

Record the version (`git rev-parse --short HEAD`) and the date in the sign-off table at the end.

## Commands

Mark each line pass or fail. On a failure, copy the action ID from `/staff actions list`.

### Ranks and merits

- [ ] `/rank` as a member with no awards: unranked, progress to Ferrum I, visible only to the caller.
- [ ] `/rank` as a member with awards: badge emoji renders, total and progress are right.
- [ ] **Browse ranks** from `/rank`: the ladder replaces the message, Prev and Next turn the four pages, and the counts on all four pages plus Unranked add up to the server's human member count shown in the footer.
- [ ] `/merits`: own history, five per page, newest first, demerits shown as negative points; Prev and Next turn the pages; only the caller sees it.
- [ ] `/merits member:` as staff shows that member's history, paging included. As a non-staff member it is refused.
- [ ] `/staff merits give` to a member: the reply appears within 3 s, then becomes "+N to @member (total T)". The member receives the DM. The badge role changes when a floor is crossed, and the DM mentions the new badge.
- [ ] `/staff merits give` to the account with DMs off: the award is saved and the report says the DM was not delivered, ending "Nothing more to do."
- [ ] Move a badge role above my role, then `/staff merits give` across that floor: the "Badge role: not done." line ends "Move my role above the badge roles, then run `/staff rank sync apply:True` with member @member."
- [ ] `/staff merits give` with a demerit that drops a tier: the badge role is swapped down.
- [ ] After a `/staff merits give` and a `/staff rank sync apply:True` that change a badge, the server audit log shows "Merit badge sync after manual merit" and "Staff merit badge sync" on the role changes.
- [ ] Type autocomplete lists only manually awardable types; event autocomplete lists events from the last 5 days.
- [ ] `/staff rank sync` (preview): counts, histogram and CSV; no role changes. With `apply`: only members needing a change are touched; a second run reports nothing to do.
- [ ] `/staff rank sync apply:True` while another is running: the second is refused with who started the first and when. With a badge role moved above the bot's role: the run fails naming that role, and no member's roles change.
- [ ] `/staff rank sync member: apply:True` on a member missing their badge role: the role is added and the reply says so; run again, it says nothing was changed. A bot or someone not in the server is refused.
- [ ] `/staff rank sync apply:True` over at least 20 members who need a change: time one "Confirm (batches of 20)" batch in the logs or `/staff actions show`. If a batch takes more than about 30 s, set `CONFIRM_BATCH` to 10.
- [ ] `/staff rank sync apply:True`, then `/staff actions cancel` before it finishes: the report asks staff to run the sync again.
- [ ] Startup with a `MERIT_BADGE_*_ROLE_ID` set to a division's role ID: the bot refuses to start and names the role.
- [ ] `/staff division breakdown`: table renders in Discord's width on desktop and mobile; Prev and Next turn the four pages; only the caller sees it unless `public:True`. As a non-staff member it is refused, and so is a page button pressed by a non-staff member on a public reply.
- [ ] `/staff division sync`: the preview counts members, new users, division changes and replaced accounts and changes nothing. After removing a division role by hand while the bot is stopped, `apply:True` removes that membership and changes no nickname.

### Events

- [ ] `/event setup` while in a voice channel: thread created in the tracking channel, summary posted in the thread and in the voice channel's chat, voice channel renamed, reply stays.
- [ ] `/event setup` again from the same voice channel: refused, naming the event that holds it.
- [ ] `/event setup` while not in voice: refused with a clear message.
- [ ] `/event setup` with the tier and name of an earlier event whose thread is archived: a new thread is created; the old thread is untouched.
- [ ] `/event setup` with the bot denied Create Public Threads in the tracking channel: the reply says the draft was cancelled, and a second setup from the same channel works once the permission is back.
- [ ] `/event setup` with the bot denied Send Messages in Threads in the tracking channel: the reply says the draft was cancelled, the report says the "Setup failed: …" line was not sent, and the thread is archived.
- [ ] **Cancel** on a draft: summary shows cancelled, the channel can be reserved again.
- [ ] **Start**: summary shows active with **End Event** and **Event Ping**; a timeline line appears in the thread and each tracked channel. A second press on the thread's copy (before it refreshes) says the event is no longer a draft.
- [ ] Sit in the channel with two accounts for five minutes; move one to another channel and back. After **End**, attendance matches a stopwatch to within one minute per member.
- [ ] `/event add-channel`: the autocomplete offers unreserved voice channels, newest first; the child channel is renamed when asked; notices appear in the thread, the child and the parent. Members in the child channel accrue attendance.
- [ ] `/event add-channel` with no `channel` while in voice adds the caller's channel; on the event's Main channel, or a channel another event holds, it is refused naming the event; on a channel already added it says "already tracked" and posts no notices.
- [ ] `/event add-channel` by an operator the bot has never saved (a new account with the Optio role, never in an event or a sync): the channel is added, and `/staff actions show` names no refusal.
- [ ] **Event Ping**: one message in the ping channel mentioning only the ping role; the button is disabled afterwards; a second press says "already sent", and an audit line appears in the thread. An event named `@everyone` pings only the ping role.
- [ ] **Event Ping** with the bot denied Send Messages in the ping channel: the reply says Discord refused it and nothing was sent, the audit line says retry is allowed, and the button works again once the permission is back.
- [ ] **End**: summary shows Ended Pending Review with no buttons; the timeline line appears in the thread and each tracked channel; the feedback message, with the event name prefilled in the form, appears in each tracked channel when the form URL is set; the review message is posted in the thread with defaults at the 50% rule; the channel is renamed to "Post Event Hangout". A second press says the event is no longer active.
- [ ] **End**, then `/event setup` from the same voice channel before the rename lands (rename it twice by hand first so End's rename is delayed): the new event's name stays.
- [ ] Delete an ended event's review message, then run `/staff event resync event:<id>` (the ID is in the message footer): the review is posted again in the thread and the summary copies are updated. Restart instead of running it: the review is posted at startup. As a non-staff member the command is refused.
- [ ] Delete one sub channel of an active event, then press **End**: the other channels still get the "ended" line and the feedback form, and the report says the timeline step may not have been delivered. Delete the thread of a draft, then press **Start** on the voice channel's copy: that copy shows **End Event**.
- [ ] `/event setup name:@everyone test`: the thread's first message pings nobody, and the audit log names the operator as the thread's creator. In `/event add-channel`, typing "Tier 2" suggests the Tier 2 events.
- [ ] **Review ready after rollback**: end an event on v3, start v4: the review message appears in the thread and `/staff actions` shows one `review.ready`; restart v4: no second one. An event v3 ended with no attendance shows the warning "No attendance was imported from v3 for this event." at the top of its review.
- [ ] Start the bot without `EVENT_FEEDBACK_FORM_URL`: it logs a warning naming the variable. Set it to v3's link and end an event: the feedback message's link opens v3's form with the event name filled in.
- [ ] While `/event setup` is still retrying its thread (take Create Public Threads from the bot), press **Start** on the voice channel's copy after `/event add-channel`: it is refused as still being set up.
- [ ] **Review paging**: with more than ten attendees, the review message lists ten per page, most attended first, as "3. @member - 42 min (70%) - **Merit**", and shows Page 1/2; **Next** and **Prev** change that one message to the other page, and Prev is disabled on page 1 and Next on the last. An event that lost tracking (the restart drill) shows "Tracked" with fewer minutes than the duration; one that did not shows no Tracked field. As a member who is not an event operator, paging and decision buttons are refused privately.
- [ ] **Review decisions**: a green attendee button turns red and the row reads **No Merit**, and back; the message stays on the page it was pressed on. Double-click one button quickly: it ends in the state of one click, not flipped back. Two reviewers pressing the same attendee at once end with the colour and row text agreeing. After finalizing, the message shows only Prev, the page and Next.
- [ ] **Submit With Merits**: the review shows **Submit Without Merits** and **Submit With Merits** after Next while open; pressing one shows progress and then the report in a private follow-up. Attendees with `MERIT` and the host receive awards; promotion DMs go only to members who crossed a floor; badge roles update; the thread gets "Event review for **name** was submitted by @you with **merits awarded**." (also in each tracked channel) and "@host was awarded the **Centurion Host Merit**.", pinging nobody; the review shows Prev, the page and Next only, and the summary shows Finalized with Merits. An awarded member who left the server is `WARNED` in `/staff actions show`, and their award is in the database (`select * from "Merit" where "eventSessionId" = <id>`), since `/merits member:` refuses a member who is not in the server. A second press is refused as already finalized.
- [ ] **Two reviewers submitting at once**: two event operators press **Submit With Merits** (or one each button) on the same review within a second: one run finalizes, the other is refused ("already running" or "already finalized"), and each member gets one award and at most one DM. Press a decision button while a large finalize runs: it is refused as finalized, or it was counted in the awards.
- [ ] **Submit Without Merits** on another event: no awards, messages show finalized.
- [ ] `/staff medals give medal: member:`: role added, DM received. Run again: "already has", no second DM. A member outside INT, LGN and RES without an event is refused.
- [ ] `/staff medals give` with a `Medal:` role moved above the bot's role: refused with the role named, nothing changed, for both the member and the event form.
- [ ] `/staff medals give medal: event:`: preview shows the count; **Confirm** gives the role to each eligible attendee; progress updates in place; a second run reports nothing to give. The "Confirm (batches of 20)" line is in the report; time one batch of live member reads.
- [ ] An event medal run with 2 or more recipients: each recipient gets their own DM (the per-member nonce is not deduplicated across DM channels).

### Membership and names

- [ ] A test account joins: one welcome message with working channel links; a returning member with awards gets their badge role back. A member who left holding Navy and rejoins with no roles no longer counts as Navy in `/staff medals give` eligibility.
- [ ] Give a test account a role that is no division, badge or divider role: `/staff actions list` shows no `member.roles-changed` for it.
- [ ] Stop the bot, start it, and have a test account join while it logs in (before "Ready: ingress on"): the welcome is posted once it is ready. Send SIGTERM while it is still migrating or logging in: it exits at once.
- [ ] `/staff member accept member: name:`: base nickname stored, Initiate role added, nickname becomes `INT | name` (or the seeded prefix).
- [ ] `/staff member accept` with a name that would make the nickname over 32 characters: refused, nothing changed. With the bot's role moved below the Initiate role: the report says the base nickname was saved and the Initiate role was not; after moving the bot's role back, running the command again adds the role and sets the nickname. On a staff member, the nickname is set too.
- [ ] Add and remove a division role by hand in Discord: the nickname prefix follows within a few seconds, and `/staff actions list` shows one `member.roles-changed` per change, none for the bot's own edits.
- [ ] Change a test account's division roles by hand twice in quick succession, the second while the bot is still reconciling the first: both changes are mirrored in memberships and the nickname. The bot's REST member reads do not update discord.js's cache, so they cannot swallow a role event.
- [ ] Remove a test account's badge role by hand: the bot adds it back, the nickname is untouched, and `/staff actions list` shows one `member.roles-changed` and none for the bot's re-add.
- [ ] Change a division role on an account replaced with `/staff member migrate`: its `member.roles-changed` says it is a replaced account and changes nothing; the new account's divisions stay as they were.
- [ ] `/staff division post-selector channel:`: the message appears in that channel with the three division buttons and **Leave Division**. A Legionnaire can pick Navy, switch to Marines, and leave; each press gets a private reply ("You have joined the Navy division.") and the nickname prefix follows, and `/staff actions list` shows one `division.select` per press and no `member.roles-changed`. Pressing the division already held says so and changes nothing. A non-Legionnaire is refused privately with "Only Legionnaires can select a division." and `/staff actions list` shows no `division.select` for it.
- [ ] `/staff division add` and `remove`: role and nickname change, including for a staff member, and stay changed after the next role event. With `sync_nickname:false` the nickname is left alone. Run once on a division without a Discord role (clear one in the dev seed): only the membership row changes.
- [ ] `/staff division add` offers no staff, Centurion or Optio division, and typing `EXEC` is refused with nothing changed. `remove` still offers every division.
- [ ] `/staff merits give` to an account replaced with `/staff member migrate`: refused, no award saved, no DM.
- [ ] Delete the review thread of a pending `/ticket name_change` request, then run the command again: a new thread opens for the same request (the port's `threadExists` reads the deleted thread as gone).
- [ ] Restart the gateway session (kill the network for a minute until the log shows a new identify): the log shows "Guild members refetched", and `/staff merits give` still finds members. Change the roles of a member the bot had not cached: the action reconciles divisions and nickname.
- [ ] `/staff nickname set`: nickname updates, including for a staff member. With a name that would make the nickname over 32 characters: refused, and the stored name is unchanged.
- [ ] `/staff nickname sync` (preview) lists a hand-edited nickname as a change, with ten samples and the CSV attached; `apply` fixes it, and a second `apply` reports nothing to change. A stored user who left the server is counted as missing.
- [ ] `/staff nickname sync include_staff:true` counts the server owner under "Skipped by rule", never as a change, and `apply` leaves their nickname as it is.
- [ ] `/staff nickname sync apply:True` while another is running: the second is refused with who started the first and when. A member whose base nickname would make a nickname over 32 characters is a failed item in the report, and the others are still applied.
- [ ] `/staff nickname sync include_staff:True apply:True` with five or more staff members ranked above the bot's role: each is a warning that the bot cannot change their nickname, and the run carries on to every other member.
- [ ] `/staff nickname sync member: apply:True` on a hand-edited nickname: fixed, and the reply says what it was set to; run again, it says nothing was changed. On a staff member without `include_staff`, it says they were left alone.
- [ ] `/ticket name_change`: thread `Name Change Request #<id> - <name>` created in the requests channel with the SEC, CMD and TIR roles pinged and three buttons; run it once with the channel as a forum and once as a text channel. A name with a known prefix (`LGN | Name`) is saved without it and the reply says so; a name with a space, a second `|` or a rank symbol is refused. A second request while one is pending is refused with a link.
- [ ] **Edit Name** opens a modal prefilled with the name, updates the embed and posts who changed it from what to what. **Approve** changes the nickname, edits the embed and disables its buttons, notifies the requester in the thread and archives it. **Deny** on another request leaves the nickname alone. A second press of either is answered "This request has already been reviewed." privately. As the Legionnaire, the three buttons are refused. Submit an Edit Name modal and press Approve straight after: the embed ends showing Approved with the buttons disabled.
- [ ] `/ticket name_change` as the server owner: refused, saying Discord does not let me change the owner's nickname and to change it with Edit Server Profile; no thread is opened.
- [ ] `/staff merits give`: typing part of a merit type's code or description lists it; typing a tier name lists that tier's recent events.
- [ ] Take Create Public Threads from the bot, run `/ticket name_change`: the report says the request was saved and the review thread was not. Give it back and run the command again: the thread opens for the saved request.
- [ ] `/staff member migrate old_id: member:`: the preview lists counts and roles; **Confirm** replaces the preview with the result and no button, moves history, copies roles, and `/merits` on the new account shows the combined history. The new account gets the badge for the combined total, its prefix and nickname, and the old account loses its badge. A second run for the same pair moves nothing and copies only roles that are still missing. A run naming a different new account is refused as already merged.
- [ ] `/staff member migrate` where the old account holds a server booster role and a role above the bot's: the booster role is not copied; the role above the bot's is named in the preview and the report names it as not done. `/staff actions list` shows no `member.roles-changed` for the copied roles.
- [ ] `/staff member migrate` with an `old_id` that has left the server and held Navy: the preview lists the Navy role to copy, and **Confirm** moves the history, gives the new account the Navy role, and keeps the Navy membership.
- [ ] `/staff member migrate` with `old_id` `<@123…` or `123…>` is refused. With both accounts holding a pending name change request, the preview says both stay pending. The role lines come right after the title. With twenty or more long-named roles to copy and ten long-named events, the preview is cut to fit and still shows the pending-request line and the above-the-bot warning.
- [ ] `/dev members sync`: the preview counts members, bots, new users, division, nickname and badge changes; with `apply:True` a member with no `User` row gets one, a member whose division roles and memberships differ is reconciled, and nicknames and badge roles match the preview; a new member whose nickname was `LGN | Name` keeps `LGN | Name`, not `LGN | LGN | Name`. Run it again: nothing changes. Confirm in the Discord client that `/dev` commands are present here.
- [ ] `/dev nickname transform` with each of `strip-prefix`, `strip-suffix` and `reset`, for one member and for all: the preview matches what the apply does, and the audit log shows `Development nickname <action>`.
- [ ] `/dev nickname transform` with `apply:True`: the result says "N changed", counting a nickname Discord refused as failed; for one `member` with no `User` row it is refused with "Selected user is not present in the User table."
- [ ] Run any command from a second guild the bot is in: it is refused with "This command can only be used in the Even Legion server." Run a `/dev` command with `DEV_GUILD_ID` changed and the bot restarted before the commands are removed: it is refused with "`/dev` commands run only in the dev guild."
- [ ] `/rank`, `/merits`, `/staff actions list` and `show`, `/staff member migrate` and `/staff division breakdown` show "thinking…" and then the result, private unless `public:True`; their Prev and Next buttons still edit the same message in place.
- [ ] `/staff member accept` or `/staff nickname set` with a name of only spaces: refused with "`name` must not be empty. Nothing was changed." (the option's own name).
- [ ] `/staff actions list`, `show` and `cancel` work on the runs above. `list status:FAILED` shows only failed actions, and no line pings the caller it mentions. `show` gives how it ended and "Report: an edit of the caller's reply was attempted."; on a run with more than 20 failures it lists 20 and attaches `problems.csv` with every one.
- [ ] `/staff actions show action:n` on a running bulk run lists the steps done so far, "Running now, attempt 1 of 5." and the cancel command; on an action waiting to retry (stop Postgres briefly during a step) it shows "Paused; carries on" with the time and attempt, and the last stop in plain words; on a failed one it says how it ended.
- [ ] While a bulk run is going (`/staff rank sync apply:True` over many members), start a second bulk run (Submit With Merits on a review): after about 5 s its caller privately sees "Queued behind another bulk run (A-n). It starts when that one ends." Press **Start Event** while Discord is slow or the bot lacks a permission briefly: if the update is put off, the presser gets a private "The rest will run …" note, which later shows the result.
- [ ] `/staff actions cancel action:n` on a running bulk run: it stops within about 15 s, its reply starts "**Cancelled.** Stopped with `/staff actions cancel`.", counts the skipped members and ends with "Reference A-n. Staff can see details with `/staff actions show action:n`." On a queued action it ends without starting. On an ended one it is refused.
- [ ] `/staff actions retry action:n` on a run that failed for a missing permission: move the Initiate role above the bot's, run `/staff member accept` on a test member without it, then move the role back. The failed report ends "Staff: give me that permission, then use `/staff actions retry action:n`."; the retry answers "A-n is queued again. Already done and kept: …", the action runs again without repeating the kept nickname step, and the caller gets a DM starting "A-n, which you started, was retried." Retrying it again, or a succeeded action, is refused with the reason.
- [ ] After a restart, `/staff actions list` shows one `admin.prune` for the day, even with two instances running.
- [ ] With `ERROR_CHANNEL_ID` set, leave a draft event unstarted for a day and restart: the error channel gets one "Daily summary" post linking its thread, and `/staff actions list` shows one `admin.digest` for the day, even with two instances running.
- [ ] `/staff status` answers privately with the version and start time, "connected", the action counts, any active event with its last tick, "running" for background work, the error channel line and the startup check; during a deploy the version line says which instance answered.
- [ ] Start a bulk run, then start it again while it runs: the second is refused with "Already running as A-n, started by @you …". Once the first has ended, a new run is accepted.
- [ ] A bulk run started by a command edits its reply with "Working on it: n of N handled" about every 15 s, and only when the count moved.

## Failure drills

These are the reason v4 exists. Do not skip them.

- [ ] **Crash during a bulk run.** Start `/staff rank sync apply` or an event medal run over at least 20 members. Kill the process (`kill -9`) halfway. Start it again. The run resumes without being asked, the same reply keeps updating, no member gets a second DM, and the report names anyone whose DM "may not have been delivered".
- [ ] **Missing permission.** Move a badge role above the bot's role, then give a merit that should grant it. The award is saved; the report says the role was not updated and why. Move the role back, run `/staff rank sync member:`; the role is fixed.
- [ ] **Nickname the bot cannot set.** Accept or rename a member ranked above the bot, and approve a name change request from one. The stored name changes; the report says the Discord nickname did not, and the name change ends `PARTIAL`.
- [ ] **DMs closed.** Covered above; confirm the action ends `PARTIAL`, not `FAILED`.
- [ ] **Restart during an active event.** Stop the bot for three minutes mid-event and start it. Tracking resumes on its own; after **End**, nobody is credited for the gap and the review shows tracked time about three minutes short.
- [ ] **Upgrade during an active event.** With the bot running in Docker, run `deploy/deploy.sh` against the local Docker host with a newer image while an event is active and while clicking a review button every few seconds. No click fails or is handled twice, no tick is lost, a bulk run started before the upgrade finishes after it, and only one container is left.
- [ ] **One acknowledgement per interaction.** During the upgrade drill, while both containers log "ingress on", run `/rank` and press a review button a few times each. Every interaction gets exactly one answer, none shows "This interaction failed", and `/staff actions list` shows one action per press. This is the only check of that row of ADR 0015.
- [ ] **Failed upgrade keeps the old commands.** During the upgrade drill, deploy an image that adds a command and never becomes healthy (or stop the deploy before the old container stops). Typing `/` in the guild lists the old commands only, and each of them still works.
- [ ] **Commands follow the upgrade.** After a successful upgrade drill, `deploy.sh` logs "Registered the commands of <version>" after the old slot stops, and `/` lists the new version's commands.
- [ ] **Rate limits.** Run a bulk action over 50 or more members while another account uses `/rank` repeatedly. `/rank` answers at once throughout. The log shows no 429 from an interactive call and no "invalid request" warning.
- [ ] **Member read limit.** During the bulk run above, record the rate limit Discord reports for `GET /guilds/{guild}/members/{user}` (the `X-RateLimit-Limit` and reset headers on a `fetchMember`), and note it in the sign-off. Finalize, `/staff rank sync` and the event medal run confirm roles with `fetchMember` in batches of `CONFIRM_BATCH` (20); if the limit cannot carry a batch in about 30 s, lower it.
- [ ] **Channel rename limit.** Rename the same voice channel three times in ten minutes through `/event add-channel` or setup and cancel. The third rename is delayed, the rest of the action completes at once, the reply lists the finished steps and when the rename will run, and the rename lands later with the report replacing that reply.
- [ ] **Expired reply.** Run a bulk action long enough to pass 15 minutes (or lower the constant in a dev build). The reply gets a notice before expiry and the final report arrives by DM and in `/staff actions show`.
- [ ] **Refusal.** As the Legionnaire, run a `/staff` command and press a staff-only button. Each is refused at once with "Only staff members can perform this action.", visible only to the caller, and nothing appears in `/staff actions list`.
- [ ] **Suggestions down.** Stop Postgres for a moment and open the `event` option of `/staff medals give`, then the `division` option of `/staff division add`: each list shows one entry, "Could not load the list. Try again in a moment." Picking it and submitting answers "Pick a value from the list. Nothing was changed."
- [ ] **Old controls.** Press a button on a message posted by a previous build whose custom ID no longer exists. The answer is "This button is out of date. Run the command again to get a current one."
- [ ] **Old commands.** Run a slash command that an earlier build registered and this build does not know (register the earlier build's commands, then start this one). After about 1.5 s the answer is "I do not know this command any more. It may have been removed in an update. Restart Discord to refresh the command list."
- [ ] **Same button, two people.** Two reviewers press **Submit With Merits** within a second. One finalization, one set of awards.

## Port coverage

Every method of the live adapter must be exercised by at least one line above. Tick when seen working against Discord.

| Port method              | Exercised by                                                                         |
| ------------------------ | ------------------------------------------------------------------------------------ |
| `getMember`              | `/staff merits give`; a new `User` row has the member's avatar URL                    |
| `fetchMember`            | `/staff merits give` across a badge floor: the member ends with exactly one badge role, and giving a second award right after the first still leaves one; adding then quickly removing a division role by hand leaves the prefix of the final roles |
| `listMembers`            | `/staff rank sync`; the count matches the server's member list                        |
| `listRoles`              | `/staff medals give` autocomplete; `@everyone` is not listed; `/staff rank sync` flags a badge role moved above the bot's role as one it cannot manage; `/staff member migrate` skips a managed (booster) role |
| `addRole`                | badge swap up, division selector join; the audit log shows the reason                 |
| `removeRole`             | badge swap down, division selector leave                                             |
| `setNickname`            | `/staff nickname set`; clearing a nickname                                           |
| `channelAccess`          | the setup check below names a missing channel, and one where I cannot post            |
| `listEmojis`             | the setup check below names a badge emoji variable set to an emoji the bot cannot see |
| `listVoiceChannels`      | `/event add-channel` autocomplete lists voice and stage channels                      |
| `gatewayReady`           | block the bot's outbound traffic for two minutes during an event: once discord.js notices the dead connection (one or two heartbeats, about a minute) the log shows no attendance tick until it reconnects, and the review shows the gap as untracked |
| `voiceMembers`           | attendance; a member in the parent and a child channel is credited once, a bot in the channel is not; a channel deleted mid-event reads as missing |
| `voiceChannelOf`         | `/event setup` from a voice channel, a stage channel, and from no channel                   |
| `renameChannel`          | `/event setup`, **End**; the third rename in ten minutes is rescheduled, not waited    |
| `createThread`           | `/event setup` (text channel), `/ticket name_change` (forum and text channel)        |
| `findThread`             | `/event setup`, `/ticket name_change`; finds an archived thread too, behind more than 100 newer archived threads, and reports a text-channel thread's first message only when the bot wrote it, or none when it is empty or a member wrote first |
| `listThreads`            | `/event setup` with the tier and name of an earlier event: lists both the archived thread and any active one of that name |
| `findMessage`            | `/event setup` posts one summary in the new thread; delete that summary in Discord, then press **Cancel Event** on the voice channel's copy: the thread gets exactly one new summary, showing Cancelled |
| `findOwnMessage`         | **Event Ping** whose send has an unclear answer (stop the bot's network right after the press): with the ping in the channel the press reports sent and the button stays disabled; with no ping the reply says Event Ping works again and the button is enabled; with Read Message History denied in the ping channel the reply says to check the channel and the button stays disabled |
| `archiveThread`          | name change **Approve**; `/event setup` whose summary is refused                     |
| `sendMessage`            | event summary, review message                                                        |
| `editMessage`            | event summary updates, review decisions                                              |
| `sendDm`                 | merit DM, medal DM; DMs closed gives `cannot_dm`; the expired-reply drill's report DM, with its CSV when there is one |
| `editReply`              | every action's report; **Confirm** of `/staff member migrate` edits its private preview; after 15 minutes gives `token_expired`; a report over 20 failures arrives with `problems.csv` attached |
| `followUp`               | an error after an update reply arrives as an ephemeral follow-up; a bulk action from a button posts its progress as one ephemeral follow-up |
| `editFollowUp`           | that progress follow-up updates in place and becomes the final report                 |
| inbound: commands        | every command, with options, subcommands and subcommand groups                        |
| inbound: buttons, modals | every button; a modal's text fields arrive by custom ID; review paging edits the message the button is on |
| inbound: autocomplete    | every autocomplete option                                                            |
| inbound: member joined   | the join test; the welcome names the server                                          |
| inbound: roles changed   | the manual role change test; a nickname-only change records nothing                   |

### Live boot

- [ ] `./dev` logs "Guild commands registered" before the bot starts, then "Discord gateway ready" with the member count and "Ready: ingress on"; `$TMPDIR/arbiter-ready` exists.
- [ ] With `DEV_GUILD_ID` unset, `/dev` is gone from the guild after `./dev` is run again; set again, it is back.
- [ ] Ctrl-C (SIGINT) or `kill` (SIGTERM) logs "Stopping: ingress off" then "Stopped", removes the readiness file and exits 0.
- [ ] With `ERROR_CHANNEL_ID` set to a dev channel: a start posts one grey "Arbiter <version> is ready."; Ctrl-C posts "Arbiter <version> is stopping. Handed back n actions." before "Stopped". Restart the same version within five minutes: no second ready line. Unset, neither is posted. (A crash line has no trigger from Discord; its 3 s limit has a unit test.)
- [ ] With `ERROR_CHANNEL_ID` set, deny me Send Messages in the welcome channel and have two test accounts join: the error channel gets one amber "member.joined was partly done" post triggered by "A member joining: @first", naming the Welcome step, and about ten minutes later one "This happened 1 more time" line. A `/staff merits give` to a bot account (refused) posts nothing; one whose recipient has DMs closed posts nothing either. Unset, nothing is posted.
- [ ] With `ERROR_CHANNEL_ID` set, stop Postgres for a minute and run `/rank` and `/staff merits give` a few times: each reply ends "I reported it to staff. (ref …)", and the error channel gets one "Command failed · /rank" and one "Could not record · /staff merits give" post with the reference from a reply, then one "This happened n more times" line each about ten minutes later. A refusal (a `/staff` command as a member) posts nothing. Unset, the replies do not mention staff.
- [ ] With `ERROR_CHANNEL_ID` set, start an event and stop Postgres for three minutes: the error channel gets one "Attendance not confirmed · event" post, and later one repeats line. Delete a tracked voice channel during an event: one "A tracked channel no longer exists · event" post. (The background pause needs 300 refused responses a minute and is covered by a unit test.)
- [ ] With `ERROR_CHANNEL_ID` set, block only the bot's traffic to Discord's gateway host for two minutes, leaving HTTP to Discord open: one "Disconnected from Discord" post after a minute and one "Connected to Discord again" when it is back; a 10 s drop posts nothing. Stop Postgres for a minute while an action is queued: one "I cannot read my action queue" post, then "I can read my action queue again".
- [ ] With `ERROR_CHANNEL_ID` set, set `EVENT_PING_CHANNEL_ID` to a channel that does not exist, deny me Send Messages in the welcome channel, move a badge role above mine and set one badge emoji variable to an emoji ID from a server I am not in, then start: within a minute the log has one "Setup check" line per problem and the error channel one "Setup check: 4 problems" post listing all four. With all four fixed, a restart posts nothing.
- [ ] With `ERROR_CHANNEL_ID` set, make an action fail on a Discord permission (take Manage Roles from the bot, run `/staff merits give` to a member who reaches a new badge, then give Manage Roles back): its error-channel post has **Retry** and **Show**. **Show** answers privately with the `/staff actions show` view. Press **Retry** from two staff accounts at once: one is told the action is queued again, the other that it was already retried since this post, and the post now says "Retried by @you" with Retry greyed out. A member pressing either is refused. A post about a refusal or a partly done action has no Retry. A daily summary listing a stuck action has **Cancel A-n**, which answers as `/staff actions cancel` does.
- [ ] With `ERROR_CHANNEL_ID` and `ERROR_PING_ROLE_ID` set: the ready line and the daily summary ping no one; a new problem (stop Postgres and run `/rank`) mentions the tech role and notifies only that role; its repeats line pings no one. Set `ERROR_PING_ROLE_ID` to a role ID that does not exist and restart: the setup check names it.
- [ ] With `ERROR_CHANNEL_ID` set, clear the `discordRoleId` of the `INT` division in the dev database, restart the bot, and run `/staff member accept` twice: each reply reads "This needs a change to my setup: the Initiate division has no Discord role. I told the bot's owner." and the error channel gets one red "Setup problem" post naming the `Division` table. Unset, the reply ends "Tell the bot's owner." and nothing is posted. Restore the role and, a minute later, run it again: the member is accepted.
- [ ] Revoke Manage Roles and run a bulk role action: 31 refusals in a minute log the invalid-request warning once and pause background calls.

## Sign-off

| Date | Version | Run by | Commands | Failure drills | Notes |
| ---- | ------- | ------ | -------- | -------------- | ----- |
|      |         |        |          |                |       |
