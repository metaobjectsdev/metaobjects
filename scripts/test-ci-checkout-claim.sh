#!/usr/bin/env bash
# Test of the one-run-per-checkout claim in scripts/ci-local.sh (claim_checkout).
#
# Two runs in one checkout rebuild server/java and server/rust under each other and fail
# each other's lanes (java-reactor NoClassDefFoundError, the Rust api_contract probe's 404),
# so a run claims the checkout and a second one refuses. A claim left by a killed run, or
# one whose pid now names another process, must not lock the checkout for good.
#
# The functions are read out of ci-local.sh itself, so this tests the shipped code. The
# script cannot be sourced whole because it runs CI. Each case runs in a throwaway git
# repository under $DEV_SCRATCH, removed at the end.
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

defs="$(sed -n '/^ci_proc_start() {/p; /^claim_checkout() {/,/^}/p' scripts/ci-local.sh)"
[ -n "$defs" ] || { echo "FAIL: claim_checkout not found in scripts/ci-local.sh" >&2; exit 1; }
eval "$defs"

tmp="$(mktemp -d "${DEV_SCRATCH:-${TMPDIR:-/tmp}}/mo-ci-claim.XXXXXX")"
sleeper=""
trap '[ -n "$sleeper" ] && kill "$sleeper" 2>/dev/null; rm -rf "$tmp"' EXIT
git init -q "$tmp/repo"
claim="$(cd "$tmp/repo" && git rev-parse --absolute-git-dir)/mo-ci-local.claim"

# attempt — claim the checkout in a subshell (a refusal exits); prints the outcome.
attempt() {
  ( cd "$tmp/repo" && CI_CLAIM="" && claim_checkout 2>/dev/null && [ "$CI_CLAIM" = "$claim" ] && echo claimed ) \
    || echo refused
}

check claimed "$(attempt)" "a free checkout is claimed"
check "$$ $(ci_proc_start $$)" "$(cat "$claim")" "the claim names this run's pid and start time"
rm -f "$claim"
exported="$(cd "$tmp/repo" && MO_CI_CLAIM_HOLDER="" && claim_checkout 2>/dev/null && bash -c 'echo "$MO_CI_CLAIM_HOLDER"')"
check "$(cat "$claim")" "$exported" "a claiming run exports its claim to the runs it starts"
check 0 "$(find "$(dirname "$claim")" -name 'mo-ci-local.claim.*' | wc -l | tr -d ' ')" \
  "no staging file is left beside the claim"

sleep 300 & sleeper=$!
printf '%s %s\n' "$sleeper" "$(ci_proc_start "$sleeper")" > "$claim"
check refused "$(attempt)" "a claim held by a live run is refused"
check "$sleeper" "$(cut -d' ' -f1 "$claim")" "a refusal leaves the live claim in place"
# nested — a run started by the claimant inherits MO_CI_CLAIM_HOLDER (the reaper-kill test
# starts ci-local from inside a full run); it runs without taking or releasing the claim.
nested() {
  ( cd "$tmp/repo" && CI_CLAIM="" && MO_CI_CLAIM_HOLDER="$1" && claim_checkout 2>/dev/null \
      && [ -z "$CI_CLAIM" ] && echo nested ) || echo refused
}
check nested "$(nested "$(cat "$claim")")" "a run started by the live claimant runs inside its claim"
check "$sleeper" "$(cut -d' ' -f1 "$claim")" "a nested run leaves the claimant's claim in place"
check refused "$(nested "$sleeper Thu Jan  1 00:00:00 1970")" \
  "a run carrying some other claim is still refused"

printf '%s %s\n' "$sleeper" "Thu Jan  1 00:00:00 1970" > "$claim"
check claimed "$(attempt)" "a claim whose pid now belongs to a later process is replaced"

kill "$sleeper" 2>/dev/null; wait "$sleeper" 2>/dev/null; gone="$sleeper"; sleeper=""
printf '%s %s\n' "$gone" "Thu Jan  1 00:00:00 1970" > "$claim"
check claimed "$(attempt)" "a claim left by a run that is gone is replaced"

# The run must take the claim and give it back, or the function is dead code this keeps green.
check 1 "$(grep -c '^\[ "\${MO_CI_LIST_ONLY:-0}" = "1" \] || claim_checkout$' scripts/ci-local.sh)" \
  "ci-local.sh claims the checkout unless it only lists"
check 1 "$(sed -n '/^ci_cleanup() {/,/^}/p' scripts/ci-local.sh | grep -c 'rm -f "\$CI_CLAIM"')" \
  "ci_cleanup releases the claim"

if [ "$fails" -gt 0 ]; then echo "$fails check(s) failed" >&2; exit 1; fi
echo "checkout claim: all checks passed"
