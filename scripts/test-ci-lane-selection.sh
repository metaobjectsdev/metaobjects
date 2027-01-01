#!/usr/bin/env bash
# Test of the affected-lane selection: scripts/ci-lane-map.txt as read by
# scripts/ci-select-lanes.sh, and `scripts/ci-local.sh --affected` end to end.
#
# Part 1 feeds fixed change sets into both readings of the map: validation's
# (select_validation_lanes) and the hosted workflows' (select_lanes). A shared path must be
# ts-fast for the first and every lane for the second. Part 2 asserts the map itself is well
# formed and that a broken one widens both. Part 3 builds a throwaway repository and runs the
# real `ci-local.sh --affected` in it, so the git side (merge base, committed + uncommitted +
# untracked, fail-open, the base-comparison copy) is exercised and not just the pure function.
# Nothing here runs a lane.
set -uo pipefail
cd "$(dirname "$0")/.." || exit 1
MO_SELECT_LIB=1 source scripts/ci-select-lanes.sh

fails=0
check() { # check "<expected>" "<got>" "<what>"
  if [ "$2" != "$1" ]; then
    echo "FAIL: $3 -> '$2' (expected '$1')" >&2; fails=$((fails+1))
  else
    echo "ok:   $3 -> '${2:-<none>}'"
  fi
}
lanes()  { select_validation_lanes "$@"; echo "$SELECTED_LANES"; }   # what validation runs
hosted() { select_lanes "$@"; echo "$SELECTED_LANES"; }              # what the hosted workflows run
shared() { # shared <path...>: a shared path is one cheap lane here, and every lane on the PR
  check "ts-fast" "$(lanes "$@")"  "validation, shared: $*"
  check "$ALL"    "$(hosted "$@")" "hosted, shared: $*"
}

ALL="ts-fast ts-unit java-slow python csharp rust packs"

# ── 1. change sets ────────────────────────────────────────────────────────────
check "ts-fast ts-unit packs" "$(lanes server/typescript/packages/cli/src/x.ts)"          "one port: typescript, with the packs canary"
check "ts-fast ts-unit packs" "$(lanes client/web/packages/react/src/y.tsx)"              "one port: the web client is typescript's"
check "packs"            "$(lanes packs/demo/typescript/src/index.ts packs/demo/pack.json)" "a pack-only change selects only the packs lane (ADR-0069)"
check "ts-fast ts-unit"  "$(lanes examples/lists-and-pages/src/a.ts)"                      "the lists-and-pages example runs no pack canary"
check "ts-fast ts-unit"  "$(lanes examples/dynamic-grid/src/a.ts)"                         "the dynamic-grid example runs no pack canary"
check "java-slow"        "$(lanes server/java/metadata/src/main/java/A.java server/java/codegen-kotlin/src/main/kotlin/B.kt)" "one port: java and kotlin"
check "python"           "$(lanes server/python/src/metaobjects/loader.py)"               "one port: python"
check "csharp"           "$(lanes server/csharp/MetaObjects/Loader.cs)"                   "one port: csharp"
check "rust"             "$(lanes server/rust/metaobjects/src/loader.rs)"                 "one port: rust"
check "ts-fast ts-unit python packs" "$(lanes server/python/b.py server/typescript/a.ts)" "two ports, given out of order, run in lane order"
check "ts-fast ts-unit java-slow python csharp packs" "$(lanes server/csharp/a.cs server/java/b.java server/python/c.py server/typescript/d.ts)" "all four ports touched"
shared fixtures/conformance/foo/meta.json
shared spec/metamodel.md
shared agent-context/skills/x.md
shared scripts/ci-local.sh
shared scripts/ci-lane-map.txt
shared examples/dynamic-grid/scripts/prove-runtime-screen.tsx
shared .github/workflows/local-ci.yml
shared weird-new-toplevel/file.txt
shared .no-mistakes.yaml
shared docs/x.md fixtures/y.json
shared docs/recipes/generators/typescript/x.ts
shared docs/features/cli.md
shared docs/ports/java.md
shared examples/foo/README.md
shared agent-context-shipped/files/x.md
shared package.json
check "ts-fast python"   "$(lanes server/python/a.py fixtures/y.json)"                    "a python change with a fixture: python and the cheap lane"
check "$ALL"             "$(hosted server/python/a.py fixtures/y.json)"                   "the same change on the pull request runs every lane"
check "python"           "$(hosted server/python/a.py)"                                   "a one-port change is the same lane on the pull request"
check "ts-fast ts-unit packs" "$(lanes server/typescript/a.ts docs/x.md)"                 "a shared path adds nothing to a typescript change"
check ""                 "$(lanes README.md CHANGELOG.md CONTRIBUTING.md)"                "root prose only: no test lane, the gates lane checks it"
check ""                 "$(lanes changelog.d/some-fix.md)"                               "a changelog fragment is prose: no test lane"
check "python"           "$(lanes server/python/README.md)"                               "a port's own markdown still selects the port"
check ""                 "$(lanes)"                                                       "empty diff: no test lane"

select_lanes; check "  no changed paths: nothing to run" "$SELECTION_REPORT" "empty diff says why"
select_lanes server/java/A.java server/java/B.java server/java/C.java server/java/D.java server/java/E.java server/java/F.java
case "$SELECTION_REPORT" in
  *"java-slow <- server/java/*"*"server/java/A.java"*"and 2 more"*) echo "ok:   the report names the rule, the paths and how many it elided" ;;
  *) echo "FAIL: report does not name rule, paths and the elided count: $SELECTION_REPORT" >&2; fails=$((fails+1)) ;;
esac

# ports, for the hosted workflows' detect jobs: derived from the same lanes
check "ts python" "$(MO_AFFECTED_TEST=1 bash -c 'source scripts/ci-affected-ports.sh; map_paths_to_ports server/typescript/a.ts server/python/b.py')" "ports derive from lanes"
check "ts" "$(MO_AFFECTED_TEST=1 bash -c 'source scripts/ci-affected-ports.sh; map_paths_to_ports packs/demo/pack.json')" "a pack change is the ts port, whose hosted job runs the packs lane"

# ── 2. the map ────────────────────────────────────────────────────────────────
check "" "$(lane_map_problems)" "the committed map is well formed"

bad="$(mktemp "${DEV_SCRATCH:-${TMPDIR:-/tmp}}/ci-lane-map-bad.XXXXXX")"
printf '%s\n' 'server/python/* | pyton | typo in a lane name' 'weird/* | ALL | no catch-all follows' > "$bad"
check "yes" "$([ -n "$(CI_LANE_MAP="$bad" lane_map_problems)" ] && echo yes || echo no)" "a misspelt lane and a missing catch-all are reported"
# A map that is broken must widen, never narrow.
for reader in lanes hosted; do
  check "$ALL" "$(CI_LANE_MAP="$bad" "$reader" server/python/a.py)" "an invalid map selects every lane ($reader)"
  check "$ALL" "$(CI_LANE_MAP=/nonexistent "$reader" server/python/a.py)" "an unreadable map selects every lane ($reader)"
done
rm -f "$bad"

# ── 3. ci-local.sh --affected on a real repository ────────────────────────────
tmp="$(mktemp -d "${DEV_SCRATCH:-${TMPDIR:-/tmp}}/ci-lane-selection.XXXXXX")"
trap 'rm -rf "$tmp"' EXIT
git init -q -b main "$tmp/repo" || { echo "FAIL: cannot create a throwaway repository" >&2; exit 1; }
mkdir -p "$tmp/repo/scripts/lib" "$tmp/repo/server/python" "$tmp/repo/server/typescript" "$tmp/repo/docs"
cp scripts/ci-local.sh scripts/ci-select-lanes.sh scripts/ci-lane-map.txt scripts/ci-affected-ports.sh "$tmp/repo/scripts/"
cp scripts/lib/maven-private-repo.sh scripts/lib/java-shards.sh "$tmp/repo/scripts/lib/"
echo a > "$tmp/repo/server/python/a.py"; echo a > "$tmp/repo/server/typescript/a.ts"; echo a > "$tmp/repo/docs/a.md"
git -C "$tmp/repo" add -A
git -C "$tmp/repo" -c user.name=t -c user.email=t@example.invalid commit -q -m base
git -C "$tmp/repo" checkout -q -b change

run() { # run [ENV=val ...] — prints the selected line of the explanation
  ( cd "$tmp/repo" && env MO_CI_AFFECTED_BASE=main MO_CI_SELECTION_PRINT_ONLY=1 "$@" scripts/ci-local.sh --affected 2>&1 ) \
    | sed -n 's/^  selected: //p'
}
commit() { git -C "$tmp/repo" add -A; git -C "$tmp/repo" -c user.name=t -c user.email=t@example.invalid commit -q -m "$1"; }

check "(none)" "$(run)" "git: no change selects nothing"
echo b >> "$tmp/repo/server/python/a.py"; commit python
check "python" "$(run)" "git: a committed python change selects python"
echo b >> "$tmp/repo/server/typescript/a.ts"
check "ts-fast ts-unit python packs" "$(run)" "git: an uncommitted typescript change joins it"
commit typescript
echo b >> "$tmp/repo/README.md"
check "ts-fast ts-unit python packs" "$(run)" "git: an untracked root-prose file adds no lane"
commit prose
check "$ALL" "$(run MO_CI_FULL=1)" "MO_CI_FULL=1 selects every lane"
check "$ALL" "$(run MO_CI_AFFECTED_BASE=no-such-ref)" "an unresolvable base selects every lane"
skipped() { ( cd "$tmp/repo" && env MO_CI_AFFECTED_BASE=main MO_CI_SELECTION_PRINT_ONLY=1 "$@" scripts/ci-local.sh --affected 2>&1 ) | sed -n 's/^  skipped:  //p'; }
check "Java and Kotlin, C#, Rust. The pull request checks cover them: they run every language this change can affect (ts python)." "$(skipped)" "one line names the skipped languages and what covers them"
check "(none)" "$(skipped MO_CI_FULL=1)" "a run of every lane skips nothing"
# How the selection RUNS (MO_CI_LIST_ONLY prints the plan): several port groups are parallel
# lanes, so a change to every port is not slower than the full run; one group stays serial.
plan() { ( cd "$tmp/repo" && env MO_CI_AFFECTED_BASE=main MO_CI_LIST_ONLY=1 "$@" scripts/ci-local.sh --affected 2>&1 ); }
lane_blocks() { { grep -o '^── lane [a-z]*' || true; } | sed 's/^── lane //' | sort | paste -sd' ' -; }
check "csharp java python rust ts" "$(plan MO_CI_FULL=1 | lane_blocks)" "every port selected: one parallel lane per port group"
check "python ts"             "$(plan | lane_blocks)"             "python and typescript selected: two parallel lanes"
check "yes" "$(plan | grep 'run as parallel lanes' >/dev/null && echo yes || echo no)" "several groups are announced as parallel"
check ""    "$(plan MO_CI_AFFECTED_BASE=HEAD~2 | lane_blocks)"    "one group (typescript, the docs adds none) stays serial"
check "yes" "$(plan MO_CI_AFFECTED_BASE=HEAD~2 | grep 'ts build + typecheck' >/dev/null && echo yes || echo no)" "the serial plan still lists typescript's steps"
# A rename's OLD path counts too (ci-affected-ports.sh diffs with --no-renames, like
# changed_paths does): moving a file OUT of a path that maps broader than its destination
# must select what the old path affects, not only the new one. Before --no-renames this
# printed 'java', silently dropping the ts/python/csharp lanes agent-context selects.
mkdir -p "$tmp/repo/agent-context/skills" "$tmp/repo/server/java"
echo s > "$tmp/repo/agent-context/skills/x.md"; commit shared
git -C "$tmp/repo" mv agent-context/skills/x.md server/java/x.md; commit rename-into-java
ports() { ( cd "$tmp/repo" && scripts/ci-affected-ports.sh "$(git rev-parse HEAD~1)" HEAD ); }
check "ts java python csharp rust" "$(ports)" "git: a rename out of agent-context still selects every port"
git -C "$tmp/repo" mv server/java/x.md server/python/x.py; commit rename-java-to-python
check "java python" "$(ports)" "git: a rename between ports selects both"


# The gate reruns a failed test command on the base commit, in a clone of its worktree with no
# base ref (test.base_attribution). That copy must select the lanes of the change, not every
# lane. test-ci-mutation-scope.sh covers how the copy is recognised.
gate="$tmp/gate/.no-mistakes/worktrees/0123abcd/RUN1"
bare="$tmp/gate/.no-mistakes/repos/0123abcd.git"
mkdir -p "$(dirname "$gate")" "$tmp/no-mistakes-test-base-42"
git clone -q --bare "$tmp/repo" "$bare"
git -C "$bare" branch -q -D main
git -C "$bare" worktree add -q --detach "$gate" change
mb="$(git -C "$tmp/repo" rev-parse main)"
git -C "$gate" update-ref refs/remotes/origin/main "$mb"
git -C "$gate" checkout -q --detach "$mb"
echo c >> "$gate/server/python/a.py"; echo c >> "$gate/docs/a.md"
git -C "$gate" -c user.name=t -c user.email=t@example.invalid commit -q -am "python and docs"
copy="$tmp/no-mistakes-test-base-42/base"
git clone -q "$gate" "$copy" 2>/dev/null
git -C "$copy" checkout -q --detach "$mb"
selected_in() { ( cd "$1" && env -u MO_CI_AFFECTED_BASE -u MO_CI_MUTATION_BASE -u GITHUB_BASE_REF MO_CI_SELECTION_PRINT_ONLY=1 scripts/ci-local.sh --affected 2>&1 ) | sed -n 's/^  selected: //p'; }
check "ts-fast python" "$(selected_in "$gate")" "the gate's worktree selects the change's lanes"
check "ts-fast python" "$(selected_in "$copy")" "the base-comparison copy selects the same lanes"
git -C "$gate" update-ref -d refs/remotes/origin/main
check "$ALL" "$(selected_in "$copy")" "the copy of a worktree with no base selects every lane"

# On its own branch from main, so the change is the map alone.
git -C "$tmp/repo" checkout -q -b map-only main
echo '# a comment' >> "$tmp/repo/scripts/ci-lane-map.txt"; commit map
check "ts-fast" "$(run)" "git: editing the map is a shared change"
check "ts java python csharp rust" "$(ports)" "git: editing the map runs every port on the pull request"
echo b >> "$tmp/repo/scripts/ci-lane-map.txt"; commit broken-map
check "$ALL" "$(run)" "git: a broken map selects every lane"
# --affected is a selector; combining it with the other selectors is refused, not guessed at.
( cd "$tmp/repo" && scripts/ci-local.sh --affected --only gates >/dev/null 2>&1 ); check "2" "$?" "--affected with --only is a usage error"
( cd "$tmp/repo" && scripts/ci-local.sh --affected --quick >/dev/null 2>&1 );     check "2" "$?" "--affected with --quick is a usage error"

# The estate lane needs docker, so no path selects it under --affected. These hold it to being
# listed where it runs, and to a hosted job that runs on pushes to main: a lane nothing runs
# goes stale unseen.
list() { MO_CI_LIST_ONLY=1 scripts/ci-local.sh "$@" 2>&1 | grep -c '+ estate check'; }
check "1" "$(list --only estate)"                       "--only estate lists the estate check"
check "1" "$(list --only estate --integration-only)"    "the estate check is part of the docker half"
check "0" "$(list --only estate --no-integration)"      "--no-integration drops the estate check"
check "0" "$(list --only packs)"                        "--only packs does not include it"
check "1" "$(list)"                                     "the full run has an estate lane"
# The arguments of every strict ci-local.sh call that an enabled local-ci job makes on a push to
# main, each handed to the dry run: at least one of them has to list the estate check.
strict_calls="$(bun -e '
  const w = Bun.YAML.parse(await Bun.file(".github/workflows/local-ci.yml").text());
  const off = (n) => /^(\$\{\{ *)?false( *\}\})?$/.test(String(n.if));
  const jobs = w.on?.push?.branches?.includes("main") ? Object.values(w.jobs).filter((j) => !off(j)) : [];
  for (const step of jobs.flatMap((j) => j.steps ?? []).filter((s) => !off(s))) {
    for (const line of (step.run ?? "").replace(/\\\n/g, " ").split("\n")) {
      const [cmd, ...args] = line.trim().split(/\s+/);
      if (cmd === "scripts/ci-local.sh" && args.includes("--strict-toolchains")) console.log(args.join(" "));
    }
  }
')"
estate_calls=0
while read -r -a args; do
  [ "${#args[@]}" -gt 0 ] && [ "$(list "${args[@]}" </dev/null)" = "1" ] && estate_calls=$((estate_calls+1))
done <<<"$strict_calls"
check "yes" "$([ "$estate_calls" -gt 0 ] && echo yes)" "a local-ci job runs the estate lane on a push to main, and a missing docker fails it"
# Docker down (a stub `docker` that fails) is a banner and a recorded SKIP, or a FAIL when strict.
mkdir -p "$tmp/nodocker"; printf '#!/bin/sh\nexit 1\n' > "$tmp/nodocker/docker"; chmod +x "$tmp/nodocker/docker"
down() { ( cd "$tmp/repo" && PATH="$tmp/nodocker:$PATH" scripts/ci-local.sh --only estate "$@" 2>&1 ); }
out="$(down)"; rc=$?
check "0 yes yes" "$rc $(grep -q 'ESTATE CHECK NOT RUN' <<<"$out" && echo yes) $(grep -q '⊘ estate check (docker down)' <<<"$out" && echo yes)" "docker down: the estate lane skips, with a banner and a summary line"
out="$(down --strict-toolchains)"; rc=$?
check "1 yes" "$rc $(grep -q '✖ estate check (docker down, strict)' <<<"$out" && echo yes)" "docker down under --strict-toolchains: the estate lane fails"

# The terraform lane, held to the same: listed where it runs, and run by a hosted job on a push to
# main and on a pull request.
list_tf() { MO_CI_LIST_ONLY=1 scripts/ci-local.sh "$@" 2>&1 | grep -c '+ terraform check'; }
check "1" "$(list_tf --only terraform)"                  "--only terraform lists the terraform check"
check "1" "$(list_tf --only terraform --integration-only)" "the terraform check is part of the docker half"
check "0" "$(list_tf --only terraform --no-integration)" "--no-integration drops the terraform check"
check "0" "$(list_tf --only packs)"                      "--only packs does not include the terraform check"
check "1" "$(list_tf)"                                   "the full run has a terraform lane"
terraform_calls=0
while read -r -a args; do
  [ "${#args[@]}" -gt 0 ] && [ "$(list_tf "${args[@]}" </dev/null)" = "1" ] && terraform_calls=$((terraform_calls+1))
done <<<"$strict_calls"
check "yes" "$([ "$terraform_calls" -gt 0 ] && echo yes)" "a local-ci job runs the terraform lane on a push to main, and a missing docker fails it"
check "true true" "$(bun -e '
  const { jobs } = Bun.YAML.parse(await Bun.file(".github/workflows/pr-ci.yml").text());
  console.log(jobs.terraform.steps.some((s) => s.run === "scripts/ci-local.sh --only terraform --strict-toolchains"), jobs["pr-ci"].needs.includes("terraform"));
')" "pr-ci runs the terraform lane, and its required check waits for it"
down_tf() { ( cd "$tmp/repo" && PATH="$tmp/nodocker:$PATH" scripts/ci-local.sh --only terraform "$@" 2>&1 ); }
out="$(down_tf)"; rc=$?
check "0 yes yes" "$rc $(grep -q 'TERRAFORM CHECK NOT RUN' <<<"$out" && echo yes) $(grep -q '⊘ terraform check (docker down)' <<<"$out" && echo yes)" "docker down: the terraform lane skips, with a banner and a summary line"
out="$(down_tf --strict-toolchains)"; rc=$?
check "1 yes" "$rc $(grep -q '✖ terraform check (docker down, strict)' <<<"$out" && echo yes)" "docker down under --strict-toolchains: the terraform lane fails"

[ "$fails" -eq 0 ] && echo "ALL PASS" || { echo "$fails failure(s)" >&2; exit 1; }
