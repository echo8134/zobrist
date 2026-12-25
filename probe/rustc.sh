#!/usr/bin/env bash
# The engine has no code for PC processors without AVX2, so it alone is compiled for AVX2.
rustc=$1
shift
if [[ " $* " == *" --crate-name viridithas "* && " $* " == *" --target x86_64"* ]]; then
  exec "$rustc" "$@" -C target-cpu=x86-64-v3
fi
exec "$rustc" "$@"
