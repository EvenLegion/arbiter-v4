# Coding standards

Judgement calls for review. Rules that a tool can check belong in the linter, a test or CI instead.

## Guards prove they can fail

Every check that guards something (a lint rule, a migration check, a refusal to seed, a "this must never happen" test) comes with a case showing it fails when it should. A check that has never gone red proves nothing.

## Deleting things keeps what it did not create

A script that drops a database, removes a container or deletes rows acts only on what it can prove is disposable: a database whose name starts with `arbiter_dev` or the test prefix, a test database older than the sweep age. The decision is a pure function with a test for each path that deletes; the I/O around it stays thin.

## The durable write comes first

Only an action handler changes Postgres or Discord. It commits its durable write first, through `ctx.commit`, in one transaction that also records the step on the action. The write is keyed by a retry key, a dedupe key, a unique constraint or a compare-and-set, so that running the handler twice writes once, and a crash after the commit resumes at the next step instead of being refused by its own state check. Discord effects follow as steps. A handler that touches Discord before it commits can crash with the member told something the database does not know ([ADR 0001](docs/adr/0001-durable-actions.md)).

An action's input is validated with zod and stays backward compatible: new fields are optional, and a breaking change gets a new kind name, because an older instance may still be running during an upgrade.

## `retry` or `once`

A step that sets a state (add a role, set a nickname, edit a message) is `retry`: running it again changes nothing. A step a human would notice twice (a DM, a ping, a new message) is `once`: it is recorded before the call and never repeated blindly. When unsure, it is `once`.

## Errors are never swallowed

Refuse a request by throwing `UserError("…", next)` with a message the caller can act on: what stopped it, then the way forward, or `NOTHING_MORE` ("Nothing more to do."). `next` is required (D650); a refusal shared between places is a `Refusal` pair, spread into the constructor. A catch rethrows, classifies, or records a step failure; it never continues as if nothing happened. A failure message says what was done and what was not.

## Count statements

Production bills per SQL statement. Write many rows in one statement, never query inside a loop over members or items, and reuse `meritTotals`, `ensureUsers` and the division cache. Use the Drizzle query builder; raw SQL is for migration backfills and the two places the ADRs name. A new poll or heartbeat needs an ADR.

## Nothing depends on being the only process

Two instances run side by side during every upgrade ([ADR 0015](docs/adr/0015-zero-downtime-upgrades.md)). Correctness comes from Postgres: unique keys, compare-and-set, row locks ([ADR 0008](docs/adr/0008-postgres-locks.md)). An in-memory lock, flag or cache may make things faster but never makes them correct.

## Discord goes through the port and the queue

Message payloads are plain objects typed with `discord-api-types/v10`. A new port method lands in the port, FakeDiscord and the live adapter in the same PR, with a line on the smoke checklist. The live adapter holds no logic. Bulk actions use `ctx.discord` as given (background priority) and never sleep to pace calls; the outbound queue does that ([ADR 0003](docs/adr/0003-outbound-queue-and-rate-limits.md)). Custom IDs are `feature:action[:arg…]`, at most 100 characters.

## Rules are pure, handlers are thin

A rule goes in `policy.ts` and takes plain values. A message payload is built in `view.ts`. Time comes from `app.clock` and config from `app.config`; features use no `Date.now()`, timers or `process.env`. This is what lets a small suite cover the logic ([ADR 0010](docs/adr/0010-testing.md)).

## Migrations only add

Until rollback to v3 is retired, a migration only adds ([ADR 0005](docs/adr/0005-schema-adoption.md)). Never edit an applied migration. One migration PR is open at a time. New tables and columns follow v3's naming: PascalCase tables, camelCase columns, `timestamp(3)` in UTC.

## Small and named

Names come from the [glossary](GLOSSARY.md). Files are kebab-case and stay under about 300 lines. No new runtime dependency and no new service without an ADR.
