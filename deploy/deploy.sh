#!/usr/bin/env bash
# Upgrade by overlap (ADR 0015): pull, migrate, start the new slot beside the old one,
# wait until it is healthy, stop the old one, then register the new version's slash commands.
# Usage and settings: deploy/README.md.
set -euo pipefail

usage() {
  echo "Usage: deploy.sh [--dry-run] [--if-newer] [--install] <version>" >&2
  exit 2
}

dry_run=0
if_newer=0
install=0
version=""
for arg in "$@"; do
  case "$arg" in
    --dry-run) dry_run=1 ;;
    --if-newer) if_newer=1 ;;
    --install) install=1 ;;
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
self="$dir/$(basename "${BASH_SOURCE[0]}")"
cd "$dir"
project="${ARBITER_PROJECT:-arbiter-v4}"
image="${ARBITER_IMAGE:-ghcr.io/evenlegion/arbiter-v4}"
health_timeout="${ARBITER_HEALTH_TIMEOUT:-120}"
stop_timeout=45
export ARBITER_IMAGE="$image" ARBITER_VERSION="$version"
logs="$dir/logs"
mkdir -p "$logs"
chmod 700 "$logs"

if [[ -z "${ARBITER_DEPLOY_DETACHED:-}" ]] && command -v setsid >/dev/null; then
  trap '' HUP PIPE
  out="$(mktemp "$logs/run.XXXXXX")"
  status=0
  ARBITER_DEPLOY_DETACHED=1 setsid --wait "$self" "$@" >"$out" 2>&1 </dev/null || status=$?
  cat "$out"
  exit "$status"
fi
run_log="$logs/deploy-$version-$(date -u +%Y%m%dT%H%M%SZ).log"
(umask 077 && : >>"$run_log")
exec 3>&1 >>"$run_log" 2>&1

log() {
  local line
  line="[deploy $(date -u +%H:%M:%S)] $*"
  printf '%s\n' "$line"
  printf '%s\n' "$line" >&3
}
fail() {
  log "FAILED: $*"
  exit 1
}
log "Output of this run: $run_log on the server"

if command -v flock >/dev/null; then
  exec 9>"$dir/.deploy.lock"
  flock -n 9 || fail "another deploy is running in $dir"
else
  log "flock not found: no host lock (fine on a developer machine, not on the VPS)"
fi
trap 'log "FAILED: unexpected error on line $LINENO; see $run_log on the server"' ERR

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
    --filter "label=com.docker.compose.service=arbiter" \
    --filter "label=com.docker.compose.oneoff=False"
}

slot_version() {
  docker ps --filter "label=com.docker.compose.project=$project-$1" \
    --filter "label=com.docker.compose.service=arbiter" \
    --filter "label=com.docker.compose.oneoff=False" \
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
  log "Registering the commands of $version (output in $run_log)"
  run compose "$new" run --rm --no-deps -T arbiter node src/register-commands.ts </dev/null \
    || fail "slot $new is serving, but its commands were not registered and the previous set is still in place; register them with: $(register_command "$new")"
  log "Registered the commands of $version"
}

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
serving="$([[ -z "$old" ]] || slot_version "$old")"
if ((if_newer)) && [[ "$serving" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ && "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] \
  && [[ "$serving" != "$version" && "$(printf '%s\n%s\n' "$serving" "$version" | sort -V | tail -n 1)" == "$serving" ]]; then
  log "Skipped: $serving is serving and is newer than $version; deploy $version by hand to roll back"
  exit 0
fi
if ((install && dry_run)); then
  log "+ install this run's compose.yaml and deploy.sh"
elif ((install)); then
  for file in compose.yaml deploy.sh; do
    [[ ! -f "$file.new" ]] || mv "$file.new" "$file"
  done
  log "Installed this run's compose.yaml and deploy.sh"
fi
[[ -f "$dir/compose.yaml" ]] || fail "$dir/compose.yaml is missing"
[[ -f "$dir/.env" ]] || fail "$dir/.env is missing"
log "Deploying $image:$version into slot $new (old slot: ${old:-none})"

remove_new() {
  log "Removing the new slot $new; ${old:+slot $old keeps serving}"
  compose "$new" down --timeout "$stop_timeout" || log "Could not remove slot $new; remove it by hand"
}

keep_logs() {
  docker logs --tail 200 "$1" >>"$run_log" 2>&1 || true
  log "The new slot's last log lines are in $run_log on the server"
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
      keep_logs "$id"
      return 1
    fi
    sleep 2
  done
  log "Slot $new is not healthy after ${health_timeout}s"
  keep_logs "$id"
  return 1
}

if [[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] && docker image inspect "$image:$version" >/dev/null 2>&1; then
  log "Image $image:$version is present"
else
  run docker pull "$image:$version" \
    || fail "could not pull $image:$version (output in $run_log); nothing was started${old:+ and slot $old keeps serving}"
fi

run compose "$new" down --timeout "$stop_timeout" \
  || fail "could not clear slot $new (output in $run_log); nothing was started${old:+ and slot $old keeps serving}"
log "Migrating (output in $run_log)"
run compose "$new" run --rm --no-deps -T arbiter node src/migrate.ts </dev/null \
  || fail "migrations failed (output in $run_log); nothing was started ${old:+and slot $old keeps serving}"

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
    || fail "slot $new is serving, but slot $old did not stop; stop it with: $(stop_command "$old") ; then register the new commands with: $(register_command "$new")"
fi
register_commands
log "Done: $image:$version is serving from slot $new"
