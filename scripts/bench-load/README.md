# Cross-port benchmarks: load and generation

This README owns the usage of every benchmark in this directory and of the Rust `load_bench`
example. Three tools: `run.sh` (warm load across model sizes), `stages.py` (every stage, every
port) and `conformance_metrics.py` (each port's conformance run time and memory, recorded in CI).

## Warm load by model size

`run.sh` measures how long each loader takes to load a model that is N times the size of the
persistence-conformance "fitness" model, so growth with model size is visible (a quadratic
lookup shows up as a 20x model costing far more than 20x the 1x model).

```
scripts/bench-load/run.sh [--sizes "1 5 10 20"] [--loads 7] [--ports "typescript python csharp"]
                          [--src <repo-root>] [--canonical-dir <dir>]
```

- `gen-model.py <copies> <out-dir>` writes N renamed copies of the fitness model (one package
  each), so every copy adds the same references and nothing collides.
- `ts-load.mjs`, `py_load.py`, `csharp/` are the three warm-load drivers. Each does one
  untimed warm-up load, then times `--loads` loads and prints the median and peak RSS.
- `run.sh` generates the models, builds the C# driver, runs the drivers and prints a table.
  Scratch lives under `$DEV_SCRATCH` (else the system temp dir) and is removed on exit.
- `--src` points at another checkout (for a "before" row from a pristine copy of an older
  commit). Its TypeScript `metadata` package must be built (`dist/`).
- `--canonical-dir` also writes each port's canonical serialization of the largest model, so two
  runs can be compared byte for byte (`cmp`) to show a change did not alter the loaded tree.

## Every port, stage by stage

```
python3 scripts/bench-load/stages.py [--runs 5] [--copies 20] [--ports "typescript python csharp java kotlin rust"]
                                     [--out <dir>]
python3 scripts/bench-load/stages.py --project <path> --out <dir-outside-the-repo> [--metadata-dir metaobjects]
```

`stages.py` times four stages per port on the same model: `load` (warm load and validate),
`gen-noop` (the generation command with nothing changed), `gen-full` (from clean output) and
`gen-edit` (after one entity gains a field), each the median of `--runs` runs with the peak
resident set. It writes `report.json` and `report.md` to `--out` and never gates on a number. A
stage a port cannot run prints "not available" with the reason: the Rust generation stages read
that way until a `cargo-meta` binary is built (`cargo build --release` in `server/rust`) or
installed, and run on their own once it is (set `MO_BENCH_RUST_META` to use a command that is
not on `PATH`, `MO_BENCH_RUST_GEN_ARGS` to replace its flags, which default to `--generators entity`). Each port generates with its own CLI and one reference generator, so a generation row
tracks a port against itself over time more than against the others. Java needs the
`metaobjects-*` artifacts of the repo version in the local Maven repository; Kotlin loads
through the Java loader, so it has generation rows only.

The model is the fitness model repeated `--copies` times with every declaration renamed per copy
(`gen-model.py --unique-names`) so it can be generated as well as loaded.

`--project` measures your own project: its metadata directory and, when present, its
`.metaobjects/config.json` are copied into scratch (the project is never written to), and `--out`
must be outside this repository. Only the model label is anonymized; failure reasons may quote
commands and errors, so a private run stays local and its report is never committed. The TypeScript
and Java load drivers and the Java/Kotlin generation projects pass no `libraries` option, so a
project using libraries fails those columns.

## Rust `load_bench`

The Rust port's load benchmark is a Cargo example, `server/rust/metaobjects/examples/load_bench.rs`.
It loads a 20-times model built in memory from the fitness model, then prints the median time of
each load phase and of each validation pass, and the peak memory of the process.

```
cd server/rust
cargo run --release --example load_bench                             # 20 copies, 15 iterations, JSON
cargo run --release --example load_bench -- 20 15 yaml               # the same model as YAML
cargo run --release --example load_bench -- 20 15 project            # the project-reading steps
cargo run --release --example load_bench -- --dir <project> --json   # a real project, one JSON line
```

`--write-baseline <file>` records a run and `--baseline <file>` compares against one. A baseline is
a record to read, never a threshold: the committed `server/rust/metaobjects/baselines/load-20x.json`
was recorded on one machine, and a delta between two machines measures the machine. Compare against
a baseline you recorded yourself, before and after a change, on the same machine.

Wall-clock is noisy on a busy machine. Compare the 20x/1x growth ratio, not absolute
milliseconds, and treat the deterministic call-count tests in each port
(`top-level-index` tests) as the regression gate; this tool is for measurement, not CI.

## Conformance run times and memory

`conformance_metrics.py` records how long each port's conformance runner takes and how much memory
it uses, in every CI job that runs a conformance gate, so the ports can be compared and a speed-up
or slow-down shows over time. It is a record, never a limit: nothing here has a threshold, and a
recording failure is a warning that cannot fail a conformance job.

```
MO_CI_METRICS_DIR=<dir> scripts/ci-local.sh --only python      # record while running a lane
python3 scripts/bench-load/conformance_metrics.py fetch --out <dir> [--workflow conformance.yml] [--limit 10]
python3 scripts/bench-load/conformance_metrics.py compare <run> <run> [<run>...] [--cases 20]
```

- **Recording.** `scripts/ci-local.sh` runs every conformance runner through `conf_metric`. With
  `MO_CI_METRICS_DIR` set it calls `conformance_metrics.py measure`, which runs the runner, keeps its
  exit status, and adds one suite to `<dir>/conformance-metrics.json`. Unset, the runner runs as
  before.
- **CI.** The jobs that run a conformance gate set `MO_CI_METRICS_DIR` and upload the directory as
  the artifact `conformance-metrics-<lane>` (kept 90 days): `conformance.yml`'s nightly matrix
  (typescript, csharp, java, kotlin, python, rust), and the ts-fast, python, csharp and rust jobs of
  `pr-ci.yml` and `local-ci.yml`. So one `conformance.yml` run holds every language. Java and Kotlin
  are recorded only there: elsewhere their conformance classes run inside the full reactor, which is
  not wrapped. No generated history is committed; the trend is read from the artifacts.
- **Fetch** downloads the artifacts of a workflow's recent runs on `main` with `gh`, one directory
  per run. An expired run is reported and skipped.
- **Compare** takes two or more runs, oldest first by date, and prints one Markdown table: every
  port (a port no run recorded still gets a row of `—`), its suites, each run's wall time and peak
  RSS, and the change from the run before. A run is a report file or a directory; every report under
  a directory is merged, so one CI run's per-job artifacts read as one run. `--cases N` adds the N
  largest per-test changes between the first and the last run. A port total over a different set of
  suites from the run before is marked `*` and not compared. Runs from different machine classes
  are compared with a warning, because a delta between two machines measures the machine.

### What is measured

| field | meaning |
|---|---|
| `wall_s` | wall-clock seconds of the runner command |
| `cpu_s` | user plus system CPU seconds of the runner and every process it waited for |
| `peak_rss_mib` | peak resident set of the largest single process in the runner's tree (Linux `wait4` rusage: a JVM test fork or a test host counts, the sum of several processes does not; a daemon the runner leaves running, such as a reused MSBuild node, is not seen) |
| `cases` | per-test times, from the report each runner already writes |

Per-test times come from bun's `--reporter=junit` (TypeScript), pytest's `--junitxml` (Python),
the built-in `trx` logger (C#) and Surefire's XML reports (Java, Kotlin). In the corpus-driven tests
one test is one fixture, so these are the per-fixture times. Rust's `cargo test` exposes no per-test
time on stable Rust, so the Rust suite is recorded whole, and its `cases_note` says so.

Suites, one per runner invocation: TypeScript `metadata-corpora`, `metadata-registry`, `render`,
`validation`, `migrate-ts`, `codegen-ts`, `cli`; C# `conformance`, `render`, `codegen`, `cli`; Java
`conformance`; Kotlin `conformance`; Python `pytest`; Rust `cargo-test`.

### Report format

One JSON file per job, `conformance-metrics.json`:

```jsonc
{
  "schema": "metaobjects.conformance-metrics.v1",
  "commit": "<full sha>",                  // GITHUB_SHA, else git HEAD
  "date": "2026-12-23T04:41:00+00:00",     // UTC start of the first suite
  "machine": {
    "class": "github-hosted Linux/X64 4cpu", // the comparability key: runs compare as equal only within one class
    "name": "<runner name or hostname>",     // MO_METRICS_MACHINE overrides name and class
    "kind": "github-hosted",                 // RUNNER_ENVIRONMENT, else "ci" or "local"
    "os": "Linux", "arch": "x86_64", "cpus": 4, "cpu_model": "...", "mem_total_mib": 15990
  },
  "ci": { "workflow": "conformance", "job": "conformance", "run_id": "...", "run_attempt": "1",
          "ref": "main", "event": "schedule", "lane": "python" },   // null outside GitHub Actions
  "suites": [
    { "port": "python", "suite": "pytest", "command": "uv run ... pytest tests/ -q -n 8",
      "cwd": "server/python", "started": "...", "exit_code": 0,
      "wall_s": 301.2, "cpu_s": 1105.7, "peak_rss_mib": 412.0,
      "cases_source": "junit",              // junit | trx | surefire | null
      "cases": [ { "name": "tests/conformance/...::test_fixture[x]", "wall_s": 0.12 } ],
      "cases_note": null }                  // why cases is null or empty, when it is
  ]
}
```

A hosted runner's name changes every run while its class does not, so hosted runs are keyed by
`github-hosted <os>/<arch> <cpus>cpu`, and any other runner by its own name. A failed suite keeps its
numbers with its `exit_code`; compare marks it `FAILED` and does not compute a change for it.
