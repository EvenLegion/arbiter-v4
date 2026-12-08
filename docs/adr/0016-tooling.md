# 0016: Tooling, in one package

Status: accepted 2026-12-08. The tooling below is the owner's (Spacesai1or) direction: the same setup as their other TypeScript projects, so the same commands, files and rules work everywhere. The single-package call is part of the v4 design.

## Context

Arbiter is one bot. A pnpm workspace of apps and shared packages would suit several consumers of a database or env package; here there is one.

## Decision

### One package at the repository root

No `apps/` and no `packages/`. With one consumer, a workspace would add a manifest, exports, a tsconfig and a recursive typecheck per package and enforce nothing that lint does not already enforce.

The folders are laid out so that moving them into packages later is a rename: `src/db/` holds `schema`, `migrate.ts`, `testing/global-setup.ts` and `testing/test-database.ts`, and `src/config.ts` with `scripts/check-env-example.ts` holds the env handling.

`pnpm-workspace.yaml` is kept, without a `packages:` list, to hold the `catalog:` of versions and pnpm's settings. AV4-01 confirms `catalog:` resolves in a single-package repository; if it does not, versions are pinned exactly in `package.json`.

### The setup

| Area          | Choice                                                                                                                                                                                                                                                             |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Runtime       | `.nvmrc` `26.13.1`, `engines.node` `>=26.13.1 <27`, `packageManager` `pnpm@12.23.0`, ESM, Node runs `.ts` files directly                                                                                                                                           |
| Versions      | Every version in the `catalog:`: typescript 7.0.2, vitest 5.1.2, oxlint 1.95.0, oxlint-tsgolint 7.0.2009, prettier 3.10.1, lint-staged 17.6.2, drizzle-orm 0.45.4, drizzle-kit 0.31.11, pg 8.23.1, `@changesets/cli` 3.0.3. Dependency install scripts stay off |
| TypeScript    | `tsconfig.base.json` holds the compiler settings; `tsconfig.json` extends it                                                                                                                                                                                                          |
| Lint          | `oxlint --type-aware --deny-warnings`. `.oxlintrc.json` enables type-aware rules, including no floating or misused promises. `lint/plugin.ts` holds `arbiter/no-comments`, `arbiter/no-direct-env` and `arbiter/discord-js-only-in-live`. Each rule has a test in `lint/` |
| Format        | prettier with `.prettierrc.json` `{}`; `.prettierignore` lists the lockfile, `*.md`, `db/v3-baseline/` and generated migrations; lint-staged; `.githooks/pre-commit`; `scripts/install-hooks.ts` run by `prepare`                                                  |
| Tests         | vitest with projects `unit` and `db`; the database helpers of [ADR 0010](0010-testing.md); `DB_TEST_ADMIN_URL`                                                                                                                                                     |
| Env           | `.env.example` and `scripts/check-env-example.ts` behind `pnpm check:env`                                                                                                                                                                                          |
| Postgres      | `compose.yaml` with a fixed project name, the image pinned by digest, durability off, and its own port (54329)                                                                                                                                                     |
| Release notes | `.changeset/` with the note rules of [ADR 0013](0013-versioning-and-release.md)                                                                                                                                                                                    |
| Script names  | `typecheck`, `lint`, `format`, `format:check`, `test`, `check:env`, `db:setup`, `db:generate`, `check`, `changeset`                                                                                                                                                |
| CI            | One `check` job: install, format check, lint, env check, migration check, typecheck, tests. Actions pinned by commit, `pnpm install --frozen-lockfile --ignore-scripts`, a concurrency group that cancels older runs, read-only permissions, `TZ: UTC`, and a shell lint step |
| Docs          | `AGENTS.md`, `CLAUDE.md` containing `@AGENTS.md`, `CODING_STANDARDS.md`, `GLOSSARY.md`, `docs/adr/`                                                                                                                                                                |

`arbiter/no-comments` means code carries no comments, and a reason goes in an ADR or a README beside the code.

### Other choices

- **CI runs on GitHub-hosted `ubuntu-latest`** with a Postgres service container.
- **No build step.** Nothing is bundled. `pnpm check` is `format:check`, `lint`, `check:env`, `check:migrations`, `typecheck`, `test`.
- **zod, not Effect**, for config and action inputs. The bot is plain async TypeScript.
- **Table and column names follow v3** ([ADR 0005](0005-schema-adoption.md)), not `snake_case`.
- **The version PR is opened by the Changesets action**, not by a local script (ADR 0013).
- **`./dev`** wraps `docker compose up -d`, `pnpm db:setup` and starting the bot ([ADR 0011](0011-dev-environment.md)).
- **Postgres 17**, the version v3 develops and tests against. It follows production's major version once that is confirmed.

## Consequences

- The commands, files and rules match the owner's other projects, so nothing has to be relearned.
- A tooling upgrade changes the versions above and this ADR in the same PR.
