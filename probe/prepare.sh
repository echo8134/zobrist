#!/usr/bin/env bash
# Puts the engine beside the checkout as a library. Usage: probe/prepare.sh
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
engine=$(dirname "$(dirname "$here")")/viridithas
git clone --quiet --depth 1 --branch v20.0.0 https://github.com/cosmobobak/viridithas "$engine"
test "$(git -C "$engine" rev-parse HEAD)" = 0631113e2215714c54d397cce9a8caebc5e6f8ee
curl --fail --silent --show-error --location --retry 3 --output "$engine/viridithas.nnue.zst" \
  https://github.com/cosmobobak/viridithas-networks/releases/download/v109/sandhi-s2-b200.nnue.zst
echo "066c172e22c25ee3d3b4084ad44ff761426f906a9c536cabd0127d17413d0585  $engine/viridithas.nnue.zst" | shasum -a 256 -c -
rm "$engine/src/main.rs" "$engine/src/cli.rs"
git -C "$engine" apply "$here/engine.patch"
