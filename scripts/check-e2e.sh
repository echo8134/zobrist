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
shopt -s nullglob
specs=("$view"/e2e/*.e2e.ts)
if [ "${#specs[@]}" -eq 0 ]; then
  echo "check-e2e: no desktop specs found in $view/e2e" >&2
  exit 1
fi
# In #202, one runner hit the gate timeout and three made move-menu tests unreliable.
runners=2
[ "${#specs[@]}" -lt "$runners" ] && runners=${#specs[@]}

containers=()
ports=()
pids=()

cleanup() {
  trap '' TERM INT
  local runner
  for runner in "${!pids[@]}"; do
    kill "${pids[runner]}" 2>/dev/null
  done
  [ "${#containers[@]}" -eq 0 ] || docker rm --force "${containers[@]}" >/dev/null 2>&1
}
trap cleanup EXIT
trap 'exit 143' TERM
trap 'exit 130' INT

for ((runner = 0; runner < runners; runner++)); do
  # Register a unique name before docker run so cleanup can find this display even on a signal.
  container="zobrist-display-$$-$RANDOM-$runner"
  containers[runner]=$container
  docker run --detach --rm --name "$container" --publish 127.0.0.1::6000 "$image" >/dev/null || exit 1

  # The display server prints its number as soon as it accepts connections.
  ready=""
  for _ in $(seq 100); do
    ready=$(docker logs "$container" 2>/dev/null)
    [ -n "$ready" ] && break
    sleep 0.1
  done
  if [ -z "$ready" ]; then
    echo "check-e2e: the display in container $container did not start" >&2
    exit 1
  fi
  port=$(docker port "$container" 6000/tcp) || exit 1
  ports[runner]=${port##*:}
done

for ((runner = 0; runner < runners; runner++)); do
  shard="$((runner + 1))/$runners"
  # An X display number is its TCP port minus 6000. The WebDriver server in the app needs a port
  # of its own. Docker holds the display port for this runner alone, so the port at a fixed
  # distance below it belongs to no other runner, and it lies below the range that Docker picks
  # from.
  env --unset=WAYLAND_DISPLAY GDK_BACKEND=x11 DISPLAY="127.0.0.1:$((ports[runner] - 6000))" \
    TAURI_WEBDRIVER_PORT="$((ports[runner] - 30000))" \
    pnpm --dir "$view" run e2e --shard "$shard" > >(sed -u "s|^|[desktop $shard] |") 2>&1 &
  pids[runner]=$!
done

failed=0
for runner in "${!pids[@]}"; do
  wait "${pids[runner]}"
  status=$?
  unset "pids[runner]"
  echo "check-e2e: desktop $((runner + 1))/$runners exited with $status"
  [ "$status" -eq 0 ] || failed=1
done
exit "$failed"
