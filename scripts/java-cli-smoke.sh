#!/usr/bin/env bash
#
# Smoke test for the runnable `cli` jar of metaobjects-codegen-spring: Java codegen for a
# project with no Maven build (docs/ports/java.md, "Without Maven").
#
# It boots the SHADED jar as an adopter does, `java -jar ...-cli.jar gen`, on the sample model
# the jar's own tests use, and checks the constants class and the shared enum it writes. When
# `ant` is on PATH it runs the same jar from an Ant <java jar=...> task. The in-process tests
# (codegen-spring's JavaGenTest, and maven-plugin's JavaCliSameOutputTest, which holds the jar
# to byte-identical output with `mvn metaobjects:generate`) cannot see a broken shade:
# a missing class, a lost META-INF/services entry, or a wrong Main-Class.
#
#   scripts/java-cli-smoke.sh              package codegen-spring (a reactor build), then test
#   scripts/java-cli-smoke.sh --no-build   test the jar a reactor build already packaged
#
# Packaging installs nothing; any download lands in a private repository in front of a
# read-only shared cache, never ~/.m2 (scripts/lib/maven-private-repo.sh). Scratch output goes
# under $DEV_SCRATCH and is deleted on exit.
#
# Exit 0 = PASS; non-zero = regression.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
JAVA_DIR="$REPO_ROOT/server/java"
MODEL="$JAVA_DIR/codegen-spring/src/test/resources/cli/meta.shop.json"

BUILD=1
case "${1:-}" in
  --no-build) BUILD=0 ;;
  "") ;;
  *) echo "usage: scripts/java-cli-smoke.sh [--no-build]" >&2; exit 2 ;;
esac

# shellcheck source=scripts/lib/maven-private-repo.sh
. "$REPO_ROOT/scripts/lib/maven-private-repo.sh"
mo_maven_private_repo
WORK="$(mktemp -d "${DEV_SCRATCH:-${TMPDIR:-/tmp}}/mo-java-cli-smoke.XXXXXX")"
trap '[ -z "$MO_M2_OWNED" ] || rm -rf "${MO_M2_OWNED:?}"; rm -rf "${WORK:?}"' EXIT

if [ "$BUILD" = 1 ]; then
  echo "==> Packaging metaobjects-codegen-spring and its cli jar (reactor build, no install)"
  mvn -q -f "$JAVA_DIR/pom.xml" -pl codegen-spring -am package -DskipTests -Djacoco.skip=true
fi

shopt -s nullglob
jars=("$JAVA_DIR"/codegen-spring/target/metaobjects-codegen-spring-*-cli.jar)
shopt -u nullglob
if [ "${#jars[@]}" -ne 1 ]; then
  echo "==> FAIL: expected one codegen-spring/target/metaobjects-codegen-spring-*-cli.jar, found ${#jars[@]}" >&2
  exit 1
fi
JAR="${jars[0]}"

fail() { echo "==> FAIL: $*" >&2; exit 1; }

# check <project dir> <label>: what one `gen --generators names,value-object,dto` must write.
check() {
  local out="$1/src-gen/shop"
  [ -f "$out/OrderNames.java" ] || fail "$2: no OrderNames.java"
  grep -q 'public static final String SOURCE_PRIMARY_TABLE = "orders";' "$out/OrderNames.java" \
    || fail "$2: OrderNames.java has no table constant"
  grep -q 'public static final String CUSTOMER_NAME_COLUMN = "customer_name";' "$out/OrderNames.java" \
    || fail "$2: OrderNames.java has no column constant"
  grep -q 'public enum Priority' "$out/Priority.java" 2>/dev/null || fail "$2: no Priority enum"
  [ -f "$out/OrderDto.java" ] || fail "$2: no OrderDto.java"
  [ -f "$1/.metaobjects/.gen-state/.hashes/shop.json" ] || fail "$2: no codegen hash manifest"
}

echo "==> java -jar $(basename "$JAR") gen"
mkdir -p "$WORK/plain/build"
cp "$MODEL" "$WORK/plain/build/meta.json"
java -jar "$JAR" gen --project "$WORK/plain" --model build/meta.json --out src-gen \
  --generators names,value-object,dto
check "$WORK/plain" "java -jar"
# The constants and the shared enum compile with nothing else on the classpath.
javac -d "$WORK/classes" "$WORK/plain/src-gen/shop/OrderNames.java" "$WORK/plain/src-gen/shop/Priority.java" \
  || fail "OrderNames.java and Priority.java do not compile on their own"

set +e
java -jar "$JAR" gen --project "$WORK/plain" --model build/meta.json --generators names,dto \
  >"$WORK/refused.txt" 2>&1
code=$?
set -e
[ "$code" -eq 1 ] || fail "a missing required generator exited $code, not 1"
grep -q 'value-object' "$WORK/refused.txt" || fail "the requires refusal did not name value-object"

java -jar "$JAR" --list >"$WORK/list.txt" || fail "--list failed"
grep -q '^names ' "$WORK/list.txt" || fail "--list did not name names"
! grep -q '^plantuml ' "$WORK/list.txt" || fail "--list named plantuml, which the jar does not ship"

if command -v ant >/dev/null 2>&1; then
  echo "==> ant: <java jar=...> gen"
  mkdir -p "$WORK/ant/build"
  cp "$MODEL" "$WORK/ant/build/meta.json"
  cat >"$WORK/ant/build.xml" <<'XML'
<project name="constants" default="constants">
  <target name="constants">
    <java jar="${metaobjects.cli.jar}" fork="true" failonerror="true">
      <arg value="gen"/>
      <arg value="--project"/><arg file="${basedir}"/>
      <arg value="--model"/><arg value="build/meta.json"/>
      <arg value="--out"/><arg value="src-gen"/>
      <arg value="--generators"/><arg value="names,value-object,dto"/>
    </java>
  </target>
</project>
XML
  ant -q -f "$WORK/ant/build.xml" "-Dmetaobjects.cli.jar=$JAR"
  check "$WORK/ant" "ant"
else
  echo "==> ant not on PATH: Ant leg skipped"
fi

echo "==> PASS: java cli jar smoke"
