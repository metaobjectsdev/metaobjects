#!/usr/bin/env bash
# Test of the one CPU limit in scripts/ci-local.sh (MO_CI_CPUS).
#
# A run has one limit in cores. The lanes running together split it, and each lane's share sets
# the worker counts of the tools it starts. Before that every tool had a limit of its own, and
# one run could keep 13.7 cores busy.
#
# The functions are read out of ci-local.sh itself, so this tests the shipped code. The script
# cannot be sourced whole because it runs CI. The machine's core count and the lanes are stubs:
# the real run_lanes and lane_start run, but each lane only writes down the limits it was given.
set -uo pipefail
cd "$(dirname "$0")/.." || exit 1

fails=0
check() { # check "<expected>" "<got>" "<what>"
  if [ "$2" != "$1" ]; then
    echo "FAIL: $3 -> '$2' (expected '$1')" >&2; fails=$((fails+1))
  else
    echo "ok:   $3 -> '$2'"
  fi
}

for fn in cpu_min cpu_budget cpu_lane_share cpu_remember cpu_cap cpu_apply_share lane_start run_lanes; do
  def="$(sed -n "/^$fn() {.*}\$/{p;q}; /^$fn() {/,/^}/p" scripts/ci-local.sh)"
  [ -n "$def" ] || { echo "FAIL: $fn not found in scripts/ci-local.sh" >&2; exit 1; }
  eval "$def"
done

# This test runs inside ci-local.sh, which has already exported a share: start clean.
unset MO_CI_CPUS MO_CI_JOBS MO_CI_PY_WORKERS MO_CI_TS_WORKERS MO_CI_JVM_FORKS NM_BUILD_JOBS GITHUB_ACTIONS \
  CARGO_BUILD_JOBS RUST_TEST_THREADS DOTNET_PROCESSOR_COUNT MAVEN_OPTS MAVEN_DEBUG_OPTS
TMP="$(mktemp -d "${DEV_SCRATCH:-${TMPDIR:-/tmp}}/ci-cpu-budget.XXXXXX")" || exit 1
trap 'rm -rf "${TMP:?}"' EXIT

echo "── the run's limit"
MACHINE=28
machine_cpus() { echo "$MACHINE"; }
budget() { ( [ $# -eq 0 ] || export "$@"; cpu_budget ); }   # budget [VAR=value...]
check 8  "$(budget)"                                  "28 cores, nothing set"
check 12 "$(budget MO_CI_CPUS=12)"                    "MO_CI_CPUS=12"
check 28 "$(budget MO_CI_CPUS=64)"                    "never more than the machine has"
check 5  "$(budget NM_BUILD_JOBS=5)"                  "the validation tool's lower limit is honoured"
check 8  "$(budget NM_BUILD_JOBS=20)"                 "the validation tool's higher limit raises nothing"
check 0  "$(budget GITHUB_ACTIONS=true)"              "a GitHub runner has no limit"
check 3  "$(budget GITHUB_ACTIONS=true MO_CI_CPUS=3)" "a GitHub runner with MO_CI_CPUS set has one"
MACHINE=4
check 4  "$(budget)"                                  "4 cores, nothing set"

echo "── the split between lanes"
# Runs the real scheduler. A lane records its limits, then waits until every lane that can run
# beside it has started, so the shares written down are the ones held at the same time.
mem_available_mb() { :; }
lane_has_memory() { return 0; }
sleep() { command sleep 0.05; }   # the scheduler polls once a second; these lanes end at once
lane_report() { : > "$CI_TMP/lane-$1.done"; }
LANE_WARMUP_S=30
limits() { echo "$MO_CI_CPUS $MO_CI_PY_WORKERS $MO_CI_TS_WORKERS $MO_CI_JVM_FORKS $CARGO_BUILD_JOBS $RUST_TEST_THREADS $DOTNET_PROCESSOR_COUNT $CPU_STRYKER $CPU_JVM"; }
stub_lane() {
  limits > "$CI_TMP/limits.$name"
  local n=0; while [ "$(ls "$CI_TMP" | grep -c '^limits\.')" -lt "$TOGETHER" ] && [ "$n" -lt 200 ]; do sleep 0.05; n=$((n + 1)); done
}
split() { # split <cores> <lanes at once> <lanes> [VAR=value...] — each lane's limits, in start order
  local cores="$1" at_once="$2" lanes="$3"; shift 3
  ( [ $# -eq 0 ] || export "$@"
    CI_TMP="$(mktemp -d "$TMP/run.XXXXXX")"; MO_CI_JOBS="$at_once"; CPU_BUDGET="$cores"; TOGETHER="$(cpu_min "$at_once" "$lanes")"
    cpu_remember; cpu_apply_share "$cores"
    LANE_NAMES=(); LANE_AFTER=(); LANE_FNS=(); LANE_PID=()
    for ((k = 1; k <= lanes; k++)); do LANE_NAMES+=("l$k"); LANE_AFTER+=(""); LANE_FNS+=(stub_lane); done
    run_lanes > "$CI_TMP/out"
    for ((k = 1; k <= lanes; k++)); do cat "$CI_TMP/limits.l$k"; done )
}
shares() { split "$@" | cut -d' ' -f1 | paste -sd' ' -; }
check "8"     "$(shares 8 3 1)" "one lane gets all 8"
check "4 4"   "$(shares 8 3 2)" "two lanes"
check "3 3 2" "$(shares 8 3 3)" "three lanes"
check "8 8"   "$(shares 8 1 2)" "one lane at a time: a finished lane gives its share back"
check "1 1 1" "$(shares 2 3 3)" "a share is never below 1"

# For every limit and one, two and three lanes together: no tool's counts add up to more than
# the limit, and none is below 1.
bad=""
for cores in 3 4 5 8 13; do
  for lanes in 1 2 3; do
    out="$(split "$cores" 3 "$lanes" | awk -v c="$cores" '
      { for (i = 1; i <= NF; i++) { sum[i] += $i; if ($i < 1) low = 1 } n = NF }
      END { for (i = 1; i <= n; i++) if (sum[i] > c) over = 1; print (n == 9 && !low && !over) ? "ok" : "bad" }')"
    [ "$out" = ok ] || bad="$bad $cores/$lanes"
  done
done
check "" "$bad" "every tool's counts stay within 3, 4, 5, 8 and 13 cores for one, two and three lanes"

echo "── values the caller set"
field() { cut -d' ' -f"$1" | paste -sd' ' -; }
check "16 16 16" "$(split 8 3 3 MO_CI_PY_WORKERS=16 | field 2)" "MO_CI_PY_WORKERS=16 wins"
check "5 5 5"    "$(split 8 3 3 MO_CI_TS_WORKERS=5 | field 3)"  "MO_CI_TS_WORKERS=5 wins"
check "7 7 7"    "$(split 8 3 3 MO_CI_JVM_FORKS=7 | field 4)"   "MO_CI_JVM_FORKS=7 wins"
check "3 3 2"    "$(split 8 3 3 CARGO_BUILD_JOBS=8 | field 5)"  "the validation tool's CARGO_BUILD_JOBS=8 does not raise a share"
check "1 1 1"    "$(split 8 3 3 RUST_TEST_THREADS=1 | field 6)" "a lower RUST_TEST_THREADS stands"
check "2 2 2"    "$(split 8 3 3 DOTNET_PROCESSOR_COUNT=2 | field 7)" "a lower DOTNET_PROCESSOR_COUNT stands"
maven() { ( export "$1"; cpu_remember; cpu_apply_share 3; echo "${MAVEN_OPTS:-} | $MAVEN_DEBUG_OPTS" ); }
check "-Xmx1g | -XX:ActiveProcessorCount=3" "$(maven MAVEN_OPTS=-Xmx1g)" "MAVEN_OPTS is left alone"
check " | -Xdebug -XX:ActiveProcessorCount=3" "$(maven MAVEN_DEBUG_OPTS=-Xdebug)" "MAVEN_DEBUG_OPTS keeps what it had"
check "-XX:ActiveProcessorCount=2 | -XX:ActiveProcessorCount=2" "$(maven MAVEN_OPTS=-XX:ActiveProcessorCount=2)" "a lower processor count in MAVEN_OPTS stands"

echo "── the whole script"
mode() { ( [ $# -eq 0 ] || export "$@"; MO_CI_LIST_ONLY=1 scripts/ci-local.sh 2>&1 | sed -n 's/^metaobjects local CI  (mode: \(.*\))$/\1/p' ); }
BASE="full — all ports + reactor + docker"
check "$BASE, 2 lanes at once, at most 2 cores" "$(mode MO_CI_CPUS=2)"              "no more lanes than cores by default"
check "$BASE, 4 lanes at once, at most 2 cores" "$(mode MO_CI_CPUS=2 MO_CI_JOBS=4)" "MO_CI_JOBS=4 wins"
check "$BASE, 3 lanes at once"                  "$(mode GITHUB_ACTIONS=true)"       "on a GitHub runner nothing changes"
check "MO_CI_CPUS must be a positive integer (got '0')" "$(MO_CI_CPUS=0 scripts/ci-local.sh 2>&1)" "MO_CI_CPUS=0 is refused"

if [ "$fails" -gt 0 ]; then echo "$fails check(s) failed" >&2; exit 1; fi
echo "CPU limit: all checks passed"
