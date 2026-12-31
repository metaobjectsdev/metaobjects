#!/usr/bin/env bash
# Table-driven test for ci-affected-ports.sh's mapping function.
# Sources the script with MO_AFFECTED_TEST=1 so no git calls happen, then
# feeds path lists straight into map_paths_to_ports.
#
# These are the HOSTED answers. Validation runs less for a shared path (the map's SHARED) and
# relies on these staying as they are: a row here that shrinks leaves a language untested.
set -euo pipefail
cd "$(dirname "$0")/.."
MO_AFFECTED_TEST=1 source scripts/ci-affected-ports.sh

fails=0
check() { # check "<expected ports>" <path...>
  local expected="$1"; shift
  local got; got="$(map_paths_to_ports "$@")"
  if [ "$got" != "$expected" ]; then
    echo "FAIL: [$*] -> '$got' (expected '$expected')" >&2; fails=$((fails+1))
  else
    echo "ok:   [$*] -> '$got'"
  fi
}

check "ts"                    "server/typescript/packages/cli/src/x.ts"
check "ts"                    "client/web/packages/react/src/y.tsx"
check "java"                  "server/java/metadata/src/main/java/A.java"
check "java"                  "server/java/codegen-kotlin/src/main/kotlin/B.kt"
check "python"                "server/python/src/metaobjects/loader.py"
check "csharp"                "server/csharp/MetaObjects/Loader.cs"
check "rust"                  "server/rust/metaobjects/src/loader.rs"
check "ts java python csharp rust" "fixtures/conformance/foo/meta.json"
check "ts java python csharp rust" "spec/metamodel.md"
check "ts java python csharp rust" "scripts/ci-local.sh"
check "ts java python csharp rust" ".github/workflows/local-ci.yml"
check "ts java python csharp rust" "agent-context/skills/x.md"
check "ts java python csharp rust" "weird-new-toplevel/file.txt"     # unmapped -> fail open
check "ts java python csharp rust" "docs/recipes/generators/python/json_schema.py"  # executed by port tests -> not docs
check "ts java python csharp rust" "docs/features/cli.md"             # port tests read docs/ -> all
check ""                      "README.md" "CHANGELOG.md"         # md-only -> gates only
check "ts python"             "server/typescript/a.ts" "server/python/b.py"
check "ts java python csharp rust" "docs/x.md" "fixtures/y.json"      # mixed: fixtures wins
check "ts java python csharp rust" "agent-context-shipped/files/x.md"
check "ts java python csharp rust" ".no-mistakes.yaml"
check "ts java python csharp rust" "package.json"
check "ts java python csharp rust" "server/python/a.py" "spec/x.md"    # one port + shared
check "ts"                    "packs/demo/pack.json"
check "ts"                    "explorer-app/app.js"
check "ts"                    "examples/dynamic-grid/src/a.ts"
check "ts"                    "examples/lists-and-pages/src/a.ts"
check "rust"                  "examples/rust-service/src/main.rs"
check ""                      "scripts/bench-load/run.sh" "changelog.d/x.md" "CONTRIBUTING.md" "AGENTS.md" "CLAUDE.md"

# A failure selects every port too.
check_run() { # check_run "<what>" <args...>: the script itself, on a range it cannot read
  local got; got="$(MO_AFFECTED_TEST=0 bash scripts/ci-affected-ports.sh "${@:2}")"
  [ "$got" = "ts java python csharp rust" ] && echo "ok:   $1 -> every port" \
    || { echo "FAIL: $1 -> '$got' (expected every port)" >&2; fails=$((fails+1)); }
}
check_run "no base"           ""
check_run "an unknown base"   "no-such-ref" HEAD
check_run "an unknown head"   HEAD no-such-ref

[ "$fails" -eq 0 ] && echo "ALL PASS" || { echo "$fails failure(s)"; exit 1; }
