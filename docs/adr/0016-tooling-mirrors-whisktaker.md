# 0016: WhiskTaker v4's tooling, in one package

Status: accepted 2026-12-08. Mirroring WhiskTaker v4 is Wyatt's direction. The single-package call is the architect's.

## Context

Wyatt and his agents work in both repositories. The reference is `Spacesai1or/whisk-taker-v4` at `2d32612`. The same commands, files and rules in both mean nothing has to be relearned. WhiskTaker is a pnpm workspace of three apps and shared packages. Arbiter is one bot.

## Decision

### One package at the repository root

No `apps/` and no `packages/`. WhiskTaker has `packages/db` and `packages/env` because three apps share them. Here there is one consumer, so a workspace would add a manifest, exports, a tsconfig and a recursive typecheck per package and enforce nothing that lint does not already enforce.

The folders keep WhiskTaker's shape, so moving them into packages later is a rename: `src/db/` follows `packages/db/src` (`schema`, `migrate.ts`, `testing/global-setup.ts`, `testing/test-database.ts`), and `src/config.ts` with `scripts/check-env-example.ts` does the job of `packages/env`.

`pnpm-workspace.yaml` is kept, without a `packages:` list, to hold the `catalog:` of versions and pnpm's settings. AV4-01 confirms `catalog:` resolves in a single-package repository; if it does not, versions are pinned exactly in `package.json`.

### The same as WhiskTaker

| Area | What is copied |
| ---- | -------------- |
| Runtime | `.nvmrc` `26.13.1`, `engines.node` `>=26.13.1 <27`, `packageManager` `pnpm@12.23.0`, ESM, Node runs `.ts` files directly |
| Versions | Every version in the `catalog:`. Shared tools at WhiskTaker's versions: typescript 7.0.2, vitest 5.1.2, oxlint 1.95.0, oxlint-tsgolint 7.0.2009, prettier 3.10.1, lint-staged 17.6.2, drizzle-orm 0.45.4, drizzle-kit 0.31.11, pg 8.23.1, `@changesets/cli` 3.0.3. Dependency install scripts stay off |
| TypeScript | `tsconfig.base.json` copied unchanged; `tsconfig.json` extends it |
| Lint | `oxlint --type-aware --deny-warnings`. `.oxlintrc.json` with the same plugins (without `react`), categories and promise rules. `lint/plugin.ts` holds `arbiter/no-comments` and `arbiter/no-direct-env`, copied, and `arbiter/discord-js-only-in-live`, new. Each rule has a test in `lint/` |
| Format | prettier with `.prettierrc.json` `{}`; `.prettierignore` lists the lockfile, `*.md`, `db/v3-baseline/` and generated migrations; lint-staged; `.githooks/pre-commit`; `scripts/install-hooks.ts` run by `prepare` |
| Tests | vitest with projects `unit` and `db`; the database helpers of [ADR 0010](0010-testing.md); `DB_TEST_ADMIN_URL` |
| Env | `.env.example` and `scripts/check-env-example.ts` behind `pnpm check:env` |
| Postgres | `compose.yaml` with a fixed project name, the image pinned by digest, durability off, and its own port (54329) |
| Release notes | `.changeset/` with WhiskTaker's note rules ([ADR 0013](0013-versioning-and-release.md)) |
| Script names | `typecheck`, `lint`, `format`, `format:check`, `test`, `check:env`, `db:setup`, `db:generate`, `check`, `changeset` |
| CI | One `check` job with WhiskTaker's step order, actions pinned by commit, `pnpm install --frozen-lockfile --ignore-scripts`, a concurrency group that cancels older runs, read-only permissions, `TZ: UTC`, and a shell lint step |
| Docs | `AGENTS.md`, `CLAUDE.md` containing `@AGENTS.md`, `CODING_STANDARDS.md`, `GLOSSARY.md`, `docs/adr/` |

`arbiter/no-comments` means what it means there: code carries no comments, and a reason goes in an ADR or a README beside the code.

### Different on purpose

- **CI runs on GitHub-hosted `ubuntu-latest`** with a Postgres service container, not on the self-hosted runner.
- **No build step.** Nothing is bundled. `pnpm check` is `format:check`, `lint`, `check:env`, `check:migrations`, `typecheck`, `test`.
- **zod, not Effect**, for config and action inputs. WhiskTaker's API is written in Effect; the bot is plain async TypeScript.
- **Table and column names follow v3** ([ADR 0005](0005-schema-adoption.md)), not `snake_case`.
- **The version PR is opened by the Changesets action**, not by a local script (ADR 0013).
- **`./dev`** wraps `docker compose up -d`, `pnpm db:setup` and starting the bot ([ADR 0011](0011-dev-environment.md)). The commands underneath have WhiskTaker's names.
- **Postgres 17**, the version v3 develops and tests against, where WhiskTaker uses 18. It follows production's major version once that is confirmed.
- Not copied: Clerk, Playwright, the UI packages, the tenancy migration runner, Terraform, the runner and worktree scripts.

## Consequences

- Someone who knows one repository can run, check and release the other.
- A tooling upgrade is made in WhiskTaker first and copied here.
