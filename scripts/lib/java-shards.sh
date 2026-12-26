# shellcheck shell=bash
# Sourced, never run. THE one definition of how the java-slow lane splits into parallel jobs.
#
# `scripts/ci-local.sh --only java-slow` runs the whole lane. `--java-shard <name>` runs one
# part of it; pr-ci.yml and local-ci.yml run every shard, each as its own job.
#
# NO TEST CAN FALL OUT. Each suite that is split has ONE list of packages below. One shard runs
# the suite's tests that are IN the list, the other runs the same Maven build with the tests
# that are NOT in it. So a new module, package or class that nobody lists here runs in the
# second one, and no class runs in both. To rebalance, move a package in or out of a list.
#
#   reactor                     the whole reactor minus REACTOR_KOTLIN, and the packaged-jar checks
#   reactor-kotlin              the whole reactor, only REACTOR_KOTLIN
#   integration                 integration-tests (Java), codegen-kotlin-exposed1x-check
#   integration-kotlin          integration-tests-kotlin minus INTEGRATION_KOTLIN_COMPILE
#   integration-kotlin-compile  integration-tests-kotlin, only INTEGRATION_KOTLIN_COMPILE
#
# scripts/test-java-shards.sh holds the workflows' job lists to JAVA_SHARDS.
# shellcheck disable=SC2034  # read by the sourcing scripts
JAVA_SHARDS="reactor reactor-kotlin integration integration-kotlin integration-kotlin-compile"

# Package directories; everything below one belongs to it.
REACTOR_KOTLIN="com/metaobjects/generator/kotlin com/metaobjects/codegen/kotlin"
INTEGRATION_KOTLIN_COMPILE="com/metaobjects/integration/kotlin/codegen com/metaobjects/integration/kotlin/api/report"

# java_tests_in <package dir>... : the surefire argument that runs only these packages' tests.
# The four names are surefire's own defaults, which setting `includes` replaces.
java_tests_in() {
  local d n out=""
  for d in "$@"; do
    for n in 'Test*' '*Test' '*Tests' '*TestCase'; do out="$out,$d/**/$n.java"; done
  done
  printf '%s' "-Dsurefire.includes=${out#,}"
}

# java_tests_not_in <package dir>... : the argument that runs every test but these packages'.
# The nested-class pattern is surefire's own default, which setting `excludes` replaces.
java_tests_not_in() {
  local d out='**/*$*'
  for d in "$@"; do out="$out,$d/**"; done
  printf '%s' "-Dsurefire.excludes=$out"
}

# java_shard_steps <shard, or empty for the whole lane>: what it runs, one word per step.
# reactor steps are ci-local.sh's; the rest are runners of scripts/integration-test.sh.
java_shard_steps() {
  case "$1" in
    "")                         echo "reactor-all java kotlin" ;;
    reactor)                    echo "reactor-rest" ;;
    reactor-kotlin)             echo "reactor-kotlin" ;;
    integration)                echo "java kotlin-exposed1x" ;;
    integration-kotlin)         echo "kotlin-rest" ;;
    integration-kotlin-compile) echo "kotlin-compile" ;;
    *)                          return 1 ;;
  esac
}

# java_test_list <server/java dir> <stamp file>: one `java-test <module> <class> <tests>` line per
# surefire or failsafe report written since the stamp file, and a total. Sorted, so two runs, or
# the shards of one, can be compared.
java_test_list() {
  local f mod name n classes=0 tests=0
  while IFS= read -r f; do
    mod="${f#"$1"/}"; mod="${mod%%/*}"
    name="${f##*/TEST-}"; n="$(grep -c '<testcase ' "$f")"
    echo "java-test $mod ${name%.xml} $n"
    classes=$((classes + 1)); tests=$((tests + n))
  done < <(find "$1" -path '*/target/*-reports/TEST-*.xml' -newer "$2" | LC_ALL=C sort)
  echo "java-tests-total $classes classes, $tests tests"
}
