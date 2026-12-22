#!/usr/bin/env bash
# Tests for tools/prerelease/estate-run.sh, against a throwaway git project with stub commands.
#
#   bash tools/prerelease/test-estate-run.sh
#
# E1  a clean run passes and lists the files the first gen changed
# E2  a gen that writes on every run fails "second gen writes zero files"
# E3  a gen that rewrites identical bytes (new mtime only) fails the same check
# E4  an installed version that is not the candidate fails the run
# E5  a dirty project is refused (exit 2) before anything runs
# E6  each port spells the candidate its own way (PyPI rcN, Maven major + 7)
# E8  a package left on another version, or rc.10 for rc.1, fails the read-back check
# E9  the estate is put back on its starting commit after the run
# E12 --no-link still restores the estate; E13 --keep-linked does not
# E10 a --report path inside the estate is refused (exit 2)
# E11 a link that fails partway leaves the estate on its starting commit
# E14 the java install default is a reactor build (test-compile), not dependency:resolve
# E15 a file the install writes (generation bound to a phase it runs) is listed in the report
# E18 a JVM estate's TypeScript packages that depend on MetaObjects are installed, one per lockfile root
# E7  a build command that fails is reported and the run exits 1; no command is "skipped", not "passed"
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
RUN="$HERE/estate-run.sh"
ROOT="$(mktemp -d "${DEV_SCRATCH:-${TMPDIR:-/tmp}}/estate-run-test.XXXXXX")"
trap 'rm -rf "$ROOT"' EXIT
fails=0
t() { local name="$1"; shift; if "$@"; then echo "ok:   $name"; else echo "FAIL: $name"; fails=$((fails + 1)); fi; }

fresh() { # fresh <gen script body>  → prints the project dir
  local d; d="$(mktemp -d "$ROOT/p.XXXXXX")"
  ( cd "$d" && git init -q && git config user.email t@t && git config user.name t
    printf '%s\n' "$1" > gen.sh; echo seed > seed.txt; git add -A && git commit -q -m seed )
  echo "$d"
}
run() { # run <dir> <version> <port> [extra args...]
  local d="$1" v="$2" port="$3"; shift 3
  bash "$RUN" --project "$d" --port "$port" --version "$v" --no-link --install-cmd true \
    --verify-cmd true --gen-cmd 'sh gen.sh' "$@" 2>&1
}
IDEMPOTENT='[ "$(cat out.txt 2>/dev/null)" = "generated" ] || echo generated > out.txt'
VERS='--versions-cmd'

e1() { local d out; d="$(fresh "$IDEMPOTENT")"; out="$(run "$d" 1.3.0-rc.1 ts $VERS 'echo @metaobjectsdev/cli@1.3.0-rc.1' --build-cmd true)"; rc=$?
  [ $rc = 0 ] && grep -q 'second gen writes zero files | passed' <<<"$out" && grep -q '?? out.txt' <<<"$out"; }
e2() { local d out; d="$(fresh 'echo x >> out.txt')"; out="$(run "$d" 1.3.0-rc.1 ts $VERS 'echo @metaobjectsdev/cli@1.3.0-rc.1')"; rc=$?
  [ $rc = 1 ] && grep -q 'second gen writes zero files | \*\*FAILED' <<<"$out"; }
e3() { local d out; d="$(fresh 'echo generated > out.txt')"; out="$(run "$d" 1.3.0-rc.1 ts $VERS 'echo @metaobjectsdev/cli@1.3.0-rc.1')"; rc=$?
  [ $rc = 1 ] && grep -q 'second gen writes zero files | \*\*FAILED' <<<"$out"; }
e4() { local d out; d="$(fresh "$IDEMPOTENT")"; out="$(run "$d" 1.3.0-rc.2 ts $VERS 'echo @metaobjectsdev/cli@^1.3.0-rc.1')"; rc=$?
  [ $rc = 1 ] && grep -q 'installed version is 1.3.0-rc.2 | \*\*FAILED' <<<"$out"; }
e5() { local d out; d="$(fresh "$IDEMPOTENT")"; echo dirt > "$d/seed.txt"; out="$(run "$d" 1.3.0-rc.1 ts $VERS true)"; rc=$?
  [ $rc = 2 ] && grep -q 'uncommitted changes' <<<"$out"; }
e6() { local d1 d2 o1 o2; d1="$(fresh "$IDEMPOTENT")"; d2="$(fresh "$IDEMPOTENT")"
  o1="$(run "$d1" 1.3.0-rc.4 python $VERS 'echo metaobjects@1.3.0rc4')"; o2="$(run "$d2" 1.3.0-rc.4 java $VERS 'echo com.metaobjects:x:8.3.0-rc.4')"
  grep -q 'installed version is 1.3.0rc4 | passed' <<<"$o1" && grep -q 'installed version is 8.3.0-rc.4 | passed' <<<"$o2"; }
e7() { local d out; d="$(fresh "$IDEMPOTENT")"; out="$(run "$d" 1.3.0-rc.1 ts $VERS 'echo @metaobjectsdev/cli@1.3.0-rc.1' --build-cmd 'echo boom >&2; exit 3')"; rc=$?
  [ $rc = 1 ] && grep -q 'build | \*\*FAILED\*\* (exit 3)' <<<"$out" && grep -q 'boom' <<<"$out" && grep -q 'tests | skipped' <<<"$out"; }

e8() { local d out; d="$(fresh "$IDEMPOTENT")"
  out="$(run "$d" 1.3.0-rc.1 ts $VERS 'printf "%s\n" @metaobjectsdev/cli@1.3.0-rc.1 @metaobjectsdev/metadata@1.2.3')"; [ $? = 1 ] || return 1
  out="$(run "$d" 1.3.0-rc.1 ts $VERS 'echo @metaobjectsdev/cli@1.3.0-rc.10')"; [ $? = 1 ] || return 1
  out="$(run "$d" 1.3.0-rc.1 ts $VERS 'echo nothing about the product')"; [ $? = 1 ]; }
e9() { local d before; d="$(fresh "$IDEMPOTENT")"; before="$(git -C "$d" rev-parse HEAD)"
  # Link through a stub that edits a tracked file, so the restore has a pinned manifest to undo.
  mkdir -p "$d/tools"; cp "$HERE/estate-run.sh" "$d/tools/estate-run.sh"
  printf '#!/usr/bin/env bash\nif [ "$1" = link ]; then echo pinned >> seed.txt; fi\nexit 0\n' > "$d/tools/prerelease-link.sh"; chmod +x "$d/tools/prerelease-link.sh"
  git -C "$d" add -A && git -C "$d" commit -q -m tools; before="$(git -C "$d" rev-parse HEAD)"
  bash "$d/tools/estate-run.sh" --project "$d" --port ts --version 1.3.0-rc.1 --install-cmd true --verify-cmd true \
    --gen-cmd 'sh gen.sh' $VERS 'echo @metaobjectsdev/cli@1.3.0-rc.1' >/dev/null 2>&1; [ $? = 0 ] || return 1
  [ "$(git -C "$d" rev-parse HEAD)" = "$before" ] && [ -z "$(git -C "$d" status --porcelain --untracked-files=all)" ]; }

e12() { local d; d="$(fresh "$IDEMPOTENT")"
  run "$d" 1.3.0-rc.1 ts $VERS 'echo @metaobjectsdev/cli@1.3.0-rc.1' >/dev/null; [ $? = 0 ] || return 1
  [ ! -e "$d/out.txt" ] && [ -z "$(git -C "$d" status --porcelain --untracked-files=all)" ]; }
e13() { local d; d="$(fresh "$IDEMPOTENT")"
  run "$d" 1.3.0-rc.1 ts $VERS 'echo @metaobjectsdev/cli@1.3.0-rc.1' --keep-linked >/dev/null; [ $? = 0 ] || return 1
  [ -e "$d/out.txt" ]; }
e18() { local d out bin; d="$(fresh "$IDEMPOTENT")"; bin="$(mktemp -d "$ROOT/bin.XXXXXX")"
  # A fake bun and npm that record where they ran.
  for pm in bun npm; do printf '#!/bin/sh\necho "%s $PWD" >> "%s/ran.txt"\n' "$pm" "$bin" > "$bin/$pm"; chmod +x "$bin/$pm"; done
  mkdir -p "$d/web/app" "$d/tools" "$d/other"
  printf '{ "workspaces": ["app"] }\n' > "$d/web/package.json"; : > "$d/web/bun.lock"
  printf '{ "devDependencies": { "@metaobjectsdev/cli": "1.3.0-rc.1" } }\n' > "$d/web/app/package.json"
  printf '{ "devDependencies": { "@metaobjectsdev/cli": "1.3.0-rc.1" } }\n' > "$d/tools/package.json"
  printf '{ "devDependencies": { "left-pad": "1.0.0" } }\n' > "$d/other/package.json"
  git -C "$d" add -A && git -C "$d" commit -q -m ts
  out="$(PATH="$bin:$PATH" run "$d" 1.3.0-rc.1 java $VERS 'echo com.metaobjects:x:8.3.0-rc.1')"; [ $? = 0 ] || { echo "$out"; return 1; }
  grep -q 'install (TypeScript packages) | passed' <<<"$out" \
    && grep -qx "bun $d/web" "$bin/ran.txt" && grep -qx "npm $d/tools" "$bin/ran.txt" \
    && [ "$(wc -l < "$bin/ran.txt")" = 2 ] || { echo "$out"; cat "$bin/ran.txt"; return 1; }; }
e10() { local d out; d="$(fresh "$IDEMPOTENT")"
  out="$(run "$d" 1.3.0-rc.1 ts $VERS 'echo @metaobjectsdev/cli@1.3.0-rc.1' --report "$d/report.md")"; rc=$?
  [ $rc = 2 ] && grep -q 'inside the estate' <<<"$out"; }
e11() { local d before; d="$(fresh "$IDEMPOTENT")"
  mkdir -p "$d/tools"; cp "$HERE/estate-run.sh" "$d/tools/estate-run.sh"
  printf '#!/usr/bin/env bash\nif [ "$1" = link ]; then echo pinned >> seed.txt; exit 1; fi\nexit 0\n' > "$d/tools/prerelease-link.sh"; chmod +x "$d/tools/prerelease-link.sh"
  git -C "$d" add -A && git -C "$d" commit -q -m tools
  bash "$d/tools/estate-run.sh" --project "$d" --port ts --version 1.3.0-rc.1 --install-cmd true --verify-cmd true \
    --gen-cmd 'sh gen.sh' >/dev/null 2>&1; [ $? = 1 ] || return 1
  [ -z "$(git -C "$d" status --porcelain --untracked-files=all)" ]; }

e21() { local d out; d="$(fresh "$IDEMPOTENT")"
  out="$(run "$d" 1.3.0-rc.6 python $VERS 'printf "Name: metaobjects\nVersion: 1.3.0rc6\nLocation: /x\n"')"; rc=$?
  [ $rc = 0 ] && grep -q 'installed version is 1.3.0rc6 | passed' <<<"$out"; }
e22() { local d out; d="$(fresh "$IDEMPOTENT")"
  out="$(run "$d" 1.3.0-rc.6 python $VERS 'printf "Name: metaobjects\nVersion: 1.2.3\n"')"; rc=$?
  [ $rc = 1 ] && grep -q 'installed version is 1.3.0rc6 | \*\*FAILED' <<<"$out"; }

t "E1 a clean run passes and lists what the first gen changed" e1
t "E2 a gen that writes on every run fails the zero-write check" e2
t "E3 a gen that rewrites identical bytes fails the zero-write check" e3
t "E4 a read-back without the candidate fails the run" e4
t "E5 a dirty project is refused" e5
t "E6 PyPI and Maven spell the candidate their own way" e6
t "E8 a stale package or rc.10 fails the read-back check" e8
t "E9 the estate is put back on its starting commit" e9
t "E12 --no-link still restores the estate" e12
t "E13 --keep-linked leaves the regenerated tree in place" e13
t "E21 pip-show output (version on its own line) passes the read-back" e21
t "E22 pip-show output on another version fails the read-back" e22
t "E10 a report path inside the estate is refused" e10
t "E11 a link that fails partway still restores the estate" e11
e14() { local d bin log; d="$(fresh "$IDEMPOTENT")"; bin="$(mktemp -d "$ROOT/bin.XXXXXX")"; log="$bin/mvn.log"
  # A stub mvn that records its arguments, so the default the script picks is what is checked.
  printf '#!/usr/bin/env bash\necho "$*" >> %q\n' "$log" > "$bin/mvn"; chmod +x "$bin/mvn"
  PATH="$bin:$PATH" bash "$RUN" --project "$d" --port java --version 1.3.0-rc.1 --no-link --verify-cmd true \
    --gen-cmd 'sh gen.sh' $VERS 'echo com.metaobjects:x:8.3.0-rc.1' >/dev/null 2>&1; [ $? = 0 ] || return 1
  grep -qx -- '-B -q -U test-compile' "$log" && ! grep -q 'dependency:resolve' "$log"; }

t "E14 the java install default builds the reactor" e14
e15() { local d out; d="$(fresh "$IDEMPOTENT")"
  # The install regenerates (as a phase-bound `generate` does under test-compile), so the first
  # gen then changes nothing more: the file must still be listed, under the install.
  out="$(bash "$RUN" --project "$d" --port java --version 1.3.0-rc.1 --no-link --verify-cmd true \
    --install-cmd 'echo generated > out.txt' --gen-cmd 'sh gen.sh' $VERS 'echo com.metaobjects:x:8.3.0-rc.1' 2>&1)"; [ $? = 0 ] || return 1
  grep -q 'files changed by install | 1 ' <<<"$out" && grep -q '## Files changed by install (1)' <<<"$out" \
    && grep -qx '?? out.txt' <<<"$out" && grep -q 'files changed by the first gen | 0 ' <<<"$out"; }
t "E15 a file the install generates is listed in the report" e15
# E16 ignored gen-state the candidate writes is rolled back exactly; E17 unlink's lockfile verdict is not logged
e16() { local d out; d="$(fresh "$IDEMPOTENT")"
  ( cd "$d" && printf '.metaobjects/.gen-state/\n' > .gitignore && git add -A && git commit -q -m ign
    mkdir -p .metaobjects/.gen-state/.hashes sub/.metaobjects/.gen-state
    echo old > .metaobjects/.gen-state/.hashes/app.json; echo eng0 > .metaobjects/.gen-state/.engine.json
    echo nested > sub/.metaobjects/.gen-state/.engine.json )
  [ "$(git -C "$d" ls-files -o -i --exclude-standard | wc -l)" -ge 2 ] || return 1
  mkdir -p "$d/tools"; cp "$HERE/estate-run.sh" "$d/tools/estate-run.sh"
  # the candidate rewrites one ignored file, deletes one, adds two (one in a nested project)
  printf '#!/usr/bin/env bash\nif [ "$1" = link ]; then echo poisoned > .metaobjects/.gen-state/.hashes/app.json; rm -f .metaobjects/.gen-state/.engine.json; echo n > .metaobjects/.gen-state/.fingerprint-a.json; echo n > sub/.metaobjects/.gen-state/.fingerprint-b.json; fi\nexit 0\n' > "$d/tools/prerelease-link.sh"; chmod +x "$d/tools/prerelease-link.sh"
  git -C "$d" add -A; git -C "$d" commit -q -m tools
  ( cd "$d" && find .metaobjects sub -type f | sort | xargs sha256sum ) > "$ROOT/gs.before"
  bash "$d/tools/estate-run.sh" --project "$d" --port ts --version 1.3.0-rc.1 --install-cmd true --verify-cmd true \
    --gen-cmd 'sh gen.sh' $VERS 'echo @metaobjectsdev/cli@1.3.0-rc.1' >/dev/null 2>&1; [ $? = 0 ] || return 1
  ( cd "$d" && find .metaobjects sub -type f | sort | xargs sha256sum ) > "$ROOT/gs.after"
  cmp -s "$ROOT/gs.before" "$ROOT/gs.after" && [ -z "$(git -C "$d" status --porcelain --untracked-files=all)" ]; }
t "E16 ignored .gen-state files are restored exactly (changed, deleted, added, nested)" e16
e17() { local d out; d="$(fresh "$IDEMPOTENT")"
  mkdir -p "$d/tools"; cp "$HERE/estate-run.sh" "$d/tools/estate-run.sh"
  printf '#!/usr/bin/env bash\nif [ "$1" = unlink ]; then echo "removed managed registry config"; echo "! these lockfiles still resolve from the pre-release: bun.lock"; exit 1; fi\nexit 0\n' > "$d/tools/prerelease-link.sh"; chmod +x "$d/tools/prerelease-link.sh"
  git -C "$d" add -A; git -C "$d" commit -q -m tools
  out="$(bash "$d/tools/estate-run.sh" --project "$d" --port ts --version 1.3.0-rc.1 --install-cmd true --verify-cmd true \
    --gen-cmd 'sh gen.sh' $VERS 'echo @metaobjectsdev/cli@1.3.0-rc.1' 2>&1)"; [ $? = 0 ] || return 1
  ! grep -q 'unlink failed' <<<"$out" && ! grep -q 'still resolve' <<<"$out" && grep -q '^restored ' <<<"$out"
}
t "E17 an unlink lockfile verdict is not logged as a failure" e17
t "E18 a JVM estate installs its TypeScript packages that depend on MetaObjects" e18
e19() { local repo sub out; repo="$(mktemp -d "$ROOT/subrepo.XXXXXX")"; sub="$repo/apps/web"
  mkdir -p "$sub"
  ( cd "$repo" && git init -q && git config user.email t@t && git config user.name t
    printf '%s\n' '[ "$(cat seed.txt)" = "generated" ] || echo generated > seed.txt' > "$sub/gen.sh"
    echo seed > "$sub/seed.txt"
    git add -A && git commit -q -m seed )
  # Install modifies seed.txt, then gen modifies it again: dirtymap must hash $REPO_ROOT/apps/web/seed.txt
  # rather than doubling apps/web and reporting `gone` for both maps.
  out="$(bash "$RUN" --project "$sub" --port ts --version 1.3.0-rc.1 --no-link \
    --install-cmd 'echo installed > seed.txt' --verify-cmd true --gen-cmd 'sh gen.sh' \
    $VERS 'echo @metaobjectsdev/cli@1.3.0-rc.1' 2>&1)"; [ $? = 0 ] || { echo "$out"; return 1; }
  grep -q 'files changed by install | 1 ' <<<"$out" \
    && grep -q 'files changed by the first gen | 1 ' <<<"$out" \
    && grep -q 'M apps/web/seed.txt' <<<"$out" \
    && grep -q 'second gen writes zero files | passed' <<<"$out" || { echo "$out"; return 1; }; }
t "E19 --project in a subfolder hashes dirty files relative to the git repo root" e19
t "E7 a failing build is reported; a missing command is skipped, not passed" e7

[ "$fails" = 0 ] && echo "all estate-run tests passed" || { echo "$fails failure(s)"; exit 1; }
