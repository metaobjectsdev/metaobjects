#!/usr/bin/env bash
# Test of the one-run-per-checkout claim in scripts/ci-local.sh (claim_checkout).
#
# Two runs in one checkout rebuild server/java and server/rust under each other and fail
# each other's lanes (java-reactor NoClassDefFoundError, the Rust api_contract probe's 404),
# so a run claims the checkout and a second one refuses. A claim left by a killed run, or
# one whose pid now names another process, must not lock the checkout for good.
#
# Part 1 reads the functions out of ci-local.sh itself, so it tests the shipped code; the
# script cannot be sourced whole because it runs CI. Part 2 runs the real ci-local.sh with a
# stand-in cargo. Both run in a throwaway git repository under $DEV_SCRATCH, removed at the
# end.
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
  "no claim lock is left behind"

sleep 300 & sleeper=$!
printf '%s %s\n' "$sleeper" "$(ci_proc_start "$sleeper")" > "$claim"
check refused "$(attempt)" "a claim held by a live run is refused"
check "$sleeper" "$(cut -d' ' -f1 "$claim")" "a refusal leaves the live claim in place"
printf '%s %s\n' "$sleeper" "$(TZ=UTC0 ci_proc_start "$sleeper")" > "$claim"
check refused "$(export TZ=JST-9; attempt)" "a live claim is refused from another time zone"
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

# rival — while one run is judging a left-over claim, a second run tries for it too.
printf '%s %s\n' "$gone" "Thu Jan  1 00:00:00 1970" > "$claim"
first="$(
  eval "real_$(declare -f ci_proc_start)"
  ci_proc_start() {
    if [ "$1" = "$gone" ] && [ ! -e "$tmp/rival" ]; then
      : > "$tmp/rival"
      ( ci_proc_start() { real_ci_proc_start "$@"; }; attempt ) > "$tmp/rival"
    fi
    real_ci_proc_start "$1"
  }
  attempt
)"
check "claimed refused" "$first $(cat "$tmp/rival")" "two runs after one left-over claim: only one gets it"
rm -f "$claim"

# ── 2. the real ci-local.sh ───────────────────────────────────────────────────
mkdir -p "$tmp/repo/scripts/lib" "$tmp/repo/server/rust" "$tmp/bin"
cp scripts/ci-local.sh scripts/ci-select-lanes.sh "$tmp/repo/scripts/"
cp scripts/lib/maven-private-repo.sh scripts/lib/java-shards.sh "$tmp/repo/scripts/lib/"
cat > "$tmp/bin/cargo" <<'STUB'
#!/usr/bin/env bash
echo ran >> "$CLAIM_TEST_DIR/cargo-calls"
if [ ! -e "$CLAIM_TEST_DIR/second" ]; then
  : > "$CLAIM_TEST_DIR/second"
  env -u MO_CI_CLAIM_HOLDER "$CLAIM_TEST_DIR/repo/scripts/ci-local.sh" --only rust --no-integration >/dev/null 2>&1
  echo $? > "$CLAIM_TEST_DIR/second"
fi
exit 1
STUB
chmod +x "$tmp/bin/cargo"
real_run() { # prints the exit status of a real run that selects the rust lane
  ( cd "$tmp/repo" && env -u MO_CI_CLAIM_HOLDER MO_CI_LIST_ONLY=0 CLAIM_TEST_DIR="$tmp" PATH="$tmp/bin:$PATH" \
      scripts/ci-local.sh --only rust --no-integration >/dev/null 2>&1 )
  echo $?
}

sleep 300 & sleeper=$!
printf '%s %s\n' "$sleeper" "$(ci_proc_start "$sleeper")" > "$claim"
check 2 "$(real_run)" "ci-local.sh refuses while a live claim exists"
check no "$([ -e "$tmp/cargo-calls" ] && echo yes || echo no)" "a refused ci-local.sh runs no lane"
kill "$sleeper" 2>/dev/null; wait "$sleeper" 2>/dev/null; sleeper=""
rm -f "$claim"

check 1 "$(real_run)" "a claimed ci-local.sh run reaches its lane (the stand-in cargo fails it)"
check 2 "$(cat "$tmp/second" 2>/dev/null)" "a second run started while the first is going refuses"
check no "$([ -e "$claim" ] && echo yes || echo no)" "the claim file is gone after a claimed run exits"

if [ "$fails" -gt 0 ]; then echo "$fails check(s) failed" >&2; exit 1; fi
echo "checkout claim: all checks passed"
