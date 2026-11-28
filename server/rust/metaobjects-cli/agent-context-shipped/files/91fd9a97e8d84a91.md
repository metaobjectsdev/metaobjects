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

All `com.metaobjects:*` artifacts publish in lockstep on the `7.x` Maven line. A
mixed resolved version across `metaobjects-metadata`, `metaobjects-metadata-ktx`,
`metaobjects-codegen-kotlin`, and `metaobjects-maven-plugin` is an intra-port skew
finding. The Java/Kotlin `7.x` line vs TS/C#/Python `0.x` is intentional
cross-port versioning — **do not flag it** (only intra-port skew matters).

---

## Calibration gaps (do NOT flag these)

- **Exposed transaction bodies are hand-written — expected.** `KotlinExposedTableGenerator`
  emits the `Table` column definitions; the consumer hand-writes the (typically trivial)
  `transaction(db) { ... }` bodies that query and mutate those tables. This is the expected
  Kotlin runtime pattern — do NOT flag hand-written Exposed transactions as a defect.
- **Output-parser codegen ships in Kotlin — do NOT treat it as deferred.**
  `KotlinOutputParserGenerator` generates the typed parser class AND its deserialization body
  (a kotlinx `Json.decodeFromString` call inside the generated file — kotlinx, not Jackson: the
  #187 Jackson move was jsonb-codec-only, prompt payloads/parsers stay on kotlinx). Only flag
  a hand-rolled parser in a NON-generated file where a responding `template.prompt`
  (`@responseRef`) exists — per ADR-0052 a `template.output` emits no parser.
- **Core filter-operator codegen ships in Kotlin — do NOT treat it as deferred.**
  `KotlinSpringControllerGenerator` generates the `?filter[field][op]=value` grammar (all 9
  operators `eq/ne/gt/gte/lt/lte/in/like/isNull`) validated against the generated filter allowlist
  (api-contract corpus, both lanes). **Flag a hand-rolled filter parser as a finding.** Only the
  richer list surface (`?search=`, `filter[or][N]` / `filter[and][N]` combinators, leading-wildcard
  gating; ADR-0068) passes in TypeScript and C#, and is pending in Kotlin until the Kotlin port's 1.3.0
  REST-standard work lands — do NOT flag its absence in Kotlin until then.
- **No JVM migrate goal.** Schema migration is your own tool or the Node `meta migrate`
  reference helper (ADR-0015 Amendment 2). The Maven plugin has no migrate goal; `meta migrate` is correct.
