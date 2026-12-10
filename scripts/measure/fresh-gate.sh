#!/usr/bin/env bash
# An experiment, not a part of the gate. Runs the whole gate once more inside one CI job, after
# it puts the job back into the state that a new job starts in: the crates of the workspace are
# not built, and the display image does not exist. The gate then does nearly the same work as
# the first gate of the job, so its time can be set against the limit.
# Usage: scripts/measure/fresh-gate.sh VARIANT SHARDS, see scripts/measure/service-variant.sh.
set -u
cd "$(git rev-parse --show-toplevel)" || exit 2
variant=$1
shards=$2
# The script deletes every unused Docker image and build cache, which is right on a CI runner
# and wrong on a machine that others share.
if [ "${GITHUB_ACTIONS:-}" != "true" ]; then
  echo "fresh-gate: this runs in a CI job only" >&2
  exit 2
fi

cargo clean --quiet -p zobrist-core -p zobrist-store -p zobrist-engine -p zobrist-online -p zobrist-cli -p zobrist-app
image="zobrist-display:$(sha256sum scripts/display.Dockerfile | cut -c 1-12)"
docker image rm --force "$image" >/dev/null 2>&1
docker builder prune --all --force >/dev/null 2>&1
docker image prune --all --force >/dev/null 2>&1
# The packages of the view stay installed, so this gate skips their download, which takes a new
# job 3 to 5 seconds. The store that holds them also holds pnpm itself on a CI runner.
[ "$variant" = original ] || scripts/measure/service-variant.sh "$variant" || exit 1

echo "measure: begin gate variant=$variant shards=$shards"
start=$(date +%s.%N)
ZOBRIST_E2E_SHARDS=$shards scripts/check.sh --all
status=$?
end=$(date +%s.%N)
echo "measure: end gate variant=$variant shards=$shards status=$status wall=$(awk -v start="$start" -v end="$end" 'BEGIN { printf "%.1f", end - start }')"
[ "$variant" = original ] || scripts/measure/service-variant.sh original
exit "$status"
