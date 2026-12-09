#!/usr/bin/env bash
# Rehearses deploy.sh on the local Docker host (AV4-81): a throwaway Postgres, the bot on FakeDiscord,
# and images built here, never pulled. Everything it creates is named arbiter-rehearsal-<run id>, and
# it removes only what this run created. Run from anywhere: deploy/rehearse.sh
set -euo pipefail

repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
name="arbiter-rehearsal-$(date +%s)-$$"
image="$name"
postgres_image="$(sed -n 's/^ *image: *\(postgres:.*\)$/\1/p' "$repo/compose.yaml")"
work="$(mktemp -d)"
failures=0
made_network=0
made_postgres=0
registered=none

say() { printf '\n\033[1m== %s\033[0m\n' "$*"; }
pass() { printf 'PASS: %s\n' "$*"; }
miss() {
  printf 'FAIL: %s\n' "$*"
  failures=$((failures + 1))
}

cleanup() {
  say "Cleaning up"
  for slot in blue green; do
    ARBITER_VERSION=cleanup docker compose --project-directory "$work" --project-name "$name-$slot" down --timeout 5 >/dev/null 2>&1 || true
  done
  if ((made_postgres)); then docker rm --force "$name-postgres" >/dev/null 2>&1 || true; fi
  if ((made_network)); then docker network rm "$name" >/dev/null 2>&1 || true; fi
  docker image rm "$image:1.0.0" "$image:1.0.1" "$image:1.0.2" >/dev/null 2>&1 || true
  rm -rf "$work"
}
trap cleanup EXIT

serving() {
  docker ps --filter "label=com.docker.compose.project" --filter "label=com.docker.compose.service=arbiter" \
    --format '{{.Label "com.docker.compose.project"}} {{.Image}} {{.Status}}' | grep "^$name-" || true
}

expect_serving() {
  local want="$1" now
  now="$(serving)"
  printf 'Running: %s\n' "${now:-nothing}"
  if [[ "$(printf '%s\n' "$now" | grep -c .)" == 1 && "$now" == *" $image:$want "*"(healthy)"* ]]; then
    pass "only $image:$want is running, and it is healthy"
  else
    miss "expected only $image:$want running and healthy"
  fi
}

deploy() {
  local status=0 line
  "${deploy_script:-$work/deploy.sh}" "$@" 2>&1 | tee "$work/deploy.out" || status=$?
  line="$(sed -n 's/.*Registered the commands of \(.*\)$/\1/p' "$work/deploy.out" | tail -n 1)"
  [[ -z "$line" ]] || registered="$line"
  return "$status"
}

expect_registered() {
  printf 'Registered command set: %s\n' "$registered"
  if [[ "$registered" == "$1" ]]; then
    pass "the registered command set is $1's"
  else
    miss "expected the command set of $1 to be registered"
  fi
}

say "Building images (local only)"
docker build --quiet --tag "$image:1.0.0" "$repo"
printf 'FROM %s\nLABEL io.evenlegion.arbiter.rehearsal=next\n' "$image:1.0.0" \
  | docker build --quiet --tag "$image:1.0.1" -
printf 'FROM %s\nCMD ["node", "-e", "setInterval(() => {}, 60000)"]\n' "$image:1.0.0" \
  | docker build --quiet --tag "$image:1.0.2" -

say "Starting a throwaway Postgres"
docker network create "$name" >/dev/null
made_network=1
made_postgres=1
docker run --detach --name "$name-postgres" --network "$name" \
  --env POSTGRES_PASSWORD=postgres --env POSTGRES_DB=arbiter "$postgres_image" >/dev/null
until docker exec "$name-postgres" pg_isready --username postgres --dbname arbiter >/dev/null 2>&1; do sleep 1; done

cp "$repo/deploy/compose.prod.yaml" "$work/compose.yaml"
cp "$repo/deploy/deploy.sh" "$work/deploy.sh"
cat >"$work/compose.override.yaml" <<YAML
services:
  arbiter:
    networks: [rehearsal]
    environment:
      DISCORD_FAKE: "1"
networks:
  rehearsal:
    name: $name
    external: true
YAML
cat >"$work/.env" <<ENV
DATABASE_URL=postgres://postgres:postgres@$name-postgres:5432/arbiter
LOG_LEVEL=info
ENV

export ARBITER_IMAGE="$image" ARBITER_PROJECT="$name"

say "1. First start: 1.0.0"
if deploy 1.0.0; then pass "deploy.sh 1.0.0 exited 0"; else miss "deploy.sh 1.0.0 failed"; fi
expect_serving 1.0.0
expect_registered 1.0.0

say "2. Dry run of the upgrade to 1.0.1"
if deploy --dry-run 1.0.1; then pass "dry run exited 0"; else miss "dry run failed"; fi
expect_serving 1.0.0
expect_registered 1.0.0

say "3. Upgrade: 1.0.0 to 1.0.1"
if deploy 1.0.1; then pass "deploy.sh 1.0.1 exited 0"; else miss "deploy.sh 1.0.1 failed"; fi
expect_serving 1.0.1
expect_registered 1.0.1

say "4. Upgrade to 1.0.2, an image that never becomes healthy (timeout shortened to 20 s)"
if ARBITER_HEALTH_TIMEOUT=20 deploy 1.0.2; then
  miss "deploy.sh 1.0.2 exited 0"
else
  pass "deploy.sh 1.0.2 exited $?"
fi
expect_serving 1.0.1
expect_registered 1.0.1

say "5. Rollback: 1.0.0"
if deploy 1.0.0; then pass "deploy.sh 1.0.0 exited 0"; else miss "deploy.sh 1.0.0 failed"; fi
expect_serving 1.0.0
expect_registered 1.0.0

say "6. Upgrade to 1.0.1 while slot blue refuses to stop (a docker wrapper fails its 'down')"
mkdir "$work/bin"
cat >"$work/bin/docker" <<SH
#!/usr/bin/env bash
if [[ "\$*" == "compose --project-name $name-blue down "* ]]; then
  echo "rehearsal: refusing to stop slot blue" >&2
  exit 1
fi
exec $(command -v docker) "\$@"
SH
chmod +x "$work/bin/docker"
if PATH="$work/bin:$PATH" deploy 1.0.1; then miss "deploy.sh 1.0.1 exited 0"; else pass "deploy.sh 1.0.1 exited $?"; fi
"$repo/deploy/failure-summary.sh" "$work/deploy.out" | tee "$work/summary.md"
now="$(serving)"
printf 'Running: %s\n' "$now"
if [[ "$now" == *"$name-blue $image:1.0.0 "* && "$now" == *"$name-green $image:1.0.1 "* ]]; then
  pass "both slots are running"
else
  miss "expected blue on 1.0.0 and green on 1.0.1"
fi
stop="$(sed -n '/^```sh$/{n;p;}' "$work/summary.md" | head -n 1)"
register="$(sed -n '/^```sh$/{n;p;}' "$work/summary.md" | sed -n 2p)"
if grep -q '^\*\*Both slots are running' "$work/summary.md" && [[ "$stop" == *"docker compose -p $name-blue down" ]]; then
  pass "the job summary leads with the overlap and names the command that stops slot blue"
else
  miss "the job summary does not name the command that stops slot blue"
fi
expect_registered 1.0.0

say "7. The next deploy refuses until one slot is stopped; the summary's command stops slot blue"
if deploy 1.0.0; then miss "deploy.sh 1.0.0 exited 0"; else pass "deploy.sh 1.0.0 exited $?"; fi
printf '+ %s\n' "$stop"
bash -c "$stop"
expect_serving 1.0.1
printf '+ %s\n' "$register"
if [[ "$register" == *"ARBITER_VERSION=1.0.1 "*"-p $name-green run "*"src/register-commands.ts" ]] && bash -c "$register" >/dev/null 2>&1; then
  pass "the summary's registration command runs"
  registered=1.0.1
else
  miss "the summary's registration command failed"
fi
expect_registered 1.0.1

say "8. A release older than the serving one is skipped by the automatic path"
if deploy --if-newer 1.0.0; then pass "deploy.sh --if-newer 1.0.0 exited 0"; else miss "deploy.sh --if-newer 1.0.0 failed"; fi
if grep -q "Skipped: 1.0.1 is serving" "$work/deploy.out"; then pass "it says it skipped"; else miss "it did not skip"; fi
expect_serving 1.0.1

say "9. The workflow's path: stage compose.yaml.new and deploy.sh.new, then run deploy.sh.new --install 1.0.0"
cp "$repo/deploy/compose.prod.yaml" "$work/compose.yaml.new"
cp "$repo/deploy/deploy.sh" "$work/deploy.sh.new"
if deploy_script="$work/deploy.sh.new" deploy --install 1.0.0; then pass "deploy.sh.new --install 1.0.0 exited 0"; else miss "deploy.sh.new --install 1.0.0 failed"; fi
if [[ ! -e "$work/compose.yaml.new" && ! -e "$work/deploy.sh.new" && -x "$work/deploy.sh" ]]; then
  pass "the staged files were moved into place"
else
  miss "the staged files were not moved into place"
fi
expect_serving 1.0.0

if ((failures > 0)); then
  say "Rehearsal FAILED: $failures check(s)"
  exit 1
fi
say "Rehearsal passed"
