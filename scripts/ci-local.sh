#!/usr/bin/env bash
#
# Local CI — run the gates .github/workflows/ describes, on your machine.
#
# THIS SCRIPT IS THE SINGLE DEFINITION of the repository's checks. Every check
# workflow in .github/workflows/ — hygiene.yml, conformance.yml,
# integration-tests.yml and local-ci.yml — is a thin wrapper: it checks out,
# installs the toolchains a lane needs, and calls this script with a selector.
# None carries a step body of its own, so a workflow and a local run cannot
# drift apart. Add or change a check HERE, never in a workflow. When GitHub
# Actions is off, this script is the only thing that runs them, including the
# public-repo leak scan. Run it before opening or merging a PR, so nothing red
# leaves your machine. The no-mistakes validation gate runs `--affected` and
# `--only gates` (see .no-mistakes.yaml).
#
# Usage:
#   scripts/ci-local.sh              # FULL parity: all-port conformance + full Java
#                                    #   reactor + drift/mutation gates + docker
#                                    #   integration suite + the cube and estate live
#                                    #   checks + the Terraform check.
#                                    #   Run before a PR or tag.
#   scripts/ci-local.sh --quick      # FAST inner-loop tier: the cheap TS-centric
#                                    #   gates only (leak-scan, pom parity, fixture-
#                                    #   lint, ts build+typecheck, ts conformance,
#                                    #   completeness on the CHANGED files only, drift).
#                                    #   Skips the other-
#                                    #   language ports, the reactor, and docker.
#   scripts/ci-local.sh --only <section> [--only <section> ...]
#                                    # Run one or more named sections. Mutually
#                                    #   exclusive with --quick (exit 2 if combined).
#                                    #   gates  → leak-scan, pom parity, fixture-lint,
#                                    #            doc-template drift, embedded-library drift,
#                                    #            the pack boundary and pack manifests
#                                    #   leak-scan → the public-repo leak scan ALONE
#                                    #            (hygiene.yml's PR gate; also in gates)
#                                    #   ts     → ts build+typecheck, ts conformance,
#                                    #            completeness-gate (changed files),
#                                    #            full unit suites
#                                    #            (ts-unit), integration-tests ts
#                                    #   ts-fast → build+typecheck, conformance,
#                                    #            completeness (the pure-code signal).
#                                    #            Its mutation step mutates only the
#                                    #            stryker.conf.mjs `mutate` files this
#                                    #            change touches vs the base branch, and
#                                    #            prints a SKIP when it touches none
#                                    #            (MO_CI_MUTATION_SCOPE=full forces all;
#                                    #            MO_CI_MUTATION_BASE sets the base ref)
#                                    #   mutation → the FULL mutation pass over every
#                                    #            `mutate` file (~10-45 min). For release
#                                    #            prep and on demand; the flagless run
#                                    #            and conformance.yml also run it. It
#                                    #            replaces ts-fast's diff-scoped step
#                                    #            when both are selected
#                                    #   ts-unit → full per-package unit suites for
#                                    #            metadata/render/runtime-ts + the
#                                    #            client/web packages — runs in
#                                    #            parallel with ts-fast in CI
#                                    #   ts-slow → build + integration-tests ts
#                                    #            (docker); CI runs the three lanes as
#                                    #            separate parallel jobs
#                                    #   java   → java+kotlin conformance, reactor,
#                                    #            integration-tests java+kotlin
#                                    #   java-fast → java+kotlin conformance only
#                                    #            (the quick correctness signal; a local
#                                    #            selector and conformance.yml's lane, no
#                                    #            local-ci job: java-slow's reactor already
#                                    #            runs these classes)
#                                    #   java-slow → reactor (which runs every java and
#                                    #            kotlin conformance class) + integration-
#                                    #            tests (java+kotlin). --java-shard <name>
#                                    #            beside it runs one part; pr-ci and local-ci
#                                    #            run every part as its own job. The parts are
#                                    #            in scripts/lib/java-shards.sh
#                                    #   python → full python test suite + integration-tests
#                                    #   csharp → full csharp codegen suite + conformance
#                                    #            + integration-tests
#                                    #   rust   → the Rust port: cargo fmt
#                                    #            --check, clippy -D warnings, and its
#                                    #            tests, which run its shared corpora
#                                    #            and the codegen compile and scale gates,
#                                    #            then the load_bench and gen_bench tables
#                                    #            (record only). No docker half.
#                                    #   cube   → the cube-model live check: a real Cube
#                                    #            (cubejs/cube, pinned) over a private
#                                    #            Postgres, both in docker (FR-044). Its
#                                    #            own lane: the full run runs it as its own
#                                    #            parallel lane; --quick and
#                                    #            --no-integration drop it; no other
#                                    #            section includes it
#                                    #   estate → generated deployments run for real
#                                    #            (scripts/estate-check.sh): `docker compose
#                                    #            config` on every file the compose pack
#                                    #            writes, then each generated test stack
#                                    #            started until every service is healthy,
#                                    #            tried against the model's roles and
#                                    #            grants, then removed; and the systemd pack's
#                                    #            deploy scripts run against a throwaway
#                                    #            container, and the railway pack's scripts
#                                    #            against stand-in CLIs. Needs docker and bun, no
#                                    #            install or build. Its own lane, dropped by
#                                    #            --quick and --no-integration as cube is;
#                                    #            local-ci.yml's packs job runs it
#                                    #   terraform → the terraform-aws pack's committed
#                                    #            Terraform (scripts/terraform-check.sh):
#                                    #            format, validation and plans against a
#                                    #            mocked AWS, in a container without network,
#                                    #            after one that downloads the provider. No
#                                    #            AWS account. Needs docker only. BLOCKING
#                                    #            or a CANARY as packs is. Its own lane,
#                                    #            dropped by --quick and --no-integration as
#                                    #            cube is; pr-ci.yml's terraform job and
#                                    #            local-ci.yml's packs job run it
#                                    #   packs  → the independent packs under packs/
#                                    #            (ADR-0069): per pack with a TypeScript
#                                    #            port, its typecheck, its pinned
#                                    #            vocabulary (and that it leaves core
#                                    #            alone), its load corpus and its own
#                                    #            tests, against core's working tree.
#                                    #            BLOCKING for a pack whose own files the
#                                    #            change touches (or MO_CI_PACKS_BLOCKING=1);
#                                    #            otherwise a CANARY: a red pack is recorded
#                                    #            as a named SKIP and never fails the run.
#                                    #            Passes with a note when packs/ holds none
#   scripts/ci-local.sh --affected   # AFFECTED-LANE tier: run only the lanes this change needs.
#                                    #   Lists the changed paths since the merge base with the
#                                    #   base branch (plus uncommitted and untracked files),
#                                    #   maps them to lanes with scripts/ci-lane-map.txt, prints
#                                    #   which lanes were selected, which were skipped and the
#                                    #   rule each path matched, then runs the selected ones as
#                                    #   `--only <lane> ... --no-integration` would. The
#                                    #   selectable lanes are ts-fast, ts-unit, java-slow,
#                                    #   python, csharp, rust and packs; a change confined to one port
#                                    #   selects that port. A shared path (fixtures/, spec/,
#                                    #   docs/, scripts/ and any path the map does not claim)
#                                    #   adds ts-fast only: the pull request checks run every
#                                    #   language for it. A change to only the root prose files
#                                    #   selects none. No resolvable base, a git failure or a
#                                    #   broken map selects all of them. It never
#                                    #   runs `gates`: that lane has its own command
#                                    #   (`--only gates`), which the no-mistakes gate runs as
#                                    #   its Lint step, after this one's build.
#                                    #   Mutually exclusive with --quick, --only and
#                                    #   --integration-only. MO_CI_AFFECTED_BASE sets the base
#                                    #   ref (default: the mutation gate's, see
#                                    #   MO_CI_MUTATION_BASE). MO_CI_FULL=1 forces every
#                                    #   selectable lane. The flagless run is unchanged and is
#                                    #   what releases use.
#   scripts/ci-local.sh --no-integration
#                                    # Drop the docker/Postgres half of the selected
#                                    #   sections: the integration suites, the
#                                    #   migrate-ts / runtime-ts real-PG gates and the
#                                    #   sidecar. conformance.yml uses it, because
#                                    #   integration-tests.yml owns those suites.
#   scripts/ci-local.sh --integration-only
#                                    # The inverse: run ONLY that docker/Postgres half
#                                    #   (integration-tests.yml). Mutually exclusive
#                                    #   with --quick and with --no-integration.
#   scripts/ci-local.sh --strict-toolchains
#                                    # Promote missing-toolchain and docker-down SKIPs
#                                    #   to FAILs; useful in CI or a full-toolchain
#                                    #   machine where skips indicate real problems.
#   scripts/ci-local.sh --help
#
# THE FULL RUN IS PARALLEL (see "Lanes" below). The flagless run does the steps that
# write into the tree first, in order: install, the drift gates, one workspace build.
# Then it runs the rest as independent LANES side by side, at most MO_CI_JOBS at once
# (default 3, or fewer when MO_CI_CPUS is below 3): java (the reactor, which already holds every java/kotlin conformance
# class), python, mutation, csharp, rust, ts, ts-integ, java-integ and kotlin-integ (both
# after java, which installs the jars they read), showcase (after java and csharp), cube,
# estate, terraform and gates. Each lane writes to its own log; the log prints as one block when the lane
# ends, so output never interleaves. The summary lists every step with its time, the
# slowest steps and each lane's wall time. Every step still runs and still fails the
# run; only the order changes. --quick and --only run serially as before.
# A waiting lane also starts only while the machine has MO_CI_LANE_MIN_FREE_MB of memory
# available (MemAvailable, default 8192; 0 turns the check off), so the run never starts a
# lane into a machine that is already short. The first lane always starts. Without this a
# run on a busy machine drove memory to earlyoom's limit, and the SIGTERMs it sent showed
# up as a crashed C# test host and SIGTERMed bun workers, not as a memory problem.
#
# ONE CPU LIMIT FOR THE WHOLE RUN. MO_CI_CPUS is how many processor cores a run may keep busy:
# default 8, never more than the machine has, and never more than the validation tool's own
# limit (NM_BUILD_JOBS) when that is set. A step that runs alone gets all of it. Lanes that run
# together split it: each lane takes its share when it starts (3, 3 and 2 of 8) and gives it
# back when it ends. The share sets each tool's own limit:
#   MO_CI_PY_WORKERS   pytest-xdist workers, at most 8
#   MO_CI_TS_WORKERS   bun test --parallel, for the integration suite and the codegen-ts suite
#                      in conformance: typescript, at most 6
#   MO_CI_JVM_FORKS    surefire forkCount for the JVM integration modules, at most 3
#   Stryker's --concurrency, at most 6
#   CARGO_BUILD_JOBS, RUST_TEST_THREADS   Rust compile jobs and test threads
#   DOTNET_PROCESSOR_COUNT   MSBuild nodes, compiler and test threads; a lower limit a
#                      project sets for itself stands
#   -XX:ActiveProcessorCount   Maven's JVM and the reactor's test JVMs. Maven gets it through
#                      MAVEN_DEBUG_OPTS, which mvn appends to MAVEN_OPTS, because a ~/.mavenrc
#                      that sets MAVEN_OPTS replaces the exported one
# The three MO_CI_* counts and MO_CI_JOBS win over the share when you set them, even past the
# limit. A value already set for the Rust, .NET or Maven settings is an upper bound: the lower
# of it and the share applies. A share is never below 1, so MO_CI_JOBS above MO_CI_CPUS goes
# over the limit. These are worker counts, not a quota: a tool can pass its share for a moment.
# Docker containers (the Postgres sidecar) are not counted.
# On GitHub's runners (GITHUB_ACTIONS=true) there is no limit unless MO_CI_CPUS is set: one job
# runs one lane there, with the counts above at their maximum and each tool's own default.
#
# POSTGRES SIDECAR (see ensure_pg_sidecar below). Any lane that runs integration
# tests shares ONE Postgres container instead of booting a Testcontainers instance
# per scenario. It is started automatically and costs ~4s.
# Measured on this repo: python integration 6m54s -> 11s, kotlin integration 47s with
# zero containers booted. Every port's helper creates its own database per scenario,
# so lanes that share the container never share a database. Each run starts its own
# and removes it on the way out, and Ryuk removes it when the run is killed first, so
# no two runs share or stop each other's and none outlives its run. If
# METAOBJECTS_TEST_PG_URL is already set — as local-ci.yml does from its
# `services:` block — nothing here changes. Opt out with MO_CI_NO_PG_SIDECAR=1; rename
# it with MO_PG_SIDECAR_NAME (a container of that name already running is used and left
# alone).
#
# MO_CI_LEAK_BASE overrides the ref the leak scan diffs against (default origin/main,
# else HEAD~1); hygiene.yml points it at the PR's base branch. MO_CI_JACOCO=1 keeps
# JaCoCo ON in the Java reactor, which local-ci skips — conformance.yml's nightly sets
# it, because the second, instrumented environment is why that schedule exists.
#
# MO_CI_METRICS_DIR=<dir> records every conformance runner's wall time, peak RSS and per-test
# times into <dir>/conformance-metrics.json (record only; see conf_metric and
# scripts/bench-load/README.md). The CI jobs that run a conformance gate set it and upload
# the directory as the conformance-metrics-* artifact.
#
# MO_CI_PROOF_DIR=<dir> makes every language's shared test runners write one line per case that
# passed into <dir>/<language>.tsv (ADR-0078). pr-ci.yml and local-ci.yml set it, and their last job
# joins the lines with the list of what each language can do:
#   node scripts/port-answers.mjs --proof <dir> --ports "ts java python csharp rust"
#
# Set MO_CI_LIST_ONLY=1 to print the steps that would run (given the current
# flags) and exit 0 without running anything — useful for verifying section
# selection without waiting for tests to complete.
#
# Ports whose toolchain (bun / dotnet / uv / mvn) is not installed are SKIPPED
# with a loud warning (not silently passed). With Actions off there is no CI run to
# fall back on, so the full pre-release run (docs/RELEASING.md) must happen on a
# machine with every toolchain. --strict-toolchains promotes every SKIP to a FAIL,
# so use it wherever a skip would mean a real gap rather than an absent toolchain:
# the pre-release run, and the no-mistakes gate's lint command (.no-mistakes.yaml).
#
# Called by: hygiene.yml (--only leak-scan) · pr-ci.yml (the touched ports' lanes, with
# --no-integration only for the lanes that have no docker half) · conformance.yml (--only gates /
# ts-fast / csharp / java-fast / python / rust, and java-slow for the reactor, all with
# --no-integration) · integration-tests.yml (--integration-only, one job per lane) ·
# local-ci.yml (one job per lane, or per --java-shard for java-slow; its packs job also runs estate and
# terraform).
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
# Absolute before the cd below, since the runners it records run from their own directories
# (conf_metric). A directory that cannot be made turns recording off, never the run.
if [ -n "${MO_CI_METRICS_DIR:-}" ]; then
  MO_CI_METRICS_DIR="$(mkdir -p "$MO_CI_METRICS_DIR" 2>/dev/null && cd "$MO_CI_METRICS_DIR" && pwd)" || MO_CI_METRICS_DIR=""
fi
# The same for the proof lines, except that a directory that cannot be made stops the run: lost lines
# would read as untested features.
if [ -n "${MO_CI_PROOF_DIR:-}" ]; then
  MO_CI_PROOF_DIR="$(mkdir -p "$MO_CI_PROOF_DIR" && cd "$MO_CI_PROOF_DIR" && pwd)" || { echo "cannot create MO_CI_PROOF_DIR" >&2; exit 2; }
  export MO_CI_PROOF_DIR
fi
cd "$ROOT"
# shellcheck source=scripts/lib/java-shards.sh
. "$ROOT/scripts/lib/java-shards.sh"

QUICK=0; STRICT=0; ONLY=""; NO_INTEG=0; INTEG_ONLY=0; AFFECTED=0; JAVA_SHARD=""
while [ $# -gt 0 ]; do
  case "$1" in
    --quick) QUICK=1 ;;
    --affected) AFFECTED=1 ;;
    --strict-toolchains) STRICT=1 ;;
    --no-integration) NO_INTEG=1 ;;
    --integration-only) INTEG_ONLY=1 ;;
    --only) shift; case "${1:-}" in
        gates|leak-scan|ts|ts-fast|ts-unit|ts-slow|mutation|java|java-fast|java-slow|python|csharp|rust|cube|estate|terraform|packs) ONLY="$ONLY ${1}" ;;
        *) echo "--only expects gates|leak-scan|ts|ts-fast|ts-unit|ts-slow|mutation|java|java-fast|java-slow|python|csharp|rust|cube|estate|terraform|packs, got '${1:-}'" >&2; exit 2 ;;
      esac ;;
    --java-shard) shift; JAVA_SHARD="${1:-}"
      if [ -z "$JAVA_SHARD" ] || ! java_shard_steps "$JAVA_SHARD" >/dev/null; then
        echo "--java-shard expects one of: $JAVA_SHARDS, got '$JAVA_SHARD'" >&2; exit 2
      fi ;;
    -h|--help) awk 'NR==1{next} /^set -uo/{exit} {sub(/^# ?/,""); print}' "$0"; exit 0 ;;
    *) echo "unknown arg: $1 (see --help)" >&2; exit 2 ;;
  esac
  shift
done
[ -n "$ONLY" ] && [ "$QUICK" -eq 1 ] && { echo "--only and --quick are mutually exclusive" >&2; exit 2; }
[ -n "$JAVA_SHARD" ] && { [ "$ONLY" != " java-slow" ] || [ "$NO_INTEG" -eq 1 ] || [ "$INTEG_ONLY" -eq 1 ]; } && { echo "--java-shard is a part of --only java-slow; it cannot be combined with another lane, --no-integration or --integration-only" >&2; exit 2; }
[ "$AFFECTED" -eq 1 ] && { [ -n "$ONLY" ] || [ "$QUICK" -eq 1 ] || [ "$INTEG_ONLY" -eq 1 ]; } && { echo "--affected selects the lanes itself; it cannot be combined with --only, --quick or --integration-only" >&2; exit 2; }
[ "$INTEG_ONLY" -eq 1 ] && [ "$QUICK" -eq 1 ] && { echo "--integration-only and --quick are mutually exclusive" >&2; exit 2; }
[ "$INTEG_ONLY" -eq 1 ] && [ "$NO_INTEG" -eq 1 ] && { echo "--integration-only and --no-integration are mutually exclusive" >&2; exit 2; }

# ── One CPU limit for the run (MO_CI_CPUS, see the header) ────────────────────
machine_cpus() { getconf _NPROCESSORS_ONLN 2>/dev/null || echo 1; }
cpu_min() { local m="$1" v; shift; for v in "$@"; do [ "$v" -lt "$m" ] && m="$v"; done; echo "$m"; }

# cpu_budget — the run's limit in cores, or 0 for none (a GitHub runner with MO_CI_CPUS unset).
cpu_budget() {
  local want="${MO_CI_CPUS:-}"
  if [ -z "$want" ]; then
    [ "${GITHUB_ACTIONS:-}" = "true" ] && { echo 0; return; }
    want=8
  fi
  case "${NM_BUILD_JOBS:-}" in ''|*[!0-9]*|0) ;; *) want="$(cpu_min "$want" "$NM_BUILD_JOBS")" ;; esac
  cpu_min "$want" "$(machine_cpus)"
}

# cpu_lane_share <free> <slots> — the share of a lane that starts now: <free> cores split over
# the <slots> lanes that can still start beside the running ones, rounded up, at least 1.
cpu_lane_share() {
  local share=$((($1 + $2 - 1) / $2))
  [ "$share" -ge 1 ] || share=1
  echo "$share"
}

# cpu_remember — keep what the caller set, before the first share overwrites it.
cpu_remember() {
  CPU_SET_PY="${MO_CI_PY_WORKERS:-}"; CPU_SET_TS="${MO_CI_TS_WORKERS:-}"; CPU_SET_JVM="${MO_CI_JVM_FORKS:-}"
  CPU_MAX_CARGO="${CARGO_BUILD_JOBS:-}"; CPU_MAX_RUST_TEST="${RUST_TEST_THREADS:-}"
  CPU_MAX_DOTNET="${DOTNET_PROCESSOR_COUNT:-}"; CPU_SET_MAVEN="${MAVEN_DEBUG_OPTS:-}"
  CPU_MAX_JVM="$(printf '%s' "${MAVEN_OPTS:-} $CPU_SET_MAVEN" | sed -n 's/.*-XX:ActiveProcessorCount=\([0-9][0-9]*\).*/\1/p')"
}

# cpu_cap <share> <upper bound, or anything that is not a positive integer for none>
cpu_cap() { case "$2" in ''|*[!0-9]*|0) echo "$1" ;; *) cpu_min "$1" "$2" ;; esac; }

# cpu_apply_share <cores> — hold every tool this shell starts from now on to <cores>. A run of
# this script inside a lane (the reaper test) reads the lane's MO_CI_CPUS.
cpu_apply_share() {
  export MO_CI_CPUS="$1"
  export MO_CI_PY_WORKERS="${CPU_SET_PY:-$(cpu_min "$1" 8)}"
  export MO_CI_TS_WORKERS="${CPU_SET_TS:-$(cpu_min "$1" 6)}"
  export MO_CI_JVM_FORKS="${CPU_SET_JVM:-$(cpu_min "$1" 3)}"
  CARGO_BUILD_JOBS="$(cpu_cap "$1" "$CPU_MAX_CARGO")"; export CARGO_BUILD_JOBS
  RUST_TEST_THREADS="$(cpu_cap "$1" "$CPU_MAX_RUST_TEST")"; export RUST_TEST_THREADS
  DOTNET_PROCESSOR_COUNT="$(cpu_cap "$1" "$CPU_MAX_DOTNET")"; export DOTNET_PROCESSOR_COUNT
  CPU_JVM="$(cpu_cap "$1" "$CPU_MAX_JVM")"   # the last flag on a java command line wins
  export MAVEN_DEBUG_OPTS="${CPU_SET_MAVEN:+$CPU_SET_MAVEN }-XX:ActiveProcessorCount=$CPU_JVM"
  CPU_STRYKER="$(cpu_min "$1" 6)"
}

case "${MO_CI_CPUS:-8}" in
  *[!0-9]*|0) echo "MO_CI_CPUS must be a positive integer (got '${MO_CI_CPUS}')" >&2; exit 2 ;;
esac
CPU_BUDGET="$(cpu_budget)"; CPU_JVM=""; CPU_STRYKER=""
cpu_remember
[ "$CPU_BUDGET" -eq 0 ] || cpu_apply_share "$CPU_BUDGET"

[ -n "${MO_CI_JOBS:-}" ] || { MO_CI_JOBS=3; [ "$CPU_BUDGET" -eq 0 ] || MO_CI_JOBS="$(cpu_min 3 "$CPU_BUDGET")"; }
case "$MO_CI_JOBS" in
  *[!0-9]*|0) echo "MO_CI_JOBS must be a positive integer (got '${MO_CI_JOBS}')" >&2; exit 2 ;;
esac
MO_CI_LANE_MIN_FREE_MB="${MO_CI_LANE_MIN_FREE_MB:-8192}"
case "$MO_CI_LANE_MIN_FREE_MB" in
  ''|*[!0-9]*) echo "MO_CI_LANE_MIN_FREE_MB must be a non-negative integer (got '${MO_CI_LANE_MIN_FREE_MB}')" >&2; exit 2 ;;
esac

in_lane() { # in_lane <section> — true when the section is selected
  [ -z "$ONLY" ] && return 0
  case " $ONLY " in *" $1 "*) return 0 ;; *) return 1 ;; esac
}
in_lane_any() { # in_lane_any <section...> — true when ANY listed section is selected
  local s; for s in "$@"; do in_lane "$s" && return 0; done; return 1
}
# want / want_any guard the NON-integration steps, so --integration-only turns them all
# off. The docker/Postgres block below asks in_lane / in_lane_any directly.
want() { # want <section> — true when the section's non-integration steps should run
  [ "$INTEG_ONLY" -eq 1 ] && return 1
  in_lane "$1"
}
want_any() { # want_any <section...> — true when ANY listed section's should run
  local s; for s in "$@"; do want "$s" && return 0; done; return 1
}

have() { command -v "$1" >/dev/null 2>&1; }

# Every verdict is a line in a results file — "<PASS|FAIL|SKIP>\t<seconds>\t<name>" — rather
# than an entry in a shell array, because the full run's lanes are background subshells and
# an array a subshell appends to dies with it. Each lane writes its own file; the summary
# reads them all back in lane order.
CI_T0=$SECONDS
CI_TMP="$(mktemp -d "${TMPDIR:-/tmp}/mo-ci-local.XXXXXX")"
CI_RESULTS="$CI_TMP/main.tsv"; : > "$CI_RESULTS"
# Everything this run's tools write under $DEV_SCRATCH (a RAM tmpfs shared by every checkout,
# agent and CI job on the machine) goes in a directory of this run's own, which ci_cleanup
# deletes. Tools clean up after themselves only when they exit normally, and they do not
# always: a `bun test` process never fires `exit`, and a cancelled CI job is killed. Before
# this, those leftovers filled the 16 GiB scratch area and the CI runners failed on ENOSPC.
# The directory is named for this script's PID, so the directory of a run that was itself
# killed (a cancelled job past its grace period) is removed by a later run of the same user,
# once its process is gone and it has not changed for 15 minutes.
CI_SCRATCH=""
if [ -n "${DEV_SCRATCH:-}" ] && [ -d "$DEV_SCRATCH" ]; then
  for ci_d in "${DEV_SCRATCH%/}"/mo-ci-scratch.*; do
    ci_p="${ci_d##*/mo-ci-scratch.}"; ci_p="${ci_p%%.*}"
    case "$ci_p" in ''|*[!0-9]*) continue ;; esac
    ps -p "$ci_p" >/dev/null 2>&1 && continue
    [ -n "$(find "$ci_d" -maxdepth 0 -type d -user "$(id -u)" -mmin +15 2>/dev/null)" ] && rm -rf "$ci_d" 2>/dev/null
  done
  CI_SCRATCH="$(mktemp -d "${DEV_SCRATCH%/}/mo-ci-scratch.$$.XXXXXX")" || {
    echo "cannot create a scratch directory under DEV_SCRATCH ($DEV_SCRATCH)" >&2; rm -rf "$CI_TMP"; exit 1; }
  export DEV_SCRATCH="$CI_SCRATCH"
fi
record() { printf '%s\t%s\t%s\n' "$1" "$2" "$3" >> "$CI_RESULTS"; }  # record <verdict> <secs> <name>
fmt_dur() { if [ "$1" -ge 60 ]; then printf '%dm%02ds' $(($1 / 60)) $(($1 % 60)); else printf '%ds' "$1"; fi; }
step_passed() { # step_passed "<name>" — true when a step of that name has PASSED in this run
  cat "$CI_TMP"/*.tsv 2>/dev/null | awk -F'\t' -v n="$1" '$1 == "PASS" && $3 == n { f = 1 } END { exit !f }'
}

# No Maven call a gate makes — here or in the scripts it spawns (integration-test.sh,
# regen-showcase.ts) — writes a repository anyone else reads: not ~/.m2, and not the shared
# ~/.m2-ci this script once installed into. Every worktree builds the same unreleased version,
# so a shared install silently replaced what other checkouts resolved under that number (found
# cutting 1.0.2, when the "8.0.1" codegen-kotlin jar held a builder 8.0.1 never shipped, and
# again in 1.3.0, when branch-built 8.3.0 jars in ~/.m2 had other lanes testing code they did
# not have). So the conformance and reactor gates are reactor builds that install nothing
# (`mvn -pl X -am test`, `mvn verify`), and the one step that needs installed artifacts — the
# out-of-reactor JVM integration modules — installs into THIS run's private repository: a
# small head under $DEV_SCRATCH in front of the shared cache, which is read only
# (scripts/lib/maven-private-repo.sh). ci_cleanup deletes the head. MAVEN_ARGS (Maven 3.9+)
# carries it to every `mvn`, spawned scripts included, without touching a call site.
# Override the cache with METAOBJECTS_CI_M2_REPO; METAOBJECTS_CI_M2_RUN_REPO names a head to
# keep (an ephemeral hosted runner passes ~/.m2/repository so setup-java can cache it).
# shellcheck source=scripts/lib/maven-private-repo.sh
. "$(dirname "${BASH_SOURCE[0]}")/lib/maven-private-repo.sh"
mo_maven_private_repo
CI_M2_OWNED="$MO_M2_OWNED"
trap 'rm -rf "$CI_TMP" ${CI_M2_OWNED:+"$CI_M2_OWNED"} ${CI_SCRATCH:+"$CI_SCRATCH"}' EXIT  # replaced by ci_cleanup below

# bun exits 1 when an OPTIONAL native dep fails its install script (the
# ssh2/cpu-features chain needs node-gyp on the machine — `npm i -g node-gyp`
# fixes it for good). Retry once as defense-in-depth for transient installer
# flakes; a genuinely broken install still fails both attempts.
#
# The full run installs ONCE, before its lanes fork (MO_CI_DEPS_INSTALLED=1), so the install
# every gate keeps for running on its own cannot rewrite node_modules under a sibling lane.
bun_install() { [ "${MO_CI_DEPS_INSTALLED:-0}" = "1" ] && return 0; bun install || bun install; }

step() {  # step "<name>" <cmd...>
  local name="$1"; shift
  local t0=$SECONDS dt
  echo ""
  echo "── ▶ $name ──────────────────────────────────────────────"
  if "$@"; then
    dt=$((SECONDS - t0)); record PASS "$dt" "$name"
    echo "── ✓ $name ($(fmt_dur "$dt"))"
  else
    dt=$((SECONDS - t0)); record FAIL "$dt" "$name"
    echo "  ✖ $name FAILED ($(fmt_dur "$dt"))" >&2
  fi
}
step_if() {  # step_if <tool> "<name>" <cmd...>  — SKIP (or FAIL under --strict-toolchains) when tool absent
  local tool="$1"; local name="$2"; shift 2
  if have "$tool"; then step "$name" "$@"; elif [ "$STRICT" -eq 1 ]; then
    echo ""; echo "  ✖ $name — '$tool' not installed (strict-toolchains)" >&2
    record FAIL 0 "$name (no $tool, strict)"
  else
    echo ""; echo "── ⊘ $name — SKIPPED ('$tool' not installed) ──" >&2
    record SKIP 0 "$name (no $tool)"
  fi
}

step_canary() {  # step_canary "<name>" "<red message>" <cmd...>  — like step, but red records a named SKIP
  local name="$1" red="$2"; shift 2
  local t0=$SECONDS dt
  echo ""
  echo "── ▶ $name ──────────────────────────────────────────────"
  if "$@"; then
    dt=$((SECONDS - t0)); record PASS "$dt" "$name"
    echo "── ✓ $name ($(fmt_dur "$dt"))"
  else
    dt=$((SECONDS - t0)); record SKIP "$dt" "$red"
    echo "  ⊘ $red ($(fmt_dur "$dt"))" >&2
  fi
}

# ── hygiene.yml: public-repo leak scan (the SECURITY gate kept in CI) ──────────
gate_leak_scan() {
  local base="${MO_CI_LEAK_BASE:-origin/main}"
  [ -n "${MO_CI_LEAK_BASE:-}" ] || git rev-parse --verify -q "$base" >/dev/null 2>&1 || base="HEAD~1"
  bash .githooks/leak-scan.sh "$base"
}

# ── release hygiene: reactor-excluded pom version parity (drift guard) ─────────
gate_pom_versions() { scripts/check-pom-versions.sh; }

# ── toolchain drift: local bun must not lag the hosted workflows' pin ─────────
# A local run uses the bun on PATH while the workflows pin one via
# setup-bun; nothing keeps them in sync, and a stale bun has crashed/stalled these
# lanes with no failing test name. See scripts/check-bun-version.sh.
gate_bun_version() { scripts/check-bun-version.sh; }

# ── publish intent: a non-private package must ride lockstep or be declared ───
# source-only. RELEASING.md's lockstep set is "every non-private package at the
# previous version"; a non-private package on its OWN version line matches neither
# branch and is silently skipped by every release. That is how the two Angular
# packages went unpublished while README/CLAUDE/port-docs/a whole recipe described
# them as installable. Offline check; see scripts/check-publish-intent.sh.
gate_publish_intent() { scripts/check-publish-intent.sh; }

# ── publish set: the publish paths must agree on WHICH packages ship ──────────
# `bun run release` (staging) and .github/workflows/publish-npm.yml (manual
# fallback) both move the npm lockstep set. release.mjs DERIVED it; the workflow
# HARDCODED 13 directories — and
# they drifted. @metaobjectsdev/docs-site is a runtime dependency of
# @metaobjectsdev/cli and was absent from the workflow's list, so a release cut
# through the workflow would have published a cli pinning a docs-site version that
# does not exist: `npm i @metaobjectsdev/cli` → ETARGET. Only an external install
# could see it. Both paths now read scripts/publish-set.mjs, which also asserts the
# set is tier-ordered and closed over its own sibling deps. Offline (manifests only).
gate_publish_set() { node scripts/publish-set.mjs --check && node scripts/test-publish-set.mjs; }
# Changelog entries are one file per change under changelog.d/, folded into CHANGELOG.md by
# release.mjs, so parallel PRs do not conflict on the top of [Unreleased]. This checks each
# fragment has the shape assembly expects, and tests the assembly itself.
gate_changelog_fragments() { node scripts/changelog-fragments.mjs --check && node scripts/test-changelog-fragments.mjs; }

# ── no root script may be another root script's lifecycle hook ───────────────
# npm and bun both run `pre<name>` before `<name>`, with no per-script opt-out. So
# declaring BOTH `release` and `prerelease` made `bun run release <version>` — the
# command docs/RELEASING.md and the release skill both name — run the private-registry
# publisher instead, and never reach the release. The 0.24.2 cut hit it. It failed loudly
# only because MO_REGISTRY_* was unset; with tools/prerelease/registry.env present the
# hook would have SUCCEEDED, publishing a private iteration as an invisible side effect
# of every public release. The collision is a property of the two NAMES, so the gate
# checks names. Offline; one manifest.
gate_script_name_hooks() { node scripts/check-script-name-hooks.mjs; }

# ── the extract engine's coercion vocabulary is a CROSS-PORT contract ────────
# Every port's extract engine runs fixtures/extract-conformance/, and that corpus's
# schema.json `kind` values ARE this vocabulary. So a port that adds or drops a kind
# changes what the shared corpus can express while every existing fixture still passes:
# the drift is invisible by construction. It had already happened — C# carries a Decimal
# kind no other port has and no fixture exercises. Reads each port's real definition;
# deviations pass only when expected-field-kinds.json records them with a reason.
# Offline; four files.
gate_extract_field_kinds() { node scripts/check-extract-field-kinds.mjs; }

# ── release hygiene: uv.lock must agree with pyproject.toml ──────────────────
# Every lane runs plain `uv run`, which REWRITES a disagreeing lockfile in place, so a
# release that bumps pyproject and forgets the lock stays green forever. Twice now: the
# 1.0.0 cut needed a follow-up commit, and 1.0.1 skipped the step again.
gate_uv_lock_version() { scripts/check-uv-lock-version.sh; }

# ── the lane selector decides what CI runs, so nothing may run it untested ────
# That now covers three things: the port mapping the hosted workflows use, the lane
# history that widens it, and scripts/ci-lane-map.txt as `--affected` reads it.
# Both selector tests existed-but-unwired at some point: test-ci-affected-ports.sh was
# referenced by no lane at all, so the mapping that decides which ports get tested was
# itself the one thing nothing tested. That is the worst place in the tree for an unrun
# test — a wrong answer here does not fail, it silently stops testing a port.
gate_ci_port_selection() {
  scripts/test-ci-affected-ports.sh && scripts/test-ci-ports-to-run.sh && scripts/test-ci-lane-selection.sh && scripts/test-java-shards.sh \
    && scripts/test-ci-lane-memory.sh && scripts/test-ci-cpu-budget.sh && scripts/test-ci-checkout-claim.sh && scripts/test-ci-rust-cache.sh \
    && scripts/test-ci-mutation-scope.sh && scripts/test-rust-publish-dry-run.sh
}

# ── the no-magic-physical-names gate is wired in all five ports ───────────────
# Each port carries a de-blinded gate proving its generated code REFERENCES the
# <Entity>Names constants instead of respelling a physical database name. A cross-port
# claim held up by five independent files decays one port at a time — delete one, or drop
# it from a lane that selects tests by name, and the other four go on passing while the
# sentence stops being true. This checks the wiring itself.
gate_no_magic_coverage() { scripts/check-no-magic-gate-coverage.sh; }

# The conformance metrics recorder (conf_metric) wraps every conformance runner in CI, so its
# promise — the runner's own exit status whatever happens to the recording — is tested here,
# where a regression would otherwise show up as a red conformance lane.
gate_conformance_metrics() { python3 -I scripts/bench-load/test-conformance-metrics.py; }

# ── a comment that names a test file must name one that exists ────────────────
# Several load-bearing comments delegate a guarantee to a test in ANOTHER package ("the two
# are now compared by codegen-ts's `secondary-index-name-parity.test.ts` rather than by a
# claim in a comment"), which is the right thing to write — it replaces an assertion the
# reader must trust with one they can run. The coupling is a bare filename across a package
# boundary, so a rename leaves every reference reading as a live guarantee while pointing at
# nothing: worse than never promising, because the comment still says the case is covered.
gate_test_references() { scripts/check-test-references.sh; }

# ── release hygiene: no pre-release version may be committed ──────────────────
# scripts/prerelease.mjs bumps every version declaration in place and restores them on
# exit; a crashed run (or a hand-run sed) can leave an -rc.N behind. That is not cosmetic:
# scripts/release.mjs derives the lockstep set from the CLI's CURRENT version, so a stray
# pre-release version silently shrinks the set the next real release publishes.
gate_no_prerelease_versions() { scripts/check-no-prerelease-versions.sh; }

# ── metamodelVersion must move when the metamodel does ────────────────────────
# ADR-0035 Amendment 2 made `metamodelVersion` the METADATA-compatibility axis: a
# breaking metamodel change moves ITS major, not the package major. That handed the
# compat promise to a number nobody had ever moved — it read "0.9" from PR #145
# (2026-07-02) through 57 releases, including 0.21.0, which deliberately retired
# assembly origins from object.value. This diffs expected-registry.json (already the
# byte-exact bill of materials every port is gated against) against its content at the
# last release tag, classifies each difference, and requires the declared version to
# have moved by at least that much. Offline; git + one JSON file.
gate_metamodel_version() { node scripts/check-metamodel-version.mjs && node scripts/test-metamodel-version.mjs; }

# ── export surface: a removed public name is in the upgrade list ──────────────
# Every public name removed since the last release is named in the CHANGELOG upgrade list
# (scripts/check-export-surface.mjs; baselines in scripts/export-surface/baseline/). TypeScript is
# listed from source, so it runs here; Python, C# and the JVM run in their own lanes, after the
# build that lane already does. The matching rules' own tests run here once.
gate_export_surface_ts() { bun_install && node scripts/test-check-export-surface.mjs && node scripts/check-export-surface.mjs --port ts; }
gate_export_surface_python() { node scripts/check-export-surface.mjs --port python; }
# --build builds the library assemblies first (Release; a no-op when they are current).
gate_export_surface_csharp() { node scripts/check-export-surface.mjs --port csharp --build; }
# Reads the classes java-reactor compiled (server/java/*/target/classes).
gate_export_surface_jvm() { node scripts/check-export-surface.mjs --port jvm; }

# ── a migration guide must not tell you to delete vocabulary that came back ───
# `verified-by-retirement.md` told adopters to DELETE every `@supersededBy` and every
# `abandoned`/`superseded` requirement. `0.24.2` re-registered `@supersededBy` and gave
# those entries a home (`@status: retired`) — in a SEPARATE guide, while the original kept
# saying "delete the node". An estate followed it as written and destroyed ledger entries.
# Derived from expected-registry.json (what is registered TODAY), never a hand-kept list.
# Offline; git-free, one JSON file plus the guide directory.
gate_migration_guides() { node scripts/check-migration-guides-vs-registry.mjs && node scripts/test-migration-guides-vs-registry.mjs; }

# ── a do-not-say phrase must not leak back onto a first-touch surface ─────────
# FR-042 §4 produced a list of phrases that overclaim ("zero drift", "structurally
# impossible"), misstate where the check runs ("compile-time error" — the gate is
# CI-time), or have been captured by another meaning in the 2026 market ("guardrails"
# = AI security scanning; "topology" = agent-to-agent wiring). The list was enforced by
# taste, which means by whoever remembered it. This reads README.md, both docs/llms
# mirrors and agent-context/; the two site heroes live in other repos and carry it by
# hand. Allowances are substring-exact and each carries a written reason, because the
# list governs CLAIMS, not strings. Offline; no network, no build.
gate_positioning_claims() { bun scripts/check-positioning-claims.ts && bun scripts/test-positioning-claims.ts; }

# ── the hosted fit-assessment prompt must still build as ONE complete file ───
# The skill keeps its body under 500 lines by moving the capability sheet and the JSON
# contract into references/, but https://metaobjects.dev/assess.md is fetched as a single
# prompt. scripts/build-assess-prompt.mjs inlines the references; a reference file it does
# not inline, or a marker naming a missing file, fails the build here, before the hosted form
# can quietly lose half the assessment. Offline.
gate_assess_prompt() { node scripts/build-assess-prompt.mjs --out /dev/null && node scripts/test-build-assess-prompt.mjs; }

# The facts the skills share (port capabilities, requirement rules, per-port commands) come from
# agent-context/shared/: the generated blocks in the skill pages must match it, and hand-written
# skill text may not state a port status the shared list does not confirm.
gate_agent_context_shared() { bun server/typescript/packages/sdk/scripts/build-agent-context-shared.ts --check; }

# Every generator, model word, setting, command and shared test folder is in the one list, each gap in
# it has a state and a reason, and nobody typed "works" (ADR-0078). Whether a language that ran has a
# passing case is the last job's question (port-answers.mjs --proof), because only that job sees every
# language's lines.
gate_port_answers() { bun scripts/build-port-answers.ts --check && bun test ./scripts/port-answers.test.ts; }

# ── peer ranges must have a finite upper bound ────────────────────────────────
# An open `>=` peer silently accepts a future breaking major. `@tanstack/react-table:
# ">=8.20.0"` accepted v9 — a rewrite that deleted useReactTable/getCoreRowModel, both
# imported by entity-grid.tsx — so a fresh install produced an unbundlable package with
# no peer warning. A workspace CANNOT catch this: devDeps are pinned and bun.lock
# freezes them, so every test runs against the version we chose, never the one an
# adopter resolves. The check reads MANIFESTS, so it needs no network.
# The same walk also refuses install-only deps (dprint-node, ts-poet, @types/*) in
# dependencies, optionalDependencies or a required peer; see scripts/check-peer-ranges.ts.
gate_peer_ranges() { bun scripts/check-peer-ranges.ts && bun test scripts/check-peer-ranges.test.ts; }

# What `npm install @metaobjectsdev/cli` puts on disk, held to a budget that only moves down
# (scripts/check-install-size.mjs). It packs this checkout's built packages and installs them,
# so it needs dist/, npm and the registry for third-party packages: the full run's ts-slow
# lane, never `--only gates`, which has to work offline.
gate_install_size() { node scripts/check-install-size.mjs; }

# ── this repo's OWNED copies of the reference templates must BE the templates ──
# owned-copies-current.test.ts already asserts byte-identity; this runs the same check
# from the gates lane so a stale copy is named with the command that fixes it. Changing
# a reference template turns 12 tests red at once, and without a re-sync command the
# cheap move is to edit the gate.
gate_owned_template_copies() { bun scripts/sync-owned-template-copies.ts --check; }

# ── the templates `meta eject` writes must lint clean where they LAND ─────────
# A reference template becomes an ADOPTER'S file: `meta init` copies five, `meta eject`
# copies any of them on demand, and from then on their lint config reads it. Six of the
# ten shipped with 14 recommended-rule findings, so the first thing an adopter saw after
# taking ownership was errors on code they did not write. Nothing could see it — the
# templates are excluded from each package's BUILD tsconfig, this repo ships no
# biome.json of its own, and the per-package reference-byte-identical gates compare
# EMITTED OUTPUT, which is unchanged whether a template asserts non-null or narrows.
# Discovery keys on the "REFERENCE TEMPLATE — copy this into your repo" header rather
# than a path, so it reaches every copy (three src/reference dirs and both examples/
# scaffolds) — every one carried the identical findings. Lint only,
# deliberately not `biome check`: formatting is a diff the adopter's own formatter owns
# and re-runs. bun_install FIRST — biome comes from the codegen packages' node_modules.
gate_reference_templates_lint() {
  bun_install && bun scripts/check-reference-templates-lint.ts && bun scripts/test-reference-templates-lint.ts
}

# ── shipped metadata examples must still load ─────────────────────────────────
# Three times an adopter — never a gate — found that a doc or an agent-context skill
# taught vocabulary the loader had already retired (#337 @verifiedBy, #342 @fields with
# @expr, #343 the pre-0.24.0 @status enum). Each was fixed by hand in a different file,
# so the family recurred instead of converging. This loads every fenced metadata example
# we ship against the strict registry, classifying by ERROR KIND so a deliberately
# partial fragment stays quiet. The self-test replays all three incidents.
gate_doc_examples() { bun scripts/check-doc-examples.ts && bun scripts/test-doc-examples.ts; }

# ── guide command blocks must paste into a shell whole ──────────────────────
# A `# comment` inside a bash fence is prose to a reader and an error to the shell:
# zsh ships interactive_comments OFF, so a pasted `# …` line is `zsh: command not
# found: #`, and `cmd   # note` hands zsh a `#` word it cannot parse. PR #1018 cleaned
# the README and the six port guides by hand; this gate stops docs/ and the package
# and example READMEs regrowing the shape. The maintainer release runbooks (docs/RELEASING*) are out of scope — they
# are worked through, not pasted.
gate_guide_commands() { bun scripts/check-guide-commands.ts && bun scripts/test-guide-commands.ts; }

# ── nothing shipped may still teach a retired descriptor member ───────────────
# gate_doc_examples above proves shipped METADATA loads; it says nothing about
# generated TypeScript or prose. That is the #337 gap — three times a doc or a
# skill taught vocabulary the loader had retired, and an adopter found it every
# time, never a lane. Scoped to docs/, agent-context/ and examples/; the emitters
# themselves are guarded by their own package tests.
gate_no_api_prefix() { bun scripts/check-no-api-prefix.ts; }

# ── the site's published snippets must still be true ──────────────────────────
# metaobjects.dev publishes generated code under the claim that it is real `meta gen`
# output, and until this gate NOTHING checked that: the showcase corpus, the committed
# excerpts and the highlighters all shipped with tests that ran in no lane at all.
# This runs them — the excerpt must still be an in-order subsequence of the real
# generated file, the drift fixture must still fail, and `regen-showcase --check
# --bun-only` must still find the committed ts+sql output byte-identical to a pristine
# regen (pristine because `meta gen` three-way-merges a hand edit and reports `merged`,
# so `verify --codegen` is blind to a COMMITTED edit inside a generated file).
#
# bun_install FIRST: scripts/site imports highlight.js, and the regen test spawns the
# workspace `meta` CLI. Cold, a bare specifier from inside the workspace otherwise
# resolves to the PUBLISHED release in ~/.bun/install/cache and the gate passes GREEN
# against the wrong code.
#
# The sibling hazard, same family: the CLI prefers a package's compiled `dist/` over its
# `.ts` source, so on a tree whose dist predates a codegen change the regen runs the OLD
# emitter, reports `unchanged`, and this gate passes against output the current source
# would not produce. `gate_ts_build_typecheck` builds the workspace but lives in another
# lane, so `--only gates` does NOT imply it — build before trusting a green here.
#
# SCOPED to `scripts/site` — a bare `bun test` at the repo root walks java/python/
# csharp/fixtures and takes many minutes.
#
# It also checks the COMMITTED payload — `examples/showcase/site-payload.json`, the
# single artifact the site renders. Committing it is what makes the site's deploy
# build-step-free and its content reviewable in a diff, and that is only worth anything
# while the committed bytes match a fresh build. Building it re-runs four gates of its
# own (subsequence, drift-fixture-still-fails, requirements-resolve, no-home-path), so
# `--check` is both a freshness check and a re-assertion of every claim the site makes.
#
# Deliberately does NOT run the other four ports: that shells out to mvn/dotnet/uv,
# and this lane is `step_if bun` — guarded on bun alone and included in `--quick`, the
# documented pre-PR command. The other four ports are checked by `gate_showcase_all_ports`
# in the heavy tier of the flagless run, and again by the release preflight
# (`--check --all-ports`); both refuse to leave a port out.
#
# `--timeout 60000`: several of these tests (registries, llms, reference) build real
# output and fit bun's default 5 s per test on an idle machine but not under heavy load,
# where a release gate read red with nothing wrong. A minute per test still fails a hang.
gate_site_payload() { bun_install && bun test --timeout 60000 scripts/site && bun scripts/build-site-payload.ts --check; }

# ── the showcase is current in EVERY port, not just ts+sql ────────────────────
# `gate_site_payload` can only afford `--bun-only`, so a change to the python, csharp,
# java or kotlin emitter left the committed showcase stale while the full run stayed
# green, and the first thing to notice was the release preflight (`--check --all-ports`)
# refusing the release cut (#447/#448 value-object null omission). No single CI lane has
# mvn, dotnet and uv together, so this runs in the flagless full run only, which is the
# one place all three coexist; it is absent from `--quick` (bun-only by design) and from
# every `--only` lane. It needs the workspace built (the full run's prelude build, before
# its lanes start) for the reason given above `gate_site_payload`.
gate_showcase_all_ports() { bun_install && bun scripts/regen-showcase.ts --check --all-ports; }

# ── the published metamodel reference tracks the registry ─────────────────────
# site-reference/ is rendered HTML the site COPIES at deploy — the deploy has no install
# step for this repo, so the rendering happens here and the release tag carries the pages.
# Committed output is only trustworthy with a freshness gate: this regenerates into a temp
# dir and byte-compares, so a registry change that nobody re-rendered fails the build
# instead of publishing a reference that documents the previous vocabulary. Orphans count
# too — a retired type family leaves a page nothing generates any more, and it would keep
# being served.
gate_site_reference() { bun_install && bun scripts/build-site-reference.ts --check; }

# ── the release tag gate is itself gated ──────────────────────────────────────
# `scripts/finish-release.mjs` decides whether `v<version>` is cut, and the site's Pages
# deploy RESOLVES that tag, clones the tree and publishes what it finds. It ran in NO lane
# and had NO tests, while every refusal in it is the difference between metaobjects.dev
# stating the release and metaobjects.dev stating something that never shipped — a review
# found eight defects in 172 lines. The tests build throwaway origin+clone pairs and run
# the real script against them, so the whole refusal list is exercised rather than
# hand-checked once per release.
#
# No bun_install: the test imports node builtins only and spawns `node` on a copy of the
# script beside a fixture repository, so there is no bare specifier to resolve.
# Also runs the Maven-coordinate derivation`s own tests: the same rule serves four release
# scripts and two of them used to hardcode major 7, so the 1.0 cases (never released, never
# exercised) are the ones worth a test at all. See scripts/maven-coordinate.mjs.
# And the publish workflows' tag check (scripts/check-release-tag.mjs), whose test also reads
# each real manifest, so a layout change fails here rather than on a release tag.
gate_release_tag() { bun test scripts/finish-release.test.ts scripts/eject-release-gate.test.ts scripts/answers-release-gate.test.ts scripts/npm-candidate.test.ts && node scripts/test-maven-coordinate.mjs && node scripts/test-prerelease-version.mjs && node scripts/test-check-release-tag.mjs && node scripts/test-changelog-promote.mjs && node scripts/test-release-branch.mjs && node scripts/test-release-ci.mjs && node scripts/test-lock-versions.mjs && node scripts/test-npm-tarballs.mjs && node scripts/test-npm-dist-tag.mjs && node scripts/test-npm-route.mjs && node scripts/test-check-release-ci.mjs && node scripts/test-rust-release.mjs && bash tools/prerelease/test-prerelease-link.sh && bash tools/prerelease/test-estate-run.sh; }

# ── repo-root scripts/ typechecks ─────────────────────────────────────────────
# `bun test` transpiles per file and never typechecks, and `bun run
# typecheck` walks WORKSPACE PACKAGES only — so every script here, including every
# gate in this lane, was checked by nothing. Two accessor defects came straight out
# of that gap in one session: a property read that does not exist on the type, so it
# was always undefined and the tool silently reported the wrong field. The 14
# pre-existing errors this gate landed with — all in scripts/site/ — were PINNED
# rather than excluded, so it could never read as full coverage while covering less;
# they are now fixed and the pin is gone. scripts/ must typecheck clean, full stop.
gate_scripts_typecheck() { bun_install && bun scripts/check-scripts-typecheck.ts; }

# ── MetaObjects' own requirements ledger must load and verify ─────────────────
# The requirement feature ships in all five ports and this repository did not use
# it. The ledger is the dogfood, on the hardest available subject: this repo
# declares no object.entity at all, so a feature designed for domain models is
# exercised against a solution. The gate pins the diagnostic SET rather than the
# exit code, because `meta verify` exits 0 on warnings — and this ledger emits a
# known one by construction (implementedBy is omitted, so no functional subtree
# claims anything). Offline; one YAML file.
# bun_install FIRST on all four requirement gates. They reach
# cli/src/lib/requirement-check.ts, which imports the BARE specifier
# `@metaobjectsdev/metadata`. On a fresh CI checkout there is no node_modules, and bun
# AUTO-INSTALLS a bare specifier from the registry (verified) — so the gate would have
# verified the ledger against the PUBLISHED package while MetaDataLoader came from the
# working tree via a relative import: two physical copies of the metamodel in one
# process, and any unreleased vocabulary change gated by a stale loader. The lane's
# only other install is gate_fixture_lint, which runs AFTER all four. The sibling
# gate_doc_examples got away with no install because it imports relative paths only.
gate_requirements_ledger() { bun_install && bun scripts/check-requirements-ledger.ts && bun scripts/test-requirements-ledger.ts; }

# ── every registered subtype has an authored requirement ──────────────────────
# Phase 2's half of the ledger. The link from a requirement to the vocabulary it
# promises something about is DERIVED from the requirement's name (`fieldCurrency`
# -> `field.currency`), never declared — the same ruling that retired @verifiedBy:
# a link the author types is a link the author can get wrong. The check is
# bidirectional, so a new subtype that nobody promised fails here, and so does a
# requirement naming vocabulary that no longer exists. Population is the UNION of
# the cross-port manifest and spec/metamodel — 72 concrete subtypes.
gate_requirements_vocabulary() { bun_install && bun scripts/check-requirements-vocabulary.ts && bun scripts/test-requirements-vocabulary.ts; }

# ── the core provider's vocabulary is pinned ────────────────────────────────────
# New vocabulary lives in a pack (a separate provider) until a second consumer needs it
# in core (GOVERNANCE.md, "Extension packs and the core metamodel"). The pin turns that
# into a failing gate: adding a type, attribute or child rule under metaobjects-core-types
# changes the computed view and fails with a message pointing at the pack mechanism.
gate_core_vocabulary_pin() { bun_install && bun scripts/check-core-vocabulary-pin.ts && bun scripts/test-core-vocabulary-pin.ts; }
# ── independent packs (ADR-0069) ───────────────────────────────────────────────
# The boundary: core never names a pack, the bundle holds none, and core's release tooling
# never enumerates packs/. The manifests: each pack.json agrees with the native manifest of
# every port that carries it. The test files cover both, the pack tooling below, and the two
# routes that ship a pack (the private pre-release and the npm release).
gate_pack_boundary()  { bun_install && bun scripts/check-pack-boundary.ts && bun test scripts/packs.test.ts scripts/pack-prerelease.test.mjs scripts/pack-release.test.mjs; }
gate_pack_manifests() { bun_install && bun scripts/check-pack-manifests.ts; }
# One pack's TypeScript checks, against core's working tree.
gate_pack_ts() { # gate_pack_ts <name>
  local n="$1" dir="packs/$1/typescript"
  if bun -e 'const p = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8")); process.exit(p.scripts?.build ? 0 : 1);' "$dir/package.json"; then
    ( cd "$dir" && bun run build ) || return 1
  fi
  ( cd "$dir" && bun run typecheck ) || return 1
  bun scripts/pack-vocabulary.ts "$n" || return 1
  bun scripts/pack-conformance.ts "$n" || return 1
  if [ -n "$(find "$dir" -path "$dir/node_modules" -prune -o \( -name '*.test.ts' -o -name '*.test.tsx' \) -print -quit)" ]; then
    ( cd "$dir" && bun test ) || return 1
  fi
}
# Sort packs in topological dependency order (dependencies, devDependencies, peerDependencies on
# sibling workspace packs), breaking ties alphabetically, so every pack a downstream pack depends
# on is built before the downstream pack is built or typechecked.
sort_packs_by_deps() {
  bun -e '
    const fs = require("node:fs");
    const names = process.argv.slice(1).sort();
    const pkgToPack = new Map();
    const pkgs = new Map();
    for (const n of names) {
      const pkg = JSON.parse(fs.readFileSync(`packs/${n}/typescript/package.json`, "utf8"));
      if (pkg.name) pkgToPack.set(pkg.name, n);
      pkgs.set(n, pkg);
    }
    const edges = new Map(names.map((n) => [n, new Set()]));
    for (const n of names) {
      const pkg = pkgs.get(n);
      for (const sec of [pkg.dependencies, pkg.devDependencies, pkg.peerDependencies]) {
        for (const dep of Object.keys(sec ?? {})) {
          const target = pkgToPack.get(dep);
          if (target && target !== n) edges.get(n).add(target);
        }
      }
    }
    const done = new Set();
    const out = [];
    while (out.length < names.length) {
      const ready = names.filter((n) => !done.has(n) && [...edges.get(n)].every((d) => done.has(d)));
      if (ready.length === 0) {
        for (const n of names) if (!done.has(n)) { done.add(n); out.push(n); }
        break;
      }
      done.add(ready[0]);
      out.push(ready[0]);
    }
    process.stdout.write(out.join("\n") + "\n");
  ' "$@"
}
# packs_changed_paths — print this change's paths, once per run for every pack; fail when the
# base cannot be resolved or the listing fails, so every uncertainty makes every pack block.
packs_changed_paths() {
  local base mb
  base="${MO_CI_AFFECTED_BASE:-$(default_base)}"
  [ -n "$base" ] && mb="$(git merge-base HEAD "$base" 2>/dev/null)" && [ -n "$mb" ] || return 1
  changed_paths "$mb"
}
# The packs lane. A pack is a preview product on its own release line, so a core change that
# turns one red must not block core: it is reported as a named SKIP (the canary) and the pack
# is fixed in its own PR. A change to the pack itself blocks, as any product's own change does.
run_packs_steps() {
  want packs || return 0
  local n paths="" all_block=0
  local -a packs=() sorted_packs=()
  for n in packs/*/typescript/package.json; do
    [ -f "$n" ] || continue
    n="${n#packs/}"; packs+=("${n%%/*}")
  done
  if [ "${#packs[@]}" -eq 0 ]; then
    echo ""; echo "── packs: no independent pack with a TypeScript port under packs/ — nothing to check ──"
    return 0
  fi
  if ! have bun; then step_if bun "packs" true; return 0; fi
  while IFS= read -r n; do
    [ -n "$n" ] && sorted_packs+=("$n")
  done < <(sort_packs_by_deps "${packs[@]}")
  if [ "${#sorted_packs[@]}" -eq "${#packs[@]}" ]; then packs=("${sorted_packs[@]}"); fi
  if [ "${MO_CI_LIST_ONLY:-0}" != "1" ] && [ "${MO_CI_WORKSPACE_BUILT:-0}" != "1" ] \
     && ! step_passed "ts build + typecheck" && ! step_passed "ts build"; then
    step "packs: core build" gate_ts_build
  fi
  # A pack blocks when this change touches its own files, when MO_CI_PACKS_BLOCKING=1, or when
  # the change cannot be listed. Captured once, not piped: under pipefail, `grep -q` exiting on
  # its first match can kill the writer with SIGPIPE and turn a match into "not blocking".
  if [ "${MO_CI_PACKS_BLOCKING:-0}" = "1" ] || ! paths="$(packs_changed_paths)"; then all_block=1; fi
  for n in "${packs[@]}"; do
    if [ "$all_block" -eq 1 ] || grep -q "^packs/$n/" <<<"$paths"; then
      step "pack $n" gate_pack_ts "$n"
    else
      step_canary "pack $n (canary)" "pack $n canary: red against core's tree (non-blocking, ADR-0069; fix it in the pack's own PR)" gate_pack_ts "$n"
    fi
  done
}

# The Terraform check: the terraform-aws pack's committed output, given to Terraform. It blocks when
# the packs lane would for that pack, or when the change touches the check itself.
run_terraform_lane() {
  if ! docker info >/dev/null 2>&1; then
    echo "" >&2
    echo "  ════════════════════════════════════════════════════════════════════════" >&2
    echo "  TERRAFORM CHECK NOT RUN: docker is DOWN. No generated Terraform was checked." >&2
    echo "  Start docker and run: scripts/ci-local.sh --only terraform" >&2
    echo "  ════════════════════════════════════════════════════════════════════════" >&2
    if [ "$STRICT" -eq 1 ]; then
      record FAIL 0 "terraform check (docker down, strict)"
    else
      record SKIP 0 "terraform check (docker down)"
    fi
    return 0
  fi
  local paths=""
  if [ "${MO_CI_PACKS_BLOCKING:-0}" = "1" ] || ! paths="$(packs_changed_paths)" \
     || grep -qE '^(packs/terraform-aws/|scripts/terraform-check\.sh$)' <<<"$paths"; then
    step "terraform check (mocked plans)" scripts/terraform-check.sh
  else
    step_canary "terraform check (canary)" "terraform check canary: red with no change to the pack (non-blocking, ADR-0069; fix it in the pack's own PR)" scripts/terraform-check.sh
  fi
}

# ── forward scaffolding: a requirement may come BEFORE its vocabulary ──────────
# Phase 3. Author the promise and the counterexample first, then scaffold the
# spec/metamodel entry it implies. The gate half is that the scaffolder proposes
# NOTHING on a repository whose ledger already covers the registry — a scaffolder
# that quietly wanted to write something would mean a requirement had drifted off
# the vocabulary. The self-test manufactures the state the repo is never in and
# asserts the stub refuses to invent the three prose fields.
gate_scaffold_metamodel() { bun_install && bun scripts/scaffold-metamodel-entry.ts && bun scripts/test-scaffold-metamodel-entry.ts; }

# ── the requirement harness tracks the ledger ─────────────────────────────────
# Phase 5. One test slot per authored promise, in every port, so a promise nobody
# checks is visible as a slot nobody filled. The stubs are SKIPPED deliberately —
# 545 red tests would claim nothing is verified, which is false, and a suite red
# for a false reason gets silenced wholesale. The DRIFT half is what has teeth: a
# promise added to the ledger must appear as a slot in all five ports. The
# TypeScript one is also EXECUTED here, so the shape is proven by a port that runs
# it rather than asserted by a generator that wrote it.
gate_requirement_harness() {
  bun_install \
    && bun scripts/generate-requirement-harness.ts --check \
    && bun test fixtures/requirement-harness/typescript/requirement-harness.test.ts
}

# ── conformance.yml — fixture lint + workspace typecheck ──────────────────────
gate_fixture_lint() {
  bun_install && ( cd server/typescript/packages/conformance && bun bin/conformance.ts lint ../../../../fixtures/conformance )
}
# bun_install first: under `--only ts` this gate runs without fixture-lint
# (whose install it historically piggybacked on), so it must install itself.
# `bun run build` / `bun run typecheck` are the root package.json scripts, which name
# core's workspace directories rather than `--filter '*'`: the workspace also holds
# packs/*/typescript, and a preview pack's red typecheck must not fail core (ADR-0069).
# The packs lane builds and checks the packs.
gate_ts_build_typecheck() { bun_install && bun run build && bun run typecheck; }
# Build only (no typecheck) — the ts-slow lane needs the workspace dist/ to run the
# integration tests, but the typecheck already runs in ts-fast, so don't repeat it.
gate_ts_build() { bun_install && bun run build; }
# The full run's other half of gate_ts_build_typecheck: it builds before its lanes fork (every
# lane that runs the CLI or the integration suite reads dist/) and typechecks inside one.
gate_ts_typecheck() { bun run typecheck; }

# migrate-ts real-Postgres suites — apply / lifecycle / rollback / introspection against a
# real engine. ADR-0015 makes migrate-ts the project's ONLY migrate engine, so this is the
# ONLY real-engine gate on migration correctness. The CI ts-slow job supplies
# MIGRATE_TS_PG_URL (its Postgres sidecar) plus MIGRATE_TS_PG_EXPECT=1, which arms an
# in-suite sentinel that fails loudly if that URL ever stops being set. Without those env
# vars (a local run with no Postgres) the PG describes self-skip exactly as before.
gate_migrate_ts_pg() { bun_install && ( cd server/typescript/packages/migrate-ts && bun test ); }

# runtime-ts real-Postgres dialect matrix — the generated CRUD helpers exercised through
# BOTH the Fastify and Hono adapters against a real engine. runtime-ts's own suite runs in
# the ts-unit lane, which has no database, and every adapter test there uses libsql — where
# Drizzle's libsql-only `.all()`/`.get()` work. That is why Hono shipped 500ing on Postgres
# while Fastify (fixed for the same thing) stayed green (#286). Runs here because ts-slow is
# the lane with the sidecar; METAOBJECTS_TEST_PG_URL + RUNTIME_TS_PG_EXPECT=1 come from the
# CI job, and without them the suite self-skips exactly as before.
#
# Every PG-gated runtime-ts file is listed here, because ts-unit has no database and a
# file this lane does not name is a file that only ever skips: read-only-raw-sql-pg ran
# nowhere with a database until it was added. timestamp-wire-pg is the only gate on the
# field.timestamp wire spelling — the api-contract runners normalize `createdAt` first.
gate_runtime_ts_pg() {
  bun_install && ( cd server/typescript/packages/runtime-ts && bun test \
    test/dialect-matrix-pg.test.ts test/read-only-raw-sql-pg.test.ts test/timestamp-wire-pg.test.ts )
}

# Prisma as the ORM, against a real Postgres (#479): `prisma db push` from the generated
# schema.prisma, the CHECK file applied, then `meta verify --db` passes and fails on a
# deliberate drift. The cli suite runs in ts-unit, which has no database, so this file's
# Postgres half runs only here; MIGRATE_TS_PG_EXPECT=1 makes it fail rather than skip when
# the sidecar URL is missing. Each run creates and drops a database of its own.
gate_prisma_pg() {
  bun_install && ( cd server/typescript/packages/cli && bun test test/integration/prisma-schema.test.ts )
}

# The brownfield recipe's database check (docs/features/adopting-existing-models.md): the model
# matches a Postgres built from examples/brownfield/drizzle/db/schema.sql, and a wrong column that
# tsc cannot see fails `meta verify --db`. The rest of that file needs no database and runs with
# the cli suite, so this runs only the Postgres half, on the same sidecar as gate_prisma_pg above.
gate_brownfield_pg() {
  bun_install && ( cd server/typescript/packages/cli && bun test test/integration/brownfield-recipe.test.ts -t "meta verify --db" )
}

# ── conformance.yml — per-port conformance corpora (exact CI commands) ────────
# conf_metric <port> <suite> <cmd...> runs one conformance runner. With MO_CI_METRICS_DIR set
# (the CI jobs that run a conformance gate set it and upload the directory as an artifact) it
# also records the runner's wall time, peak RSS and per-test times into
# $MO_CI_METRICS_DIR/conformance-metrics.json — scripts/bench-load/README.md, "Conformance run
# times and memory". Record only: the status is always the runner's own, and a recording
# failure is a warning, so metrics can never fail a conformance run.
conf_metric() {
  local port="$1" suite="$2"; shift 2
  if [ -n "${MO_CI_METRICS_DIR:-}" ] && have python3; then
    MO_METRICS_LANE="${MO_METRICS_LANE:-${ONLY# }}" \
      python3 -I "$ROOT/scripts/bench-load/conformance_metrics.py" measure \
        --out "$MO_CI_METRICS_DIR" --port "$port" --suite "$suite" -- "$@"
  else
    "$@"
  fi
}
gate_conf_ts() {
  bun_install || return 1
  ( cd server/typescript/packages/metadata && conf_metric typescript metadata-corpora bun test test/conformance.test.ts test/yaml-conformance.test.ts test/object-model-conformance.test.ts \
      && conf_metric typescript metadata-registry bun test test/registry-conformance.test.ts test/registry-coverage.test.ts ) || return 1
  ( cd server/typescript/packages/render && conf_metric typescript render bun test test/render-conformance.test.ts test/verify-conformance.test.ts test/extract/extract-conformance.test.ts test/output-prompt-conformance.test.ts ) || return 1
  ( cd server/typescript/packages/integration-tests && conf_metric typescript validation bun test test/validation-conformance.test.ts test/validation-conformance-runtime.test.ts ) || return 1
  ( cd server/typescript/packages/migrate-ts && conf_metric typescript migrate-ts bun test ) || return 1
  # --parallel: the suite is many independent files (each builds its own model and writes
  # into its own mkdtemp directory), so serially they spent minutes waiting on each other.
  # Same worker count as the integration suite (scripts/integration-test.sh); MO_CI_TS_WORKERS
  # overrides it. The cli suite below stays serial on purpose: under --parallel its tests
  # that spawn prisma starved and timed out on the small hosted runner (pr-ci ts-fast).
  ( cd server/typescript/packages/codegen-ts && conf_metric typescript codegen-ts bun test --timeout 30000 --parallel="${MO_CI_TS_WORKERS:-6}" ) || return 1
  # --timeout 30000: the cli suite invokes full `meta`/run() dispatch, which lazily
  # imports each command's (sometimes heavy: codegen, migrate-ts) module on first
  # use. On a cold or contended machine that first cold-start import can
  # exceed bun's default 5s per-test timeout, flaking otherwise-instant exit-code /
  # --format tests (bunfig.toml `[test] timeout` is NOT honored by bun, so it must
  # be the CLI flag). 30s keeps a real hang loud while removing the timing flake.
  ( cd server/typescript/packages/cli && conf_metric typescript cli bun test --timeout 30000 ) || return 1
}
# The per-package TS unit suites that no lane gated until 2026-07-19: the ts-fast
# conformance gate runs only NAMED conformance files in metadata/render, so the rest
# of those suites (and runtime-ts + the client/web packages) ran nowhere — which is
# how a @formExclude regression sat red on `main`. Deliberately its OWN lane rather
# than folded into ts-fast: ts-fast carries the mutation gate (diff-scoped since
# 2026-11; the full pass took up to ~45 min and flaked under runner contention), and a
# mutation flake must not mask a unit-test failure.
# Measured ~5s total, so the independent signal is nearly free.
# NOTE: per-package `bun test` only — a bare root `bun test` walks java/python/
# csharp/fixtures and takes many minutes.
# --timeout 30000 (same reasoning as gate_cli above; bunfig.toml `[test] timeout`
# is NOT honored by bun, so it must be the CLI flag): this lane has repeatedly
# stalled on a self-hosted runner until the job's 20-minute cap, at a DIFFERENT
# file each time (metadata/index.test.ts, react/currency-input.test.tsx,
# tanstack/grid-from-metadata.test.ts) and never with a failing assertion — so the
# stall is environmental, not one bad test. The whole lane measures ~5s, so any
# single test past 30s is a hang by definition.
#
# SCOPE — do not over-read this mitigation. It converts an IN-TEST hang into a
# named 30s failure. It does NOT interrupt a process-level bun crash or stall,
# which is what was actually observed afterwards: the runner's bun died with
# `Illegal instruction (core dumped)` on one run and wedged past the 20-minute
# job cap on others. A per-test timer cannot fire when the runtime itself is
# gone. If a lane is cancelled at the job timeout with no named test, this flag
# is not the thing that failed — look at the bun runtime on the lane's machine.
gate_ts_unit() {
  bun_install || return 1
  # The client/web browser-bundleability gates (#287) bundle each package's BUILT
  # dist/ for target:browser — testing src/ would not reproduce the bug, because Bun's
  # TEST runner resolves the `bun` export condition to TypeScript source and never
  # bundles. This lane checks out clean, so it must produce that dist/ itself: the
  # workspace build lives in ts-fast, which is a SEPARATE parallel job with its own
  # workspace, so nothing else in this lane's checkout ever creates it. Without this
  # the gates fail their own existsSync precondition on every CI run while passing on
  # any warm developer box — which is exactly what happened the first time they ran.
  # Scoped, not `--filter '*'`: metadata (its `constants` subpath is the fix under test)
  # plus every published browser package. ~3s cold, so the lane stays cheap.
  #
  # The full run has already built the WHOLE workspace before its lanes fork
  # (MO_CI_WORKSPACE_BUILT=1), which covers both steps below; rebuilding metadata's dist/
  # here would rewrite it under the lanes running the CLI and the integration suite.
  if [ "${MO_CI_WORKSPACE_BUILT:-0}" != "1" ]; then
    bun run --filter '@metaobjectsdev/metadata' \
            --filter '@metaobjectsdev/runtime-web' \
            --filter '@metaobjectsdev/react' \
            --filter '@metaobjectsdev/tanstack' \
            --filter '@metaobjectsdev/angular' build || return 1
    # sdk's suite asserts that `agent-context/` — the gitignored copy bundled INTO the
    # package for publishing — exists. That copy is produced by sdk's build, so on a clean
    # checkout the assertion fails; on a developer box it passes off a stale artifact. Run
    # the bundle step alone rather than sdk's full `build`, which also runs tsc and would
    # drag in every dependency's dist for no gain here.
    bun run --filter '@metaobjectsdev/sdk' bundle-agent-context || return 1
  fi
  # Every server-side TS package whose suite no other lane runs in full. The three
  # originals (metadata/render/runtime-ts) plus, from 2026-08-09, the seven that were
  # gated by NOTHING AT ALL: gate_conf_ts covers migrate-ts / codegen-ts / cli in full
  # and only NAMED conformance files elsewhere, so the tanstack + react + angular
  # codegen packages, sdk (which owns the agent-context conformance corpus), ai-runtime,
  # conformance and docs-site never ran in CI. That is how a red agent-context corpus
  # could reach `main` — and how this very lane's own new tests would have been ungated.
  # ~2s for all seven. `integration-tests` has its own ts-slow lane.
  for p in metadata render runtime-ts \
           codegen-ts-tanstack codegen-ts-react codegen-ts-angular \
           sdk ai-runtime conformance docs-site; do
    ( cd "server/typescript/packages/$p" && bun test --timeout 30000 ) || return 1
  done
  # `angular` was run BY NAMED FILE here until 2026-09-06, because `angular-runtime.test.ts`
  # died at import and its 13 assertions reported without ever running. The cause was not
  # the Angular linker: `test/setup.ts` already loads `@angular/compiler`, whose JIT
  # compiler resolves the `ɵɵngDeclare*` bundles fine. It was that the package tsconfig
  # carried an `extends`, and Bun takes `experimentalDecorators` from the base of a
  # resolving `extends` and discards the child's own value — so `tsc` built with legacy
  # decorators while every `bun test` saw standard ones. The tsconfig is inlined now and
  # the whole suite runs, which also makes this loop the guard: re-adding that `extends`
  # turns the file red rather than quietly un-running it.
  for p in runtime-web react tanstack angular; do
    ( cd "client/web/packages/$p" && bun test --timeout 30000 ) || return 1
  done
  # The metadata-driven example (docs/features/metadata-driven-runtime.md): one grid, one
  # form and one route mount for every entity. It is a workspace member, so the workspace
  # typecheck covers it, but nothing else runs its suite. Each test opens its own SQLite
  # file in the scratch directory and removes it.
  ( cd examples/dynamic-grid && bun test --timeout 30000 ) || return 1
  # The generated pages in a real browser (Bun.WebView drives the runner's Chrome): the address,
  # back and forward, the drawer, tabs, phone width, the keyboard, and one read a page.
  ( cd examples/lists-and-pages && bun test --timeout 60000 ) || return 1
}
gate_conf_csharp() {
  # The minimal console logger prints a failing test's message; plain `--verbosity quiet` names the test and nothing else.
  ( cd server/csharp \
      && conf_metric csharp conformance dotnet test MetaObjects.Conformance.Tests/MetaObjects.Conformance.Tests.csproj --nologo --verbosity quiet --logger "console;verbosity=minimal" \
      && conf_metric csharp render dotnet test MetaObjects.Render.Tests/MetaObjects.Render.Tests.csproj --nologo --verbosity quiet --logger "console;verbosity=minimal" \
      && conf_metric csharp codegen dotnet test MetaObjects.Codegen.Tests/MetaObjects.Codegen.Tests.csproj --nologo --verbosity quiet --logger "console;verbosity=minimal" \
      && conf_metric csharp cli dotnet test MetaObjects.Cli.Tests/MetaObjects.Cli.Tests.csproj --nologo --verbosity quiet --logger "console;verbosity=minimal" )
}
# NOTE: these -Dtest= lists are a CHERRY-PICK, so a new test class that is not named here
# runs in NO per-push lane and reports green. Adding a test to this module means adding its
# class name here too — that is not a convention, it is the only thing that makes it run.
# The eject contract (ADR-0034 Amendment 8) runs in `maven-plugin`, the module that owns the
# eject goal and the only one that sees every codegen module, so that module is built here
# for the one test. Kotlin's runs in its own lane below.
gate_conf_java() {
  # ONE reactor build, so every module tests against this tree's upstream modules and nothing
  # is installed. Names are fully qualified: the same simple name exists in more than one
  # module (ObjectModelConformanceTest is in metadata and codegen-kotlin).
  local t=com.metaobjects tests
  tests="$t.conformance.ConformanceTest,$t.conformance.YamlConformanceTest"
  tests+=",$t.object.ObjectModelConformanceTest,$t.registry.RegistryManifestConformanceTest"
  tests+=",$t.render.RenderCrossPortReportTest,$t.render.VerifyConformanceTest"
  tests+=",$t.render.extract.ExtractConformanceTest,$t.render.prompt.OutputPromptConformanceTest"
  tests+=",$t.generator.util.GeneratedFileWriterTest,$t.generator.direct.object.JavaCodegenWriteGuardTest"
  tests+=",$t.generator.direct.object.JavaAccessorNameCollisionTest"
  tests+=",$t.generator.spring.ValidationConformanceTest,$t.generator.GeneratorRegistryConformanceTest"
  tests+=",$t.generator.spring.NoMagicPhysicalNamesTest,$t.generator.spring.CodegenCompileConformanceTest"
  tests+=",$t.generator.spring.IllegalRecordComponentNameTest,$t.generator.spring.SpringIllegalNameCompileRunTest"
  tests+=",$t.mojo.EjectContractTest"
  ( cd server/java \
      && conf_metric java conformance mvn -pl metadata,render,codegen-base,codegen-spring,maven-plugin -am test -q \
           -Dsurefire.failIfNoSpecifiedTests=false -Dtest="$tests" )
}
gate_conf_python() {
  # FULL suite, not cherry-picked paths. Until 2026-07-19 this ran only
  # tests/conformance, tests/render and two named codegen files — ~1400 tests
  # (tests/codegen/*, tests/integration/, tests/unit/, …) ran in NO lane, not even
  # nightly, so a red test could sit on `main` under a green `python` lane. Measured
  # cost of the full suite is ~5 min, which buys the port a real gate.
  #
  # --extra integration is REQUIRED: tests/integration/*.py import fastapi/pg8000/
  # httpx at module top-level, which live in [project.optional-dependencies]
  # integration — NOT the default [dependency-groups] dev that `uv run` installs.
  # Without it a fresh-venv `uv run pytest tests/` fails collection with
  # ModuleNotFoundError on 9 modules (it only passed locally where the venv had
  # been synced with the extra by a prior run). This matches every other
  # tests/integration invocation in the repo (scripts/integration-test.sh,
  # docs/CONFORMANCE.md).
  #
  # EXCEPT tests/integration when this invocation will really run `integration-tests (python)`,
  # which is that directory: running it here too ran its ~380 Postgres and MySQL scenarios
  # twice per full run. Under --no-integration (conformance.yml), or with docker down (that
  # step is then only a SKIP), it stays in, because half of it needs no docker (the
  # generated-lane and normalization tests) and this is then the only step that runs it.
  #
  # -n: pytest-xdist. The suite is ~4,000 independent tests, many of which shell out to a
  # formatter or compile generated code, so it is wall-clock bound, not CPU bound; serial it
  # was the longest step in the full run. MO_CI_PY_WORKERS sets the worker count.
  local skip_integ="--ignore=tests/integration"
  if [ "$NO_INTEG" -eq 1 ] || ! docker info >/dev/null 2>&1; then skip_integ=""; fi
  ( cd server/python && conf_metric python pytest uv run --extra integration pytest tests/ $skip_integ -q -n "${MO_CI_PY_WORKERS:-8}" )
}
# A compile cache for the Rust lane, when sccache is installed. Every checkout builds into its
# own target/, so a new one compiled every dependency again. sccache keeps compiled crates in
# one folder for all of them, keyed by the content of the sources and the compiler's
# arguments, so a changed file is always compiled. It is optional: without it, or when its
# server does not start, the lane compiles as before (--strict-toolchains included).
#
# Each run has a server of its own, on a socket in $CI_TMP; only the folder is shared. A
# server shared between runs would compile one run's crates under the CPU limits and
# environment of whichever run started it, and would take the others down with it. sccache
# writes an entry to a temporary file and renames it, so two servers can use one folder. The
# server stops with the lane (rust_cache_stop), or after ten idle minutes when the run is killed;
# a compile that cannot reach it runs without it (SCCACHE_IGNORE_SERVER_IO_ERROR).
#
# SCCACHE_BASEDIRS drops this checkout's path from the keys. A crate that compiles its
# checkout's path INTO itself must not be shared that way, or it would name another checkout:
# every variable read with `env!` that holds such a path is listed in
# SCCACHE_BASEDIRS_VERBATIM_ENV_DEPS, and a new one belongs there too
# (METAOBJECTS_ENGINE_CRATE_DIRS is server/rust/metaobjects-codegen/build.rs's). sccache reads
# that list from 0.20.0, so an older one keeps whole paths and shares less.
rust_cache_start() {
  if ! have sccache; then
    echo "  Rust compile cache: off (sccache is not installed; it is optional)"; return 0
  fi
  local version; version="$(sccache --version 2>/dev/null)"; version="${version##* }"
  export SCCACHE_DIR="${XDG_CACHE_HOME:-$HOME/.cache}/metaobjects-ci/sccache"
  export SCCACHE_CACHE_SIZE=10G SCCACHE_IDLE_TIMEOUT=600 SCCACHE_IGNORE_SERVER_IO_ERROR=1
  export SCCACHE_SERVER_UDS="$CI_TMP/sccache.sock"
  case "$version" in
    0.[0-9].*|0.1[0-9].*) unset SCCACHE_BASEDIRS ;;
    *) SCCACHE_BASEDIRS="$(cd "$ROOT" && pwd -P)"; export SCCACHE_BASEDIRS
       export SCCACHE_BASEDIRS_VERBATIM_ENV_DEPS=CARGO_MANIFEST_DIR,CARGO_MANIFEST_PATH,CARGO_BIN_EXE_cargo-meta,METAOBJECTS_ENGINE_CRATE_DIRS ;;
  esac
  if ! sccache --start-server </dev/null >/dev/null 2>&1; then
    echo "  Rust compile cache: off (the sccache server did not start)"; return 0
  fi
  # sccache cannot cache an incremental compile.
  export RUSTC_WRAPPER=sccache CARGO_INCREMENTAL=0
  echo "  Rust compile cache: on (sccache $version, at most $SCCACHE_CACHE_SIZE in $SCCACHE_DIR)"
}
rust_cache_stop() { # rust_cache_stop [report] — also called by ci_cleanup, for an interrupted lane
  [ -S "$CI_TMP/sccache.sock" ] || return 0
  if [ "${1:-}" = report ]; then
    SCCACHE_SERVER_UDS="$CI_TMP/sccache.sock" sccache --show-stats 2>/dev/null
  fi
  SCCACHE_SERVER_UDS="$CI_TMP/sccache.sock" sccache --stop-server >/dev/null 2>&1
  return 0
}
# The Rust port (ADR-0065). The whole workspace suite, not a cherry-pick: the
# registry-conformance and metamodel corpora, the unit tests, and the codegen tests (which run
# `cargo check` on generated crates), a few seconds once built. --locked
# so a stale Cargo.lock fails here instead of being rewritten. The build goes to the
# workspace's own target/ (gitignored); never a CARGO_TARGET_DIR shared between checkouts.
gate_conf_rust() {
  ( rust_cache_start
    rust_lane; rc=$?
    rust_cache_stop report
    exit "$rc" )
}
rust_lane() {
  ( cd server/rust \
      && cargo fmt --all --check \
      && cargo clippy --locked --all-targets -q -- -D warnings \
      && conf_metric rust cargo-test cargo test --locked -q -- --nocapture \
      && gate_rust_load_bench \
      && gate_rust_gen_bench \
      && gate_rust_publish_dry_run ) \
    && gate_rust_example
}
# The worked service example (examples/rust-service/): its committed generated crates must be
# what `cargo meta gen` writes now (a forced verify, which renders), and its app's HTTP test runs
# over them. Built into server/rust/target/, this checkout's own.
gate_rust_example() {
  ( cd server/rust \
      && cargo run --locked -q -p metaobjects-cli --bin cargo-meta -- meta verify --full --project ../../examples/rust-service ) \
    && CARGO_TARGET_DIR="$PWD/server/rust/target/examples" \
      cargo test --locked -q --manifest-path examples/rust-service/Cargo.toml
}
# The crates are publishable (ADR-0065 Amendment 3), so a change that would make `cargo publish`
# refuse them fails here, not on the day somebody publishes: package all four, build each
# from its packaged copy, and stop short of uploading. --allow-dirty because this checks the
# packaging, not the working tree; nothing is uploaded, ever, by this gate. Our own crates are
# unpacked into this checkout's target/ and stale builds of them are cleared first: cargo reuses
# both for the same version and would verify against old source, and a shared unpacked copy would
# let two checkouts break each other (scripts/rust-publish-dry-run.sh says how).
gate_rust_publish_dry_run() {
  "$ROOT/scripts/rust-publish-dry-run.sh" "$PWD"
}
# Load time per phase and per validation pass on the 20x fitness model. Record only:
# it prints a table and never fails on a number, so a slowdown is read in the log and
# named by the feature that caused it. No --baseline here: baselines/load-20x.json was
# recorded on one host, and a CI delta against it would measure the machine, not the
# change. Deltas are a same-machine workflow — record your own baseline before a
# feature lands and compare after it, from server/rust:
#   cargo run --release --locked --example load_bench -- 20 15 --write-baseline <file>
#   cargo run --release --locked --example load_bench -- 20 15 --baseline <file>
gate_rust_load_bench() {
  cargo run --release --locked -q --example load_bench -- 20 15
}
# Generation time per stage (load, plan, skip, render, write) on the 20x fitness project,
# with every shipped generator: a first run, an unchanged run (which skips), a one-file
# change and a forced run. Record only, like load_bench; it writes its project under
# $DEV_SCRATCH and removes it.
gate_rust_gen_bench() {
  cargo run --release --locked -q -p metaobjects-codegen --example gen_bench -- 20 9
}
gate_conf_kotlin() {
  # A reactor build, like gate_conf_java: nothing installed, every name fully qualified.
  local k=com.metaobjects.generator.kotlin
  ( cd server/java \
      && conf_metric kotlin conformance mvn -pl codegen-kotlin -am test -q -Dsurefire.failIfNoSpecifiedTests=false \
           -Dtest="$k.ObjectModelConformanceTest,$k.OutputPromptConformanceTest,$k.ValidationConformanceTest,$k.GeneratorRegistryConformanceTest,$k.RegistryManifestConformanceTest,$k.NoMagicPhysicalNamesTest,$k.CodegenCompileConformanceTest,$k.EjectContractTest,$k.writer.KotlinWriterConformanceTest,$k.writer.layout.KotlinLayoutRatchetTest" )
}

# ── conformance.yml — full reactor + drift/mutation gates ─────────────────────
# JaCoCo is skipped here: its coverage gate is haltOnFailure=false (pom.xml), so it
# never fails the build — it is pure instrumentation overhead for a pass/fail CI
# signal. `clean` stays: a local checkout persists, so a stale target/ can otherwise
# leak between runs.
# MO_CI_JACOCO=1 keeps it ON — conformance.yml's hosted nightly, whose header says why.
gate_java_reactor() { # gate_java_reactor [<surefire argument that selects a part>]
  local jacoco="-Djacoco.skip=true"
  [ "${MO_CI_JACOCO:-0}" = "1" ] && jacoco=""
  # Maven's own JVM options do not reach the test JVMs surefire forks. With JaCoCo on, argLine is its own.
  ( cd server/java && mvn -q clean verify $jacoco ${jacoco:+${CPU_JVM:+-DargLine=-XX:ActiveProcessorCount=$CPU_JVM}} "$@" )
}
# The full run's JVM integration modules live outside the reactor, so they — alone — need
# the tree installed. This installs it without tests into THIS run's private repository
# (MAVEN_ARGS, above), never a shared one, and only the java lane runs it: the two JVM
# integration lanes read it side by side, and installing there too would race them over
# the same jars. No `clean`: it reuses the reactor step's compiled classes.
gate_java_install() { ( cd server/java && mvn -q -DskipTests -Djacoco.skip=true install ); }
# The shaded `cli` jar of codegen-spring, booted with `java -jar` (and by Ant when it is on
# PATH): the reactor's `verify` packaged it, so nothing is built here.
gate_java_cli_smoke() { scripts/java-cli-smoke.sh --no-build; }
# ── The mutation (completeness) gate: two scopes over ONE file list ───────────
# Stryker mutates the files listed in `mutate` in server/typescript/packages/metadata/
# stryker.conf.mjs — the ONLY copy of that list; both scopes read it from there.
#
#   FULL (gate_completeness): every listed file. ~10–45 min of CPU on a contended host.
#     Runs in the flagless full run's `mutation` lane, in `--only mutation` (release prep
#     and on demand), and wherever MO_CI_MUTATION_SCOPE=full is set — conformance.yml does,
#     so its tag (`v*`, the release gate), nightly and dispatch runs mutate everything.
#   DIFF (gate_completeness_diff): only the listed files this change touches. This is
#     the step in ts-fast / --quick / --only ts. It used to run the full pass on every gate round, which
#     was most of that step's wall time and most of the machine's load.
#
# "Touches" = differs between the merge base with the base branch and the working tree.
# The base is MO_CI_MUTATION_BASE when set, else origin/$GITHUB_BASE_REF on a GitHub PR,
# else whichever of origin/main and origin/release/* HEAD is fewest commits ahead of (a
# branch cut from release/1.2 diffs against release/1.2, not main). When no base resolves
# (a shallow checkout, no remote refs) the step says so and runs the FULL pass — it never
# guesses a smaller scope. The one exception is not a guess: the no-mistakes gate's
# base-comparison copy (is_base_comparison_copy) holds the base commit itself, so there is no
# change to mutate and the step SKIPs. MO_CI_MUTATION_SCOPE=full still mutates everything
# there. A change to stryker.conf.mjs itself also runs the full pass.
# When none of the listed files changed it prints a SKIP banner naming the base and the
# reason, and passes: there is nothing new to mutate, and the full lane still covers the
# whole list. Thresholds and concurrency come from stryker.conf.mjs unchanged.
#
# Why --mutate on the diff rather than Stryker's incremental mode: incremental keeps a
# results file between runs, and a cache shared across branches and worktrees can report
# a mutant killed by tests another branch has. The diff scope keeps no state at all.
#
# Sandboxes: scripts/run-stryker.sh (the package's conformance:mutation script) picks the
# directory and removes it when the run ends.
MUTATION_PKG="server/typescript/packages/metadata"
stryker_run() { # stryker_run [stryker args...] — in the metadata package
  ( cd "$MUTATION_PKG" && bun run conformance:mutation ${CPU_STRYKER:+--concurrency "$CPU_STRYKER"} "$@" )
}
gate_completeness() { bun_install || return 1; stryker_run; }
# The base-ref rule is shared with --affected and lives in ci-select-lanes.sh (default_base).
MO_SELECT_LIB=1 source "$ROOT/scripts/ci-select-lanes.sh"
mutation_base() { default_base; }
# is_base_comparison_copy — is this the copy in which the no-mistakes gate reruns a failed test
# command on the base commit, to see whether the failure was there before the change?
# The gate sets no variable for it, so this recognises the copy by how it is made, and needs
# EVERY fact below; anything else is an ordinary checkout with an unresolved base (FULL):
#   - the checkout is <tmp>/no-mistakes-test-base-<n>/base
#   - origin is a local path to one of the gate's worktrees (.../.no-mistakes/worktrees/<repo>/<run>)
#   - it has neither origin/main nor any origin/release/*, and is not shallow
#   - HEAD is detached, and is contained in an origin ref (the branch under validation)
#   - no tracked file is modified
is_base_comparison_copy() {
  local top origin
  top="$(git rev-parse --show-toplevel 2>/dev/null)" || return 1
  [[ "$top" =~ /no-mistakes-test-base-[0-9]+/base$ ]] || return 1
  origin="$(git config --get remote.origin.url)" || return 1
  [[ "$origin" =~ ^/(.*/)?\.no-mistakes/worktrees/[^/]+/[^/]+/?$ ]] || return 1
  [ -z "$(git for-each-ref refs/remotes/origin/main refs/remotes/origin/release)" ] || return 1
  [ "$(git rev-parse --is-shallow-repository)" = "false" ] || return 1
  ! git symbolic-ref -q HEAD >/dev/null || return 1
  [ -n "$(git for-each-ref --contains HEAD refs/remotes/origin)" ] || return 1
  git diff --quiet HEAD --
}
gate_completeness_diff() {
  if [ "${MO_CI_MUTATION_SCOPE:-diff}" = "full" ]; then
    echo "  mutation scope: FULL (MO_CI_MUTATION_SCOPE=full)"; gate_completeness; return
  fi
  local base mb files changed
  base="$(mutation_base)"
  if [ -z "$base" ] && is_base_comparison_copy; then
    echo ""
    echo "  ⊘ SKIP mutation: this is the no-mistakes base-comparison copy: HEAD ($(git rev-parse --short=12 HEAD)) is the base itself, so there are no changed files to mutate."
    echo "    The full pass runs in the flagless run's mutation lane, in --only mutation, and in conformance.yml."
    return 0
  fi
  if [ -z "$base" ] || ! mb="$(git merge-base HEAD "$base" 2>/dev/null)"; then
    echo "  mutation scope: FULL — no merge base with '${base:-origin/main or origin/release/*}' resolves here (shallow checkout or no remote refs), so the changed files cannot be computed"
    gate_completeness; return
  fi
  files="$(cd "$MUTATION_PKG" && bun -e 'const c = (await import("./stryker.conf.mjs")).default; console.log(c.mutate.join("\n"))')" || {
    echo "  ✖ could not read the mutate list from $MUTATION_PKG/stryker.conf.mjs" >&2; return 1; }
  if ! git diff --quiet "$mb" -- "$MUTATION_PKG/stryker.conf.mjs"; then
    echo "  mutation scope: FULL — stryker.conf.mjs changed since $base (merge base ${mb:0:12})"
    gate_completeness; return
  fi
  # shellcheck disable=SC2086 # the mutate entries are plain paths, one per line
  changed="$(cd "$MUTATION_PKG" && git diff --name-only --relative "$mb" -- $files)"
  if [ -z "$changed" ]; then
    echo ""
    echo "  ⊘ SKIP mutation: none of the $(echo "$files" | wc -l | tr -d ' ') files in stryker.conf.mjs 'mutate' changed since $base (merge base ${mb:0:12})."
    echo "    The full pass runs in the flagless run's mutation lane, in --only mutation, and in conformance.yml."
    return 0
  fi
  echo "  mutation scope: changed files only, vs $base (merge base ${mb:0:12}):"
  echo "$changed" | sed 's/^/    /'
  stryker_run --mutate "$(echo "$changed" | paste -sd, -)"
}
gate_doc_template_drift() {
  local copies=(
    server/typescript/packages/codegen-ts/templates
    server/typescript/packages/codegen-ts/src/render-engine/embedded-templates.generated.ts
    server/python/src/metaobjects/render/bundled_templates
    server/csharp/MetaObjects.Codegen/Templates/requirements
    server/csharp/MetaObjects.Codegen/Templates/agent
    server/csharp/MetaObjects.Codegen/Templates/metamodel
    server/java/codegen-base/src/main/resources/metaobjects/templates/requirements
    server/java/codegen-base/src/main/resources/metaobjects/templates/agent
    server/java/codegen-base/src/main/resources/metaobjects/templates/metamodel
    server/rust/metaobjects-codegen/templates/requirements
    server/rust/metaobjects-codegen/templates/agent
    server/rust/metaobjects-codegen/templates/metamodel
  )
  bash scripts/sync-doc-templates.sh || return 1
  git diff --exit-code -- "${copies[@]}" || return 1
  # `git diff` cannot see a copy the sync wrote that was never committed (a new template).
  local untracked
  untracked=$(git ls-files --others --exclude-standard -- "${copies[@]}")
  if [ -n "$untracked" ]; then
    echo "  untracked template copies (commit them):"; echo "$untracked" | sed 's/^/    /'
    return 1
  fi
}
# The Python wheel's and the Rust crate's copies of the shipped agent files must equal the
# repo-root tree (scripts/sync-agent-context-shipped.sh refreshes them).
gate_agent_context_copy_drift() {
  local copy rc=0
  # Keep this list in step with the dests in scripts/sync-agent-context-shipped.sh.
  for copy in \
    server/python/src/metaobjects/agent_context/shipped \
    server/rust/metaobjects-cli/agent-context-shipped; do
    diff -r -x README.md agent-context-shipped "$copy" || { echo "  stale copy: $copy (run scripts/sync-agent-context-shipped.sh)"; rc=1; }
  done
  return $rc
}
# The explorer app (explorer-app/) must be what its TypeScript sources build, and every port's
# copy must equal it (scripts/sync-explorer-app.sh refreshes the copies).
gate_explorer_app_drift() {
  bun server/typescript/packages/docs-site/scripts/build-app.ts --check || return 1
  local copy rc=0
  # Keep this list in step with the dests in scripts/sync-explorer-app.sh.
  for copy in \
    server/typescript/packages/docs-site/app \
    server/python/src/metaobjects/documentation/explorer_app \
    server/java/codegen-base/src/main/resources/metaobjects/explorer-app \
    server/csharp/MetaObjects.Codegen/ExplorerApp \
    server/rust/metaobjects-codegen/explorer-app; do
    diff -r -x README.md explorer-app "$copy" || { echo "  stale copy: $copy (run scripts/sync-explorer-app.sh)"; rc=1; }
  done
  return $rc
}
gate_embedded_library_drift() {
  bun run scripts/generate-embedded-library.ts \
    && git diff --exit-code -- server/typescript/packages/metadata/src/library/embedded-library.generated.ts
}

# ── integration-tests.yml (docker) ────────────────────────────────────────────
gate_integration() { scripts/integration-test.sh all; }
gate_integration_port() { scripts/integration-test.sh "$1"; }

# The cube-model live check (FR-044 Plan 4): the generator's output loaded into a real Cube
# (cubejs/cube, pinned) over a throwaway Postgres holding the persistence-conformance schema,
# each served report's Cube query compared with its SQL view, then every Postgres case of the
# mapping corpus compiled in the same Cube. It owns its containers and a private network, binds
# only an ephemeral 127.0.0.1 port, and never uses the Postgres sidecar below. Its own lane
# because the image is about 1 GB: `--only cube`, and the full run's `cube` lane.
gate_cube() { scripts/integration-test.sh cube; }

# Docker down is a SKIP with a banner, never a quiet pass; --strict-toolchains makes it a FAIL.
run_cube_lane() {
  if docker info >/dev/null 2>&1; then
    step_if bun "cube-model live check (Cube + Postgres)" gate_cube
    return
  fi
  echo "" >&2
  echo "  ════════════════════════════════════════════════════════════════════════" >&2
  echo "  CUBE LIVE CHECK NOT RUN: docker is DOWN. Nothing was checked against a" >&2
  echo "  real Cube. Start docker and run: scripts/ci-local.sh --only cube" >&2
  echo "  ════════════════════════════════════════════════════════════════════════" >&2
  if [ "$STRICT" -eq 1 ]; then
    record FAIL 0 "cube-model live check (docker down, strict)"
  else
    record SKIP 0 "cube-model live check (docker down)"
  fi
}

# The estate check: generated deployments handed to the tool that runs them, on the cube lane's
# terms. Without docker or its compose plugin it is a SKIP with a banner, and a FAIL under
# --strict-toolchains. It owns its containers and never uses the Postgres sidecar below.
run_estate_lane() {
  if docker info >/dev/null 2>&1 && docker compose version >/dev/null 2>&1; then
    step_if bun "estate check (generated test stacks)" scripts/estate-check.sh
    return
  fi
  echo "" >&2
  echo "  ════════════════════════════════════════════════════════════════════════" >&2
  echo "  ESTATE CHECK NOT RUN: docker is DOWN, or has no compose plugin. No generated" >&2
  echo "  deployment was started. Start docker and run: scripts/ci-local.sh --only estate" >&2
  echo "  ════════════════════════════════════════════════════════════════════════" >&2
  if [ "$STRICT" -eq 1 ]; then
    record FAIL 0 "estate check (docker down, strict)"
  else
    record SKIP 0 "estate check (docker down)"
  fi
}

# The Postgres SIDECAR every integration lane shares.
#
# This is the single biggest wall-clock lever in the repo and it used to exist ONLY in
# CI. `local-ci.yml` supplies METAOBJECTS_TEST_PG_URL from its `services:` block, so a
# hand-run of THIS script silently took the slow path: every scenario in every port booted
# its own Testcontainers Postgres (the java+kotlin lanes alone boot ~30-40 serially). The
# gap is not small — measured on one cross-port change, python integration took 6m54s
# locally against 34s in CI, and `--only java` took 28 minutes against 46s + 3m for the two
# CI lanes. Nothing warned that the slow path had been taken; the run just looked slow.
#
# So: if the variable is already set (CI, or a deliberate override) this does nothing at
# all. Otherwise it starts a container named below and exports the same URL shape CI uses.
#
# Three details are load-bearing, all learned the hard way:
#   * the host port is DYNAMIC (`-p 127.0.0.1::5432`, read back with `docker port`), never
#     5432:5432 — this box already runs several Postgres containers and a fixed port collides;
#   * readiness is POLLED before the URL is exported. The original shared-sidecar mode had
#     no readiness gate and that was the dominant flake: the first connect to a
#     transiently-slow sidecar hung to the test timeout.
#
#   * the container is PER RUN, never kept for the next one. Several checkouts of this
#     repository run on one machine at once, and a shared name made them reuse one database:
#     the migrate-ts and runtime-ts suites create fixed table names in it, so two runs could
#     drop each other's tables mid-test. Keeping one per checkout instead saved ~3s a run,
#     and its name came from the checkout's path, so deleting the checkout left it running
#     for good. A gate run gets a fresh worktree every time, which made that the common case.
#
# A killed run cannot clean up after itself: SIGKILL, the kernel OOM killer and earlyoom all
# skip the EXIT trap. So the sidecar is put under Ryuk, the reaper the Testcontainers libraries
# use (start_ci_reaper below), which removes it from outside this process. Ryuk removes only
# what carries this run's own session label, so it cannot touch another run's container.
#
# Opt out with MO_CI_NO_PG_SIDECAR=1 to get the old per-scenario-container behaviour.
MO_CI_RUN_ID="${CI_TMP##*.}"
MO_PG_SIDECAR_NAME="${MO_PG_SIDECAR_NAME:-metaobjects-ci-sidecar-$MO_CI_RUN_ID}"
MO_CI_RYUK_IMAGE="testcontainers/ryuk:0.14.0"
MO_CI_SESSION_LABEL="org.testcontainers.session-id=metaobjects-ci-$MO_CI_RUN_ID"
MO_CI_PG_URL=""       # set by start_pg_sidecar; exported only by use_pg_sidecar
CI_SIDECAR_STARTED=0  # 1 once this run started the sidecar, so it is this run's to remove
CI_REAPER_PID=""      # the background shell that holds this run's Ryuk connection

# docker_host_port <container> <container-port> — the host port Docker published for it.
docker_host_port() { docker port "$1" "$2" 2>/dev/null | head -1 | sed 's/.*://'; }

# start_ci_reaper — start Ryuk and hold its connection for as long as this script lives.
#
# Ryuk prunes a session ten seconds after its connection closes. The bash client differs from
# the libraries in one way: the socket lives in a small background shell rather than here,
# because bash cannot mark a descriptor close-on-exec. Every test JVM, and every build server
# it leaves running, would inherit it, and the connection would outlive the run. The holder
# polls this script's pid and exits when it is gone, however it went. A Ryuk that will not answer
# costs about 15 seconds each time a lane asks for the sidecar, then the fall-back applies.
start_ci_reaper() {
  [ -n "$CI_REAPER_PID" ] && return 0

  local name="metaobjects-ci-ryuk-$MO_CI_RUN_ID"
  connect_ci_reaper "$name" && return 0
  docker rm -f "$name" >/dev/null 2>&1
  return 1
}

connect_ci_reaper() {
  local name="$1" port i
  docker run -d --rm --name "$name" \
      -v /var/run/docker.sock:/var/run/docker.sock \
      -p 127.0.0.1::8080 "$MO_CI_RYUK_IMAGE" >/dev/null 2>&1 || return 1
  port="$(docker_host_port "$name" 8080/tcp)"
  [ -n "$port" ] || return 1

  (
    i=0 ack=""
    while [ "$i" -lt 75 ]; do
      if { exec 9<>"/dev/tcp/127.0.0.1/$port"; } 2>/dev/null; then
        printf 'label=%s\n' "$MO_CI_SESSION_LABEL" >&9
        IFS= read -r -t 5 ack <&9 || ack=""
        [ "$ack" = "ACK" ] && break
        exec 9>&-
      fi
      i=$((i + 1)); sleep 0.2
    done
    [ "$ack" = "ACK" ] || exit 1
    : > "$CI_TMP/reaper.ready"
    while kill -0 $$ 2>/dev/null; do sleep 2; done
  ) </dev/null >/dev/null 2>&1 &
  CI_REAPER_PID=$!

  i=0
  while [ "$i" -lt 100 ]; do
    [ -e "$CI_TMP/reaper.ready" ] && return 0
    kill -0 "$CI_REAPER_PID" 2>/dev/null || break
    i=$((i + 1)); sleep 0.2
  done
  kill "$CI_REAPER_PID" 2>/dev/null
  CI_REAPER_PID=""
  return 1
}

# stop_pg_sidecar — remove what this run started. Letting go of Ryuk ends it too.
stop_pg_sidecar() {
  [ "$CI_SIDECAR_STARTED" -eq 1 ] && docker rm -f -v "$MO_PG_SIDECAR_NAME" >/dev/null 2>&1
  [ -n "$CI_REAPER_PID" ] && kill "$CI_REAPER_PID" 2>/dev/null
  return 0
}

# ensure_pg_sidecar — start the sidecar, if this run has none yet, and export its URL into THIS shell.
ensure_pg_sidecar() {
  [ -n "${METAOBJECTS_TEST_PG_URL:-}" ] && return 0   # CI, or an explicit override
  start_pg_sidecar && use_pg_sidecar
}

# start_pg_sidecar — start the sidecar and record its URL in MO_CI_PG_URL, exporting
# nothing. The full run calls it once before its lanes fork and lets each lane that runs an
# integration suite export the URL for itself, so a lane with no database (ts unit suites)
# never sees one: runtime-ts's suite runs its real-PG files whenever the URL is set, against
# the same fixed table names the ts-integration lane is using at that moment.
start_pg_sidecar() {
  [ "${MO_CI_NO_PG_SIDECAR:-0}" = "1" ] && return 0

  local name="$MO_PG_SIDECAR_NAME" port
  if [ -z "$(docker ps -q -f "name=^${name}$" 2>/dev/null)" ]; then
    if ! start_ci_reaper; then
      echo "  ⚠ could not start Ryuk ($MO_CI_RYUK_IMAGE) — falling back to per-scenario" >&2
      echo "    containers (slow). Integration results are unaffected." >&2
      return 0
    fi
    # Clear a stopped leftover of an MO_PG_SIDECAR_NAME override, then start fresh.
    docker rm -f -v "$name" >/dev/null 2>&1 || true
    # The data directory (the image's VOLUME) is a size-capped tmpfs and durability is off:
    # a throwaway database never touches the drives, and leaves no anonymous volume behind.
    if ! docker run -d --name "$name" --label "$MO_CI_SESSION_LABEL" \
        --tmpfs /var/lib/postgresql/data:rw,size=2g \
        -e POSTGRES_USER=metaobjects -e POSTGRES_PASSWORD=metaobjects \
        -e POSTGRES_DB=metaobjects_test \
        -p 127.0.0.1::5432 postgres:16 \
        -c fsync=off -c synchronous_commit=off -c full_page_writes=off >/dev/null 2>&1; then
      echo "  ⚠ could not start the Postgres sidecar — falling back to per-scenario" >&2
      echo "    containers (slow). Integration results are unaffected." >&2
      return 0
    fi
    CI_SIDECAR_STARTED=1
    echo "  ▸ started Postgres sidecar '$name'"
  else
    echo "  ▸ using Postgres sidecar '$name'"
  fi

  port="$(docker_host_port "$name" 5432/tcp)"
  if [ -z "$port" ]; then
    echo "  ⚠ sidecar has no published port — falling back to per-scenario containers." >&2
    return 0
  fi

  # Poll for real readiness. Postgres reports ready once during init and then restarts,
  # so pg_isready alone can pass against a server about to bounce — require it twice.
  local i=0 ok=0
  while [ "$i" -lt 60 ]; do
    if docker exec "$name" pg_isready -U metaobjects -d metaobjects_test >/dev/null 2>&1; then
      ok=$((ok + 1)); [ "$ok" -ge 2 ] && break
    else
      ok=0
    fi
    i=$((i + 1)); sleep 1
  done
  if [ "$ok" -lt 2 ]; then
    echo "  ⚠ sidecar did not become ready in 60s — falling back to per-scenario" >&2
    echo "    containers (slow). Integration results are unaffected." >&2
    return 0
  fi

  # Same URL shape local-ci.yml exports. MIGRATE_TS_PG_URL points at the same database,
  # exactly as the ts-slow job does, so migrate-ts's real-Postgres suites run locally
  # instead of self-skipping.
  #
  # The two *_EXPECT sentinels are armed by use_pg_sidecar and nowhere else — only once a
  # database is proven up here and its URL recorded. Every fallback above returns before this,
  # so a box with no docker, no published port or a sidecar that never became ready still
  # self-skips as it always did rather than failing for want of a database it was never
  # going to have. Armed, they turn "the URL stopped being set" from a silent 26-test skip
  # reported as ✓ into a loud failure. Hosted CI sets both from its `services:` block; the
  # local run had neither, which is why a local ✓ and a hosted ✖ could disagree about the
  # only real-engine gate on migration correctness.
  MO_CI_PG_URL="postgres://metaobjects:metaobjects@127.0.0.1:${port}/metaobjects_test"
  echo "    METAOBJECTS_TEST_PG_URL -> 127.0.0.1:${port}"
}

# use_pg_sidecar — export the URL start_pg_sidecar recorded (nothing when it fell back).
use_pg_sidecar() {
  [ -n "$MO_CI_PG_URL" ] || return 0
  export METAOBJECTS_TEST_PG_URL="$MO_CI_PG_URL"
  export MIGRATE_TS_PG_URL="$METAOBJECTS_TEST_PG_URL"
  export MIGRATE_TS_PG_EXPECT=1
  export RUNTIME_TS_PG_EXPECT=1
}

run_integration_for() { # run_integration_for "<label>" <runner...>
  local label="$1"; shift
  if docker info >/dev/null 2>&1; then
    ensure_pg_sidecar
    local r; for r in "$@"; do step "integration-tests ($r)" gate_integration_port "$r"; done
  elif [ "$STRICT" -eq 1 ]; then
    record FAIL 0 "integration-tests $label (docker down, strict)"
    echo "  ✖ docker is DOWN — integration ($label) FAILED (strict-toolchains)." >&2
  else
    record SKIP 0 "integration-tests $label (docker down)"
    echo "  ⊘ docker is DOWN — integration ($label) skipped." >&2
  fi
}


# ── Lanes: the full run's parallel scheduler ──────────────────────────────────
# The full run (no --quick, no --only) runs its steps as LANES — groups of steps that touch
# disjoint state — several at once, with each lane's output captured and printed whole when
# the lane finishes, so the log reads lane by lane rather than interleaved. Serially the full
# run took about 85 minutes; most of that was five ports' suites waiting for each other.
#
# What makes two lanes safe to overlap is what they WRITE, not what they test:
#   * the TS workspace is installed and built ONCE, before any lane starts. Every lane that
#     runs the CLI or the integration suite reads dist/, so nothing may rebuild it while they
#     run — MO_CI_WORKSPACE_BUILT tells gate_ts_unit and integration-test.sh it is built;
#   * the drift gates rewrite tracked files (then diff them), so they run before the fork too;
#   * every `mvn install` and every `dotnet build` of the working tree has ONE owner: the java
#     lane installs the reactor into this run's private Maven repository, the two JVM
#     integration lanes only read those jars (MO_CI_JAVA_INSTALLED skips their own
#     install), and the showcase lane — which builds
#     both trees again — waits for the java and csharp lanes;
#   * databases: every integration helper creates a uniquely named database per scenario on
#     the sidecar, or starts its own container on a random host port. Only the lanes that run
#     an integration suite are given the sidecar's URL (use_pg_sidecar).
#
# MO_CI_JOBS caps how many lanes run at once (default 3), and the lanes running together split
# the run's CPU limit (cpu_lane_share, MO_CI_CPUS); MO_CI_JOBS=1 runs them one after
# another, in the order they are declared.
LANE_NAMES=(); LANE_AFTER=(); LANE_FNS=(); LANE_PID=()
lane() { LANE_NAMES+=("$1"); LANE_AFTER+=("$2"); LANE_FNS+=("$3"); }  # lane <name> <after,...> <fn>

lane_report() { # lane_report <name> — print a finished lane's log as one block
  local name="$1" secs mark
  secs="$(cat "$CI_TMP/lane-$name.secs" 2>/dev/null)"
  mark="✓"
  if [ -z "$secs" ]; then
    record FAIL 0 "lane $name exited before it finished"; secs=0; mark="✖"
  fi
  grep -q '^FAIL' "$CI_TMP/lane-$name.tsv" 2>/dev/null && mark="✖"
  echo ""
  echo "╔═════════════ lane: $name ═════════════"
  cat "$CI_TMP/lane-$name.log"
  echo "╚═════════════ lane: $name — $mark $(fmt_dur "$secs") ═════════════"
  : > "$CI_TMP/lane-$name.done"
}

lane_start() { # lane_start <index> <cores, or 0 for no limit>
  local name="${LANE_NAMES[$1]}" fn="${LANE_FNS[$1]}"
  (
    trap - EXIT INT TERM
    CI_RESULTS="$CI_TMP/lane-$name.tsv"; : > "$CI_RESULTS"
    t0=$SECONDS
    [ "$2" -eq 0 ] || cpu_apply_share "$2"
    "$fn"
    echo $((SECONDS - t0)) > "$CI_TMP/lane-$name.secs"
  ) > "$CI_TMP/lane-$name.log" 2>&1 < /dev/null &
  LANE_PID[$1]=$!
}

# mem_available_mb — MemAvailable in MiB, or nothing when it cannot be read (not Linux).
mem_available_mb() { awk '/^MemAvailable:/ { print int($2 / 1024); exit }' /proc/meminfo 2>/dev/null; }

# lane_has_memory <running> <recent> — true when another lane may start now. A lane started in
# the last LANE_WARMUP_S seconds has not grown into its memory yet, so each of those <recent>
# lanes holds one more MO_CI_LANE_MIN_FREE_MB in reserve; otherwise every lane would pass the
# check in the same second. The first lane always may start, so a machine that never has the
# headroom still runs every lane, one at a time.
LANE_WARMUP_S=30
lane_has_memory() {
  local avail
  [ "$1" -eq 0 ] && return 0
  [ "$MO_CI_LANE_MIN_FREE_MB" -eq 0 ] && return 0
  avail="$(mem_available_mb)"
  [ -z "$avail" ] && return 0
  [ "$avail" -ge $((MO_CI_LANE_MIN_FREE_MB * ($2 + 1))) ]
}

run_lanes() {
  local max="$MO_CI_JOBS" n=${#LANE_NAMES[@]} i d ready running=0 left held=0 now recent t
  local free="$CPU_BUDGET" share waiting
  local -a st=() started_at=() cores=()
  left=$n
  for ((i = 0; i < n; i++)); do st[i]=wait; done
  while [ "$left" -gt 0 ]; do
    for ((i = 0; i < n; i++)); do
      [ "${st[i]}" = run ] || continue
      kill -0 "${LANE_PID[i]}" 2>/dev/null && continue
      wait "${LANE_PID[i]}" 2>/dev/null
      st[i]=done; running=$((running - 1)); left=$((left - 1)); free=$((free + cores[i]))
      lane_report "${LANE_NAMES[i]}"
    done
    for ((i = 0; i < n; i++)); do
      [ "${st[i]}" = wait ] && [ "$running" -lt "$max" ] || continue
      ready=1
      for d in ${LANE_AFTER[i]//,/ }; do [ -e "$CI_TMP/lane-$d.done" ] || ready=0; done
      [ "$ready" -eq 1 ] || continue
      now="$(date +%s)"; recent=0
      for t in "${started_at[@]:-}"; do [ -n "$t" ] && [ $((now - t)) -lt "$LANE_WARMUP_S" ] && recent=$((recent + 1)); done
      if ! lane_has_memory "$running" "$recent"; then
        [ "$held" -eq 1 ] || echo "  ▸ lane ${LANE_NAMES[i]} waits: less than ${MO_CI_LANE_MIN_FREE_MB} MiB of memory available"
        held=1; break
      fi
      held=0
      share=0
      if [ "$CPU_BUDGET" -gt 0 ]; then
        waiting=$((left - running))
        share="$(cpu_lane_share "$free" "$(cpu_min "$((max - running))" "$waiting")")"
      fi
      cores[i]=$share; free=$((free - share))
      lane_start "$i" "$share"; st[i]=run; running=$((running + 1)); started_at+=("$now")
      [ "$share" -eq 0 ] && share="" || share=", $share of $CPU_BUDGET cores"
      echo "  ▸ lane ${LANE_NAMES[i]} started${LANE_AFTER[i]:+ (after ${LANE_AFTER[i]})}$share"
    done
    [ "$left" -gt 0 ] && sleep 1
  done
}

kill_tree() { local c; for c in $(pgrep -P "$1" 2>/dev/null); do kill_tree "$c"; done; kill "$1" 2>/dev/null; }
ci_cleanup() {
  local p; for p in "${LANE_PID[@]:-}"; do [ -n "$p" ] && kill -0 "$p" 2>/dev/null && kill_tree "$p"; done
  rust_cache_stop
  stop_pg_sidecar
  [ -n "${CI_CLAIM:-}" ] && rm -f "$CI_CLAIM"
  rm -rf "$CI_TMP" ${CI_M2_OWNED:+"$CI_M2_OWNED"} ${CI_SCRATCH:+"$CI_SCRATCH"}
}
trap ci_cleanup EXIT
trap 'exit 130' INT TERM

# ── Step groups (the serial selections and the full run's lanes share them) ────
run_gates_offline() {
  if want_any gates leak-scan; then step "leak-scan (security)"   gate_leak_scan;             fi
  if want gates; then step    "pom-version parity"               gate_pom_versions;           fi
  if want gates; then step    "bun-version parity"               gate_bun_version;            fi
  if want gates; then step    "uv.lock version parity"           gate_uv_lock_version;        fi
  if want gates; then step    "publish-intent parity"            gate_publish_intent;         fi
  if want gates; then step    "publish-set parity"               gate_publish_set;            fi
  if want gates; then step    "changelog fragments"              gate_changelog_fragments;    fi
  if want gates; then step    "no committed pre-release version" gate_no_prerelease_versions; fi
  if want gates; then step    "script-name hook collisions"      gate_script_name_hooks;      fi
  if want gates; then step    "ci lane selection"                gate_ci_port_selection;      fi
  if want gates; then step    "extract field kinds"              gate_extract_field_kinds;    fi
  if want gates; then step    "no-magic gate wired (5 ports)"    gate_no_magic_coverage;      fi
  if want gates; then step    "test-file references resolve"     gate_test_references;        fi
  if want gates; then step_if python3 "conformance metrics recorder" gate_conformance_metrics; fi
  if want gates; then step    "metamodel-version bump"           gate_metamodel_version;      fi
  if want gates; then step    "positioning claims"               gate_positioning_claims;     fi
  if want gates; then step    "hosted assess prompt builds"      gate_assess_prompt;          fi
  if want gates; then step    "migration guides vs registry"     gate_migration_guides;       fi
  if want gates; then step    "agent-context copies"             gate_agent_context_copy_drift; fi
}
# Every gate below runs bun over workspace TypeScript, and on a FRESH CI checkout there is
# no node_modules — so a bare `@metaobjectsdev/*` specifier either fails to resolve (what
# `owned template copies current` did, red on CI and green on every warm dev box) or, worse,
# silently binds the PUBLISHED package out of bun's install cache and gates the release
# against a stale loader. Installing ONCE first ("dependencies installed", ahead of this
# group in both orders) makes that class unreachable instead of asking each new gate to
# remember a `bun_install &&` prefix; the prefixes that already exist stay, so each gate is
# still runnable on its own. Warm cost is ~6ms.
run_gates_bun() {
  if want gates; then step_if bun "peer-range bounds"            gate_peer_ranges;            fi
  if want gates; then step_if bun "owned template copies current" gate_owned_template_copies; fi
  if want gates; then step_if bun "skills share one source"      gate_agent_context_shared;   fi
  if want gates; then step_if bun "every language has an answer" gate_port_answers;          fi
  if want gates; then step_if bun "reference templates lint"     gate_reference_templates_lint; fi
  if want gates; then step_if bun "shipped doc examples load"    gate_doc_examples;           fi
  if want gates; then step_if bun "guide commands paste clean"   gate_guide_commands;         fi
  if want gates; then step_if bun "no retired \$apiPrefix"        gate_no_api_prefix;          fi
  if want gates; then step_if bun "site payload is true"         gate_site_payload;           fi
  if want gates; then step_if bun "site reference is fresh"     gate_site_reference;         fi
  if want gates; then step_if bun "release tag gate"             gate_release_tag;            fi
  if want gates; then step_if bun "export surface (ts)"          gate_export_surface_ts;      fi
  if want gates; then step_if bun "scripts/ typecheck"        gate_scripts_typecheck;      fi
  if want gates; then step_if bun "requirements ledger verifies" gate_requirements_ledger;    fi
  if want gates; then step_if bun "requirements cover vocabulary" gate_requirements_vocabulary; fi
  if want gates; then step_if bun "core vocabulary is pinned"    gate_core_vocabulary_pin;    fi
  if want gates; then step_if bun "pack boundary"                gate_pack_boundary;          fi
  if want gates; then step_if bun "pack manifests agree"         gate_pack_manifests;         fi
  if want gates; then step_if bun "metamodel scaffolder"      gate_scaffold_metamodel;     fi
  if want gates; then step_if bun "requirement harness"       gate_requirement_harness;    fi
  if want gates; then step_if bun "fixture-lint"                 gate_fixture_lint;           fi
  if want gates; then step_if bun "explorer app copies"          gate_explorer_app_drift;     fi
}
run_drift_gates() {
  if want gates; then step_if bun "doc-template drift"           gate_doc_template_drift;     fi
  if want gates; then step_if bun "embedded-library drift"       gate_embedded_library_drift; fi
}

# The showcase needs all three toolchains at once, which no single --only lane has: full run only.
run_showcase() {
  if have mvn && have dotnet && have uv; then
    step "showcase current in all ports" gate_showcase_all_ports
  elif [ "$STRICT" -eq 1 ]; then
    echo ""; echo "  ✖ showcase current in all ports — needs mvn, dotnet and uv (strict-toolchains)" >&2
    record FAIL 0 "showcase current in all ports (missing toolchain, strict)"
  else
    echo ""; echo "── ⊘ showcase current in all ports — SKIPPED (needs mvn, dotnet and uv) ──" >&2
    record SKIP 0 "showcase current in all ports (needs mvn+dotnet+uv)"
  fi
}

# ── The full run's lanes ──────────────────────────────────────────────────────
DOCKER_UP=0
integ_ready() { [ "$NO_INTEG" -eq 0 ] && [ "$DOCKER_UP" -eq 1 ]; }

lane_gates() { run_gates_offline; run_gates_bun; }
lane_ts() {
  if want ts; then step_if bun "ts typecheck"            gate_ts_typecheck; fi
  if want ts; then step_if bun "conformance: typescript" gate_conf_ts;      fi
  if want ts; then step_if bun "ts unit suites"          gate_ts_unit;      fi
}
# The full run's mutation lane is the FULL pass over every file stryker.conf.mjs lists.
lane_mutation() { if want ts; then step_if bun "completeness-gate (mutation, full)" gate_completeness; fi; }
# ts-slow's half: the two real-PG suites plus the TS integration suite.
lane_ts_integ() {
  step_if npm "install size budget" gate_install_size
  integ_ready || return 0
  use_pg_sidecar
  step_if bun "migrate-ts real-PG suite"          gate_migrate_ts_pg
  step_if bun "runtime-ts real-PG dialect matrix" gate_runtime_ts_pg
  step_if bun "prisma real-PG round trip"         gate_prisma_pg
  step_if bun "brownfield recipe real-PG check"   gate_brownfield_pg
  step "integration-tests (ts)" gate_integration_port ts
}
lane_cube() { [ "$NO_INTEG" -eq 0 ] && run_cube_lane; return 0; }
lane_estate() { [ "$NO_INTEG" -eq 0 ] && run_estate_lane; return 0; }
lane_terraform() { [ "$NO_INTEG" -eq 0 ] && run_terraform_lane; return 0; }
lane_csharp() {
  if want csharp; then step_if dotnet "conformance: csharp" gate_conf_csharp; fi
  if want csharp; then step_if dotnet "export surface (csharp)" gate_export_surface_csharp; fi
  if integ_ready; then use_pg_sidecar; step "integration-tests (csharp)" gate_integration_port csharp; fi
}
lane_python() {
  if want python; then step_if uv "conformance: python" gate_conf_python; fi
  if want python; then step_if uv "export surface (python)" gate_export_surface_python; fi
  if integ_ready; then use_pg_sidecar; step "integration-tests (python)" gate_integration_port python; fi
}
# NOT run here: `conformance: java` and `conformance: kotlin`. Every test class those two
# name lives in a reactor module, and java-reactor runs every test in every reactor module,
# so in the full run they ran each of those tests a second time. `--only java-fast` keeps
# them as a quick local signal and as conformance.yml's lane; local-ci has no java-fast job.
lane_java() {
  if want java; then
    echo "  (conformance: java / kotlin run inside java-reactor — every class they name is in a reactor module)"
    step_if mvn "java-reactor" gate_java_reactor
    run_java_cli_smoke
    step_if mvn "export surface (jvm)" gate_export_surface_jvm
    # The reactor installs nothing, so the integration lanes get their jars HERE, whether
    # the reactor passed or not: a red module still leaves them their own verdict.
    if [ "${MO_CI_LIST_ONLY:-0}" != "1" ] && integ_ready && have mvn; then
      step "java install (for integration)" gate_java_install
    fi
  elif integ_ready; then
    step_if mvn "java install (for integration)" gate_java_install
  fi
}
lane_jvm_integ() { # lane_jvm_integ <java|kotlin>
  integ_ready || return 0
  # The java lane installed the jars into this run's private repository unless that failed
  # to compile. Installing here instead would race the other JVM integration lane over the
  # same jars. Without mvn at all the step runs and fails, as it always has.
  if [ "${MO_CI_LIST_ONLY:-0}" != "1" ] && have mvn \
     && ! step_passed "java install (for integration)"; then
    echo "  ✖ integration-tests ($1) not run: server/java did not install (see lane java)" >&2
    record FAIL 0 "integration-tests ($1) — not run: server/java did not install"
    return 0
  fi
  use_pg_sidecar
  # MO_CI_INTEG_JACOCO_SKIP: no JaCoCo agent here, as in this run's reactor (see
  # scripts/integration-test.sh, jvm_test_args; MO_CI_JACOCO=1 keeps it).
  export MO_CI_JAVA_INSTALLED=1 MO_CI_INTEG_JACOCO_SKIP=1
  step "integration-tests ($1)" gate_integration_port "$1"
}
lane_java_integ() { lane_jvm_integ java; }
lane_kotlin_integ() { lane_jvm_integ kotlin; }
# After java and csharp: its JVM leg runs `mvn install` of server/java, but into its own TEMP
# local repository (regen-showcase.ts, jvmRepository), so the jars the JVM integration lanes
# read from this run's repository are never rewritten; its C# leg builds MetaObjects.Codegen, which only the
# finished csharp lane uses. Every other output goes to a pristine temp copy (--check).
lane_showcase() { want gates && run_showcase; return 0; }

# ── --affected: choose the lanes from what changed ────────────────────────────
# The rules are scripts/ci-lane-map.txt, evaluated by scripts/ci-select-lanes.sh (also what
# the hosted workflows' port detection uses, with a wider answer for a SHARED path). This only
# decides ONLY; the lanes then run exactly as `--only <lane> ... --no-integration` runs them.
# Every failure widens: no resolvable base, a failed git call or a broken map selects every
# selectable lane.
# MO_CI_FULL=1 selects them all on purpose, for a caller that cannot drop the flag.
#
# THE BASE-COMPARISON COPY (test.base_attribution in .no-mistakes.yaml) reruns this command on
# the base commit, where nothing has changed and no base ref resolves. Its origin is the
# worktree under validation, so the change and the map are read from there: both sides run the
# same lanes. Without that it ran every lane to judge a failure in one.
resolve_affected_lanes() {
  local base mb paths why="" lane src="$ROOT" hosted=""
  if is_base_comparison_copy; then
    src="$(git config --get remote.origin.url)"
    CI_LANE_MAP="$src/scripts/ci-lane-map.txt"
    echo "  base-comparison copy: selecting the lanes of the change under validation"
  fi
  if [ "${MO_CI_FULL:-0}" = "1" ]; then
    SELECTED_LANES="$CI_SELECTABLE_LANES"; why="MO_CI_FULL=1: the full run was asked for"
  else
    base="${MO_CI_AFFECTED_BASE:-$(cd "$src" && default_base)}"
    if [ -z "$base" ] || ! mb="$(git -C "$src" merge-base HEAD "$base" 2>/dev/null)"; then
      SELECTED_LANES="$CI_SELECTABLE_LANES"
      why="no merge base with '${base:-origin/main or origin/release/*}' resolves here (shallow checkout or no remote refs), so what changed is unknown"
    elif ! paths="$(cd "$src" && changed_paths "$mb")"; then
      SELECTED_LANES="$CI_SELECTABLE_LANES"; why="git could not list the change since $base"
    else
      local -a list=()
      mapfile -t list < <(printf '%s\n' "$paths" | sed '/^$/d')
      select_lanes "${list[@]}"; hosted="$(lanes_to_ports $SELECTED_LANES)"
      select_validation_lanes "${list[@]}"
      why="${#list[@]} changed path(s) since $base (merge base ${mb:0:12})"
    fi
  fi
  echo ""
  echo "── affected-lane selection: $why"
  [ -n "${SELECTION_REPORT:-}" ] && echo "$SELECTION_REPORT"
  local skipped=""
  for lane in $CI_SELECTABLE_LANES; do
    case " $SELECTED_LANES " in *" $lane "*) ;; *) skipped="$skipped, $(lane_language "$lane")" ;; esac
  done
  echo "  selected: ${SELECTED_LANES:-(none)}"
  if [ -n "$skipped" ]; then echo "  skipped:  ${skipped#, }. The pull request checks cover them: they run every language this change can affect (${hosted:-only the gates})."; else echo "  skipped:  (none)"; fi
  echo "  gates:    not part of this selection; run them with --only gates. Force every lane with MO_CI_FULL=1."
  if [ -z "$SELECTED_LANES" ]; then
    echo "  nothing to run: no selectable lane is affected."
    exit 0
  fi
  for lane in $SELECTED_LANES; do ONLY="$ONLY $lane"; done
  NO_INTEG=1
}
if [ "$AFFECTED" -eq 1 ]; then
  # MO_CI_SELECTION_PRINT_ONLY=1 stops after the explanation, for the selection test and
  # for a reviewer who wants to see what a change would run without running it.
  resolve_affected_lanes
  if [ "${MO_CI_SELECTION_PRINT_ONLY:-0}" = "1" ]; then exit 0; fi
fi

# The serial selections' TypeScript steps, in order. The `ts` lane of a parallel --affected
# run calls this too, so the two cannot drift: a lane is these steps, not a copy of them.
run_ts_serial_steps() {
  if want_any ts ts-fast; then step_if bun "ts build + typecheck"         gate_ts_build_typecheck;     fi
  if want_any ts ts-fast; then step_if bun "conformance: typescript"      gate_conf_ts;                fi
  if want_any ts ts-unit; then step_if bun "ts unit suites"               gate_ts_unit;                fi
  # The DIFF-scoped mutation step (see gate_completeness_diff); `--only mutation` asks for
  # the full pass instead, and gets it in place of this step rather than as well.
  if [ -n "$ONLY" ] && want mutation; then
    step_if bun "completeness-gate (mutation, full)" gate_completeness
  elif want_any ts ts-fast; then
    step_if bun "completeness-gate (mutation, changed files)" gate_completeness_diff
  fi
}
# The packs build against the dist/ the ts steps write, so in a parallel run they share its lane.
run_ts_then_packs() { run_ts_serial_steps; run_packs_steps; }
# One function per other port, shared by the serial heavy tier and the parallel --affected lanes.
run_csharp_steps()  {
  if want csharp; then step_if dotnet "conformance: csharp" gate_conf_csharp; fi
  if want csharp; then step_if dotnet "export surface (csharp)" gate_export_surface_csharp; fi
}
run_python_steps()  {
  if want python; then step_if uv "conformance: python" gate_conf_python; fi
  if want python; then step_if uv "export surface (python)" gate_export_surface_python; fi
}
run_rust_steps()    { if want rust; then step_if cargo "conformance: rust" gate_conf_rust; fi; }
# Only on a green reactor: a red one may have packaged no jar, and says why already.
run_java_cli_smoke() {
  if [ "${MO_CI_LIST_ONLY:-0}" = "1" ] || step_passed "java-reactor"; then
    step_if mvn "java cli jar smoke" gate_java_cli_smoke
  fi
}
run_java_reactor_steps() {
  want_any java java-slow || return 0
  # shellcheck disable=SC2086 # REACTOR_KOTLIN is a space-separated list of package directories
  case " $(java_shard_steps "$JAVA_SHARD") " in
    *" reactor-all "*)    step_if mvn "java-reactor" gate_java_reactor ;;
    *" reactor-rest "*)   step_if mvn "java-reactor" gate_java_reactor "$(java_tests_not_in $REACTOR_KOTLIN)" ;;
    *" reactor-kotlin "*) step_if mvn "java-reactor (kotlin codegen tests)" gate_java_reactor "$(java_tests_in $REACTOR_KOTLIN)"; return 0 ;;
    *) return 0 ;;
  esac
  run_java_cli_smoke
  step_if mvn "export surface (jvm)" gate_export_surface_jvm
}
run_java_integration() {
  local s; local -a runners=()
  for s in $(java_shard_steps "$JAVA_SHARD"); do
    case "$s" in reactor-*) ;; *) runners+=("$s") ;; esac
  done
  [ "${#runners[@]}" -eq 0 ] || run_integration_for java "${runners[@]}"
}
# Every test class the lane just ran, in the log of a hosted run: `mvn -q` names none of them,
# and this is how the shards are compared with the whole lane.
run_java_test_list() {
  [ "${GITHUB_ACTIONS:-}" = "true" ] || return 0
  echo "::group::java and kotlin test classes that ran"
  java_test_list "$ROOT/server/java" "$CI_TMP/java-start"
  echo "::endgroup::"
}

# ── --affected, several ports: run their lanes side by side ───────────────────
# Run one after another, a change touching every port would take the SUM of the ports'
# times, slower than the full run's parallel lanes, so more than one selected port group
# runs as lanes exactly as the flagless run does (at most MO_CI_JOBS at once). The groups
# share no files: the ts lane owns node_modules/ and dist/, and java, python, csharp and rust
# use no bun, which is also how pr-ci.yml runs them, as separate jobs. A single selected
# group runs serially, unchanged. TypeScript's two lanes stay one group, in order, because
# ts-unit builds into the dist/ that ts-fast's build writes.
AFFECTED_PARALLEL=0
if [ "$AFFECTED" -eq 1 ]; then
  _groups=0
  in_lane_any ts-fast ts-unit packs && _groups=$((_groups + 1))
  for _g in java-slow python csharp rust; do in_lane "$_g" && _groups=$((_groups + 1)); done
  [ "$_groups" -gt 1 ] && AFFECTED_PARALLEL=1
fi

# ── Banner ────────────────────────────────────────────────────────────────────
PARALLEL=0
[ -z "$ONLY" ] && [ "$QUICK" -eq 0 ] && PARALLEL=1
if [ -n "$ONLY" ]; then
  _mode="only:$(echo "${ONLY# }" | tr ' ' ',')"
elif [ "$QUICK" -eq 1 ]; then
  _mode="quick — TS + drift gates only"
else
  _mode="full — all ports + reactor + docker, $MO_CI_JOBS lanes at once"
fi
[ "$AFFECTED" -eq 1 ] && _mode="affected lanes — $_mode"
[ "$NO_INTEG" -eq 1 ] && _mode="$_mode, no integration"
[ "$INTEG_ONLY" -eq 1 ] && _mode="$_mode, integration only"
[ "$CPU_BUDGET" -eq 0 ] || _mode="$_mode, at most $CPU_BUDGET cores"
echo "metaobjects local CI  (mode: $_mode)"

# ── Optional dry-run listing ──────────────────────────────────────────────────
# MO_CI_LIST_ONLY=1: print the steps that would run (want + toolchain checks)
# without running them, then exit 0.  Useful for verifying section selection.
if [ "${MO_CI_LIST_ONLY:-0}" = "1" ]; then
  step()    { echo "  + $1"; }
  step_canary() { echo "  + $1"; }
  step_if() { local t="$1" n="$2"; have "$t" && echo "  + $n" || echo "  ⊘ $n (no $t, would skip)"; }
  run_integration_for() { local label="$1"; shift; local r; for r in "$@"; do echo "  + integration-tests ($r)"; done; }
  run_cube_lane() { echo "  + cube-model live check (Cube + Postgres)"; }
  run_estate_lane() { echo "  + estate check (generated test stacks)"; }
  run_terraform_lane() { echo "  + terraform check (mocked plans)"; }
  start_pg_sidecar() { :; }
  use_pg_sidecar() { :; }
  echo "Steps that would run:"
fi

# ── One run per checkout ──────────────────────────────────────────────────────
# Two runs in ONE checkout share every build directory a lane writes, and each corrupts the
# other: `mvn clean verify` in server/java deletes the classes the other run's tests are
# loading (NoClassDefFoundError across the metadata module), and the Rust codegen tests in
# both build their generated crates into server/rust/target, where cargo takes one run's
# build of a crate for the other's (the api_contract `rules` probe answering 404 on a route
# its model declares). Found 2026-12-01, when two --affected runs started in the same second
# in one gate worktree: java-reactor and conformance: rust went red, and each was green run
# alone, so it read as a flake under load. A run therefore claims its checkout, and a second
# one refuses, naming the first, instead of running beside it.
#
# The claim is a file in this worktree's own git directory (every worktree has its own, so
# sibling worktrees never contend) holding the claiming run's pid and that process's start
# time, read in one fixed locale and time zone so that two callers read the same text. A
# claim is judged and written only while holding the claim's lock directory, so one run at
# a time can find it free or left over. A run that cannot take the lock refuses; a run
# killed while holding it leaves the directory for a person to remove. A claim whose process
# is gone, or whose pid now belongs to a process that started at another time, is left over
# from a run that was killed, and is replaced. MO_CI_LIST_ONLY runs nothing and claims
# nothing. ci_cleanup releases the claim.
#
# A run started BY the claiming run is not a second run: the integration suite's
# reaper-kill test starts `ci-local.sh --integration-only --only python` to kill it, and
# refusing it there fails that test on every full run. The claimant exports its claim as
# MO_CI_CLAIM_HOLDER; a run that inherited exactly the live claim runs inside it, neither
# taking nor releasing it. A run started anywhere else does not carry the variable.
ci_proc_start() { LC_ALL=C TZ=UTC0 ps -o lstart= -p "$1" 2>/dev/null | sed 's/^ *//; s/ *$//'; }
CI_CLAIM=""
claim_checkout() {
  local gitdir file lock holder hpid hstart
  gitdir="$(git rev-parse --absolute-git-dir 2>/dev/null)" || return 0
  file="$gitdir/mo-ci-local.claim"
  lock="$file.lock"
  holder="$(cat "$file" 2>/dev/null)"
  if [ -n "${MO_CI_CLAIM_HOLDER:-}" ] && [ "$holder" = "$MO_CI_CLAIM_HOLDER" ]; then return 0; fi
  if ! mkdir "$lock" 2>/dev/null; then
    echo "" >&2
    echo "✖ could not claim this checkout: another scripts/ci-local.sh run is claiming it." >&2
    echo "  If no run is going, remove $lock and start again." >&2
    exit 2
  fi
  holder="$(cat "$file" 2>/dev/null)"
  hpid="${holder%% *}"; hstart="${holder#* }"
  if [ -n "$hpid" ] && [ -n "$hstart" ] && [ "$(ci_proc_start "$hpid")" = "$hstart" ]; then
    rmdir "$lock"
    echo "" >&2
    echo "✖ another scripts/ci-local.sh run (pid $hpid, started $hstart UTC) is using this checkout." >&2
    echo "  Two runs in one checkout rebuild the same server/java and server/rust trees under" >&2
    echo "  each other and fail each other's lanes. Wait for that run to finish, or stop it." >&2
    exit 2
  fi
  MO_CI_CLAIM_HOLDER="$$ $(ci_proc_start "$$")"
  printf '%s\n' "$MO_CI_CLAIM_HOLDER" > "$file"
  rmdir "$lock"
  CI_CLAIM="$file"; export MO_CI_CLAIM_HOLDER
}
[ "${MO_CI_LIST_ONLY:-0}" = "1" ] || claim_checkout

# ── Step invocations ──────────────────────────────────────────────────────────
run_or_list_lanes() {
  if [ "${MO_CI_LIST_ONLY:-0}" = "1" ]; then
    for ((_i = 0; _i < ${#LANE_NAMES[@]}; _i++)); do
      echo "── lane ${LANE_NAMES[_i]}${LANE_AFTER[_i]:+ (after ${LANE_AFTER[_i]})}:"
      ( "${LANE_FNS[_i]}" )
    done
  else
    echo ""; echo "── lanes (up to $MO_CI_JOBS at once; each lane's log prints when it finishes) ──"
    run_lanes
  fi
}

if [ "$AFFECTED_PARALLEL" -eq 1 ]; then
  echo ""; echo "── the selected ports run as parallel lanes ──"
  # Longest first, so with fewer slots than lanes the long ones do not queue.
  in_lane java-slow               && lane java   "" run_java_reactor_steps
  in_lane python                  && lane python "" run_python_steps
  in_lane csharp                  && lane csharp "" run_csharp_steps
  in_lane rust                    && lane rust   "" run_rust_steps
  in_lane_any ts-fast ts-unit packs && lane ts  "" run_ts_then_packs
  run_or_list_lanes
elif [ "$PARALLEL" -eq 0 ]; then
  # Fast tier: shared gates and TS checks, in their original order.
  run_gates_offline
  if want gates; then step_if bun "dependencies installed"       bun_install;                 fi
  run_gates_bun
  # The ts port is split into two lanes so CI can run them as separate jobs (see
  # .github/workflows/local-ci.yml): a FAST lane (build+typecheck, conformance,
  # completeness on the changed files — the pure-code correctness signal, no docker) and a SLOW lane
  # (docker/sidecar integration). Isolating integration means a docker/sidecar
  # hiccup no longer fails the code signal, and vice versa. `--only ts` still runs both.
  run_ts_serial_steps
  run_packs_steps
  run_drift_gates

  if [ "$QUICK" -eq 1 ]; then
    echo ""
    echo "── ⊘ --quick: SKIPPING the other-language ports (csharp/java/python/kotlin/rust),"
    echo "        the full Java reactor, the docker integration suite, the cube and"
    echo "        estate live checks, and the Terraform check. Run the full \`scripts/ci-local.sh\` (no flag) before opening/merging"
    echo "        a PR or tagging."
    record SKIP 0 "csharp/java/python/kotlin/rust conformance (--quick)"
    record SKIP 0 "java-reactor (--quick)"
    record SKIP 0 "integration-tests (--quick)"
    record SKIP 0 "cube-model live check (--quick)"
    record SKIP 0 "estate check (--quick)"
    record SKIP 0 "terraform check (--quick)"
  else
    # Heavy tier for --only — other-language ports + full reactor + docker integration.
    #
    # The Java port has two selectors: java-fast (java+kotlin conformance, ~2-3m, a quick
    # local signal and conformance.yml's lane) and java-slow (full reactor + docker
    # integration). The reactor runs every java-fast class, so local-ci runs java-slow
    # alone (.github/workflows/local-ci.yml). `--only java` runs the conformance steps
    # and the reactor, in order.
    run_csharp_steps
    if want_any java java-fast;   then step_if mvn "conformance: java"             gate_conf_java;    fi
    run_python_steps
    run_rust_steps
    if want_any java java-fast;   then step_if mvn "conformance: kotlin"           gate_conf_kotlin;  fi
    in_lane_any java java-slow && touch "$CI_TMP/java-start"
    run_java_reactor_steps
    # --no-integration drops the docker half; --integration-only keeps ONLY it, which is
    # why it asks in_lane / in_lane_any (selection) where the checks above ask want.
    if [ "$NO_INTEG" -eq 1 ]; then
      # Not recorded as a SKIP: a selector the caller chose is not a gap, and a SKIP entry
      # would make every conformance.yml lane report "passed with skips" under --strict-toolchains.
      echo ""; echo "── ⊘ --no-integration: not running the docker/Postgres integration half ──"
    else
      # ts-slow needs the workspace dist/ to run integration. When the fast lane also
      # runs (umbrella `ts`), its build already produced it — only build here when
      # ts-slow runs without it (the CI ts-slow job, or --integration-only).
      if in_lane_any ts ts-slow && ! want_any ts ts-fast; then step_if bun "ts build (for integration)" gate_ts_build; fi
      # Bring the sidecar up BEFORE the two real-PG gates, not just before the docker
      # integration step. `ensure_pg_sidecar` exports MIGRATE_TS_PG_URL so migrate-ts's
      # real-Postgres suites run locally instead of self-skipping — but it was once only
      # called from run_integration_for, which runs AFTER both gates. So on a local run the
      # suite that calls itself "the ONLY real-engine gate on migration correctness" ran
      # with no database, self-skipped 26 tests, and the lane reported ✓. Hosted ts-slow ran
      # the same 26 and went red on three stale assertions; a local run could not see it,
      # which is how a red reached main believing it was green.
      #
      # Ordered BEFORE the docker integration step so a container-readiness flake there
      # can never prevent the migrate verdict from being produced.
      if in_lane_any ts ts-slow && docker info >/dev/null 2>&1; then ensure_pg_sidecar; fi
      in_lane_any ts ts-slow     && step_if npm "install size budget" gate_install_size
      in_lane_any ts ts-slow     && step_if bun "migrate-ts real-PG suite" gate_migrate_ts_pg
      in_lane_any ts ts-slow     && step_if bun "runtime-ts real-PG dialect matrix" gate_runtime_ts_pg
      in_lane_any ts ts-slow     && step_if bun "prisma real-PG round trip" gate_prisma_pg
      in_lane_any ts ts-slow     && step_if bun "brownfield recipe real-PG check" gate_brownfield_pg
      in_lane_any ts ts-slow     && run_integration_for ts     ts
      in_lane_any java java-slow && run_java_integration
      in_lane python             && run_integration_for python python
      in_lane csharp             && run_integration_for csharp csharp
      # The cube lane needs the workspace installed (and builds it, as ts-slow does) when no
      # earlier step in this selection did: `--only cube`, alone or with --integration-only.
      # Docker is asked first, so a docker-down run records its SKIP without paying for an
      # install/build.
      if in_lane cube; then
        if docker info >/dev/null 2>&1 && ! want_any ts ts-fast && ! in_lane_any ts ts-slow; then
          step_if bun "ts build (for the cube lane)" gate_ts_build
        fi
        run_cube_lane
      fi
      in_lane estate             && run_estate_lane
      in_lane terraform          && run_terraform_lane
    fi
    if in_lane_any java java-slow && [ "${MO_CI_LIST_ONLY:-0}" != "1" ]; then run_java_test_list; fi
  fi
else
  # ── The full run: a short serial prelude, then the lanes ──────────────────
  # Prelude — everything that WRITES what a lane reads. The drift gates rewrite tracked
  # files before diffing them, and the build writes dist/, so both finish before any lane
  # starts. The build runs here without its typecheck, which the ts lane runs.
  echo ""; echo "── prelude (serial): install, drift gates, workspace build ──"
  if want gates; then step_if bun "dependencies installed" bun_install; fi
  run_drift_gates
  if want ts; then
    step_if bun "ts build" gate_ts_build
  elif [ "$NO_INTEG" -eq 0 ]; then
    step_if bun "ts build (for integration)" gate_ts_build
  fi
  # Exported even when a prelude step failed: a lane that reinstalled or rebuilt for itself
  # would rewrite node_modules/ or dist/ under the lanes reading them. The lanes run anyway,
  # so every verdict is still reported, and the summary names the prelude failure first.
  export MO_CI_DEPS_INSTALLED=1 MO_CI_WORKSPACE_BUILT=1
  PRELUDE_FAILS="$(awk -F'\t' '$1 == "FAIL" { print $3 }' "$CI_RESULTS")"
  if [ -n "$PRELUDE_FAILS" ]; then
    echo "" >&2
    echo "  ✖ the prelude failed; lanes that need its install or build will fail with it:" >&2
    printf '      %s\n' "$PRELUDE_FAILS" >&2
  fi

  if [ "$NO_INTEG" -eq 1 ]; then
    echo ""; echo "── ⊘ --no-integration: not running the docker/Postgres integration half ──"
  elif [ "${MO_CI_LIST_ONLY:-0}" = "1" ] || docker info >/dev/null 2>&1; then
    DOCKER_UP=1
    if [ -n "${METAOBJECTS_TEST_PG_URL:-}" ]; then
      # A caller-supplied database is honoured, but handed only to the integration lanes,
      # exactly like the sidecar's URL (see start_pg_sidecar).
      MO_CI_PG_URL="$METAOBJECTS_TEST_PG_URL"
      unset METAOBJECTS_TEST_PG_URL MIGRATE_TS_PG_URL MIGRATE_TS_PG_EXPECT RUNTIME_TS_PG_EXPECT
    else
      start_pg_sidecar
    fi
  else
    echo ""; echo "  ✖ docker is DOWN — cannot run the integration suite. Start docker, or use --quick." >&2
    record FAIL 0 "integration-tests (docker down)"
  fi

  # Declared longest-first: with fewer slots than lanes, the long ones must not queue.
  lane java         ""            lane_java
  lane python       ""            lane_python
  lane mutation     ""            lane_mutation
  lane csharp       ""            lane_csharp
  lane ts-integ     ""            lane_ts_integ
  lane ts           ""            lane_ts
  lane kotlin-integ java          lane_kotlin_integ
  lane java-integ   java          lane_java_integ
  lane showcase     java,csharp   lane_showcase
  lane rust         ""            run_rust_steps
  lane packs        ""            run_packs_steps
  lane cube         ""            lane_cube
  lane estate       ""            lane_estate
  lane terraform    ""            lane_terraform
  lane gates        ""            lane_gates

  run_or_list_lanes
fi

# ── Dry-run listing exits before summary ──────────────────────────────────────
if [ "${MO_CI_LIST_ONLY:-0}" = "1" ]; then exit 0; fi

# ── Summary ───────────────────────────────────────────────────────────────────
CI_ALL="$CI_TMP/all.tsv"
cat "$CI_TMP/main.tsv" > "$CI_ALL"
for _n in "${LANE_NAMES[@]:-}"; do [ -n "$_n" ] && [ -f "$CI_TMP/lane-$_n.tsv" ] && cat "$CI_TMP/lane-$_n.tsv" >> "$CI_ALL"; done

awk_dur='function dur(s) { return s >= 60 ? sprintf("%dm%02ds", int(s / 60), s % 60) : sprintf("%ds", s) }'
echo ""
echo "══════════════════════ SUMMARY ══════════════════════"
if [ -n "${PRELUDE_FAILS:-}" ]; then
  echo "  ✖ PRELUDE FAILED FIRST — fix it before reading the lane failures below:"
  printf '      %s\n' "$PRELUDE_FAILS"
fi
for _v in PASS SKIP FAIL; do
  awk -F'\t' -v v="$_v" "$awk_dur"'
    $1 == v { m = (v == "PASS") ? "✓" : (v == "SKIP") ? "⊘" : "✖"
              printf "  %s %s%s\n", m, $3, ($2 > 0 ? "  (" dur($2) ")" : "") }' "$CI_ALL"
done
echo "── slowest steps ──"
sort -t$'\t' -k2,2nr "$CI_ALL" | awk -F'\t' "$awk_dur"' NR <= 12 && $2 > 0 { printf "  %8s  %s\n", dur($2), $3 }'
if [ "${#LANE_NAMES[@]}" -gt 0 ]; then
  echo "── lanes (wall time, ran $MO_CI_JOBS at once) ──"
  for _n in "${LANE_NAMES[@]}"; do
    printf '%s\t%s\n' "$(cat "$CI_TMP/lane-$_n.secs" 2>/dev/null || echo 0)" "$_n"
  done | sort -t$'\t' -k1,1nr | awk -F'\t' "$awk_dur"' { printf "  %8s  %s\n", dur($1), $2 }'
fi
echo "  total wall time: $(fmt_dur $((SECONDS - CI_T0)))"
echo "══════════════════════════════════════════════════════"

_fails="$(grep -c '^FAIL' "$CI_ALL")"; _skips="$(grep -c '^SKIP' "$CI_ALL")"
if [ "$_fails" -gt 0 ]; then echo "LOCAL CI FAILED — $_fails gate(s) red." >&2; exit 1; fi
if [ "$_skips" -gt 0 ]; then echo "LOCAL CI PASSED (with $_skips skipped — see ⊘ above)."; exit 0; fi
echo "LOCAL CI PASSED"
