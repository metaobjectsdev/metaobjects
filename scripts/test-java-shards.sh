#!/usr/bin/env bash
# Test of scripts/lib/java-shards.sh: the java-slow lane's parts add up to the whole lane, each
# split suite is run once inside and once outside the same package list, and both workflows run
# every part. Nothing here starts Maven or docker.
set -uo pipefail
cd "$(dirname "$0")/.." || exit 1
# shellcheck source=scripts/lib/java-shards.sh
. scripts/lib/java-shards.sh

fails=0
check() { # check "<expected>" "<got>" "<what>"
  if [ "$2" != "$1" ]; then
    echo "FAIL: $3 -> '$2' (expected '$1')" >&2; fails=$((fails+1))
  else
    echo "ok:   $3"
  fi
}

# ── the parts add up ──────────────────────────────────────────────────────────
steps=""
for s in $JAVA_SHARDS; do steps="$steps $(java_shard_steps "$s")"; done
check "java kotlin-compile kotlin-exposed1x kotlin-rest reactor-kotlin reactor-rest" \
      "$(tr ' ' '\n' <<<"$steps" | sed '/^$/d' | LC_ALL=C sort | paste -sd' ' -)" "every part of the lane is in one shard"
check "reactor-all java kotlin" "$(java_shard_steps "")" "no shard is the whole lane"
java_shard_steps nope >/dev/null; check "1" "$?" "an unknown shard is refused"

# ── inside and outside one list ───────────────────────────────────────────────
check "-Dsurefire.includes=a/b/**/Test*.java,a/b/**/*Test.java,a/b/**/*Tests.java,a/b/**/*TestCase.java" "$(java_tests_in a/b)" "the tests in a package"
check '-Dsurefire.excludes=**/*$*,a/b/**,c/**' "$(java_tests_not_in a/b c)" "every other test"
for d in $REACTOR_KOTLIN; do
  check "yes" "$([ -d "server/java/codegen-kotlin/src/test/kotlin/$d" ] && echo yes)" "REACTOR_KOTLIN names a package that exists: $d"
done
for d in $INTEGRATION_KOTLIN_COMPILE; do
  check "yes" "$([ -d "server/java/integration-tests-kotlin/src/test/kotlin/$d" ] && echo yes)" "INTEGRATION_KOTLIN_COMPILE names a package that exists: $d"
done

# ── what ci-local.sh runs ─────────────────────────────────────────────────────
plan() { MO_CI_LIST_ONLY=1 scripts/ci-local.sh "$@" 2>&1 | sed -nE 's/^  (\+|⊘) //p' | sed 's/ (no mvn, would skip)//' | paste -sd';' -; }
check "java-reactor;java cli jar smoke;export surface (jvm);integration-tests (java);integration-tests (kotlin)" "$(plan --only java-slow)" "--only java-slow alone is still the whole lane"
check "java-reactor;java cli jar smoke;export surface (jvm)" "$(plan --only java-slow --java-shard reactor)" "reactor"
check "java-reactor (kotlin codegen tests)" "$(plan --only java-slow --java-shard reactor-kotlin)" "reactor-kotlin"
check "integration-tests (java);integration-tests (kotlin-exposed1x)" "$(plan --only java-slow --java-shard integration)" "integration"
check "integration-tests (kotlin-rest)" "$(plan --only java-slow --java-shard integration-kotlin)" "integration-kotlin"
check "integration-tests (kotlin-compile)" "$(plan --only java-slow --java-shard integration-kotlin-compile)" "integration-kotlin-compile"
refused() { MO_CI_LIST_ONLY=1 scripts/ci-local.sh "$@" >/dev/null 2>&1; echo $?; }
check "2" "$(refused --only java-slow --java-shard nope)" "an unknown shard is a usage error"
check "2" "$(refused --java-shard reactor)" "a shard without --only java-slow is a usage error"
check "2" "$(refused --only java-slow --java-shard reactor --no-integration)" "a shard with --no-integration is a usage error"

# ── both workflows run every shard ────────────────────────────────────────────
for wf in pr-ci:java local-ci:java-slow; do
  check "$JAVA_SHARDS" "$(WF="${wf%%:*}" JOB="${wf##*:}" bun -e '
    const w = Bun.YAML.parse(await Bun.file(`.github/workflows/${process.env.WF}.yml`).text());
    console.log(w.jobs[process.env.JOB].strategy.matrix.shard.join(" "));')" "${wf%%:*}.yml runs every shard"
done

if [ "$fails" -ne 0 ]; then echo "$fails check(s) failed" >&2; exit 1; fi
echo "all checks passed"
