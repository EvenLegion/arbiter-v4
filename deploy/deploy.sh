#!/usr/bin/env bash
# Upgrade by overlap (ADR 0015): pull, migrate, start the new slot beside the old one,
# wait until it is healthy, stop the old one, then register the new version's slash commands.
# Usage and settings: deploy/README.md.
set -euo pipefail

usage() {
  echo "Usage: deploy.sh [--dry-run] <version>" >&2
  exit 2
}

dry_run=0
version=""
for arg in "$@"; do
  case "$arg" in
    --dry-run) dry_run=1 ;;
    -h | --help) usage ;;
    -*) echo "Unknown option: $arg" >&2; usage ;;
    *)
      [[ -z "$version" ]] || usage
      version="$arg"
      ;;
  esac
done
[[ -n "$version" ]] || usage
if [[ ! "$version" =~ ^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$ ]]; then
  echo "Not an image tag: $version" >&2
  exit 2
fi

dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$dir"
project="${ARBITER_PROJECT:-arbiter-v4}"
image="${ARBITER_IMAGE:-ghcr.io/evenlegion/arbiter-v4}"
health_timeout="${ARBITER_HEALTH_TIMEOUT:-120}"
stop_timeout=45
export ARBITER_IMAGE="$image" ARBITER_VERSION="$version"

log() { printf '[deploy %s] %s\n' "$(date -u +%H:%M:%S)" "$*"; }
fail() {
  log "FAILED: $*"
  exit 1
}

if command -v flock >/dev/null; then
  exec 9>"$dir/.deploy.lock"
  flock -n 9 || fail "another deploy is running in $dir"
else
  log "flock not found: no host lock (fine on a developer machine, not on the VPS)"
fi

run() {
  log "+ $*"
  if [[ "$dry_run" == 0 ]]; then "$@"; fi
}

compose() {
  local slot="$1"
  shift
  docker compose --project-name "$project-$slot" "$@"
}

running() {
  docker ps --quiet --filter "label=com.docker.compose.project=$project-$1" \
    --filter "label=com.docker.compose.service=arbiter"
}

slot_version() {
  docker ps --filter "label=com.docker.compose.project=$project-$1" \
    --filter "label=com.docker.compose.service=arbiter" \
    --format '{{.Label "io.evenlegion.arbiter.version"}}'
}

stop_command() {
  printf 'cd %s && ARBITER_VERSION=- docker compose -p %s-%s down' "$dir" "$project" "$1"
}

register_command() {
  printf 'cd %s && ARBITER_VERSION=%s docker compose -p %s-%s run --rm --no-deps -T arbiter node src/register-commands.ts' \
    "$dir" "$version" "$project" "$1"
}

register_commands() {
  run compose "$new" run --rm --no-deps -T arbiter node src/register-commands.ts </dev/null \
    || fail "slot $new is serving, but its commands were not registered and the previous set is still in place; register them with: $(register_command "$new")"
  log "Registered the commands of $version"
}

[[ -f "$dir/compose.yaml" ]] || fail "$dir/compose.yaml is missing"
[[ -f "$dir/.env" ]] || fail "$dir/.env is missing"

blue="$(running blue)"
green="$(running green)"
if [[ -n "$blue" && -n "$green" ]]; then
  log "Both slots are running: blue has $(slot_version blue), green has $(slot_version green)"
  log "Stop the one that should not serve with: $(stop_command blue)  or: $(stop_command green)"
  fail "both slots are running"
elif [[ -n "$blue" ]]; then
  old=blue new=green
elif [[ -n "$green" ]]; then
  old=green new=blue
else
  old="" new=blue
fi
log "Deploying $image:$version into slot $new (old slot: ${old:-none})"

remove_new() {
  log "Removing the new slot $new; ${old:+slot $old keeps serving}"
  compose "$new" down --timeout "$stop_timeout" || log "Could not remove slot $new; remove it by hand"
}

wait_healthy() {
  local id="$1" start="$SECONDS" state health restarts
  while ((SECONDS - start < health_timeout)); do
    state="$(docker inspect --format '{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}} {{.RestartCount}}' "$id")"
    read -r state health restarts <<<"$state"
    if [[ "$health" == healthy ]]; then
      log "Slot $new is healthy after $((SECONDS - start))s"
      return 0
    fi
    if [[ "$state" != running || "$restarts" != 0 || "$health" == unhealthy || "$health" == none ]]; then
      log "Slot $new is $state, health $health, restarted $restarts times"
      docker logs --tail 50 "$id" >&2 || true
      return 1
    fi
    sleep 2
  done
  log "Slot $new is not healthy after ${health_timeout}s"
  docker logs --tail 50 "$id" >&2 || true
  return 1
}

if [[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] && docker image inspect "$image:$version" >/dev/null 2>&1; then
  log "Image $image:$version is present"
else
  run docker pull "$image:$version"
fi

run compose "$new" down --timeout "$stop_timeout"
run compose "$new" run --rm --no-deps -T arbiter node src/migrate.ts </dev/null \
  || fail "migrations failed; nothing was started ${old:+and slot $old keeps serving}"

if [[ "$dry_run" == 1 ]]; then
  run compose "$new" up --detach --no-deps arbiter
  log "+ wait up to ${health_timeout}s for slot $new to be healthy"
  [[ -z "$old" ]] || run compose "$old" down --timeout "$stop_timeout"
  run compose "$new" run --rm --no-deps -T arbiter node src/register-commands.ts
  log "Dry run: nothing was changed"
  exit 0
fi

compose "$new" up --detach --no-deps arbiter || {
  remove_new
  fail "slot $new did not start"
}
new_id="$(running "$new")"
[[ -n "$new_id" ]] || {
  remove_new
  fail "slot $new has no running container"
}
wait_healthy "$new_id" || {
  remove_new
  fail "slot $new did not become healthy"
}

if [[ -n "$old" ]]; then
  log "Stopping slot $old (grace ${stop_timeout}s)"
  compose "$old" down --timeout "$stop_timeout" \
    || fail "slot $new is serving, but slot $old did not stop; stop it with: $(stop_command "$old")"
fi
register_commands
log "Done: $image:$version is serving from slot $new"
