# Kotlin port

Idiomatic Kotlin codegen target for Spring-Boot-Kotlin consumers on Exposed +
Flyway. The Kotlin port is a **codegen tier built on top of the Java port** — the
loader, OMDB persistence engine, render engine, Maven plugin, and conformance
runners are all Java; Kotlin emits idiomatic Kotlin (`data class`,
Exposed `Table` objects, extension-fn relationship helpers, Spring `@Configuration`
wiring), laid out by `KotlinWriter` (ADR-0063).

**Baselines.** JVM 21 (the published artifacts target JVM 21), Kotlin 2.0, and Spring Boot 3.x
for the generated controllers (`jakarta.*`; Spring Boot 2 is not supported).

**Keep your ORM.** `KotlinEntityGenerator` (with `KotlinValidatorGenerator`) writes plain
Jackson-compatible data classes per entity and value object. Wire `entity` without `exposed-table` and your own JPA, Exposed or JDBC mapping stays hand-written beside the generated
classes.

Two modules:

- **`metaobjects-codegen-kotlin`** — the generators; every one lays its output out through `KotlinWriter` (ADR-0063). KotlinPoet left the build in 1.3.0.
- **`metaobjects-metadata-ktx`** — thin Kotlin facade over the Java loader + render
  engine for idiomatic Kotlin runtime use.

> **The database schema comes from the Node `meta` tool.** The Maven plugin generates and verifies code. Printing the schema for your own migration tool (`npx meta schema`), the reference migration helper (`npx meta migrate`, `npx meta migrate apply-pending`) and checking a live database against the model (`npx meta verify --db`) need Node: `npm i -D @metaobjectsdev/cli`, then `npx meta init --config-only` to point it at your metadata. So does [generating a deployment](../features/deployments.md). Node is needed on the machine that runs those commands, not in your running service. What else behaves differently in this port is listed in [What differs by language](../features/language-differences.md).

## Quick start

Go from an empty folder to a running, guarded Spring Boot app in Kotlin backed by JetBrains Exposed and SQLite, then watch `mvn metaobjects:verify` catch a stale generated file. Requires Java 21 and Maven 3.9+.

### 1. Create a folder and `pom.xml`

```bash
mkdir my-blog && cd my-blog
```

Create `pom.xml`:

```xml
<!-- pom.xml -->
<project xmlns="http://maven.apache.org/POM/4.0.0"
         xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
         xsi:schemaLocation="http://maven.apache.org/POM/4.0.0 http://maven.apache.org/xsd/maven-4.0.0.xsd">
  <modelVersion>4.0.0</modelVersion>
  <groupId>com.acme</groupId>
  <artifactId>kotlin-blog-demo</artifactId>
  <version>1.0.0</version>
  <properties>
    <metaobjects.version>8.4.1</metaobjects.version>
    <kotlin.version>2.0.21</kotlin.version>
    <spring-boot.version>3.3.5</spring-boot.version>
    <exposed.version>0.55.0</exposed.version>
    <jackson.version>2.17.2</jackson.version>
    <maven.compiler.release>21</maven.compiler.release>
    <project.build.sourceEncoding>UTF-8</project.build.sourceEncoding>
  </properties>
  <dependencies>
    <dependency><groupId>org.jetbrains.kotlin</groupId><artifactId>kotlin-stdlib</artifactId><version>${kotlin.version}</version></dependency>
    <dependency><groupId>org.jetbrains.kotlin</groupId><artifactId>kotlin-reflect</artifactId><version>${kotlin.version}</version></dependency>
    <dependency><groupId>org.springframework.boot</groupId><artifactId>spring-boot-starter-web</artifactId><version>${spring-boot.version}</version></dependency>
    <dependency><groupId>org.springframework.boot</groupId><artifactId>spring-boot-starter-validation</artifactId><version>${spring-boot.version}</version></dependency>
    <dependency><groupId>com.metaobjects</groupId><artifactId>metaobjects-metadata</artifactId><version>${metaobjects.version}</version></dependency>
    <dependency><groupId>com.metaobjects</groupId><artifactId>metaobjects-metadata-ktx</artifactId><version>${metaobjects.version}</version></dependency>
    <dependency><groupId>org.jetbrains.exposed</groupId><artifactId>exposed-core</artifactId><version>${exposed.version}</version></dependency>
    <dependency><groupId>org.jetbrains.exposed</groupId><artifactId>exposed-jdbc</artifactId><version>${exposed.version}</version></dependency>
    <dependency><groupId>org.jetbrains.exposed</groupId><artifactId>exposed-java-time</artifactId><version>${exposed.version}</version></dependency>
    <dependency><groupId>org.jetbrains.exposed</groupId><artifactId>exposed-json</artifactId><version>${exposed.version}</version></dependency>
    <dependency><groupId>com.fasterxml.jackson.core</groupId><artifactId>jackson-databind</artifactId><version>${jackson.version}</version></dependency>
    <dependency><groupId>com.fasterxml.jackson.module</groupId><artifactId>jackson-module-kotlin</artifactId><version>${jackson.version}</version></dependency>
    <dependency><groupId>com.fasterxml.jackson.datatype</groupId><artifactId>jackson-datatype-jsr310</artifactId><version>${jackson.version}</version></dependency>
    <dependency><groupId>org.xerial</groupId><artifactId>sqlite-jdbc</artifactId><version>3.46.1.3</version></dependency>
  </dependencies>
  <build>
    <plugins>
      <plugin>
        <groupId>com.metaobjects</groupId>
        <artifactId>metaobjects-maven-plugin</artifactId>
        <version>${metaobjects.version}</version>
        <configuration>
          <loader><sourceDir>metaobjects</sourceDir></loader>
          <generators>
            <generator><classname>com.metaobjects.generator.kotlin.KotlinEntityGenerator</classname><args><outputDir>${project.build.directory}/generated-sources/kotlin</outputDir></args></generator>
            <generator><classname>com.metaobjects.generator.kotlin.KotlinExposedTableGenerator</classname><args><outputDir>${project.build.directory}/generated-sources/kotlin</outputDir></args></generator>
            <generator><classname>com.metaobjects.generator.kotlin.KotlinRelationsGenerator</classname><args><outputDir>${project.build.directory}/generated-sources/kotlin</outputDir></args></generator>
            <generator><classname>com.metaobjects.generator.kotlin.KotlinFilterAllowlistGenerator</classname><args><outputDir>${project.build.directory}/generated-sources/kotlin</outputDir></args></generator>
            <generator><classname>com.metaobjects.generator.kotlin.KotlinServiceGenerator</classname><args><outputDir>${project.build.directory}/generated-sources/kotlin</outputDir></args></generator>
            <generator><classname>com.metaobjects.generator.kotlin.KotlinSpringControllerGenerator</classname><args><outputDir>${project.build.directory}/generated-sources/kotlin</outputDir></args></generator>
          </generators>
        </configuration>
        <executions>
          <execution><id>generate</id><phase>generate-sources</phase><goals><goal>generate</goal></goals></execution>
        </executions>
      </plugin>
      <plugin>
        <groupId>org.jetbrains.kotlin</groupId>
        <artifactId>kotlin-maven-plugin</artifactId>
        <version>${kotlin.version}</version>
        <configuration>
          <jvmTarget>21</jvmTarget>
          <args><arg>-java-parameters</arg></args>
        </configuration>
        <executions>
          <execution>
            <id>compile</id><phase>compile</phase><goals><goal>compile</goal></goals>
            <configuration>
              <sourceDirs>
                <sourceDir>${project.basedir}/src/main/kotlin</sourceDir>
                <sourceDir>${project.build.directory}/generated-sources/kotlin</sourceDir>
              </sourceDirs>
            </configuration>
          </execution>
        </executions>
      </plugin>
      <plugin>
        <groupId>org.springframework.boot</groupId>
        <artifactId>spring-boot-maven-plugin</artifactId>
        <version>${spring-boot.version}</version>
      </plugin>
    </plugins>
  </build>
</project>
```

### 2. Initialize and declare the model

```bash
mvn metaobjects:init
```

`mvn metaobjects:init` writes `metaobjects/meta.app.json` and `.metaobjects/config.json` with `api.guard: "required"` so generated routes stay protected by default (`KotlinServiceGenerator` is listed in `pom.xml` for that guard) and [`verify.requirements.levels: required`](../features/requirements.md#refusing-a-wrong-shape-levels-levelone-answered).

Create `metaobjects/meta.blog.json`:

```json
{ "metadata.root": {
    "package": "acme::blog",
    "children": [
      { "object.entity": {
        "name": "Author",
        "children": [
          { "source.rdb": { "@table": "authors" } },
          { "field.long":   { "name": "id" } },
          { "field.string": { "name": "name", "@required": true, "@maxLength": 200, "@filterable": true } },
          { "field.string": { "name": "bio", "@maxLength": 2000 } },
          { "identity.primary": { "@fields": "id", "@generation": "increment" } }
        ]
      }}
    ]
}}
```

### 3. Generate the code

```bash
mvn metaobjects:generate
```

### 4. Wire the app, SQLite database, and test sign-in

Allow bracketed filter query parameters (`?filter[name][eq]=...`) in Tomcat by creating `src/main/resources/application.properties`:

```properties
server.tomcat.relaxed-query-chars=[,]
```

The generated `AuthorController` reads and writes through the generated Exposed `AuthorTable` directly, so no hand-written repository class is needed. `BlogApp.kt` connects Exposed to SQLite, creates the table once on startup, and registers `Actors<String?>` and `BlogPolicy<String?>` reading an `x-user` header: `admin` can read and write, `reader` can list authors only, and requests without `x-user` get `401`.

Create `src/main/kotlin/acme/blog/BlogApp.kt`:

```kotlin
package acme.blog

import org.jetbrains.exposed.sql.Database
import org.jetbrains.exposed.sql.SchemaUtils
import org.jetbrains.exposed.sql.transactions.transaction
import org.springframework.boot.autoconfigure.SpringBootApplication
import org.springframework.boot.runApplication
import org.springframework.context.annotation.Bean

@SpringBootApplication
open class BlogApp {
    @Bean
    open fun database(): Database {
        val db = Database.connect("jdbc:sqlite:blog.db", driver = "org.sqlite.JDBC")
        transaction(db) { SchemaUtils.create(AuthorTable) }
        return db
    }

    @Bean
    open fun actors(): Actors<String?> = Actors { request -> request.getHeader("x-user") }

    @Bean
    open fun blogPolicy(): BlogPolicy<String?> = BlogPolicy { req ->
        req.actor == "admin" || (req.actor == "reader" && req.permission == "acme::blog.Author.list")
    }
}

fun main(args: Array<String>) {
    runApplication<BlogApp>(*args)
}
```

### 5. Start the app and call it over HTTP

Start the server:

```bash
mvn spring-boot:run
```

In another terminal, call the API without a sign-in header (expect `401`):

```bash
curl -i -X POST -H 'content-type: application/json' \
  -d '{"name":"Ada Lovelace","bio":"First programmer"}' \
  http://127.0.0.1:8080/api/authors
```

Save as `admin` (expect `201`):

```bash
curl -i -X POST -H 'x-user: admin' -H 'content-type: application/json' \
  -d '{"name":"Ada Lovelace","bio":"First programmer"}' \
  http://127.0.0.1:8080/api/authors
```

Read the list as `reader` with a filter (expect `200`):

```bash
curl -g -H 'x-user: reader' \
  'http://127.0.0.1:8080/api/authors?filter[name][eq]=Ada%20Lovelace'
```

Read one record as `reader` (expect `403`), then as `admin` (expect `200`):

```bash
curl -i -H 'x-user: reader' http://127.0.0.1:8080/api/authors/1
curl -H 'x-user: admin' http://127.0.0.1:8080/api/authors/1
```

### 6. Change a field and catch the stale code

Add a `website` field to `metaobjects/meta.blog.json`:

```json
{ "metadata.root": {
    "package": "acme::blog",
    "children": [
      { "object.entity": {
        "name": "Author",
        "children": [
          { "source.rdb": { "@table": "authors" } },
          { "field.long":   { "name": "id" } },
          { "field.string": { "name": "name", "@required": true, "@maxLength": 200, "@filterable": true } },
          { "field.string": { "name": "bio", "@maxLength": 2000 } },
          { "field.string": { "name": "website", "@maxLength": 500 } },
          { "identity.primary": { "@fields": "id", "@generation": "increment" } }
        ]
      }}
    ]
}}
```

Run `mvn metaobjects:verify` to see the drift check fail on the stale generated files (exits `1`):

```bash
mvn metaobjects:verify
```

Regenerate the stale files and verify again (exits `0`, back in sync):

```bash
mvn metaobjects:generate
mvn metaobjects:verify
```

Before restarting the app after adding `website`, delete the sample `blog.db` (or run `ALTER TABLE authors ADD COLUMN website TEXT`): `SchemaUtils.create(AuthorTable)` does not add columns to an existing table.

## Regeneration and hand edits

Change the model and run `mvn metaobjects:generate`; do not edit a generated file. `mvn metaobjects:verify`
fails on any hand edit. `mvn metaobjects:agent-docs -Dmetaobjects.endOfTurnCheck=on` has Claude Code run
that check each time it finishes ([End-of-turn check](../features/end-of-turn-check.md)).

There is no three-way merge on the JVM (that is TypeScript-only). Kotlin runs through the same
`mvn metaobjects:generate` write path as Java, and the same committed manifest
(`.metaobjects/.gen-state/.hashes/`) decides. The rules for every port are in
[Hand edits and the hash manifest](../features/own-your-codegen.md#hand-edits-and-the-hash-manifest-every-port).
`mvn metaobjects:eject -Dnames=<name>` copies a generator into your repo to own.

## Undo an eject, strict loading, and diagnostics

**Undo an eject.** `mvn metaobjects:eject -Dundo=true` deletes the owned copies under `codegen/`
that are identical to the generator this plugin ships (the comparison `-Dlist` shows as
`[owned — identical]`: the generator, the classes copied with it and its page templates, the
`package` line and the other lines eject itself rewrites ignored). With `-Dnames=a,b` it removes
those only, and a copy that differs is refused, with nothing removed, unless `-Dforce=true`; every
name is checked before anything is deleted. It never edits `pom.xml`: for each generator removed it
prints the `<classname>` to put back, owned to shipped. The shared support classes and helper
runtime that eject also wrote stay (other owned generators may import them) and are named. While an
identical copy exists, `mvn metaobjects:generate` logs one advisory line naming it and this command;
it never changes the outcome of the build.

**Strict loading.** `metaobjects:generate` already loads strictly, exactly as `metaobjects:verify`
does (ADR-0023): an attribute no registered provider declares fails the goal with
`ERR_UNKNOWN_ATTR` before any generator runs, and no file is written. `-Dmeta.lax=true` is the
opt-out for both goals. There is no separate `-Dstrict` switch.

**No `doctor` goal.** There is no `metaobjects:doctor`; `metaobjects:verify` (drift and the
requirement gate) and `eject -Dlist` (owned-copy status) are the diagnostics the plugin has.

## Install

Every version below comes from one `<properties>` entry. Set the Java level (Maven defaults to
Java 8, which the generated code does not target) and give the Kotlin compiler a `kotlin-stdlib`. The generated code also
imports Spring (`@Configuration`, `ApplicationReadyEvent`) and Jakarta Validation
(`@NotNull`, `@Size`), so `spring-boot-starter` and `spring-boot-starter-validation` are
dependencies of the generated code, not just of your app. Put these in your `pom.xml` beside
your own `<groupId>`, `<artifactId>` and `<version>`:

```xml
<!-- pom.xml -->
<properties>
  <metaobjects.version>8.4.1</metaobjects.version>
  <kotlin.version>2.0.21</kotlin.version>
  <spring-boot.version>3.3.5</spring-boot.version>
  <exposed.version>0.55.0</exposed.version>
  <jackson.version>2.17.2</jackson.version>
  <kotlinx-serialization.version>1.7.3</kotlinx-serialization.version>
  <maven.compiler.release>21</maven.compiler.release>
  <project.build.sourceEncoding>UTF-8</project.build.sourceEncoding>
</properties>

<dependencies>
  <dependency>
    <groupId>org.jetbrains.kotlin</groupId>
    <artifactId>kotlin-stdlib</artifactId>
    <version>${kotlin.version}</version>
  </dependency>
  <dependency>
    <groupId>org.springframework.boot</groupId>
    <artifactId>spring-boot-starter</artifactId>
    <version>${spring-boot.version}</version>
  </dependency>
  <dependency>
    <groupId>org.springframework.boot</groupId>
    <artifactId>spring-boot-starter-validation</artifactId>
    <version>${spring-boot.version}</version>
  </dependency>
  <dependency>
    <groupId>com.metaobjects</groupId>
    <artifactId>metaobjects-metadata</artifactId>
    <version>${metaobjects.version}</version>
  </dependency>
  <dependency>
    <groupId>com.metaobjects</groupId>
    <artifactId>metaobjects-metadata-ktx</artifactId>
    <version>${metaobjects.version}</version>
  </dependency>
  <dependency>
    <groupId>com.metaobjects</groupId>
    <artifactId>metaobjects-render</artifactId>
    <version>${metaobjects.version}</version>
  </dependency>

  <dependency>
    <groupId>org.jetbrains.exposed</groupId>
    <artifactId>exposed-core</artifactId>
    <version>${exposed.version}</version>
  </dependency>
  <!-- The generated tables import these two: instant (tz-aware timestamp) columns come from
       exposed-java-time, jsonb columns from exposed-json. exposed-jdbc is what
       `Database.connect(...)` needs at RUNTIME — without it the app starts and the first
       query fails. -->
  <dependency>
    <groupId>org.jetbrains.exposed</groupId>
    <artifactId>exposed-jdbc</artifactId>
    <version>${exposed.version}</version>
  </dependency>
  <dependency>
    <groupId>org.jetbrains.exposed</groupId>
    <artifactId>exposed-java-time</artifactId>
    <version>${exposed.version}</version>
  </dependency>
  <dependency>
    <groupId>org.jetbrains.exposed</groupId>
    <artifactId>exposed-json</artifactId>
    <version>${exposed.version}</version>
  </dependency>
  <!-- Generated typed `field.object @storage:jsonb` / `field.map` columns serialize through a
       generated per-package `MetaJsonbMapper.kt` Jackson `ObjectMapper` (no kotlinx-serialization
       compiler plugin required). -->
  <dependency>
    <groupId>com.fasterxml.jackson.core</groupId>
    <artifactId>jackson-databind</artifactId>
    <version>${jackson.version}</version>
  </dependency>
  <dependency>
    <groupId>com.fasterxml.jackson.module</groupId>
    <artifactId>jackson-module-kotlin</artifactId>
    <version>${jackson.version}</version>
  </dependency>
  <dependency>
    <groupId>com.fasterxml.jackson.datatype</groupId>
    <artifactId>jackson-datatype-jsr310</artifactId>
    <version>${jackson.version}</version>
  </dependency>
  <!-- FR-006 output parser + prompt-payload lane; also backs the open-bag
       `field.string @dbColumnType:jsonb` → kotlinx `JsonElement` path. -->
  <dependency>
    <groupId>org.jetbrains.kotlinx</groupId>
    <artifactId>kotlinx-serialization-json</artifactId>
    <version>${kotlinx-serialization.version}</version>
  </dependency>
</dependencies>
```

## Configure

Every generator lays its output out with `KotlinWriter`
(ADR-0063; the dialect and its ops are in [spec/code-writer.md](../../spec/code-writer.md#kotlin-dialect-kotlinwriter)).
The layout ratchet (`KotlinLayoutRatchetTest`) fails a generator that types its own line breaks
or indentation, or imports KotlinPoet; its shrink-only allowlist of unconverted emitters is empty.

The 26 generators registered in `codegen-kotlin` (`GeneratorRegistry.kt`):

| Generator | Output | Per |
|---|---|---|
| `KotlinEntityGenerator` | `<Entity>.kt` — Kotlin `data class` (Jackson-compatible; no `@Serializable`). For a value object this data class IS the template tier's payload/response type (ADR-0056); a value object a responding prompt parses into also gets `<Vo>Extracted.kt` (the lenient mirror, written by the parser tier once per run, beside it) | every `object.entity`, `object.value`, and `object.projection` |
| `KotlinExposedTableGenerator` | `<Entity>Table.kt` — Exposed `Table` object with PK + FK + `@storage` columns | entities with `source.rdb` |
| `KotlinNamesGenerator` | `<Entity>Names.kt` — name constants mirroring the metadata tree: the short name, the full name and the field names, and for an object a table or view holds its physical names (per-role source name + kind + schema, columns, identity/index names) | every object, value objects and reports included; an abstract one only when it has its own table or a stored object extends it |
| `KotlinRulesNamesGenerator` | `<Api>Operations.kt`, `<Entity>Rules.kt`, `RulePermissions.kt`, `RuleErrorCodes.kt` — the names of the business rules as constants (see [The business-rules names](#the-business-rules-names--rules-names)) | every API, every entity with a lifecycle, and each package that declares either |
| `KotlinRelationsGenerator` | `<Entity>Relations.kt` — extension fns for `cardinality=many` query helpers | entities with to-many relationships |
| `KotlinRepositoryGenerator` | `<Entity>RepositoryBase.kt` — persistence repository base (row-mapper + CRUD + patch; finders and more are [optional](#optional-repository-methods)) | writable entities (`source.rdb @kind="table"`) |
| `KotlinFilterAllowlistGenerator` | `<Entity>FilterAllowlist.kt` — FR-009 filter allowlist (filterable field names + allowed ops per field) | writable entities (`source.rdb @kind="table"`) |
| `KotlinOutputParserGenerator` | `<Prompt>Parser.kt` — `object` with `parseXxx` (Jackson; throws on a malformed or mismatched reply) + `safeParseXxx` (returns `Result<TResponse>`), where `TResponse` is the `@responseRef` value object's own data class | every responding `template.prompt` (FR-006); strict tier JSON-only |
| `KotlinOutputPromptGenerator` | `<Prompt>ResponseFormat.kt` — response-format prompt fragment (FR-010) | every responding `template.prompt` |
| `KotlinRenderHelperGenerator` | `<Template>RenderHelper.kt` — typed `render()` wrappers (document/email, keyed off `@kind`) | every `template.output` |
| `KotlinExtractorGenerator` | `<Prompt>Extractor.kt` — strict typed `extract<Name>` response helper (FR-010) | every responding `template.prompt` |
| `KotlinValidatorGenerator` | `MetadataStartupValidator.kt` + `ExposedTableValidator.kt` | once per project |
| `KotlinSpringConfigGenerator` | `MetadataExposedConfig.kt` — `@Configuration` wiring `Database.connect()` + auto-validator | once per project |
| `KotlinStoredProcGenerator` | Stored-procedure call wrappers | entities with `source.rdb @kind="storedProc"` |
| `KotlinSpringControllerGenerator` | `<Entity>Controller.kt` — Spring `@RestController` (5 CRUD endpoints; cross-port API contract). **Select `KotlinRelationsGenerator` with it** when the model has a M:N relationship: the traversal routes call the `<rel>Query` helpers only that generator emits, and without it the controller does not compile | entities with `source.rdb @kind="table"` |
| `KotlinServiceGenerator` (`service`) | Per metadata package with a declared operation: `<Stem>Bodies.kt` (the interface you implement), `<Stem>Policy.kt` (when an operation asks a permission), `<Stem>Service.kt` (asks the policy, then calls the body) and `MetaOperations.kt` (`ServiceRefusal`, `BodyContext`, `PermissionRequest`). See [Declared operations](#declared-operations--service-and-service-routes). Ejectable | every `operation.command` / `operation.query` under an `api.operational` |
| `KotlinServiceRoutesGenerator` (`service-routes`) | `<Stem>ServiceRoutes.kt` — a Spring `@RestController` over `<Stem>Service`, one route per operation at its `binding.rest`, with the package's `MetaValidationIssues`, `MetaUnknownBodyKeys` and `MetaDecimalWire` beside it. Ejectable | every declared operation |
| `KotlinRequirementTestsGenerator` | Per metamodel package that holds a tested requirement, two files in `testPackage`: `Requirements_<pkgKey>_Witnesses.kt` (an interface whose default members fail with `unimplemented requirement: ...`) and `Requirements_<pkgKey>_Test.kt` (one JUnit Jupiter `@Test` per requirement, calling a project-owned witness). See "Requirement tests" below | every tested `requirement.*` (functional, level 4 or above by default) |
| `KotlinReportExportGenerator` | Standalone export of a served report (`?format=csv\|json\|xml`, see [Report export](#report-export)): one `<Report>Export.kt` per served report beside its controller and one shared `ReportExportWriter.kt`. Args: `outputDir` (required), `maxRows` (default `100000`), `xmlNulls` (`empty`, the default, or `nil`), `csvBom` (default `false`) and `writerPackage` (default: the package prefix the served reports share, else `export`). Never implied by a library. Ejectable | every served report |
| `KotlinSharedModelGenerator` | `<name>.metaobjects.json` and `metaobjects.pkg.json` — the FR-023 shared-model artifact and manifest a consumer's `meta deps sync` reads. See [Publishing a shared model](#publishing-a-shared-model-shared-model) | once per project (`include` selects the nodes) |
| `KotlinApiDocsGenerator` | The Kotlin SDK api reference, under `<outputDir>/<apiSubDir>`: `<Unit>.md` per entity, value object, projection, served report and template, a `README.md` index and `AGENT-API.md`. A `<generator>` entry like any other, run by `metaobjects:generate` and checked by `metaobjects:verify`. Args: `outputDir` (required, generated files only), `apiSubDir` (default `api/kotlin`), `layout` (`flat` or `package`), `projectName` and `modelBaseUrl`, as for the Java `api-docs` (with no `modelBaseUrl` the pages carry no `Model / metadata` link). The `metaobjects:docs` goal was removed in 8.1.0 ([migration](../features/migrations/docs-are-generators.md#java-and-kotlin)). Ejectable, with the page model, builder, renderer and path math | the whole model, once |
| `KotlinMetamodelDocsGenerator` | The reference of the built-in metamodel, under `<outputDir>/<subDir>`: `INDEX.md`, `providers.md` and one `types/<family>.md` per type family, rendered from the shared `templates/metamodel/` Mustache set over the build's own registry, so every port writes the same pages. Args: `outputDir` (required, generated files only), `subDir` (default `metamodel`; empty writes at the root) and `metamodelTemplateDir` (a directory holding `metamodel/<page>.mustache` that win over the packaged ones). Reads no model objects. Ejectable | once per project |
| `KotlinRequirementsGenerator` | The requirement ledger as `requirements.toon` under `<outputDir>/<subDir>`, rendered by the JVM page builder from the shared `templates/requirements/` page over the docs view, the same bytes as every port (`fixtures/docs-page-conformance/`). Args: `outputDir` (required), `subDir` (default empty) and `templateDir`. No `requirement.*` node, no file. Ejectable | once per project |
| `KotlinAgentDocsGenerator` | `agent/requirements.md` and the model-only `agent/schema.md` for a coding agent, from the shared `templates/agent/` pages over the docs view (the JVM page builder; `agent/ui.md` stays TypeScript). Args: `outputDir` (required), `subDir` (the directory the pages land in, default `agent`; `llm` writes `llm/schema.md`, empty writes at the root) and `templateDir`. No requirement, no requirement page; no table and no view, no schema page. Ejectable | once per project |
| `DocsSiteGenerator` (`docs-site`) | The model explorer, with no Node: the JVM `DocsSiteGenerator` itself, so Kotlin and Java write the same bytes. Under `<outputDir>/<subDir>` (default `site`): the explorer app, `explorer.json` (the docs view of the loaded model, byte-identical to TypeScript's, gated by `fixtures/explorer-conformance/`), `explorer-model.js` and `explorer-stamp.js`, with each object's generated files from this execution (built after every other generator it runs) and from the committed hash manifest for the module's other executions. Args as in [the Java table](java.md#generators). Not ejectable: an owned theme under `codegen/docs-site/` wins over the packaged one | once per project |

Maven wiring. The plugin bundles `metaobjects-codegen-kotlin`, so it is not a dependency of your
project. Keep `<configuration>` at plugin level and bind the goal in `<executions>`: without the
`<executions>` block `mvn compile` generates nothing and still exits 0, and with the configuration
inside the execution a bare `mvn metaobjects:generate` or `mvn metaobjects:verify` fails with
"No <loader> element was defined". The `kotlin-maven-plugin` that follows compiles what the first
plugin generated; it has to be told about `generated-sources/kotlin` and your own `src/main/kotlin`.

```xml
<build>
  <plugins>
<plugin>
  <groupId>com.metaobjects</groupId>
  <artifactId>metaobjects-maven-plugin</artifactId>
  <version>${metaobjects.version}</version>
  <configuration>
    <loader>
      <sourceDir>src/main/metaobjects</sourceDir>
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
        <classname>com.metaobjects.generator.kotlin.KotlinValidatorGenerator</classname>
        <args>
          <outputDir>${project.build.directory}/generated-sources/kotlin</outputDir>
          <packageName>com.yourapp</packageName>
        </args>
      </generator>
      <generator>
        <classname>com.metaobjects.generator.kotlin.KotlinSpringConfigGenerator</classname>
        <args>
          <outputDir>${project.build.directory}/generated-sources/kotlin</outputDir>
          <packageName>com.yourapp</packageName>
          <metadataResource>meta.blog.json</metadataResource>
        </args>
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
<plugin>
  <groupId>org.jetbrains.kotlin</groupId>
  <artifactId>kotlin-maven-plugin</artifactId>
  <version>${kotlin.version}</version>
  <configuration>
    <jvmTarget>21</jvmTarget>
    <args><arg>-java-parameters</arg></args>
  </configuration>
  <executions>
    <execution>
      <id>compile</id>
      <phase>compile</phase>
      <goals><goal>compile</goal></goals>
      <configuration>
        <sourceDirs>
          <sourceDir>${project.basedir}/src/main/kotlin</sourceDir>
          <sourceDir>${project.build.directory}/generated-sources/kotlin</sourceDir>
        </sourceDirs>
      </configuration>
    </execution>
  </executions>
</plugin>
  </plugins>
</build>
```

The `KotlinSpringConfigGenerator` reads its model from the classpath (`<metadataResource>`), so the
same `meta.blog.json` goes under `src/main/resources/` as well as `src/main/metaobjects/`:

```json
{ "metadata.root": {
    "package": "acme::blog",
    "children": [
      { "object.entity": {
        "name": "Author",
        "children": [
          { "source.rdb": { "@table": "authors" } },
          { "field.long":   { "name": "id" } },
          { "field.string": { "name": "name", "@required": true, "@maxLength": 200 } },
          { "field.string": { "name": "bio", "@maxLength": 2000 } },
          { "identity.primary": { "@fields": "id", "@generation": "increment" } }
        ]
      }}
    ]
}}
```

**Requirement tests.** `mvn metaobjects:verify` checks the model's `requirement.*` nodes on every run (the Java goal; Kotlin has no CLI of its own), and `-Dmeta.verify.requireImplementers=true` or `META_REQUIRE_IMPLEMENTERS=1` also fails the build on a live functional requirement that nothing implements; once the ledger is clean, set it in the build or pre-push hook that runs the goal. Those checks are core and are not ejectable. `KotlinRequirementTestsGenerator` is the other half: a reference helper and a recommended approach, not a contract. It is the Kotlin sibling of the Java `JUnitRequirementTestsGenerator` (the same args, the same test identities, one conformance corpus for both). It writes one JUnit Jupiter test per tested requirement; the test calls a **witness**, a function you write, and a live requirement with no witness fails. A JUnit 4 project replaces the text through the `renderer` arg, or ejects the generator.

```xml
<generator>
  <classname>com.metaobjects.generator.kotlin.KotlinRequirementTestsGenerator</classname>
  <args>
    <outputDir>${project.build.directory}/generated-test-sources/requirements</outputDir>
    <testPackage>com.acme.requirements</testPackage>
    <witnessClass>com.acme.requirements.Witnesses</witnessClass>
  </args>
</generator>
```

You write the class `witnessClass` names, with a public no-argument constructor, implementing every generated `Requirements_<pkgKey>_Witnesses` interface and overriding the members you have witnesses for:

```kotlin
class Witnesses : Requirements_acme_shop_Witnesses {
    override fun req_acme_shop_Orders_Recorded__object_entity() { /* fails when a placed order has no row */ }
}
```

A requirement that becomes live adds a failing member (a red test, no compile break); one that is retired or deleted removes its member, so a stale override stops compiling (always, in Kotlin: `override` is mandatory). A planned or retired requirement is `@Disabled` and has no member. Write the witness class in Kotlin. The interface's members have default bodies, and a witness class written in **Java** against it is untested: unless your Kotlin compiler is set to emit JVM default methods for interface members (a compiler setting of your build, which this generator does not control), Java sees every member as abstract and has to implement all of them, which turns each new live requirement into a compile break instead of a red test. The args are `grain` (`concern`, the default, or `member`), `filter` and `renderer` (class names on your project's classpath implementing `RequirementTestFilter` and `RequirementTestRenderer`; a renderer's `source` is Kotlin and its `imports` are Kotlin import names) and `warnUncovered` (`true` by default). The generated files are rewritten whole and import only `org.junit.jupiter.api`, so the test classpath needs `org.junit.jupiter:junit-jupiter-api`. A package that loses its last requirement loses its two files: the full `mvn metaobjects:generate` deletes them through the hash manifest (an edited one is refused by name), and until then `mvn metaobjects:verify` reports them stale. `mvn metaobjects:eject -Dnames=requirement-tests -Dport=kotlin` copies `KotlinRequirementTestsGenerator.kt`, with its default rendering, into a `codegen/` module under your package; `-Dport` is needed because the name is ejectable on both JVM ports, and the goal infers it only when your project declares a dependency on exactly one of `metaobjects-codegen-kotlin` and `metaobjects-codegen-spring`. The identity function, the digest and the hook types stay in the package. The Java page, [Requirement tests](java.md#requirement-tests--junitrequirementtestsgenerator), has the full arg table.

**Own a generator.** `mvn metaobjects:eject -Dnames=<name,...>` copies a reference generator into a `codegen/` Maven module under your own package, and prints the module, dependency and `<classname>` to wire. See [Own your codegen → Java and Kotlin](../features/own-your-codegen.md#java-and-kotlin-mvn-metaobjectseject).

**Security tests (`security-tests` / `KotlinSecurityTestsGenerator`).** Emits `GeneratedSecurityTest.kt` (JUnit Jupiter, zero MetaObjects imports) proving over Spring `MockMvc` and `RequestMappingHandlerMapping` that every guarded route answers `401` with no actor, `403` without its named permission, non-`401`/`403` with it, `400 limit_too_large` above `maxLimit` on paginated list routes, and that every route registered in `RequestMappingHandlerMapping.getHandlerMethods()` is declared in the model or listed in `harness.allow()`. Args: `testPackage` (default `security`), `harnessClass` (default `<testPackage>.SecurityHarness`), `apiPrefix` (default `/api`), `expose`, `surface`. Ejectable via `mvn metaobjects:eject -Dnames=security-tests -Dport=kotlin`.

**Ejecting hands over the emitters a generator writes through.** `entity` takes `KotlinEnumEmitter` with it, `output-parser` takes `KotlinExtractSchemaEmitter`, and `output-prompt` takes `KotlinOutputFormatSpecEmitter` and `KotlinExtractSchemaEmitter`, into the same package, with the imports the copies have of one another pointed at the copies. `Fr019SharedEnum` stays in the package: it writes nothing and the type mapper takes its `ProvidedEnumConfig` as an argument. See [Own your codegen → emitters](../features/own-your-codegen.md#ejecting-a-generator-hands-over-the-emitters-it-writes-through-java-and-kotlin).

**Nothing else to hand over.** Unlike the Java `routes`/`dto`/`repository` output, no Kotlin generator's output imports helper runtime. The generated controller declares its filter parser, constraint mapping and patch handling inline, per file, and the rest imports only core: render and extract, the loader, and `metadata-ktx`. So an ejected Kotlin generator's output depends on nothing you do not own beyond the core. `EjectRuntimeRoundTripTest` in the Maven plugin checks this against every Kotlin generator's real output. `com.metaobjects.generator.kotlin.runtime.M2mJoinResolver` is a helper you may call from hand-written traversal code. No generated file imports it, so eject does not copy it; copy it yourself if you use it and want to own it.

### Consuming a shared model (`dependencies`)

Kotlin loads through the Java loader and the same Maven plugin, so a `dependencies` entry in
`.metaobjects/config.json` works exactly as described in the [Java port
doc](java.md#consuming-a-shared-model-dependencies): the committed snapshot loads first, your own
entities can extend and reference it, and no Kotlin generator emits a file for an imported
object (a `codegen-kotlin` test pins that) unless `scope.include` names its package or your own
code reaches it as a value object, which is generated alongside your code (see
[Reached dependency value objects](../features/metadata-dependencies.md#whats-excluded-by-default-and-how-to-opt-a-package-back-in)).

### Publishing a shared model (`shared-model`)

`com.metaobjects.generator.kotlin.KotlinSharedModelGenerator` writes the same artifact and
manifest as the [Java generator](java.md#publishing-a-shared-model), under the same args
(`outputDir`, `name`, `include`, `files`, optional `exclude` and `version`, which defaults to
the module's `<version>`). Both call the one engine in `metaobjects-metadata`, so the bytes match
the shared corpus (`fixtures/shared-model-conformance/`), and a `codegen-kotlin` test pins that
by running a corpus case through this class. `mvn metaobjects:eject -Dnames=shared-model -Dport=kotlin`
copies `KotlinSharedModelGenerator.kt` into a `codegen/` module under your package.

### Declarative template-codegen (`TemplateScopeGenerator`)

The 26 generators above are not the ceiling. When you need a shape
none of them emits, Kotlin has **both** authoring paths — and which to reach for is a
real decision (tradeoff table: [`codegen-concepts.md` §3](../features/codegen-concepts.md)).

**Programmatic** means implementing `com.metaobjects.generator.Generator` in your own
project and naming the class in `<classname>`; the plugin loads it from the project
classloader, so your generator wires exactly like a built-in one.

**Declarative** means a Mustache template and no generator code at all. Kotlin gets
this from the shared JVM engine — `TemplateScopeGenerator` is a plain `<generator>`,
wired in the same `<generators>` block as the `Kotlin*` generators above (it is
language-neutral, so there is no `KotlinWriter` involvement and no Kotlin-specific
variant):

```xml
<generator>
  <classname>com.metaobjects.generator.template.TemplateScopeGenerator</classname>
  <args>
    <templatesDir>src/main/templates</templatesDir>
    <template>service/entity-service</template>
    <scope>perEntity</scope>
    <outputPattern>{package}/{Name}Service.kt</outputPattern>
    <outputDir>${project.build.directory}/generated-sources/kotlin</outputDir>
  </args>
</generator>
```

`template`, `scope` (`perEntity` | `perPackage` | `perModel`), `outputPattern`,
`templatesDir` and `outputDir` are required; `format` defaults to `text`. The
`outputPattern` placeholders are `{name}`, `{Name}` and `{package}` (whose `::`
segments become nested directories). Abstract objects are excluded from every scope.

The walks, the data dict and the pattern grammar are gated byte-identical against the
shared `fixtures/template-codegen-conformance/` corpus, so one template emits the same
output here, in Java, in TypeScript, in C# and in Python. Full arg table and the
`@generated`-marker note: [the Java port page](java.md#declarative-template-codegen-templatescopegenerator).
The data dict itself: [`codegen-data-shapes.md`](../features/codegen-data-shapes.md).

### Custom providers (optional)

Kotlin runs on the JVM registry, so a provider is a `MetaDataTypeProvider` written in Kotlin
and is wired exactly as in Java: the plugin's `<providers><provider>FQCN</provider></providers>`
list (Kotlin generators run through `metaobjects:generate`, so `generate`, `verify`, `fmt`
and `editor` all load it), a `MetaDataTypeProvider` bean in a Spring Boot app, or the
`metadata-ktx` loader's `providers` parameter:

```kotlin
class PickerLayout(name: String) : MetaLayout("picker", name)

class AcmeVocabulary : MetaDataTypeProvider {
    override fun getProviderId() = "acme-vocabulary"
    override fun getDependencies() = arrayOf("field-types", "layout-types")
    override fun registerTypes(registry: MetaDataRegistry) {
        registry.registerType(PickerLayout::class.java) { def ->
            def.type("layout").subType("picker").inheritsFrom("layout", "base")
            def.optionalAttributeWithConstraints("displayField").ofType("string").asSingle()
        }
        registry.extendType(StringField::class.java) { def ->
            def.optionalAttributeWithConstraints("searchable").ofType("boolean").asSingle()
            def.optionalAttributeWithConstraints("valueLabels").ofType("string").asArray()
        }
    }
}

val result = loadUris("app", uris, LoaderOptions.create(false, false, true), providers = listOf(AcmeVocabulary()))
```

`META-INF/services` does not add a provider to the loader. See the Java port's
[Custom providers section](java.md#custom-providers-optional) for the plugin wiring, and
[`../features/extending-with-providers.md`](../features/extending-with-providers.md) for the cross-port contract.

### Exposed 1.x output (`exposedApi`)

Every generator above that emits Exposed code reads one shared `exposedApi` arg:

```xml
<generator>
  <classname>com.metaobjects.generator.kotlin.KotlinExposedTableGenerator</classname>
  <args>
    <outputDir>${project.build.directory}/generated-sources/kotlin</outputDir>
    <exposedApi>1</exposedApi>
  </args>
</generator>
```

- **`0`** (default, unset) — Exposed 0.x (`org.jetbrains.exposed.sql.*`). Byte-identical to
  every release before this arg existed; omit it and nothing changes.
- **`1`** — Exposed 1.x (`org.jetbrains.exposed.v1.*`). Set it on every generator you wire
  that touches Exposed — `KotlinExposedTableGenerator`, `KotlinRepositoryGenerator`,
  `KotlinRelationsGenerator`, `KotlinSpringControllerGenerator`, `KotlinStoredProcGenerator`,
  `KotlinSpringConfigGenerator`, `KotlinValidatorGenerator` — a run that sets it on some but
  not others emits a mix of `org.jetbrains.exposed.sql.*` and `.v1.*` imports that cannot
  compile together.

### Optional repository methods

`KotlinRepositoryGenerator` always writes `rowTo<Entity>`, `findById`, `insert`, `update`, `patch` and
`delete` (and `insertPreserving` when a field is `@autoSet`). Four args add to that, each off by default:

```xml
<generator>
  <classname>com.metaobjects.generator.kotlin.KotlinRepositoryGenerator</classname>
  <args>
    <outputDir>${project.build.directory}/generated-sources/kotlin</outputDir>
    <emitIndexFinders>true</emitIndexFinders>
    <emitFindAll>true</emitFindAll>
    <emitColumnWriter>true</emitColumnWriter>
    <emitTransactionHook>true</emitTransactionHook>
  </args>
</generator>
```

| Arg | Adds |
|---|---|
| `emitIndexFinders` | `findBy<Field>[And<Field>…]` for each `identity.secondary`, `identity.reference` and `index.lookup`. A secondary identity answers `<Entity>?`; one with `@where`, a reference and a lookup answer `List<Entity>`. An `@expr` index and a key on an array or open JSON field get none. |
| `emitFindAll` | `findAll(): List<Entity>`. It has no limit, so use it for small tables. |
| `emitColumnWriter` | `writeColumns(stmt, dto)`, public and open: every caller-supplied column, for your own `insert`, `batchInsert` or `upsert`. The primary key and `@autoSet` columns are not in it. The generated inserts write through it. |
| `emitTransactionHook` | `protected open fun <T> inTransaction(block: () -> T): T`, which every method runs in. Override it to set a session variable or choose a database. |

### A builder on projections (`emitProjectionBuilder`)

Entity and value-object data classes have a nested `Builder` and a `builder()`, for Java callers. A
projection has none, since you usually read one rather than build one. Set
`<emitProjectionBuilder>true</emitProjectionBuilder>` on `KotlinEntityGenerator` to add them. An
`object.report` row never has one.

### Queries the generated code runs

On PostgreSQL and SQLite (3.35+) — and on MariaDB (10.5+) when generating for Exposed 1.x
(`exposedApi=1`) — a create is one `INSERT … RETURNING`, which does not show a change an `AFTER INSERT` trigger makes.
Stores where Exposed cannot return the row (MySQL, H2, Oracle, SQL Server, and MariaDB under
Exposed 0.x), and a write-through entity read through a view, insert and then read the row back
by key. Many-to-many reads select the target's columns only, not the junction's. A request the
controller refuses with a 400 opens no transaction.

### `@provided` enums and value objects (`providedEnumNamespace` / `providedEnumPackages`)

A `field.enum` or concrete `object.value` declared `@provided: true` is your own Kotlin (or Java)
class: MetaObjects never generates it, and every generated reference points at the package you
configure. Every Kotlin generator that types an enum or value object reads the same two args:
`KotlinEntityGenerator`, `KotlinExposedTableGenerator`, `KotlinSpringControllerGenerator`,
`KotlinRelationsGenerator`, `KotlinRepositoryGenerator`, `KotlinRenderHelperGenerator`,
`KotlinOutputParserGenerator`, `KotlinExtractorGenerator`, `KotlinServiceGenerator`,
`KotlinServiceRoutesGenerator`, and `KotlinApiDocsGenerator`. Set them once, in the plugin's
`<globals>`, so no generator can be left out:

```xml
<configuration>
  <globals>
    <!-- One package for every @provided enum or value object ... -->
    <providedEnumNamespace>com.acme.domain</providedEnumNamespace>
    <!-- ... or one per metadata package: <metaPackage>=<namespace>, separated by ';'. -->
    <providedEnumPackages>acme::shop=com.acme.shop.enums;acme::common=com.acme.money</providedEnumPackages>
  </globals>
</configuration>
```

`providedEnumPackages` is consulted first and `providedEnumNamespace` is the fallback. A model
with a `@provided` enum or value object and neither arg fails at generate time, in whichever
generator reaches it first, with an error naming the type, its declaring metadata package, and
both args. For enums, it applies to a field that reaches the provided enum through another field
as well as one that extends it directly; for value objects, `@provided` is read own-only so a
subclass value object materializes unless it also sets `@provided: true`.

**What your Kotlin value-object class must provide.** Export a `public` `data class` or `class` in
the configured package under the declared short name that is Jackson-serializable/deserializable
for the declared field names and exposes each declared field as a public property/getter. The
validator reads the safe property name first (`class_` for `class`, as generated data classes name
it) and falls back to the declared name, so either works. The stock
generators name an outside class by its configured package and declared short name, so a nested
Java class (`Outer.Inner`) cannot be named; use a top-level class or your own generator. No
Jakarta Validation annotations and no MetaObjects imports are required: model validation still
runs through generated Jakarta `@Constraint` validators on consuming data classes and service
routes. See [Field types — Externally provided value objects](../features/field-types.md#externally-provided-value-objects-provided)
for the cross-language guide.

A generator you ejected before 1.1.0 keeps compiling: the helper signatures it calls remain as
deprecated forms. Those forms take no config, so they name a `@provided` enum by the class in
its declaration's own package, as they did before, and never fail. Re-eject the generator to
read the two args (the 1.1.0 CHANGELOG has the command).

**Why 1.x.** Exposed 0.x shares one `IdentifierManagerApi` per `Database` across all
threads, and its identifier caches are plain `LinkedHashMap`s mutated on every query —
under concurrent load they corrupt (`ClassCastException`, or a thread spinning forever
inside `HashMap`). Upstream fixed this only in **Exposed 1.3.0** (JetBrains/Exposed
PR #2783). 0.x output can never reach that fix; `exposedApi=1` is the migration path.

**The floor this implies**, per the [official 1.0 migration
guide](https://www.jetbrains.com/help/exposed/migration-guide-1-0-0.html) and Exposed
1.3.1's own published POM (checked directly — its `kotlin-stdlib` dependency is
**2.3.20**): your project's own Kotlin compiler must be **>= 2.2** to read Exposed 1.3.x's
metadata; `exposed-spring-boot-starter` 1.3.0 is built against **Spring 6.2 / Boot 3.5**.
`codegen-kotlin` itself stays on Kotlin 2.0.21 — it only emits text (see this file's
production vs. helper note at the top of the repo's `CLAUDE.md`) — so this floor applies to
the CONSUMER project wiring `exposedApi=1`, never to the generator module.

**One silent trap the migration guide calls out by name:** `Table.uuid()` binds
`kotlin.uuid.Uuid` under 1.x, not `java.util.UUID` — it still compiles, it just changes the
Kotlin type. Every `field.uuid` column emits `javaUUID(col)` under `exposedApi=1`, never
bare `uuid(col)`, so the entity's `java.util.UUID` property and its Exposed column always
agree. The `field.string @dbColumnType=uuid` escape hatch is a SEPARATE case — ADR-0037:
the hatch is physical-only, so the entity's property stays `String` (not `UUID`) on either
`exposedApi` — and emits the package-shared `uuidString(col)` extension (a `Column<String>`
persisted through the native Postgres `uuid` type, delegating every JDBC/DDL concern to
Exposed's own `UUIDColumnType`), never a native `uuid(col)`/`javaUUID(col)` `Column<UUID>`,
so the entity's `String` property and its Exposed column always agree too.

**Proof, not aspiration.** `server/java/codegen-kotlin-exposed1x-check` (excluded from the
default reactor — not purely docker, unlike `integration-tests-kotlin`: its two compile-only
tests need no docker at all, but the whole module needs a newer Kotlin compiler than the
reactor's 2.0.21; its round-trip test additionally needs docker. Run via
`mvn -f server/java/codegen-kotlin-exposed1x-check/pom.xml test` or
`scripts/integration-test.sh kotlin`) proves THREE things, each a separate test:

1. **Model + persistence tier compiles.** The same generator selection
   `CodegenCompileConformanceTest` uses for 0.x (Entity, ExposedTable, Names, Relations,
   FilterAllowlist, Validator) compiles the full shared fitness corpus under `exposedApi=1`
   against the real Exposed 1.3.x jars.
2. **Controller tier compiles.** Adding `KotlinSpringControllerGenerator` to that same
   selection compiles every entity's generated `<Entity>Controller.kt` — TPH, M:N, view
   projections, and every `emitPerFieldDispatchArm` operator arm across every scalar
   subtype — against real Spring 6.2 (`spring-webmvc`) + jakarta.servlet + Jackson on the
   module's test classpath (real dependencies, not stubs), over every entity, including the
   int-backed enum array (see [Enum arrays](#enum-arrays) below). The
   per-field dispatch gate is derived from the SAME single source of truth the generated
   `<Entity>FilterAllowlist` reads (`com.metaobjects.query.FilterOps`), so the controller
   can never emit an operator the allowlist itself would refuse to admit — this is also
   why a filterable `field.inet` column no longer gets ordering operators
   `java.net.InetAddress` cannot satisfy (it is not `Comparable`; `FilterOps`'s `inet` band
   has no ordering ops to begin with). The `field.string @dbColumnType=uuid` escape hatch
   (ADR-0037: physical-only, so the property stays `String`) binds a `Column<String>`
   table-side (`uuidString(...)`, persisted through the native Postgres `uuid` type) that
   agrees with the controller's `String` assumption, rather than the native `Column<UUID>`
   `uuid(...)`/`javaUUID(...)` emits for a genuine `field.uuid`. The `exposedApi=0` sibling
   of this same controller-tier compile pass — over the identical full fitness corpus,
   with the SAME one exclusion — lives in `integration-tests-kotlin` (it already has
   Exposed 0.x + Spring on its classpath), closing the gap `CodegenCompileConformanceTest`
   deliberately leaves open for 0.x (that module has no Spring dependency at all).
3. **Round-trip.** The hand-rolled `Meta*ColumnType` support classes
   (`MetaInstantWithTimeZoneColumnType`, `MetaUriColumnType`, `MetaInetColumnType`,
   `MetaUuidStringColumnType`) round-trip through a real Postgres — the generated
   `readObject(rs: RowApi, …)` signature 1.x requires, not just a compile check.

## Generate

Run `mvn compile` (runs codegen in `generate-sources`, then compiles it):

```bash
mvn compile
```

Or run the codegen goal alone, then check for drift (exits `1`, naming the files, when generated code is stale against the model):

```bash
mvn metaobjects:generate
mvn metaobjects:verify
```

`-Dmeta.entities=Program,Week` regenerates only those objects' files, and each generator's
`<filters>` narrow what it writes; `-Dmeta.loaderTimeoutMs` raises the loader's 30-second
initialization timeout for a large model. Both are the Maven plugin's, shared with Java: see
[Select objects](java.md#generate) on the Java page for what narrows, what stays whole-model,
and the refusals.

Schema migrations run in your own migration tool (Exposed's migration support, Flyway):
the Node command `meta schema` prints the schema the metadata expects to hand it. `meta migrate` is the
reference migration helper, one option — see the
[Migrations section](../features/migrations-and-drift.md#kotlin) for its commands.

### The Kotlin parser is fetched on first use

`metaobjects:generate` and `metaobjects:verify` refuse generated Kotlin that does not parse
(`ERR_GEN_SYNTAX`). The parser is the Kotlin compiler, about 61 MB with what it needs, so the
plugin does not ship it: the first time a goal has a `.kt` file to check, Maven downloads
`org.jetbrains.kotlin:kotlin-compiler-embeddable:1.9.24` into your local repository. It uses the
project's plugin repositories and your `settings.xml` (mirrors, proxies, credentials). Later runs
use the local copy. This version is only the parser; it does not change the Kotlin version your
project compiles with.

A build that runs offline (`mvn -o`) needs the parser in the local repository first, and
`mvn dependency:go-offline` does not fetch it. Without it the goal fails and names the artifact.
Fetch it while online:

```bash
mvn dependency:get -Dartifact=org.jetbrains.kotlin:kotlin-compiler-embeddable:1.9.24
```

## Use

For the `Author` example (see [entities.md](../features/entities.md)), the codegen
emits:

```kotlin
// generated/acme/blog/Author.kt  (jakarta.validation imports elided)
/**
 * GENERATED — Change the model and run mvn metaobjects:generate. A hand edit here is not merged, and mvn metaobjects:verify fails on it.
 */
public data class Author(
    public val id: Long? = null,        // field.long PK → nullable, auto-assigned on insert
    @field:NotNull
    @field:Size(min = 1, max = 200)
    public val name: String,            // @required + @maxLength: 200
    @field:Size(max = 2000)
    public val bio: String? = null,     // optional + @maxLength: 2000
)

// generated/acme/blog/AuthorTable.kt
object AuthorTable : Table("authors") {
    val id   = long("id").autoIncrement()
    val name = varchar("name", 200)
    val bio  = varchar("bio", 2000).nullable()
    override val primaryKey = PrimaryKey(id)
}
```

An increment key that declares `@sequenceStart` or `@sequenceName` gets a named Exposed sequence,
so a table Exposed creates begins at the declared start (on both the Exposed 0.x and 1.x lines):

```kotlin
val id = long("id").autoIncrement(Sequence("Ticket_Id_seq", startWith = 1000000000L))
```

With neither declared the column stays a bare `autoIncrement()`. Generated Exposed code has no
migration path, so a start changed on an existing database is `meta migrate`'s job, which moves
the counter forward only. Output paths and REST collection names follow the Java rules
([java.md, "Output paths and REST collection names"](java.md#output-paths-and-rest-collection-names)).

…and the Spring wiring is also generated, so consumer Kotlin code is purely
business logic:

```kotlin
// Your AuthorService.kt — handwritten
package com.yourapp

import acme.blog.Author
import acme.blog.AuthorTable
import org.jetbrains.exposed.sql.Database
import org.jetbrains.exposed.sql.SchemaUtils
import org.jetbrains.exposed.sql.insert
import org.jetbrains.exposed.sql.selectAll
import org.jetbrains.exposed.sql.transactions.transaction
import org.springframework.stereotype.Service

@Service
class AuthorService(private val db: Database) {
    fun list(): List<Author> = transaction(db) {
        AuthorTable.selectAll().map {
            Author(
                id = it[AuthorTable.id],
                name = it[AuthorTable.name],
                bio = it[AuthorTable.bio],
            )
        }
    }

    fun create(name: String, bio: String? = null): Long = transaction(db) {
        AuthorTable.insert {
            it[AuthorTable.name] = name
            it[AuthorTable.bio] = bio
        } get AuthorTable.id
    }
}

fun main() {
    val db = Database.connect("jdbc:sqlite:blog.db", driver = "org.sqlite.JDBC")
    transaction(db) { SchemaUtils.create(AuthorTable) }
    val svc = AuthorService(db)
    svc.create("Ada Lovelace", "First programmer")
    println(svc.list())
}
```

Add `org.xerial:sqlite-jdbc` (or your PostgreSQL/MySQL JDBC driver) to `pom.xml` for the database connection above. See [Quick start](#quick-start) for serving the generated guarded `AuthorController` over HTTP.

### Declared operations — `service` and `service-routes`

A declared operation (`operation.command` or `operation.query` under an `api.operational`,
ADR-0066) is mounted by these two generators, as in the Java port. The generated code holds the
order of the checks and you hold the bodies:

1. The route reads the input: the query string of a GET or DELETE, else the JSON body. A keyed
   operation's key comes from its path and replaces the input member that borrows it.
2. An undeclared key answers `400 {"error": "unknown_fields"}`; a failed constraint, or a
   required member missing, answers `400 {"error": "validation", "issues": [...]}` with every
   issue listed.
3. The service asks your `<Stem>Policy` (`allows(PermissionRequest)`) unless the operation is
   `@public`; a refusal answers `401 {"error": "unauthenticated"}` when no actor is present and
   `403 {"error": "forbidden"}` when an actor is present (ADR-0066 Amendment 1).
4. Your body runs. `ctx.refuse(code)` answers one of the operation's `@errors` as 409;
   `ctx.notFound()` answers 404. A command with no `@outputRef` answers 204.

```kotlin
val service = NotesService(bodies, policy)
val routes = NotesServiceRoutes(service, { request -> actorFrom(request) }, objectMapper, validator)
```

Register the routes object as a bean with Spring's `ObjectMapper` and `Validator`.

### Guarded CRUD routes (`api.guard: required`)

`mvn metaobjects:init` writes `"api": { "guard": "required" }` into `.metaobjects/config.json`.
Under `api.guard: required` (ADR-0066 Amendment 1):

- Every generated `<Entity>Controller<A>` (entities, M:N traversals, read-only projections,
  view-backed reports, and TPH bases/subtypes) injects the package's `<Stem>Policy<A>` (emitted by
  `KotlinServiceGenerator`, together with `MetaOperations.kt`, even when the package declares no
  operations) and `Actors<A>` (emitted per package by `KotlinSpringControllerGenerator` and
  `KotlinServiceRoutesGenerator`). The Spring context fails to start until both beans are
  registered.
- Every derived CRUD route asks `<Stem>Policy` before opening an Exposed transaction, passing
  `<package>.<Entity>.<verb>` and the resolved actor (no row): `PUT` asks `update`, M:N traversal
  asks the target's `list`, projections/reports ask under their own names (write verbs stay
  `405 method_not_allowed` before any permission check), and TPH subtypes ask under their own
  concrete names. Refusal answers `401 {"error": "unauthenticated"}` with no actor and
  `403 {"error": "forbidden"}` with an actor.
- `mvn metaobjects:generate` requires `KotlinServiceGenerator` (`service`) alongside
  `KotlinSpringControllerGenerator` (`routes`) when `api.guard: required`.
- Projects omitting `api.guard` keep open routes and receive the `WARN_ROUTES_UNGUARDED` advisory
  from `mvn metaobjects:verify`; explicit `"open"` silences it. Gated by
  `fixtures/api-contract-conformance/guarded/` in the generated lane and the Exposed 0.x / 1.x
  controller compile gates.
- With `tenancy` set in `.metaobjects/config.json`, every generator that writes data access refuses to run: this port
  does not scope generated data access to a tenant yet ([tenant scoping](../features/tenancy.md#other-languages)).
- An `object.entity` with `@appendOnly: true` (inherited via `extends`, ADR-0074) keeps its read
  and create paths; its update, delete and lifecycle transitions are left out, and `PATCH`, `PUT`
  and `DELETE` answer `405 {"error": "method_not_allowed"}` ([append-only objects](../features/audit.md#append-only-objects)).
  A `.metaobjects/config.json` with an `appendOnly` key is refused with an error naming `@appendOnly`.
- With `api.rowCheck: "on"` in the same file, the same generators refuse: this port does not ask the policy about
  the loaded row yet ([row check](../features/api-contract.md#one-record-at-a-time-apirowcheck-adr-0073)).

**What is not there yet.** The JVM ports have no service layer: no row loaded under a lock, no
state check, no guarded update. So a keyed body gets the key (`ctx.key()`) and reads its own
row, the policy is asked before that read (a key that names no row answers 403 to an actor
without the permission, where TypeScript answers 404), and an operation with `@transitions`, or
a command answering its target's row, is refused at generation with the follow-up named. When
the service layer lands it sits under `<Stem>Service`: the `<Stem>Bodies` and `<Stem>Policy`
signatures stay, and `BodyContext` and `PermissionRequest` gain the loaded row. Gated by the
api-contract `operations/` sub-corpus in the generated lane.

### Call timers: the `timers` block

Off by default. Adding `"timers": { "generate": true }` to `.metaobjects/config.json` emits call
timers into generated Kotlin Spring controllers (`KotlinSpringControllerGenerator`), declared-operation
services (`KotlinServiceGenerator`), and persistence repositories (`KotlinRepositoryGenerator`).
Absent or `false` leaves generated code byte-identical. Nothing about timers is metadata.

```json
{
  "timers": { "generate": true }
}
```

Kotlin reuses the JVM timers in `com.metaobjects.timers` (`metaobjects-metadata`, zero new
dependencies, no background thread). Each `(name, kind)` pair keeps one fixed-size, thread-safe
record — calls, failures, total, fastest, slowest and 100 logarithmic buckets for `p50Ms`,
`p95Ms` and `p99Ms` — capped at 10,000 distinct names per process with a single overflow row
(`__other__` / `overflow`) for any beyond the cap. A call that passes through multiple
instrumented layers (for example a generated Spring controller calling a generated repository or
`ObjectManagerDB`) is timed once at the outermost layer. A failing or throwing call is counted and
its exception passes through unchanged (refusals with a status under 500 are counted as calls, not
failures); timer internals never cause a call to fail. Reading via `CallTimers.snapshot()` never
resets counters.

Hand-written Kotlin can time any step in one line with `CallTimers.timed`, whether
`timers.generate` is on or off:

```kotlin
import com.metaobjects.timers.CallTimers

val quote = CallTimers.timed("acme::shipping::Shipment", "priceCheck") { priceOrder(order) }
```

Pass the full model name (`package::Entity`) so the row matches generated rows.

### Reading timings: the `timers` library

Add `"libraries": ["timers"]` in `.metaobjects/config.json` (or declare `timers` under
`<loader><libraries>` in `pom.xml`) to add the `metaobjects::timers`
read surface (`TimerQuestion`, `TimerRow`, and `GET /timers` on `api.operational` `Timers` with
permission `timers.read`). It declares no tables and no new metadata words, and is independent of
`"timers": { "generate": true }` — it works with hand-written `CallTimers.timed(...)` calls alone.

A Kotlin Spring Web MVC application mounts the Java answering route `TimersRoute.route(...)`
(`com.metaobjects.spring` in `metaobjects-core-spring`), passing the **name** of the environment
variable that holds a declared secret of the project:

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

When the environment variable named by `keyEnv` is unset or empty, `TimersRoute.route(...)` returns
an empty router so the address does not exist. When it is set, callers send
`Authorization: Bearer <key>`; a missing or wrong key is compared in constant time inside the route
predicate and falls through to Spring's own 404 handler (identical to any unknown address), and no
key is ever logged. `TimersEndpoint` (`com.metaobjects.timers` in `metaobjects-metadata`) exposes
the framework-neutral guard, query parser, non-resetting query, and compact text / JSON formatters
for custom transports.

Five optional query filters narrow the answer — `includeZero` (default `false`), `slowerThanMs`
(95th percentile strictly above the threshold), `minCalls`, `changedSince` (ISO-8601 timestamp or
UTC `HH:MM`), and `top` (default `50`, ordered by share of total time descending). An unknown
filter or invalid value answers `400` (`invalid_filter_field` / `invalid_filter_value`). Reading
never resets counters. Compact text (`text/plain; charset=utf-8`) is the default; send
`Accept: application/json` for a `TimerRow[]` JSON array, or
`Accept: application/vnd.metaobjects.timers+json` for `{ "startedAt", "copyId", "rows": [...] }`
(UTC process start to the second, process copy id, and the same rows).

### Reports

For a concrete `object.report` that declares a read-only `source.rdb` of `@kind: view`, four
generators write one file each. `KotlinExposedTableGenerator` writes a read-only Exposed table
object, `<Report>Table`, bound to that view, with one column per derived field (dimensions,
then measures). `KotlinEntityGenerator` writes `<Report>`, an immutable data class with one
property per derived field and no validation annotations. `KotlinFilterAllowlistGenerator`
writes `<Report>FilterAllowlist`, and `KotlinSpringControllerGenerator` writes
`<Report>Controller`: one `@GetMapping` list handler, a `@PostMapping` answering 405, and no
`/{id}` mapping. Every derived field with filter operators is filterable and sortable. A fifth,
the opt-in `KotlinNamesGenerator`, writes `<Report>Names` when you wire it: the view name and
one constant per derived column (see [`<Entity>Names`](#entitynames--the-names-as-constants)).
Nothing is written by any other generator. A report with no view source generates only its
`<Report>Names` (its names, and no view or column); an abstract one generates nothing. See [reporting](../features/reporting.md) for the vocabulary, the columns a
report gets and the REST contract. An excerpt of the table, under the default snake_case
column naming:

```kotlin
object ProgramMinutesTable : Table("v_program_minutes") {
    val program = long("program")
    val weeks = long("weeks")
    val totalMinutes = long("total_minutes").nullable()
    val avgMinutes = decimal("avg_minutes", 38, 18).nullable()
    // … one column per derived field
}
```

- A report has no identity, so the object has no `primaryKey`. List it and count it; there is
  no by-id read and no write.
- A column is nullable exactly when the derived field can be null: a `sum`, `avg`, `min`, `max`
  or ratio, a dimension over an optional field, and a dimension reached through `@via` when a
  hop can leave a row without a match. Three cases are never null: a measure that declares
  `@default`; a dimension reached through `@via` whose `@of` field is required and whose every
  hop is an enforced belongs-to reference over a required foreign key (the join always finds a
  match, so the view's `LEFT OUTER` join never nulls the column); and
  in a `@spine` report a dimension over a `@required` or primary-key column of the spine
  entity. Each gets a column with no `.nullable()` and a property with no `?` and no `= null`.
  The rule is the report's, not Kotlin's: see
  [reporting](../features/reporting.md#a-reports-fields-are-derived-not-declared).
- A derived decimal with no declared precision (an `avg`, a ratio, a `sum` of a decimal) is
  read as `decimal(name, 38, 18)`. Exposed rounds a decimal to the column's scale when it reads
  it, so the value is exact to 18 places. The object maps a view, so those numbers never reach
  DDL.
- An enum dimension is typed by the enum class of the entity it reads (`ProgramStatus` for a
  dimension over `Program.status`), so it compares against the same constants as the entity's
  own column. No per-report enum is generated.
- The table binds the view and its columns by string literal even when `useNames` is on;
  `<Report>Names` is for your own SQL over the view.
- `gen` fails, naming the report and the dimension or measure, when a derived field is named
  after a Kotlin hard keyword or when two derived fields land on one column property (see
  below for the `Column` suffix). Rename the item.
- `gen` also fails, naming the report and the dimension or measure, when a derived field reads a
  `field.object` (a dimension over an embedded value object, say). A report over a
  `field.object` is not supported; group by a scalar field.
- An abstract report generates nothing, view or not.

A column property whose name is a member of Exposed's `Table` gets a `Column` suffix
(`source` becomes `sourceColumn`); the physical column name does not change. The reserved set
follows the output mode: `options` and `storageParameters` are `Table` members only in Exposed
1.x, so they are suffixed only with `exposedApi=1`.

### Report export

`GET <apiPrefix>/<segment>?format=csv|json|xml` downloads a served report's rows (the contract is
[api-contract](../features/api-contract.md#report-export), the how-to
[reporting](../features/reporting.md#exporting-a-report)). Wire `KotlinReportExportGenerator`
(`report-export`) to turn it on. The Maven plugin hands the whole configured generator list to
`KotlinSpringControllerGenerator` (`com.metaobjects.generator.RunAware`), which mounts the `format`
branch in each report `<Report>Controller` when that list holds a `report-export` generator
(`EmitsReportExport`, so an ejected copy counts too). The branch reads its cap from
`<Report>Export.MAX_ROWS`, so the cap is set once, as `maxRows` on `report-export`. Without it the
controllers are byte-identical to today and `?format=` is ignored like any unknown parameter.

### `api.pagination` and `api.unknownFields`

`KotlinSpringControllerGenerator` reads the project's `api` block from the loaded root
(`loader.root.apiSettings`, the same `.metaobjects/config.json` reader as `naming` and `wire`).
What each setting answers, and the default with no block, are in
[api-contract](../features/api-contract.md) ([page size](../features/api-contract.md#sort--pagination), [unknown fields](../features/api-contract.md#unknown-request-fields-apiunknownfields)).
Kotlin-specific: under `reject` (the default) create, PUT and PATCH read the raw `JsonNode` body
and check its keys before binding (for a TPH base, against the union of the base's and every
subtype's fields). The check is generated into a per-package `MetaUnknownBodyKeys.kt` (no
MetaObjects import; it ships with the `routes` eject). Because the create handler binds the raw
body, the controller now always takes the `ObjectMapper`. `drop` emits no helper.

### Which fields a list sorts on

By default a generated list accepts `?sort=` on every scalar field that is not a credential, marked
or not. To limit sorting to the fields the metadata marks sortable (`@sortable: true`, or
`@filterable: true` with no `@sortable`), set `listSort` to `declared` on
`KotlinSpringControllerGenerator` in `pom.xml`:

```xml
<generator>
  <classname>com.metaobjects.generator.kotlin.KotlinSpringControllerGenerator</classname>
  <args>
    <outputDir>${project.build.directory}/generated-sources/kotlin</outputDir>
    <listSort>declared</listSort>
  </args>
</generator>
```

Any other field then answers `400 {"error": "invalid_sort"}`. This narrows entities, projections
and single-table hierarchies; a view-backed `object.report` continues to sort on every derived
field that has filter operators. See
[keeping-lists-small.md](../features/keeping-lists-small.md#limit-sorting-to-marked-fields).

The Kotlin controllers import nothing from MetaObjects, so the request side (format parsing, the three
400 envelopes, the `Content-Disposition` and `Content-Type` values) is generated into the shared
`ReportExportWriter` and reached through `<Report>Export`; there is no runtime class to copy. Writers
use Jackson (already present) and the JDK's StAX, so nothing new is on the classpath. With `?format`
set the export cap (`maxRows`, default 100,000) governs and `report_too_large` never answers; without
it `reportMaxRows` (default 10,000) is untouched. The handler reads `maxRows + 1` rows and answers
`export_too_large` before writing a byte. With the branch mounted, every answer of the list route
carries an explicit `application/json`, so `Accept` is never consulted, and `withCount` is read as text:
`1` or `true` with `csv` or `xml` is `export_with_count`, and `format=json&withCount=1` is the list
route's `{ rows, total }` envelope. CSV and XML are written as `ByteArray`, for which every Spring MVC setup has a converter.

`xmlNulls` defaults to `empty`: a null field is an empty element, which is what Jackson's XML mapper
writes for a null, the JVM standard (ADR-0019 Amendment 2, the same default as the Java port). `nil`
writes `xsi:nil="true"` and declares `xmlns:xsi` on the root. A decimal cell is written as the `wire`
setting writes the list route: under `decimals: string` its canonical plain string (`12.5`), under the
default `native` what Jackson writes for a `BigDecimal` (`12.50`). A time or a zone-less timestamp keeps
its seconds (`10:00:00`), as Jackson's JSR-310 serializers write it, and an array or map dimension is
its compact JSON text. The JSON export is the list route's body through the application's
`ObjectMapper`. `csvBom` flips the generated constant `EXPORT_CSV_BOM`.

### Decimals and null members on the wire

What the generated data classes write is the project setting `wire` in `.metaobjects/config.json`
([api-contract.md, "The wire setting"](../features/api-contract.md#the-wire-setting)). With no
setting, the host's Jackson `ObjectMapper` decides: a decimal is a JSON number as Jackson writes
a `BigDecimal` (`12.50`, and `1E-7` under Spring Boot's defaults), and a value object's null
member is `null` with its key present. `"wire": { "decimals": "string" }` writes the canonical
string of ADR-0019 Amendment 1 (`"12.5"`, zero `"0"`) through `@get:JsonSerialize`, and
`"nullMembers": "omit"` puts `@JsonInclude(NON_NULL)` on each value-object data class. `emit`
writes what `native` writes. A top-level null field is always `null`.

Input is the same in every mode. It may be a string or a number, is read exactly, and is
`400 validation` when it has more fraction digits than `@scale` or more integer digits than
`@precision - @scale` (no `@scale` beside `@precision` means 0). A filter operand compares
exactly; a bad one is `400 invalid_filter_value`. On SQLite a decimal is read at 15 significant
digits. Every port runs the shared vectors in `fixtures/decimal-wire/`.

Generated Kotlin imports nothing from MetaObjects, so codegen writes `MetaDecimalWire.kt` into
each package that has a decimal: the strict reader, the declared-digit check, the `400
validation` envelope for an unreadable body and, under `"decimals": "string"`, the canonical
writer. The Exposed tables of a package
that has a decimal or uuid column also get `MetaPortableColumnTypes.kt`, which binds them on
SQLite and MySQL as well as Postgres; the exposed-table generator writes it. Ejecting `entity`,
`routes` or `exposed-table` copies `KotlinDecimalWireEmitter.kt` with the generator. `mvn metaobjects:verify` names the `wire`
block that reproduces committed output generated under another setting.

### `<Entity>Names` — the names, as constants

`names` (`KotlinNamesGenerator`) is **not** wired above — it is opt-in, like
every Kotlin generator (there is no default suite on the JVM; `<generators>`
in the pom is the complete list, per generator). Add it explicitly:

```xml
<generator>
  <classname>com.metaobjects.generator.kotlin.KotlinNamesGenerator</classname>
  <args><outputDir>${project.build.directory}/generated-sources/kotlin</outputDir></args>
</generator>
```

It emits one `<Entity>Names.kt` per object. This is the file for an object a table holds:

```kotlin
// generated/acme/blog/AuthorNames.kt (package line elided)
object AuthorNames {
    const val TYPE: String = "object"
    const val SUB_TYPE: String = "entity"
    /** Short name: unique inside its package; what the object manager takes. */
    const val NAME: String = "Author"
    /** Full name: package and name, unique in the whole model; what timers, logs and loader lookups take. */
    const val FULL_NAME: String = "acme::blog::Author"

    const val SOURCE_PRIMARY_TYPE: String = "source"
    const val SOURCE_PRIMARY_SUB_TYPE: String = "rdb"
    const val SOURCE_PRIMARY_KIND: String = "table"
    const val SOURCE_PRIMARY_TABLE: String = "authors"

    const val NAME_FIELD: String = "name"
    const val NAME_COLUMN: String = "name"

    const val IDENTITY_PK_TYPE: String = "identity"
    const val IDENTITY_PK_SUB_TYPE: String = "primary"
    const val IDENTITY_PK_NAME: String = "pk"

    val COLUMNS_BY_FIELD: Map<String, String> = mapOf(
        "name" to NAME_COLUMN,
    )
}
```

**An object with no table has names too.** A value object, and a projection or report with no
source, gets `TYPE`, `SUB_TYPE`, `NAME`, `FULL_NAME` and one `<FIELD>_FIELD` per field, and nothing
about a table or a column. An abstract object gets a file only when it has its own table or a stored object extends it.
A new file never takes a name another object's file already has: that object is skipped with
a warning naming it.
Upgrading to 1.4.1 adds files: a project that already lists the generator gets one for each
value object, and for each projection and report with no source, on its next `gen`. An ejected copy from before 1.4.1
writes none until you eject it again.

**The object MIRRORS THE METADATA TREE.** Every node carries its own `TYPE`,
`SUB_TYPE` and `NAME`, so `AuthorNames.NAME` is the OBJECT's name (`"Author"`)
and a physical name sits under the member that says what it IS —
`SOURCE_<ROLE>_TABLE` / `_VIEW` / `_MATERIALIZED_VIEW` / `_PROC` / `_FUNCTION`,
from the metamodel's own `@kind`-to-alias map. `<ROLE>` is `PRIMARY` or
`REPLICA`, so a write-through entity — one table, one replica view, two physical
names — has a member for each instead of one member between them.

An `identity.secondary` or `index.lookup` also carries `IDENTITY_<NAME>_INDEX` /
`INDEX_<NAME>_INDEX`, the database index name that the generated
`init { uniqueIndex(…) }` / `init { index(…) }` block references (on Postgres a
name over 63 bytes is spelled in the table as the first 63 bytes, the name the
database stores, while the constant keeps the declared name);
`identity.primary` deliberately carries none, because migrate names a primary
key by a dialect-conditional formula this artifact must not restate.

There is no `READ_ONLY`. It was never metadata — it is a derivation over
`@kind` — so ask `SOURCE_<ROLE>_KIND`.

**Prefer a typed handle where one exists.** If the ORM gives you a
type-checked object for the same thing, use that. Replacing it with a string
constant trades an error the compiler catches for one the database raises at
runtime. These constants are for the places with no typed handle: raw SQL, a
migration script, a log line, an external system's column mapping.

Here, that handle is the Exposed `Column` object on the generated `Table` —
`AuthorTable.name`, not `AuthorNames.NAME_COLUMN`, is what a query should
bind against; Exposed's DSL is already type-checked column-by-column. Reach
for the constant instead in raw SQL, a Flyway migration, a log line, or an
external system's column mapping — the places `AuthorTable` gives you nothing
to hold onto.

`KotlinExposedTableGenerator` **reads** these constants instead of independently
re-deriving the same table/column names whenever the names generator is in the same
run. You do not have to ask: the Maven plugin builds the whole `<generators>` list
before executing any of it, so adding `KotlinNamesGenerator` above is what switches
the table binding over. The `useNames` arg exists to override that decision — pin it
`false` to keep byte-identical output, or `true` for a direct programmatic call
outside the plugin, where nothing aggregates the run and it defaults `false`:

```xml
<generator>
  <classname>com.metaobjects.generator.kotlin.KotlinExposedTableGenerator</classname>
  <args>
    <outputDir>${project.build.directory}/generated-sources/kotlin</outputDir>
    <useNames>true</useNames>
  </args>
</generator>
```

With `useNames` on, `AuthorTable` reads `Table(AuthorNames.SOURCE_PRIMARY_TABLE)`,
`varchar(AuthorNames.NAME_COLUMN, 200)` and
`uniqueIndex(AuthorNames.IDENTITY_BY_NAME_INDEX, name)` rather than the literals shown
above —
useful once you have hand-written code depending on `AuthorNames` too, so the
table binding and that code share one resolution instead of two independent
ones that could drift. Both read the project's one `naming` setting
(`.metaobjects/config.json`, ADR-0058), so they always agree about a column's name.

A suite without the names generator keeps the literals, which is what makes the output
compile either way — referencing `AuthorNames` in a run that generated no such object
would not.

**It follows `extends`, so a constant you do not find in an object is in its parent's.**
Kotlin has no static inheritance — an `object` cannot extend another — so an artifact whose
object extends another re-exports the inherited constants by REFERENCE:

```kotlin
object CouponAuthNames {
    const val NAME: String = "CouponAuth"               // its OWN name, always restated
    const val COUPON_AMOUNT_COLUMN: String = "coupon_cents"

    // A TPH subtype declares no source of its own, so the SHARED table — and every
    // inherited column — is re-exported by reference and spelled once, on the base.
    const val SOURCE_PRIMARY_TABLE: String = AuthNames.SOURCE_PRIMARY_TABLE
    const val ID_COLUMN: String = AuthNames.ID_COLUMN
    // COLUMNS_BY_FIELD stays complete — inherited entries included.
}
```

An abstract base a persisted entity extends gets an object of its own carrying the columns
and keys it declares and **no `SOURCE_*` block at all** — it has no table, and must never
acquire one.

### The business-rules names — `rules-names`

`rules-names` (`KotlinRulesNamesGenerator`) is ADR-0067's layer 0 for the
[business rules](../features/business-rules.md) vocabulary. It is opt-in, like every Kotlin generator,
and writes nothing for a model that declares no lifecycle and no operation. For one that does it
writes, in the package of the node each file is about:

- `<Api>Operations.kt` per `api.operational`: `API_FULL_NAME`, and a nested object per operation
  with `NAME`, `PERMISSION` (absent when `@public`) and `Errors` (its `@errors`);
- `<Entity>Rules.kt` per entity with a lifecycle: a nested object per lifecycle field with
  `FIELD`, `INITIAL`, `TERMINAL_STATES`, the enums `States` and `Transitions`, and `Permissions`,
  one per transition that derives a command;
- `RulePermissions.kt` per package that asks a permission: `ALL`, declared and derived;
- `RuleErrorCodes.kt` per package: the codes the enforcing shell answers on its own, and
  `BUSINESS_ERRORS`, every `@errors` code the package declares.

```kotlin
if (!grants.contains(ShippingOperations.PriceCheck.PERMISSION)) { /* 403 */ }
```

The names generator (`names`) writes the names of each `system.software` beside the object names:
`<System>Jobs` holds an entry per job with a `@schedule`, and `NIGHTLY_EXPORT_FULL_NAME`, the job's
address in the model (`acme::shipping::Warehouse.nightlyExport`); `<System>Resources` holds
`DROPS_NAME`, `DROPS_KIND` (the subtype, such as `objectStore`) and `DROPS_FULL_NAME` per resource.

Rename a node, and code that used its constant stops compiling. Two names that fold into one
constant are refused, naming both. A file never takes the name of a class another object or an
earlier file has: the later one is left out with a warning.

## FR-004 — render

`metadata-ktx` wraps the Java `Renderer` in an idiomatic Kotlin builder. The payload is
the `@payloadRef` value object's own data class from `KotlinEntityGenerator` (ADR-0056),
so the builder is type-safe end-to-end.

```kotlin
import com.metaobjects.metadata.ktx.render
import com.metaobjects.render.FilesystemProvider
import java.nio.file.Path

val out = render {
    ref = "lobby/welcome"
    payload = WelcomePayload(
        displayName = "Ada",
        postCount = 12,
        posts = listOf(PostSummary("Hello")),
    )
    provider = FilesystemProvider(Path.of("./prompts"))
    format = "xml"
}
```

## FR-006 — response parsing

`KotlinOutputParserGenerator` emits a typed parser per responding `template.prompt` —
one declaring `@responseRef`. It decodes into the `@responseRef` value object's own data
class (ADR-0056) with Jackson (`jackson-module-kotlin`), the codec those data classes are
built for, and pairs the throwing entry with the stdlib's `Result<T>` convention.

ADR-0052: the shape parsed INTO is `@responseRef`, never `@payloadRef` (which types the
request the prompt renders outbound), and `template.output` gets no parser at all. The
strict tier is JSON-only — an `@responseFormat: xml` reply gets the tolerant extract and
nothing strict.

```kotlin
// generated/acme/ai/prompts/NpcResponseParser.kt
import acme.ai.NpcReply   // the @responseRef value object's own data class

object NpcResponseParser {
    private val mapper = jacksonObjectMapper().findAndRegisterModules()

    /** @throws com.fasterxml.jackson.core.JsonProcessingException on bad input. */
    fun parseNpcResponse(text: String): NpcReply =
        mapper.readValue(text, NpcReply::class.java)

    /** Result-style — does not throw. */
    fun safeParseNpcResponse(text: String): Result<NpcReply> =
        runCatching { parseNpcResponse(text) }
}
```

Consumer wiring:

```kotlin
val response: String = myLlmClient.complete(promptText)

// Throwing path — propagate to your error handler
val npc = NpcResponseParser.parseNpcResponse(response)

// Or Result-style
NpcResponseParser.safeParseNpcResponse(response)
    .onSuccess { npc -> /* use it */ }
    .onFailure { ex -> log.warn("LLM returned malformed payload", ex) }
```

**Consumer dependency.** The emitted strict parser uses Jackson with the Kotlin module:

```kotlin
dependencies {
    implementation("com.fasterxml.jackson.module:jackson-module-kotlin:2.x")
}
```

No kotlinx-serialization plugin is needed for the template tier: the value objects' data
classes carry no `@Serializable` (it was decorative — no build enabled the compiler plugin
it needs). See
[KNOWN_GAPS.md](https://github.com/metaobjectsdev/metaobjects/blob/main/server/java/codegen-kotlin/src/main/kotlin/com/metaobjects/generator/kotlin/KNOWN_GAPS.md)
for the full consumer-wiring contract and the known gaps (single-field primary keys only, typed
`UUID`, `String`, `Int` or `Long`, with composite keys not routed; one `<Entity>` data class for request and response, composite-FK relationships not
emitted, `ObjectField` skipped in the sort allowlist, and a Jackson dependency for typed jsonb
and parsers). Cross-port design is at
[ADR-0010](../../spec/decisions/ADR-0010-template-output-parser-codegen.md);
the feature reference is at
[`features/templates-and-payloads.md`](../features/templates-and-payloads.md#response-parsing-fr-006).

## Angular 18 frontend

`KotlinSpringControllerGenerator` emits a Spring `@RestController` per writable
entity (`source.rdb @kind="table"`) conforming to the cross-port REST contract
at [`docs/features/api-contract.md`](../features/api-contract.md). Any
universal browser client built against that contract — including the
`@metaobjectsdev/angular` runtime + the `@metaobjectsdev/codegen-ts-angular`
codegen (source-only; not published to npm) — consumes it directly: services,
reactive forms, and grids point at
the same URL grammar (`/api/<entity-plural>`), the same `?withCount=1`
envelope, and the same JSON wire format used by the C# .NET 8 + ASP.NET
Minimal API backend.

The C#-side recipe at
[`docs/recipes/csharp-angular18.md`](../recipes/csharp-angular18.md) walks
through the dev-server CORS wiring, `provideHttpClient()`, and grid/form/
service usage end-to-end. Swap the ASP.NET sections for Spring Boot
configuration (Spring `WebMvcConfigurer` instead of `AddCors`, application
port 8080 instead of 5000) — every other line carries over verbatim because
the contract is universal.

### Enum arrays

A `field.enum` with `isArray: true` loads, string-backed or int-backed (`@intValueMap`, own or
inherited from a shared abstract enum), and the data class types it `List<E>`.

An **int-backed** enum array gets one generated array column over the declared integers,
`portableIntEnumArray`. Its stored form, the Kotlin specifics and the gating scenario are in
[Int-backed enum arrays](../features/field-types.md#int-backed-enum-arrays).

A **string-backed** enum array still has no Exposed array column: `enumColumnSpec` emits the scalar
`enumerationByName(...)` for it, so the generated controller for such an entity does not compile.
Persist it through your own column until the generator emits one.

## Drift detection (Tier-2 integration)

| Drift source | Where caught | When |
|---|---|---|
| Code-vs-DB | `KotlinEntityGenerator` + `KotlinExposedTableGenerator` (one metadata, two emitters) | Build time |
| Code-vs-API-doc | Cross-port codegen from same metadata | Build time |
| DB-vs-metadata | `MetadataStartupValidator.validate(loader)` at Spring `ApplicationReadyEvent`; live-DB schema drift: TS toolchain `meta verify --db` | App startup; CI on every PR (TS) |
| Migration-vs-metadata | TS toolchain `meta migrate` emits from metadata diffs (`meta:migrate` Maven goal was removed) | Build time |
| Generated-edited | Hash manifest: an edited file is refused by name; `mvn metaobjects:verify` reports it | Build time |
| Prompt-vs-payload | `KotlinRenderHelperGenerator`'s build-time drift gate + Java `Renderer.verify` | Build time + runtime |
| Generated-vs-runtime | `MetadataStartupValidator.validate(loader)` from Spring `ApplicationReadyEvent` | App startup |

## Capability snapshot

| Feature | Status |
|---|---|
| Entities + fields | Yes |
| Relationships + FK | Yes |
| Source kinds (table / view / storedProc) | Yes — storedProc has its own generator |
| REST controllers (Spring `@RestController`) | Yes — `KotlinSpringControllerGenerator` per writable entity; cross-port API contract |
| `field.currency` / `field.enum` / `field.object` + `@storage` | Yes (incl. `flattened` per-sub-field columns) |
| Templates + render (FR-004) | Yes (wraps the Java engine; Mustache only — a Jinja body is refused with `ERR_TEMPLATE_ENGINE_UNSUPPORTED`, ADR-0061) |
| Output parser codegen (FR-006) | Yes (`KotlinOutputParserGenerator` — Jackson + `Result<T>` dual API) |
| Payload-VO codegen | Yes — the payload IS the value object's own data class, from `KotlinEntityGenerator` (ADR-0056); no separate payload generator |
| Migrations | Your own tool (Exposed migrations, Flyway) handed `meta schema`, or the Node reference helper (`@metaobjectsdev/cli migrate`) |
| Drift verify | Template-drift: `Renderer.verify` (build-time); generated-table drift: `MetadataStartupValidator` (startup) |
| Requirement gate + requirement tests | Yes (`mvn metaobjects:verify`, the Java goal; `KotlinRequirementTestsGenerator` emits JUnit Jupiter and is ejectable) |
| Business-rules gate (ADR-0066, experimental) | Yes (`mvn metaobjects:verify`, the Java goal; see [business rules](../features/business-rules.md)) |
| Runtime metadata | Via Java OMDB (or hand-written Exposed transactions) |

## Test count

Several hundred tests in `codegen-kotlin` (`mvn -pl codegen-kotlin test`; ~290
`@Test` methods across ~50 test files). Snapshot tests gate
within-Java output stability; `kotlin-compile-testing` gates generated-code
validity; an end-to-end test exercises the full loop including the Java
`Renderer`. Persistence-conformance + the cross-port API contract run in
`integration-tests-kotlin` (33 / 33 — 12 persistence + 20 api-contract + 1
codegen-matches-reference, all runnable via `scripts/integration-test.sh kotlin`).
`codegen-kotlin-exposed1x-check` (same command) adds three `exposedApi=1` tests: the model
+ persistence tier and the controller tier (each the full fitness corpus against Exposed
1.3.x, with no exclusions) compiling against the real jars, and a real-Postgres round-trip
of the four custom column types — see
[Exposed 1.x output](#exposed-1x-output-exposedapi) above. `integration-tests-kotlin` adds
the `exposedApi=0` sibling of the controller-tier compile (`FitnessCorpusControllerCompileTest`),
also with no exclusions.

## See also

- [`server/java/codegen-kotlin/README.md`](../../server/java/codegen-kotlin/README.md) — generator-level details
- [`server/java/metadata-ktx/README.md`](../../server/java/metadata-ktx/README.md) — Kotlin facade API
- [Java port](java.md) — the underlying tier
- [`docs/superpowers/specs/2026-05-25-codegen-kotlin-design.md`](../superpowers/specs/2026-05-25-codegen-kotlin-design.md)
