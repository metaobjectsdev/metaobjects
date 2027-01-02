# MetaObjects — Java

The Java port of the cross-language MetaObjects metadata standard. Published to Maven Central under `com.metaobjects:*` (the Maven major is the npm major + 7). The reactor has 13 modules. Apache 2.0.

For the standard itself (metamodel, conformance corpora, ADRs) see the [repository-level docs](../../spec/) and the parent [README](../../README.md). This document is scoped to the Java implementation.

## What ships

Codegen, drift detection and prompt construction ship across all six language ports — TypeScript, Java, Kotlin, C#, Python and Rust; runtime metadata ships in TypeScript, Java, Kotlin and Python (roadmap for C#, not built yet for Rust); the fifth (requirements and testing) ships its vocabulary in all six ports, its `verify` checks and `requirement-tests` generator in five (planned for Rust), and its authoring lint in TypeScript only. Java's contributions:

Only the loader and registry, runtime metadata access and the drift gates are a MetaObjects
guarantee. The generators are reference helpers: copy one into your build with
`mvn metaobjects:eject` and own it ([Own your codegen → Java and Kotlin](../../docs/features/own-your-codegen.md#java-and-kotlin-mvn-metaobjectseject)).

- **Codegen** *(reference generators)* — Spring REST + DTO + repository-interface emit (you supply the impl) (`codegen-spring`) and a Kotlin emit pipeline laid out by `KotlinWriter` (`codegen-kotlin`), both ejectable; and PlantUML diagrams (`codegen-plantuml`, deprecated and removed in Maven 8.5.0; see [docs/ports/java.md](../../docs/ports/java.md)), ejectable. Mustache templates you supply run through the `template` generator in `codegen-base` (the `codegen-mustache` module was removed in 1.3.0). Output is hand-edit-preserving via three-way merge.
- **Runtime metadata** — OMDB persistence layer over modernized JDBC with Spring-`@Transactional` integration. FR-003 fully shipped: binding registry, typed jsonb codec, source/origin metamodel, atomic mapping cache + JDBC codec registry + `inTransaction` template (Plan 4). Schema migrations run in your own tool or the reference migration helper (`meta migrate`, `meta verify --db`), one option; a native tool is equally good; the `metaobjects:migrate` Maven goal was removed. Per the schema-authority consolidation the dev/test runtime auto-create path and `MetaClassDBValidatorService` were also removed — OMDB is now pure data-access (CRUD/query/codec/transactions only).
- **Drift detection** — Template-drift: `Renderer.verify` checks `{{...}}` references against the payload VO at build time. The live-DB-schema mode of `metaobjects:verify` was removed; the goal now covers codegen drift (`mode=codegen`, the default) and template/prompt drift (`mode=templates`).
- **Prompt construction** — `metaobjects-render` (Mustache + payload-VO + verify), FR-006 `template.output` parser-on-receipt codegen, render output byte-identical with the other five ports against the shared render-conformance corpus.

Green across the shared cross-port conformance corpora it runs — metamodel, yaml,
render, verify, persistence (query scenarios, against Testcontainers Postgres),
registry manifest, api-contract (reference *and* generated lanes). Per-corpus sizes
and the corpus × port matrix live in [`docs/CONFORMANCE.md`](../../docs/CONFORMANCE.md),
so they are maintained in one place rather than restated per port.

## Modules

All published to Maven Central under `com.metaobjects:*`:

| Module | Purpose |
|---|---|
| `metaobjects-metadata` | Loader, types, registry, constraints, parsers (JSON + YAML) |
| `metaobjects-metadata-ktx` | Kotlin facade over the Java metadata core |
| `metaobjects-codegen-base` | Codegen engine — generator API, source paths, file emit |
| `metaobjects-codegen-spring` | Spring REST + DTO + repository interfaces + filter allowlists + payload records + output parsers |
| `metaobjects-codegen-kotlin` | Kotlin entity / Exposed table / Spring controller / payload / validator / stored-proc emit |
| `metaobjects-codegen-plantuml` | PlantUML diagram emit (deprecated; removed in Maven 8.5.0, use `docs-site`) |
| `metaobjects-render` | Mustache render + payload-VO + `verify` (FR-004 / FR-006) |
| `metaobjects-om` | ObjectManager — runtime metadata-driven CRUD |
| `metaobjects-omdb` | Relational implementation of ObjectManager over JDBC + Spring-tx |
| `metaobjects-omdb-ktx` | Kotlin facade over OMDB |
| `metaobjects-core-spring` | Spring auto-configuration + `MetaDataService` |
| `metaobjects-spring-boot-starter` | Spring Boot starter — OMDB autoconfiguration |
| `metaobjects-maven-plugin` | `mvn metaobjects:generate` (codegen + docs generators) / `:verify` (codegen + template drift) / `:editor` / `:eject` |

The `archetype` and `examples` directories were removed in 7.1.0 (they had been out of the reactor since 7.0.0 and were not deployed to Central).

## Quick start

```xml
<dependency>
    <groupId>com.metaobjects</groupId>
    <artifactId>metaobjects-metadata</artifactId>
    <version>8.4.1</version>
</dependency>
```

Spring REST stack (repository interface is consumer-implemented):

```xml
<dependency>
    <groupId>com.metaobjects</groupId>
    <artifactId>metaobjects-codegen-spring</artifactId>
    <version>8.4.1</version>
</dependency>
<dependency>
    <groupId>com.metaobjects</groupId>
    <artifactId>metaobjects-core-spring</artifactId>
    <version>8.4.1</version>
</dependency>
```

Maven plugin for `metaobjects:generate` / `metaobjects:verify` / `metaobjects:editor` (schema migrations and live-DB schema-drift verification are the reference migration helper's (`@metaobjectsdev/cli migrate`, `meta verify --db`), one option, and a native tool is equally good; prompt/template drift is checked via the `metaobjects-render` `Verify` API):

```xml
<plugin>
    <groupId>com.metaobjects</groupId>
    <artifactId>metaobjects-maven-plugin</artifactId>
    <version>8.4.1</version>
    <executions>
        <execution>
            <goals><goal>generate</goal></goals>
        </execution>
    </executions>
</plugin>
```

The `generate`, `verify`, `eject` and `fmt` goals are declared `threadSafe` and support parallel multi-module reactor builds (`mvn -T`) (#233). The `docs` goal was removed in 8.1.0: documentation generators are `<generator>` entries that `generate` runs ([docs-are-generators.md](../../docs/features/migrations/docs-are-generators.md#java-and-kotlin)). Upgrading from 8.0.x: [upgrading-1.0-to-1.1.md](../../docs/features/migrations/upgrading-1.0-to-1.1.md).

Project settings — including the `naming` rules for column and table names the metadata does not give
(default `snake_case`), `wire`, `enums`, `api`, `rules`/`verify`, `migrate`, `timers`, and `tenancy`
— come from `.metaobjects/config.json`, which the runtime reads too: under Spring from
`classpath:.metaobjects/config.json`, or the location the `metaobjects.physical-naming-config`
property names (a `classpath:` location or a file path), applied the same way as on-disk loads;
outside Spring, `MetaDataLoader.fromUris` and `fromDirectory` read the file above the metadata. A
database whose columns are named like the fields sets `"naming": { "columns": "literal" }`
([physical-naming.md](../../docs/features/migrations/physical-naming.md)).

Kotlin entry point — adds the Kotlin facade and the Kotlin codegen pipeline:

```xml
<dependency>
    <groupId>com.metaobjects</groupId>
    <artifactId>metaobjects-metadata-ktx</artifactId>
    <version>8.4.1</version>
</dependency>
<dependency>
    <groupId>com.metaobjects</groupId>
    <artifactId>metaobjects-codegen-kotlin</artifactId>
    <version>8.4.1</version>
</dependency>
```

## Authoring formats

The Java loader accepts both authoring formats per the cross-language standard:

- **Canonical JSON** (`*.json`) — the on-disk interchange shape.
- **Sigil-free YAML** (`*.yaml` / `*.yml`) — the AI-first authoring front-end ([ADR-0006](../../spec/decisions/ADR-0006-ai-first-yaml-authoring.md)). YAML is desugared to canonical JSON at load time; the shared `fixtures/yaml-conformance/` corpus exercises every desugar rule across all six ports.

A single directory may freely mix `.json` and `.yaml` files — the loader discovers each source's format from its filename extension and routes it to the matching parser. Overlay semantics and load order are unchanged. The YAML front-end lives in `metadata` (`com.metaobjects.loader.parser.yaml.ParserYaml`) and is wired automatically for any source whose filename ends in `.yaml` / `.yml`.

## Provider-based registration

Java's `MetaDataTypeProvider` is the implementation of the type-provider model adopted across every language port. New types, subtypes, and attributes are contributed by a provider — never by editing central registry files. A project names its providers explicitly (Maven plugin `<providers>`, or Spring beans); see [extending-with-providers](../../docs/features/extending-with-providers.md). Type-binding to native classes is resolved through `ObjectClassRegistry` at load time, not via reflection, so the registration stays AOT/native-image friendly (see [ADR-0001](../../spec/decisions/ADR-0001-cross-language-type-binding.md)).

## Build + test

- Java 21 LTS
- Maven 3.9+

Build all reactor modules and run the unit tests:

```bash
cd server/java
mvn clean install
mvn test
```

Local `mvn install` builds write to `server/java/.m2/repository` (via `.mvn/maven.config`, using `~/.m2/repository` as a read-only tail), so a hand-run build never overwrites a published version in `~/.m2/repository`.

The two integration-test modules sit OUTSIDE the reactor (they need Docker), so they are built by
path, against locally-installed modules in `server/java/.m2/repository`. `integration-tests` covers OMDB persistence and
api-contract; `integration-tests-kotlin` covers Exposed persistence-conformance on Testcontainers
Postgres.

```bash
mvn -q -DskipTests install -pl metadata,om,omdb,codegen-spring -am
mvn -f integration-tests/pom.xml test

mvn -q -DskipTests install -pl metadata,codegen-kotlin -am
mvn -f integration-tests-kotlin/pom.xml test
```

`scripts/integration-test.sh java` / `kotlin` runs exactly these from the repo root.

Releases to Maven Central: see [docs/RELEASING-java.md](../../docs/RELEASING-java.md).

## AI assistant context

To scaffold MetaObjects context files (`.metaobjects/AGENTS.md` and the `metaobjects-*` skills)
into your project so your AI assistant understands how to author metadata and run codegen, use
the Maven goal. It needs no Node: the files ship inside the plugin. The skills go to
`.claude/skills/` (a different directory, such as `.agents/skills`, stays with the Node CLI's
`npx meta agent-docs --skills-dir`):

```bash
mvn metaobjects:agent-docs
```

For a Kotlin project, or one with a web client:

```bash
mvn metaobjects:agent-docs -Dmetaobjects.servers=kotlin -Dmetaobjects.clients=react
```

## License

[Apache License 2.0](LICENSE).
