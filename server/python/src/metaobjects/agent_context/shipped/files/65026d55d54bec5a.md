# Java port — audit reference

The Java port targets Spring Boot consumers on Maven. Codegen runs as a build-time
Maven plugin goal (`mvn metaobjects:generate`). Schema migration is the project's own
tool (Flyway, Liquibase) or the Node `meta migrate` reference helper, and live-DB drift is
the Node `meta verify --db` (ADR-0015) — the Maven plugin has no migrate goal.
The runtime persistence tier is **OMDB** (`metaobjects-omdb`,
`com.metaobjects.manager.db.ObjectManagerDB`).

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
target/generated-sources/java/
```

Each generated file carries an `@generated` guard comment (Java `/** @generated */`
or a line comment). The Maven `generate-sources` lifecycle phase runs codegen before
`compile` — these files are never committed; confirm the plugin is wired and the
goal bound to `generate-sources` in `pom.xml`.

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

Schema migration is your own tool or the Node `meta migrate` reference helper; live-DB drift is the Node `meta verify --db`
whichever tool built the schema — see the migration reference. `mvn metaobjects:verify -Dmeta.verify.mode=db`
is rejected (exit 2).

The generator list and the `<sourceDir>` are both declared in `pom.xml` under the
plugin `<configuration>` — that is the source of truth for which generators run.

---

## Drift signatures (what to grep for)

| Signature | What it means |
|---|---|
| Hand-written `record` with same fields as a modeled entity | `SpringDtoGenerator` should own this (`<Entity>Dto.java`) |
| Hand-written `@RestController` on a CRUD entity | `SpringControllerGenerator` should own this; trust the `pom.xml` `<generators>` configuration, not stale docs |
| `interface <Entity>Repository` with no `@generated` comment | `SpringRepositoryGenerator` emits the stub; compare field by field |
| `// keep in sync with` / `// mirrors the` | second-source-of-truth comment — always a finding |
| `ObjectMapper.readValue(` outside a `*Parser.java` file | check if a responding `template.prompt` (`@responseRef`) exists — output-parser codegen ships in Java |
| `LIMIT ?` / `OFFSET ?` assembled by hand | generated CRUD routes handle pagination; OMDB `getObjects` accepts `QueryOptions` |
| a member of a generated enum typed as a hand string (`"ERROR"` in JDBC SQL, a JSON body, a topic or event name, a `switch` over a `String`) beside the generated enum constant | **signature 13.** Value-first from each enum's `@values`. A value typed as the generated enum is resolved and exempt; a `String` position, SQL text or a payload is compared and scores |
| a status-like column written with a JDBC `UPDATE ... SET status`, a repository `save` of an entity whose status was set freely, or a Spring Data query with no `AND status = :from` | **axis G3.** Guard it through OMDB, the generated repository or a JPA modifying query over entity attributes, with the generated enum constant, and check the updated-row count. Never raw SQL |
| a table/column string in a repository implementation — JDBC SQL, jOOQ `table("authors")`, a Spring Data query | second spelling of a declared physical name — reference `<Entity>Names` (`AuthorNames.SOURCE_PRIMARY_TABLE` / `_COLUMN`; opt-in `SpringNamesGenerator`): an un-wired generator is the finding first |

---

## Owned generators

Stock generators come from `metaobjects-codegen-spring` and are wired by fully qualified
class name in `pom.xml`. `mvn metaobjects:eject -Dnames=<a,b> -Dport=java` copies one into
a separate `codegen/` Maven module under the project's own package, and `pom.xml` then names
the copy.

**Audit the owned copies first.** A copy exists to carry a change; one that carries none is
duplication that falls behind the reference.

```bash
mvn metaobjects:eject -Dlist      # the catalog, each owned copy marked
```

Each owned row is marked `[owned — identical]` or `[owned — DIFFERS: N behind, M of your
own]`, and a generator copied with companion classes (emitters, Java `entity` and
`extractor`) adds `; differing: <files>`. Only `identical` proves a copy unmodified; that
row is a **finding**: point the `pom.xml` entry back at the stock class and remove the copy
(`mvn metaobjects:eject -Dundo=true` removes every identical copy and prints the `pom.xml`
edit). `DIFFERS` with `0 of your own` rules out added lines, not removed ones: confirm from
`git log -p` on the copy that nothing changed after the eject, else report it as **possibly
customized: check its history**.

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

Count lines for the Phase 0 total: lines in copies proven
unmodified, over all lines under `codegen/` that eject wrote or the project wrote.

Java also has **both** authoring paths, so a project needing a shape the
built-ins do not emit has two legitimate answers and neither is a finding on its own:
a **programmatic** generator (implement `com.metaobjects.generator.Generator`, name the
class in a `<generator>` element — the plugin loads it from the project classpath), or a
**declarative template** (`TemplateScopeGenerator`, wired with `<template>` / `<scope>` /
`<outputPattern>` / `<format>` / `<templatesDir>`). Prefer the template when the output
SHAPE is the thing being iterated on or the same output is wanted in another language;
prefer code when the logic is gnarly. See `docs/features/codegen-concepts.md` §3.

To re-scaffold the agent-context into a Java project, run the Maven goal. It writes the
files the single assembler built (ADR-0033 Amendment 1), with no Node:

```bash
mvn metaobjects:agent-docs -Dmetaobjects.servers=java [-Dmetaobjects.clients=<fw>]
```

---

## Version-skew check

The resolved Maven artifact versions are what actually ran — check the effective POM
or the resolved dependency tree, not the declared `${metaobjects.version}` property:

```bash
mvn dependency:list -Dincludes="com.metaobjects:*"
```

All `com.metaobjects:*` artifacts publish in lockstep on the Java `7.x` Maven
line. A mixed resolved version across `metaobjects-metadata`, `metaobjects-omdb`,
`metaobjects-codegen-spring`, and `metaobjects-maven-plugin` is an intra-port skew
finding. The Java `7.x` line vs TS/C#/Python `0.x` is intentional cross-port
versioning — **do not flag it** (only intra-port skew matters).

---

## Calibration gaps (do NOT flag these)

- **Jackson `readValue` inside a generated parser is expected.** `SpringOutputParserGenerator`
  *generates* the typed `<Name>Parser` class; the Jackson `readValue` call lives inside that
  generated file. It is NOT a defect to see Jackson deserialization in a generated `*Parser.java`
  file. **Do not flag Jackson `readValue` calls in generated `*Parser.java` files.** DO flag a
  hand-rolled parser in a *non*-generated file where a responding `template.prompt`
  (`@responseRef`) exists — per ADR-0052 a `template.output` emits no parser.
- **Core filter-operator codegen ships in Java — do NOT treat it as deferred.**
  `SpringControllerGenerator` generates the `?filter[field][op]=value` grammar (all 9 operators
  `eq/ne/gt/gte/lt/lte/in/like/isNull`): it parses via the runtime `FilterParser`, validates
  against the generated `<Entity>FilterAllowlist`, and 400s on unknown field / disallowed op /
  over-cap `in`-list (api-contract corpus, both lanes). **Flag a hand-rolled filter parser as a
  finding.** The *richer* list surface — `?search=`, `filter[or][N]` / `filter[and][N]`
  combinators, leading-wildcard gating (ADR-0068) — passes in TypeScript and C#, and is pending in
  Java until the Java port's 1.3.0 REST-standard work lands — do NOT flag its absence in Java until then.
- **Repository interface is a hand-implemented stub.** `SpringRepositoryGenerator`
  emits `<Entity>Repository.java` as a stub `interface`; the consumer hand-writes the
  implementation against OMDB (or any persistence layer). Hand-written repository
  implementations that match the generated interface exactly are expected.
- **No Java migrate goal.** Schema migration is your own tool or the Node `meta migrate`
  reference helper (ADR-0015 Amendment 2). The Maven plugin has no migrate goal; `meta migrate` is correct.
