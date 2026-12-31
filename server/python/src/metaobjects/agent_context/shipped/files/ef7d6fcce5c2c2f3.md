# Java codegen specifics

The Java port targets Spring Boot consumers on Maven. Codegen runs as a build-time
Maven plugin goal — there is no standalone `meta` binary on the Java side (the Node
`meta` is for schema migrations only; see the migration reference).

## Contents
- Maven coordinates
- Plugin config in `pom.xml`
- Run
- Write your own generator
- When a generator's output is wrong — own the generator
- Docs — the `api-docs` generator
- `codegen-spring` generators
- The JSON the API writes
- Discriminator inheritance (TPH)
- Call timers
- Serializing generated objects

## Maven coordinates

All artifacts share `groupId` `com.metaobjects` and one version property:

| Artifact | Purpose |
|---|---|
| `metaobjects-metadata` | metamodel + loader |
| `metaobjects-omdb` | runtime persistence (ObjectManagerDb) |
| `metaobjects-render` | render + `Verify` (prompt/template drift) |
| `metaobjects-codegen-spring` | the Spring codegen generators |
| `metaobjects-maven-plugin` | the build-time codegen plugin |
| `metaobjects-core-spring` | optional Spring wiring |

## Column and table names

**Column and table names come from `naming` in `.metaobjects/config.json`, the one setting
every port reads** (ADR-0058): `meta migrate`, every port's codegen, and the OMDB runtime. The
default is `snake_case`, what `meta migrate` creates. Through 1.0 this port defaulted to the
field names; a database whose columns are named exactly like the fields declares it once:

```json
{ "schema_version": 1, "naming": { "columns": "literal" } }
```

There is no per-generator or runtime naming: the `columnNaming` generator arg fails
`mvn metaobjects:generate`, and `SimpleMappingHandlerDB.setColumnNaming` throws. A Spring
application reads `classpath:.metaobjects/config.json` when the project packages that file as a
resource; `metaobjects.physical-naming-config` points elsewhere (a `classpath:` location or a file
path). `MetaDataLoader.fromUris` and `fromDirectory` find the file above the metadata. With no file
found, the loader logs one WARN and uses snake_case. Details and the 1.0 to 1.1 steps:
<https://github.com/metaobjectsdev/metaobjects/blob/main/docs/features/migrations/physical-naming.md>.

## Plugin config in `pom.xml`

The plugin's `generate` goal binds to the `generate-sources` phase. Point its
`<loader><sourceDir>` at your metadata and list one `<generator>` per output you
want, by fully-qualified class name. The example is the whole Spring REST tier: the
controller's output names the DTO, the repository and the filter allowlist, and a DTO
names the value-object records its `field.object` columns carry, and under `api.guard: required`
(the `mvn metaobjects:init` default) the controller also injects the policy from
`SpringServiceGenerator`, so the six move together. Keep `<configuration>` at plugin level
so `mvn metaobjects:generate` and `mvn metaobjects:verify` read it directly. `mvn metaobjects:generate` refuses a list that declares a generator without
the ones its output references (each registry entry's `requires`), naming what to add;
set `<allowUnmetRequires>true</allowUnmetRequires>` only when you supply those files by
hand or declare them in another `<execution>`.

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
            <classname>com.metaobjects.generator.spring.SpringDtoGenerator</classname>
            <args><outputDir>${project.build.directory}/generated-sources/java</outputDir></args>
          </generator>
          <generator>
            <classname>com.metaobjects.generator.spring.SpringValueObjectGenerator</classname>
            <args><outputDir>${project.build.directory}/generated-sources/java</outputDir></args>
          </generator>
          <generator>
            <classname>com.metaobjects.generator.spring.SpringRepositoryGenerator</classname>
            <args><outputDir>${project.build.directory}/generated-sources/java</outputDir></args>
          </generator>
          <generator>
            <classname>com.metaobjects.generator.spring.SpringFilterAllowlistGenerator</classname>
            <args><outputDir>${project.build.directory}/generated-sources/java</outputDir></args>
          </generator>
          <generator>
            <classname>com.metaobjects.generator.spring.SpringServiceGenerator</classname>
            <args><outputDir>${project.build.directory}/generated-sources/java</outputDir></args>
          </generator>
          <generator>
            <classname>com.metaobjects.generator.spring.SpringControllerGenerator</classname>
            <args><outputDir>${project.build.directory}/generated-sources/java</outputDir></args>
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

A `metaobjects:verify` Maven goal exists for **codegen-drift** (re-generate and diff vs
committed output). Schema migration and live-DB drift are NOT Java goals — they run
through the Node `meta` tool (see the migration reference).

## Write your own generator

For any output the model describes and no reference emits, extend `FileEmittingGenerator`
(return the files; it writes them under `outputDir`) and read the model through
`ModelWalk` — both in `metaobjects-codegen-base`:

```java
public class FieldListGenerator extends FileEmittingGenerator {
    @Override
    protected List<EmittedFile> generate(MetaDataLoader loader) {
        List<EmittedFile> out = new ArrayList<>();
        for (MetaObject o : ModelWalk.concreteObjects(loader)) {        // abstract bases skipped
            String body = ModelWalk.fields(o).stream()                   // inherited fields included
                .map(f -> f.getName() + ": " + f.getSubType() + (ModelWalk.isArray(f) ? "[]" : ""))
                .collect(Collectors.joining("\n"));
            out.add(new EmittedFile("field-list/" + ModelWalk.name(o) + ".txt", body + "\n"));
        }
        return out;
    }
}
```

Put it in a codegen module the plugin can load (the one `mvn metaobjects:eject` scaffolds
works) and wire it: `<generator><classname>com.acme.codegen.FieldListGenerator</classname>
<args><outputDir>…</outputDir></args></generator>`. Extra `<args>` reach it through
`getArg(name, default)`. `mvn metaobjects:verify` gates it with nothing to register.
`ModelWalk` closes three traps: `getName()` is the FQN (use `ModelWalk.name`), `isArray()`
and `getMetaAttr(n, false)` are own-only. `ModelWalk.fields` lists own fields before
inherited ones. Build output with `LinkedHashMap`, never `Map.of`, whose order changes
between JVM runs.

## When a generator's output is wrong — own the generator

A generator named in `<classname>` is one you chose to run, and its output for your model
is yours. When it emits Java that does not compile, the wrong shape, or a declaration that
collides with yours, fix the generator in your own build and keep going. Do not wait for
or pin a MetaObjects release, or patch a clone of the MetaObjects repository to unblock
your build; once it is unblocked, follow the rule 'When MetaObjects itself is at fault'
before reporting a defect in the shipped reference generator (send nothing without your
person's clear yes).

1. **Add a codegen module** to your build (for example `<app>-codegen`) that depends on
   `metaobjects-codegen-spring`.
2. **Take ownership of the generator** in that module:
   - **Subclass** it when the wrong piece sits behind a `protected` method.
   - **Copy** its source into your own package and edit it when the wrong piece is
     `private`. The source ships in the `-sources` jar and is Apache-2.0.
3. **Wire it.** In the module that runs `metaobjects:generate`, add a dependency on your
   codegen module (`provided` scope keeps it out of the packaged app). The plugin loads
   `<classname>` from that module's compile classpath. Point `<classname>` at your class.
4. **Re-run `mvn metaobjects:generate`** and compile.

When a later MetaObjects release changes the reference generator, diff it against your
copy and take what you want. Nothing in your build changes until you do.

## Docs — the `api-docs` generator

The SDK api reference is a `<generator>` entry like any other, run by
`mvn metaobjects:generate`. It writes `AGENT-API.md` — the exact imports, signatures, and
payload field shapes for the generated code — plus a page per entity, under
`<outputDir>/api/java`. Nothing writes it unless the pom lists it; there is no docs goal
(removed in 8.1.0).

```xml
<generator>
  <classname>com.metaobjects.generator.apidocs.JavaApiDocsGenerator</classname>
  <args><outputDir>${project.build.directory}/docs</outputDir></args>
</generator>
```

Optional `<args>`: `apiSubDir` (default `api/java`), `layout` (`flat` or `package`),
`projectName`, `modelBaseUrl`. Give it an `outputDir` of generated files only. In a repository with more than one port, give each port's documentation its own
directory: another port's generated pages count as foreign files, and in a shared
directory each port's `verify --codegen` reports the other ports' pages as drift.
Migrating a pom that bound `metaobjects:docs`:
<https://github.com/metaobjectsdev/metaobjects/blob/main/docs/features/migrations/docs-are-generators.md>,
section "Java and Kotlin".

**Before calling any generated code, read `api/java/AGENT-API.md`** — it carries the
concrete imports and signatures so you don't have to guess them.

## `codegen-spring` generators

Most live in `metaobjects-codegen-spring` under
`com.metaobjects.generator.spring.*`. A subset must be closed over what its output
references: the controller needs the DTO, repository and filter allowlist; the DTO and
the template-tier generators need the value-object records; the repository needs the DTO.
`mvn metaobjects:generate` refuses a list that is not. (`JavaObjectCodeGenerator`, last row below, lives in the
separate `metaobjects-codegen-base` module instead.)

| Generator | Output |
|---|---|
| `SpringControllerGenerator` | `<Entity>Controller.java` per writable entity (`source.rdb` `@kind="table"`) — Spring Web MVC, five CRUD endpoints on the cross-port REST contract (`?filter[field][op]=`, `?sort`, `?limit`/`?offset`, `?withCount=1` envelope, 404/400 envelopes). A TPH `@discriminator` base emits ONE controller: polymorphic `GET /<base>(+/{id})` plus a per-subtype CRUD set at `/<base>/<discriminatorValue lowercased>` — create injects the discriminator from the URL (never the body); get/update/delete scoped to the subtype (cross-subtype → 404); discriminator immutable. |
| `SpringDtoGenerator` | `<Entity>Dto.java` as a Java 21 `record`; wrapped primitives (`Long`/`Integer`/`Boolean`) so missing JSON props deserialise to `null`; currency = `Long` (integer minor units). A TPH `@discriminator` base's DTO is the **union** of every subtype's columns (subtype-only fields folded nullable, validation dropped), so one wire shape backs the polymorphic + per-subtype endpoints. |
| `SpringRepositoryGenerator` | `<Entity>Repository.java` — a hand-stubbed `interface` the consumer implements with their persistence layer (Spring Data JPA / jOOQ / JDBC). For a TPH base the interface is polymorphic + per-subtype-scoped (`listByType`/`findByIdAndType`/`createWithType`/`updateByIdAndType`/`deleteByIdAndType`) over the single table; subtype entities emit no own controller/DTO/repository — they fold into the base. |
| `SpringValueObjectGenerator` | a Java 21 `record` per concrete `object.value` and sourceless `object.projection`, in the value object's own package — THE Java type for it (ADR-0056): the typed component the Jackson jsonb codec serializes to/from (with jakarta validation), the render helper's payload and the parser's return type. Wire it with any template-tier generator. |
| `SpringOutputParserGenerator` | the strict parser-on-receipt for a **responding `template.prompt`** — one carrying `@responseRef` (ADR-0052: INBOUND; a `template.output` emits no parser). See the prompts reference. |
| `SpringOutputPromptGenerator` | the output-format prompt fragment for a responding `template.prompt` (presentation via `@promptStyle: guide`/`inline`/`exampleOnly`) |
| `SpringRenderHelperGenerator` | the typed render helper for a `template.prompt` payload |
| `LlmTraceHelperGenerator` | `<Entity>TraceHelper.java` per concrete entity — the LLM-trace helper |
| `SpringFilterAllowlistGenerator` | per-entity filter allowlist |
| `SpringNamesGenerator` | `<Entity>Names.java` — `public abstract class` of `static final String` names that MIRRORS THE METADATA TREE. Every node carries its own `TYPE`/`SUB_TYPE`/`NAME`, so `AuthorNames.NAME` is the OBJECT's name (`"Author"`), **not** a table name, and a physical name sits under the member that says what it is: `SOURCE_<ROLE>_TABLE` / `_VIEW` / `_MATERIALIZED_VIEW` / `_PROC` / `_FUNCTION`, from the metamodel's own `@kind`-to-alias map, with `<ROLE>` being `PRIMARY` or `REPLICA` (a write-through entity has a member for each). Plus a `<FIELD>_FIELD`/`<FIELD>_COLUMN` pair per field (a derived `origin.*` field of an entity read from its table has neither, since it is no column of that table, and is not in `COLUMNS_BY_FIELD`; a projection's or write-through entity's derived field is a column of its view and keeps both) and a complete `COLUMNS_BY_FIELD`; an `identity.secondary` or `index.lookup` also carries `IDENTITY_<NAME>_INDEX` / `INDEX_<NAME>_INDEX`, while `identity.primary` deliberately carries no index member (migrate names a PK by a dialect-conditional formula this artifact must not restate). **There is no `READ_ONLY`** — it was a derivation over `@kind`, never metadata, so ask `SOURCE_<ROLE>_KIND`. `FULL_NAME` beside it is the package and name (`"acme::Author"`), unique in the whole model: what timers, logs and loader lookups take. Emitted for every object: one with no source (a value object, a report with no view) gets its names and field names only, and an abstract object gets one only when it has its own table or a stored object extends it, in the second case as a fragment (columns only, no source). A class whose object extends another one **extends** it (`class CouponAuthNames extends AuthNames`) rather than restating its constants — Java inherits static members, so `CouponAuthNames.SOURCE_PRIMARY_TABLE` and `CouponAuthNames.ID_COLUMN` both resolve through the base. **This port generates no SQL** (the repository is an interface you implement), so nothing generated consumes these — they exist for your implementation. |
| `JavaObjectCodeGenerator` | module `metaobjects-codegen-base` (`com.metaobjects.generator.direct.object.javacode`), a separate module from the Spring generators above. Flavor-selected via the `flavor` generator arg. `flavor=pojoAware` → `class <Name> extends PojoObject` (a concrete `MetaObjectAware` class with a `(MetaObject)` constructor) — its inherited `getMetaData()` back-reference is what breaks a default Jackson/Gson mapper, see "Serializing generated objects" below. `flavor=valueObject` → `class <Name> extends ValueObject` (map-backed; less hostile to a default mapper, but still not the sanctioned serialization path). Either concrete flavor also emits a self-registering `ObjectClassBindingProvider`; it writes no extractors. For a plain default-Jackson-friendly type, use the `codegen-spring` record surface instead — never `pojoAware`. |
| `ExtractorCodeGenerator` | also in `metaobjects-codegen-base`. One `<Name>Extractor` per concrete object, and the only generator that writes them: list it or get none. Give it the same `outputDir`, `pkgPrefix` / `pkgSuffix` / `namePrefix` / `nameSuffix` and `<filters>` as the entity generator, which must run a concrete flavor in the same `<generators>` (an extractor for an object the entity generator wrote no class for does not compile). A pom with more than one entity generator entry needs one `ExtractorCodeGenerator` entry per entity entry, each with that entry's `outputDir`, naming args and `<filters>`. |

**Owning one of these two.** `mvn metaobjects:eject -Dnames=entity,extractor -Dport=java`
copies each generator into the `codegen/` module with the rest of its emit (`-Dport` is
required: both names are ejectable on both JVM ports). For `entity` that is seven files in
one package: `JavaObjectCodeGenerator` (flavor selection, `createWriter`, the binding
provider source and its `META-INF/services` registration), the bases it extends
(`JavaCodeGenerator`, `BaseObjectCodeGenerator`), and the writers that emit the class body
(`BaseObjectCodeWriter`, `JavaCodeWriter`, `PojoAwareCodeWriter`, `ValueObjectCodeWriter`).
The copies use one another, not the packaged classes. To change a field, a constructor or
an accessor, edit the owned writer; do not subclass a packaged one. `extractor` copies
`ExtractorCodeGenerator` with `JavaCodeWriter` and `BaseObjectCodeWriter`, and shares them
with `entity` when both are in one package. Every Java generator can be ejected except
`template`.

**Projections (read-only views).** An `object.projection` (read-only `source.rdb`
`@kind: view` child) is served read-only through OMDB at the ObjectManager layer
(mutating ops throw).

Its REST surface is generated and READ-ONLY (F22): GET list + GET by id, the same
`?filter[...]`/`?sort=` grammar as a table entity against allowlists built from the
projection's OWN declared field set, and `POST` / `PATCH` / `PUT` / `DELETE` each
answering `405 {"error": "method_not_allowed"}` — 405 and not 404 because the same
path answers GET. A KEYLESS projection mounts no `/{id}` route at all, so it refuses only
the collection verb. Keyless here means anything but a declared single-column
`identity.primary`: no identity, or a composite one.
`SpringControllerGenerator`, `SpringRepositoryGenerator` and `SpringFilterAllowlistGenerator`
move together here — they share one emit predicate, because the generated controller names
the other two. The repository interface a projection gets is the read-only one:
`list` / `count` / `findById` and nothing that writes.

**Reports.** A concrete `object.report` whose read source is `source.rdb @kind: view` is
served like a keyless projection. For a report `<R>`: `<R>Dto` (a record, one component
per derived field; an enum dimension is an enum nested in the DTO), `<R>Repository`
(`list` and `count` only, no `findById`), `<R>FilterAllowlist` and `<R>Controller` (one
`@GetMapping`, a `@PostMapping` answering 405, no `/{id}` mapping). You implement the
repository against the view. Every derived field with filter operators is filterable
and sortable. `SpringNamesGenerator` writes `<R>Names` too. `gen` refuses a served report
with a derived field over a `field.object`. A report with no view source generates
only its names, and an abstract one nothing. The route and contract: `references/reporting.md` in the
`metaobjects-authoring` skill.

Its `CREATE VIEW` DDL is emitted by the Node `meta migrate` from the
projection's `origin.*` children — `origin.passthrough`, `origin.aggregate` (`@agg`
`count`/`sum`/`avg`/`min`/`max`, plus the `any`/`all` quantifiers over a `@filter`
and `collect` array-rollup with `@distinct`/`@orderBy`),
`origin.computed` (`@expr`), `origin.first`; an object-level `@filter` scopes the whole
view's rows (lowers to the outer `WHERE`). Never hand-author the view SQL for a
shape origins can express (an unmodeled view is unmanaged and drifts silently); carry a
genuinely irreducible body (recursive CTE, window function, set op) in the `source.rdb`
**`@sql`** escape so the tool still owns it, or mark a Flyway-owned object
`@unmanaged: true`.

**Entity read-view (write-through).** An `object.entity` that keeps its writable `table`
primary source and adds a `@role: replica` `@kind: view` source is a write-through
read-view: OMDB routes reads through the replica view and writes to the table
(derived `origin.*` fields excluded from the write path); a create/update re-reads the
row via the view by primary key (read-your-writes). The replica view's DDL is emitted by
`meta migrate` from the same origin assembly as a projection view.

**Requirement tests (`JUnitRequirementTestsGenerator`, stable name `requirement-tests`).**
A recommended approach, not a contract. For a model that declares `requirement.*` nodes it
writes, per metamodel package, `Requirements_<pkgKey>_Witnesses.java` (an interface with
one default member per non-skipped test, each failing with `unimplemented requirement: …`)
and `Requirements_<pkgKey>_Test.java` (one JUnit Jupiter `@Test` per requirement;
`@Disabled` for a `planned` or `retired` one). Both are rewritten whole on every run, so
never edit them: the project's code goes in the class `witnessClass` names, which
implements every generated interface and overrides the members it has witnesses for.
Annotate each witness `@Override`: a witness whose requirement is retired or deleted then
stops compiling, and without the annotation it goes stale silently. Args: `testPackage`
and `witnessClass` (required once the model holds a requirement), `grain` (`concern` or
`member`), `filter` and `renderer` (class names on the project classpath implementing
`RequirementTestFilter` / `RequirementTestRenderer`; a filter REPLACES the default of
functional L4/L5), `warnUncovered`. Jupiter only: a JUnit 4 project uses `renderer` or
ejects. `mvn metaobjects:eject -Dnames=requirement-tests -Dport=java` copies the generator
with its default rendering (pass `-Dport`: the name is ejectable on both JVM
ports). The requirement checks in `mvn metaobjects:verify` are core and are not ejectable.

### Value-object jsonb columns

A `field.object` with `@storage: jsonb` (single or `@isArray`) is a typed jsonb column
backed by an `object.value`: `SpringValueObjectGenerator` emits that VO as a Java record
and OMDB's Jackson codec serializes it to/from the column (a single VO, or `List<VO>` for
an array) — the same typed-jsonb round-trip the other ports ship.

Metadata lives wherever the plugin's `<loader><sourceDir>` points (the examples here use
`src/main/metaobjects`; nothing requires that path), in the same canonical JSON the other
ports read — fused-key form, `source.rdb` + `@table`, `@column` for a renamed
physical column.

## The JSON the API writes

With no `wire` setting, the generated records write what the host's Jackson `ObjectMapper` writes: a
decimal is a JSON number (`12.50`; `1E-7` under Spring Boot's defaults), and a value object's
null member is `null` with its key present. `"wire": { "decimals": "string", "nullMembers":
"omit" }` in `.metaobjects/config.json` gives the cross-port form (`"12.5"`, null members left
out): `string` adds the canonical decimal serializer, and `omit` adds `@JsonInclude(NON_NULL)` to
each value-object type. The input checks (a string or a number; `400` past `@scale` or
`@precision`) hold in every mode. Never strip those annotations from generated code to change
the output: set `wire` and regenerate. `mvn metaobjects:verify` names the `wire` block that
reproduces committed output generated under another setting. See `references/wire-format.md`.

## Discriminator inheritance (TPH)

`codegen-spring` fully supports **table-per-hierarchy (TPH) inheritance**. `TphPlan`
is the shared descriptor every TPH-aware generator reads: an `object.entity`
carrying `@discriminator` (naming a `field.enum`) is the base; concrete entities
that `extends` it and declare `@discriminatorValue` are its subtypes, all persisted
to the base's **single** table (single-table inheritance). `SpringDtoGenerator`
emits the base DTO as the union of subtype columns (each folded nullable);
`SpringControllerGenerator` mounts polymorphic reads + per-subtype CRUD scoped by
the discriminator (inject on create, subtype-scope + cross-subtype 404 on
get/update/delete, immutable discriminator); `SpringRepositoryGenerator` emits the
polymorphic + per-subtype-scoped repository seam the consumer implements against
Spring Data JPA / JDBC. The cross-port conformance tests gate both the HTTP wire shape and the
single-table runtime semantics.

## Call timers

Adding `"timers": { "generate": true }` to `.metaobjects/config.json` emits timers into
generated Spring controllers (`SpringControllerGenerator`), declared services
(`SpringServiceGenerator`), and `ObjectManagerDB` persistence calls. Manual timing uses
`CallTimers` (`metaobjects-metadata`) and works with or without that setting:

```java
import com.metaobjects.timers.CallTimers;

Quote quote = CallTimers.timed("acme::shipping::Shipment", "priceCheck", () -> priceOrder(order));
// Void work: CallTimers.timedRun("acme::shipping::Shipment", "notify", () -> sendNotice(order));
```

To read timings over HTTP, declare `timers` under `<loader><libraries>` in `pom.xml` (the Maven
plugin ignores `"libraries"` in `.metaobjects/config.json`) and mount the Spring Web MVC route
(`metaobjects-core-spring`), passing the env var name that holds the secret key:

```java
import com.metaobjects.spring.TimersRoute;
import org.springframework.context.annotation.Bean;
import org.springframework.web.servlet.function.RouterFunction;
import org.springframework.web.servlet.function.ServerResponse;

@Bean
RouterFunction<ServerResponse> timersRoute() {
    return TimersRoute.route("TIMERS_KEY", "/api");
}
```

See `references/call-timers.md` for when to wrap by hand, naming rules, nesting, and failures.

## Serializing generated objects

Two paths hand you a `MetaObjectAware` instance: (a) `JavaObjectCodeGenerator`'s
flavored codegen above (a `pojoAware` or `valueObject` class), and (b) the om/omdb
runtime (`ObjectManager.getObjects(...)` / `MetaObject.newInstance()` — see the
runtime-ui reference). **A default Jackson/Gson mapper over a `PojoObject` subtype
fails on the `MetaObject` back-reference** — the inherited `getMetaData()` getter
leads a bean-style mapper into the metadata graph, and on a modular JVM into
`InaccessibleObjectException`. This is expected, not a bug to work around. If you
want a type that serializes cleanly with a bare default mapper, use the
`codegen-spring` record surface (`SpringDtoGenerator` / `SpringValueObjectGenerator`)
instead — never `pojoAware`.

Serialize any `MetaObjectAware` instance through the MetaObjects JSON layer's
`JsonObjectWriter`/`JsonObjectReader`, not a bare mapper — it applies the temporal
wire form below, and read/write round-trip through the same pair of calls:

```java
import com.metaobjects.io.object.json.JsonObjectWriter;
import com.metaobjects.io.object.json.JsonObjectReader;
import com.metaobjects.loader.MetaDataLoader;
import com.metaobjects.object.MetaObject;

import java.io.StringReader;
import java.io.StringWriter;
import java.nio.file.Path;

MetaDataLoader loader = MetaDataLoader.fromDirectory("app", Path.of("src/main/metaobjects"));
MetaObject mo = loader.getMetaObjectByName("acme::blog::Author");

// pojoAware-flavor generated class: public Author(MetaObject mo) { super(mo); }
Author author = new Author(mo);
author.setName("Ada");
author.setBirthDate(new java.util.Date());     // field.date

// Write
StringWriter out = new StringWriter();
JsonObjectWriter.writeObject(author, out);
String json = out.toString();
// {"@type":"acme::blog::Author","name":"Ada","birthDate":"2026-06-03"}

// Read
Author roundTripped = JsonObjectReader.readObject(Author.class, mo, new StringReader(json));
```

**Wire form** (`field.date` / `field.timestamp`):

| Field | Wire form | Example |
|---|---|---|
| `field.date` | calendar date of the instant at UTC — `YYYY-MM-DD` | `"2026-06-03"` |
| `field.timestamp` + `@localTime: true` | wall clock of the instant at UTC, no `Z` | `"2026-06-03T14:30:00.123"` |
| `field.timestamp` (default, tz-aware) | UTC instant, with `Z` | `"2026-06-03T14:30:00.123Z"` |

Fraction is millisecond resolution, trailing zeros stripped, and the `.` plus
fraction omitted entirely when zero (`.123`→`.123`, `.120`→`.12`, `.100`→`.1`,
`.000`→omitted). A `null` value writes JSON `null`. Readers are tolerant and
backward-compatible: a JSON **number** is still read as **legacy epoch
milliseconds**; a JSON **string** is tried in order as an ISO instant (the `Z`
form) → a local date-time (no `Z`) → a date-only form, failing with a message
naming all three accepted forms.

**Known bounded caveat:** a hand-constructed `field.date` value carrying a
sub-day time component writes as the calendar date only (truncated on first
write, stable thereafter) — this matches the shipped OMDB DATE codec, which
anchors DATE columns at midnight UTC.
