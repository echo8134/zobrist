#!/usr/bin/env bash
# Operates the desktop app and the website in the same way and lists where they differ.
# Usage: crates/app/view/e2e/compare-web.sh [SCENE], where SCENE is a part of a scene's name.
# It needs the WebKit of Playwright: pnpm --dir crates/app/view exec playwright-core install webkit
# The pictures and report.html land in target/compare-web/report.
set -eu -o pipefail
cd "$(git rev-parse --show-toplevel)"
view=crates/app/view

pnpm --dir "$view" run build
pnpm --dir "$view" run build:phone
pnpm --dir "$view" run build:web
# One app shows both windows: index.html on a computer and phone.html on a phone.
rm -rf target/compare-web/view
mkdir -p target/compare-web/view
cp -R "$view/dist/." target/phone/. target/compare-web/view/
TAURI_CONFIG='{"build":{"frontendDist":"../../target/compare-web/view"}}' \
  cargo build -p zobrist-app -p zobrist-cli --features webdriver --locked
cargo build -p zobrist-server --locked

# The display of the other desktop tests has only 1280 pixels in width.
exec 3< <(exec Xvfb -displayfd 1 -screen 0 1440x900x24 -nolisten tcp 2>/dev/null)
display=$!
trap 'kill "$display"' EXIT
read -r number <&3
env --unset=WAYLAND_DISPLAY GDK_BACKEND=x11 DISPLAY=":$number" \
  pnpm --dir "$view" run e2e --spec e2e/compare-web.ts ${1:+--mochaOpts.grep "$1"}
