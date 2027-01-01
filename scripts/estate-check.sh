#!/usr/bin/env bash
# The `estate` lane of scripts/ci-local.sh: generated deployments handed to the tool that runs them.
# For the compose pack's committed output (packs/compose/typescript/test/golden/), it runs
# `docker compose config` on every file, then starts every compose.test.yaml and the pack's own
# live check, waits until each service is healthy, tries what the model declares about each test
# stack (migrations as the owner, every role's grants, a volume, provision.sh run again), and
# removes them.
# For the systemd pack's (packs/systemd/typescript/test/golden/), it runs `systemd-analyze verify`
# and shellcheck, then deploys, swaps and rolls back in a container whose PID 1 is systemd, and
# gives a deployed app a PostgreSQL container to read and write. The systemd container gets no
# privilege, no added capability and no mount, and no unit is installed here.
# For the Railway pack's (packs/railway/typescript/test/golden/), it runs shellcheck, and each script
# against a stand-in for the Railway CLI and the key store. Nothing here calls Railway.
#
# The tests import no package, so nothing needs installing or building first, and a change to
# core cannot turn this red: the `packs` lane holds the committed files to the generator.
#
# Every Compose project and container is named with this run's own prefix. The tests remove what they start;
# the trap removes what a killed run left, by that prefix and nothing else.
set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

export MO_COMPOSE_LIVE=1
export MO_COMPOSE_LIVE_PROJECT="mo-estate-$$-$RANDOM"
export MO_SYSTEMD_LIVE=1
export MO_RAILWAY_LIVE=1
export MO_SYSTEMD_LIVE_PREFIX="$MO_COMPOSE_LIVE_PROJECT-systemd"
tests_pid=""
# The tests put their working copies here, so a killed run's go too.
run_dir="$(mktemp -d "${DEV_SCRATCH:-${TMPDIR:-/tmp}}/mo-estate.XXXXXX")" || exit 1

# shellcheck disable=SC2329 # the trap below calls it
clean_up() {
  trap '' INT TERM
  # The tests run in their own process group, so a docker command they are in ends with them.
  [ -n "$tests_pid" ] && kill -- "-$tests_pid" 2>/dev/null && wait "$tests_pid" 2>/dev/null
  local p
  for p in $(docker compose ls --all --quiet --filter "name=^$MO_COMPOSE_LIVE_PROJECT-" 2>/dev/null); do
    echo "estate: removing $p, which the tests left" >&2
    docker compose --project-name "$p" down --volumes --remove-orphans >&2
  done
  # The record of a pause is a volume of its own, which compose down does not know.
  for p in $(docker volume ls --quiet --filter "name=^$MO_COMPOSE_LIVE_PROJECT-" 2>/dev/null); do
    echo "estate: removing volume $p, which the tests left" >&2
    docker volume rm --force "$p" >&2
  done
  for p in $(docker ps --all --format '{{.Names}}' --filter "name=^$MO_SYSTEMD_LIVE_PREFIX-" 2>/dev/null); do
    echo "estate: removing $p, which the tests left" >&2
    docker rm --force --volumes "$p" >&2
  done
  rm -rf "$run_dir"
}
trap clean_up EXIT
trap 'exit 130' INT TERM

rc=0
# run_tests <pack> <test file>...
run_tests() {
  local pack="$1"; shift
  set -m # job control gives the tests a process group of their own
  ( cd "$ROOT/packs/$pack/typescript" && DEV_SCRATCH="$run_dir" exec bun test "$@" ) &
  tests_pid=$!
  set +m
  wait "$tests_pid" || rc=1
  tests_pid=""
}
run_tests compose ./test/tools.test.ts ./test/live.test.ts ./test/pause.live.test.ts ./test/test-stack.live.test.ts
run_tests systemd ./test/tools.test.ts ./test/live.test.ts ./test/control-live.test.ts ./test/pause-live.test.ts ./test/volume-live.test.ts ./test/service-settings-live.test.ts
run_tests railway ./test/tools.test.ts ./test/scripts.test.ts
exit "$rc"
