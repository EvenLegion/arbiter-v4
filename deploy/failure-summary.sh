#!/usr/bin/env bash
# Turns the output of a failed deploy.sh run into Markdown for the deploy job's summary (AV4-84).
# When the old slot did not stop, it leads with that and with the command that stops it.
# Usage: failure-summary.sh <file holding deploy.sh's output>
set -euo pipefail

[[ $# == 1 && -f "$1" ]] || {
  echo "Usage: failure-summary.sh <deploy log>" >&2
  exit 2
}

failed="$(sed -n 's/^\[deploy [0-9:]*\] FAILED: //p' "$1" | tail -n 1)"
stop="${failed#*stop it with: }"
stop="${stop%% ; then register the new commands with: *}"
register="${failed#*then register the new commands with: }"

echo "## Deploy failed"
echo
if [[ "$failed" == *"did not stop; stop it with: "* ]]; then
  echo "**Both slots are running, and the overlap has no end.** The new version is serving and the old"
  echo "one is still running. Stop the old slot on the VPS now. After five minutes the new instance"
  echo "reloads active events only every 15 minutes, so an event the old one starts may lose ticks if"
  echo "it then dies, and the next deploy refuses to run until one slot is stopped (ADR 0015)."
  echo
  echo '```sh'
  echo "$stop"
  echo '```'
  echo
  echo "Then register the new version's slash commands, which the deploy did not reach:"
  echo
  echo '```sh'
  echo "$register"
  echo '```'
elif [[ -n "$failed" ]]; then
  echo "deploy.sh stopped: $failed"
else
  echo "deploy.sh failed before it reported a step; see the job log."
fi
echo
echo "Last lines from deploy.sh:"
echo
echo '```'
grep '^\[deploy ' "$1" | tail -n 15 || true
echo '```'
