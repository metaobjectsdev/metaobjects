# dependency-conformance

Pins how FR-023 metadata dependencies (declared in `.metaobjects/config.json`,
resolved via a manifest + lock + committed snapshot) resolve, are excluded by
default from codegen/migrate selection unless explicitly included, overlay,
and fail — across every port. Every port's runner reads THIS file; there is
no per-port fixture.

## Shape

```
cases.json          # { cases: [ { name, tree, treeFiles?, config, lock?,
                     #             resolveFrom?, expectFiles?, expectImported?,
                     #             expectSelected?, expectMigrateGoverned?,
                     #             expectLoadError?, expectErrorFiles?, expectError?,
                     #             expectLedger?, expectCoverageMeasured?,
                     #             expectRules?,
                     #             expectGenerated?, expectNotGenerated?,
                     #             expectGenerateError?,
                     #             expectCheck? } ] }
transport-cases.json # the npm / python / maven / nuget transport arm (Node `meta deps sync` only — see below)
README.md
artifacts/           # pinned dependency artifacts, referenced by cases via `treeFiles`
  acme-common-v1.json
  acme-common-v1-requirements.json
  acme-common-v1-rules.json
  acme-common-v1-widened.json
  acme-common-v2-email-removed.json
  acme-shapes-v1.json
```

## Case schema

```jsonc
{ "cases": [ {
  "name": "…",                       // kebab-case, the contract
  "tree": { "<rel path>": "<content>" },          // materialized under a fresh temp root
  "treeFiles": { "<rel path>": "artifacts/<file>" },  // OPTIONAL: copied byte-for-byte from the corpus dir
  "config": { … } | null,            // written to <resolveFrom>/.metaobjects/config.json
  "lock": { … },                     // OPTIONAL: written to <resolveFrom>/.metaobjects/deps.lock.json
  "resolveFrom": ".",                // OPTIONAL
  "expectFiles": ["…"],              // unordered set, project-root-relative (resolution arm)
  "expectImported": ["<fqn>"],       // OPTIONAL: the EXHAUSTIVE set, over every loaded top-level
                                     // object, for which collection.imported(fqn) is true
  "expectSelected": ["<fqn>"],       // OPTIONAL: the EXHAUSTIVE set, over every loaded top-level
                                     // object, for which collection.inScope(fqn) is true
  "expectMigrateGoverned": ["<fqn>"], // OPTIONAL: the EXHAUSTIVE set, over every loaded top-level
                                     // object, for which collection.inMigrateScope admits it
                                     // (undefined inMigrateScope admits everything)
  "expectLoadError": "ERR_*",        // OPTIONAL: the collection resolves, then LOADING it fails with this code
  "expectErrorFiles": ["dep:…"],     // OPTIONAL with expectLoadError: source.files[0] of the first error
  "expectLedger": { "<pkg>::<path>": "<status>" }, // OPTIONAL: the LEDGER arm, EXHAUSTIVE (see below)
  "expectCoverageMeasured": true,    // OPTIONAL with expectLedger: default false
  "expectRules": [ { "severity", "code", "path", "message" } ], // OPTIONAL: the RULES arm (see below)
  "expectGenerated": ["<fqn>"],      // OPTIONAL: the CODEGEN arm — types/enums that must be generated (see below)
  "expectNotGenerated": ["<fqn>"],   // OPTIONAL with expectGenerated: dependency types/enums that must not be emitted
  "expectGenerateError": { "field": "…", "valueObject": "…", "setting": "scope.exclude" }, // OPTIONAL: codegen stops naming all three
  "expectError": "ERR_*",            // resolution itself fails with this code
  "expectCheck": { "<name>": "current" | "drifted" | "unresolved" }  // the CHECK arm
} ] }
```

Exactly one of `expectFiles`, `expectError`, `expectCheck` is present per case;
`expectLoadError` rides with `expectFiles`. A runner for one arm skips the cases that
belong to the other.

- **`tree`** — a map of project-root-relative path → file content, materialized in a fresh
  temporary directory (same shape as `source-resolution-conformance`).
- **`treeFiles`** — OPTIONAL, a map of project-root-relative path → a path under this
  corpus directory (`artifacts/<file>`). A `treeFiles` entry copies a corpus file
  byte-for-byte so a pinned hash can never drift — it is never re-serialized or
  re-encoded on the way into the case's temp directory, unlike `tree`, which writes a
  JSON string value as text.
- **`config`** — written verbatim to `<resolveFrom>/.metaobjects/config.json`. `null` means
  no config file is created.
- **`lock`** — OPTIONAL, written verbatim to `<resolveFrom>/.metaobjects/deps.lock.json`.
- **`resolveFrom`** — OPTIONAL, project-root-relative directory the resolver is invoked
  against; default `"."`.
- **`expectFiles`** — the resolution arm. Project-root-relative paths, compared as an
  unordered set (same contract as `source-resolution-conformance`).
- **`expectImported`** — OPTIONAL, alongside `expectFiles`: the EXHAUSTIVE set, over every
  loaded top-level object, for which `collection.imported(fqn)` is true — a package a
  dependency owns (DESIGN §11.5: the exclusion key is package-keyed).
- **`expectSelected`** — OPTIONAL, alongside `expectFiles`: the EXHAUSTIVE set, over every
  loaded top-level object, for which `collection.inScope(fqn)` is true — the codegen/CLI
  selection predicate, composed from the declared scope and the default exclusion of
  imported metadata (DESIGN §11.1 item 2). **Cross-port caveat:** TypeScript's `inScope`
  also applies `matchesScope(fqn, scope)` to the project's OWN objects; Python's
  `in_scope` does not (only the import-exclusion half is Python's — see
  `docs/features/metadata-dependencies.md`'s "What's excluded by default" section for
  both formulas). The two `expectSelected` cases that declare `scope.include`
  (`a-scope-include-naming-the-package-selects-its-nodes`,
  `a-wildcard-include-does-not-name-a-package`) both use includes under which every one
  of the project's own objects already matches (`app::**` / `**` against `app::Order`),
  so they cannot distinguish "applies `matchesScope` to own objects" from "does not" —
  Python passes either way. Do not add an `expectSelected` case relying on
  `scope.include` narrowing a project's own objects until Python implements the first
  conjunct; the corpus cannot currently catch that divergence.
- **`expectMigrateGoverned`** — OPTIONAL, alongside `expectFiles`: the EXHAUSTIVE set, over
  every loaded top-level object, for which `collection.inMigrateScope` admits it — an
  `undefined` predicate (no `migrate.scope` declared and no dependencies) admits every
  object.
- **`expectLoadError`** — OPTIONAL, alongside `expectFiles`: the collection resolves
  cleanly, but LOADING it (parsing the resolved files into a metadata tree) fails with
  this code.
- **`expectErrorFiles`** — OPTIONAL, alongside `expectLoadError`: `source.files[0]` of the
  first load error — asserts the failure names the right file, e.g. a dependency artifact
  (`dep:<name>/<artifact>`) rather than a local one.
- **`expectError`** — the resolution-failure arm: `resolveCollection` itself must reject
  with this exact code.
- **`expectLedger`** — OPTIONAL, alongside `expectFiles`: the LEDGER arm. The EXHAUSTIVE map,
  over every loaded requirement, of the ones that are this project's own ledger, keyed
  `<effective package>::<dotted path>` (the bare path when the package is empty), each to its
  effective `@status` (after overlays). A requirement belongs to the ledger unless its package
  is a dependency's and `requirements.inherit` does not NAME that package (the same
  explicit-include rule as `scope.include`; `**` names nothing). A port asserts the map through
  its requirement gate's scan, and the same set of addresses through its requirement-tests
  identities walk; TypeScript also asserts the paths its requirements pages list (the only port
  with a generator that lists requirements).
- **`expectCoverageMeasured`** — OPTIONAL, alongside `expectLedger`, default `false`: whether
  the gate measures object coverage. Only a requirement the project wrote itself switches it on;
  an imported requirement never does, inherited or not, as a library's never does.
- **`expectRules`** — OPTIONAL, alongside `expectFiles`: the RULES arm. The exact multiset of
  diagnostics the business-rules gate (ADR-0066) reports over the loaded model, with the
  project's `rules` settings, compared unordered as `severity`, `code`, `path` and `message`.
  It pins that the permission-name check judges only what the project owns: a dependency's
  operation, and the command derived from a dependency's transition for a dependency's entity, is
  never reported. An operation or transition the project adds by overlay, and the command derived
  for a project entity extending a dependency's entity, still is.
- **`expectGenerated` / `expectNotGenerated` / `expectGenerateError`** — OPTIONAL, alongside
  `expectFiles`: the CODEGEN arm. Pins cross-port parity when an application's own entity holds
  a dependency's `object.value` (transitively through nested value objects and shared enums):
  under the default scope, the reached value objects and their shared enums are generated with
  the application's own code and compile, while unreached value objects and dependency entities
  are not emitted (`expectNotGenerated`); when `scope.exclude` rules out a reached dependency
  value object, generation stops before writing code and names the referencing field, the value
  object and `scope.exclude` (`expectGenerateError`); when `scope.include` names the package,
  all of it is still generated and compiles.

- **`expectCheck`** — the check arm (`meta deps check` / `verify --deps`): for each declared
  dependency, resolve its `path` against the config's directory, read and validate the
  publisher's `metaobjects.pkg.json`, hash the artifact beside it, and compare with the lock.
  The map is EXHAUSTIVE (one entry per declared dependency, by name):
  - `current` — the artifact resolves and hashes to the lock's `integrity` (a different
    `version` over the same bytes is still `current`).
  - `drifted` — it resolves, but hashes to something else.
  - `unresolved` — the check cannot compare: the `path` is not a directory, the manifest is
    absent, not JSON or fails its schema, the manifest names an artifact that is missing,
    the artifact does not hash to the manifest's own `integrity`, or the dependency is
    declared but has no entry in the lock (including no lock file at all). A check that cannot
    check must not pass.

  The check is a pure function of the config, the lock and the publisher's directory: no
  snapshot and no loader is involved, so a check case carries no `.metaobjects/deps/` tree.
  The publisher's directory sits beside the project in `tree` / `treeFiles` (the config's
  `path` is `../<name>/metaobjects` and `resolveFrom` is `app`). The status is the contract;
  the detail text is not, and differs by port.

## Pinned artifacts

`artifacts/acme-common-v1.json` is the base publisher artifact (`acme::common::Address`,
`acme::common::Audited` [abstract], `acme::common::Customer` with an `email`
`field.string @maxLength: 120`). `acme-common-v1-widened.json` is identical except
`@maxLength: 200` (a compatible widening). `acme-common-v2-email-removed.json` is
identical except the whole `email` field child is absent (a breaking removal).
`acme-common-v1-requirements.json` is the base artifact plus the publisher's ledger, published
with `requirements: true`: `requirement.functional Customers` (live, claiming `Customer`, with a
`ReachableByEmail` child claiming `Customer.email`) and `requirement.architectural AuditedRows`
(live, claiming `Audited`). The shared-model corpus produces it byte for byte.
`acme-common-v1-rules.json` is the base artifact plus business rules with no `@permission`:
a `status` lifecycle on `Customer` (`close`, `reopen`) and an `api.operational CustomerApi` with
an `operation.query customerById`. Under `require` they would each be an error if the gate
judged them.
`acme-shapes-v1.json` is the value-object reachability artifact (`acme::shapes`): `Address`
(holding `GeoPoint`, an enum extending abstract `AddressKind`, and a string extending abstract
`PostalText`), `GeoPoint`, an unreached value object `Unreached` (using abstract `UnreachedTier`),
and entity `Customer`.

Verify the bytes from the repo root:

```bash
python3 -c 'import hashlib,sys; [print("sha256-"+hashlib.sha256(open(f,"rb").read()).hexdigest(), f) for f in sys.argv[1:]]' fixtures/dependency-conformance/artifacts/*.json
```

Expected, exactly:

```
sha256-10fbf886e22faceca32c56e5e647c3ff1c82f503e638cba3bd3aa9390f7c409d fixtures/dependency-conformance/artifacts/acme-common-v1.json
sha256-4a812237fec408e10eaf1dfa25550cc642c9b3c0e41dc72581db8ba93c87eb57 fixtures/dependency-conformance/artifacts/acme-common-v1-requirements.json
sha256-a478dccb64aa2ff1805b2417e4a7c85768caa657abde9f49d3d3b93795792f08 fixtures/dependency-conformance/artifacts/acme-common-v1-rules.json
sha256-fa00b9f3c54a2c302cf269af051589afc0a3217999ac82c54c77e33494638c36 fixtures/dependency-conformance/artifacts/acme-common-v1-widened.json
sha256-c4ba364bff0071b164b127326c095d6d32915b57781271e0be64a7003c27ce7a fixtures/dependency-conformance/artifacts/acme-common-v2-email-removed.json
sha256-aae23866c9f2cf43ec367147778804ab878a52e0b6592bb454781928f41cd8b6 fixtures/dependency-conformance/artifacts/acme-shapes-v1.json
```

If a hash differs, fix the bytes (whitespace, trailing newline, CRLF) — never change the
pinned values; a hash change here is a change to what every port's `sync`/manifest test
asserts against.

## Load-time failure cases — the loader's existing errors are the first drift gate

DESIGN §2.5 says that once `meta deps sync` replaces a stale snapshot, a consumer construct
that pointed at something upstream removed or changed fails through the loader's *existing*
errors — no new machinery. The seven cases below exercise that table end-to-end: the
dependency's artifact loads first, the consumer's own file loads second and fails exactly
where §2.5 predicts.

| Upstream change / consumer construct | Case | Error (existing) |
|---|---|---|
| a node removed; local `overlay: true` targets it (field-level) | `an-overlay-whose-target-was-removed-fails` | `ERR_OVERLAY_NO_TARGET` |
| a whole object the artifact never exports; local `overlay: true` targets it | `an-overlay-of-a-whole-object-absent-from-the-artifact-fails` | `ERR_OVERLAY_NO_TARGET` |
| a node removed/never existed; local `extends` targets it | `an-extends-whose-target-was-removed-fails` | `ERR_UNRESOLVED_SUPER` |
| a node removed/never existed; local `field.object @objectRef` targets it | `a-reference-whose-target-was-removed-fails` | `ERR_UNRESOLVED_OBJECT_REF` |
| a member's subtype changed (v1 `Customer.email` is `field.string`); local dotted `extends: Customer.email` from a `field.int` | `a-dotted-extends-whose-member-changed-subtype-fails` | `ERR_EXTENDS_TARGET_MISMATCH` |
| an attr the consumer REDECLARES on an overlaid dependency object without marking the child field (`Customer` carries `overlay: true`, `email` does not), set differently upstream (base `@maxLength: 120`, redeclaration `@maxLength: 80`) | `an-unmarked-attr-redeclaration-over-a-dependency-conflicts` | `ERR_MERGE_CONFLICT` |
| the dependency's own artifact file fails to parse | `a-dependency-file-error-names-the-dependency` | `ERR_MALFORMED_JSON`, naming `dep:acme-common/acme-common.metaobjects.json` |

One further case is the same collision with the overlay MARKED, and it is deliberately
**not** an error:

| Upstream change / consumer construct | Case | Outcome |
|---|---|---|
| the same attr collision, but the consumer's declaration carries `overlay: true` | `an-overlay-attr-the-base-sets-differently-is-licensed` | loads clean; the consumer's value wins |

That pair is FR-043 Amendment 2 reaching the dependency axis. `overlay: true` licenses
the override — the flag is the author saying "I know about the other declaration and I
mean to change it", and an overlay pinned against a dependency node is exactly that
statement. What guards a dependency is the hash lock plus `meta deps check` (upstream
moved) and `refuseUnownedPackages` (any local top-level declaration in a dependency's package
without `overlay: true` is refused before merge with `ERR_DEPENDENCY_PACKAGE_NOT_OWNED`, whether
or not the dependency exports a node of that name — pinned by
`a-local-same-name-node-without-overlay-is-refused` and
`a-local-same-name-node-with-overlay-merges`; the refusal reads YAML as the loader does, pinned by
`a-local-yaml-shorthand-placeholder-without-overlay-is-refused` and
`a-local-yaml-node-named-like-a-yaml-1-1-boolean-is-refused`). Inside a marked top-level overlay, the unmarked
child row above keeps the collision-by-accident case covered here.

All eight pass with **no source change** (`sdk/test/dependency-conformance.test.ts`).
`an-overlay-whose-target-was-removed-fails` is the one case that rests on a genuine
upstream removal rather than "never existed" — it loads
`acme-common-v2-email-removed.json` (v1's `Customer` minus `email`) as the dependency
snapshot and pins that artifact's hash (`sha256-c4ba…ce7a`, printed above) in the case's
`lock`; every other case here loads the unmodified `acme-common-v1.json`.

**Ordering note (verified, not merely asserted).**
`an-overlay-of-a-whole-object-absent-from-the-artifact-fails` overlays a whole top-level
object (`Invoice`) into `acme::common` with `overlay: true` — a package the dependency owns
but does not export `Invoice` from. Because the top-level declaration carries `overlay: true`,
the pre-merge ownership guard (`refuseUnownedPackages`) lets it through to the loader, where
`ERR_OVERLAY_NO_TARGET` fires. Conversely, an unmarked local declaration in a dependency
package (including a placeholder with the same name as a dependency node) is refused BEFORE
merge with `ERR_DEPENDENCY_PACKAGE_NOT_OWNED`, so it never reaches `ERR_MERGE_CONFLICT`. If
either case reports the other code, that is an ordering regression to fix, not a corpus
expectation to update.

## The transport arm — `transport-cases.json`

`meta deps sync` / `check` find a dependency's manifest directory through its transport
(DESIGN §2.1). Node `meta` is the only writer of snapshots and the lock, so only Node runs
this arm; every port then loads the snapshot, and `cases.json` carries an `npm`, a
`python`, a `maven` and a `nuget` dependency (`an-npm-dependency-loads-from-its-committed-snapshot`,
`a-python-dependency-…`, `a-maven-dependency-…`, `a-nuget-dependency-…`) to prove those load with
nothing installed, and that every port's config and lock reader accepts them.

```jsonc
{ "cases": [ {
  "name": "…",
  "tree": { … }, "treeFiles": { … },   // as in cases.json: what an install leaves on disk
  "config": { … },                     // written to <resolveFrom>/.metaobjects/config.json
  "resolveFrom": "app",
  "zipFiles": { "<path>": { "<entry>": { "text": "…" } | { "file": "artifacts/…" } } },
                                       // OPTIONAL: archives (a `.jar`, a `.nupkg`) the runner
                                       // writes, each entry inline text or a corpus file
  "env": { "MAVEN_REPO_LOCAL": "m2" }, // OPTIONAL: environment variables that name a directory,
                                       // mapped to project-root-relative paths. The runner always
                                       // sets HOME to <root>/home and clears the others
  "pythonPath": ["site"],              // OPTIONAL: project-root-relative directories put on the
                                       // interpreter's import path (PYTHONPATH), standing in for
                                       // an installed site-packages
  "expectDirs": { "<name>": "<dir>" }, // OPTIONAL: the project-root-relative directory each
                                       // dependency's transport resolves to (EXHAUSTIVE)
  "expectLock": { … },                 // the lock `sync` writes, exactly, or
  "expectError": "ERR_*"               // the code `sync` fails with
} ] }
```

Exactly one of `expectLock`, `expectError` per case. An `npm` package is laid out under a
`node_modules` directory (beside the config, or hoisted above it); a `python` package under
a `pythonPath` directory; a `maven` jar under a local repository (`MAVEN_REPO_LOCAL`, a
`settings.xml` under the case's `home/.m2`, or `home/.m2/repository`); a `nuget` package under a
global packages folder (`NUGET_PACKAGES` or `home/.nuget/packages`), either extracted or as the
`.nupkg` alone. The jar and the package hold the pair the S8/S9 publishers write
(`metaobjects.pkg.json` and the artifact, byte-identical across publishers per
`shared-model-conformance`), under `metaobjects/` or the declared `dir`. The runner clears `$METAOBJECTS_PYTHON` and `$VIRTUAL_ENV`, so the
interpreter is `python3` on `PATH`; the interpreter ladder itself is a unit test
(`cli/test/deps-sync-packages.test.ts`), because it depends on the machine. No case
touches a network or a package manager.

The refusals: a package not installed (or, for `maven` and `nuget`, not in the local cache),
a `dir` the package does not ship, a `dir` that climbs out of the package, a jar with no model
directory, a `maven` coordinate that carries a version, and a Python module that is not a
package are `ERR_DEPENDENCY_UNRESOLVED`; a `dir` that exists but holds no `metaobjects.pkg.json` is
`ERR_DEPENDENCY_MANIFEST_INVALID`.

## Which arms each port runs

- **TypeScript** — resolution, load-time failure, lock/snapshot integrity
  (`sdk/test/dependency-conformance.test.ts`), the check arm
  (`cli/test/dependency-check-conformance.test.ts`), and the transport arm
  (`cli/test/dependency-transport-conformance.test.ts`).
- **Python** — resolution, load-time failure, lock/snapshot integrity, and the check arm
  (`metaobjects deps check` and `metaobjects verify --deps`,
  `tests/conformance/test_dependency_conformance.py`). Its check resolves the `path` transport
  only; an `npm` / `python` dependency reports `unresolved` and points at the Node `meta deps
  check`, which the corpus does not exercise. Not the transport arm: Python never syncs.
- **Java** — resolution, load-time failure, lock/snapshot integrity
  (`DependencyConformanceTest`), the check arm (`DependencyCheckConformanceTest`, over
  `Dependencies.check`, the engine of `metaobjects:verify -Dmeta.verify.mode=deps`), and the
  resolution and load-time arms again through the Spring runtime's classpath reader
  (`DependencySnapshotRuntimeConformanceTest`: no file path, the project's own files handed over as
  URIs). Not the transport arm: Java never syncs.
  `refuseUnownedPackages` runs after the loader's own errors,
  as the ordering note above requires. Java's `inScope` is the import-exclusion conjunct only,
  like Python's.
- **Kotlin** — inherits via Java: it loads through the same loader and Maven plugin, and checks
  through the same `metaobjects:verify` goal. The
  Kotlin generators are covered by a codegen test that an imported entity emits nothing.
- **The ledger arm** (`expectLedger`) runs in every port but Kotlin, which shares Java's gate:
  TypeScript `cli/test/dependency-ledger-conformance.test.ts` (the gate lives in the CLI
  package), Python, Java, C# and Rust in their resolution runners (Rust through the ledger's
  scan only, see below).
- **The rules arm** (`expectRules`) runs in the same ports, for the same reason: TypeScript
  `cli/test/dependency-rules-conformance.test.ts`, and Python, Java, C# and Rust in their
  resolution runners.
- **The codegen arm** (`expectGenerated` / `expectNotGenerated` / `expectGenerateError`, 3 cases)
  runs in all six ports with a real compile/type-check proof: TypeScript
  (`cli/test/dependency-codegen-conformance.test.ts`, `ts.createProgram`), C#
  (`DependencyCodegenTests`, Roslyn), Java (`DependencyImportExclusionTest`, `javac`), Kotlin
  (`KotlinDependencyImportExclusionTest`, `KotlinCompilation`), Python
  (`tests/codegen/test_cli_dependencies.py`, module import + `ruff F821`) and Rust
  (`metaobjects-codegen/tests/imported_nodes.rs`, `cargo check`).
- **C#** — the resolution arm: resolution, load-time failure, lock/snapshot integrity, on the
  neutral source ladder and again through the explicit metadata directory (C# has no native
  config surface, so `.metaobjects/config.json` is where a dependency is declared at every
  rung). `inScope` is Python's formula, not TypeScript's. Also the check arm
  (`dotnet meta verify --deps`, through `DependencyResolver.CheckDependencies`), which like
  Python's resolves the `path` transport only. Not the transport arm: C# never syncs. The runner is
  `server/csharp/MetaObjects.Conformance.Tests/DependencyConformanceTests.cs`.
- **Rust** — the resolution arm: resolution, load-time failure, lock/snapshot integrity, and
  the ledger (`server/rust/metaobjects/tests/dependency_conformance.rs`). `inScope` is Python's
  formula. The port has no requirement gate and no requirement-tests generator yet, so the
  ledger is asserted through the scan they will read (`dependencies::requirement_ledger`), not
  through a requirement-tests walk. Also the check arm, all 11 cases, through
  `dependency_check::check_dependencies` (`cargo meta verify --deps`, `path` transport only).
  Not the transport arm: Rust never syncs.

## Reference implementation

`server/typescript/packages/sdk/src/collection.ts` (`resolveCollection`) and
`server/typescript/packages/sdk/src/memory.ts` (`loadMemory`).
