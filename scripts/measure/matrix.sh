#!/usr/bin/env bash
# An experiment, not a part of the gate. Runs the window tests once in each configuration, one
# configuration after the other, and prints every log, so that one CI job compares them on one
# machine. A configuration is SHARDS:VARIANT, see scripts/measure/service-variant.sh.
# Usage: scripts/measure/matrix.sh ROTATE CONFIGURATION...
# ROTATE moves the start of the order, so that reruns of the job do not always measure the
# same configuration first. A failing configuration does not stop the others.
# MEASURE_RUNNER_OPTIONS holds runner options for every run, for example --spec with one file.
set -u
cd "$(git rev-parse --show-toplevel)" || exit 2
rotate=$1
shift
configurations=("$@")
count=${#configurations[@]}

pnpm --dir crates/app/view install --frozen-lockfile || exit 1
pnpm --dir crates/app/view run build || exit 1
cargo build -p zobrist-app -p zobrist-cli --features webdriver --locked || exit 1

echo "measure: machine $(nproc) cores, $(grep -m1 'model name' /proc/cpuinfo | cut -d: -f2 | xargs), $(awk '/MemTotal/{printf "%.0f GB", $2/1e6}' /proc/meminfo)"
summary=target/measure/summary.tsv
mkdir -p target/measure
printf 'position\tconfiguration\tstatus\twall\tcpu_busy_share\n' >"$summary"
for position in $(seq 0 $((count - 1))); do
  configuration=${configurations[$(((position + rotate) % count))]}
  shards=${configuration%%:*}
  variant=${configuration#*:}
  out="target/measure/$variant-shards-$shards"
  rm -rf "$out"
  scripts/measure/service-variant.sh "$variant" || exit 1
  # shellcheck disable=SC2086
  scripts/check-e2e-measured.sh "$shards" "$out" ${MEASURE_RUNNER_OPTIONS:-}
  status=$?
  wall=$(awk -F'\t' '$1=="wall"{print $2}' "$out/meta.tsv")
  busy=$(awk -F'\t' '$1=="cpu_busy_share"{print $2}' "$out/meta.tsv")
  printf '%s\t%s\t%s\t%s\t%s\n' "$position" "$configuration" "$status" "$wall" "$busy" >>"$summary"
  echo "measure: begin configuration=$configuration position=$position status=$status wall=$wall cpu_busy_share=$busy"
  for log in "$out"/shard-*.log; do
    echo "measure: begin log=$(basename "$log")"
    cat "$log"
    echo "measure: end log=$(basename "$log")"
  done
  echo "measure: end configuration=$configuration"
done
scripts/measure/service-variant.sh original
echo "measure: summary"
cat "$summary"
