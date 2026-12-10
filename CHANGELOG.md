# arbiter

## 4.0.0

### Major Changes

- 5fd9754: Changed: Arbiter v4, rewritten on durable actions.

### Minor Changes

- f13afb9: Added: `/staff division sync` previews or repairs division memberships from members' Discord roles, checking again until the roles stop changing; `/dev members sync` does the same after reloading the division list, `/dev` results count what was done, and a one-member `/dev nickname transform` for someone with no stored user is refused (STE-2053, STE-2081).
- f63d234: Added: `/staff event resync` posts or updates an event's summary and review messages again, and startup posts a missing review message; event lines go to every channel that accepts them, the thread starter pings nobody, the event search matches the tier, and the thread's audit log names the operator (STE-2020, STE-2022, STE-2028, STE-2029, STE-2030, STE-2031).
- 412d93f: Added: `/rank` shows a member's badge, total and progress, with a Browse ranks button listing how many members hold each rank (AV4-09).
- d71f779: Changed: An action's report now reaches its caller by DM when the reply has expired or cannot be edited, and a report with more than 20 problems attaches the rest as a CSV; bulk actions also run item by item, show progress, can be cancelled, and resume after a restart without repeating DMs (AV4-10).
- 86cfe17: Added: `/staff actions list`, `show` and `cancel` let staff see what the bot was asked to do, read each report, and stop a queued or running action; finished actions are deleted after 90 days (AV4-10).
- af52357: Added: `/merits` lists a member's merit awards five per page, with their total, badge and progress; staff can pick another member (AV4-12).
- 13cfe88: Added: `/staff merits give` records an award, updates the badge role and DMs the member (AV4-14).
- 2f6ba83: Added: When an action waits on Discord for more than a few seconds, the caller's reply shows the steps already done and when the rest will run (AV4-16).
- a407635: Added: `/staff rank sync` previews every member's badge role with a CSV, and with `apply` fixes the badge roles of one member or of every member who needs a change (AV4-20).
- 9d7d9b2: Added: `/staff division breakdown` shows how many members in each division hold each merit badge (AV4-21).
- 5580f90: Added: `/event setup` creates an event draft for the caller's voice channel with its tracking thread and summary, and **Cancel Event** cancels a draft (AV4-30).
- d4977a3: Added: **Start Event** starts a draft event, and attendance in its tracked voice channels is counted every minute in Postgres, with no Redis (AV4-31).
- 2ae1d8d: Added: `/event add-channel` adds a voice channel to a draft or active event as a sub channel, renames it when asked and posts notices in the thread, the sub channel and the Main channel (AV4-32).
- f75f6b3: Added: The Event Ping button pings the event role once per event and is disabled once sent (AV4-33).
- 3635ee6: Added: **End Event** ends an active event, caps attendance at its duration, saves the default review decisions and posts the review message; reviews v3 ended are made ready on startup (AV4-40).
- 6525ade: Added: The event review message lists attendees ten per page with paging, and event operators set each attendee's merit decision from its button (AV4-41).
- c1fee95: Added: **Submit With Merits** and **Submit Without Merits** finalize an event review, saving attendance and host awards, updating badge roles and sending promotion DMs (AV4-42).
- 131f50c: Added: `/staff medals give` gives a medal role to one member, or, after a preview and **Confirm**, to everyone with a merit for an event (AV4-43).
- 207b40b: Added: members who join get their badge role back and v3's welcome message, and role changes in Discord update division memberships, the nickname and the badge role, as durable actions (AV4-51).
- f9f6f1a: Added: `/staff member accept` saves a member's base nickname, adds the Initiate role, reconciles their divisions and sets their nickname, as a durable action (AV4-52).
- 272e6ae: Added: `/staff division post-selector` posts the division selection message, whose buttons let a Legionnaire join, switch or leave Navy, Marines or Support, and `/staff division add` and `remove` correct a member's divisions (AV4-53).
- 8113ea2: Added: `/staff nickname set` changes a member's base nickname and syncs it, and `/staff nickname sync` previews or applies computed nicknames for every stored user or one member (AV4-54).
- f087d44: Added: `/ticket name_change` requests a new base nickname in a staff review thread with Approve, Deny and Edit Name (AV4-55).
- 407bd3c: Added: `/dev members sync` and `/dev nickname transform`, previewed then applied, only in the dev guild (AV4-56).
- ed57492: Added: `/staff member migrate` previews an account replacement and, on Confirm, moves the old account's history to the new one, copies its roles and settles divisions, nickname and badges; running it again repairs what is missing (AV4-61).
- 500bf00: Added: once a day the error channel gets one summary of work waiting on a person: drafts never started, events past their planned length, reviews not submitted, name requests and actions left waiting, and how many actions failed (STE-2112).
- c00ce90: Added: the optional `ERROR_PING_ROLE_ID` makes a new problem in the error channel ping that role; repeats, ready and stopping lines and the daily summary do not (STE-2097).
- d123428: Added: Error-channel posts about an action have Retry and Show buttons, and the daily summary has a Cancel button for each stuck action (STE-2113).
- 4951ee1: Changed: A refusal caused by the bot's setup (a missing host merit type, Initiate or selectable division role, or badge role variables) says so, tells the bot's owner in the error channel once, and suggests no step that cannot fix it (STE-2114).
- cd9b148: Added: `/staff status` shows staff privately which version is running and since when, whether the bot is connected to Discord, how many actions are running, queued or waiting, the active events and their last attendance tick, whether background Discord work is paused, the error channel's state and the startup check (STE-2111).
- db9d9c0: Changed: restored v3 behaviour: the startup setup check also reports badge emojis I cannot use, the `/staff merits give` searches match a merit type's code and description and an event's tier, the server owner's `/ticket name_change` is refused with a reason and a next step, and a failed `/event setup` notes why in its thread and archives it (STE-2066).
- e7e8d90: Changed: after Discord gives an unclear answer to Event Ping, the bot checks the ping channel and enables the button again when the ping is not there (STE-2084).
- 153684b: Changed: A reply about a failed, partly done or cancelled action starts with its outcome, ends with its reference and lists its steps in the order they ran; an unexpected error names its cause (STE-2096).
- 02ef125: Added: A "not done" line in a reply now says how to repair it, starting with the merit badge and medal role steps; closed DMs and members who left say "Nothing more to do." (STE-2101).
- 22ba349: Added: With an error channel set, actions that failed or were partly done are posted there, including ones nobody else is told about, with repeats grouped (STE-2103).
- 6e3643d: Added: With an error channel set, a command, button or form that fails unexpectedly, an action that could not be recorded and a member event that could not be recorded are posted there, and the reply says staff were told (STE-2104).
- 2bc5da9: Added: With an error channel set, attendance that could not be confirmed, a tracked channel that no longer exists and a pause of background Discord work are posted there (STE-2105).
- 958cf1f: Added: With an error channel set, a stuck action queue, an action outcome that could not be saved, a gateway down over a minute or a replaced session, and a division refresh or daily cleanup failing three times in a row are posted there (STE-2105).
- 69717b9: Added: The error channel says when a version is ready, when one stops and how many actions it handed back, and when the bot crashes; it stays off until `ERROR_CHANNEL_ID` is set (STE-2106).
- 0545a70: Added: `/staff actions retry` restarts a failed action, keeping the steps it finished, and the original caller gets the result by DM (STE-2107).
- c9bda76: Added: `/staff actions show` lists the steps so far of a queued or running action, each step's items done, failed and left, which attempt it is on, when it carries on, why it last stopped in plain words and how to cancel it, and says how an ended action ended (STE-2108).
- 748bdeb: Added: An action that waits in the queue for more than 5 seconds tells its caller what it is waiting behind, and a button whose action has to wait before retrying sends a private note that later shows the result (STE-2109).
- 180a9c1: Added: After it starts, the bot checks that its channels exist and let it post, and that it can assign every badge and division role, and posts what it finds in the error channel (STE-2110).

### Patch Changes

- ac5c811: Internal: production ignores `DISCORD_FAKE` in its env file, a deploy survives a dropped SSH session and keeps the bot's log lines on the server, a failed old-slot stop prints the command registration step too, and a release deploy skips a version older than the one serving (STE-2041, STE-2047, STE-2048, STE-2064, STE-2072).
- 7dde4c7: Internal: a migration waits at most 30 seconds for the migration lock, `pnpm commands:register` reads `.env`, each checkout gets its own dev database, and first-time setup no longer prints the database URL (STE-2067, STE-2072, STE-2074).
- 2532719: Internal: correct v3 comparisons in the decision log, ADRs and smoke checklist, add cutover checks, and compare the rank parity test against v3's badge floors (STE-2076, STE-2088, STE-2092).
- c0654d0: Fixed: a slow action is no longer run twice, database connections have a connect deadline and keepalive, a cancel just before a DM stops it, a bulk run's last save is recorded correctly, retries after a restart run on time, actions that never started within a day are dropped, a cancelled queued action ends at once with clearer wording, and closed DMs no longer pause background work (STE-2035, STE-2037, STE-2043, STE-2044, STE-2045, STE-2046, STE-2069, STE-2071).
- c64879a: Fixed: End credits an attendance interval that has just come due, the review rounds attendance percentages down and shows "Tracked" for every event the bot tracked, a long channel list no longer stops summary updates, handwritten timestamps use the bot's clock, and startup logs an error when event tiers differ from the code (STE-2082, STE-2085, STE-2086, STE-2087).
- 4897d37: Fixed: attendance is not credited while the gateway is down or from a stale channel list, and the tracker learns of a started event at its commit; Start waits for setup's thread, and a failed setup reports what it left; a review v3 left without attendance warns; a tracking interval under 10 seconds is refused; a missing feedback form URL is logged at startup (STE-2034, STE-2042, STE-2051, STE-2056, STE-2057, STE-2058, STE-2059).
- 2c2086f: Fixed: a member who leaves while a review is being finalized, before their badge role is set, is reported as a warning with their award standing, not as a failure (STE-2065).
- 177c930: Fixed: event medals go only to members finalize awarded and DM only members whose role was confirmed, a medal role the bot cannot manage gets a refusal that names the real causes, the promotion DM after finalize names the badge that award crossed, and Event Ping re-checks the event before every send and shows the button again after a refused send (STE-2083, STE-2084, STE-2089).
- c1a6a45: Fixed: `/staff division add` no longer grants staff, Centurion or Optio roles, the bot refills its member cache after a new gateway session and reconciles role changes of uncached members, migrating a departed account keeps its divisions, merits to a replaced account are refused, and a deleted name-change thread no longer blocks new requests (STE-2023, STE-2024, STE-2025, STE-2026, STE-2027, STE-2032).
- 8f5d46a: Fixed: a member event is retried when the database refuses it briefly; a rejoining member's divisions are checked; a resumed `/staff division add` or `remove` reports what it did; a division added to the table is found without waiting for the hourly reload; role changes that touch no division, badge or divider role and selector presses from non-Legionnaires record nothing (STE-2036, STE-2052, STE-2054, STE-2079, STE-2080).
- a6133a9: Fixed: nickname prefixes break ties by division as v3 did, a nickname sync no longer stops on staff the bot cannot rename or renames members who became staff, `/staff nickname set` checks every stored division, an approved name that is too long says so, rank sync keeps a replaced account badgeless and asks for a rerun after a cancel, and a badge role that is also a division role stops startup (STE-2033, STE-2039, STE-2060, STE-2061, STE-2062, STE-2063, STE-2090).
- 83d72a4: Fixed: `/staff member migrate` refuses a half-written mention, reads both members fresh for its preview, keeps the role warning in a long preview, notes when both accounts have a pending name request, and copies no roles to an account replaced since; name change requests no longer get a second pending request, a stale review message or a wrong recovered thread, and event setup no longer adopts a stray thread of the same name (STE-2077, STE-2078, STE-2091).
- 1b5c129: Fixed: Read commands answer Discord before reading the database, a failed error reply no longer restarts the bot, interactions from other guilds are refused, invalid input names the option, and database errors no longer log or show their values (STE-2019, STE-2038, STE-2040, STE-2049, STE-2050, STE-2070).
- acefde9: Fixed: a member who joins while the bot is starting is welcomed, a stop signal during startup exits at once, and shutdown waits for interactions already being handled (STE-2068).
- 5fd9754: Internal: Scaffold, tooling, CI and `./dev` (AV4-01).
- 7295bb4: Internal: Adopt v3's database as the Drizzle baseline, with our migrate runner, the migration check and per-file test databases (AV4-02).
- 5e3a0d3: Internal: Discord port, FakeDiscord, route definitions, command JSON and the router's ingress (AV4-03).
- aed6575: Internal: Add v4's first additive migration (actions, award points and retry keys, attendance checkpoints, account replacement history, RESTRICT on award and host foreign keys), the reference and dev seeds, and test fixtures (AV4-04).
- 29e6f66: Internal: the app is wired with the division cache, capability checks for staff, event operators and Legionnaires, and a one-statement `ensureUsers`; `./dev fake` boots to ready (AV4-05).
- 9d88b81: Internal: Discord side effects go through an outbound queue that puts interactive replies ahead of bulk work, paces background calls and pauses them on rate limits (AV4-06).
- fcf7389: Internal: Every action is recorded before it runs and goes through a durable engine that retries safe steps, never repeats a DM or new message blindly, resumes after a restart and reports what was and was not done (AV4-07).
- 846d577: Internal: the bot connects to Discord through the live adapter, registers its guild commands, writes a readiness file once ingress is on and stops cleanly on SIGTERM (AV4-08).
- b4fe46c: Internal: awards are saved in one statement keyed by their retry key, totals and merit history read stored points with the type's amount as fallback, and `pnpm db:benchmark` times them on the large seed (AV4-11).
- c5f3a61: Internal: Badge role variables, the badge role plan and reconcile, the badge role check and the "badge earned" DM text (AV4-13).
- f1d9ad9: Changed: the worker starts waiting commands before queued member events and bulk runs, so a command no longer waits behind a burst of role events (AV4-17).
- 1b09a85: Internal: Nickname policy and reconcile, with v3's prefix rules (AV4-50).
- bed4862: Internal: the account replacement store previews and moves a member's history from an old account's user to a new one in one transaction, keeping award totals and attribution, and a second run moves nothing (AV4-60).
- 2cb928d: Internal: writes that name a member by Discord ID resolve an account that was replaced to the user it was merged into, so they land on the new account's history (AV4-62).
- 0b01fdd: Internal: the release workflow keeps the Version Packages PR open, tags each release and publishes the bot's image to GHCR for each release (AV4-80).
- 7b96921: Internal: The deploy pipeline (`deploy/`, `deploy.yml`) upgrades production by overlap once the owner enables it; until then it is inert (AV4-81).
- 7e27d32: Internal: database tests prove that two instances running side by side during an upgrade hand back bulk runs, credit attendance once and record a member join once, and a tracking interval under 60 s now shortens the tracker's startup reload to match (AV4-82).
- 4a3a093: Internal: `deploy.sh` registers the slash commands only after the old slot has stopped, so a failed deploy leaves the old command set in place, and the image includes the reference data the bot needs to start (AV4-83).
- 7da958a: Internal: A deploy that leaves the old slot running fails the deploy job with the command that stops it in the job summary (AV4-84).
- 74d3c04: Internal: one database test runs an event from setup to finalize through the real actions, four duplicate tests are gone, and the docs, ticket statuses and decisions log match the code (AV4-90).
- 2b2ac48: Changed: an optional step that still fails on an action's last attempt is skipped, so a finalize whose member read keeps failing ends partial with the awards saved, naming the badge roles and promotion DMs as not done (AV4-90).
- 20aa0cf: Changed: event and review refusals say what state the event is in and what to do next, a failed Event Ping says who must fix it, and each step of the event and review actions that was not done says how to repair it (STE-2115).
- ca9ae7a: Internal: a test that stops the worker types its result as the number of actions handed back, so `main` typechecks again.
- 00ec792: Changed: member, name, nickname and division refusals use plain words and say what to do next, "already reviewed" says how and by whom, and each of their steps that was not done says how to repair it (STE-2116).
- 6d1cdf3: Internal: research production Postgres hosting and Redis cost for N6 (docs/research/postgres-hosting.md).
- 32f951c: Changed: merit, medal, rank, member migration, action and `/dev` refusals end with what to do next, their optional steps say how to repair them, and a refusal without a next step no longer compiles (STE-2117).
- 8ee95b2: Changed: on an action's last attempt, an optional step that hits a bug is skipped and named in the report, and one still rate-limited after an hour is skipped too, so the steps after it still run and the action ends partly done (STE-2021).
- f86888c: Internal: ADR 0017 records every deliberate change from v3, with a table of old and new command names for staff at cutover (STE-2066).
- d3edaec: Changed: restored v3 behaviour: each badge role change's audit-log reason names its cause, such as "Staff merit badge sync" or "Merit badge sync after manual merit" (STE-2066).
- 8b90db7: Internal: ADR 0018 sets out state machines, the reply standard and the error channel, with an inventory of every flow (STE-2095).
- e3e906e: Internal: Add the error channel's incident reporter and the optional `ERROR_CHANNEL_ID`; nothing posts to it yet (STE-2097).
- 98a9b27: Fixed: When claiming queued actions fails, the bot tries again after 5 seconds, then 30 seconds, then every 2 minutes, instead of waiting up to 15 minutes for the next poll (STE-2098).
- 91b5f3b: Fixed: `/event add-channel` works for an operator the bot has never saved, and someone it cannot find in the server is told to ask another operator (STE-2099).
- ce9914c: Fixed: When an option's suggestion list cannot be loaded, it shows one entry saying so instead of an empty list, and picking that entry is refused (STE-2100).
- 1cd0313: Changed: An out-of-date button now says to run the command again for a current one, an unknown command says to restart Discord to refresh the command list, and a request Discord refuses says nothing was changed. When Discord fails, "Try again in a minute." is offered only for a rate limit or Discord not responding, and a suggestion list that fails for a reason other than a delay no longer says to try again (STE-2102).
- 7214a7c: Internal: A failed action can be reopened, keeping its finished steps, for the coming `/staff actions retry` command (STE-2107).
- d34dede: Internal: one outcome module decides what an ended action means (refusal, retryable, needs attention, posted, cause wording) for replies, retries, incidents and `/staff actions show` (STE-2134).
- e089db9: Internal: The review message joins the tracking thread module, and End and resync move to the review feature so events no longer imports review (STE-2135).
- fe0d111: Internal: Event handlers update the summary and post timeline lines through one tracking thread module (STE-2135).
- f8dddb2: Fixed: `/staff nickname sync` no longer reports "Confirm: done." when every nickname write failed and nothing was confirmed (STE-2136).
- 0f08f9b: Internal: one `settle` loop reconciles badge roles, nicknames and the medal role, in place of five copies (STE-2136).
- a2b6120: Internal: The tracker and End take and credit an attendance sample through one module (STE-2137).
- 849bdee: Internal: member-event intake and the housekeeping timers move out of `createApp` and `main.ts` into their own modules (STE-2138).
- 672250c: Internal: the start, stop and crash order moves out of `main.ts` into one process lifecycle module with a stop-order test (STE-2138).
- 363b310: Internal: The name, merit, division, medal, replacement and rank buttons build and read their custom IDs through one control each (STE-2139).
- fc974f2: Internal: The event, review and action buttons build and read their custom IDs through one control each (STE-2139).
- d4af7b9: Fixed: A merit history entry clips a long name or reason at its limit instead of two characters past it; message helpers are shared from one module (STE-2139).
- f6ac7d6: Internal: describe the PR and review workflow with GitHub and gh only, and let docs, chore, ci, build, test and style PR titles leave out the ticket key.
