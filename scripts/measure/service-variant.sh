#!/usr/bin/env bash
# An experiment, not a part of the gate. Puts one variant of @wdio/tauri-service into the
# node_modules of the view. Usage: scripts/measure/service-variant.sh original|no-sleep|no-sleep-fast-poll
#   no-sleep            drops the fixed 1000 ms wait that follows each start of the app
#   no-sleep-fast-poll  also asks every 25 ms instead of every 500 ms whether the app is ready
#
# The installed file can be a hard link into a package store that other checkouts share, so it
# is never written in place. The variant is built as a copy and put in with --remove-destination,
# which unlinks the name here and leaves the shared file as it is.
set -eu
cd "$(git rev-parse --show-toplevel)"
variant=$1
installed=$(readlink -f crates/app/view/node_modules/@wdio/tauri-service/dist/esm/index.js)
keep=target/measure/service
mkdir -p "$keep"

sleep_line='            await new Promise((resolve) => setTimeout(resolve, 1000));'
poll_line='        await setTimeout$1(500, undefined, { signal });'

if [ ! -f "$keep/original.js" ]; then
  if [ "$(grep -cF "$sleep_line" "$installed")" != 1 ] || [ "$(grep -cF "$poll_line" "$installed")" != 1 ]; then
    echo "service-variant: the installed service does not hold the two lines exactly once. Run pnpm install with --force to restore it." >&2
    exit 1
  fi
  cp "$installed" "$keep/original.js"
  grep -vF "$sleep_line" "$keep/original.js" >"$keep/no-sleep.js"
  sed 's/        await setTimeout\$1(500, undefined, { signal });/        await setTimeout$1(25, undefined, { signal });/' \
    "$keep/no-sleep.js" >"$keep/no-sleep-fast-poll.js"
  [ "$(diff "$keep/original.js" "$keep/no-sleep.js" | grep -c '^[<>]')" = 1 ]
  [ "$(diff "$keep/no-sleep.js" "$keep/no-sleep-fast-poll.js" | grep -c '^[<>]')" = 2 ]
fi

cp --remove-destination "$keep/$variant.js" "$installed"
echo "service-variant: $variant is in place, sha256 $(sha256sum "$installed" | cut -c1-12)"
