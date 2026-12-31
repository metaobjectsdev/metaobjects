# Kotlin port — audit reference

The Kotlin port is a **codegen tier built on top of the Java port** — the loader,
render engine, and Maven plugin are all Java; `metaobjects-codegen-kotlin` emits
idiomatic Kotlin (laid out by `KotlinWriter`: `data class` (no `@Serializable` — entities are
Jackson-compatible, not kotlinx-serialized), Exposed `Table` objects,
Spring `@RestController`). Codegen runs as the same Maven plugin goal the Java port
uses (`mvn metaobjects:generate`). Schema migration is the project's own tool or the
Node `meta migrate` reference helper, and live-DB drift is the Node `meta verify --db`
(ADR-0015). The runtime persistence tier is **JetBrains Exposed**
(hand-written transaction bodies around the generated table objects), or optionally
**OMDB** (the Java `ObjectManagerDB`, callable from Kotlin).

---

## Contents
- Finding generated files
- Run codegen + verify
- Drift signatures (what to grep for)
- Owned generators
- Version-skew check
- Calibration gaps (do NOT flag these)

## Finding generated files

Generated sources land under:

```
target/generated-sources/kotlin/
```

Each generated file carries an `@generated` guard comment. These files are not
committed — confirm the plugin is wired and the goal bound to `generate-sources` in
`pom.xml`. Per-generator output: `<Entity>.kt` (data class), `<Entity>Table.kt`
(Exposed Table), `<Entity>Controller.kt` (Spring controller).

---

## Run codegen + verify

```bash
mvn metaobjects:generate                              # codegen goal directly
mvn compile                                           # also runs it (bound to generate-sources)
mvn metaobjects:verify -Dmeta.verify.mode=codegen     # regen in memory, diff vs committed output
mvn metaobjects:verify -Dmeta.verify.mode=templates   # {{field}} refs vs payload VO
```

If the project declares `dependencies` in `.metaobjects/config.json` (a model shared from another
repository), also run `mvn metaobjects:verify -Dmeta.verify.mode=deps`: it hashes each `path`
dependency against `.metaobjects/deps.lock.json` and fails with `ERR_DEPENDENCY_UPSTREAM_DRIFT` on
`drifted` or `unresolved` (a `maven`, `nuget`, `npm` or `python` dependency reports `unresolved`;
run the Node `meta deps check` for those). A project that publishes a model wires the
`shared-model` generator; `verify --codegen` drift-gates its output.

Kotlin generators run through the **same Maven plugin goal** as Java generators —
both are SPI-discovered by the `metaobjects-maven-plugin`. Schema migration is your own tool or the Node `meta migrate`
reference helper; live-DB drift is the Node `meta verify --db` whichever tool built the schema — see the
migration reference.

The active generator list is declared in `pom.xml` under the plugin `<configuration>`
`<generators>` block — that is the source of truth for which generators run.

---

## Drift signatures (what to grep for)

| Signature | What it means |
|---|---|
| Hand-written `data class` with same fields as a modeled entity | `KotlinEntityGenerator` should own this (`<Entity>.kt`) |
| Hand-written `object ... : Table(` | `KotlinExposedTableGenerator` should own this (`<Entity>Table.kt`) |
| Hand-written `@RestController` on a CRUD entity | `KotlinSpringControllerGenerator` should own this |
| A hand-written data class mirroring a template's `@payloadRef` / `@responseRef` value object | `KotlinEntityGenerator` emits that value object's data class, and it IS the payload type (ADR-0056); check `pom.xml` wires it |
| `// keep in sync with` / `// mirrors the` | second-source-of-truth comment — always a finding |
| `transaction(db) {` bodies that duplicate every CRUD operation | hand-written Exposed transactions are expected (see Calibration), but if they duplicate generated-CRUD logic exactly, audit further |
| a member of a generated enum typed as a hand string (`"ERROR"` in `exec("…")`, a JSON body, a topic or event name, a `when` over a `String`) beside the generated enum constant | **signature 13.** Value-first from each enum's `@values`. A value typed as the generated Kotlin enum is resolved and exempt; a `String` position, SQL text or a payload is compared and scores |
| a status-like column written with `T.update({ ... }) { it[status] = ... }` and no `status eq <from>` in the predicate, or an `exec("UPDATE ... SET status")` | **axis G3.** Guard it through Exposed: `T.update({ (T.id eq id) and (T.status eq <from>) })` with the generated constant, and check the returned count. Never raw SQL |
| a table/column string in `exec("…")` raw SQL or a Flyway script | reference `<Entity>Names` (`KotlinNamesGenerator`, opt-in); `AuthorTable.name` inside the Exposed DSL is the typed handle — correct, not a finding |

---

## Owned generators

Stock generators come from `metaobjects-codegen-kotlin` and are wired by fully qualified
class name in `pom.xml`. `mvn metaobjects:eject -Dnames=<a,b> -Dport=kotlin` copies one
into a separate `codegen/` Maven module under the project's own package, and `pom.xml` then
names the copy.

**Audit the owned copies first.** A copy exists to carry a change; one that carries none is
duplication that falls behind the reference.

```bash
mvn metaobjects:eject -Dlist      # the catalog, each owned copy marked
```

Each owned row is marked `[owned — identical]` or `[owned — DIFFERS: N behind, M of your
own]`, and a generator copied with companion classes adds `; differing: <files>`. Only
`identical` proves a copy unmodified; that row is a **finding**: point the `pom.xml` entry
back at the stock class and remove the copy (`mvn metaobjects:eject -Dundo=true` removes
every identical copy and prints the `pom.xml` edit). `DIFFERS` with `0 of your own` rules
out added lines, not removed ones: confirm from `git log -p` on the copy that nothing
changed after the eject, else report it as **possibly customized: check its history**.

**`DIFFERS` is printed for BOTH a deliberate customization and a copy gone stale by version**,
so the listing cannot tell them apart, and a copy with lines of its own is NOT thereby a
customization: `M of your own` counts every line absent from today's reference, so after the
reference moved on, a line it removed or rewrote reads as "yours" and is an older upstream
line. Run the history check on any `DIFFERS` row, `M` above 0 included: lines the copy's later
commits added are the project's own; lines already in the eject commit are upstream's and
count as behind. Report two figures, `<n> lines behind the reference` and `<m> lines of the
project's own (confirmed from history)`. A copy whose own lines history does not confirm is
**possibly customized or stale: check its history**; one that is stale by version is a finding
(`owned-generator-stale`): re-eject at the current version or return to the stock entry.
Count lines
for the Phase 0 total: lines in copies proven unmodified, over all lines under `codegen/`
that eject wrote or the project wrote.

Kotlin also has **both** authoring paths — it shares the JVM engine — so a
project needing a shape the built-ins do not emit has two legitimate answers and neither
is a finding on its own: a **programmatic** generator (implement
`com.metaobjects.generator.Generator`, name the class in a `<generator>` element), or a
**declarative template** (`TemplateScopeGenerator`, wired with `<template>` / `<scope>` /
`<outputPattern>` / `<format>` / `<templatesDir>` — no `KotlinWriter` involved). Prefer the
template when the output SHAPE is the thing being iterated on or the same output is
wanted in another language; prefer code when the logic is gnarly. See
`docs/features/codegen-concepts.md` §3.

To re-scaffold the agent-context into a Kotlin project, run the Maven goal. It writes the
files the single assembler built (ADR-0033 Amendment 1), with no Node:

```bash
mvn metaobjects:agent-docs -Dmetaobjects.servers=kotlin [-Dmetaobjects.clients=<fw>]
```

---

## Version-skew check

The resolved Maven artifact versions are what actually ran — check the effective POM
or the resolved dependency tree:

```bash
mvn dependency:list -Dincludes="com.metaobjects:*"
```

All `com.metaobjects:*` artifacts publish in lockstep on the `8.x` Maven line. A
mixed resolved version across `metaobjects-metadata`, `metaobjects-metadata-ktx`,
`metaobjects-codegen-kotlin`, and `metaobjects-maven-plugin` is an intra-port skew
finding. The Java/Kotlin `8.x` line vs TS/C#/Python `1.x` is intentional
cross-port versioning — **do not flag it** (only intra-port skew matters).

---

## Calibration gaps (do NOT flag these)

<!-- shared:start port-gaps-kotlin — generated from agent-context/shared/capabilities.yaml; edit that, not this block -->
What Kotlin does not generate or run, derived from each port's real generator list. None
of it is an adopter defect: do NOT flag its absence.

- **Document-store and search-index sources** (no port has it). No generator writes from these sources yet; a hand-written adapter is expected.
- **Web form widgets** (read in TypeScript). Audit the other widgets only where the web client consumes them.
- **Data grids from a layout** (generated in TypeScript). The declaration is valid metadata everywhere; nothing generates a server-rendered grid from it, so a hand-built grid outside the web client is expected.
- **Jinja template bodies** (available in TypeScript and Python). The other ports render Mustache and refuse a Jinja-only body with `ERR_TEMPLATE_ENGINE_UNSUPPORTED`.
- **Typed LLM call trace helpers** (generated in TypeScript, Java and Python). A hand-written function that records each LLM call to the project's trace entity is expected in a port without the generator; it is not an adopter defect.
- **Business rules enforced in a generated service layer** (generated in TypeScript and Rust). The vocabulary still loads and `verify` still checks it; a hand-written service is expected in a port with no service generator, and is not an adopter defect. Do NOT audit for the generated shape there.
- **A typed client of an API's declared operations** (generated in TypeScript). Only TypeScript generates it today; the other ports' clients are planned. A hand-written client in another port is expected, and is not an adopter defect.
- **Persistence-free contract types** (generated in TypeScript, C# and Rust). A port without this generator has no contract types to point at: hand-written operation input and output types there are expected. The declarations still drive `verify`.
- **Eventing and batch APIs** (no port has it). They load and verify; nothing is generated from them yet.
- **Deploy settings checked against the model (`meta verify` settings rules)** (available in TypeScript). Only TypeScript reads `.metaobjects/settings.json` (ADR-0070), so these rules run in the Node `meta verify`, for an estate whatever language its apps are written in.
- **The names an app reads, derived from the model (`names.json`, `addresses.md`)** (available in TypeScript). The delivery pack derives the names in TypeScript (ADR-0069); an emitter in another language reads the generated `names.json`, and an app in any language reads the variables it lists.
- **Each relational database's roles and grants as a PostgreSQL script that can run again** (available in TypeScript). The delivery pack writes the scripts in TypeScript (ADR-0069); the provisioning step runs them with psql, for an estate whatever language its apps are written in.
- **A Docker Compose project per site, with provisioning from the grants (compose pack)** (available in TypeScript). The compose pack is a TypeScript pack (ADR-0069) reading `.metaobjects/settings.json`, which only the Node `meta` reads (ADR-0070): it writes the Compose files for a project in any language.
- **A throwaway Docker Compose test stack per ephemeral test environment (compose pack `compose.test.yaml`)** (available in TypeScript). The compose pack is a TypeScript pack (ADR-0069) reading `.metaobjects/settings.json`, which only the Node `meta` reads (ADR-0070): tests in any language can start the file it writes.
- **A systemd service or timer per app on a Linux host, with a deploy script that checks health and rolls back (systemd pack)** (available in TypeScript). The systemd pack is a TypeScript pack (ADR-0069) reading `.metaobjects/settings.json`, which only the Node `meta` reads (ADR-0070): it writes the units and scripts for an app in any language.
- **A Railway project as Infrastructure as Code, with its databases, variables, deploy and check scripts, from the same model as Compose and systemd (railway pack)** (available in TypeScript). The railway pack is a TypeScript pack (ADR-0069) reading `.metaobjects/settings.json`, which only the Node `meta` reads (ADR-0070): it writes the files for an app in any language.
- **Cloudflare Workers and Pages projects, with a Worker's D1, KV, R2 and queue bindings from the grants, and its deploy, secret sync and check scripts, from the same model as Railway, Compose and systemd (cloudflare pack)** (available in TypeScript). The cloudflare pack is a TypeScript pack (ADR-0069) reading `.metaobjects/settings.json`, which only the Node `meta` reads (ADR-0070): it writes the files for an app in any language.
- **Secret-store files written from the settings (config pack `keys.manifest.json`, `.keys-axi.toml`)** (available in TypeScript). Only TypeScript reads `.metaobjects/settings.json` (ADR-0070), and the config pack is a TypeScript pack (ADR-0069): the files are written by the Node `meta gen` for a project in any language.
- **Terraform for AWS (one stack per environment, target and system - Aurora, S3 and SQS), from the same model as Railway, Compose and systemd (terraform-aws pack, preview)** (available in TypeScript). The terraform-aws pack is a TypeScript pack (ADR-0069) that the Node `meta gen` runs for an app in any language. It writes no compute for the apps themselves, and is a preview: no test applies its files to a real AWS account.
- **Readers and writers for record files - JSON, JSONL, key=value and Markdown lists (files pack `recordCodecFile()`, preview)** (available in TypeScript). The files pack is a TypeScript pack (ADR-0069) and writes TypeScript: in another language, read and write these files by hand.
- **Cube data model export** (generated in TypeScript). A project on another port can still run the Node `meta` CLI's generator over the same model.
- **The requirement authoring lint** (available in TypeScript). Its findings are advisories that never fail a build; another port simply does not print them.
- **Systems, apps, resources, roles and grants** (no port has it). The vocabulary loads and verifies; the core generates no code from it.
- **Data residency rules and the address list** (available in TypeScript). The rule ships in the delivery pack, which runs in TypeScript's `meta verify` only (ADR-0069); in another port, a residency check written by hand is expected.
- **Web forms, grids and data hooks** (generated in TypeScript). The web client generators run from the Node `meta` CLI for a project on any backend.
- **Screens places, menus, routes and model-typed navigation** (generated in TypeScript). It belongs to the web client, which the Node `meta` CLI generates for a project on any backend; flag hand-built menus and routes only where that client is in use.
- **Whole list and record pages with a drawer, tabs and addresses** (generated in TypeScript). The pages are React and belong to the web client, which the Node `meta` CLI generates for a project on any backend; flag hand-written pages only where that client is in use.
- **Audit history of the generated services' writes** (generated in TypeScript). Only TypeScript generates the rows. On another port the library's table is available and the application writes to it; check that it does so in the transaction of the change.
- **Generated authorization policy over the iam library's roles** (generated in TypeScript). Only TypeScript generates it. On another port the application's own policy behind the generated guard is expected; a hand-kept permission list is still worth checking against the generated code.
- **Contracts and parsers with no run-time dependency** (generated in TypeScript). Not generated in that port yet; its generated types and validators are the contract, and some ports' validators need a validation library at run time. A hand-written parser in a package that may not ship one is expected there.
- **OpenAPI 3.1 and JSON Schema contract documents** (generated in TypeScript). A project on any port runs them through the Node `meta` CLI.
- **Hand-edit-preserving regeneration by three-way merge** (available in TypeScript). Every port decides whether `gen` may overwrite a file by the committed hash manifest; only TypeScript also merges a hand edit into the regenerated file. Elsewhere edit through an owned generator.
- **Schema migrations and live-database drift (`meta migrate`, `verify --db`)** (available in TypeScript). The Node `meta` CLI is the reference migration helper for every port (Postgres, SQLite, D1); no other port has a migrate command, and the project's own migration tool is equally first-class. `meta migrate` is correct in a non-TypeScript estate.
- **Cloudflare D1 as a migration target** (available in TypeScript). Codegen's `dialect` is `sqlite` for D1 (`d1` is refused there); `migrate.dialect: "d1"` targets it. Do NOT recommend porting D1 support to other languages.
- **A second check of the stored row before a guarded write (`rowCheck`)** (available in TypeScript). Only TypeScript generates it. Every other port refuses the setting, so the check belongs in the application's own policy there.
- **Tenant scoping of generated reads and writes (the `tenancy` block)** (available in TypeScript). Only TypeScript generates it. Every other port refuses a model with a `tenancy` block, so hand-written tenant filters are expected there.
- **Database CHECK constraints from the model's validators** (available in TypeScript and C#). `meta migrate` writes the constraints for a database any port uses; a port that declares no constraint in its own generated model is not a finding.
- **A project template that reads the documentation view, with pages and assets** (available in TypeScript). Run the template with the Node `meta` CLI, which reads the same model.
- **Reading a published model from a package manager (`verify --deps`)** (available in TypeScript). Run `npx meta deps sync` and `npx meta deps check`. The port's own check compares a dependency it can reach by `path`, and reads the committed snapshot of any other.
- **Rewriting a model that an older release accepted (`meta upgrade`)** (available in TypeScript). Run `npx meta upgrade`: a model file reads the same in every language.
- **Advice in `verify` about names and deprecations in the model** (available in TypeScript and C#). Run `npx meta verify`: the advice is about the model, not about one language's code.
- **Advice in `verify` about a hidden field the API still accepts** (available in TypeScript). Run `npx meta verify`: the advice is about the model, not about one language's code.
<!-- shared:end port-gaps-kotlin -->

Also specific to this port:

- **Exposed transaction bodies are hand-written — expected.** `KotlinExposedTableGenerator`
  emits the `Table` column definitions; the consumer hand-writes the (typically trivial)
  `transaction(db) { ... }` bodies that query and mutate those tables. This is the expected
  Kotlin runtime pattern — do NOT flag hand-written Exposed transactions as a defect.
- **kotlinx `Json.decodeFromString` inside a generated parser is expected.**
  `KotlinOutputParserGenerator` generates the typed parser class and its deserialization body
  (kotlinx, not Jackson: Jackson is used only by the jsonb codec). Flag only a hand-rolled
  parser in a NON-generated file where a responding `template.prompt` (`@responseRef`) exists:
  per ADR-0052 a `template.output` emits no parser.
