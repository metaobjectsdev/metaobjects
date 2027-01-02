# Command-line tools (per-port CLI matrix)

MetaObjects deliberately does **not** ship one universal binary. Per the CLI
architecture locked in
[`docs/superpowers/specs/2026-05-30-ts-schema-authority-consolidation-design.md`](../superpowers/specs/2026-05-30-ts-schema-authority-consolidation-design.md)
and [ADR-0015](../../spec/decisions/ADR-0015-single-shared-migrate-engine.md), the
command surface splits in two:

- **Schema is language-agnostic** — it operates on the shared canonical metadata +
  a DB connection. It lives in **one canonical Node `meta` CLI** (`schema`, `migrate`,
  `verify --db`), used by any project regardless of backend language. This is the
  "Flyway/Atlas-style standalone tool" model — not re-implemented per language.

  **A non-TS adopter needs Node (or Bun) to create or evolve a database**, also with a
  migration tool of their own, because `meta schema` prints the schema that tool applies. The
  exception is a tool that reads the generated code itself (EF Core Migrations). No
  pre-built binary is published today — releases carry no binaries, and a
  self-built single-file executable still needs the `pg` peer resolvable for the
  Postgres dialect (see the `@metaobjectsdev/cli` README). Plan for `npx meta …`
  in your build, or vendor the CLI. Shipping a real release binary is tracked as
  future work; until it exists, this doc will not claim one.
- **Codegen is inherently language-specific** (`codegen-spring` is Java,
  `codegen-ts` is TS, …) — so it runs in **each language's own build tool**. There
  is no unified codegen binary, no proxying, and no `meta-ts`/`meta-java` names.

## The matrix

| Capability | Tool | Invocation | Notes |
|---|---|---|---|
| Project scaffold (`init`) | Node `meta` | `meta init` | TS projects; `--dialect sqlite\|postgres\|mysql\|d1` writes the codegen `dialect` in `metaobjects.config.ts` and, for sqlite, postgres and d1, `migrate.dialect` in `.metaobjects/config.json` (d1 is `--d1`; MySQL schema is not `meta migrate`'s). A new `.metaobjects/config.json` also carries `"api": { "pagination": { "defaultLimit": 50, "maxLimit": 1000 }, "unknownFields": "reject", "guard": "required" }`, the generated list routes' page size, the refusal of undeclared write keys and the per-verb permission points ([api-contract.md](api-contract.md)); for `--dialect sqlite` it also adds `@libsql/kysely-libsql` to the project's `dependencies`, the SQLite driver the CLI's optional peer names (run your package manager's install afterwards); `--force` over an existing config does not add it. It also carries `"verify": { "requirements": { "levels": "required", "levelOne": 1 } }`, so `meta verify` and `meta gen` refuse a requirement with no place in the tree ([requirements.md](requirements.md#refusing-a-wrong-shape-levels-levelone-answered)). A new metadata directory also gets `meta.requirements.json`, an empty requirement ledger: an empty ledger is no requirement, so once the project declares a writable entity `meta verify` advises it (`WARN_REQUIREMENT_LEDGER_EMPTY`, off with `verify.requirements.missing: off`) until the project adds its first level-1 `requirement.functional`, and the config names `requirementTests()` without wiring it ([requirements.md](requirements.md)). `--with-services` wires the recommended service list ([business-rules.md](business-rules.md#the-service-layer-typescript)) instead of the empty one, and `--with-docs` the two docs generators (`docsSiteFile(), apiDocsFile()`). `--with-plain-contracts` (TypeScript only: no other port's `init` has it) is for a package that ships no added dependency: it wires `plainContracts()`, adds MetaObjects to `devDependencies` only and declares no driver ([business-rules.md](business-rules.md#contracts-with-no-run-time-dependency-typescript)). A `--server` list that names no TypeScript server (`python`, `java`, `kotlin`, `csharp`, `rust`) is refused with exit 2 and nothing written, because that port reads none of the TypeScript scaffold: the message names the port's own init (`metaobjects init`, `mvn metaobjects:init`, `dotnet meta init`, `cargo meta init`) and `meta init --docs-only --server <port>` for the agent context; `--docs-only` and `--config-only` stay open to every stack |
| **Agent-context scaffold** (`agent-docs`) | **Node `meta`** | `npx meta agent-docs --server <lang>` | **any backend** — single assembler (ADR-0033); every port writes the same files itself with no Node: `metaobjects agent-docs` (Python), `dotnet meta agent-docs` (C#), `mvn metaobjects:agent-docs` (Java/Kotlin), `cargo meta agent-docs` (Rust) |
| **Expected schema** (`schema`) | **Node `meta`** | `meta schema [--dialect <d>] [--as ddl\|json]` | **any backend** — read-only: prints the schema the metadata expects as DDL or as the neutral document ([schema-snapshot-format.md](schema-snapshot-format.md)); reads no database; writes nothing unless `--out` names a file |
| **Schema migrate** | **Node `meta`** | `meta migrate` | **any backend** — the reference migration helper, one option beside each language's own tool (ADR-0015) |
| **Schema drift** (`verify --db`) | **Node `meta`** | `meta verify --db` | **any backend** — live-DB drift, run by the Node CLI whichever tool built the schema (ADR-0015 Amendment 2) |
| **Codegen drift** (`verify --codegen`) | **Node `meta`** | `meta verify --codegen` | TS reference (ADR-0021 D2) — regen-to-temp + diff committed output |
| **Template/prompt drift** (`verify --templates`) | **Node `meta`** | `meta verify --templates` | TS reference (ADR-0021 D2) — `{{field}}`↔payload; part of the bare-`verify` default |
| **Vocabulary upgrade** (`upgrade`) | **Node `meta`** | `meta upgrade [--to <version>] [--apply]` | **any backend** — rewrites RETIRED metadata vocabulary (`@violation` → `@counterexample`, `@readOnly` → `@mutability`, dropping `@verifiedBy`), adds `@secret: true` / `secret: true` beside deprecated credential-by-view `view.password`, moves an old spelling of a SQL expression from `@default` to `@dbDefault` (see [field types](field-types.md#default-values--default-and-dbdefault)), and resolves ATTRIBUTE CONTRADICTIONS (`@fields` beside `@expr` on an index key). Node-only because it edits the metadata documents themselves, which every port shares; a non-TS project runs `npx meta upgrade` against its own `metaobjects/`. **Canonical JSON and YAML alike.** Previews by default. Retirements needing a human decision are refused and the run exits non-zero, so CI cannot record a partial migration as finished |
| **Model export** (`export`) | **Node `meta`** | `meta export [--effective] [--out <file>]` | the loaded model, overlays merged, as one canonical JSON document. `--effective` also writes every inherited field, child and attribute onto the node that inherits it. The docs view does not read it (see [explorer-data.md](explorer-data.md)). The output is for reading: loading an effective document back would declare each inherited member twice |
| **Metadata snapshot** (`metadata-snapshot`) | **Node `meta`** | `meta metadata-snapshot [--application <name>] [--organization <name>] [--environment <name>] [--repository <name>] [--repository-root <dir>] [--checks <file>] [--out <file>]` | **any backend** whose model loads in the Node tool — the model, the definition of every type the build knows and the build's facts, in one JSON file for a server that reads snapshots. It sends nothing ([how to send it](metadata-snapshot-format.md#sending-a-snapshot)). Exits 0 written, 1 when the model has errors or a `@secret` field has a literal `@default` or `@dbDefault`, 2 on a bad flag, a missing name, or an `--environment` that matches none of the environments the project declares (a project that declares none accepts any name). Every flag: [metadata-snapshot-format.md](metadata-snapshot-format.md#writing-a-snapshot) |
| **JSON document check** (`validate`, preview) | Node `meta` only | `meta validate <Object> [file] [--jsonl]` | checks a JSON document, from a file or stdin (`--jsonl`: one per line), against the rules the model declares for one object. It checks the TypeScript wire form, so for JSON another port writes use JSON Schema. Exits 0 valid, 1 invalid, 2 when nothing was checked. An empty `--jsonl` input is valid and exits 0. See [business-rules.md](business-rules.md#the-same-rules-from-a-shell-script) |
| **Vocabulary search** (`types`) | **Node `meta`** | `meta types [query]` | **any backend** — apropos/`kubectl explain` over the live metamodel registry (names + descriptions + when-to-use); the vocabulary is cross-port identical (registry-conformance) |
| **Dependency sync** (`deps`) | **Node `meta`** | `meta deps sync \| check \| list` | **any backend** — resolves a declared metadata dependency (`path`, an installed `npm` / `python` package, or a `maven` jar / `nuget` package already in the local Maven repository / NuGet cache; it never downloads) into a committed snapshot + lock (FR-023), so `sync`/`check`/`list` themselves stay Node-only regardless of your server language. TypeScript, Python and Java then LOAD that snapshot at every rung of their own source ladder (Kotlin loads through Java's loader and Maven plugin); C# loads the snapshot through `dotnet meta` (Phase 2 S6). On a project whose own metadata Node `meta` cannot read (a Maven `src/main/resources/metadata` directory, a C# metadata directory, or another port's vocabulary), `sync` and `check` prove the locked dependencies load together and say that the port's own `verify` is the full check. See [`metadata-dependencies.md`](metadata-dependencies.md) |
| **Canonical format** (`fmt`) | every port | `meta fmt` / `dotnet meta fmt` / `mvn metaobjects:fmt` / `metaobjects fmt` | (#304) ships in **every** port — the canonical serializer already exists in all five, so formatting is local, not Node-only. `--check` lists non-canonical files and exits non-zero without changing anything. Formats each file STANDALONE — own-mode, declared-here layer only (ADR-0039); an `extends` onto another file's base is preserved as-is, never resolved or erred on; a file declaring `overlay: true` anywhere — whether or not a same-file base exists — is reported as skipped rather than merged (merging would drop the overlay marker, a structural change fmt never makes). A YAML file is always skipped — no canonical YAML emitter exists (ADR-0006). Before writing, every port reloads the whole project with the candidate swapped in and refuses the write unless the reloaded model's canonical form is byte-identical to the untouched baseline — fmt never changes meaning. See [Fixture corpus](#meta-fmt--canonical-formatting-304) below and `fixtures/fmt-conformance/README.md` |
| **Own-generator scaffold** (`generator new`) | Node `meta` + Python | `meta generator new <name>` / `metaobjects generator new <name>` | Writes a working, commented generator of your OWN into `codegen/generators/` (ADR-0034 Amendment 4) — a NEW generator, not an ejected reference copy. `--scope entity\|package\|model` picks the helper the skeleton's `generate()` uses (`per_entity` / `per_package` / `per_model`); `--force` replaces an existing copy; a reference generator's name and a non-kebab-case name are both refused. TypeScript wires it into `metaobjects.config.ts`; Python prints the `module:symbol` entry to add to `metaobjects.config.yaml` (like `eject`, it never edits the config — a YAML round-trip would drop its comments, and a project may name several targets). See [Write your own generator](../recipes/write-your-own-generator.md) |
| TS codegen | Node `meta` | `meta gen` | TS projects. **No `--template-spec` flag, deliberately** — `metaobjects.config.ts` already takes generator VALUES, so a declarative template generator is declared there (`templateGenerator()`, or `templateSpecToGenerators(parseTemplateSpec(spec))` to reuse a C#/Python spec file). Keeping it in the config is what lets `meta verify --codegen` regenerate WITH it, since that gate re-runs the config's generator list; see [declarative template scopes](codegen-concepts.md#declarative-template-scopes) |
| C# codegen | `dotnet meta` | `dotnet meta init` / `gen` / `verify --templates` / `verify --codegen` | a .NET tool (`ToolCommandName=dotnet-meta`); invoked `dotnet meta` so it never shadows the Node `meta`; ships the ADR-0021 D2 subverbs (`--db` rejected, exit 2; bare `verify` = `--templates` plus `--codegen` when an output directory (`csharp.outDir` in `.metaobjects/config.json`, or `--out`) and `codegen/Generators.cs` are present). **The generator list is `codegen/Generators.cs`** (ADR-0034 Amendment 9): `dotnet meta init` writes it with `codegen/Program.cs` (two lines that run it) and `codegen/Codegen.csproj`, and creates the `metaobjects/` folder with an empty `meta.app.json` when it is missing (a project whose config declares its own `sources` gets no such folder); `gen` / `verify --codegen` always run it through `dotnet run --project codegen`. With no `codegen/Generators.cs` they exit 2 and write nothing; `--generators` only narrows the list to declared entries. Every entry may set its own output directory (`ApiDocsGenerator { OutDir = ... }`), and `verify --codegen` compares each one. A declarative Mustache template-spec (the cross-port JSON contract shared with Python) is one more entry, `TemplateSpecGenerator { Spec = "<json>", TemplateRoot = "<dir>" }`; `gen` no longer reads `--template-spec` or a project-root `template-spec.json`, and a run that finds either with no such entry fails before writing anything; see [declarative template scopes](codegen-concepts.md#declarative-template-scopes). `dotnet meta docs` was removed in 1.1.0: it prints the line that points at [the migration section](migrations/docs-are-generators.md#c) and exits 2 |
| Java/Kotlin codegen | Maven plugin | `mvn metaobjects:generate` (`metaobjects:generate`) | Kotlin generators run through the same goal — see below. **No `--template-spec` flag, deliberately** — `<generator>` already loads a consumer class from the project classpath, so the declarative surface is `com.metaobjects.generator.template.TemplateScopeGenerator` wired as an ordinary `<generator>` with `<template>` / `<scope>` / `<outputPattern>` / `<templatesDir>` / `<format>` args (covers BOTH Java and Kotlin); see [declarative template scopes](codegen-concepts.md#declarative-template-scopes). The `generate` and `verify` goals are declared `threadSafe` and support parallel multi-module reactor builds (`mvn -T`) (#233) |
| Java codegen without Maven | the `cli` jar of `metaobjects-codegen-spring` (8.3.6+) | `java -jar metaobjects-codegen-spring-<version>-cli.jar gen --model <file> --generators <a,b,...>` | an Ant, Gradle or plain-`java` build: the Java generators only, run by the plugin's own runner, so the same model and generators give byte-identical files and the same hash manifest. No `verify`, `init`, `eject` or `fmt`, and no Kotlin generators. Flags and an Ant target: [docs/ports/java.md](../ports/java.md#without-maven-ant-gradle-plain-java) |
| Java/Kotlin scaffold | Maven plugin | `mvn metaobjects:init` | writes the port-neutral `.metaobjects/config.json` and an empty `metaobjects/meta.app.json`, each only when missing; it never edits `pom.xml` and wires no generator. Details and the `-Dmeta.init.withDocs=true` opt-in: [docs/ports/java.md](../ports/java.md) |
| Java/Kotlin verify | Maven plugin | `mvn metaobjects:verify -Dmeta.verify.mode=codegen\|templates\|deps` (`metaobjects:verify`) | parameter-driven ADR-0021 D2 modes (one goal covers BOTH Java + Kotlin): unset (default — `codegen` and `templates`; the template gate is skipped with a note when `templateRoot` is unset) / `codegen` (regen + fail on drift vs committed output, generator-neutral) / `templates` (`{{field}}`↔payload drift via the render `Verify` engine) / `deps` (opt-in dependency drift, the `path` transport only). `db` rejected ("schema verify is the migrate engine, ADR-0015") |
| Python codegen | console-script | `metaobjects gen` / `verify --codegen` / `verify --templates` | `[project.scripts] metaobjects` — **not** `meta` (that's the Node schema CLI); ships the ADR-0021 D2 subverbs (`--db` rejected, exit 2). **The generator list is `metaobjects.config.yaml`** (ADR-0034 Amendment 9, [below](#declarative-config-metaobjectsconfigyaml--python-codegen)): `gen` and `verify --codegen` run each target's `generators` (and its `templateSpec`, the declarative Mustache template-codegen surface shared with C#) into its `outDir`, and with no config they exit 2 and write nothing. `--generators` only narrows the list to declared entries. `metaobjects docs` was removed in 1.1.0: it prints the line that points at [the migration section](migrations/docs-are-generators.md#python) and exits 2 |
| Rust codegen (ADR-0065) | `cargo-meta` (`metaobjects-cli`, published to crates.io with the other Rust crates on the shared release line, [Releasing](../RELEASING.md); also installable from a checkout) | `cargo meta init [--transport]` / `gen` / `verify --codegen` / `verify --templates` / `verify --deps` / `eject` | A Cargo subcommand, invoked `cargo meta` so it never shadows the Node `meta`. Its code generators each write one crate per metadata package: the six ADR-0067 layers (`entity`, `rules-names`, `contract-types`, `repository`, `service`, and the opt-in axum transport `service-routes`, which `init --transport` lists), `client` and `commands` (the last Rust-only by decision, ADR-0065 Amendment 1), `requirement-tests`, and the three prompt-tier generators. The opt-in `shared-model` publisher (FR-023) writes the shared-model artifact and its `metaobjects.pkg.json` manifest instead of a crate. The project chooses which run in `metaobjects.config.json`. `gen` skips a run whose key matches (ADR-0064), writes only changed bytes, removes a generated file nothing emits any more, and refuses to overwrite or delete a hand-edited generated file (exit 1). `verify` ships the ADR-0021 D2 subverbs it can: a bare `verify` runs the gates (`--codegen`, which renders in memory and exits 1 on drift, `--templates`, the requirement gate, the rules gate and the model-rules gate) (`--full`, or a set `CI`, never answers from the stored key); `--templates` is the template drift gate (`template.*` bodies under `prompts/`, or `--prompts <dir>`, against their payload value objects, plus each prompt's reply), and a bare `verify` runs it too; `--deps` is the opt-in dependency drift check (`path` transport only); any requirement flag, `META_REQUIRE_IMPLEMENTERS=1`, `META_REQUIRE_VERIFIED=1` or `verify.requirements.verified: required` also runs the requirement gate alongside a narrowed `--codegen`, `--templates` or `--deps` run; `--db` is rejected, exit 2. **To own a generator**, `cargo meta eject <generator>` writes a `codegen/` crate (`Cargo.toml`, `main.rs`, `generators/<name>.rs`), and `gen` / `verify` then build and run that crate; `cargo meta eject --provider` writes the same crate for a [provider of your own](extending-with-providers.md#rust); `--generators` only narrows the list. No `fmt`, no template generator and no `migrate`. `cargo meta --help` lists the options; [the Rust port page](../ports/rust.md) has the detail |

## `verify` is one verb with explicit subverbs (ADR-0021 D2)

Historically `verify` meant *different things per port* (TS/C# = template drift,
Java/Python = codegen drift, `--db` = schema drift) and the modes were not
parallel. [ADR-0021 D2](../../spec/decisions/ADR-0021-codegen-surface-coherence.md)
fixes that: **`verify` is one verb with explicit subverbs**, one
vocabulary everywhere, each port implementing the modes it supports.

| Subverb | What it checks | Touches a DB? |
|---|---|---|
| `verify --db` | **Schema drift** — does the live database (or snapshot) match the metadata? (migrate engine, ADR-0015). On Postgres, when the model grants roles on the database its sources name, also its **roles, grants, schema owners and `MAINTAIN`** ([`migrations-and-drift.md`](migrations-and-drift.md#meta-verify---db--roles-grants-schema-owners-and-maintain)). In a project with [rows files](fixed-rows.md), also its fixed rows. | yes |
| `verify --uuid-values` | **Stored uuid values** (since 1.3.1). This is a read-only check to run before upgrading. With `--db <url>` or `--dialect d1`, it reads every place the model types `field.uuid` (columns, list elements, value-object members stored as JSON, map values and flattened members) in every table the model stores rows in, `@unmanaged` and out-of-scope tables included, and lists the values that are not canonical 8-4-4-4-12 uuids, which the 1.3 write check refuses. It exits 1 when it finds any, and also when any place could not be read (a missing table or column, a failed read): it passes only when every place was read. With this flag, `--db` is used for this check only. **Node `meta` only.** See [`migrations-and-drift.md`](migrations-and-drift.md#meta-verify---uuid-values--stored-values-the-uuid-write-check-refuses). | yes (read-only) |
| `verify --codegen` | **Codegen drift** — regenerate from metadata in memory and fail if it differs from the committed generated output. Catches "metadata changed but `meta gen` wasn't re-run". **A hand-edited generated file** (Node `meta`): `meta gen` three-way-merges hand edits, so the gate compares the *generated contribution* against the committed `.gen-state/.hashes/` and reports each edited file separately, by path, with how to see the edit and how to drop it. What that report does to the exit code is the `verify.handEdits` key in `.metaobjects/config.json`: `"fail"` exits 1, `"notice"` (and a project without the key, as before 1.3) prints it and exits 0. `meta init` writes `"fail"` for a new project. `--detailed-exitcode` tells a wrong model or wrong generated code (3) from a check that could not run (1 or 2), in every port but Maven, where any failed goal exits 1. `--allow-hand-edits` relaxes `fail` to a notice for one run; `--forbid-hand-edits` makes a hand edit fail for one run whatever the key says. The other ports compare the generated files byte for byte, so any edit is drift and fails: `dotnet meta verify --codegen`, `mvn metaobjects:verify` (Java and Kotlin) and `metaobjects verify --codegen` each exit non-zero and name the file. | no |
| `verify --templates` | **Template/prompt drift** — `Renderer.verify` checks each `template.*` node's `{{field}}` references against its payload VO (FR-004). A Jinja body (Python and TypeScript, ADR-0061) is checked the same way. | no |
| `verify --docs` | **Removed in 1.1.0** (ADR-0034 Amendment 9). It prints where the check went and exits 2: documentation is written by entries in `generators`, so `verify --codegen` checks it with the rest of the declared output. | — |
| `verify --deps` | **Dependency drift** (FR-023) — re-resolves each declared dependency (its `path`, its installed `npm` / `python` package, or its `maven` / `nuget` package in the local cache) and compares its installed artifact's hash against `.metaobjects/deps.lock.json`, same comparison as `meta deps check`. Needs the publisher reachable, so it is never part of the bare-`verify` default. A `drifted` or `unresolved` dependency fails with `ERR_DEPENDENCY_UPSTREAM_DRIFT`. **Node `meta`; Python (`metaobjects verify --deps`, plus `metaobjects deps check`), C# (`dotnet meta verify --deps`), Java and Kotlin (`-Dmeta.verify.mode=deps`), and Rust (`cargo meta verify --deps`) have the `path`-only counterpart.** See [`metadata-dependencies.md`](metadata-dependencies.md). | no |

Rules of the contract:

- **Combinations aggregate.** Pass any mix (`verify --db --codegen --templates`);
  each selected mode runs and the **exit code is non-zero if *any* mode reports
  drift**.
- **Bare `verify` runs the same default gate set in every port: codegen drift,
  prompt templates, the requirement ledger and the business-rules gate.** `--db`, `--deps`
  and `--replay` stay opt-in. A gate the run has no configuration for is skipped with a one-line
  note, never failed: Node `meta` needs a `metaobjects.config.ts` for codegen (a config that
  exists but fails to load is not a missing config: it exits 2 with the load error);
  `metaobjects verify` needs a `metaobjects.config.yaml` or `--prompts <dir>` for
  templates; `dotnet meta verify` needs an output directory (`csharp.outDir` in
  `.metaobjects/config.json`, or `--out <dir>`) and `codegen/Generators.cs`
  for codegen; `mvn metaobjects:verify` needs `-Dmeta.verify.templateRoot` for
  templates. Naming a subverb still runs only the gates named. Bare `verify` also
  prints a one-line note advertising the explicit subverbs. *Before this, a bare
  run covered one gate (TS/C#: templates; Java/Python: codegen), so a CI step that
  said only "run `verify`" did not catch stale generated code in TS or C#, or
  prompt drift in Python and Java.*
- **`--codegen` needs to know where the committed output lives.** It diffs
  against the configured `outDir` (and any per-target `outDir`) from
  `metaobjects.config.ts`. With no config it errors clearly (exit 2) rather than
  silently passing — there is nothing to diff against.
- **Documentation is checked as generated output, with one carve-out.** A page that a
  documentation generator (`apiDocsFile()`, `requirementsFile()`,
  `agentDocsFile()`, `metamodelDocsFile()`, `docsSiteFile()`, or an owned copy of one)
  writes is compared like any other generated file. **A page the project GIT-IGNORES is
  not checked** (carried from 1.0's `verify --docs`): a project that generates 589 pages
  and commits 2 on purpose is checked on the 2 it chose. The question is asked of the
  fresh set by name, present on disk or not, so a CI runner that has only the committed
  pages answers as the machine that generated them all; a tracked page is never reported
  ignored by git, so a committed page is always compared; a per-user ignore file does not
  count. The run says how many pages it did not check, on the pass and the fail line. A
  docs directory whose every page is ignored is not compared at all, and the run names it
  on a line of its own: a project that generates its documentation without committing it
  passes, as it did in 1.0, when `verify --codegen` never looked at documentation. When git cannot answer (not a repository, not on PATH) every page is checked, and
  the run says so.
- **Unknown/invalid flag → exit 2**, refused by name with that command's valid flags listed
  — one wording in every port's CLI (`unknown flag --x for \`meta gen\`. Valid flags: …`).
  A numeric flag given a non-number (`--limit abc`) is the same usage error.
- **Exit codes agree across the CLIs** (`meta`, `dotnet meta`, `metaobjects`): `0` success,
  including a no-op re-run; `1` a runtime failure, including metadata that does not load,
  in every command; `2` a usage error. `--version`, `-v` and `-V` print the bare version
  in each.
- **An unexpected error prints a fault notice on stderr.** When a CLI stops on an error it did
  not expect, it adds one line saying the fault looks like MetaObjects, not the model. It never
  prints it for a model error, a settings error, a usage error or a user-owned generator. The
  notice sends nothing: reporting a fault follows the agent-context rule "When MetaObjects
  itself is at fault".
- **The overlay authoring lint runs on every `meta verify`, not gated on any
  subverb** (FR-023) — a top-level `(type, resolutionKey)` declared in two or more
  collection files (dependency artifacts included) where more than one declaration
  lacks `overlay: true`. Advisory only, like the anti-pattern pass below — it never
  changes the exit code — and is muted the same way: `--no-overlay-lint` or
  `META_NO_OVERLAY_LINT=1`. See [`metadata-dependencies.md`](metadata-dependencies.md).
- **The node-name authoring lint also runs on every `meta verify`.** It reports any
  named node except a requirement whose `name` contains whitespace (the ECMAScript `\s`
  class). The loader accepts these names on every port. `WARN_NAME_SURROUNDING_WHITESPACE`
  flags leading or trailing whitespace, which is almost certainly unintended: rename the
  node, and on a field pin `@column` if the physical column must keep its name.
  `WARN_NAME_INTERNAL_WHITESPACE` flags whitespace inside a name. Requirement names
  belong to the requirement lint. This lint is advisory only, appears as `names` in
  `--format json|toon`, and is muted with `--no-name-lint` or `META_NO_NAME_LINT=1`.
- **The deprecated-reference authoring lint also runs on every `meta verify`** (#305).
  `deprecated`/`replacedBy` are registered documentation common-attrs in every port, and
  this is the first thing that reads them: `WARN_DEPRECATED_REFERENCE` fires when a node
  depends on a `deprecated` node through `extends`, `@objectRef`, `@references`, or an
  origin's `@from`/`@of`/`@via`. Where the deprecated node also carries `replacedBy`, the
  finding names the replacement. A node referencing itself — a recursive FK like
  `Category.parentId -> Category`, or a same-entity passthrough — is not a finding, and
  `deprecated` inherited through the TARGET's own `extends` chain still counts. Advisory
  only, appears as `deprecations` in `--format json|toon`, and is muted with
  `--no-deprecation-lint` or `META_NO_DEPRECATION_LINT=1`.
- **The three lints above also run in `dotnet meta verify`**, with the same flags and
  environment variables, printed as text on stderr in the same order (overlays, names,
  deprecations), before the field lint. The codes, addresses and message text are gated by
  [`fixtures/model-lint-conformance/`](../../fixtures/model-lint-conformance/README.md).
- **The field authoring lint runs on every `verify`, in every port.** It reports two
  mistakes that load with no error. `WARN_REFERENCE_FIELD_NOT_FOUND` flags an
  `identity.reference` whose `@fields` names a field the object does not have; a field
  inherited through `extends` or added by an overlay file counts as present.
  `WARN_DUPLICATE_FIELD_NAME` flags a field name declared more than once in one object's
  `children` list; a subtype overriding an inherited field and an overlay redeclaring a
  field are not findings. This lint is advisory only and never changes the exit code. In
  the Node `meta` it appears as `fields` in `--format json|toon`. The other ports print it
  as text on stderr (Maven logs it as warnings). Mute it per port:

  | CLI | Flag | Environment |
  |---|---|---|
  | Node `meta verify` | `--no-field-lint` | `META_NO_FIELD_LINT=1` |
  | `dotnet meta verify` | `--no-field-lint` | `META_NO_FIELD_LINT=1` |
  | `mvn metaobjects:verify` | `-Dmeta.verify.noFieldLint=true` | `META_NO_FIELD_LINT=1` |
  | `metaobjects verify` | `--no-field-lint` | `META_NO_FIELD_LINT=1` |

  The codes and message text are identical in every port, gated by
  [`fixtures/field-lint-conformance/`](../../fixtures/field-lint-conformance/README.md).

  The Node `meta verify` adds two codes for a field that copies another instead of linking to it.
  `WARN_UNLINKED_FIELD_COPY` flags a field on an object a template's `@payloadRef` or
  `@responseRef` names, when an entity has a field of that name and type and the copy declares
  neither `extends` nor an origin. `WARN_FIELD_LENGTHS_DIFFER` flags one string field name on
  three or more objects with differing `@maxLength`. Everyday names (`name`, `title`, `status`)
  are skipped by the length rule, and by the payload rule unless exactly one entity has the name.
- **`WARN_ROUTES_UNGUARDED` (TypeScript, Rust and C#).** When a `routes`, `routes-hono`,
  `service-routes` or `service-routes-hono` generator (TypeScript), Rust's `service-routes`, or
  C#'s `routes` or `service-routes`, is wired and `.metaobjects/config.json` has no `api.guard`,
  `verify` advises once. It never fails a build. Set `"api": { "guard": "required" }` (permission point per
  verb) or `"api": { "guard": "open" }` (explicit open routes). See
  [api-contract](api-contract.md#guarded-crud-routes-apiguard-adr-0066-amendment-1).
- **`WARN_TENANT_SEQUENCE_KEY`, `WARN_TENANT_GLOBAL_KEY` and `WARN_TENANT_GLOBAL_KEY_UNKNOWN`
  (TypeScript).** Only when `.metaobjects/config.json` sets `tenancy`. They report a tenant's rows
  with a sequence for a primary key, an `identity.secondary` on them that is unique across all
  tenants, and an entry of `verify.tenancy.globalKeys` that names no key. They never fail a build.
  See [tenant scoping](tenancy.md#meta-verify-advice).
- **`WARN_HIDDEN_FIELD_WRITABLE` (TypeScript).** When a field on a concrete writable entity
  declares `view.hidden` for forms (`view.hidden` is registered for TypeScript only) and the
  generated API still accepts it on write (not excluded by `@formExclude: true`,
  `@mutability: "readOnly"`, `@autoSet`, an auto-generated primary key, an `origin.*`, a TPH
  discriminator pin, or a credential view), `verify` advises. It never fails a build. Gated by
  [`fixtures/hidden-field-writable-conformance/`](../../fixtures/hidden-field-writable-conformance/README.md).
- **`WARN_PLACE_UNREACHABLE` and `WARN_PLACE_NO_COMPONENT` (TypeScript).** Screen-map advisories
  on places that no frame reaches, and written places with no bound component. They never fail a
  build. See [shared screen file](screens-shared-file.md) (build failures and advisories).
- **The requirement gate runs on every `verify`, in every port**
  ([ADR-0057](../../spec/decisions/ADR-0057-requirement-checks-and-tests-in-every-port.md)).
  It is not a subverb and nothing mutes it. A model with no `requirement.*` node gets no
  summary line and no change to the exit code; when it declares a writable entity it gets one
  warning, `WARN_REQUIREMENT_LEDGER_EMPTY`, which never fails a build and which
  `"verify": { "requirements": { "missing": "off" } }` in `.metaobjects/config.json` turns off,
  in every port (an empty ledger file counts as none; [requirements.md](requirements.md#a-project-with-no-requirements),
  [ADR-0057 Amendment 1](../../spec/decisions/ADR-0057-requirement-checks-and-tests-in-every-port.md#amendment-1-2026-12-05-a-project-that-stores-data-and-declares-no-requirement-is-advised)).
  A model with one gets the ledger summary on every
  run, and an error (a link above the floor, a dangling reference on a `live` or `partial`
  requirement, a live policy applied to nothing) exits non-zero. Unlike the lints above,
  this one can fail the build. Three settings in the same block, `levels`, `levelOne` and
  `answered`, make it refuse a requirement with no place in the tree, more level 1s than
  declared and defaults nobody has answered; each is off when absent, and with one of them on
  the generate command of every port writes nothing while the gate reports an error
  ([requirements.md](requirements.md#refusing-a-wrong-shape-levels-levelone-answered)).
  Its warnings can be raised to errors, per port. The
  `--require-verified` switch for unverified requirements is documented with
  `--requirement-results` in [requirements.md](requirements.md#verifying-against-test-results---requirement-results):

  | CLI | Flag | Environment |
  |---|---|---|
  | Node `meta verify` | `--require-implementers` | `META_REQUIRE_IMPLEMENTERS=1` |
  | `dotnet meta verify` | `--require-implementers` | `META_REQUIRE_IMPLEMENTERS=1` |
  | `mvn metaobjects:verify` | `-Dmeta.verify.requireImplementers=true` | `META_REQUIRE_IMPLEMENTERS=1` |
  | `metaobjects verify` | `--require-implementers` | `META_REQUIRE_IMPLEMENTERS=1` |
  | `cargo meta verify` | `--require-implementers` | `META_REQUIRE_IMPLEMENTERS=1` |

  The switch reports `WARN_REQUIREMENT_NOTHING_IMPLEMENTS` (a live functional requirement
  that nothing implements) at severity `error`, under the same code, and changes no other
  finding. The codes, severities and message text are identical in every port, gated by
  [`fixtures/requirement-check-conformance/`](../../fixtures/requirement-check-conformance/README.md).
  The seven requirement *authoring-lint* advisories are still printed by the Node `meta`
  only. See [requirements.md](requirements.md#the-gate-in-every-port).
- **The business-rules gate runs on every `verify`, in every port**
  ([ADR-0066](../../spec/decisions/ADR-0066-business-rules-operations-and-lifecycles.md)).
  It is not a subverb and nothing mutes it. A model with no operation and no transition gets no
  line. A model with one gets a summary line, and an error-severity finding exits non-zero. The
  codes, settings and the checks are in [business-rules.md](business-rules.md#what-verify-reports).
  Rust's bare `cargo meta verify` runs it too, beside the codegen drift, template and requirement gates; `verify --codegen` or `verify --templates` runs that gate alone (plus the requirement gate when requirement flags, env vars, `verify.requirements.verified: required`, or `levels`, `levelOne` or `answered` in the same block ask for it).
- **The renames check runs on every `verify`, in every port, and never fails a build**
  ([ADR-0076](../../spec/decisions/ADR-0076-renamed-from.md)). It lists the old names a
  `@renamedFrom` records that no MetaObjects tool changes: a name in another store, a key in stored
  JSON, a derived permission
  ([Renames and populated tables](migrations-and-drift.md#renames-and-populated-tables)).
- **The model-rules gate runs whole-model rules a provider registers (Node `meta`,
  `dotnet meta verify`, `mvn metaobjects:verify`, which Kotlin shares, `metaobjects verify` and
  `cargo meta verify`).** The loader never runs one, so a model that breaks one still loads; an
  `error` finding exits non-zero, a `warn` never does. The Node `meta` lists it as the
  `model-rules` gate row, with `modelRules` and `modelRulesCounts` in `--format json`;
  `dotnet meta verify`, Python's `metaobjects verify` and a bare `cargo meta verify` print the
  same summary line and findings on stderr, and `metaobjects:verify` logs them and fails the build on an `error` finding. It is gated by
  [`fixtures/model-rules-conformance/`](../../fixtures/model-rules-conformance/README.md). Since
  1.4.0 core registers eight rules across three providers: `append-only-cascade-delete` and `credential-by-view` on
  `metaobjects-core-types`, `default-is-expression` on `metaobjects-db`, and five over the systems vocabulary (`apis`, `extracts`, `schedules`,
  `security`, `triggers`;
  [ADR-0070 Amendment 5](../../spec/decisions/ADR-0070-systems-estates-and-apis.md#amendment-5-2026-12-16-the-core-systems-rules),
  the `security` rule in [ADR-0070 Amendment 8](../../spec/decisions/ADR-0070-systems-estates-and-apis.md#amendment-8-2026-12-23-the-security-rules), and the `triggers` rule in [ADR-0070 Amendment 9](../../spec/decisions/ADR-0070-systems-estates-and-apis.md#amendment-9-2026-12-25-job-triggers-held-tokens-and-the-triggers-rule)) on
  `metaobjects-systems-core`. So every project gets the gate row; a model that declares no system,
  no `view.password` without `@secret`, no SQL expression in `@default` and no `@appendOnly` finds nothing:

  | Rule | Code |
  |---|---|
  | A delete rule that would delete the rows of an [`@appendOnly`](audit.md) object along with another record (advisory) | `WARN_APPEND_ONLY_CASCADE_DELETE` |
  | A field that carries `view.password` without effective `@secret: true` (advisory; marking a credential through a UI view is deprecated — add `@secret: true` or run `meta upgrade --apply`. On a value object's member the message says that the value **is sent**, and to move the secret to the entity) | `WARN_CREDENTIAL_BY_VIEW` |
  | A field whose `@default` is one of the [old spellings of a SQL expression](field-types.md#default-values--default-and-dbdefault) (advisory; run `meta upgrade --apply` to write it as `@dbDefault`) | `WARN_DEFAULT_IS_EXPRESSION` |
  | An API declared in the project's own sources (not a dependency's) is named in the `@provides` of exactly one app. Runs only when the own sources declare a `system.software` | `ERR_API_NO_PROVIDER`, `ERR_API_TWO_PROVIDERS` |
  | An `api.eventing` or `api.batch` an app provides is in the `@carries` of exactly one resource of the app's system. A system that declares no resource is known only by its contract, and is not judged | `ERR_API_NOT_CARRIED` |
  | A job with `@extracts` runs as a role that holds a grant on the resource (and schema) the extracted object's source names, directly or through a role group it is a `@memberOf` (transitively) | `ERR_EXTRACT_NOT_GRANTED` |
  | A materialized view a job extracts is one its role may refresh (`maintain: true` or `access: owner`, directly or through a `@memberOf` group); advice | `WARN_MATVIEW_NEVER_REFRESHED` |
  | Every field an `operation.export` of the job's batch API promises (its `@outputRef`) is on the extracted object, with the same subtype and array-ness | `ERR_EXTRACT_SHAPE_MISMATCH` |
  | A job's `@schedule` runs in every calendar period (UTC; a week starts on Monday) of each export's and import's `@frequency`, and by an export's `@availableBy` within it. A schedule that does not read as one cron line is not judged | `ERR_SCHEDULE_BREAKS_PROMISE` |
  | A job's trigger (`@onMessages`, `@onEvents`, `@onFiles`) is not backed by a grant its `@runsAs` role holds (`consume` on the queue, a grant covering the event's API, `read` or better on the store) | `ERR_TRIGGER_NOT_GRANTED` |
  | A browser or device client (`app.client`) holds no direct grant on a backing resource (`grant.rdb`, `grant.objectStore`, `grant.volume`, `grant.keyValue`, `grant.document`, `grant.search`, `grant.queue`, `grant.stream`), directly or through a `@memberOf` group | `ERR_CLIENT_STORE_GRANT` |
  | A running service (`app.service`) does not run as a role holding `grant.rdb @access: owner`, directly or through a `@memberOf` group (keep `owner` on a migration role); advice | `WARN_SERVICE_RUNS_AS_OWNER` |
  | One declared credential (`credential.*`) is not presented by two or more distinct roles of its system (`role @credential`, `grant.api @credential` or a store grant's `@credential`); advice | `WARN_CREDENTIAL_SHARED` |
  | A `grant.api` on an API that declares more than one operation names the operations it needs in `@operations` rather than omitting `@operations` and granting all of them; advice | `WARN_GRANT_ALL_OPERATIONS` |

  The delivery pack's `residency` rule adds `WARN_ADOPTED_KEY_UNNAMED` (`packs/delivery/README.md`).

### The prompt directory: `--prompts` everywhere (F101)

`verify --templates` selects the gate; the DIRECTORY it resolves `template.*` refs against is
**`--prompts <dir>`** on every port. It used to be spelled three ways, which is the kind of
divergence that costs a polyglot adopter an afternoon:

| Port | Converged (use this) | Still accepted | Notes |
|---|---|---|---|
| Node `meta` | `--prompts <dir>` | — | the reference; always spelled this way. With no flag, `templates` in `metaobjects.config.ts` (relative to that file) names the directory, the key Python reads from `metaobjects.config.yaml`; the flag wins over it |
| `metaobjects` (Python) | `--prompts <dir>` | `--templates-root <dir>` | alias, deprecated in 1.1 |
| `dotnet meta` (C#) | `--prompts <dir>` | `--templates <root>` (inline value) | alias, deprecated in 1.1 |

The old spellings **keep working**. The 1.0 CLI surface is frozen, so adding a spelling is
additive and a patch may do it; REMOVING one is a major event. They are deprecated in 1.1 and
removed no earlier than a major — an adopter's scripts do not break at a patch or a minor.

Why `--prompts` won rather than the majority spelling: `--templates` is already the subverb's
name on all three ports, and a flag that both selects a gate and carries its argument is the
part people get wrong. On C# `--prompts` sets the directory only — it does not imply the gate,
exactly as `--out` does not imply `--codegen`.

**And when you name no directory at all, `prompts/` is what every port that HAS a
default looks for first** (1.0.5). The Node CLI has always defaulted to `prompts`; `dotnet meta gen` and
`metaobjects gen` defaulted to `templates`, so a project laid out the way the Node CLI
describes had a `gen` looking somewhere its bodies were not — the `render-helper` generator
silently resolving refs against a directory that did not exist. The rule is now
`prompts/` **if that directory exists**, else `templates/`.

The Node CLI reads a different default: with no `--prompts`, `verify --templates` and
`prompt-snapshot` take `templates` from `metaobjects.config.ts` (relative to that file), and
`prompts/` only when that key is absent. The flag wins over the key.

A FALLBACK, never a flip: `prompts/` has to be there before it wins, so a project whose
bodies live in `templates/` resolves exactly where it always did. That is what makes the
correction shippable in a PATCH — flipping outright would move where an existing project's
refs come from, and it would fail by finding nothing rather than by saying so. The Maven
plugin is unaffected: it has no default and refuses without an explicit `<templateRoot>`,
which is a stricter answer to the same question and stays as it is.

**Port status (staged per ADR-0021):** the **TypeScript Node `meta` is the
reference** and implements all three subverbs today. **Python `metaobjects`
ships the subverbs**: `verify --codegen` (regen-to-temp + diff vs `--out`; every emitted `.py`
module must compile first, so generated Python that does not compile fails), `verify --templates` (each `template.*` node's `{{field}}`
↔ payload-VO field tree via the render `verify()` gate, resolving refs through a
filesystem provider rooted at `--prompts`; on its own it checks prompt templates only and
neither compares nor compiles generated code), and `verify --db` which is
**cleanly rejected with exit 2** ("schema verify is the migrate engine,
ADR-0015"). Bare `verify` runs `--codegen` and `--templates`, so it compiles generated Python too
(the template gate is skipped
with a note when the run names no config and no `--prompts`). The **C# `dotnet
meta`** port likewise ships the codegen-side subverbs: `verify --templates` (its
historical template/prompt drift gate), `verify
--codegen` (regenerate the configured generators in memory and diff against
the committed `--out` tree, never touching it), and a **clean `--db` rejection
(exit 2)** — bare `dotnet meta verify` runs `--templates` and, when an output
directory and `codegen/Generators.cs` are present, `--codegen`. The output directory is
`csharp.outDir` in `.metaobjects/config.json` (the same setting `gen` writes to); `--out <dir>`
wins over it. With neither, the codegen gate is skipped with a note that names the setting. The
namespace of each type comes from its metadata package (`acme::billing` is `Acme.Billing`);
`csharp.namespace` there (or `--namespace`) replaces that with one flat namespace for types no
package binding places, read the same way by `gen` and `verify`. A bare run prints the subverb note. The **Java/Kotlin `mvn metaobjects:verify`** port expresses the same vocabulary as a
`mode` parameter (Maven goals are parameter-driven, not flag-driven). With `mode` unset the goal
runs both gates below, skipping the template gate with a note when no `templateRoot` is set.
`-Dmeta.verify.mode=codegen`
(codegen only, byte-identical to the historical goal — regen-to-temp + diff vs committed
output; drift is computed per **unique `outputDir`** over the whole `<generators>`
selection, so several generators may share one `outputDir` without cross-flagging each
other's committed files as stale) and `-Dmeta.verify.mode=templates` (each `template.*` node's `{{field}}`↔payload-VO
field tree via the render `Verify` engine, resolving refs through a filesystem provider rooted
at `-Dmeta.verify.templateRoot`), and `-Dmeta.verify.mode=deps` (opt-in, never in the unset default set: the dependency drift check of `verify --deps`, resolving `path` dependencies only; see the Java port page). The one goal covers BOTH Java (`codegen-spring`) and Kotlin
(`codegen-kotlin`) since they share it. `mode=db` is **cleanly rejected** ("schema verify is the
migrate engine, ADR-0015"); an unknown mode fails listing the valid ones. (The live-database check `--db` stays in the Node CLI by the ADR-0015 design, and runs against a schema built by any tool — see below.) The **Rust `cargo meta`** port runs the codegen
and template gates: bare `cargo meta verify` renders the generated crates in memory and diffs
them (a local run may answer from the stored skip key; `--full`, or a set `CI`, always renders),
checks every `template.*` body under `prompts/` (or `--prompts <dir>`) against its payload value
object plus each prompt's `@responseRef` reply, and runs the business-rules gate; `--codegen` and
`--templates` run one gate alone, `--deps` runs the opt-in dependency drift check (`path`
transport only); the requirement gate runs with a narrowed `verify` when a requirement flag or setting asks for it ([the Rust port
page](../ports/rust.md)). It does report the one advisory about an absent ledger,
`WARN_REQUIREMENT_LEDGER_EMPTY`, with the same rule, text and off switch as the other ports.

## Owned generators: the unchanged-copy notice, `eject --undo`, and `gen --strict`

You are expected to own generators, but not to carry a copy that never changed. An ejected copy
that is still the shipped reference stays at the release it was copied from, so `gen` names
those copies in one line and a flag takes them back. A copy you changed is never touched
unless you name it and pass the force flag.

| Port | Notice | Take unchanged copies back | Unknown attribute in `gen` |
| --- | --- | --- | --- |
| TypeScript | `meta gen` | `meta eject --undo [<name>...] [--force]` | warns; `meta gen --strict` is an error |
| Python | `metaobjects gen` | `metaobjects eject --undo [<name>...] [--force]` | warns; `metaobjects gen --strict` is an error |
| Java / Kotlin | `metaobjects:generate` | `mvn metaobjects:eject -Dundo=true [-Dnames=a,b] [-Dforce=true]` | already an error (as `verify`); `-Dmeta.lax=true` relaxes both goals |
| C# | `dotnet meta gen` | `dotnet meta eject --undo [<name>...] [--force]` | warns; `dotnet meta gen --strict` is an error |

Undo with no names removes every copy that is the shipped reference; with names, any named copy
that differs refuses the whole call and removes nothing. It never edits your generator list
(`metaobjects.config.ts`, `codegen/Generators.cs`, `pom.xml`, `metaobjects.config.yaml`): it prints the
edit that points each entry back at the shipped generator. `--strict` exits 1 and writes
nothing. No port has a `doctor` command: `eject --list` (or the matching goal) is the report.

## `gen` skips a run when nothing changed — and `--force` runs it anyway (ADR-0064)

Every port's `gen` loads the metadata, then computes a key before it renders anything: the
loaded model (each node in its canonical effective form, so reformatting or splitting a metadata
file changes nothing) plus everything the generators are built from (the engine's built code,
every generator package the config imports beyond the engine's own (a pack or a third-party
package: by its content when linked, by its version when installed), the codegen config and every
owned generator, the template roots, declared extra inputs, the project config, the
output-changing flags). When the key matches the last successful run and
every generated file still holds the bytes that run left, `gen` says so and renders and writes
nothing. The key lives in `.metaobjects/.gen-state/.fingerprint-<port>.json` (on the JVM,
one per owner module), which is not committed.

| flag | ports | what it does |
|---|---|---|
| `gen --force` | `meta`, `metaobjects`, `dotnet meta` | render everything, even when nothing changed |
| `-Dmetaobjects.force=true` / `<force>true</force>` | Maven (Java, Kotlin) | the same |
| `verify --codegen --full` | `meta`, `metaobjects`, `dotnet meta` | render and compare, even when a local run could answer from the key |
| `-Dmetaobjects.verify.full=true` | Maven (Java, Kotlin) | the same |

A generator that reads something the key does not cover declares it (`inputs: [...]` in
TypeScript, its port's equivalent elsewhere); one that cannot say what it reads sets
`cache: false`, and a run that includes it never skips. In CI (`CI` set) `verify --codegen`
always renders and compares everything, so a key that missed an input is caught before it
ships. When `verify` renders, it compares in memory: no temp tree is written.

## `gen` refuses rather than guesses — and `--baseline` is how you answer it

Every port's `gen` decides per file whether it may overwrite, from a committed hash
manifest (`.metaobjects/.gen-state/.hashes/`). A file that still hashes to what the
generator recorded writing is safe to overwrite; one that was edited, or that no record
covers, is **refused by name and left exactly as it is**. The TypeScript `gen` first tries to
merge an edited file, against its local snapshot or, on a fresh clone, against output rebuilt
from the metadata at HEAD
([when it can](own-your-codegen.md#recovering-a-refused-file-on-a-machine-that-never-generated-it)).

**A refusal fails the run — exit 1 — on every port.** TypeScript has always done this;
Python and C# printed the warning and exited 0 until 1.0, so an adopter who wired `gen`
into CI as a drift gate was green while codegen was refusing to write. If a build starts
failing on this at 1.0, it was already not protecting anything; the remedy below is the
one-time fix.

| flag | ports | what it does |
|---|---|---|
| `--baseline=default` | all | the above: refuse what cannot be proved to be generated output |
| `--baseline=adopt` | TS · Python · C# | record the files you HAVE as the merge base and **write nothing** |
| `--baseline=fresh` | TS only | overwrite the refused files from fresh output and re-baseline (**discards** hand edits). A local snapshot body for a path the manifest has no record of is ignored, not merged against, so stale content from an earlier checkout is not kept as a hand edit |

`--baseline` answers for one run. To decide once, per generator, set `handEdits` on its
entry instead:

| setting | ports | what it does |
|---|---|---|
| `handEdits: keep` | all | the default: an edited generated file is refused, and so is an edited file no generator emits any more. TypeScript first merges an edited file it can rebuild (above) |
| `handEdits: overwrite` | all | replace that generator's edited files with fresh output and re-baseline them; the orphan sweep deletes an edited file no generator emits any more when every generator writing into its directory overwrites. Each discarded file is named. A file the manifest has no record of is still refused |

| | `--baseline=fresh` | `handEdits: overwrite` |
|---|---|---|
| scope | one run, every generator | every run, one generator |
| a file with no manifest record | overwritten | refused |
| an edited orphan | untouched | deleted (when the whole directory overwrites) |
| `verify --codegen` | not affected | reports the edit as drift that `gen` fixes |

Syntax per port, and the orphan rule both follow:
[own-your-codegen](own-your-codegen.md#handedits-keep-or-discard-edits-to-one-generators-files).

**`adopt` exists because the refusal's own remedy was unreachable.** It told you to commit
`.hashes/` — but nothing writes a manifest until a `gen` succeeds, and a run where
every file refuses writes none, so there was nothing to commit and the next run refused
identically. `adopt` breaks that loop: it records what is on disk, writes not one byte of
output, and leaves the manifest to commit. Then `gen` again, and the regeneration
arrives as its own reviewable diff.

**What adopting declares** — say this out loud before running it: that the files you have
*are* generated output. It protects edits made from that point on, because they finally
have a base to merge against. An edit already inside one of those files becomes part of
the base, so the next `gen` will replace it. Commit first, then read that second diff.
Where the edit is the point, the sequence that keeps it is in
[own-your-codegen](own-your-codegen.md#recovering-a-refused-file-on-a-machine-that-never-generated-it),
and it needs `--baseline=fresh` (TypeScript). Python and C# implement `default` and
`adopt` only; there, discard a refused file by deleting it and re-running, which writes it
as new.

## The documentation generators — and the `agent/` pages

Documentation is written by `meta gen`, from entries in `generators`, like code
(ADR-0034 Amendment 9; `meta docs` was removed in 1.1.0 and prints where its work went).
Nothing is written that the list does not declare. Each factory below comes from
`@metaobjectsdev/codegen-ts/generators` and writes to the target named `docs` unless given
`target`; a run that lists one while `targets` declares no `docs` is refused by name, so
documentation never lands in the code's output directory by default.

| Generator | Factory | What it writes |
|---|---|---|
| `api-docs` | `apiDocsFile()` | The generated SDK reference under `api/` — types, endpoints, filter operators — plus `AGENT-API.md`, its condensed agent form. |
| `requirements` | `requirementsFile()` | The declared ledger, as `requirements.toon` (people read it in the explorer, `docs-site`); nothing for a model with no `requirement.*` node. |
| `agent-docs` | `agentDocsFile()` | Three pages an agent reads BEFORE touching a tier (below), under `agent/`. |
| `metamodel-docs` | `metamodelDocsFile()` | The reference of the BUILT-IN metamodel (every registered type, subtype and attribute), not your model, under `metamodel/`. Its rendered form is published at <https://metaobjects.dev/reference>. |
| `docs-site` | `docsSiteFile()` | The HTML site under `site/`: the model explorer ([explorer-site.md](explorer-site.md)); `meta eject docs-site` copies its templates and assets to `codegen/docs-site/` for you to change. |

```ts
targets: { docs: { outDir: "./docs/generated" } },
generators: [entityFile(), routesFile(), docsSiteFile(), apiDocsFile(), agentDocsFile()],
```

`meta gen --generators docs-site,api-docs,agent-docs` writes only those entries; a name the config
does not declare is refused. Every one but `docs-site` can be replaced by a copy you own
(`meta eject <name>`), listed in `generators` in place of the factory. See
[own-your-codegen](own-your-codegen.md#the-docs-generators-are-generators-like-the-rest). A
config that fails to load stops `meta gen`: the load error, exit 2, nothing written.

The runner reads the directory each `apiDocsFile()` writes to, per target, and hands it to
every generator (`ctx.docs`). `docsFile()` (the per-object Markdown pages and `README.md`
overview) was removed in 1.3.0: `meta gen` refuses `"docs"` and the `docsFile` import and
points to `docsSiteFile()` for people and `agentDocsFile()` for agents.
`apiDocsFile({ modelSurface })` defaults to false; `modelBaseUrl` still works.

### The `agent/` surface

- **`agent/schema.md`** — before touching persistence. Per table: the column, the FIELD
  that declared it, the declared type, the dialect SQL type, nullability, default and key
  role; then indexes, foreign keys and checks; then views with their `origin.*` lineage,
  relationships, and enums with their member sets. It **cites the migrations rather than
  restating the DDL** — the migration files are the DDL, they are generated, and a page
  that reproduces `CREATE TABLE` is a second spelling that goes stale.
  It lists the tables `meta migrate` manages: an abstract base, a sourceless object, an
  `@unmanaged` object and an object outside the project's scope have none, and a TPH
  hierarchy is one table. A project whose tables are all owned elsewhere gets views only.
- **`agent/ui.md`** — before touching a form or a grid. Per field: the control the form
  renders, label, HTML type, rules, form-excluded, and what the LIST endpoint accepts for
  filtering and sorting; for a field with several named views and no `group.views`, every
  view is listed; plus each declared `layout.dataGrid`. The endpoint under each
  object is the FULL address the routes mount it at — `apiPrefix` included — and it agrees
  with the object's own `$path`, because `$path` IS that address: a TPH subtype is served
  under its discriminator base, so `Car.$path` is `/vehicles/car`, never `/cars`.
- **`agent/requirements.md`** — before adding a capability. The ledger plus a **node
  index**: every claimed node → the requirements claiming it, at every grain, with the
  literal FQN on every line.

Two properties worth knowing:

**Every page is derived from a builder that already exists**, and none has a derivation of
its own. The schema page reads the expected-schema snapshot `meta migrate` diffs and emits
from (with no dialect, it is the model-only page every port writes, read off the docs view's
`storage` section); the UI page reads the same descriptor emitted as the `<Entity>` const that
`useEntityForm` consumes at runtime; the requirements page reads the docs view's requirements, as the ledger surface does in every
port. A page an agent is told to trust has to
be true, and this is the only way to keep three more of them true.

**An empty page is no file.** Each renders nothing when its tier has nothing to describe —
no table or view, no generated UI, no ledger — so a project sees only the pages it has
content for, and one with none sees no `agent/` directory at all.

Physical names, the dialect and view dispatch all come from `metaobjects.config.ts`, which
`meta gen` always has. The neutral model pages make no use of them and stay neutral. `agent/schema.md` asks the same
guard `meta gen` does — a model that emits database code must declare a `dialect`, and
`DEFAULT_DIALECT` is inert — so the physical page is skipped, with the runner's own message, exactly
when `meta gen` would refuse the model, and also when the expected schema cannot be built at
all (a primary-key move, a duplicate physical name: conditions `meta migrate` reports
properly, and docs must not be the command that fails on them).

`meta verify --codegen` (above) is what keeps the committed pages honest, including the
skips: a generated page committed in `agent/` that a fresh run no longer writes (the
previous schema's `agent/schema.md`, say) is reported as drift, so a skip cannot leave a
stale page in place, green. A hand-written file in the docs directory is left alone.

## The contract emitters: `contract-schema` and `openapi`

Two stock generators write the REST contract as standard documents. They are entries in
`generators` like any other, imported from `@metaobjectsdev/codegen-ts/generators`.

| Generator | Factory | What it writes |
|---|---|---|
| `contract-schema` | `jsonSchemaFile()` | JSON Schema 2020-12 for each object's read, create and update shapes, under `schemas/`. `profile: "strict"` writes one structured-output `<Name>.strict.schema.json` per object instead. |
| `openapi` | `openApiFile()` | One OpenAPI 3.1 document for the generated REST surface, `openapi.json`. |

Generate only these entries:

```bash
meta gen --generators openapi,contract-schema
```

`verify --codegen` fails when a document is stale:

```bash
meta verify --codegen
```

And to change what they write, copy them:

```bash
meta eject contract-schema openapi
```

There is no verify flag for them and none is needed: `verify --codegen` re-runs every declared entry.
Both run through the Node `meta` CLI on every port, because their output does not depend on the server
language. A project on another port passes `expose` to `openApiFile()`. To check a change against the
last release, compare two emitted documents with oasdiff. See
[contract-emitters.md](contract-emitters.md) and
[the recipe](../recipes/check-api-against-last-release.md).

## Declarative config (`metaobjects.config.yaml`) — Python codegen

The Python `metaobjects` CLI reads its generator list from a declarative project config,
`metaobjects.config.yaml` (#267; since 1.1.0 the only list, ADR-0034 Amendment 9). Its
**`targets` registry uses the TS `metaobjects.config.ts` vocabulary** (named targets, each
with its own `outDir`) — a polyglot adopter learns one targets-registry shape regardless of
port. The keys are not identical beyond that: a Python target carries its own `generators`,
`entities` and `templateSpec`, and `requirementTests` and `apiDocs` are blocks that exist only
here, where TypeScript passes those generators' options in code. A JSON Schema ships at
[`server/python/src/metaobjects/codegen/metaobjects-config.schema.json`](../../server/python/src/metaobjects/codegen/metaobjects-config.schema.json)
for editor autocomplete and non-Python validation.

```yaml
metadata: metaobjects            # optional, default "metaobjects" — relative to this file
providers:                       # optional; "module:symbol" refs, resolved config-relative (no PYTHONPATH=)
  - my_project.providers:register_custom_types
libraries: [ai]                  # optional; MetaObjects-shipped library packages (see below)
requirementTests:                # optional; options of the `requirement-tests` generator, every key optional
  witnessModule: tests.requirement_witnesses   # the default
  grain: concern                 # or: member
  filter: codegen.requirement_hooks:include    # "module:symbol", resolved config-relative
  renderer: codegen.requirement_hooks:render   # "module:symbol", resolved config-relative
  warnUncovered: true            # the default
templates: prompts               # optional; where template refs resolve from (default prompts/, else templates/)
apiDocs:                         # optional; options of the `api-docs` generator, every key optional
  apiSubDir: api/python          # the default
  projectName: shop              # default "project"
  modelBaseUrl: https://docs.example.com/model
targets:
  api:
    outDir: src/generated/api
    generators: [entity, filter-allowlist, service, routes]   # stable names from `metaobjects gen --list`,
                                 # or an owned copy as "module:symbol". Nothing runs that is not listed.
  admin:
    outDir: src/generated/admin
    generators:
      - entity
      - name: filter-allowlist   # an entry may be a mapping: a generator limited to part of the target
        packages: [shop::catalog]
        entities: [Book]
      - name: report-export      # and given its own settings
        options: {maxRows: 5000, xmlNulls: nil, csvBom: true}
    entities: [Author, Book]     # optional allowlist; omit = every entity
  docs:
    outDir: docs/python          # a directory of its own: another port's pages here read as drift
    generators: [api-docs]       # the api reference is an entry like any other
    templateSpec: template-spec.json   # optional; a declarative template-spec, relative to this file
```

- **`metaobjects gen`** loads the config and metadata once and runs every target into its
  own `outDir`, with a cross-target guard against two targets writing the same output path.
  `--target <name>` scopes the run to a single target; `--generators <names>` narrows it to
  the declared entries named (an owned entry matches its registry name too) and refuses a
  name no target declares. A target whose `generators` is empty writes nothing and says so.
- **A `generators` entry may be a mapping** `{name, handEdits, packages, entities, options}`:
  - `packages` (metadata packages such as `shop::catalog`) and `entities` (short object names)
    limit that one generator to part of the target, inside the target's own `entities`. The
    selection narrows what the generator is given, so a whole-model file it writes (shared enums,
    a report writer) is built from the selected objects only. A name the target holds no object
    for is refused, not skipped: a typo there would otherwise drop the generator's output and
    the run would still report success.
  - `options` are the generator's own settings, keyed in the camelCase every key in this file
    uses (`maxRows`) and handed to the generator as snake_case keyword arguments (`max_rows`).
    `metaobjects gen --list` names the options each packaged generator takes (`report-export`:
    `maxRows`, `xmlNulls`, `csvBom`; `routes`: `reportMaxRows`); an option a generator does not
    take is refused and the message lists the ones it does. A team's own generator (`module:symbol`)
    gets them the same way: as keyword arguments to its factory or class (a `**options` factory
    takes any), or, for a factory that takes the build context, as `ctx.options`, exactly as
    written. A factory that takes none, and a ready-made generator instance, refuse them.
- **`metaobjects verify --codegen`** — also run by bare `verify`, which adds `--templates`
  (see above) — regenerates the same list in memory (the exact `gen`
  pipeline, including the cross-target duplicate-output-path guard) and diffs each **unique
  `outDir`** against the union of the co-resident targets' regen, aggregating the exit code
  (non-zero if *any* outDir has drifted). Targets sharing an `outDir` are verified together,
  so a shared `outDir` is never a false-positive `extra`. `--target` widens to the
  `outDir`-sharing closure (an `outDir` is verified as a unit). Strict-attr loading
  (ADR-0023) still applies unless `--lax` is passed.
- **`--config <path>`** picks the config file explicitly on either command; without it both
  look for `./metaobjects.config.yaml` in the current directory. **No config is an error**:
  `gen` and `verify --codegen` print `no metaobjects.config.yaml`, exit 2 and write nothing.
- **Run options still apply to the list:** `--entities` (narrows the entities each target writes; a
  target's own `entities` still bounds its model),
  `--provider` (added to `providers`), `--templates` (`--prompts` on `verify`), `--baseline`.
  Column naming is not a run option: it is `naming` in `.metaobjects/config.json`, which every
  port reads, and `--column-naming` is refused
  ([physical-naming.md](migrations/physical-naming.md)).
- **Providers resolve config-relative.** A `providers:` entry is imported
  with the config file's own directory prepended to `sys.path`, so a
  consumer provider module living beside the config resolves with no
  `PYTHONPATH=` needed (unlike `--provider module:symbol`, which relies on the ambient
  environment).
- **Not read since 1.1.0.** The positional `<metadata_dir>` and `--out` of `gen` (and `--out`
  of `verify --codegen`) are refused with a line naming `metadata` and the targets' `outDir`;
  `--template-spec` is refused in favour of a target's `templateSpec`; a top-level `docs`
  block fails `gen` with `found 1.0 docs configuration`. See
  [the migration section](migrations/docs-are-generators.md#python).

## `libraries` — opting into a MetaObjects-shipped library package

MetaObjects ships a small set of declared designs under `library/` — see
[libraries.md](libraries.md) for what they are and how to adapt one. A project opts into
one by name, and its nodes become available to `extends`:

```jsonc
// .metaobjects/config.json  — the port-neutral file, beside `dependencies`
{ "schema_version": 1, "sources": [], "libraries": ["ai"] }
```

```yaml
# metaobjects.config.yaml  (Python `metaobjects`)
libraries: [ai]
```

```jsonc
// then, in your own metadata
{ "object.entity": { "name": "AgentCall", "extends": "metaobjects::ai::LlmCallBase", ... } }
```

- **A LAYER at a time.** A token is `<library>` or `<library>/<layer>`; the bare name is
  the CORE layer, which declares no `source.rdb` and therefore adds **no tables and no
  generated code**. `"ai/db"` adds the persistence layer and IMPLIES `"ai"` (a db layer
  is nothing but `overlay: true` redeclarations, so without its base it would be
  `ERR_OVERLAY_NO_TARGET`). A token whose LAYER is unknown is dropped WHOLE rather than
  reduced to its core — implying the core from a mistyped `ai/database` would hand you
  an inert core and no tables, with no diagnostic.
- **It lives in `.metaobjects/config.json`**, not in `metaobjects.config.ts`. Which
  designs a project adopts is a fact about the PROJECT, not about how one port generates
  code from it; that file is the port-neutral one every port already reads. A config
  still carrying the old key gets a pointed error rather than silence.
- **Opt-in, never automatic.** A library package registers real top-level nodes. A project
  that never references one should not find them in its model, its generated output or its
  docs — so nothing is loaded until the key names it.
- **An unknown name is a hard config error** that lists the packages this version ships.
  The programmatic loader API skips an unrecognised package instead, deliberately: an API
  caller asking for something a given version does not ship should still be able to load
  its own metadata, but a name a human typed into a config file is a mistake worth failing
  on — skipped, it resurfaces later as `ERR_UNRESOLVED_SUPER` pointing at the adopter's own
  metadata, which is the wrong place to send someone looking.
- **Every command that loads metadata honours it** — `gen`, `verify`, `docs`, `migrate`,
  `prompt-snapshot`. It was previously reachable only from the programmatic
  `MetaDataLoader.fromDirectory`, which no CLI uses, so a generator that consumes a library
  was registered *for* the command line while its input was unreachable *through* it
  ([#333](https://github.com/metaobjectsdev/metaobjects/issues/333)).

On the JVM the same opt-in also works as a pom element, read by `metaobjects:generate` and
`metaobjects:verify` (both lists are combined):

```xml
<loader>
  <name>my-model</name>
  <libraries><library>ai</library></libraries>
</loader>
```

and programmatically, `MetaDataLoader.fromDirectory(name, dir, opts, List.of("ai"))` or
`loader.setLibraries(List.of("ai"))` before `init()`. Java had neither the option nor an
embed until [#332](https://github.com/metaobjectsdev/metaobjects/issues/332): the port
shipped `LlmTraceHelperGenerator` with no way to load the metadata that generator exists to
consume, and its tests stayed green only by declaring a bespoke `LlmCallBase` inline under
a different package — the bypass ADR-0024 already named, and the reason a port can ship a
generator it cannot feed without anyone noticing.

On C# the opt-in is loader-only — `MetaDataLoader.FromDirectory(dir, new[] { "ai" })` — because
the `dotnet meta` CLI has no project-config file to carry a key. All six ports resolve
`metaobjects::ai::LlmCallBase`; four of them (Node `meta`, Python `metaobjects`, Maven, `cargo meta`) expose
it declaratively.

### `meta eject <library>` — taking the metadata to own

`meta eject` takes generator names AND library names. A library ejects its core and db
layers, plus any add-on layer the project opts into or the command names
(`meta eject iam/signin-db`), into your first DECLARED source root (resolved through `sources`,
never a hard-coded directory) as `meta.<library>.<file>.yaml`, each stamped with a provenance header, and
never overwrites without `--force`. It does not edit your config.

**One step remains, and the loader enforces it**: remove the library from `libraries`.
Left there, the shipped tree and your copy both load and merge asymmetrically —
additions take effect, deletions do not — so the load is refused with
`ERR_LIBRARY_PACKAGE_COLLISION`. Its mirror, `ERR_LIBRARY_PACKAGE_NOT_OWNED`, fires on a
NEW node declared into a library's package while the library is opted in; an
`overlay: true` amendment of one of its own nodes is the documented door and is
untouched.

`meta eject --list` reports, per ejected library, `identical` or `differs` against the
shipped tree with counts changed / only-upstream / only-yours — the same staleness
report it gives for owned generators, one level up.

## `meta gen` / `meta verify` run an advisory anti-pattern pass (Node `meta`)

Both `meta verify` and a real `meta gen` write run (not `--dry-run`) end with a
**"verify-as-teacher"** advisory scan over your authored source. It flags a few
high-precision constructs you hand-rolled that the metadata could model and names
the construct that replaces it:

| Hand-rolled pattern | Suggested construct |
|---|---|
| an aggregate computed by hand (SQL `AVG`/`SUM`, a summing `.reduce(...)`) | For grouped, served or reported figures: `object.report` (dimensions + measures, read-only list route). For a per-row figure on one entity: `object.projection` with `origin.aggregate` and a generated query. |
| money as a float / hand-rolled minor units (`* 100`, `/ 100`, `.toFixed(2)`, `parseFloat` on a money-named operand) | `field.currency` |
| a fixed value set enforced by a SQL `CHECK (... IN (...))` | `field.enum` |

The scan skips comment lines. A `.reduce` counts only when it accumulates into its first
parameter with `+`, and `.tsx`/`.jsx` UI files are not scanned for it, so on-screen totals
are not flagged.

It is **warnings only** — it never changes the exit code (bias to under-flagging;
a >15% false-positive rate is a project kill criterion). This pass is
**Node-`meta`-specific**; the C#/Java/Kotlin/Python codegen surfaces do not run it.

#### Quieting it — two tools, and they are not interchangeable

Reach for the narrow one first. Turning the whole scan off to silence one directory
is how a useful advisory stops being read at all.

| You want to | Use |
|---|---|
| skip a directory whose files you cannot act on | `verify: { antiPatternIgnore: [...] }` in `metaobjects.config.ts` |
| turn the scan off for a run | `--no-antipatterns`, or `META_NO_ANTIPATTERNS=1` |

```ts
// metaobjects.config.ts
export default defineConfig({
  // ...
  verify: { antiPatternIgnore: ["db/changelog/**", "vendor/sql/**"] },
});
```

Path globs relative to the project root; `**` spans separators, and a glob matching
a directory prunes the whole subtree. Declared globs **add** to the built-ins.

**Immutable migration files are already excluded and need no config.** A Flyway
`V001__…sql` / `U001__…sql`, a timestamped `20240115120000_add_users.sql`, a
zero-padded `0000_init.sql`, an `up.sql`/`down.sql` pair, and the `db/migration`
and `migrations` directories are all skipped wherever they live — because those
files are checksummed by the tool that applied them, so a finding on one can never
be acted on. Flyway **repeatable** (`R__`) scripts are deliberately *not* in that
set: Flyway re-applies one when its checksum changes, so editing it is the
sanctioned workflow and a finding on it is actionable.

### Advisory findings (`meta verify`)

`meta verify` adds these advisory rules. Each finding names the exact change, and none fails
the build. The first two flag generated or copied code the project can remove. The next two
ask for the generated constant in place of a string literal. The last two check `package.json`
scripts for a deploy, release or publish that ships unverified, or a regenerate that runs
before the verify:

| Rule | What it finds | The change it names |
|---|---|---|
| `unindexed-foreign-key` | An enforced foreign key with no covering index on its referencing columns (skipped when `migrate.foreignKeyIndexes` is on, or on MySQL) | `"migrate": { "foreignKeyIndexes": true }` or an `index.lookup` |
| `unindexed-query-field` | A `@sortable` or `@filterable` field on a table with no primary key, unique key (`@unique` / `identity.secondary`), or full (non-expression, non-partial) index leading with it — and any sortable text field on an entity whose `layout.dataGrid` sets `@textSortCase` without a matching expression or binary-collation index (`lower(<col> COLLATE "C")` / `lower(<col>)` for `insensitive`, `<col> COLLATE "C"` on PostgreSQL for `sensitive`). Skips views, objects without a table, `@db.indexed: true` fields, and fields already reported as `unindexed-foreign-key`. Text output prints one summary line naming the fields (up to `--limit`), one exact edit, and `--format json`; `--format json`, declines and baselines judge every field individually. A small table does not need an index | an `index.lookup` whose first field is that column, or with `@expr` matching the `@textSortCase` expression (declared on the subtype itself for a field declared only on a single-table (TPH) subtype) |
| `unindexed-symmetric-m2m` | A symmetric many-to-many junction table (`@symmetric: true`) whose reverse FK column leads no primary key, unique key or full (non-expression, non-partial) index (printed on its own line; skipped on MySQL and when `migrate.foreignKeyIndexes` is on). A small table does not need an index | an `index.lookup` whose first field is the reverse FK column |
| `unconsumed-generator` | A generator category (every file one generator wrote) that nothing outside generated code and tests imports. Judged a whole category at a time, never file by file; documentation generators are not judged | `generatorsOff: ["<name>"]` in `metaobjects.config.ts` |
| `stock-generator-copy` | An owned copy in `codegen/generators/` identical to the shipped generator | the package import line, and `meta eject --undo` |
| `retyped-generated-name` | A string literal equal to a name a generated names module exports (`<Entity>.names.ts`, `rules.names.ts`), in a file that does not import it. Literals in a TypeScript type position (`Pick<Row, "a">`, `Record<"a" | "b", T>`, a union declaration) are left alone, and so is a union of string literals with a member no generated module exports | import the constant |
| `enum-literal` | A declared enum member typed as a string, assigned or compared to that enum's field in a file that mentions the entity, where the entity generator exports the constant. A bare local, a union type and a generated file are left alone. `meta gen` prints it too | `<Entity><Field>Enum.enum.<member>` |
| `table-name` | A declared table or view name typed inside SQL text in a string or template literal (`"SELECT … FROM orders"`). A string that is not clearly SQL, a comment, a `.sql` file, a test, a migration and a generated file are left alone. `meta gen` prints it too | `<Entity>Names.sources.<role>.table`; with no `names` generator wired, wire it first |
| `ship-without-verify` | A deploy, release or publish script in `package.json` that never reaches `meta verify`, through its own `pre` script or a script it calls | run `meta verify` first and stop on failure |
| `gen-before-verify` | A `package.json` script that runs `meta gen` and then `meta verify`, so the drift is regenerated away before it is measured | verify first, and regenerate in a separate script |

`unconsumed-generator` advises a category off only when it proved nothing uses it, because
the next `meta gen` deletes the files. Anything that may be a use counts as one: a path or a
glob (including `**` from the source root) that can reach a generated file at any depth, a
directory a plugin autoloader reads, and a dynamic import whose fixed part names an output
directory. Code is looked for in the project (or its workspace) first and then, when something
still looks unused, in the rest of the repository, so an outer project that imports a nested
project's output counts. A plain directory string is read at any depth only inside `outDir` or a target's
`outDir`; a source root such as `./src` reaches only the generated files directly in it. A
dynamic import or `require` of a computed specifier (`import(name)`, or a fixed part above the
output, such as `../${name}`), or a glob whose syntax the scan cannot decide, may name any file,
so in a project that has one, the categories the scan did not see used are reported as
**not checked**, naming that file and line, and nothing is advised off. If that reference
cannot reach generated code, add a plain path glob, an unscoped
`{ path: "scripts/load.ts", reason: "<why it cannot reach generated code>" }`, or a rule-scoped
`{ rule: "unconsumed-generator", path: "scripts/load.ts", reason: "<why>" }` to
`verify.antiPatternIgnore` (entries scoped to another rule or construct do not clear it). The
file's ordinary imports and path strings still count as uses. An unscoped `{ path, reason }`
entry also declines other advisory findings in that file; adding `rule: "unconsumed-generator"`
keeps other rules active there.

**Turning a category off, and back on.** `generatorsOff` lists stable generator names
whose entries stay in `generators` but write nothing. A full `meta gen` then deletes the
files the category wrote before (an edited one is kept and named, like any orphan), and
`meta verify --codegen` stops expecting them. `meta gen --list` marks such an entry
`OFF (generatorsOff)`. Removing the name turns it back on: the next `meta gen` writes every
file of the category again. `--generators` naming an off category is refused with the line
to change. Narrowing inside a category (a generator's `filter`, an entity filter) stays
available and is never required.

**Relation to the loader's `[filterable-without-index]` warning.** Every port's metadata loader
also emits a load-time `[filterable-without-index]` warning when a `@filterable` or `@sortable`
field is not part of an `identity.*`, does not lead an `index.lookup`, and does not set
`@db.indexed: true`. That check runs on the metadata tree alone — before any expected schema is
built — so it does not know which objects have tables, which columns `@unique` or
`migrate.foreignKeyIndexes` indexes, or whether a column is the first column of an identity.
`meta verify`'s `unindexed-query-field` advisory is its schema-aware counterpart in the Node CLI:
it reads the expected schema `meta migrate` builds, skips views and objects with no table, checks
leading columns of primary keys, unique keys and full (non-expression, non-partial) indexes,
respects `@db.indexed: true` and `migrate.foreignKeyIndexes`, and avoids reporting a field already
covered by `unindexed-foreign-key`. `meta verify` shows only this advisory (not the loader's
warning), so an unindexed field is never reported twice in one run. Both checks advise adding an
`index.lookup` starting with the field (declared on the subtype itself for a TPH subtype-only
field) or leaving a small table unindexed, and neither fails the build.

**Only new findings: the advisory baseline.** `meta verify --write-advisory-baseline`
records the current advisory findings, counted per rule, file and construct (each unindexed
foreign key by its reference, each retyped name by its literal), in
`.metaobjects/advisory-baseline.json` (written only when its bytes change; commit it).
`meta verify --new-only` then lists only the findings beyond it — what a pull-request
review reads (`.metaobjects/conformance-check.sh` runs it). Without a baseline it says so
and lists everything. Both flags render the codegen gate in full (as `--full` does), so a
baseline written on a laptop and a review run in CI see the same findings.

**Declining a finding costs one line with a reason.** An object entry in
`antiPatternIgnore` declines matching findings on every run:

```ts
verify: { antiPatternIgnore: [
  "vendor/sql/**",                                     // a glob: never scanned
  { rule: "unconsumed-generator", construct: "form", reason: "forms land with the admin UI" },
  { path: "src/reports/**", rule: "hand-rolled-aggregate", reason: "ad-hoc finance exports" },
] },
```

An entry matches on every key it gives (`path` a glob, `rule`, `construct`). One with no
`reason`, or with none of the three keys, declines nothing and is reported.

### Reading the whole report

**Text output caps each advisory section at 20 lines** and then says how many it
held back. That cap exists to spare a terminal, and it is one shared value, not one
per section — raise it with **`--limit <n>`**, or remove it with **`--limit all`**,
on both commands. Python's `metaobjects verify` takes the same `--limit`; errors are never
capped.

**A structured run is never capped.** `--format json` / `--format toon` carry
*every* finding, with its `file`, `line`, `rule`, `construct` and `message`, plus
the total:

```
meta gen --format json      → { gen[], summary, help[], antiPatterns: { status, total, rows[] },
                                warnings[]? }
meta verify --format json   → { verify[], exitCode, summary, help[],
                                antiPatterns: { status, total, rows[] },
                                requirements: { status, total, rows[] },
                                renames: { status, total, rows[] },
                                requirementCounts?, rules?: { status, total, rows[] },
                                rulesCounts?, schemaDrift?, notRepresented[] }
```

A pass that did **not** run says so (`status: "skipped"` with a `note` giving the
reason) rather than reporting an empty list — "found nothing" and "never looked"
are different answers. `meta verify`'s payload carries each gate's pass/fail
verdict. The schema gate's differences are in `schemaDrift` (`changes[]`, one
`{ kind, object, detail }` per difference with the same explanation the text prints,
plus the ledger `findings[]`); every other gate's drift **detail** stays on stderr as
text, and the payload's own `notRepresented[]` says so. A view that matches the
metadata and is recreated only because the migration alters a table it reads is not
drift, so it appears in neither. `meta migrate` still emits that drop/create pair and
names the views in a note (`notes[]` in its structured output).

`meta gen`'s `warnings[]` carries **every warning the run printed**, in the order it
printed them: the runner's own (a generator that emitted nothing, an unsatisfied
`requires`, a hand-edited file it refused), a generator's `ctx.warn`, an unknown
attribute, and the CLI's advisories about a stale agent context or an ignored hash
manifest. The key is absent on a run that printed none. A generator named in
`generators` by a stable name that was removed (`"mermaid-er"`) is refused with a message
saying what replaced it (`docsSiteFile()`, the model explorer, draws the ER diagram).

In a structured run every narration line moves to **stderr**, so stdout is one
parseable document. `--format` is honored by `gen`, `verify` and `migrate`; any
other command prints text and says so if you pass it. There is no `--json` flag —
`--format json` is the one spelling.

## `meta upgrade` — retired vocabulary, not schema

Deliberately **not** a `migrate` subverb. `migrate` owns database schema and is the most
destructive command in the toolchain; overloading it with a metadata rewrite would make
"what does this touch?" ambiguous at exactly the wrong moment.

It **cannot load the metadata, and does not try**. Once vocabulary is deregistered, metadata
carrying it fails the load — which is the state this command exists to repair. So it reads
each file's raw text and replaces spans, which is also what keeps JSONC comments and key
order intact; a parse-and-reprint would destroy both while reporting success.

Four properties worth knowing before you wire it into CI:

- **Dry-run by default.** `--apply` writes. `--to <version>` bounds which changes apply.
- **It refuses what needs a decision, and exits non-zero.** `@status: abandoned` can be
  resolved by deleting the node, retyping it, or fixing the residue it describes — a guess
  would emit metadata that *loads* and means something else, which is worse than refusing
  because you would believe the migration finished. The non-zero exit stands even when every
  mechanical change succeeded, so a pipeline cannot record a partial upgrade as complete.
- **JSON and YAML alike.** Both authoring forms ([ADR-0006](../../spec/decisions/ADR-0006-ai-first-yaml-authoring.md))
  are rewritten, by two arms that make the same guarantees: the JSON arm matches key spans
  directly, the YAML arm locates them with a parser and still edits by span, so neither
  reprints your file. A YAML document that does not **parse** is named as NOT CHECKED and
  gets its own exit code (3), because a fixer reporting a file it could not open as clean is
  worse than one that fails.
- **It fixes contradictions and deprecated markers, not only retirements.** Some metadata stops loading because two
  *live* attributes may no longer sit together. `@fields` beside `@expr` on an
  `index.lookup` or an `identity.secondary` is the case that exists today
  ([#342](https://github.com/metaobjectsdev/metaobjects/issues/342)): an index keys off
  plain columns or a key expression, never both. `upgrade` drops `@fields`, and that is not
  a coin toss — the pair used to load with `@fields` **silently discarded**, so the index in
  your database is already the expression one and dropping it changes no emitted DDL.
  Similarly, for any field carrying `view.password` without `@secret` (advised by
  `WARN_CREDENTIAL_BY_VIEW`), `upgrade --apply` adds `@secret: true` (JSON) or `secret: true`
  (YAML) beside `view.password`, leaving `view.password` in place so UI forms keep masking the
  input. A value object's member is reported and left as it is: with `@secret` there, the
  generated routes that send the object
  [would refuse to generate](api-contract.md#a-secret-inside-a-value-object).
  And a `@default` that holds an [old spelling of a SQL expression](field-types.md#default-values--default-and-dbdefault)
  (advised by `WARN_DEFAULT_IS_EXPRESSION`) becomes a `@dbDefault` with the same expression.

## `meta fmt` — canonical formatting (#304)

Every port already ships the canonical serializer the cross-port conformance
corpora byte-match against — that is what the five `expected.json` fixtures
under `fixtures/conformance/` prove on every run. `fmt` just surfaces it as a
command, in the `gofmt`/`buf format` tradition: one canonical form, no
formatting debate, usable as a CI gate via `--check`.

| Port | Command |
|---|---|
| Node `meta` (reference) | `meta fmt [<file>...] [--check]` |
| C# | `dotnet meta fmt [<file>...] [--check]` |
| Java / Kotlin | `mvn metaobjects:fmt [-Dmeta.fmt.check=true] [-Dmeta.fmt.files=<csv>]` |
| Python | `metaobjects fmt [<file>...] [--check]` |

**Files.** The metadata files the project's resolved sources contain — each
port's own source/collection resolution (Node: `resolveCollection()` in
`@metaobjectsdev/sdk`; never a hardcoded `metaobjects/`). Optional explicit
file arguments narrow the run to those files, which must be members of the
resolved set.

**Per file, standalone — own-mode, declared-here layer only (ADR-0039).**
`fmt` never merges a file with its siblings to format it. Two things follow:

- An `extends` onto a base declared in ANOTHER file is preserved exactly as
  written — never resolved, and never an error here (resolving `extends` is
  the full project loader's job, not the formatter's; own-mode serialization
  only needs the raw ref string).
- A file declaring `overlay: true` ANYWHERE in its tree is reported as
  **skipped**, not only when no base exists in the same file. A formatter
  never changes structure: a plain declaration and a same-(type,name)
  `overlay: true` redeclaration in the SAME file DOES have a local base to
  merge into, and the ordinary loader would merge them — but doing that
  silently drops the overlay marker from the output, which is a structural
  change `fmt` must never make. So every port checks the raw document for
  `overlay: true` before attempting anything, independent of whether a
  local base is present; `ERR_OVERLAY_NO_TARGET` (raised when one is not)
  is a defensive second signal, not the only one. A file mixing a plain
  declaration with an overlay anywhere is skipped WHOLE — `fmt` never
  partially formats a file. This is the concrete shape of "overlay files
  stay overlays": `fmt` leaves them untouched rather than attempt a
  reconstruction — merged or not — it cannot prove preserves structure.

**YAML is left untouched.** The canonical interchange form is JSON
([ADR-0006](../../spec/decisions/ADR-0006-ai-first-yaml-authoring.md)); no
port ships a canonical YAML emitter that round-trips today. A `.yaml`/`.yml`
file is always reported as skipped, never converted to JSON.

**Safety: fmt never changes meaning.** Before writing a file, every port
reloads the WHOLE project with that file's candidate content substituted in
and requires both that it loads with no errors and that the reloaded model's
canonical serialization is byte-identical to the untouched baseline. A file
that fails this check is left exactly as it was and reported as an error —
never partially written, never silently corrupted. `--check` runs the exact
same decision and never writes anything, successful or not. TS, C# and Python
substitute the candidate via an in-memory source, never touching disk until
the check passes; the Java/Kotlin Maven goal writes the candidate, reloads,
and reverts the write immediately if the check fails (or always, under
`-Dmeta.fmt.check=true`) — a different mechanism, the identical guarantee.

**Per-port surface differences (documented, not gaps).** Every port shares the
single-file formatting contract and the safety check; the CLI SURFACE varies
exactly as each port's existing `gen`/`verify` surface already does:

- **C#** takes the same optional `<metadataDir>` positional `gen`/`verify`/`docs`
  do (falling back to the `.metaobjects/config.json` ladder) rather than a list
  of individual files — this port's loader has always resolved a directory, not
  a file set, and `fmt` does not add a second kind of positional. The narrowing
  capability exists in `FmtCommand.Run`'s `explicitFiles` parameter for an
  embedder, just not on the CLI.
- **Java/Kotlin** takes Maven parameters, not flags: `-Dmeta.fmt.check=true` /
  `-Dmeta.fmt.files=<csv>`, mirroring `-Dmeta.verify.mode`. It inherits the
  Mojo-wide `-Dmeta.lax` convention `gen`/`verify` already use: strict by
  default (an unregistered type/subtype or `@attr` fails the standalone
  per-file parse too), `-Dmeta.lax=true` to relax it, rather than the lenient
  default the other three ports chose for `fmt` specifically. One goal covers
  BOTH Java and Kotlin: `fmt` only ever touches metadata files, which carry no
  per-language distinction, so there is nothing Kotlin-specific to add.
- **Python** mirrors the Node reference exactly: `metaobjects fmt [<file>...] [--check]`.

**Fixture corpus.** `fixtures/fmt-conformance/` (see its README) pins the
single-file contract above across all five ports: given one file's raw
content, every port must produce the same canonical bytes, or classify the
same refusal (`"overlay"` vs `"error"`). Each port's own test suite runs it,
the same way `fixtures/conformance/` gates the loader.

## The schema commands are in the Node `meta` — by design

No port other than the Node `meta` exposes `schema`, `migrate` or `verify --db`. The C#,
Java, Python, and Kotlin command surfaces are **codegen only** (`gen` + codegen
`verify`), and so is the Rust port's `cargo meta`: it rejects `verify --db`
with exit 2 and names `meta verify --db`. The Java port's former `metaobjects:migrate` / live-DB `metaobjects:verify` Maven
goals and the C#/Python migrate surfaces were removed in the schema-authority
consolidation. `meta migrate` is the reference migration helper, one option: a project may
migrate with its own language's tool instead, handed the expected schema `meta schema` prints.

## Migration output formats (`--migration-format`)

The engine generates the up/down SQL **once**; a pluggable output adapter decides
the file envelope ([ADR-0015](../../spec/decisions/ADR-0015-single-shared-migrate-engine.md) §3).
The format is **orthogonal to dialect** — a Flyway shop is still on postgres or
sqlite — so it is its own flag:

| Format | Layout | Selected by |
|---|---|---|
| `default` | `<ts>-<slug>/up.sql` + `down.sql` | default |
| D1/Wrangler | `<seq>_<slug>.sql` + `.down/<same>` | `--dialect d1` |
| `flyway` | `V<N>__<slug>.sql` + `U<N>__<slug>.sql` | `--migration-format flyway` |

**Why `--migration-format` and not `--format`:** `--format` is already the global
output-rendering flag (`toon` / `json` / `text`). The config key, being namespaced
under `migrate`, has no such clash — set `migrate.format` once in
`.metaobjects/config.json` and a JVM shop never passes the flag. The flag wins
over the config key.

**Flyway specifics (#192).** This is the adapter ADR-0015 designated when the Java
`meta:migrate --flyway` mojo was removed. Versions are assigned by scanning the
target dir for the highest `V<N>__` and incrementing, so it composes with
hand-authored migrations already present; a dotted version (`V10.5__`) increments
on its leading integer. The down SQL is emitted as `U<N>__` — Flyway's own undo
convention. Undo is a paid Flyway edition feature and **Community ignores `U__`
files** rather than failing, so they are inert-but-correct there and become live on
Teams/Enterprise. Output dir defaults to Flyway's convention
`src/main/resources/db/migration`; `--out-dir` overrides it.

**Flyway owns apply.** `--apply`, `apply-pending` and `--rollback` are **refused**
under this format, each naming the Flyway command instead: writing behind Flyway
desyncs its `flyway_schema_history`. Generate with `meta migrate`, apply with
`flyway migrate`. `meta migrate status` is refused too (exit 2), naming `flyway validate`.
`--dialect d1` with `--migration-format flyway` is also refused — D1 has its own Wrangler
layout and transport.

**Flyway owns `flyway_schema_history`.** Under this format the table is left out of every
schema comparison: `meta migrate` (live with `--from-db`, and a committed snapshot that
records it), `meta verify --db`, and the "now migrate" next step `meta gen` prints.
`meta verify` takes the same `--migration-format` flag with the same precedence (flag, then
`migrate.format`, then `default`); `meta gen` reads the config key. Set `migrate.format` once
and all three agree without a flag.

```bash
meta migrate --db "$DB_URL" --dialect postgres \
  --migration-format flyway --slug add_program_view
```

It writes `src/main/resources/db/migration/V4__add_program_view.sql`, and the undo at
`src/main/resources/db/migration/U4__add_program_view.sql`.

## Agent-context scaffold

The always-on `.metaobjects/AGENTS.md` and the `metaobjects-*` skills (under
`.claude/skills/` by default, or wherever `--skills-dir` puts them, such as `.agents/skills/`
for assistants that read that) are assembled by **one** tool: the
Node `meta agent-docs` command. Per [ADR-0033](../../spec/decisions/ADR-0033-single-agent-context-assembler.md)
the per-port assemblers do not re-derive the content: each port copies a pre-built tree (see below), so no port needs Node for `agent-docs`. Node is needed only for the schema commands (`meta schema`, the reference migration helper, `verify --db`; ADR-0015 Amendment 2) and for the [deployment packs](deployments.md).

```bash
npx meta agent-docs --server <lang>
```

`--server` takes one of `csharp`, `java`, `kotlin`, `python`, `rust`, `node`.

**The same files, built once for every port (1.3.0, ADR-0033 Amendment 1).** The assembler is
also run at build time, once per stack a port's own command serves: each server language alone
and Java with Kotlin, each with no client, React, React with TanStack or Angular. The result is
committed at `agent-context-shipped/` (a manifest and each distinct file once), and a port's
package embeds it so its command can copy one stack out with no Node on the path.
`agent-context-shipped/README.md` is the contract that command follows, and the sdk's
`shipped.test.ts` fails when the tree is stale. **Every port's command has landed.**

Python:

```bash
metaobjects agent-docs  [--server <lang>]... [--client <fw>]... [--out <dir>] [--no-wire-root]
```

C#:

```bash
dotnet meta agent-docs  [--server <lang>]... [--client <fw>]... [--out <dir>] [--no-wire-root]
```

Rust:

```bash
cargo meta agent-docs   [--server <lang>]... [--client <fw>]... [--out <dir>] [--no-wire-root]
```

Java/Kotlin, through the Maven plugin:

```bash
mvn metaobjects:agent-docs [-Dmetaobjects.servers=java,kotlin] [-Dmetaobjects.clients=react] \
    [-Dmetaobjects.outputDirectory=<dir>] [-Dmetaobjects.wireRoot=false]
```

Each copies one stack out of the tree it carries (C# and the Maven plugin embed the repo-root
tree at build time; the Python wheel and the Rust crate keep a committed copy, because a
published sdist or crate holds only its own directory, refreshed by
`scripts/sync-agent-context-shipped.sh` and gated for drift). With no `--server` and no
`--client` it reuses the stack the last run recorded, else the port's own language. It pins
the guide links to the release tag (the Maven plugin stamps the npm-line version, so `8.3.0`
writes `v1.3.0` links), and keeps the Node CLI's re-run rules: an identical file is not
rewritten, a hand-edited file gets the fresh text beside it as `<file>.new`, an orphan this tool
wrote and nobody touched is deleted, and the `.metaobjects/.agent-context.json` manifest is
rewritten only when its text changed. Every `agent-docs` command also takes `--end-of-turn-check on|off`
(Maven: `-Dmetaobjects.endOfTurnCheck=on|off`), the opt-in check Claude Code runs as the agent finishes
([end-of-turn-check.md](end-of-turn-check.md)); the hook it adds runs the port's `agent-check` command,
which nobody types by hand. `fixtures/agent-context-conformance/` holds the goldens,
and every port reproduces every case there, whatever its default. `--skills-dir` and
`--no-skills` stay with the Node CLI.

**The always-on file points at the agent pages only when they are wired.** When the project's
committed `.metaobjects/.gen-state/.hashes/` record an agent page the last `gen` wrote
(`agent/schema.md`, `agent/ui.md`, `agent/requirements.md`, `AGENT-API.md`, `requirements.toon`),
every port's `agent-docs` command (`meta agent-docs` included) adds a section above `## Rules` in
`.metaobjects/AGENTS.md` that names each one by its path. With none recorded the file is exactly
as shipped, so it never sends an agent to a page that does not exist. It recognises the pages
by those default paths only: an `agent-docs` run with a custom `subDir` (`llm/schema.md`) writes
pages the section does not name, so they get no line rather than a wrong one, and a project whose
only agent pages are such gets no section. The section's template is the shipped manifest's
`agentPagesTemplate`, and `fixtures/agent-pages-pointer/` gates it.

**The per-change conformance check.** The same run writes two files a project's pull-request gate
uses, rendered for the stack from the capability list the skills share
(`agent-context/shared/generated/capabilities.json`), so every port writes them:

- `.metaobjects/conformance-check.sh`: for each declared port, its review `verify` command and then its
  generate command, which must leave the working tree as it found it (the generated code is
  current and committed); the commands come from `agent-context/servers/<lang>.meta.json`. The review
  command is `reviewVerifyCommand` where a port sets one (TypeScript: `meta verify --new-only`, see
  "Only new findings" above), else `verifyCommand`. A tree
  with uncommitted changes fails the check, because it cannot show the generated code committed.
  When it knows the change's base (`MO_CONFORMANCE_BASE`, else `origin/HEAD`) it prints the layers
  the change touches; with neither, it says `origin/HEAD` is not set and how to set it.
  `MO_CONFORMANCE_SKIP_GEN=1` runs `verify` only, and does not require a clean tree. It needs a
  POSIX shell and git (Git Bash on Windows), and it stops `npx` downloading a package the project
  has not installed.
- `.metaobjects/conformance-review.md`: what a reviewer checks that no command can. It scopes the
  review to the layers of the files the change touches (the generator registry's `layer`: `model`,
  `persistence`, `api`, `service`, `client`, `capability`, `docs`, matched by path patterns), flags
  a hand-written copy of anything the project's ports generate (each capability row's hunt), never
  flags a capability those ports do not generate (the row's `whenMissing`), and holds a
  requirement's `@status` to the commit that builds its code (the shared requirement rules).

`meta init` writes no CI or gate configuration of its own. To adopt the check in an existing
project:

1. Upgrade to a MetaObjects release that ships it, and refresh the agent files:
   `npx meta init --docs-only --refresh-docs`, or the port's `agent-docs` command. Merge any
   `<file>.new` it leaves beside a file you edited.
2. Commit `.metaobjects/conformance-check.sh`, `.metaobjects/conformance-review.md` and the
   refreshed `.metaobjects/AGENTS.md`.
3. Run `sh .metaobjects/conformance-check.sh` from the project root in the gate (a CI job, or
   the lint or test command of a pull-request gate), with the port's tooling installed (the
   MetaObjects CLI or build plugin) and `MO_CONFORMANCE_BASE` set to the pull request's base
   (for example `origin/main`, with enough history fetched to diff against it).
4. Make sure the gate's reviewer reads `.metaobjects/conformance-review.md`: the always-on
   `.metaobjects/AGENTS.md`, which a root `AGENTS.md` or `CLAUDE.md` imports, names it; a reviewer
   that reads neither needs it named in its own instructions.

The **live staleness check** in `gen`/`verify` stays per-port (it only *reads* the scaffold to
nudge when it drifts); its message names the port's own command (`dotnet meta agent-docs`,
`mvn metaobjects:agent-docs`, `metaobjects agent-docs`). In the Node `meta`, `gen`
and `verify` also advise (exit code unchanged) when the model declares `requirement.*` nodes
and the scaffolded context has no requirements pages, naming `meta init --docs-only
--refresh-docs`; `gen` advises separately when no `requirement-tests` generator is wired,
naming `requirementTests()` and `meta eject requirement-tests`.

## Running Kotlin codegen via Maven

`codegen-kotlin`'s generators extend `MultiFileDirectGeneratorBase` — the same
generator SPI the `metaobjects:generate` Mojo loads — so they run through the existing goal
with no Kotlin-specific Mojo. Configure a Kotlin generator on the Maven plugin:

```xml
<plugin>
  <groupId>com.metaobjects</groupId>
  <artifactId>metaobjects-maven-plugin</artifactId>
  <configuration>
    <generators>
      <generator>
        <classname>com.metaobjects.generator.kotlin.KotlinEntityGenerator</classname>
        <args><outputDir>${project.build.directory}/generated-sources/kotlin</outputDir></args>
      </generator>
    </generators>
  </configuration>
</plugin>
```

`mvn metaobjects:generate` emits the Kotlin sources; `mvn metaobjects:verify`
codegen-drift-checks them. See `server/java/codegen-kotlin/README.md` for the full
generator list.
