# Contributing to MetaObjects

Thanks for your interest! MetaObjects is a cross-language metadata standard with five
language ports (TypeScript, C#, Java, Python, Kotlin) kept in lockstep by shared
conformance corpora. This guide covers how to propose changes.

## Before you start

- New here and looking for a place to jump in? Browse the
  [`good first issue`](https://github.com/metaobjectsdev/metaobjects/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22)
  label for low-barrier, well-scoped starting points.
- This is a primarily one-person, part-time project — issues and PRs are welcome, but
  expect reviews on the order of days, not hours.
- Want to maintain a port or an area? [GOVERNANCE.md](GOVERNANCE.md) sets out the roles,
  how merge and publish rights are earned, and how decisions are made.
  [MAINTAINERS.md](MAINTAINERS.md) lists who maintains what today; every port is open.
- For anything non-trivial (new metamodel behavior, a new generator, a cross-language
  change), **open an issue first** to discuss the approach. Small, obvious fixes can go
  straight to a PR.
- MetaObjects is a **public** repository. Never include private/other-project names,
  client names, personal information, or absolute local paths in code, docs, fixtures,
  **or commit messages**. Use generic terms ("a downstream consumer", "a sibling
  project") and repo-relative paths (`<repo-root>`). A local pre-commit hook enforces
  this, and `scripts/ci-local.sh` re-runs the same leak scan over your branch. With a
  private denylist configured, the hooks also refuse a commit (pre-commit) or push
  (pre-push) whose author or committer name or email matches it. The hosted `hygiene`
  workflow runs the same identity check on each pull request, using the `PRIVATE_DENYLIST`
  repository secret. It does not run for pull requests from forks, because GitHub gives
  forks no secrets.

## How to contribute a change

1. **Fork** the repo and create a branch from `main`.
2. Make your change following the discipline below — **tests first (TDD)**.
3. Before opening a pull request, run the narrow tests of the changed files, the type
   check, and **`scripts/ci-local.sh --only gates`** and make sure they are green. On a
   pull request GitHub Actions runs the leak scan (`hygiene.yml`) and the full unit,
   conformance and docker integration tests of the ports your change touches
   (`pr-ci.yml`), which is required to merge — see the *Local CI* section below.
4. If users would notice the change, add a changelog entry as a new file under
   [`changelog.d/`](changelog.d/README.md). Do not edit `CHANGELOG.md` directly: the release
   folds the fragments into it.
5. Open a **pull request** against `main` and fill out the PR template.
6. A maintainer reviews the change and the checks on the pull request before merge. Who can
   approve what, and which changes need a core maintainer, is in
   [GOVERNANCE.md](GOVERNANCE.md#how-decisions-are-made).

## The cardinal rule: the metamodel is the spine

The metamodel vocabulary (types, subtypes, attributes) is identical across all five
ports, enforced by the conformance corpora. **Adding or changing metamodel behavior
means adding/updating a conformance fixture** so every port verifies it — see
[`spec/conformance-tests.md`](spec/conformance-tests.md) and
[`fixtures/conformance/`](fixtures/conformance/).

- **Never invent a metamodel attribute** (ADR-0023). Every accepted attribute must come
  from a registered provider plus a `registry-conformance` fixture. If a generator can
  *derive* something from existing metadata, derive it — don't add an attribute. See
  [`spec/decisions/ADR-0023-strict-metadata-provenance.md`](spec/decisions/ADR-0023-strict-metadata-provenance.md).
- **Apply the loader rule:** the loader refuses what is invalid for the model; a limit of one generator is that generator's error. A new loader refusal needs a model that
  is ambiguous or contradictory on its own; a limit of one generator belongs in that generator.
  See [GOVERNANCE.md](GOVERNANCE.md#the-loader-rule) for the rule and the ledger of the four known
  cases.
- **Preserve the cross-language wire format and vocabulary exactly** — see
  [CLAUDE.md](CLAUDE.md) → *Cross-language porting*.

## A new feature needs an answer in every language

You may build a feature in one language only. You must then say, for each other language, that it is
missing and why. [`agent-context/shared/capabilities.yaml`](agent-context/shared/capabilities.yaml)
is the one list; its header describes every key.

1. Add the shared test cases under `fixtures/`, and name them in the feature's row under `proof`.
2. In the shared test runner of the language you build in, write a proof line after the last
   assertion of each case. Each language has a small helper for it: `proof.ts`, `Proof.java` (Java and
   Kotlin), `proof.py`, `Proof.cs`, `proof.rs`.
3. For each other language write a gap: `state` (`missing`, `refused`, `partly` or `untested`), `why`,
   and `instead` when there is another way. You cannot write `works`; only a passing test run says that.
4. Rebuild the generated files: `bun server/typescript/packages/sdk/scripts/build-agent-context-shared.ts`
   and `bun scripts/build-port-answers.ts`. The offline gates name any other copy to refresh.

To compare one language with the list on your own machine, run its unit and database tests with the
proof folder set, then the check. The second command needs docker:

```bash
MO_CI_PROOF_DIR=<dir> scripts/ci-local.sh --only python
MO_CI_PROOF_DIR=<dir> scripts/integration-test.sh python
node scripts/port-answers.mjs --proof <dir> --ports "python"
```

The offline gates stop a new generator, setting, command, model word or shared test folder that no row
names, and a new row with no `proof`. The `pr-ci` job stops a language with neither a passing case nor a gap
([ADR-0078](spec/decisions/ADR-0078-language-answers-come-from-test-runs.md)).

## Coding discipline

- **TDD** — write the failing test first, then the implementation.
- **Named constants for metamodel strings** — never inline `"field"`, `"object"`, etc.
  (TS: `server/typescript/packages/metadata/src/constants.ts`).
- **No `any` escape hatches** (TS) — use `unknown` and narrow.
- **No backwards-compat hacks.**
- **A deliberate break changes a compatibility test; it never deletes it.** When a break makes a
  test of an older contract obsolete (a legacy-form, compat, owned-copy or extension-seam test),
  change it to expect the clear failure the old form now gets, and add the upgrade note that names
  the change. Review refuses a pull request that deletes such a test instead: in 1.3.0, three
  compatibility tests deleted with their breaks left nothing to flag the upgrade notes they made
  wrong.
- **A removed public name needs an upgrade note.** `scripts/check-export-surface.mjs` compares each
  port's public names with the last release and fails until every removed one is named, in an
  inline code span beside its package, module or type, in the release's "Upgrading from" list (or a
  fragment's `Upgrading:` paragraph).
- Match the surrounding code's style, naming, and idioms.
- Read an existing generator/port before adding a new one — the patterns are
  intentionally consistent.

## Running tests

TypeScript: run `bun install` once, at the repo root. Then run the TypeScript server suite scoped,
never as a bare root `bun test`:

```bash
bun install
cd server/typescript && bun test
```

The other ports run from their own directories:

```bash
cd server/csharp && dotnet test
```

```bash
cd server/java && mvn test
```

```bash
cd server/python && pytest
```

The Java suite covers Java and Kotlin. Run the Python suite in its `.venv`.

Cross-language persistence / api-contract corpora (Docker + Testcontainers) run via
`scripts/integration-test.sh`.

Throwaway test databases stay off the drives. The Docker-backed launchers (Postgres, MySQL, the
Cube stack and the `scripts/ci-local.sh` Postgres sidecar) keep each database's data directory on
a size-capped tmpfs with Postgres durability off, and remove the container when the run ends.
The Stryker mutation gate (`bun run conformance:mutation` in
`server/typescript/packages/metadata`, via `scripts/run-stryker.sh`) builds its sandbox under
`$DEV_SCRATCH` when that is set, else the system temp directory, and removes it on exit. Point
`DEV_SCRATCH` at a RAM-backed directory to keep that scratch off disk.
`scripts/ci-local.sh` gives each run its own `mo-ci-scratch.<pid>.*` directory under `$DEV_SCRATCH`
and deletes it at the end. A process that exits without running its exit handler (a `bun test`
process, or one killed by a signal) leaves its per-process scratch behind; the next run of the same
user removes it once the process is gone and the directory is 15 minutes old.

In `server/typescript/packages/codegen-ts`, a new test that needs a temp directory uses `makeScratchDir`
and `removeTree` (`src/scratch-dir.ts`), not `mkdtempSync` and `rmSync(..., { recursive: true })`:
Bun's recursive `rmSync` can fail with `EFAULT` under parallel test load and fail the test.

### Local CI (the checks GitHub runs)

GitHub Actions is enabled on this repository. The check workflows in
`.github/workflows/` are thin wrappers over `scripts/ci-local.sh`, the single
definition of the checks: each wrapper checks out, installs the toolchains its
lane needs, and calls the script, so a local run is the same check a workflow
run would be. A pull request runs the leak scan (`hygiene.yml`) and `pr-ci.yml`, which
runs the unit tests, conformance corpora and docker integration suites of only the ports the PR touches (a change
under `fixtures/`, `spec/`, `scripts/`, `.github/`, `agent-context/` or `docs/`, or to any file
outside a port's directory that the selector does not recognise, touches every port; a
change only to the root prose files above runs just the offline gates). Its `pr-ci` job is
green only when every selected lane is, a newer push cancels the superseded run, and branch
protection requires `pr-ci` and `leak-scan` to merge — `pr-ci` on GitHub is the full test.
Before opening a pull request, run the narrow tests of the changed files, the type check, and the
offline drift and hygiene gates. The broader local modes stay available as options when you want to
reproduce a lane or run before a release tag:

```bash
scripts/ci-local.sh --only gates
```

The optional modes, each on its own line:

- `scripts/ci-local.sh` — full parity: hygiene.yml's leak-scan, all-port conformance, the java
  reactor, the drift and mutation gates, the showcase current in all five ports, and
  integration-tests.yml's docker suite (used before a tag).
- `scripts/ci-local.sh --quick` — hygiene.yml in full plus the TypeScript half of
  conformance.yml; skips the C#, Java, Kotlin and Python ports, the java reactor and the docker suite.
- `scripts/ci-local.sh --affected` — only the lanes this change needs (see below).
- `scripts/ci-local.sh --only java-slow --java-shard reactor` — one of the parts the pull request
  checks run side by side (`scripts/lib/java-shards.sh`).
- `MO_CI_LIST_ONLY=1 scripts/ci-local.sh --quick` — prints the steps and runs nothing.

**`--affected` runs only the languages a change touches.** It lists the paths you changed since the
merge base with the base branch (committed, uncommitted and untracked), maps each to lanes
with the table in [`scripts/ci-lane-map.txt`](scripts/ci-lane-map.txt), and prints the lanes it
selected, the lanes it skipped and the rule each path matched, so a reviewer can see what was
not run. A change confined to one port runs that port (`ts-fast` and `ts-unit` for TypeScript
and the web client, plus the `packs` lane as a canary, `java-slow`, `python`, `csharp`); a change
to an independent pack under `packs/` runs only `packs` (ADR-0069); a change to only the root
`README.md`, `CHANGELOG.md`, `CONTRIBUTING.md`, `AGENTS.md` or `CLAUDE.md` runs no lane. A shared
path (`fixtures/`, `spec/`, `scripts/` with the map included, `.github/`, `agent-context/`,
anything under `docs/`, which port tests read, or any path no rule claims) adds `ts-fast` only.
The pull request checks run every language for a shared path, so a break it causes in another
language shows up there; use `MO_CI_FULL=1` to look for it first. When the selector cannot tell
what changed (no base, a git failure, a broken map) it runs every lane.
It never runs `gates` (`--only gates` does, on every change) and
never the docker half, so a change confined to the Java port skips the Java docker
integration suites, which `pr-ci.yml` and the full run cover. When more than one port
is selected their lanes run in parallel, as the full run's do, so a change is never slower
than the full run; one port runs serially. Mutation testing is as before: diff-scoped inside
`ts-fast`. `MO_CI_FULL=1 scripts/ci-local.sh --affected` forces every lane,
`MO_CI_AFFECTED_BASE=<ref>` picks the base, and `scripts/ci-select-lanes.sh [<ref>]` explains
a selection without running anything. The flagless run above is unchanged and is what
[releases](docs/RELEASING.md) use. The same map drives `pr-ci.yml`'s port detection,
where a shared path selects every port, and
`scripts/test-ci-lane-selection.sh` (in the `gates` lane) pins what each kind of change selects.

The full run does its tree-writing steps first (install, the drift gates, one workspace
build), then runs the rest as parallel lanes: at most `MO_CI_JOBS` at once, default 3. Each
lane's output prints as one block when the lane finishes, so lanes never interleave. The
summary gives every step's time, the slowest steps and each lane's wall time. A waiting lane
starts only while the machine has `MO_CI_LANE_MIN_FREE_MB` of memory available (default
8192, plus as much again for each lane started in the last 30 seconds; `0` turns it off), so
a run on a busy machine queues its lanes. Without that check the run drove the machine down
to the out-of-memory killer, and a killed test host looked like a test crash.
`scripts/test-ci-lane-memory.sh` (in the `gates` lane) pins the rule. One checkout runs one
`scripts/ci-local.sh` at a time: a second run started while the first is going refuses and
names the first, because two runs rebuild `server/java` and `server/rust` under each other and
fail each other's lanes. Sibling worktrees are separate checkouts and run side by side.
A run killed mid-claim can leave its lock directory `mo-ci-local.claim.lock` in the worktree's
git directory; remove it by hand if a later run refuses on a lock. `scripts/test-ci-checkout-claim.sh`
(in the `gates` lane) pins that. `--quick` and
`--only` run serially.

One setting limits the processor cores a run uses: `MO_CI_CPUS`, default 8, never more than the
machine has. Lanes that run together split it (3, 3 and 2 of 8), a lane that ends gives its
share back, and a step that runs alone gets all of it. The share sets the worker counts of
pytest-xdist, `bun test --parallel`, Stryker, the JVM integration modules' surefire forks,
Cargo, .NET and Maven. `MO_CI_PY_WORKERS` (at most 8 by default), `MO_CI_TS_WORKERS` (6),
`MO_CI_JVM_FORKS` (3) and `MO_CI_JOBS` still win when you set them, even past the limit. On
GitHub's runners there is no limit unless `MO_CI_CPUS` is set. The header of
`scripts/ci-local.sh` lists every tool the share reaches, and `scripts/test-ci-cpu-budget.sh`
(in the `gates` lane) pins the split.

`MO_CI_TS_TIMEOUT_S` (default 1500) is the time limit on the TypeScript integration suite; past it
the run is killed and fails with a message, so a hung Bun worker cannot hold the lane until the CI
job limit. The limit needs GNU `timeout` and is skipped where it is absent.

`MO_CI_METRICS_DIR` records each conformance runner's time and
memory; see [`scripts/bench-load/README.md`](scripts/bench-load/README.md#conformance-run-times-and-memory).

It SKIPS (loudly, not silently) any port whose toolchain (bun/dotnet/uv/mvn) isn't
installed. [sccache](https://github.com/mozilla/sccache) is optional: when it is installed, the
Rust lane keeps compiled crates in `~/.cache/metaobjects-ci/sccache` (at most 10 GB), so another
checkout of the repository reuses them. Without it the lane says so and compiles everything, also
under `--strict-toolchains`. The `.githooks/pre-push` hook additionally runs the identity guard (the
author and committer of every outgoing commit against the private denylist; not skipped by
`SKIP_TS_TYPECHECK=1`), the TS build+typecheck gate and a Java pom-version drift guard on
every push (activate hooks once per clone: `git config core.hooksPath .githooks`).

If you drive changes through the no-mistakes validation gate, `.no-mistakes.yaml` pins its
`test` step to `bun install && bun run build` (no language test suites) and its `lint` step to
`scripts/ci-local.sh --only gates --strict-toolchains`, split so the gates run after the build.
Run the narrow tests of the changed files and the type check first; `pr-ci.yml` on GitHub is the
full test and runs every affected suite on the pull request, with the docker suites and, for a
shared path, every language, where branch protection requires it to merge into `main` and
`release/1.3`. `--strict-toolchains` promotes a SKIP to a FAIL, so a gate host missing a toolchain
cannot report green. Those commands are read from the **default branch**, so editing them on a
feature branch has no effect until it merges.

## Releasing

Maintainers only — see [docs/RELEASING.md](docs/RELEASING.md).

## License

By contributing, you agree your contributions are licensed under the project's
[Apache License 2.0](LICENSE).
