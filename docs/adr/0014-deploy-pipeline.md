# 0014: Merging the version PR deploys; the pipeline ships inert

Status: accepted 2026-12-08. The production VPS and database stay untouched until the owner (Spacesai1or) authorises cutover.

## Context

The owner wants release and deploy to production automated. v3 runs on one VPS with Docker Compose. v4 needs one container and an external Postgres.

## Decision

### Pipeline

`.github/workflows/release.yml`, on push to `main`:

1. `changesets/action` ([ADR 0013](0013-versioning-and-release.md)).
2. If a release was published: build and push the image.
3. `deploy` job, which calls `.github/workflows/deploy.yml` in the GitHub environment `production`: copy `deploy/compose.prod.yaml` and `deploy/deploy.sh` to the VPS over SSH and run `deploy.sh <version>`. Setup and the owner's checklist: [deploy/README.md](../../deploy/README.md).

`deploy.sh` performs the upgrade of [ADR 0015](0015-zero-downtime-upgrades.md): pull the image, run migrations with the new image, start the new container beside the old one, wait until it is healthy, stop the old one, then register the new version's slash commands. If any step before stopping the old container fails, it removes the new container and exits non-zero; the old version keeps serving.

Rollback is the same workflow, `deploy.yml`, started by hand (`workflow_dispatch`) with an earlier version. It is safe because migrations are expand-only ([ADR 0005](0005-schema-adoption.md)).

On the VPS: `/opt/arbiter-v4/` with `compose.yaml`, `.env` and `deploy.sh`. Docker is the only requirement. Logs are the container's JSON stdout with rotation. v3's containers, Redis and observability stack are not touched by this pipeline.

### Inert until authorised

Two independent gates keep the `deploy` job from running:

- It runs only when the repository variable `DEPLOY_ENABLED` is `true`. It is unset.
- The `production` environment has no secrets, accepts deployments only from `main`, and requires the owner's approval for every run.

Until both change, a release builds and publishes an image and stops there. Afterwards, merging the version PR starts the deploy, which waits for the owner's approval on `production` before it runs; approval stays on every run unless the owner removes it. The script is rehearsed before then on a local Docker host, with a throwaway database and the bot in fake mode (AV4-81), and for real in the dev guild (the smoke test's upgrade drill).

### What the owner provides at cutover

| Item                                                                 | Where it goes                                   |
| -------------------------------------------------------------------- | ----------------------------------------------- |
| VPS host name, a deploy user in the `docker` group, its SSH private key, the host's key | `production` environment secrets `DEPLOY_HOST`, `DEPLOY_USER`, `DEPLOY_SSH_KEY`, `DEPLOY_KNOWN_HOSTS` |
| A token that can pull the private image (`read:packages`)            | `docker login ghcr.io` on the VPS               |
| Production `.env` (v3's file with the lines listed in [ADR 0009](0009-config.md) removed) | `/opt/arbiter-v4/.env` on the VPS  |
| `RELEASE_TOKEN` so the version PR runs CI                            | repository secret                               |
| `DEPLOY_ENABLED=true`, last (the approval rule and the `main`-only branch policy on `production` are already set) | repository variable |

The first production start (stopping v3, adopting the database, starting v4 on the production token) is the slice 8 cutover runbook, not this pipeline.

## Consequences

- After cutover, the release process is merging the version PR and approving its deploy.
- No production secret exists in the repository or its settings until the owner adds it.
