# 0004: Direct discord.js routing, no framework

Status: accepted 2026-12-08. The owner (Spacesai1or) asked for this to be judged on the first read command; AV4-09 (`/rank`) is that check.

## Context

v3 uses Sapphire: commands, listeners, interaction handlers, scheduled tasks and utilities are loaded from the filesystem, preconditions are named by string, and shared objects hang off a global container. Following one command means opening a dozen files. A framework is acceptable only if it makes the code easier to work in.

## Decision

Use discord.js directly, behind the port of [ADR 0002](0002-discord-port-and-fake.md), with one explicit route table.

- Each feature folder exports its routes. `src/features/index.ts` lists every feature in one array. Nothing is discovered from the filesystem.
- A route declares what it is, who may use it and how it runs:

```ts
export const rank = command({
  name: "rank",
  description: "Your rank and progress to the next one",
  kind: "read",            // read | ui | action  (ADR 0001)
  requires: "member",      // member | staff | eventOperator
  reply: "ephemeral",
  run: async (ix, app) => { ... },
});

export const browseRanks = button({ id: RANK_CONTROLS.browse.route, kind: "read", requires: "member", run: ... });
```

- An `action` route names its action instead of `run`: `action: giveMerit`. The router authorises, acknowledges and records ([ADR 0001](0001-durable-actions.md)).
- A `choose` command has both: `choose(options)` returns the action to record, or `null` to run `run` as a read. `/staff rank sync` previews without `apply` and records one of two actions with it.
- Slash command JSON for registration is generated from the same definitions. All commands are registered to the configured guild only. `/dev` commands are registered only when that guild is the dev guild, and each run checks the guild ID again ([ADR 0009](0009-config.md)).
- Custom IDs are `feature:action[:arg…]`, at most 100 characters, parsed by `src/discord/custom-id.ts`. An unknown custom ID gets an ephemeral "This button is out of date. Run the command again to get a current one.", which is also how v3's old buttons answer after cutover.
- A control defines one family of custom IDs in both directions: `control(route, args)` in `src/discord/control.ts` takes the route and a zod schema for its arguments, usually a tuple, and gives `id(...args)` for the view and `read(args)` for a handler. `read` answers an ID it cannot parse with the same out-of-date reply. An action whose input carries the button's arguments uses the control's `args` schema in its input instead, so a bad ID fails validation before it is recorded. A feature keeps its controls in `controls.ts`; the action buttons on reports, shared by several features, keep theirs in `src/incidents/action-buttons.ts`. The view, the route and the handler all use the same control, so the builder and the parser cannot drift apart. Every button and modal custom ID is built and read through a control; no feature calls `customId` directly. A control whose old parser ignored extra arguments keeps a `.rest(z.string())`, so buttons already posted in Discord still read. The rank and division ladder pages keep their forgiving parse as a schema that turns any arguments into a page, so a page button that cannot be read opens page 1 instead of refusing. Such a forgiving control accepts anything, so it serves read routes only, never an action's input.
- Authorisation happens once, in the router, from `requires`. `staff` means the member holds the role of any `STAFF` division; `eventOperator` means staff, Centurion (`CENT`) or Optio (`OPT`). Action handlers that act on a target re-check only target-specific rules. No command grants these rights: `/staff division add` refuses a `STAFF`, Centurion or Optio division and any division sharing such a role, and those roles are granted by hand in Discord by whoever may manage them there.
- Handlers receive `(ix, app)`. `app` is a plain object: `{ db, discord, config, clock, log, divisions, actions }`. There is no container and no decorators.

A feature is one folder built around these files: `routes.ts` (definitions and read handlers), `actions.ts` (action handlers), `policy.ts` (pure rules), `store.ts` (Drizzle queries), `view.ts` (message payloads), `controls.ts` (its custom IDs), plus tests. A large feature splits one of them into more files of the same kind (`review/end.ts`, `review/finalize-store.ts`). No gateway, presenter, runtime or deps-factory layers.

## Consequences

- One file shows every command and button the bot answers.
- The router is ours: about 260 lines to maintain, unit-tested with plain interaction objects.
- If `/rank` shows the router getting in the way, a framework can replace `src/discord/live/` and the router without touching features, because features depend only on our types.
