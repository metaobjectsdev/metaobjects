#!/usr/bin/env bash
# Test of the mutation step's scope in scripts/ci-local.sh (gate_completeness_diff).
#
# The step mutates the listed files a change touches, and goes FULL when it cannot tell. The
# no-mistakes gate reruns a failed test command on the base commit in a bare copy, where no
# base resolves; going FULL there mutated every listed file to judge no change at all. This
# checks that the copy skips, and that nothing merely resembling it does.
#
# The functions are read out of ci-local.sh itself, so this tests the shipped code; the script
# cannot be sourced whole because it runs CI. Stryker and bun are stubbed, so nothing is
# mutated. The repositories are throwaway ones under $DEV_SCRATCH, removed at the end.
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

defs="$(sed -n '/^MUTATION_PKG=/p; /^mutation_base() {/p; /^is_base_comparison_copy() {/,/^}/p; /^gate_completeness_diff() {/,/^}/p' scripts/ci-local.sh)"
for fn in mutation_base is_base_comparison_copy gate_completeness_diff; do
  grep -q "^$fn() {" <<<"$defs" || { echo "FAIL: $fn not found in scripts/ci-local.sh" >&2; exit 1; }
done
MO_SELECT_LIB=1 source scripts/ci-select-lanes.sh
eval "$defs"
gate_completeness() { echo "RAN full"; }
stryker_run() { echo "RAN $*"; }
bun() { printf 'src/a.ts\nsrc/b.ts\n'; } # the `mutate` list, normally read from stryker.conf.mjs

# The caller's own settings and the invoking hook's repository must not leak in.
unset MO_CI_MUTATION_SCOPE MO_CI_MUTATION_BASE GITHUB_BASE_REF GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
export GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=advice.detachedHead GIT_CONFIG_VALUE_0=false
export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@example.com GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@example.com

tmp="$(mktemp -d "${DEV_SCRATCH:-${TMPDIR:-/tmp}}/mo-ci-mutation.XXXXXX")" || exit 1
tmp="$(cd "$tmp" && pwd -P)" || exit 1
trap 'rm -rf "$tmp"' EXIT

# scope <repo> — what the step does there: skip, full, or the files it mutates.
scope() {
  local out
  out="$(cd "$1" && gate_completeness_diff 2>&1)" || { echo "failed: $out"; return; }
  case "$out" in
    *"RAN full"*)       echo full ;;
    *"RAN --mutate "*)  echo "${out##*RAN --mutate }" ;;
    *"SKIP mutation: this is the no-mistakes base-comparison copy"*) echo skip-comparison ;;
    *"SKIP mutation: none of"*) echo skip-unchanged ;;
    *) echo "unexpected: $out" ;;
  esac
}

# A project with two commits on main, and a detached gate worktree of a bare repo: its branch
# is one commit ahead of main, and the worktree one commit ahead of the branch.
git init -q -b main "$tmp/project"
mkdir -p "$tmp/project/$MUTATION_PKG/src"
( cd "$tmp/project/$MUTATION_PKG" && echo 1 > src/a.ts && echo 1 > src/b.ts && echo 1 > stryker.conf.mjs \
    && git add -A && git commit -qm one && echo 2 > src/b.ts && git commit -qam two )
base="$(git -C "$tmp/project" rev-parse HEAD)"
gate="$tmp/gate/.no-mistakes/worktrees/0123abcd/RUN1"
mkdir -p "$(dirname "$gate")"
bare="$tmp/gate/.no-mistakes/repos/0123abcd.git"
git clone -q --bare "$tmp/project" "$bare"
git -C "$bare" branch -q -m main topic
git -C "$bare" worktree add -q --detach "$gate" topic
( cd "$gate" && echo 2 > "$MUTATION_PKG/src/a.ts" && git commit -qam change \
    && git update-ref refs/heads/topic HEAD && git commit -q --allow-empty -m "gate fix" )

# copy <dir> [<origin>] — clone the gate's worktree and check out the base, as the gate does.
copy() {
  mkdir -p "$(dirname "$1")"
  git clone -q "${2:-$gate}" "$1" && git -C "$1" checkout -q --detach "$base"
}

cmp="$tmp/no-mistakes-test-base-42/base"
copy "$cmp"
check skip-comparison "$(scope "$cmp")" "the base-comparison copy has nothing to mutate"
check full "$(MO_CI_MUTATION_SCOPE=full scope "$cmp")" "MO_CI_MUTATION_SCOPE=full wins in the comparison copy"
check full "$(MO_CI_MUTATION_BASE=origin/nope scope "$cmp")" "a base named outright that does not resolve goes full"

# Each fact alone is not enough: break one at a time.
echo 3 > "$cmp/$MUTATION_PKG/src/a.ts"
check full "$(scope "$cmp")" "a modified tracked file in the copy goes full"
git -C "$cmp" checkout -q -- .
git -C "$cmp" checkout -q -b work
check full "$(scope "$cmp")" "the copy with a branch checked out goes full"
git -C "$cmp" checkout -q --detach
git -C "$cmp" commit -q --allow-empty -m "not in the branch"
check full "$(scope "$cmp")" "a HEAD that is not an ancestor of the branch goes full"
git -C "$cmp" checkout -q --detach "$base"
git -C "$cmp" remote set-url origin "https://example.com/.no-mistakes/worktrees/0123abcd/RUN1"
check full "$(scope "$cmp")" "an origin that is not a local gate worktree goes full"
git -C "$cmp" remote set-url origin "$gate"
check skip-comparison "$(scope "$cmp")" "the restored copy skips again"

copy "$tmp/elsewhere/base"
check full "$(scope "$tmp/elsewhere/base")" "the same clone in an ordinary folder goes full"
git clone -q "$bare" "$tmp/plain"
copy "$tmp/no-mistakes-test-base-43/base" "$tmp/plain"
check full "$(scope "$tmp/no-mistakes-test-base-43/base")" "a comparison-named clone of an ordinary checkout goes full"

shallow="$tmp/no-mistakes-test-base-44/base"
mkdir -p "$(dirname "$shallow")"
git clone -q --depth 1 --no-single-branch "file://$gate" "$shallow"
git -C "$shallow" remote set-url origin "$gate"
git -C "$shallow" checkout -q --detach origin/topic
check full "$(scope "$shallow")" "a shallow clone goes full"
git clone -q "$gate" "$tmp/no-main"
check full "$(scope "$tmp/no-main")" "a clone without origin/main goes full"
git init -q "$tmp/no-remote" && git -C "$tmp/no-remote" pull -q "$tmp/project" main
check full "$(scope "$tmp/no-remote")" "a repository with no remote goes full"

# The normal branch run.
git clone -q "$tmp/project" "$tmp/branch"
git -C "$tmp/branch" checkout -q -b topic
check skip-unchanged "$(scope "$tmp/branch")" "a branch that touches no listed file skips"
echo 3 > "$tmp/branch/$MUTATION_PKG/src/b.ts"
git -C "$tmp/branch" commit -qam change
check src/b.ts "$(scope "$tmp/branch")" "a branch mutates only the listed files it changed"
echo 3 > "$tmp/branch/$MUTATION_PKG/stryker.conf.mjs"
check full "$(scope "$tmp/branch")" "a changed stryker.conf.mjs goes full"

if [ "$fails" -gt 0 ]; then echo "$fails check(s) failed" >&2; exit 1; fi
echo "mutation scope: all checks passed"
