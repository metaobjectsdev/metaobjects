# Kotlin codegen specifics

The Kotlin port is a **codegen tier built on top of the Java port**. The loader,
render engine, and Maven plugin are all Java; `codegen-kotlin` emits idiomatic
Kotlin (`data class` (no `@Serializable` — entities are Jackson-compatible, not
kotlinx-serialized), Exposed `Table` objects, Spring
`@RestController`/`@Configuration`), laid out by `KotlinWriter`. Codegen runs as the same
build-time Maven plugin goal the Java port uses — there is no standalone `meta`
binary on the JVM side (the Node `meta` is for schema migrations only; see the
migration reference).

## Contents
- Maven coordinates
- Plugin config in `pom.xml`
- Run
- Write your own generator
- When a generator's output is wrong — own the generator
- `codegen-kotlin` generators
- The JSON the API writes
- Call timers

## Maven coordinates

All artifacts share `groupId` `com.metaobjects` and one version property:

| Artifact | Purpose |
|---|---|
| `metaobjects-metadata` | metamodel + loader |
| `metaobjects-metadata-ktx` | thin Kotlin facade over the Java loader + render engine |
| `metaobjects-render` | render + `Verify` + tolerant `extract` (prompt/template) |
| `metaobjects-codegen-kotlin` | the Kotlin generators (laid out by `KotlinWriter`) |
| `metaobjects-maven-plugin` | the build-time codegen plugin |

The generated code compiles against the consumer's own runtime dependencies, which the
plugin does not bring:

| Dependency | Why |
|---|---|
| `org.jetbrains.exposed:exposed-core` | every generated `Table` |
| `org.jetbrains.exposed:exposed-java-time` | date, time and timestamp columns |
| `org.jetbrains.exposed:exposed-json` | `@storage: jsonb` columns |
| `org.jetbrains.exposed:exposed-jdbc` | the controller's and repository's queries, and `Database.connect` at run time |
| `com.fasterxml.jackson.core:jackson-databind`, `com.fasterxml.jackson.module:jackson-module-kotlin`, `com.fasterxml.jackson.datatype:jackson-datatype-jsr310` | the generated jsonb mapper and the controller's request binding |
| `org.jetbrains.kotlinx:kotlinx-serialization-json` | the parser tier, and `@dbColumnType: jsonb` open bags |
| `org.springframework:spring-web` (for example through `spring-boot-starter-web`) and `jakarta.validation:jakarta.validation-api` | the controller |

Keep all four Exposed artifacts on one version. The port guide's `pom.xml` lists them
with versions.

## Column and table names

**Column and table names come from `naming` in `.metaobjects/config.json`, the one setting
every port reads** (ADR-0058): `meta migrate`, every port's codegen, and the Exposed tables the Kotlin generators write. The
default is `snake_case`, what `meta migrate` creates. Through 1.0 the Kotlin runtime's JDBC side defaulted to the
field names; a database whose columns are named exactly like the fields declares it once:

```json
{ "schema_version": 1, "naming": { "columns": "literal" } }
```

There is no per-generator or runtime naming: the `columnNaming` generator arg fails
`mvn metaobjects:generate`, and `SimpleMappingHandlerDB.setColumnNaming` throws (the Exposed
tables and the names generator already read the setting). A Spring
application reads `classpath:.metaobjects/config.json` when the project packages that file as a
resource; `metaobjects.physical-naming-config` points elsewhere (a `classpath:` location or a file
path). `MetaDataLoader.fromUris` and `fromDirectory` find the file above the metadata. With no file
found, the loader logs one WARN and uses snake_case. Details and the 1.0 to 1.1 steps:
<https://github.com/metaobjectsdev/metaobjects/blob/main/docs/features/migrations/physical-naming.md>.

## Plugin config in `pom.xml`

The plugin's `generate` goal binds to the `generate-sources` phase. Point its
`<loader><sourceDir>` at your metadata and list one `<generator>` per output you
want, by fully-qualified class name. The Kotlin generators run through the same
Java plugin via the shared SPI. The example is the whole REST tier: the controller's
output names the entity data classes, the Exposed tables, the filter allowlists, the
relation queries `KotlinRelationsGenerator` writes, and (under `api.guard: required`, the
`mvn metaobjects:init` default) the policy from `KotlinServiceGenerator`, so the six move
together. Keep `<configuration>` at plugin level so `mvn metaobjects:generate` and
`mvn metaobjects:verify` read it directly.
`mvn metaobjects:generate` refuses a list that declares a generator without the ones its
output references, naming what to add (`<allowUnmetRequires>true</allowUnmetRequires>`
only when you supply those files by hand or declare them in another `<execution>`):

```xml
<build>
  <plugins>
    <plugin>
      <groupId>com.metaobjects</groupId>
      <artifactId>metaobjects-maven-plugin</artifactId>
      <version>${metaobjects.version}</version>
      <configuration>
        <loader>
          <sourceDir>metaobjects</sourceDir>
        </loader>
        <generators>
          <generator>
            <classname>com.metaobjects.generator.kotlin.KotlinEntityGenerator</classname>
            <args><outputDir>${project.build.directory}/generated-sources/kotlin</outputDir></args>
          </generator>
          <generator>
            <classname>com.metaobjects.generator.kotlin.KotlinExposedTableGenerator</classname>
            <args><outputDir>${project.build.directory}/generated-sources/kotlin</outputDir></args>
          </generator>
          <generator>
            <classname>com.metaobjects.generator.kotlin.KotlinRelationsGenerator</classname>
            <args><outputDir>${project.build.directory}/generated-sources/kotlin</outputDir></args>
          </generator>
          <generator>
            <classname>com.metaobjects.generator.kotlin.KotlinFilterAllowlistGenerator</classname>
            <args><outputDir>${project.build.directory}/generated-sources/kotlin</outputDir></args>
          </generator>
          <generator>
            <classname>com.metaobjects.generator.kotlin.KotlinServiceGenerator</classname>
            <args><outputDir>${project.build.directory}/generated-sources/kotlin</outputDir></args>
          </generator>
          <generator>
            <classname>com.metaobjects.generator.kotlin.KotlinSpringControllerGenerator</classname>
            <args><outputDir>${project.build.directory}/generated-sources/kotlin</outputDir></args>
          </generator>
        </generators>
      </configuration>
      <executions>
        <execution>
          <id>generate</id>
          <phase>generate-sources</phase>
          <goals><goal>generate</goal></goals>
        </execution>
      </executions>
    </plugin>
  </plugins>
</build>
```

## Run

```bash
mvn metaobjects:generate   # the codegen goal directly (goalPrefix=metaobjects, goal=generate)
mvn compile                # also runs it (the goal is bound to generate-sources)
```

A `metaobjects:verify` Maven goal exists for **codegen-drift** (re-generate and diff
vs committed output). Schema migration and live-DB drift are NOT JVM goals — they run
through the Node `meta` tool (see the migration reference).

## Write your own generator

For any output the model describes and no reference emits, write one on the same SPI as
Java — extend `FileEmittingGenerator`, read through `ModelWalk` (both in
`metaobjects-codegen-base`):

```kotlin
class KtFieldListGenerator : FileEmittingGenerator() {
    override fun generate(loader: MetaDataLoader): List<EmittedFile> =
        ModelWalk.concreteObjects(loader).map { o ->                  // abstract bases skipped
            val body = ModelWalk.fields(o).joinToString("\n") { f ->   // inherited fields included
                "${f.name}: ${f.subType}${if (ModelWalk.isArray(f)) "[]" else ""}"
            }
            EmittedFile("field-list/${ModelWalk.name(o)}.txt", "$body\n")
        }
}
```

Build it in a module with `kotlin-maven-plugin` that the metaobjects plugin can load, and
wire `<classname>` plus `<args><outputDir>`; `mvn metaobjects:verify` gates it. Use
`ModelWalk.name(o)`, not `o.name` (the FQN), and `ModelWalk.isArray(f)`, not `f.isArray`
(the own flag).

## When a generator's output is wrong — own the generator

A generator named in `<classname>` is one you chose to run, and its output for your model
is yours. When it emits Kotlin that does not compile, the wrong shape, or a declaration
that collides with yours, fix the generator in your own build and keep going. Do not wait
for or pin a MetaObjects release, or patch a clone of the MetaObjects repository to unblock
your build; once it is unblocked, follow the rule 'When MetaObjects itself is at fault'
before reporting a defect in the shipped reference generator (send nothing without your
person's clear yes).

1. **Add a codegen module** to your build (for example `<app>-codegen`) that depends on
   `metaobjects-codegen-kotlin`.
2. **Take ownership of the generator** in that module:
   - **Subclass** it when the wrong piece sits behind a `protected open` method. The
     reference generators are `open` classes.
   - **Copy** its source into your own package and edit it when the wrong piece is
     `private`. The source ships in the `-sources` jar and is Apache-2.0.
3. **Wire it.** In the module that runs `metaobjects:generate`, add a dependency on your
   codegen module (`provided` scope keeps it out of the packaged app). The plugin loads
   `<classname>` from that module's compile classpath. Point `<classname>` at your class.
4. **Re-run `mvn metaobjects:generate`** and compile.

When a later MetaObjects release changes the reference generator, diff it against your
copy and take what you want. Nothing in your build changes until you do.

## Docs — the `api-docs` generator

The Kotlin SDK api reference is a `<generator>` entry like any other, run by
`mvn metaobjects:generate`. It writes `AGENT-API.md` — the exact imports, signatures, and
payload field shapes for the generated code — plus a page per entity, under
`<outputDir>/api/kotlin`. Nothing writes it unless the pom lists it; there is no docs goal
(removed in 8.1.0).

```xml
<generator>
  <classname>com.metaobjects.generator.kotlin.apidocs.KotlinApiDocsGenerator</classname>
  <args><outputDir>${project.build.directory}/docs</outputDir></args>
</generator>
```

Optional `<args>`: `apiSubDir` (default `api/kotlin`), `layout` (`flat` or `package`),
`projectName`, `modelBaseUrl`. Give it an `outputDir` of generated files only. In a repository with more than one port, give each port's documentation its own
directory: another port's generated pages count as foreign files, and in a shared
directory each port's `verify --codegen` reports the other ports' pages as drift.
Migrating a pom that bound `metaobjects:docs`:
<https://github.com/metaobjectsdev/metaobjects/blob/main/docs/features/migrations/docs-are-generators.md>,
section "Java and Kotlin".

**Before calling any generated code, read `api/kotlin/AGENT-API.md`.**

## `codegen-kotlin` generators

All live in `metaobjects-codegen-kotlin` under
`com.metaobjects.generator.kotlin.*`; wire the subset you need by FQ class name:

| Generator | Output |
|---|---|
| `KotlinEntityGenerator` | `<Entity>.kt` — `data class` (no `@Serializable`; Jackson-compatible) per `object.entity` / `object.value` / `object.projection`. A value object's data class is also the template tier's payload/response type (ADR-0056) — wire this generator with any template-tier one. A TPH `@discriminator` base's data class is the **union** of every subtype's columns (each folded nullable, validation dropped) so one wire shape backs the polymorphic + per-subtype endpoints. |
| `KotlinExposedTableGenerator` | `<Entity>Table.kt` — Exposed `Table` object (PK + FK + `@storage` columns) for entities with `source.rdb`. A TPH `@discriminator` base emits ONE `Table` for the whole hierarchy — every subtype-only column folded in `.nullable()` (a row of another subtype stores null there) — single-table inheritance; subtype entities emit no table of their own. |
| `KotlinRelationsGenerator` | `<Entity>Relations.kt` — extension fns for `@cardinality="many"` query helpers (`<relation>Query`). The controller's traversal routes call them, so wire it whenever you wire the controller. |
| `KotlinSpringControllerGenerator` | `<Entity>Controller.kt` — Spring `@RestController`, five CRUD endpoints on the cross-port REST contract, for writable entities (`source.rdb` `@kind="table"`). Needs `KotlinEntityGenerator`, `KotlinExposedTableGenerator`, `KotlinFilterAllowlistGenerator` and `KotlinRelationsGenerator` in the same list. A TPH `@discriminator` base emits ONE controller: polymorphic `GET /<base>(+/{id})` plus a per-subtype CRUD set at `/<base>/<discriminatorValue lowercased>` — create injects the discriminator from the URL (never the body); get/update/delete are scoped to the subtype (cross-subtype → 404); the discriminator is immutable. |
| `KotlinRepositoryGenerator` | `<Entity>RepositoryBase.kt` — an `open class` consumer persistence seam per writable entity (the Kotlin peer of Java's `SpringRepositoryGenerator`, but with method bodies). Carries the `@autoSet` CRUD stamping: `onCreate` columns stamped once at insert, `onUpdate` columns re-stamped on every write, both excluded from the caller-supplied set. |
| `KotlinOutputParserGenerator` | the strict parser-on-receipt for a **responding `template.prompt`** — one carrying `@responseRef` (ADR-0052: INBOUND; a `template.output` emits no parser). See the prompts reference. |
| `KotlinExtractorGenerator` | the strict `extract` for a responding `template.prompt` (the value object's all-nullable `<Vo>Extracted` mirror → its data class). Needs `KotlinOutputParserGenerator` and `KotlinEntityGenerator` in the same list: it calls the parser and its mirror. |
| `KotlinOutputPromptGenerator` | the output-format prompt fragment for a responding `template.prompt` (presentation via `@promptStyle: guide`/`inline`/`exampleOnly`) |
| `KotlinRenderHelperGenerator` | the typed render helper for a `template.prompt` payload |
| `KotlinValidatorGenerator` | `MetadataStartupValidator.kt` + `ExposedTableValidator.kt` (once per project) |
| `KotlinSpringConfigGenerator` | `MetadataExposedConfig.kt` — `@Configuration` wiring `Database.connect()` + the startup validator (once per project) |
| `KotlinNamesGenerator` | `<Entity>Names.kt` — an `object` of `const val` names that MIRRORS THE METADATA TREE. Every node carries its own `TYPE`/`SUB_TYPE`/`NAME`, so `AuthorNames.NAME` is the OBJECT's name (`"Author"`), **not** a table name, and a physical name sits under the member that says what it is: `SOURCE_<ROLE>_TABLE` / `_VIEW` / `_MATERIALIZED_VIEW` / `_PROC` / `_FUNCTION`, from the metamodel's own `@kind`-to-alias map, with `<ROLE>` being `PRIMARY` or `REPLICA` (a write-through entity has a member for each). Plus a `<FIELD>_FIELD`/`<FIELD>_COLUMN` pair per field (a derived `origin.*` field of an entity read from its table has neither, since it is no column of that table, and is not in `COLUMNS_BY_FIELD`; a projection's or write-through entity's derived field is a column of its view and keeps both) and a complete `COLUMNS_BY_FIELD`; an `identity.secondary` or `index.lookup` also carries `IDENTITY_<NAME>_INDEX` / `INDEX_<NAME>_INDEX`, while `identity.primary` deliberately carries no index member (migrate names a PK by a dialect-conditional formula this artifact must not restate). **There is no `READ_ONLY`** — it was a derivation over `@kind`, never metadata, so ask `SOURCE_<ROLE>_KIND`. `FULL_NAME` beside it is the package and name (`"acme::Author"`), unique in the whole model: what timers, logs and loader lookups take. Emitted for every object: one with no source (a value object, a report with no view) gets its names and field names only, and an abstract object gets one only when it has its own table or a stored object extends it, in the second case as a fragment (columns only, no source). Kotlin has no static inheritance — an `object` cannot extend another — so an artifact whose object extends another **re-exports** the parent's constants by reference (`const val SOURCE_PRIMARY_TABLE: String = AuthNames.SOURCE_PRIMARY_TABLE`) instead of restating the literal. Wire it alongside `KotlinExposedTableGenerator`: the Maven plugin then turns the table binding's constant substitution ON automatically (`AuthorTable : Table(AuthorNames.SOURCE_PRIMARY_TABLE)`); a run without it keeps the literals, so the output still compiles. |
| `KotlinStoredProcGenerator` | stored-procedure call wrappers for `source.rdb` `@kind="storedProc"` |
| `KotlinFilterAllowlistGenerator` | per-entity filter allowlist |

**Projections (read-only views).** For an `object.projection` (read-only `source.rdb`
`@kind: view` child), `KotlinExposedTableGenerator` emits a read-only Exposed `Table`
wrapper (same column mapping, no write path).

Its REST surface is generated and READ-ONLY (F22): GET list + GET by id, the same
`?filter[...]`/`?sort=` grammar as a table entity against allowlists built from the
projection's OWN declared field set, and `POST` / `PATCH` / `PUT` / `DELETE` each
answering `405 {"error": "method_not_allowed"}` — 405 and not 404 because the same
path answers GET. A KEYLESS projection mounts no `/{id}` route at all, so it refuses only
the collection verb. Keyless here means anything but a declared single-column
`identity.primary`: no identity, or a composite one.
The controller takes no constructor parameters — nothing binds a request body, so it
injects neither an `ObjectMapper` nor a `Validator`. `KotlinFilterAllowlistGenerator`
moves with it on one shared predicate: the emitted controller names the allowlist.

**Reports.** A concrete `object.report` whose read source is `source.rdb @kind: view` is
served like a keyless projection. For a report `<R>`: `<R>Table` (a read-only Exposed
table object bound to the view), `<R>` (an immutable data class, one property per derived
field, no validation annotations), `<R>FilterAllowlist` and `<R>Controller` (one
`@GetMapping`, a `@PostMapping` answering 405, no `/{id}` mapping). An enum dimension is
typed by the enum of the entity it reads; no per-report enum is written. Every derived
field with filter operators is filterable and sortable. The view and columns are bound
by literal. `gen` refuses a served report with a derived field over a `field.object`,
one named after a Kotlin hard keyword, or two that land on one column property. A report
with no view source generates only its names, an abstract one nothing. The route and contract:
`references/reporting.md` in the `metaobjects-authoring` skill.

The `CREATE VIEW` DDL is emitted by the
Node `meta migrate` from the projection's `origin.*` children — `origin.passthrough`,
`origin.aggregate` (`@agg` `count`/`sum`/`avg`/`min`/`max`, plus the `any`/`all`
quantifiers over a `@filter` and `collect` array-rollup with `@distinct`/`@orderBy`),
`origin.computed` (`@expr`), `origin.first`; an object-level
`@filter` scopes the whole view's rows (lowers to the outer `WHERE`). Never
hand-author the view SQL for a shape origins can express (an unmodeled view is unmanaged
and drifts silently); carry a genuinely irreducible body (recursive CTE, window function,
set op) in the `source.rdb` **`@sql`** escape so the tool still owns it, or mark a
Flyway-owned object `@unmanaged: true`.

**Entity read-view (write-through).** An `object.entity` that keeps its writable `table`
primary source and adds a `@role: replica` `@kind: view` source is a write-through
read-view: reads route through the replica view and writes to the table (derived
`origin.*` fields excluded); a create/update re-reads the row via the view by primary key
(read-your-writes). The replica view's DDL is emitted by `meta migrate` from the same
origin assembly as a projection view.

**Requirement tests (`KotlinRequirementTestsGenerator`, stable name `requirement-tests`).**
A recommended approach, not a contract. For a model that declares `requirement.*` nodes it
writes, per metamodel package, `Requirements_<pkgKey>_Witnesses.kt` (an interface with one
default member per non-skipped test, each failing with `unimplemented requirement: …`) and
`Requirements_<pkgKey>_Test.kt` (one JUnit Jupiter `@Test` per requirement; `@Disabled` for
a `planned` or `retired` one). Both are rewritten whole on every run, so never edit them:
the project's code goes in the class `witnessClass` names, which implements every generated
interface and overrides the members it has witnesses for. Write that class in Kotlin (a
Java witness class against these interfaces is untested). A witness whose requirement is
retired or deleted stops compiling, because `override` is mandatory. Args: `testPackage`
and `witnessClass` (required once the model holds a requirement), `grain` (`concern` or
`member`), `filter` and `renderer` (class names on the project classpath implementing
`RequirementTestFilter` / `RequirementTestRenderer`; a filter REPLACES the default of
functional L4/L5; a renderer returns Kotlin source), `warnUncovered`. Jupiter only: a
JUnit 4 project uses `renderer` or ejects.
`mvn metaobjects:eject -Dnames=requirement-tests -Dport=kotlin` copies the generator with
its default rendering (pass `-Dport`: the name is ejectable on both JVM ports). The
requirement checks in `mvn metaobjects:verify` are core and are not ejectable.

Metadata lives wherever the plugin's `<loader><sourceDir>` points (the examples here use
`src/main/metaobjects`; nothing requires that path), in the same canonical JSON the other
ports read — fused-key form, `source.rdb` + `@table`, `@column` for a renamed
physical column.

## The JSON the API writes

With no `wire` setting, the generated data classes write what the host's Jackson `ObjectMapper` writes: a
decimal is a JSON number (`12.50`; `1E-7` under Spring Boot's defaults), and a value object's
null member is `null` with its key present. `"wire": { "decimals": "string", "nullMembers":
"omit" }` in `.metaobjects/config.json` gives the cross-port form (`"12.5"`, null members left
out): `string` adds the canonical decimal serializer, and `omit` adds `@JsonInclude(NON_NULL)` to
each value-object type. The input checks (a string or a number; `400` past `@scale` or
`@precision`) hold in every mode. Never strip those annotations from generated code to change
the output: set `wire` and regenerate. `mvn metaobjects:verify` names the `wire` block that
reproduces committed output generated under another setting. See `references/wire-format.md`.

## Discriminator inheritance (TPH)

`codegen-kotlin` fully supports **table-per-hierarchy (TPH) inheritance**.
`KotlinTphPlan` is the shared descriptor every TPH-aware generator reads: an
`object.entity` carrying `@discriminator` (naming a `field.enum`) is the base;
concrete entities that `extends` it and declare `@discriminatorValue` are its
subtypes, all persisted to the base's **single** Exposed `Table` (single-table
inheritance). `KotlinExposedTableGenerator` folds each subtype's own columns into
that table as `.nullable()`; `KotlinEntityGenerator` builds the base data class as
the union of subtype columns; `KotlinFilterAllowlistGenerator` unions the
subtypes' filterable columns; `KotlinSpringControllerGenerator` mounts the
polymorphic reads + per-subtype CRUD scoped by the discriminator (inject on create,
subtype-scope + cross-subtype 404 on get/update/delete, immutable discriminator).
The cross-port conformance tests gate both the HTTP wire shape and the
single-table runtime semantics.

## Call timers

Adding `"timers": { "generate": true }` to `.metaobjects/config.json` emits timers into
generated Kotlin Spring controllers (`KotlinSpringControllerGenerator`), declared services
(`KotlinServiceGenerator`), and persistence repositories (`KotlinRepositoryGenerator`). Manual
timing reuses `CallTimers` (`metaobjects-metadata`) and works with or without that setting:

```kotlin
import com.metaobjects.timers.CallTimers

val quote = CallTimers.timed("acme::shipping::Shipment", "priceCheck") { priceOrder(order) }
```

To read timings over HTTP, declare `timers` under `<loader><libraries>` in `pom.xml` (the Maven
plugin ignores `"libraries"` in `.metaobjects/config.json`) and mount the Spring Web MVC route
(`metaobjects-core-spring`), passing the env var name that holds the secret key:

```kotlin
import com.metaobjects.spring.TimersRoute
import org.springframework.context.annotation.Bean
import org.springframework.context.annotation.Configuration
import org.springframework.web.servlet.function.RouterFunction
import org.springframework.web.servlet.function.ServerResponse

@Configuration
class TimersConfig {
    @Bean
    fun timersRoute(): RouterFunction<ServerResponse> =
        TimersRoute.route("TIMERS_KEY", "/api")
}
```

See `references/call-timers.md` for when to wrap by hand, naming rules, nesting, and failures.
