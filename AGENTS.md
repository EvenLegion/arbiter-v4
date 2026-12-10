# Working in Arbiter v4

Arbiter is the Even Legion Discord bot: one TypeScript process, discord.js, Postgres through Drizzle. v4 rewrites v3 (`EvenLegion/Arbiter@26a28b4`) on v3's database, keeping what members and staff see.

Read before your first change:

1. This file and [CODING_STANDARDS.md](CODING_STANDARDS.md).
2. [GLOSSARY.md](GLOSSARY.md). Use its words in code, tests and messages.
3. [docs/adr/](docs/adr/): short decisions, numbered. [0001](docs/adr/0001-durable-actions.md) is the core.
4. Your ticket in [docs/plan/tickets.md](docs/plan/tickets.md), and [docs/workflow.md](docs/workflow.md) for how work moves from idea to production.

[docs/research/v3-deficiencies.md](docs/research/v3-deficiencies.md) explains why the design is what it is. It is background, not required reading.

## Development

Needs Node 26 (`.nvmrc`), pnpm and Docker. The tooling is set out in [ADR 0016](docs/adr/0016-tooling.md).

```sh
./dev          # install, start Postgres, create .env, set up the database, start the bot
./dev fake     # the same on FakeDiscord: boots with no credentials, reaches nothing
./dev test     # make sure Postgres is up, then run every test
```

Details and other Postgres setups: [ADR 0011](docs/adr/0011-dev-environment.md). Scripts live in the root `package.json`:

| Command            | Does                                                                                 |
| ------------------ | ------------------------------------------------------------------------------------ |
| `pnpm check`       | Everything CI runs: format check, lint, env check, migration check, typecheck, tests |
| `pnpm test`        | Every test. `pnpm test --project unit` leaves out the database tests                 |
| `pnpm format`      | Format with prettier. The pre-commit hook formats staged files                       |
| `pnpm db:setup`    | Create this checkout's dev database, migrate it, seed it                             |
| `pnpm db:generate` | Generate a migration after editing `src/db/schema/`                                  |

`pnpm check` needs Postgres and no `.env`. No test needs Discord credentials.

## Layout

One package, no workspace.

```
src/
  main.ts              composition root: config, db, Discord, router, worker, tracker
  process-lifecycle.ts start, stop and crash order; signals and the ready file
  register-commands.ts registers the guild's slash commands; run by ./dev and deploy.sh, not at boot
  app.ts               the App object handlers receive: { db, discord, config, clock, log, divisions, actions }
  housekeeping.ts      timers an instance runs once live: daily prune and summary, hourly division reload
  member-event-intake.ts  member joins and role changes from Discord into recorded actions
  config.ts            the only reader of process.env
  db/                  schema/, client.ts, migrate.ts, testing/
  discord/             port.ts, interactions.ts, router.ts, custom-id.ts, control.ts, message-parts.ts, outbound-queue.ts, fake.ts
    live/              the only folder that imports discord.js
  actions/             machine.ts, store.ts, worker.ts, steps.ts, items.ts, report.ts, errors.ts
  features/
    index.ts           the list of every feature's routes and actions
    <feature>/         routes.ts, actions.ts, controls.ts, policy.ts, store.ts, view.ts, *.test.ts, *.db.test.ts
  testing/             createTestApp, fixtures, interaction
  *.db.test.ts         tests that run the whole app: lifecycle, overlap, startup window
db/
  v3-baseline/         v3's migrations, verbatim. Never edit.
  migrations/          Drizzle migrations
  seed/
lint/                  our oxlint rules and their tests
scripts/               check-env-example.ts, check-migrations.ts, check-pr-title.ts, db-setup.ts, benchmark.ts, release/
deploy/                compose.prod.yaml, deploy.sh, rehearse.sh, failure-summary.sh, README.md
.changeset/            release notes
docs/
```

Features: `rank`, `merits`, `badges`, `events`, `review`, `medals`, `members`, `divisions`, `nicknames`, `names`, `replacement`, `dev`, `admin` (`/staff actions`).

The **End Event** button (`event.end`) and `/staff event resync` (`event.resync`) live in `review/`, not `events/`, because they open and repair the review. `review/` imports `events/`; `events/` never imports `review/`.

## Rules

Lint and CI enforce these; do not work around them:

- `discord.js` is imported only under `src/discord/live/`. Elsewhere use the port.
- `process.env` is read only in `src/config.ts`.
- No floating or misused promises. No comments in code: a reason goes in an ADR or a README beside the code.
- Migrations only add, unless they carry a `-- contract:` header.
- Every pull request adds a release note and has a Conventional Commit title.

The rules a tool cannot check are in [CODING_STANDARDS.md](CODING_STANDARDS.md). The ones that matter most:

- Only an action handler changes Postgres or Discord, and it does its durable write first, through `ctx.commit`, keyed so that running it twice writes once.
- A Discord call a human would notice twice is a `once` step. Everything else is a `retry` step.
- Never catch an error to continue.
- Count SQL statements. Never query inside a loop over members.
- Nothing may depend on being the only process.

## Tests

Tests follow guarantees, not commands ([ADR 0010](docs/adr/0010-testing.md)). CI stays at about two minutes.

- A rule in `policy.ts` gets a unit test. A guarantee only Postgres can prove (a retry key, a compare-and-set, a lock, a batched statement, a migration) gets one database test, which runs it twice.
- Routes, views, message text, the live adapter and handlers that only compose tested functions get no test. Your ticket's **Tests** list is the whole list; do not add a suite per command.
- What only Discord can prove goes on the [smoke checklist](docs/plan/dev-guild-smoke-test.md): add a line for each new command and port method.
- The only test doubles are FakeDiscord (a recorder of the port) and a settable clock. No `vi.mock` of discord.js, the database or our modules.
- A bug fix starts with a failing test. Tests fail when Postgres is unreachable; they never skip.

## Pull requests

- One ticket per PR. Title in Conventional Commits with the ticket key: `feat(merits): add /staff merits give (AV4-14)`. `feat`, `fix`, `perf` and `refactor` need the key, an `AV4-n` plan ticket or an `STE-n` audit ticket; `docs`, `chore`, `ci`, `build`, `test` and `style` may leave it out.
- Add a release note in `.changeset/` (rules in `.changeset/README.md` and [ADR 0013](docs/adr/0013-versioning-and-release.md)): one line starting `Added:`, `Changed:`, `Fixed:`, `Removed:` or `Internal:`, with `minor` for visible new behaviour and `patch` otherwise. Never `major`.
- Aim for about 400 changed lines, not counting the lockfile and generated migration files. Over 700, split it.
- The body says what changed and why, how it was verified (the commands you ran and what you saw), and any decision you made that the ADRs and ticket did not settle. Add such decisions to [docs/plan/decisions-for-owner.md](docs/plan/decisions-for-owner.md) in the same PR.
- `pnpm check` passes before you open the PR. After opening it, follow CI and reviews on the PR page, or with `gh pr checks <n>` and `gh pr view <n> --comments`.
- Fix or answer every review finding: reply on its thread on GitHub and resolve it. After pushing a fix, ask Codex for a re-review by commenting `@codex review` on the PR. Maintainers may use their own tooling for these steps.
- When behaviour changes, update the glossary, the ADR and the smoke checklist in the same PR.
- A change of member- or staff-facing behaviour from v3 also adds a line to [ADR 0017](docs/adr/0017-changes-from-v3.md).
- Do not merge your own PR. A maintainer merges when CI is green and Codex reports no major issues on the latest commit; architecture-sensitive PRs also get an architecture review ([ADR 0012](docs/adr/0012-automated-code-review.md)).

## Hard limits

- Never connect to the production database or VPS. Never add a production secret to the repository, its settings or a workflow.
- v3 is a read-only reference: a local checkout of `EvenLegion/Arbiter` at `26a28b4`. Read it for behaviour; do not copy its structure and never modify it.
- When a ticket and v3 disagree, the ticket wins. When neither settles a question and the answer is reversible, decide, and log it in `decisions-for-owner.md`. Otherwise ask in the PR or open a GitHub issue.

## Review guidelines

For Codex, Claude and human reviewers. Give each finding its priority, the file and line, the concrete failure and the fix. When nothing is P0 or P1, say so in one line.

Flag these as **P0** (must fix before merge):

- **Lost or duplicated work.** A state change outside an action handler. Work done before the interaction is acknowledged. An action recorded after a failed acknowledgement. A durable write without an operation key (`retryKey`, `dedupeKey`, a unique constraint, or compare-and-set), so that running the handler twice writes twice.
- **Unsafe retries.** A DM, ping or new message in a `retry` step. A `once` step not recorded before its call. A step that is not safe to run again after a crash. A state-changing transaction outside `ctx.commit`, so that a crash after it cannot resume. A Discord artifact created before the write that reserves its place.
- **Swallowed errors.** An empty catch, a catch that logs and continues, `.catch(() => undefined)`, a floating promise, a failure that never reaches the action's report.
- **State machine violations.** An action status changed anywhere but the store's transition function. An event or name-change state changed without compare-and-set or the row lock. A review decision that flips instead of setting a target.
- **Unsafe migrations.** A drop, rename, type change, `SET NOT NULL`, new value on a v3 enum, or a unique index v3 could violate, without a `-- contract:` header. An edit to an applied migration or to `db/v3-baseline/`. A backfill that is not safe to re-run.
- **Single-process assumptions.** Correctness that depends on an in-memory lock, flag or cache, or on only one instance running.
- **Secrets and production.** Any production credential, host or connection string. Any code path that seeds or resets a database it did not create.

Flag these as **P1** (fix or justify):

- **Statement count.** A query or write inside a loop over members or items. A per-member write where a multi-row statement works. A new poll or heartbeat.
- **Rate limits.** A Discord side effect that bypasses the port or the outbound queue. A sleep used for pacing. A bulk action using interactive priority. A bulk action that touches members who need no change.
- **Port boundary.** A port method missing from the fake or the live adapter. Logic in the live adapter. FakeDiscord growing into a simulation of Discord.
- **Missing guarantee test.** A new policy rule with no unit test. A new retry key, compare-and-set, lock, batched statement or migration with no database test. A `vi.mock` of discord.js, the database or our own modules. A test that can skip, sleeps, or takes more than two seconds.
- **Reports.** A failure message that does not say what was and was not done. A `UserError` the caller cannot act on.
- **Parity.** Member-facing behaviour that differs from v3 without a line in the ticket or in `decisions-for-owner.md`.
- **Compatibility.** A breaking change to an action's input under the same kind name. A route whose old and new meanings cannot both be valid for a few seconds during an upgrade.
- **Scope.** Changes outside the ticket. A new dependency or service without an ADR. A release note whose bump or text does not match the change.

Do not ask for more tests than the "Missing guarantee test" line names. Routes, views, message text, the live adapter and handlers that only compose tested functions are deliberately untested: Discord behaviour is verified by the smoke checklist, and CI is kept to about two minutes ([ADR 0010](docs/adr/0010-testing.md)). Do not ask for a test per command, a coverage number, or end-to-end tests.

Do not comment on formatting or style the linter accepts.
