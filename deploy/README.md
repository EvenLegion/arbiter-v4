# Deploy

How a release reaches production ([ADR 0014](../docs/adr/0014-deploy-pipeline.md)) and how an
upgrade avoids downtime ([ADR 0015](../docs/adr/0015-zero-downtime-upgrades.md)).

| File                | What it is                                                                       |
| ------------------- | -------------------------------------------------------------------------------- |
| `compose.prod.yaml` | The bot's service. It lives on the VPS as `/opt/arbiter-v4/compose.yaml`.        |
| `deploy.sh`         | The upgrade by overlap. It lives on the VPS as `/opt/arbiter-v4/deploy.sh`.      |
| `rehearse.sh`       | Runs `deploy.sh` on your local Docker against a throwaway Postgres, in fake mode. |
| `failure-summary.sh` | Turns a failed `deploy.sh` run's output into the deploy job's summary.          |

## The pipeline is inert

Merging the version PR tags a release and pushes the image to GHCR. The `deploy` job in
`.github/workflows/release.yml` then calls `.github/workflows/deploy.yml`, which does nothing until
both gates open:

1. The repository variable `DEPLOY_ENABLED` is `true`. It is unset, so the job is skipped.
2. The `production` environment requires the owner's approval for every run, accepts deployments
   only from `main` (a custom deployment branch policy), and will hold the secrets. It holds none yet.

Once both are open, merging the version PR starts the deploy, which then waits for the owner to
approve it on `production`. Approval stays on every run unless the owner removes it.

No production host, user, key or database URL is in this repository or its settings.

## What the owner (Spacesai1or) provides at cutover

| Item                                                                         | Where it goes                                                              |
| ---------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| The VPS host name                                                            | `production` environment secret `DEPLOY_HOST`                              |
| A deploy user in the `docker` group, with write access to `/opt/arbiter-v4/` | `production` environment secret `DEPLOY_USER`                              |
| That user's SSH private key (its public key in the user's `authorized_keys`) | `production` environment secret `DEPLOY_SSH_KEY`                           |
| The host's SSH key line, from `ssh-keyscan <host>` checked against the VPS   | `production` environment secret `DEPLOY_KNOWN_HOSTS`                       |
| A token that can pull the private image (`read:packages`)                    | `docker login ghcr.io` as the deploy user on the VPS                       |
| The production `.env` (v3's file without the lines ADR 0009 removes), plus `EVENT_FEEDBACK_FORM_URL` set to v3's link ending `&usp=pp_url&entry.85184095={event}` (D294), and `ERROR_CHANNEL_ID` and `ERROR_PING_ROLE_ID` set to the production staff error channel and tech role (ADR 0018) | `/opt/arbiter-v4/.env` on the VPS, readable only by the deploy user        |
| `RELEASE_TOKEN`, so the version PR runs CI                                   | repository secret                                                          |
| `DEPLOY_ENABLED=true`, last                                                  | repository variable                                                        |

The approval rule and the `main`-only deployment branch policy on `production` are already set.
The owner sets `DEPLOY_ENABLED` last, once everything above is in place.

## First-time VPS setup

As the deploy user, on the VPS:

```sh
docker version && docker compose version     # Docker Engine with the Compose plugin
sudo install -d -o "$USER" -m 750 /opt/arbiter-v4
echo "$TOKEN" | docker login ghcr.io -u <github user> --password-stdin
install -m 600 /dev/null /opt/arbiter-v4/.env  # then fill it in
```

The first deploy copies `compose.yaml` and `deploy.sh` into `/opt/arbiter-v4/`. The first start of
v4 in production replaces v3 and follows the cutover runbook (slice 8), not this pipeline. v3's
containers, Redis and observability stack are never touched here.

## How `deploy.sh <version>` upgrades

The bot runs as one of two Compose projects, the slots `arbiter-v4-blue` and `arbiter-v4-green`.
The slot with a running container is the old one; the other gets the new version.

1. Pull `ghcr.io/evenlegion/arbiter-v4:<version>`, unless the version is `X.Y.Z` and already
   present (release tags are never reused; any other tag, such as `latest`, is always pulled).
2. Run the migrations with the new image (`node src/migrate.ts`). They are expand-only, so the old
   instance keeps working.
3. Start the new slot beside the old one.
4. Wait up to 120 s for the new container's health check (the readiness file). If it exits,
   restarts, turns unhealthy or times out, remove the new slot and exit non-zero: the old slot keeps
   serving.
5. Stop the old slot with SIGTERM and 45 s of grace.
6. Register the new version's slash commands (`node src/register-commands.ts` in the new image).
   A deploy that fails before this step leaves the old command set in place; a rollback registers
   the earlier version's set. If this step fails, the new slot keeps serving with the old set, and
   the script exits non-zero with the command that registers them.

`deploy.sh --dry-run <version>` prints these steps for the current state and changes nothing.
`deploy.sh` holds a lock (`/opt/arbiter-v4/.deploy.lock`, with `flock`) so two deploys never run at
once on the host. It refuses to run when both slots are running, prints each slot's version, and
names the command to stop one, for example:

```sh
cd /opt/arbiter-v4 && ARBITER_VERSION=- docker compose -p arbiter-v4-green down
```

`ARBITER_VERSION` must be set for any `docker compose` command in `/opt/arbiter-v4`, since
`compose.yaml` requires it; its value does not matter for `down`.

Old images are not deleted; remove versions you no longer need with `docker image rm`.

Settings, from the environment, for the rehearsal: `ARBITER_IMAGE` (default
`ghcr.io/evenlegion/arbiter-v4`), `ARBITER_PROJECT` (default `arbiter-v4`) and
`ARBITER_HEALTH_TIMEOUT` (default 120 s, the limit ADR 0015's startup window is built on). Compose
also reads a `compose.override.yaml` beside `compose.yaml`; production has none.

## When a deploy fails

The deploy job fails, so GitHub sends the owner its failure notification, and the job's summary
says what failed with `deploy.sh`'s last lines (`failure-summary.sh`). When the new slot is serving
but the old one did not stop, the summary leads with that and with the command that stops the old
slot, then the command that registers the new version's slash commands, which the deploy did not
reach. Run both on the VPS at once: the two instances overlap until then, and after five minutes the
new one no longer watches for events the old one starts (ADR 0015). The next deploy refuses to run
until one slot is stopped.

The job log holds only `deploy.sh`'s own lines. Everything the commands it runs print (Docker's
output, the migration and command registration runs, and the bot's log lines from a slot that did not
become healthy) stays on the server in
`/opt/arbiter-v4/logs/deploy-<version>-<time>.log` (readable by the deploy user only), whose path the
job log names. `deploy.sh` runs in its own session and writes its output to `logs/run.*` before the
job prints it, so a dropped SSH connection, a cancelled job or a job timeout does not stop a deploy
halfway: read that file to see how it ended.

A deploy started by a release skips a version older than the one serving (`--if-newer`), so two
releases approved out of order cannot roll production back. The job copies its `compose.yaml` and
`deploy.sh` beside the live ones as `.new` files and runs `deploy.sh.new --install`, which moves them
into place under the deploy lock and only once the version check has passed, so a skipped release
leaves the serving version's files alone. A deploy started by hand always deploys
the version given.

## Rollback

Run the **Deploy** workflow by hand (Actions, Deploy, Run workflow) with the earlier version. It
needs the same approval. It is safe because migrations are expand-only: the older version's
migration run finds the newer migrations already applied and leaves them.

## Rehearsal

```sh
deploy/rehearse.sh
```

Needs only Docker. It builds the image from this checkout and two variants (an upgrade and one that
never becomes healthy), starts Postgres in a container, and runs `deploy.sh` through a first start,
a dry run, an upgrade, a failed upgrade, a rollback, an upgrade whose old slot refuses to stop
(a `docker` wrapper fails its `down`, and the summary's stop and registration commands are then run)
and an older release that `--if-newer` skips, checking after each which container serves
and whose command set was registered last (in fake mode the registration logs the commands and
sends nothing).
Everything it creates is named `arbiter-rehearsal-<run id>`, so two runs on one host do not meet, and each run removes only what it created.
