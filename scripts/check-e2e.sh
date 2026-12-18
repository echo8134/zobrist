#!/usr/bin/env bash
# Runs the end-to-end tests: the real app on virtual displays that live in containers.
# Usage: scripts/check-e2e.sh, after the view is installed and built. Exit 0 when every spec
# file passes.
set -u -o pipefail
cd "$(git rev-parse --show-toplevel)" || exit 2

cargo build -p zobrist-app -p zobrist-cli --features webdriver --locked || exit 1

# The tag names the content of the Dockerfile, so the image is built again only when that changes.
image="zobrist-display:$(sha256sum scripts/display.Dockerfile | cut -c 1-12)"
if ! docker image inspect "$image" >/dev/null 2>&1; then
  docker build --quiet --tag "$image" - <scripts/display.Dockerfile >/dev/null || exit 1
fi

view=crates/app/view
specs=("$view"/e2e/*.e2e.ts)
# One runner does not finish every spec file before the deadline of the gate. Three runners
# were faster than two when both were measured for issue 202.
runners=3
# A runner without a spec file would run all of them a second time.
[ "${#specs[@]}" -lt "$runners" ] && runners=${#specs[@]}

containers=()
ports=()
pids=()
logs=$(mktemp -d) || exit 1

# A runner is still listed in pids only when the script ends before that runner was reported.
cleanup() {
  # timeout signals the script and then its whole process group, so TERM arrives twice. The
  # second one must not cut cleanup short, and cleanup must not run again when the shell exits.
  trap '' TERM INT
  trap - EXIT
  local runner
  for runner in "${!pids[@]}"; do
    kill "${pids[runner]}" 2>/dev/null
  done
  [ "${#containers[@]}" -eq 0 ] || docker rm --force "${containers[@]}" >/dev/null 2>&1
  for runner in "${!pids[@]}"; do
    echo "check-e2e: runner $runner did not finish"
    cat "$logs/$runner"
  done
  rm -rf "$logs"
}
trap cleanup EXIT
# A trapped signal ends `wait` at once, so cleanup does not depend on how Bash dies from an
# untrapped one. The status is 128 plus the signal number, so the gate stays red.
trap 'cleanup; exit 143' TERM
trap 'cleanup; exit 130' INT

# Every display is ready before the first runner starts, so no runner is alive when a display
# fails to start.
for ((runner = 0; runner < runners; runner++)); do
  # The name holds the random name of the private logs directory, and Docker picks the port, so
  # two runs at once share neither.
  container="zobrist-display-${logs##*/}-$runner"
  # Listed before Docker creates it. Bash runs a trap only when the foreground command returns,
  # so a signal during docker run reaches cleanup with the container already up. No other run
  # generates this name, so cleanup removes nothing foreign.
  containers[runner]=$container
  docker run --detach --rm --name "$container" --publish 127.0.0.1::6000 "$image" >/dev/null || exit 1

  # The display server prints its number as soon as it accepts connections.
  ready=""
  for _ in $(seq 100); do
    ready=$(docker logs "${containers[runner]}" 2>/dev/null)
    [ -n "$ready" ] && break
    sleep 0.1
  done
  if [ -z "$ready" ]; then
    echo "check-e2e: the display in container ${containers[runner]} did not start" >&2
    exit 1
  fi
  port=$(docker port "${containers[runner]}" 6000/tcp) || exit 1
  ports[runner]=${port##*:}
done

echo "check-e2e: $runners runners, live logs in $logs" >&2
for ((runner = 0; runner < runners; runner++)); do
  arguments=()
  for index in "${!specs[@]}"; do
    if [ $((index % runners)) -eq "$runner" ]; then
      arguments+=(--spec "e2e/${specs[index]##*/}")
    fi
  done
  # An X display number is its TCP port minus 6000. The WebDriver server in the app needs a port
  # of its own. Docker holds the display port for this runner alone, so the port at a fixed
  # distance below it belongs to no other runner, and it lies below the range that Docker picks
  # from.
  env --unset=WAYLAND_DISPLAY GDK_BACKEND=x11 DISPLAY="127.0.0.1:$((ports[runner] - 6000))" \
    TAURI_WEBDRIVER_PORT="$((ports[runner] - 30000))" \
    pnpm --dir "$view" run e2e "${arguments[@]}" >"$logs/$runner" 2>&1 &
  pids[runner]=$!
done

# Every runner is waited for, so a failure in one neither stops nor hides another.
failed=0
for runner in "${!pids[@]}"; do
  wait "${pids[runner]}"
  status=$?
  unset "pids[runner]"
  echo "check-e2e: runner $runner exited with $status"
  cat "$logs/$runner"
  [ "$status" -eq 0 ] || failed=1
done
exit "$failed"
