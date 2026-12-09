# 0011: One command to a working dev environment

Status: accepted 2026-12-08.

## Context

Following v3's README does not produce a running bot: it needs Redis, Postgres, a seed, a Prisma generate and workspace builds. The owner (Spacesai1or) wants a dev environment that is trivial to start, including a mode that needs no Discord credentials.

## Decision

`./dev` at the repo root takes a fresh clone to a running bot. It is a short bash script over the package scripts of [ADR 0016](0016-tooling.md); each step is safe to repeat.

| Command       | What it does                                                                                                                                                          |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `./dev`       | Checks Node (`.nvmrc`) and pnpm, runs `pnpm install`, `docker compose up -d`, creates `.env` from `.env.example` if missing, runs `pnpm db:setup`, registers the guild's slash commands, then starts the bot. |
| `./dev fake`  | The same, with `DISCORD_FAKE=1`: the bot boots on FakeDiscord. No credentials needed.                                                                                  |
| `./dev test`  | Makes sure Postgres is up, then `pnpm test`.                                                                                                                           |
| `./dev reset` | Drops and rebuilds this checkout's dev database.                                                                                                                       |
| `./dev down`  | Stops the Postgres container.                                                                                                                                          |

### Postgres: Docker Compose by default, any Postgres by URL

- `compose.yaml` runs Postgres 17, pinned by digest and with durability off, on `localhost:54329` under the fixed project name `arbiter-dev`, so every checkout and worktree on the machine shares one server. CI uses the same image.
- `pnpm db:setup` creates this checkout's dev database (`arbiter_dev_<branch slug>_<checkout hash>`, written into `.env` when it is created), migrates it and seeds it. It refuses any database whose name does not start with `arbiter_dev`. Test runs create and drop their own databases ([ADR 0010](0010-testing.md)).
- To use Homebrew or any other Postgres 17, set `DATABASE_URL` and `DB_TEST_ADMIN_URL`. `./dev` starts Docker only when `DB_TEST_ADMIN_URL` is unreachable. There is no second scripted path to maintain.
- The bot runs on the host with `node --watch src/main.ts`. Node runs TypeScript directly; there is no build step and no code generation.
- `pnpm check` needs no `.env`: tests build their config in code.

### Without credentials

`DISCORD_FAKE=1` makes `main.ts` use FakeDiscord in place of the live adapter. The bot boots, migrates, starts the worker and the tracker and reports ready, and nothing reaches Discord. It exists to prove boot, shutdown and the deploy script without a token. It is not a way to try commands: there is no console and no simulated guild. A missing `DISCORD_TOKEN` without `DISCORD_FAKE=1` is a startup error, and the production Compose file sets `DISCORD_FAKE=0` over whatever `.env` holds, so production can never come up healthy on the fake (STE-2041). The rehearsal turns it on in its own `compose.override.yaml`.

### Seed

The seed loads reference rows, the dev guild's division role IDs ([ADR 0009](0009-config.md)), and a small deterministic set of members, awards and events that covers every badge level. `pnpm db:setup --large` builds a production-sized set for the benchmark in AV4-11.

## Consequences

- A new contributor or agent needs Node, pnpm and Docker, and runs one command.
- Docker must be running for the default path. Agents working in parallel share the one server and cannot collide.
- Trying a command by hand needs the dev guild.
