#!/usr/bin/env bash
# Runs the end-to-end tests: the real app on virtual displays that live in containers.
# Usage: scripts/check-e2e.sh [K/N], after the view is installed and built. Exit 0 when every
# spec file passes. K/N runs share K of the N shares into which CI splits the files. With --image,
# it only builds the image of the displays.
set -u -o pipefail
cd "$(git rev-parse --show-toplevel)" || exit 2

if [ "${1:-}" != "--image" ]; then
  if ! [[ "${1:-1/1}" =~ ^([1-9][0-9]*)/([1-9][0-9]*)$ ]] || ((BASH_REMATCH[1] > BASH_REMATCH[2])); then
    echo "check-e2e: $1 is not a share like 1/3" >&2
    exit 1
  fi
  machine=$((BASH_REMATCH[1] - 1))
  machines=${BASH_REMATCH[2]}

  # The gate builds the image of the displays in the background. The build of the app comes first,
  # so that it does not wait for that image.
  cargo build -p zobrist-app -p zobrist-cli --features webdriver --locked || exit 1
fi

# The tag names the content of the Dockerfile, so the image is built again only when that changes.
image="zobrist-display:$(sha256sum scripts/display.Dockerfile | cut -c 1-12)"
if ! docker image inspect "$image" >/dev/null 2>&1; then
  docker build --quiet --tag "$image" - <scripts/display.Dockerfile >/dev/null || exit 1
fi
[ "${1:-}" = "--image" ] && exit 0

view=crates/app/view
shopt -s nullglob
specs=("$view"/e2e/*.e2e.ts)
if [ "${#specs[@]}" -eq 0 ]; then
  echo "check-e2e: no desktop specs found in $view/e2e" >&2
  exit 1
fi
# WebdriverIO reads the time limit of a test before it calls the test, so a limit that the test
# sets itself does nothing. A test that then runs into the default limit keeps using the display.
if grep --null-data --perl-regexp --files-with-matches \
  'async function \(\) \{\s+this\.timeout\(' "${specs[@]}" | tr '\0' '\n' | grep .; then
  echo "check-e2e: use it(…).timeout(…) in these files, not this.timeout(…) inside a test" >&2
  exit 1
fi
# With the full desktop suite in #265, two displays hit the gate timeout.
runners=3
if [ "${#specs[@]}" -lt $((runners * machines)) ]; then
  echo "check-e2e: fewer specs than displays in all shares" >&2
  exit 1
fi

# The slowest runner decides how long the suite takes. WebdriverIO's --shard splits the files by
# name, and the long ones start with the same letters. So the longest file goes first, and each
# file goes to the runner with the least work. The seconds come from a CI log and only have to be
# roughly right. A file without an entry counts as 20 seconds.
declare -A seconds
while read -r duration name; do
  seconds[$name]=$duration
done <"$view/e2e/seconds.txt"
loads=()
shares=()
for ((runner = 0; runner < runners * machines; runner++)); do
  loads[runner]=0
done
while read -r duration name; do
  least=0
  for runner in "${!loads[@]}"; do
    [ "${loads[runner]}" -lt "${loads[least]}" ] && least=$runner
  done
  loads[least]=$((loads[least] + duration))
  shares[least]+=" e2e/$name"
done < <(
  for spec in "${specs[@]}"; do
    name=${spec##*/}
    echo "${seconds[$name]:-20} $name"
  done | sort --key=1,1nr --key=2
)
# Every machine works out all shares and runs its own.
shares=("${shares[@]:machine * runners:runners}")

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
  read -r -a share <<<"${shares[runner]}"
  # An X display number is its TCP port minus 6000. The WebDriver server in the app needs a port
  # of its own. Docker holds the display port for this runner alone, so the port at a fixed
  # distance below it belongs to no other runner, and it lies below the range that Docker picks
  # from.
  env --unset=WAYLAND_DISPLAY GDK_BACKEND=x11 DISPLAY="127.0.0.1:$((ports[runner] - 6000))" \
    TAURI_WEBDRIVER_PORT="$((ports[runner] - 30000))" \
    pnpm --dir "$view" run e2e --spec "${share[@]}" > >(sed -u "s|^|[desktop $shard] |") 2>&1 &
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
