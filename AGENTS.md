# MetaObjects — Claude Context

## What this project is

MetaObjects is a **cross-language metadata standard** for declaring typed entity models that drive code generation, runtime metadata access, and drift detection — across TypeScript, C#, Java, Python, Kotlin (JVM via `metadata-ktx` + `codegen-kotlin`), and Rust (ADR-0065).

The metamodel is the **durable spine**; generated code is **regenerated output** with **no proprietary runtime** (generated entity/model code imports nothing from MetaObjects; optional REST, prompt, client, and runtime tiers import ordinary Apache-2.0 packages). If `@metaobjectsdev/*` disappears tomorrow, you keep working code.

**Core vs helpers (ADR-0034 Amendments 3 and 11).** Only the core is a product promise: the metamodel, loader, canonical format and registry; store-neutral contracts (expected schema and guarded update, ADR-0066 §6); drift gates (`meta verify`); prompt render and reply parser; and the conformance corpora holding every port to them. Store-specific code and every code generator are **supported helpers** (capability parity across ports, fixed in the reference when wrong). **Generated code is real code**: run as shipped, extend through hooks, or eject and own (`meta eject` / `metaobjects eject` / `mvn metaobjects:eject` / `dotnet meta eject` / `cargo meta eject`; `meta gen --list` marks `package-only` exceptions). Mechanical test: what the tool guarantees as a contract is core; what it writes into your repo or a store is a helper. **When you find a generator defect, fix the reference; do not describe it as a broken core guarantee.** Before changing the core/helper boundary or eject rules, read [`spec/decisions/ADR-0034-codegen-scaffold-and-own.md`](spec/decisions/ADR-0034-codegen-scaffold-and-own.md).

## Six pillars

Before changing pillar scope, port parity, or maturity claims, read [`docs/project-status.md#six-pillars`](docs/project-status.md#six-pillars).

1. **Codegen** *(reference helpers, ejectable in every port)* — emits per-language code across all six ports; three-way merge regen is TS-only.
2. **Runtime metadata** — loads metadata at runtime for dynamic CRUD, validation, UIs, and LLM tools (TS/Python/Java/Kotlin; C# runtime metadata is on the roadmap).
3. **Drift detection** — `meta verify` catches code, prompt-template, parser, and schema drift against the model.
4. **Prompt construction** — typed payload projections, external templates, deterministic render, `verify`, and tolerant `extract` parsers (`@responseRef`; `template.output` is outbound-only, ADR-0052) ship in all six ports. Before editing prompts, read `docs/superpowers/specs/2026-05-22-fr-004-cross-language-prompt-construction-design.md`.
5. **Requirements and testing** — `requirement.functional` / `requirement.architectural` with resolved `@implementedBy`, `verify`, and `requirement-tests` ship in all six ports (seven authoring-lint advisories are TS-only; writable-entity projects with no requirements get `WARN_REQUIREMENT_LEDGER_EMPTY`, ADR-0057). Before touching fit-assessment (`requirement.*` must not move verdicts there), read `docs/superpowers/specs/2026-07-12-metaobjects-fit-assessment-maintainer-notes.md`; before changing requirement rules, read [`docs/features/requirements.md`](docs/features/requirements.md).
6. **Libraries** — layered, opt-in metadata packages (`"libraries": ["iam"]`); core is inert (no `source.rdb`), `meta eject <library>` is the expected copy mode (keeping it in `libraries` fails with `ERR_LIBRARY_PACKAGE_COLLISION`), and object coverage activates on adopter-authored requirements only. Before changing libraries, read [`docs/features/libraries.md`](docs/features/libraries.md).

## Status

Released versions live in [`CHANGELOG.md`](CHANGELOG.md) and [`examples/showcase/site-payload.json`](examples/showcase/site-payload.json) (latest `1.4.1` / Maven `8.4.1`; merged tree `metamodelVersion` `1.5`).
Conformance: `fixtures/conformance/` (724 fixtures; 67 shared corpora in total) — before changing conformance claims or checking port matrices, read [`docs/CONFORMANCE.md`](docs/CONFORMANCE.md).
Before checking per-port capabilities, shipped features, or the last-refreshed date, read [`docs/project-status.md#status`](docs/project-status.md#status).
Before cutting a release or judging a lagging registry version (information, not drift), read [`docs/RELEASING.md#versioning-policy`](docs/RELEASING.md#versioning-policy).
Before proposing a waiting gate, read [`docs/1.0-readiness.md`](docs/1.0-readiness.md) and [`ADR-0035`](spec/decisions/ADR-0035-one-zero-stability-commitment-and-version-unification.md) Amendment 3 — never reintroduce a waiting gate in any form.

## Public repository hygiene

**This repository is PUBLIC.** Never commit references to other/private projects or to a developer's local environment. In any committed file — specs, plans, code, docs, fixtures — before every commit:

- **No other-project names.** Do not name private or sibling consumer projects. Use generic terms: "a downstream consumer", "the reference web consumer", "a C# adopter", "a sibling project".
- **No absolute local paths.** Never commit a developer's home path (e.g. `/home/<user>/…` or a `~/`-rooted path). Use repo-relative paths or placeholders (`<repo-root>`, `<consumer-repo>`) in command examples.
- **Scan the staged diff** for both of the above and genericize anything found before committing.

A local pre-commit hook enforces this (`.githooks/pre-commit`). The committed hook names **no** private project: it enforces generic structural patterns (absolute home paths) and loads a private-name denylist from a path you configure (kept in a private repo, never here). One-time per clone:

```
git config core.hooksPath .githooks
git config hooks.denyListPath /path/to/your/private/denylist.txt
```

It blocks commits whose added lines match (`git commit --no-verify` bypasses, discouraged). No address is exempt. Guard a new private name by editing that private denylist (single source of truth) — never add real names to this public repo or the committed hook.

**Pre-push typecheck gate** (`.githooks/pre-push`, same `core.hooksPath`): `bun test`
transpiles per-file and does NOT typecheck, so type-broken code can ship green on the
test suite while `bun run typecheck` — the same check `scripts/ci-local.sh`
runs — goes red, and a direct admin push to `main` bypasses branch protection. This hook closes that hole locally: when a push touches
`server/typescript/` or `client/web/`, it runs that same `bun run build && bun run
typecheck` pair (the root scripts, which name core's workspace directories so a pack under
`packs/` is never in them — ADR-0069) and **blocks the push when it is red** (~6s on a clean tree;
skipped entirely for non-TS pushes). Bypass in an emergency with `git push --no-verify`
or `SKIP_TS_TYPECHECK=1 git push`.

**GitHub Actions is ENABLED (re-enabled 2026-09-20, and it stays on).** It was off from
2026-09-16, and a good deal of the prose below was written for that period — read any claim
that "nothing fires" as history. It came back because **NuGet cannot be published without
it**: `publish-csharp.yml` uses Trusted Publishing (OIDC), and the short-lived key is minted
by `id-token: write` INSIDE a workflow run. There is no long-lived NuGet key to publish with
locally — only a `NUGET_USER` username. npm, PyPI, NuGet and Maven Central each publish from their
`publish-*.yml` workflow, which no tag starts and which refuses to run without the owner's yes to the
exact version (`owner_yes`). `scripts/publish-release.mjs <version> --owner-yes <version>` starts them
all, publishes the crates and the validated Maven Central deployment, and tags: read
[`docs/RELEASING.md`](docs/RELEASING.md#the-owners-yes). Never give that yes yourself.
`publish-python.yml` and `publish-java.yml` take no version override, so they publish the committed version;
`publish-csharp.yml` has a `version` input, and `publish-npm.yml` a `candidate` input that makes an `X.Y.Z-rc.N` for the npm tag `rc`.
(To toggle it: `gh api -X PUT repos/<owner>/<repo>/actions/permissions -F enabled=true` — `-F`
for a TYPED boolean, since `-f` sends the string `"true"` and 422s.)

**`pr-ci` on GitHub is the full test and is required to merge**, while `scripts/ci-local.sh`
is the single definition of the hosted checks — every check workflow in `.github/workflows/` is a
thin wrapper that calls it. Before a pull request, run the narrow tests of the changed files, the
type check, and `scripts/ci-local.sh --only gates`. `--quick` (`hygiene.yml` in full plus the
TypeScript half of `conformance.yml`), `--affected` (the affected language suites without docker)
and the flagless full run (adding the C#/Java/Kotlin/Python conformance lanes, the Java reactor,
the `packs` lane per ADR-0069 and `integration-tests.yml`'s Testcontainers matrix — used before a
tag) stay available as local options; `MO_CI_LIST_ONLY=1 scripts/ci-local.sh [flags]` prints what
a selection would run without running it. The no-mistakes validation gate — see `.no-mistakes.yaml`
— has a `test` command that builds the TypeScript workspace (`bun install && bun run build`, no
language test suites) and a `lint` command that runs `--only gates`. `pr-ci.yml` runs the full
suites on the pull request, with docker and, for a shared path, every language; branch protection
requires it to merge. That file is read from the **default branch**, so it does nothing until it is
merged to `main`.

**`leak-scan` is hosted again.** The protection on `main` and `release/1.3` requires it and `pr-ci`, and `hygiene.yml`
is the only thing that publishes `leak-scan` — so while Actions was off, nothing could merge. Rather than
weaken the rule, `scripts/publish-leak-scan-status.sh` runs `.githooks/leak-scan.sh` and reports
that exact result as the `leak-scan` commit status, bound to the SHA it scanned. With Actions on
you do NOT need it; keep it for the next time Actions is off, and for a direct admin push to
`main` (which bypasses branch protection and so never gets a PR's hosted scan). It publishes the
real verdict only — a failed scan publishes `failure` — and refuses outright on a dirty tree, on
a HEAD that moved mid-scan, or with no credential. A status it published is a LOCAL scan, and its
description says so on the PR page.

**Lane selection is "not known-green", not "affected"** (`scripts/ci-ports-to-run.sh`).
This is how `local-ci.yml` chooses its lanes, and with Actions back on it is live again.
The selector unions the ports this push touched (`scripts/ci-affected-ports.sh`) with
the ports whose *newest* verdict on `main` is not a success, read from the workflow's
own run history — so a stale red lane gets **re-run**, not merely reported. Affected
alone has a hole that bit during the 1.0.1 cut: five lanes failed, the next commit was
docs-only, its run skipped every code lane and reported green, and the red sat
unverified under a green tip. `skipped` is walked past (it describes the selection, not
the code); anything that is not `success` — `cancelled` included — and any lane with no
verdict in the window counts as not-green, because the selector may only ever widen.
Both selector scripts are tested by the `ci lane selection` gate in the `gates` lane,
which also asserts the lane→port map against the workflow's real job list.

## Monorepo layout

Organized by deployment target → language/platform → framework integration:

```
metaobjects/
├── spec/                          # canonical metamodel docs (target-agnostic)
├── fixtures/conformance/          # cross-language test fixtures
├── server/                        # runs on a server
│   └── typescript/  java/  python/  csharp/  rust/ (ADR-0065)
└── client/                        # runs on an end-user device
    ├── web/                       # browser (universal TS client for ALL backends)
    └── ios/  android/             # future
```

**TypeScript has two roles**: `server/typescript/` is a peer backend port; `client/web/` is the universal browser client consumed by all backends. New packages go by target → language → framework (e.g. `server/typescript/packages/...`, `client/web/packages/angular/`).

## TS package layout

- **Server-side** (`server/typescript/packages/`): `metadata` (loader/types/constants), `render` (Mustache/Jinja/extract), `codegen-ts` (neutral TS engine), `codegen-ts-react` (forms/records/screens), `codegen-ts-tanstack` (hooks/grids/routes), `docs-site` (model explorer), `runtime-ts` (Kysely/Drizzle/Fastify), `migrate-ts` (migrations), `sdk` (sources/paths), `cli` (binary `meta`).
- **Client-side** (`client/web/packages/`, zero Node-only deps): `runtime-web` (framework-agnostic core: currency, filter-qs, `EntityFetcher`, `GridConfig`), `react` (`useEntityForm`, `<CurrencyInput>`), `tanstack` (`EntityFetcherProvider`, `<EntityGrid>`).
- **Two-package split & no per-framework promise:** First-party browser integrations pair a server-side codegen package with a browser runtime package; the two Angular packages (`angular/`, `codegen-ts-angular/` on `0.6.x`) are **not published — source-only by decision** (ADR-0048) and must not be swept into lockstep releases. Any other framework is reached by ejecting and retargeting generators (FR-040). Before editing client packages or wiring `metaobjects.config.ts` / React imports, read [`docs/ports/typescript-client.md#architecture-two-package-pattern`](docs/ports/typescript-client.md#architecture-two-package-pattern).

## Other conventions

- **TS runtime**: Bun-first for development (zero-config TS, native test runner). Node-compatible for distribution; users install via npm/pnpm/bun without lock-in to Bun's runtime.
- **Module system**: ESM only. No CommonJS, no transpile step required.
- **Storage format**: JSON files in `metaobjects/meta.<concept>.json` at project root. `.metaobjects/.gen-state/` holds the codegen merge base: snapshot **bodies are gitignored**, but **`.hashes/` (one file per model package) MUST BE COMMITTED** — one hash per generated path, the only thing that lets `meta gen` tell "what I wrote" from "somebody edited this" on another machine. Ignore it and a fresh clone or CI runner silently overwrites hand edits; commit it and an edited file merges against output rebuilt from HEAD, or refuses by name when that cannot be proved.
- **Codegen substrate**: the code writer (`codegen-ts/src/writer/`, ADR-0063) for greenfield emit, ts-morph for in-place edits, no formatter in generation (the generator's writer lays out the text, ADR-0063), `git merge-file --diff3` for hand-edit-preserving regen.
- **Runtime substrate**: Kysely for TS (user-provided connection, async-only).
- **Migration substrate**: Postgres + SQLite for TS v0.3.
- **Metadata location**: resolved via `resolveCollection()` (`@metaobjectsdev/sdk`) — the single authority. `metaobjects/` is the **default value of `sources`** and nothing else: no other module, command or user-facing message may assert that a directory of that name exists or is where metadata lives. Enforced by `server/typescript/packages/sdk/test/no-hardcoded-metadata-dir.test.ts` (allowlist of seven entries, each requiring a written reason). Before touching metadata discovery or `sources`, read [`docs/features/metadata-sources.md`](docs/features/metadata-sources.md).

## Explicitly out of scope

- A custom DSL. Plain typed metadata only — Wasp's seven-year DSL-tax is the cautionary tale.
- A spec-driven workflow like Kiro / Spec Kit. Humans don't author rich specs; Claude proposes metadata, humans review.
- A proprietary runtime. Generated entity and model code runs without MetaObjects installed; the tiers that do import a MetaObjects package (REST helpers, prompt render and extract, the web client, the runtime pillar) import normal Apache-2.0, language-native packages.
- A prompt-to-app builder (not Lovable, Bolt, or v0). MetaObjects generates entity-shaped boilerplate; users hand-write the interesting business logic.
- Replacing CLAUDE.md, cursor rules, or other prompt-engineering surfaces — MetaObjects complements them.
- An LLM provider. The MCP integration is model-agnostic.
- An AI agent platform. (Codegen Inc. died Jan 2026 trying that.)

## Working with Claude on this project

- For new features or non-trivial changes, prefer the **brainstorming → plan → implementation** flow. Don't jump to implementation without a plan.
- Entity records are **prescriptive** (drive codegen + runtime). The other record types (decision, principle, convention, glossary, failure) are **descriptive** (supporting context for reasoning).
- Confidence and provenance are first-class on memory records. Bias toward under-flagging on drift checks (false-positive rate >15% is a kill criterion).
- Templates are user-owned plain TS. Change a generated file through the model or its generator: `meta gen` merges a hand edit, but `meta verify --codegen` reports it, and fails on it if `verify.handEdits` is `fail`.
- TDD discipline throughout implementation.
- **Cross-language conformance fixtures** live at `fixtures/conformance/`. Adding new metamodel behavior means adding a conformance fixture so every language port automatically verifies it. Before adding or changing fixtures, read [`spec/conformance-tests.md`](spec/conformance-tests.md).

## File organization

**Default convention**: one file per domain concept (`meta.<concept>.json`, declaring `package` under `metadata.root`) under `metaobjects/`, which is only the default value of `sources` in `.metaobjects/config.json` (`"sources": []` takes the default). Projections (`object.projection` with read-only `source.rdb @kind`) live inline with their base entity; shared abstract bases (`BaseEntity`) live in `meta.common.json` and are inherited via `extends: "BaseEntity"`.

```
project-root/
├── metaobjects/                  # VISIBLE — entity declarations (meta.common.json, meta.<domain>.json)
├── .metaobjects/                 # HIDDEN — config.json + .gen-state/ (.hashes/ COMMITTED, bodies gitignored)
└── metaobjects.config.ts         # runtime config
```

**Optional layered overlays:** default to single-file-per-domain. When splitting UI/DB overlays across files sharing the same `package` and object `name`, top-level overlay declarations **must carry `overlay: true`** so a renamed/removed base fails with `ERR_OVERLAY_NO_TARGET` instead of silently creating a second object. Before splitting metadata into overlay files, read [`docs/design-principles.md#optional-layered-overlay-pattern`](docs/design-principles.md#optional-layered-overlay-pattern) and [`docs/features/metadata-dependencies.md`](docs/features/metadata-dependencies.md).

## URL prefix policy

`apiPrefix` in `metaobjects.config.ts` is a **server** fact: it is where the generated routes
mount, and codegen bakes it in, because the code that registers `/api/customers` *is* the
server.

```ts
export default defineConfig({
  apiPrefix: "/api",        // generated routes mount under /api
});
```

It does **not** reach the browser. A client's base URL is a DEPLOYMENT fact — one bundle may be
served against a separate API host, a dev proxy, a preview environment or an SSR pass — so it is
supplied at runtime by the provider, not stamped into the entity descriptor:

```tsx
<EntityFetcherProvider fetcher={fetcher} baseUrl="/api">
```

`baseUrl` is optional and defaults to `""`, which is right for the `apiPrefix: ""` scaffold and
a trap for everyone else: omitting it drops the prefix from every generated hook and compiles
clean. `meta verify` advises when `apiPrefix` is non-empty and a provider passes no `baseUrl`.

## Codegen architecture (Vite-style plugins)

`@metaobjectsdev/codegen-ts` follows a Vite-style plugin model: every emitter implements
`Generator`, and generators compose rather than inherit.

Before changing generators, plugin ordering, or hand-edit-preserving regeneration, read
[`.claude/rules/codegen-architecture.md`](.claude/rules/codegen-architecture.md) (auto-loads on
`packages/**`, `templates/**`, `**/codegen/**`, and the codegen conformance fixtures).

## Cross-language porting

Every language port must preserve the metamodel subtype vocabularies, filter operators and
attribute contracts **identically**. The `registry-conformance` gate
(`fixtures/registry-conformance/`) is what proves it — a port is not correct because it compiles,
it is correct because the conformance corpus passes.

Before porting or changing cross-language contracts, read the vocabulary tables, retired pre-v2
subtypes, and per-contract traps in
[`.claude/rules/cross-language-porting.md`](.claude/rules/cross-language-porting.md) (auto-loads on
`server/{csharp,java,python,rust,typescript}/**`, `client/web/**`, `spec/**`, `fixtures/**conformance**/**`,
`docs/ports/**`), and per-language notes in [`docs/ports/`](docs/ports/).

## Design judgment (durable principles)

Apply these every time. Before making a metamodel, release, or cross-port design call, read the full reasoning and worked tests in [`docs/design-principles.md`](docs/design-principles.md).

- **Metamodel vocabulary follows ONE semantic-behavior test (ADR-0037).** Derivable → codegen; physical-only → `@dbColumnType`; own native type/behavior/attrs → subtype; structural variant → `@kind`; modifier/validator/config → attribute (no same-name overloads); **new vocabulary goes in its own provider pack, never in `metaobjects-core-types`**. Before adding vocabulary, read [ADR-0037](spec/decisions/ADR-0037-metamodel-vocabulary-expansion-decision-framework.md) and [GOVERNANCE.md](GOVERNANCE.md#extension-packs-and-the-core-metamodel).
- **Each port defaults to its own language's standard behaviour; identical cross-port output is opt-in.** Do not standardize a port's default serializer for conformance convenience; pin wire settings (`"wire": {...}`) in project/corpus config. Before changing defaults, read [ADR-0019](spec/decisions/ADR-0019-runtime-return-type-contract.md) Amendment 2.
- **New packaged content must pass five tests.** Common across apps, model-shaped, idiomatic in all ports, no copyleft/commercial default dep, ships `preview` until externally drift-gated. Before proposing packaged content, read "What belongs in MetaObjects" in [libraries.md](docs/features/libraries.md).
- **Pattern-derivable from metadata = codegen, never hand-code.** Generate everything metadata describes; hand-write only what metadata cannot express. Before proposing hand-written boilerplate, read [design-principles.md](docs/design-principles.md).
- **A release delivers a capability whole; adopters adopt it once.** Never split one capability across minor releases to meet a date, and never use `Experimental` to excuse a foreseeable redo. Before scoping a release, read [design-principles.md](docs/design-principles.md).
- **Study reference implementations for subtle pipeline behavior; don't re-derive from spec.** When porting loader, parser, super resolution, overlays, or registry lifecycle, read existing implementations first.
- **"Validated by spike" ≠ "right design".** Always weigh UX cost alongside whether a spike passes a test.
- **NEVER call `own*()` accessors by default — resolving/effective is the default; `own` breaks `extends` (ADR-0039).** Use `own*()` only for declared-here subclass emit, metamodel-internal own-mode walks, or `@dbColumnType`, with a comment naming the sanctioned case (watch naming inversion: Python `attr()` is OWN, TS `attr()` resolves). Before calling `own*()`, read [ADR-0039](spec/decisions/ADR-0039-own-accessor-discipline.md).
- **The loader rule: the loader refuses what is invalid for the model; a limit of one generator is that generator's error.** Refuse in the loader only what is ambiguous or contradictory on its own (with a fixture in every port). Before adding a loader refusal, read [GOVERNANCE.md](GOVERNANCE.md#the-loader-rule).
- **Bind metadata→native types at build time, never runtime reflection.** Never use `Class.forName`/`Type.GetType`/`importlib`; emit static imports or a generated FQN registry. Before designing type binding, read [ADR-0001](spec/decisions/ADR-0001-cross-language-type-binding.md).
- **Record significant cross-cutting decisions as ADRs.** Consult `spec/decisions/` before changing a cross-language contract and add an ADR when making one.
- **Strict metadata provenance — never invent a metamodel attribute (ADR-0023).** Every accepted attribute must come from a registered provider and a `registry-conformance` fixture after proving it cannot be derived and getting explicit human agreement (`attr.properties` is the escape hatch). Before adding an attribute, read [ADR-0023](spec/decisions/ADR-0023-strict-metadata-provenance.md).

## Coding discipline (TS)

- **Named constants for metamodel strings — always.** Type names, subtype names, reserved JSON keys, special attribute names, structural separators, and wildcards live in per-concern `*-constants.ts` modules under `packages/metadata/src/`, barreled into `@metaobjectsdev/metadata/constants` — import from there and use them. (`packages/metadata/src/constants.ts` holds no constants.)
- **Use `as const` arrays + type unions** for closed sets (e.g., `FIELD_SUBTYPES = [...] as const; type FieldSubType = (typeof FIELD_SUBTYPES)[number]`).
- **String literals OK only for**: error message text, instance/entity names that are user data, and test data values that aren't metamodel-level concepts.
- **No backwards-compat hacks.**
- **No `any` escape hatches.** Use `unknown` and narrow.
- **Never `instanceof` a metadata node from another package.** Cross-package code (`codegen-ts`, `migrate-ts`, `runtime-ts`, `cli`) must identify nodes with the guards `@metaobjectsdev/metadata` exports (`isMetaRoot`, `isMetaObject`, `isMetaField`, `isMetaSource`, `isWritableSource`, `isReadOnlySource`), never `x instanceof MetaSource`. Two copies of `@metaobjectsdev/metadata` in one process make `instanceof` return `false` **silently** (codegen emits nothing; `meta migrate` proposes `DROP TABLE`). Sites **inside** `metadata` are immune and may keep `instanceof`. Before touching cross-package node checks, read `server/typescript/packages/metadata/src/shared/node-guards.ts`.

## Useful commands

```
meta init                             # scaffold metaobjects/, .metaobjects/, codegen/generators/, metaobjects.config.ts, .gitignore
meta gen [<entity>...]                # codegen: render templates → format → three-way merge → write
meta gen --dry-run                    # preview without writing
meta eject <generator> [--list]       # copy a reference generator into the repo to own (FR-040)
meta migrate                          # diff metadata vs DB schema; emit migration SQL
meta migrate --dry-run                # preview without writing migration file
meta migrate apply-pending            # replay the committed chain against --db (no diff, no metadata)
meta verify --codegen --templates     # drift gates: generated code and docs pages, prompt bodies
meta verify --db | --replay           # schema drift vs a live DB | the chain applies to an empty one
meta gen --generators docs-site,api-docs # only these declared entries; docs are generators (docsSiteFile(), apiDocsFile(), agentDocsFile(), ...)
meta upgrade --apply                  # rewrite metadata a retirement made illegal
meta types [<type>] --format json|toon # what vocabulary this build actually registers
meta fmt [<file>...] [--check]        # rewrite metadata into canonical form; --check lists drift (#304)
```

The above is the **Node `meta`** (schema commands + TS codegen). Each non-TS port runs
codegen through its own build tool — `dotnet meta gen`/`verify` (C#),
`mvn metaobjects:generate`/`:verify` (Java/Kotlin), `metaobjects gen`/`verify`
(Python), `cargo meta gen`/`verify`/`eject` (Rust). The schema commands (`schema`, `migrate`, `verify --db`) are Node-`meta`-only;
`meta migrate` is the reference migration helper, one option beside each language's own
tool. `fmt` runs locally in TypeScript, C# (`dotnet meta fmt`), Java/Kotlin (`mvn metaobjects:fmt`), and Python (`metaobjects fmt`), not Rust. Before changing CLI commands or subverbs, read the full matrix in [`docs/features/cli.md`](docs/features/cli.md) (ADR-0015).

## Running tests

The Bun workspace root is the **repository root** (`/package.json`), which globs `server/typescript/packages/*`, `client/web/packages/*`, `examples/dynamic-grid`, `examples/lists-and-pages`, and `packs/*/typescript` (the independent packs, ADR-0069). Java/Python/C#/Rust live outside the JS workspace (not globbed). Run `bun install` **once at the repo root**. Run `bun test` **scoped** — `cd server/typescript && bun test` for the server suite (this also picks up `server/typescript/bunfig.toml`'s test preload), and per-package for `client/web`. **Never run a bare `bun test` at the repo root**: it walks `java/`, `python/`, `csharp/`, `rust/`, `packs/`, and `fixtures/` looking for test files, turning a fast per-package run into many minutes.

```
bun install                                        # once, at the repo root
cd server/typescript && bun test                   # server suite (per-package; a bare run over the whole server suite now exceeds 5 min — scope it)
cd client/web/packages/<pkg> && bun test           # a single client package
bun run typecheck                                  # core's workspace (not packs/), from repo root
bun run build                                      # core's workspace (not packs/), from repo root
```

## How to contribute

PRs welcome. When contributing:

- Follow the TDD discipline: write tests first, then implementation.
- Use named constants for all metamodel strings — never inline `"field"`, `"object"`, etc.
- No `any` — use `unknown` and narrow.
- Run `bun test` in the relevant package before opening a PR. All tests must pass.
- For cross-language changes, ensure the wire format and vocabulary are preserved exactly.
- Look at existing generator implementations before adding a new one — the pattern is intentionally consistent.

For significant new features or architectural changes, open an issue first to discuss the approach.

**Publishing:** Before iterating an unreleased change against a downstream project, read [`docs/features/prerelease.md`](docs/features/prerelease.md) (`bun run prerelease:publish`). Before cutting a public release, read [`docs/RELEASING.md`](docs/RELEASING.md).

**Never hardcode the npm publish set.** Every publish path (`scripts/release.mjs`, `.github/workflows/publish-npm.yml`, and any new path) must read `scripts/publish-set.mjs`, and adding a lockstep package requires an explicit `TIER_ORDER` entry (gated by `publish-set parity` and `check-publish-intent.sh`). Before touching publish scripts or package manifests, read [`docs/RELEASING.md#what-gets-published`](docs/RELEASING.md#what-gets-published).

## Roadmap pointer

Current and planned library work is tracked as GitHub issues labelled `FR` (status and target release live there, since 2026-10-02); before planning roadmap work, read [`spec/roadmap.md`](spec/roadmap.md) for direction and the FR index. (Consumer-adoption validation and the application-level prompt-pillar consolidation are pursued in adopter projects, not tracked in this repo.)

## Open questions

- [TECHNICAL] Field-type → Drizzle-column-type mapping table (needed for complete TS codegen coverage).

Before proposing jOOQ for OMDB or revisiting closed OMDB engine-debt / `expected-warnings.json` questions, read [`docs/project-status.md#closed-questions`](docs/project-status.md#closed-questions).

## Disk I/O: keep throwaway data off the drives

Test databases, sandboxes and temp files must not wear out the developer's drives.

- **Throwaway data goes in RAM.** Put scratch files, mutation-testing sandboxes (Stryker
`tempDirName`) and test-only temp directories under `$DEV_SCRATCH` (fall back to the system temp
directory when it is unset). Delete what you create when the run ends.
- **Test databases run on a capped tmpfs at the image's `VOLUME` path** (`postgres:18*`:
`/var/lib/postgresql`; `postgres:16/17` and `pgvector:*-pg17`: `/var/lib/postgresql/data`;
`mysql:8*`: `/var/lib/mysql`; check others with `docker image inspect -f '{{json .Config.Volumes}}'`),
`size=2g`, with Postgres durability off: `-c fsync=off -c synchronous_commit=off -c full_page_writes=off`.
- **Every container you start, you remove.** Use `docker run --rm`, Testcontainers with Ryuk enabled,
or explicit teardown in a `finally`/`trap`. Never leave a hand-started database running after your
task. A database you mean to keep gets the label `dev.keep=true`.
- **Generators and tools never rewrite a file whose bytes did not change**, write any manifest once per
run (not once per file), and verify drift in memory rather than by rendering everything to a temp
directory.
- Run the tests for what you changed, once. Run the full suite once at the end, unless GitHub runs the full tests on the PR. Don't benchmark, compare old and new, or re-run passing tests unless the task or the project's own rules ask. For a bug that is hard to reproduce, or a risky change like a migration, check as much as you need to. Before a PR, run the narrow tests of the changed files, the type check, and
`scripts/ci-local.sh --only gates` — `pr-ci` on GitHub runs the full suite once.
- **No background processes outlive the task.** Kill test watchers, dev servers and sandboxes you
started before you finish.

Project specifics: test databases start in the TypeScript `integration-tests` package (`src/postgres-container.ts`, `src/mysql-container.ts`, `src/cube-container.ts`, sharing `src/throwaway.ts`), the Python `tests/integration/` launchers (`postgres_container.py`, `mysql_container.py`, `throwaway.py`), the C# `MetaObjects.IntegrationTests/Runner/PostgresContainer.cs`, the Java and Kotlin Testcontainers `PostgresContainer` classes under `server/java/integration-tests*`, and the services and sidecars in `.github/workflows/integration-tests.yml` and `local-ci.yml`.
