#!/usr/bin/env bash
# An experiment, not a part of the gate. One timed run of the window tests, as SHARDS runner
# processes at once. Each process gets a display and a port of its own, the way
# scripts/check-e2e.sh gives them to its one process. With SHARDS=1 the runner command is the
# gate's own.
# Usage: scripts/check-e2e-measured.sh SHARDS OUT_DIR [runner option...], after the app and the
# view are built. OUT_DIR gets shard-N.log (every line with its time), shard-N.status, meta.tsv
# and watch.log. Exit 0 when every runner process passed.
set -u -o pipefail
cd "$(git rev-parse --show-toplevel)" || exit 2
shards=$1
out=$2
shift 2
mkdir -p "$out"

image="zobrist-display:$(sha256sum scripts/display.Dockerfile | cut -c 1-12)"
if ! docker image inspect "$image" >/dev/null 2>&1; then
  docker build --quiet --tag "$image" - <scripts/display.Dockerfile >/dev/null || exit 1
fi

containers=()
watcher=""
cleanup() {
  [ -n "$watcher" ] && kill "$watcher" 2>/dev/null
  [ "${#containers[@]}" -gt 0 ] && docker rm --force "${containers[@]}" >/dev/null 2>&1
}
trap cleanup EXIT

# A gate, a window test run or a compiler beside the run makes its time void, so the run records
# them. Every gate runs under its watchdog, and every window test run has an app. These two tell
# a real run from a command line that only names the gate script, such as a wait for a CI run.
# The name of this script matches a look for a running gate (pgrep -f scripts/check) on purpose.
(
  while sleep 2; do
    watchdogs=$(pgrep -fc '^timeout --kill-after=10 540 ')
    apps=$(for pid in $(pgrep -x zobrist-app); do readlink "/proc/$pid/exe"; done | grep -vcF "$PWD/")
    compilers=$(pgrep -c rustc)
    echo "$(date +%s) gates=$((watchdogs + apps)) compilers=$compilers load=$(cut -d' ' -f1 /proc/loadavg)"
  done
) >"$out/watch.log" 2>/dev/null &
watcher=$!

cpu() { awk '/^cpu /{print $2+$3+$4+$7+$8, $2+$3+$4+$5+$6+$7+$8}' /proc/stat; }
read -r busy_before total_before <<<"$(cpu)"
load_before=$(cut -d' ' -f1-3 /proc/loadavg)
start=$(date +%s.%N)

runners=()
for index in $(seq "$shards"); do
  container="zobrist-display-$$-$index"
  containers+=("$container")
  docker run --detach --rm --name "$container" --publish 127.0.0.1::6000 "$image" >/dev/null || exit 1
  ready=""
  for _ in $(seq 100); do
    ready=$(docker logs "$container" 2>/dev/null)
    [ -n "$ready" ] && break
    sleep 0.1
  done
  if [ -z "$ready" ]; then
    echo "check-e2e-measured: display $index did not start" >&2
    exit 1
  fi
  port=$(docker port "$container" 6000/tcp) || exit 1
  port=${port##*:}
  options=("$@")
  [ "$shards" -gt 1 ] && options+=(--shard "$index/$shards")
  (
    env --unset=WAYLAND_DISPLAY GDK_BACKEND=x11 DISPLAY="127.0.0.1:$((port - 6000))" \
      TAURI_WEBDRIVER_PORT="$((port - 30000))" \
      pnpm --dir crates/app/view run e2e "${options[@]}" 2>&1 \
      | python3 scripts/measure/stamp.py >"$out/shard-$index.log"
    echo "${PIPESTATUS[0]}" >"$out/shard-$index.status"
  ) &
  runners+=($!)
done
wait "${runners[@]}"

end=$(date +%s.%N)
read -r busy_after total_after <<<"$(cpu)"
{
  printf 'shards\t%s\n' "$shards"
  printf 'commit\t%s\n' "$(git rev-parse HEAD)"
  printf 'started\t%s\n' "$(date -u -d "@${start%.*}" +%FT%TZ)"
  printf 'wall\t%s\n' "$(awk -v start="$start" -v end="$end" 'BEGIN { printf "%.1f", end - start }')"
  printf 'load_before\t%s\n' "$load_before"
  printf 'load_after\t%s\n' "$(cut -d' ' -f1-3 /proc/loadavg)"
  printf 'cores\t%s\n' "$(nproc)"
  printf 'cpu_busy_share\t%s\n' "$(awk -v busy="$((busy_after - busy_before))" -v total="$((total_after - total_before))" 'BEGIN { printf "%.3f", busy / total }')"
  printf 'foreign_gate_samples\t%s\n' "$(grep -vc 'gates=0 ' "$out/watch.log")"
  printf 'foreign_compiler_samples\t%s\n' "$(grep -vc 'compilers=0 ' "$out/watch.log")"
  printf 'samples\t%s\n' "$(grep -c '' "$out/watch.log")"
  printf 'options\t%s\n' "$*"
} >"$out/meta.tsv"
status=0
for index in $(seq "$shards"); do
  [ "$(cat "$out/shard-$index.status" 2>/dev/null)" = "0" ] || status=1
done
exit "$status"
