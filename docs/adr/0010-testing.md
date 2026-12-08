# 0010: Test the guarantees; keep CI to a couple of minutes

Status: accepted 2026-12-08. The scope is Wyatt's: "don't go overboard on testing, we want CI to remain nimble and we don't want to overengineer a testing framework to mock Discord."

## Context

v3 mocks discord.js and Prisma module by module (152 `vi.mock` calls), and its integration runner exits successfully when Docker is missing. The opposite mistake is a simulated Discord with a test per command: slow to build, slow to run, and still not Discord.

## Decision

Tests follow guarantees, not commands. There are three ways to verify something, and each thing is verified one way.

| Way | File | For | Examples |
| --- | ---- | --- | -------- |
| Unit test | `*.test.ts` | A rule that can be wrong on its own | Rank floors, the attendance threshold, nickname building, name validation, the action state machine, error classification and backoff, the `retry` and `once` step rules, ingress order, outbound queue ordering, custom IDs |
| Database test | `*.db.test.ts` | A guarantee only Postgres can prove: a unique key, a compare-and-set, a lock, a multi-row statement, a migration | The baseline and adoption, award retry keys, statement counts of batched writes, queue claiming and leases, the tick statement, channel reservation, event and review transitions, account replacement |
| Smoke checklist | [dev-guild-smoke-test.md](../plan/dev-guild-smoke-test.md) | Everything real Discord decides | Each command end to end, permissions, rate limits, rendering, the live adapter |

### What gets a test

- A new rule in `policy.ts`: a unit test, as a table of cases.
- A new guarantee in a store (a retry key, a compare-and-set, a lock, a batched statement): one database test of that guarantee, which includes running it twice.
- The action engine's guarantees (resume, skip finished steps, `once` becomes `unknown`, backoff, partial results) are tested once, in the engine, with sample actions. Features do not repeat them.
- A bug fix: the test that would have caught it.

### What does not

- Routes, views, message text, and handlers that only compose tested functions.
- The live adapter. It has no logic; types and the smoke checklist cover it.
- There is no per-command suite and no coverage target. A ticket's **Tests** list is the whole list.

### Test doubles

- [FakeDiscord](0002-discord-port-and-fake.md), a small recorder of the port, and a clock whose `now()` the test sets. Waiting code is tested with vitest's fake timers.
- An interaction in a test is a plain object with recording response functions (`src/testing/interaction.ts`).
- No `vi.mock` of discord.js, the database or our own modules.

### Database tests

- They follow WhiskTaker's `packages/db/src/testing`: a global setup migrates and seeds one template database per run (named by a hash of the migrations), sweeps stale test databases, and each test file clones the template. The server comes from `DB_TEST_ADMIN_URL`, which defaults to the Compose server.
- `createTestApp()` wires the app as `main.ts` does, with that database, FakeDiscord and the settable clock. `await app.actions.drain()` runs queued actions inline. Calling it twice on one database gives two instances, which is all the overlap tests of [ADR 0015](0015-zero-downtime-upgrades.md) need.
- `db.statements()` counts SQL statements. It is asserted where batching is the guarantee: `ensureUsers`, the bulk item flush, the tick, finalization, account replacement.
- They fail, never skip, when Postgres is unreachable.

### CI budget

CI is one job, `pnpm check`: format check, lint, the check scripts, typecheck, unit tests, database tests. It should finish in about two minutes, with the database suite under one. No image build, container start or end-to-end run happens on a pull request. A test that takes more than two seconds is fixed or deleted.

## Consequences

- A mistake in how a handler composes tested parts is not caught by CI. It is caught by the smoke checklist, which makes the dev guild credentials more important: until they exist, command wiring is checked only by types and review.
- Reviewers do not ask for tests beyond this ADR ([AGENTS.md](../../AGENTS.md), "Review guidelines").
