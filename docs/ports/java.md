# Java port

The Java port targets Spring-Boot consumers on Maven. It ships the full metamodel
+ loader + conformance + OMDB runtime persistence engine + the FR-004 render engine,
plus the `metaobjects-maven-plugin` for build-time codegen (`mvn metaobjects:generate` / `metaobjects:editor`).

**Baselines.** Java 21 (the published artifacts are compiled with `--release 21`, so they do
not load on 17) and Spring Boot 3.x (the generated code uses `jakarta.*` and Spring Web MVC 6;
Spring Boot 2 and `javax.*` are not supported).

Generated records need Java 16 or newer; the generated shared enums also compile on Java 8.

**Keep your ORM (JPA, Hibernate, jOOQ, JDBC).** You do not have to adopt the OMDB runtime or
replace your entities. `SpringDtoGenerator` (`dto`) writes a record per concrete entity or
projection, whatever its source, with jakarta validation annotations, and
`SpringValueObjectGenerator` (`value-object`) writes a record per value object. Your JPA entity
stays hand-written, and the generated `<Entity>Repository` is an interface *you* implement
with Spring Data JPA, jOOQ or plain JDBC. Wire only the generators you want in
`<generators>`.

Schema migrations run in your own migration tool (Flyway, Liquibase): the Node command `meta schema` prints the
schema the metadata expects, as DDL or as a neutral JSON document, to hand it. The Node
`meta migrate` is the reference migration helper, one option (`--migration-format flyway`
writes Flyway-named files). The Java diff-and-converge migration engine and its `meta:migrate`
/ live-DB-drift `metaobjects:verify` Maven goals were removed, and per ADR-0015 so was the OMDB
runtime auto-create path — OMDB is pure data-access (CRUD/query/codec/transactions).
Prompt / template drift is still checked via the `metaobjects-render` `Verify` API.

> **The database schema comes from the Node `meta` tool.** The Maven plugin generates and verifies code. Printing the schema for your own migration tool (`npx meta schema`), the reference migration helper (`npx meta migrate`, `npx meta migrate apply-pending`) and checking a live database against the model (`npx meta verify --db`) need Node: `npm i -D @metaobjectsdev/cli`, then `npx meta init --config-only` to point it at your metadata. So does [generating a deployment](../features/deployments.md). Node is needed on the machine that runs those commands, not in your running service. What else behaves differently in this port is listed in [What differs by language](../features/language-differences.md).

**Start a project.** `mvn metaobjects:init` writes `.metaobjects/config.json` (a page size of 50 on
every generated list route, `api.unknownFields: reject`, `api.guard: required`, `verify.handEdits: fail`,
[`verify.requirements.levels: required`](../features/requirements.md#refusing-a-wrong-shape-levels-levelone-answered),
`migrate.foreignKeyIndexes: true`) and an empty, loadable `metaobjects/meta.app.json`, and reports
what it wrote. It never overwrites a file it finds; it says it kept it. The generator list is the
`<generators>` of the plugin in your `pom.xml`, which the goal never edits: it prints the `<plugin>`
entry to add, with an empty `<generators/>`. `-Dmeta.init.withDocs=true` is the opt-in that puts the api
reference generator in the printed entry; without it no documentation generator is wired.

## Quick start

Go from an empty folder to a running, guarded Spring Boot app backed by `ObjectManagerDB` and SQLite, then watch `mvn metaobjects:verify` catch a stale generated file. Requires Java 21 and Maven 3.9+.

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
  <artifactId>blog-demo</artifactId>
  <version>1.0.0</version>
  <properties>
    <metaobjects.version>8.4.1</metaobjects.version>
    <spring-boot.version>3.3.5</spring-boot.version>
    <maven.compiler.release>21</maven.compiler.release>
    <maven.compiler.parameters>true</maven.compiler.parameters>
    <project.build.sourceEncoding>UTF-8</project.build.sourceEncoding>
  </properties>
  <dependencies>
    <dependency><groupId>com.metaobjects</groupId><artifactId>metaobjects-metadata</artifactId><version>${metaobjects.version}</version></dependency>
    <dependency><groupId>com.metaobjects</groupId><artifactId>metaobjects-omdb</artifactId><version>${metaobjects.version}</version></dependency>
    <dependency><groupId>com.metaobjects</groupId><artifactId>metaobjects-codegen-spring</artifactId><version>${metaobjects.version}</version></dependency>
    <dependency><groupId>org.springframework.boot</groupId><artifactId>spring-boot-starter-web</artifactId><version>${spring-boot.version}</version></dependency>
    <dependency><groupId>org.springframework.boot</groupId><artifactId>spring-boot-starter-validation</artifactId><version>${spring-boot.version}</version></dependency>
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
            <generator><classname>com.metaobjects.generator.spring.SpringDtoGenerator</classname><args><outputDir>${project.build.directory}/generated-sources/java</outputDir></args></generator>
            <generator><classname>com.metaobjects.generator.spring.SpringControllerGenerator</classname><args><outputDir>${project.build.directory}/generated-sources/java</outputDir></args></generator>
            <generator><classname>com.metaobjects.generator.spring.SpringRepositoryGenerator</classname><args><outputDir>${project.build.directory}/generated-sources/java</outputDir></args></generator>
            <generator><classname>com.metaobjects.generator.spring.SpringValueObjectGenerator</classname><args><outputDir>${project.build.directory}/generated-sources/java</outputDir></args></generator>
            <generator><classname>com.metaobjects.generator.spring.SpringFilterAllowlistGenerator</classname><args><outputDir>${project.build.directory}/generated-sources/java</outputDir></args></generator>
            <generator><classname>com.metaobjects.generator.spring.SpringServiceGenerator</classname><args><outputDir>${project.build.directory}/generated-sources/java</outputDir></args></generator>
          </generators>
        </configuration>
        <executions>
          <execution><id>generate</id><phase>generate-sources</phase><goals><goal>generate</goal></goals></execution>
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

`mvn metaobjects:init` writes `metaobjects/meta.app.json` and `.metaobjects/config.json` with `api.guard: "required"` so generated routes stay protected by default (`SpringServiceGenerator` is listed in `pom.xml` for that guard).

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

### 4. Wire the app, SQLite storage, and test sign-in

Allow bracketed filter query parameters (`?filter[name][eq]=...`) in Tomcat by creating `src/main/resources/application.properties`:

```properties
server.tomcat.relaxed-query-chars=[,]
```

`SpringRepositoryGenerator` emits an interface (`AuthorRepository`), and Java has no built-in schema migration goal, so `BlogApp.java` creates the `authors` table once on startup and implements `AuthorRepository` over MetaObjects' `ObjectManagerDB` (`SQLiteDriver`). It also registers `Actors<String>` and `BlogPolicy<String>` reading an `x-user` header: `admin` can read and write, `reader` can list authors only, and requests without `x-user` get `401`.

Create `src/main/java/acme/blog/BlogApp.java`:

```java
package acme.blog;

import com.metaobjects.generator.spring.runtime.FilterPredicate;
import com.metaobjects.loader.MetaDataLoader;
import com.metaobjects.manager.ObjectConnection;
import com.metaobjects.manager.QueryOptions;
import com.metaobjects.manager.db.ObjectManagerDB;
import com.metaobjects.manager.exp.Expression;
import com.metaobjects.object.MetaObject;
import com.metaobjects.object.value.ValueObject;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.context.annotation.Bean;
import org.sqlite.SQLiteDataSource;

import java.nio.file.Path;
import java.sql.Connection;
import java.sql.Statement;
import java.util.*;

@SpringBootApplication
public class BlogApp {
    public static void main(String[] args) {
        SpringApplication.run(BlogApp.class, args);
    }

    @Bean
    Actors<String> actors() {
        return request -> request.getHeader("x-user");
    }

    @Bean
    BlogPolicy<String> blogPolicy() {
        return req -> "admin".equals(req.actor())
                || ("reader".equals(req.actor()) && "acme::blog.Author.list".equals(req.permission()));
    }

    @Bean
    AuthorRepository authorRepository() throws Exception {
        MetaDataLoader loader = MetaDataLoader.fromDirectory("app", Path.of("metaobjects"));
        SQLiteDataSource ds = new SQLiteDataSource();
        ds.setUrl("jdbc:sqlite:blog.db");
        try (Connection c = ds.getConnection(); Statement st = c.createStatement()) {
            st.execute("CREATE TABLE IF NOT EXISTS authors (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, bio TEXT)");
        }
        ObjectManagerDB om = new ObjectManagerDB();
        om.setDataSource(ds);
        om.setDriverClass("com.metaobjects.manager.db.driver.SQLiteDriver");
        om.init();
        return new OmdbAuthorRepository(om, loader.getMetaObjectByName("acme::blog::Author"));
    }

    static final class OmdbAuthorRepository implements AuthorRepository {
        private final ObjectManagerDB om;
        private final MetaObject meta;

        OmdbAuthorRepository(ObjectManagerDB om, MetaObject meta) {
            this.om = om;
            this.meta = meta;
        }

        private static AuthorDto toDto(ValueObject vo) {
            return new AuthorDto(vo.getLong("id"), vo.getString("name"), vo.getString("bio"));
        }

        private static Expression toExpr(List<FilterPredicate> filters) {
            Expression expr = null;
            for (FilterPredicate f : filters) {
                Expression next = new Expression(f.field(), f.value());
                expr = (expr == null) ? next : expr.and(next);
            }
            return expr;
        }

        @Override
        public List<AuthorDto> list(int limit, int offset, SortClause sort, List<FilterPredicate> filters) {
            ObjectConnection oc = om.getConnection();
            try {
                Collection<?> rows = om.getObjects(oc, meta, new QueryOptions(toExpr(filters)));
                return rows.stream().skip(offset).limit(limit).map(r -> toDto((ValueObject) r)).toList();
            } finally {
                om.releaseConnection(oc);
            }
        }

        @Override
        public long count(List<FilterPredicate> filters) {
            return list(Integer.MAX_VALUE, 0, null, filters).size();
        }

        @Override
        public Optional<AuthorDto> findById(Long id) {
            ObjectConnection oc = om.getConnection();
            try {
                Collection<?> rows = om.getObjects(oc, meta, new QueryOptions(new Expression("id", id)));
                return rows.stream().findFirst().map(r -> toDto((ValueObject) r));
            } finally {
                om.releaseConnection(oc);
            }
        }

        @Override
        public AuthorDto create(AuthorDto dto) {
            ObjectConnection oc = om.getConnection();
            try {
                oc.setAutoCommit(false);
                ValueObject row = (ValueObject) meta.newInstance();
                row.setString("name", dto.name());
                row.setString("bio", dto.bio());
                om.createObject(oc, row);
                oc.commit();
                return toDto(row);
            } catch (Exception e) {
                throw new RuntimeException(e);
            } finally {
                om.releaseConnection(oc);
            }
        }

        @Override
        public Optional<AuthorDto> update(Long id, AuthorDto dto) {
            ObjectConnection oc = om.getConnection();
            try {
                oc.setAutoCommit(false);
                Map<String, Object> fields = new LinkedHashMap<>();
                fields.put("name", dto.name());
                fields.put("bio", dto.bio());
                int n = om.updateObjects(oc, meta, new Expression("id", id), fields);
                oc.commit();
                return n == 0 ? Optional.empty() : findById(id);
            } catch (Exception e) {
                throw new RuntimeException(e);
            } finally {
                om.releaseConnection(oc);
            }
        }

        @Override
        public Optional<AuthorDto> patch(Long id, AuthorPatch patch) {
            ObjectConnection oc = om.getConnection();
            try {
                oc.setAutoCommit(false);
                int n = om.updateObjects(oc, meta, new Expression("id", id), patch.assignedValues());
                oc.commit();
                return n == 0 ? Optional.empty() : findById(id);
            } catch (Exception e) {
                throw new RuntimeException(e);
            } finally {
                om.releaseConnection(oc);
            }
        }

        @Override
        public boolean delete(Long id) {
            ObjectConnection oc = om.getConnection();
            try {
                oc.setAutoCommit(false);
                Collection<?> rows = om.getObjects(oc, meta, new QueryOptions(new Expression("id", id)));
                if (rows.isEmpty()) return false;
                om.deleteObject(oc, rows.iterator().next());
                oc.commit();
                return true;
            } catch (Exception e) {
                throw new RuntimeException(e);
            } finally {
                om.releaseConnection(oc);
            }
        }
    }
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

Before restarting the app after adding `website`, update `OmdbAuthorRepository` for the new `AuthorDto` component and either delete `blog.db` (updating the `CREATE TABLE` statement) or run `ALTER TABLE authors ADD COLUMN website TEXT`.

## Regeneration and hand edits

Change the model and run `mvn metaobjects:generate`; do not edit a generated file. `mvn metaobjects:verify`
fails on any hand edit. `mvn metaobjects:agent-docs -Dmetaobjects.endOfTurnCheck=on` has Claude Code run
that check each time it finishes ([End-of-turn check](../features/end-of-turn-check.md)).

There is no three-way merge on the JVM (that is TypeScript-only). `mvn metaobjects:generate`
records each file it writes in `.metaobjects/.gen-state/.hashes/`; an edited file is refused by
name, and `<handEdits>overwrite</handEdits>` replaces it instead. `mvn metaobjects:eject -Dnames=<name>`
copies a generator into your repo to own. Commit the manifest. The rules for every port:
[Hand edits and the hash manifest](../features/own-your-codegen.md#hand-edits-and-the-hash-manifest-every-port).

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

Set `${metaobjects.version}` to the current Maven Central release (`8.4.1`) — both
the dependency and plugin blocks below resolve it from one `<properties>` entry. The
MetaObjects artifacts need Java 21, so set the compiler level here too (Maven
defaults to Java 8, where `mvn compile` fails with "records are not supported in -source 8"):

```xml
<!-- pom.xml -->
<properties>
  <metaobjects.version>8.4.1</metaobjects.version>
  <spring-boot.version>3.3.5</spring-boot.version>
  <maven.compiler.release>21</maven.compiler.release>
  <project.build.sourceEncoding>UTF-8</project.build.sourceEncoding>
</properties>

<dependencies>
  <dependency>
    <groupId>com.metaobjects</groupId>
    <artifactId>metaobjects-metadata</artifactId>
    <version>${metaobjects.version}</version>
  </dependency>
  <dependency>
    <groupId>com.metaobjects</groupId>
    <artifactId>metaobjects-omdb</artifactId>
    <version>${metaobjects.version}</version>
  </dependency>
  <dependency>
    <groupId>com.metaobjects</groupId>
    <artifactId>metaobjects-render</artifactId>
    <version>${metaobjects.version}</version>
  </dependency>
  <!-- what the generated Spring code compiles against: the controller's
       com.metaobjects.generator.spring.runtime helpers, and Spring itself -->
  <dependency>
    <groupId>com.metaobjects</groupId>
    <artifactId>metaobjects-codegen-spring</artifactId>
    <version>${metaobjects.version}</version>
  </dependency>
  <dependency>
    <groupId>org.springframework.boot</groupId>
    <artifactId>spring-boot-starter-web</artifactId>
    <version>${spring-boot.version}</version>
  </dependency>
  <dependency>
    <groupId>org.springframework.boot</groupId>
    <artifactId>spring-boot-starter-validation</artifactId>
    <version>${spring-boot.version}</version>
  </dependency>
</dependencies>
```

For Spring integration: add `metaobjects-core-spring`.

The plugin does not ship the Kotlin parser. A project that generates only Java never downloads it;
one that generates Kotlin fetches it on first use (see
[the Kotlin page](kotlin.md#the-kotlin-parser-is-fetched-on-first-use)).

## Configure

Keep the `<configuration>` at plugin level, as below, not inside the `<execution>`: the
execution binds the goal to `generate-sources`, and the plugin-level configuration is what a
bare `mvn metaobjects:generate` or `mvn metaobjects:verify` from the command line reads.
Inside the execution those fail with "No <loader> element was defined", and only
`mvn metaobjects:verify@generate` works.

These two blocks go in your `pom.xml` beside your own `<groupId>`, `<artifactId>` and
`<version>`.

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
            <args>
              <outputDir>${project.build.directory}/generated-sources/java</outputDir>
            </args>
          </generator>
          <generator>
            <classname>com.metaobjects.generator.spring.SpringControllerGenerator</classname>
            <args>
              <outputDir>${project.build.directory}/generated-sources/java</outputDir>
            </args>
          </generator>
          <generator>
            <classname>com.metaobjects.generator.spring.SpringRepositoryGenerator</classname>
            <args>
              <outputDir>${project.build.directory}/generated-sources/java</outputDir>
            </args>
          </generator>
          <generator>
            <classname>com.metaobjects.generator.spring.SpringValueObjectGenerator</classname>
            <args>
              <outputDir>${project.build.directory}/generated-sources/java</outputDir>
            </args>
          </generator>
          <generator>
            <classname>com.metaobjects.generator.spring.SpringFilterAllowlistGenerator</classname>
            <args>
              <outputDir>${project.build.directory}/generated-sources/java</outputDir>
            </args>
          </generator>
          <generator>
            <classname>com.metaobjects.generator.spring.SpringServiceGenerator</classname>
            <args>
              <outputDir>${project.build.directory}/generated-sources/java</outputDir>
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
  </plugins>
</build>
```

Drop metadata under `metaobjects/` (the directory `mvn metaobjects:init` creates), for example `metaobjects/meta.blog.json`:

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

### Consuming a shared model (`dependencies`)

A project that declares `dependencies` in `.metaobjects/config.json` loads the committed
snapshot under `.metaobjects/deps/` before its own files, at every rung of the plugin's source
ladder (`<sourceDir>`/`<sources>` in the pom, the neutral config's `sources`, the default
directory). `meta deps sync` (Node) is the only writer of the snapshot and `deps.lock.json`;
the Maven build reads them offline and refuses a stale or hand-edited snapshot with
`ERR_DEPENDENCY_SNAPSHOT_STALE`. Your own entities can `extends` and reference the imported
ones; the generators emit nothing for an imported object unless `scope.include` names its
package or your own code reaches it as a value object (those are generated; see
[Reached dependency value objects](../features/metadata-dependencies.md#whats-excluded-by-default-and-how-to-opt-a-package-back-in)), an imported requirement counts toward the gate only when `requirements.inherit` names
its package, and a local top-level node declared into a package a dependency owns without
`overlay: true` fails with `ERR_DEPENDENCY_PACKAGE_NOT_OWNED`. Kotlin builds inherit all of this. See
[`metadata-dependencies.md`](../features/metadata-dependencies.md).

**Spring runtime.** `metaobjects:generate` ships `.metaobjects/deps.lock.json` and
`.metaobjects/deps/**` as resources (target path `.metaobjects`) when the project has a lock, and
the Spring application loader reads them off the classpath: when `classpath:.metaobjects/deps.lock.json`
exists, each snapshot loads before `metaobjects.metadata-sources`, so an entity that `extends` an
imported node boots with no extra configuration. It is verified exactly as at build time (hash,
`ERR_DEPENDENCY_SNAPSHOT_STALE`, `ERR_DEPENDENCY_PACKAGE_NOT_OWNED`) and an imported node stays
load-only. When the project's `config.json` is on the classpath too (the file
`metaobjects.physical-naming-config` names, else `classpath:.metaobjects/config.json`), the lock is
also checked against its declared dependencies, and a config that declares dependencies with no lock
fails boot. If the lock is absent and nothing is declared, nothing changes. The Spring application
loader reads that `config.json` once and applies every project setting (`naming`, `wire`, `enums`,
`api`, `tenancy`, `rules`/`verify`, `migrate`, and `timers`) through `ProjectSettings.apply`,
identically to on-disk loads; a missing configured location, unreadable file, malformed JSON, or
invalid setting value fails startup naming the file and setting.

**Dependency drift.** `mvn metaobjects:verify -Dmeta.verify.mode=deps` is `meta deps check`: it
re-resolves each declared dependency's `path`, reads the publisher's `metaobjects.pkg.json`, hashes the
artifact and reports `current`, `drifted` or `unresolved` per dependency; the last two fail the build
with `ERR_DEPENDENCY_UPSTREAM_DRIFT`. It loads no model, writes nothing, and is not part of the default
gate set because it needs the publisher reachable. An `npm`, `python`, `maven` or `nuget` dependency is found by the Node
tool, so it reports `unresolved` here: run `meta deps check` for it.

### Custom providers (optional)

When the project needs a subtype or an attribute the core does not ship, write a class
implementing `com.metaobjects.registry.MetaDataTypeProvider` (public, with a public no-arg
constructor) and name it explicitly. The loader composes the full metamodel provider set plus
exactly the providers you name; **listing a class in `META-INF/services` does not add it to
the loader**, so a jar on the classpath cannot change the vocabulary by accident.

```java
package com.acme.vocab;

public final class AcmeVocabulary implements MetaDataTypeProvider {
    public static final class PickerLayout extends MetaLayout {
        public PickerLayout(String name) { super("picker", name); }
    }
    @Override public String getProviderId() { return "acme-vocabulary"; }
    // JVM provider ids: field-types and layout-types register those types.
    @Override public String[] getDependencies() { return new String[] {"field-types", "layout-types"}; }
    @Override public void registerTypes(MetaDataRegistry registry) {
        registry.registerType(PickerLayout.class, def -> {       // a new subtype: layout.picker
            def.type("layout").subType("picker").inheritsFrom("layout", "base");
            def.optionalAttributeWithConstraints("displayField").ofType(StringAttribute.SUBTYPE_STRING).asSingle();
        });
        registry.extendType(StringField.class, def -> {          // optional attrs on field.string
            def.optionalAttributeWithConstraints("searchable").ofType(BooleanAttribute.SUBTYPE_BOOLEAN).asSingle();
            def.optionalAttributeWithConstraints("valueLabels").ofType(StringAttribute.SUBTYPE_STRING).asArray();
        });
    }
}
```

Wire it in the plugin configuration, with the provider's module on the plugin's classpath (a
project dependency or the plugin's `<dependencies>`; a provider in the same module is not yet
compiled at `generate-sources`):

```xml
<configuration>
  <providers>
    <provider>com.acme.vocab.AcmeVocabulary</provider>
  </providers>
</configuration>
```

`metaobjects:generate` (with its docs generators), `metaobjects:verify`, `metaobjects:fmt` and
`metaobjects:editor` all load it. A Spring Boot app declares the provider as a
`MetaDataTypeProvider` bean and the auto-configured loader composes it. Code that loads the
model itself passes it on the options:
`LoaderOptions.create(false, false, true).setProviders(List.of(new AcmeVocabulary()))`, which
composes through `RegistryManifest.composeLoaderRegistry(extras)`. Raw
`MetaDataRegistry.compose(...)` composes only the explicit list, skips spec scoping, and is
for internal and test partial sets.

Composition fails with the same stable codes as every other port (`ERR_PROVIDER_DUPLICATE_ID`,
`ERR_PROVIDER_MISSING_DEPENDENCY`, `ERR_PROVIDER_DEPENDENCY_CYCLE`). If another port's tools load the same metadata, that port needs its own copy of the
provider (same id, same vocabulary); a provider registered in one language is invisible to
the others. Full contract and
the other languages' versions: [`../features/extending-with-providers.md`](../features/extending-with-providers.md).

## Generate

Run `mvn compile` (runs the `generate` goal bound to `generate-sources`):

```bash
mvn compile
```

Or run the codegen goal alone:

```bash
mvn metaobjects:generate
```

The generators write the DTO records, the Spring controller, the repository and the filter
allowlist under `target/generated-sources/java`, which Maven compiles with your code.

**Select objects.** `mvn metaobjects:generate -Dmeta.entities=Program,Week` (or
`<entities>Program,Week</entities>` in the plugin `<configuration>`) regenerates only those
objects' files: comma-separated short object names, the selection TypeScript's
`meta gen Program Week` and the `--entities` flag in Python and C# make. Only per-object output
narrows. A file built from the whole model (a validator registry, the report export writer,
the class-binding provider, a package's wire support classes) still renders from the whole model
and is byte-identical to an unnarrowed run. A narrowed run deletes no orphaned file and keeps
the manifest entry of every file it did not write; run without the property to sweep. Two
refusals fail the goal: a blank selection (`mvn metaobjects:generate: meta.entities names no
object.`) and a name that matches no object (`... meta.entities names 'X', which matches no
object in the metadata.`). Each generator's `<filters>` apply on top. Unlike the selection, a
generator's `<filters>` narrow its whole-model files too, since they configure that generator.
Through 8.2.x the `codegen-spring` and `codegen-kotlin` generators ignored `<filters>`; from
8.3.0 they honour them, so a pom whose filters were inert now generates less.

**Large models.** The loader gives initialization 30 seconds by default. A model large enough
to need longer sets `-Dmeta.loaderTimeoutMs=120000` (or `<loaderTimeoutMs>` in the plugin
`<configuration>`). Outside Maven, the same setting is `LoaderOptions.setInitTimeoutMs`, the
loader argument `initTimeoutMs`, or the system property `metaobjects.loader.initTimeoutMs`.
The timeout error names all three.

### Without Maven (Ant, Gradle, plain `java`)

A project that does not build with Maven runs the Java generators from a runnable jar:
`metaobjects-codegen-spring-<version>-cli.jar`, published to Maven Central beside the plain
jar with the classifier `cli` (from 8.3.6). It holds the generators and everything they need,
so it is the only file to fetch. It needs a JDK 21 or later, because it checks the syntax of
the Java it writes with `javac`.

Hand it the model as one file (from any port's CLI, or `meta export --out build/meta.json`):

```bash
java -jar metaobjects-codegen-spring-8.4.1-cli.jar gen \
  --model build/meta.json --generators names,value-object,dto --out src-gen
```

It runs the same generators the same way as `mvn metaobjects:generate` (the generator list,
the `requires` check, the model refusals, the settings in `.metaobjects/config.json`, the
codegen hash manifest, writing only changed bytes, and refusing to overwrite a hand-edited
file). The same model and generators give byte-identical files both ways.

| Option | Meaning |
|---|---|
| `--model <file>[,<file>...]` | the model: canonical JSON or YAML, one or more files. Required |
| `--generators <a,b,...>` | the generators to run, by the stable names `--list` prints or by class name. Required. Like `<generators>` in a pom, it is the complete list |
| `--out <dir>` | every generator's `outputDir` (default `src/main/java`) |
| `--project <dir>` | the project root: `.metaobjects/config.json` is read there, the hash manifest is kept under its `.metaobjects/.gen-state/.hashes/`, and relative paths resolve against it (default: the current directory) |
| `--arg key=value` / `--arg <name>.key=value` | a generator arg (the pom's `<args>`) for every generator, or for the generator `<name>` only. Repeatable |
| `--entities <A,B,...>` | regenerate only these objects, as `-Dmeta.entities` does |
| `--allow-unmet-requires` | warn rather than fail when a generator's required generator is not in the list |
| `--lax` | load without strict metadata provenance |

`java -jar ... --list` prints each generator's name, what it writes, and which generators it needs beside it. The
exit code is 0 on success, 1 when the model or the run fails, and 2 for a usage error. A file
it refuses to overwrite because someone edited it is a warning naming the file, as in Maven.
It does not fail the run.

**Constants.** `names` writes `<Entity>Names` (the object, field and physical names, below) and nothing else
in the list needs to come with it. `dto` needs `value-object` beside it: a DTO uses the record
that generator writes for each value object, and a model with no value object gets no file
from it. A shared `field.enum` (a root-level abstract one that fields `extend`) is written by
`dto` as one Java `enum` per package. An inline enum is nested in its DTO.

**Compiling the output.** `<Entity>Names` and the shared enums compile with nothing on the
classpath. The DTO records need `com.fasterxml.jackson.core:jackson-annotations` and
`jakarta.validation:jakarta.validation-api`. The `<Entity>Patch` that `dto` writes beside each
DTO also needs `jackson-databind` and the helper classes in
`com.metaobjects.generator.spring.runtime`, which ship in the plain
`com.metaobjects:metaobjects-codegen-spring` jar (put it on the compile classpath, or pass
`--arg dto.runtimePackage=<your package>` and keep copies of those classes there).

**Ant.** Fetch the jar (by hand, or with Ivy:
`<dependency org="com.metaobjects" name="metaobjects-codegen-spring" rev="8.4.1"><artifact name="metaobjects-codegen-spring" type="jar" maven:classifier="cli"/></dependency>`)
and call it from a target that runs before `javac`:

```xml
<target name="constants">
  <java jar="lib/metaobjects-codegen-spring-8.4.1-cli.jar" fork="true" failonerror="true">
    <arg value="gen"/>
    <arg value="--project"/><arg file="${basedir}"/>
    <arg value="--model"/><arg value="build/meta.json"/>
    <arg value="--out"/><arg value="src-gen"/>
    <arg value="--generators"/><arg value="names,value-object,dto"/>
  </java>
</target>
```

Commit `.metaobjects/.gen-state/.hashes/` as a Maven project does. It is how the next run, on
any machine, tells its own output from a hand edit. The jar runs the Java generators only.
Kotlin generators and the `verify`, `init`, `eject` and `fmt` goals still need Maven. A run
that names only some of the generators that write into a directory removes stale files of
the generators it ran, never another generator's, so two Ant targets may share one `--out`.

## Verify

Fail with the stale files named when the model moved and nobody regenerated:

```bash
mvn metaobjects:verify
```

It regenerates in memory and compares: change `src/main/metaobjects/` without
regenerating and the build exits 1 with `generated code is stale` and a `[content-differs]` line
per file; `mvn metaobjects:generate` (or `mvn compile`) and it is green again. The same goal also
runs the requirement gate. Add it to your CI after `mvn compile`.

Schema migrations are not an OMDB concern — write them in your own tool (Flyway,
Liquibase) handed the schema `meta schema` prints, or with the Node reference helper
(`@metaobjectsdev/cli migrate`), then apply the resulting DDL to the database OMDB
connects to (ADR-0015 Amendment 2). OMDB itself is pure data-access; the former
runtime auto-create path was removed per ADR-0015.

## Use

OMDB reads the same metadata at runtime and drives CRUD; no per-entity ORM
boilerplate.

`codegen-spring`'s only entity-shaped output is the immutable `<Entity>Dto`
record — it generates no typed entity POJO. (A typed `MetaObjectAware` class
is available separately, from `JavaObjectCodeGenerator`'s flavored codegen —
see [Serializing generated objects](#serializing-generated-objects) below.)
OMDB drives CRUD against the loaded metadata plus generic `ValueObject`
instances, and its API is connection-first (you pass an `ObjectConnection` to
each call):

```java
import com.metaobjects.loader.MetaDataLoader;
import com.metaobjects.manager.ObjectConnection;
import com.metaobjects.manager.QueryOptions;
import com.metaobjects.manager.db.ObjectManagerDB;
import com.metaobjects.manager.exp.Expression;
import com.metaobjects.object.MetaObject;
import com.metaobjects.object.value.ValueObject;

import org.sqlite.SQLiteDataSource;

import java.nio.file.Path;
import java.sql.Connection;
import java.sql.Statement;
import java.util.Collection;
import java.util.Map;

public class App {
    public static void main(String[] args) throws Exception {
        MetaDataLoader loader = MetaDataLoader.fromDirectory(
            "app", Path.of("metaobjects"));

        SQLiteDataSource ds = new SQLiteDataSource();
        ds.setUrl("jdbc:sqlite:blog.db");
        try (Connection c = ds.getConnection(); Statement st = c.createStatement()) {
            st.execute("CREATE TABLE IF NOT EXISTS authors (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, bio TEXT)");
        }

        ObjectManagerDB om = new ObjectManagerDB();
        om.setDataSource(ds);
        om.setDriverClass("com.metaobjects.manager.db.driver.SQLiteDriver"); // or PostgresDriver / MySQLDriver
        om.init();

        MetaObject author = loader.getMetaObjectByName("acme::blog::Author");

        ObjectConnection oc = om.getConnection();
        try {
            oc.setAutoCommit(false);

            // CREATE — a generic ValueObject typed by the Author MetaObject
            ValueObject row = (ValueObject) author.newInstance();
            row.setString("name", "Ada");
            om.createObject(oc, row);
            oc.commit();

            // QUERY — all rows, or filtered via an Expression
            Collection<?> all = om.getObjects(oc, author, new QueryOptions());
            ValueObject match = (ValueObject) om.getObjects(
                    oc, author, new QueryOptions(new Expression("name", "Ada")))
                .iterator().next();

            // LOAD by primary key — re-reads the row into the object
            om.loadObject(oc, match);

            // FILTERED UPDATE — one statement; returns the rows written. A guarded change puts
            // the value you expect in the Expression: 0 means no row held it.
            int renamed = om.updateObjects(oc, author,
                    new Expression("name", "Ada"), Map.of("name", "Ada Lovelace"));
            oc.commit();
        } finally {
            om.releaseConnection(oc);
        }
    }
}
```

Spring wiring lives in `metaobjects-core-spring`; declare an `ObjectManagerDB`
bean with the Spring `DataSource` and let Spring inject it into your services.

## FR-004 — render engine

```java
import com.metaobjects.render.*;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;

Provider provider = new FilesystemProvider(Path.of("./prompts"));

Map<String, Object> payload = Map.of(
    "displayName", "Ada",
    "postCount", 12L,
    "posts", List.of(Map.of("title", "Hello")));

// RenderRequest is a record (template, ref, payload, provider, format, verify, maxChars);
// pass a null template for a provider-resolved ref, and null verify/maxChars.
// render() is an instance method.
String out = new Renderer().render(
    new RenderRequest(null, "lobby/welcome", payload, provider, "xml", null, null));
```

`Verify.check(templateText, fields, options)` returns a `List<VerifyError>` (empty
= no drift) — it cross-checks a template's variables against its declared payload
field tree (`List<PayloadField>`), flagging any variable absent from the payload
(`ERR_VAR_NOT_ON_PAYLOAD`), unresolved partials, and unused required slots. Wire it
into a Maven test (e.g. a JUnit assertion in the `test` phase).

## Generators

This table is **complete**: it lists every generator in Java's
`com.metaobjects.generator.GeneratorRegistry`, and a test fails if the registry gains one
this page does not name. There is no default suite on the JVM — `<generators>` in the pom
is the complete list, one `<generator>` entry per generator you want, documentation
included, and nothing it does not name is written (ADR-0034 Amendment 9) — so a generator
missing from this page is one an adopter has no way to discover.

The **stable name** is the cross-port spelling pinned in
`fixtures/generator-registry-conformance/registry.json`; the same concept carries the same
name in every port.

| Stable name | Generator | Module | Output |
|---|---|---|---|
| `routes` | `SpringControllerGenerator` | `metaobjects-codegen-spring` | One `<Entity>Controller.java` per writable entity (`source.rdb @kind="table"`). Spring Boot 3.x / Spring Web MVC. Five CRUD endpoints (GET list / GET by id / POST / PATCH + PUT / DELETE) matching the cross-port [REST API contract](../features/api-contract.md). `?sort`, `?limit/?offset`, `?withCount=1` envelope, 404 + 400 envelopes per the contract. Filter operators (`eq/ne/gt/gte/lt/lte/in/like/isNull`) ship via the generated `<Entity>FilterAllowlist` + the runtime `FilterParser`, wired directly into the list handler. |
| `dto` | `SpringDtoGenerator` | `metaobjects-codegen-spring` | One `<Entity>Dto.java` per entity as a Java `record`. Wrapped-primitive components (`Long`, `Integer`, `Boolean`) so missing JSON properties deserialise to `null`. Currency = `Long` (integer minor units cross-port invariant). Used as both request and response body. |
| `repository` | `SpringRepositoryGenerator` | `metaobjects-codegen-spring` | One `<Entity>Repository.java` per writable entity as a hand-stubbed Java `interface` the consumer implements with their preferred persistence layer (Spring Data JPA / jOOQ / plain JDBC — all out of MetaObjects' concern). Nests the `SortClause` record the controller calls into. |
| `filter-allowlist` | `SpringFilterAllowlistGenerator` | `metaobjects-codegen-spring` | One `<Entity>FilterAllowlist.java` per writable entity: the filterable field set plus the operator set permitted per field, gated by field subtype (FR-009 §5, identical across ports). Only `@filterable: true` fields appear. Emitted even when no field is filterable (with empty constants), so the generated controller delegates to it unconditionally. |
| `value-object` | `SpringValueObjectGenerator` | `metaobjects-codegen-spring` | One Java `record` per concrete `object.value` and per sourceless `object.projection`, in the value object's own package. It carries jakarta bean-validation constraints plus `@Valid` on nested members, so a VO jsonb column POSTs and PATCHes with validation cascading to depth ≥ 2. It is THE Java type for the value object (ADR-0056): `<Entity>Dto` / `<Entity>Patch` bind to it, a render helper takes it, and a response parser returns it. The template tier declares no copy, so it needs this generator in the same run. |
| `service` | `SpringServiceGenerator` | `metaobjects-codegen-spring` | Per metadata package with a declared `operation.command` / `operation.query` (ADR-0066): `<Stem>Bodies<A>` (the interface you implement, one method per operation), `<Stem>Policy<A>` (the permission point, when an operation asks one) and the generated `<Stem>Service<A>`, which asks the policy and then calls the body. Declared operations only: derived CRUD stays on `routes`, and an operation that needs the service layer the JVM does not have yet (`@transitions`, a command answering its target's row) is refused at generation. Needs `dto` (which needs `value-object`) in the run: a keyed query answers `<Entity>Dto`. See [Declared operations](#declared-operations--service-and-service-routes). |
| `service-routes` | `SpringServiceRoutesGenerator` | `metaobjects-codegen-spring` | One `<Stem>ServiceRoutes<A>` `@RestController` per package `service` covers, mounting each declared operation at its `binding.rest` method and path under `/api`: it reads and validates the input, resolves the actor through your `Actors<A>`, and calls `<Stem>Service`. Needs `service` in the run. |
| `names` | `SpringNamesGenerator` | `metaobjects-codegen-spring` | One `<Entity>Names.java` per object, value objects and reports included — `public static final` constants for its short name, its full name and its field names, and for one a table or view holds its physical names (table/view name, schema, per-field columns). An abstract object gets one only when it has its own table or a stored object extends it. See "`<Entity>Names`" below. |
| `rules-names` | `SpringRulesNamesGenerator` | `metaobjects-codegen-spring` | The names of the business rules as constants: `<Api>Operations.java`, `<Entity>Rules.java`, and per package `RulePermissions.java` and `RuleErrorCodes.java`. Nothing for a model without lifecycles or operations. See [The business-rules names](#the-business-rules-names--rules-names). |
| `requirement-tests` | `JUnitRequirementTestsGenerator` | `metaobjects-codegen-spring` | Per metamodel package that holds a tested requirement, two files in `testPackage`: `Requirements_<pkgKey>_Witnesses.java` (an interface with one default member per non-skipped test, failing with `unimplemented requirement: ...`) and `Requirements_<pkgKey>_Test.java` (one JUnit Jupiter `@Test` per requirement, calling that member on your `witnessClass`; a planned or retired requirement is `@Disabled`). Args: `testPackage` and `witnessClass` (required), `grain` (`concern` or `member`), `filter` and `renderer` (class names on your project classpath), `warnUncovered`. Your test classpath needs `org.junit.jupiter:junit-jupiter-api`. A model with no requirement writes nothing. See "Requirement tests" below. |
| `security-tests` | `JUnitSecurityTestsGenerator` | `metaobjects-codegen-spring` | One `GeneratedSecurityTest.java` (JUnit Jupiter) in `testPackage` proving over Spring `MockMvc` and `RequestMappingHandlerMapping` (with zero MetaObjects imports) that every guarded route answers `401` with no actor, `403` without its named permission, non-`401`/`403` with it, `400 limit_too_large` above `maxLimit` on paginated list routes, and that every route in `RequestMappingHandlerMapping.getHandlerMethods()` is declared in the model or listed in `harness.allow()`. Args: `testPackage` (default `security`), `harnessClass` (default `<testPackage>.SecurityHarness`), `apiPrefix` (default `/api`), `expose`, `surface`. Ejectable. |
| `shared-model` | `SharedModelGenerator` | `metaobjects-codegen-base` | FR-023 publishing: writes `<name>.metaobjects.json` (the shared model artifact) and `metaobjects.pkg.json` (its manifest) into `outputDir`, from the top-level nodes your `include` (and optional `exclude`) scope selects out of `files`. Args: `outputDir`, `name`, `include` and `files` (comma-separated paths, resolved against the module basedir) are required; `version` is optional and defaults to the Maven project's `<version>`. A selection that is empty, not closed over `extends` and reference attributes, or that uses vocabulary outside the core set is refused with the reason, and nothing is written. See "Publishing a shared model" below. |
| `entity` | `JavaObjectCodeGenerator` | `metaobjects-codegen-base` | Flavor-selected via the `flavor` generator arg (`com.metaobjects.generator.direct.object.javacode`). `flavor=pojoAware` emits `class <Name> extends PojoObject` — a concrete `MetaObjectAware` class whose inherited `getMetaData()` back-reference breaks a default Jackson/Gson mapper (see [Serializing generated objects](#serializing-generated-objects) below). `flavor=valueObject` emits a map-backed `class <Name> extends ValueObject` instead. Either flavor also emits a self-registering `ObjectClassBindingProvider`. It writes no `<Name>Extractor`: list `extractor` for those (8.0 wrote them from `entity` when no `extractor` was listed; see [the migration](../features/migrations/docs-are-generators.md#java-and-kotlin)). For a plain default-Jackson-friendly type, use the `codegen-spring` record surface instead — never `pojoAware`. |
| `output-parser` | `SpringOutputParserGenerator` | `metaobjects-codegen-spring` | One `<Template>Parser` per **responding** `template.prompt` (ADR-0052: one carrying `@responseRef`) — a Jackson-backed throw-only parser returning the `@responseRef` value object's own record (ADR-0056). FR-006 / ADR-0010; the Java sibling of TS's `outputParser()`. See [FR-006 — response parsing](#fr-006--response-parsing) below. |
| `output-prompt` | `SpringOutputPromptGenerator` | `metaobjects-codegen-spring` | One `<Template>ResponseFormat` per responding `template.prompt` — a static `renderFormat()` / `renderFormat(PromptOverrides)` pair emitting the output-format prompt fragment (FR-010). The reply's syntax comes from `@responseFormat`, never `@format` (which is the syntax of the rendered prompt BODY). |
| `render-helper` | `SpringRenderHelperGenerator` | `metaobjects-codegen-spring` | One `<Template>RenderHelper` per `template.output`, wrapping the JVM `Renderer` with a typed `render(payload, provider)`. `@kind: document` renders `@textRef` to a `String`; `@kind: email` renders subject + html (+ optional text) into an `EmailDocument`. **It also runs the mustache↔payload drift check at BUILD time** — an unresolvable text, or one with a non-warning `Verify` error, fails the build rather than emitting. |
| `extractor` | `ExtractorCodeGenerator` | `metaobjects-codegen-base` | One `<Name>Extractor` per concrete object, wrapping the runtime tolerant extract and turning dirty LLM text into a fully-typed flavored object graph (nested objects + arrays-of-objects populated) in one call. Args: `outputDir`, and the `pkgPrefix` / `pkgSuffix` / `namePrefix` / `nameSuffix` your `entity` generator uses; give it the same `<filters>` too. Needs `entity` with a concrete `flavor` in the same run, since an extractor casts to the flavored class. It names `MetaObjectExtractor` (in `metaobjects-om`) by FQN string only, so `codegen-base` keeps no compile dependency on `om` — the reference resolves on the consumer's classpath. |
| `report-export` | `SpringReportExportGenerator` | `metaobjects-codegen-spring` | Standalone export of a served report (`?format=csv\|json\|xml`, see [Report export](#report-export)): one `<R>Export` per served report beside its controller (columns in derived-field order, wire-form cells, `MAX_ROWS`, `csv(rows)` and `xml(rows)`) and one shared `ReportExportWriter` (CSV quoting, CRLF, the `EXPORT_CSV_BOM` constant, the formula-injection guard, XML over JDK StAX; no new dependency, Jackson is already there). Args: `outputDir` (required), `maxRows` (default `100000`), `xmlNulls` (`empty`, the default, or `nil`), `csvBom` (default `false`) and `writerPackage` (default: the package prefix the served reports share, else `export`). Never implied by a library. Ejectable. |
| `trace-helper` | `LlmTraceHelperGenerator` | `metaobjects-codegen-spring` | One `<Entity>TraceHelper` per concrete entity that transitively `extends` `metaobjects::ai::LlmCallBase` **and** nests a `template.prompt` carrying `@responseRef` — a static `record<Entity>(...)` that extracts the typed response, builds the `LlmCallBase` trace row, and persists it. Emits nothing for any other entity. |
| `template` | `TemplateScopeGenerator` | `metaobjects-codegen-base` | The generic Mustache primitive: walk the model by a named `scope`, render one shared template per walk result, write each file. The declarative alternative to writing a generator class — see [Declarative template-codegen](#declarative-template-codegen-templatescopegenerator) below. It renders through `render.templategen.TemplateGenerator`, the byte-pinned cross-port factory; that factory takes a walk callback and is not itself a `Generator`, so `TemplateScopeGenerator` is the class a pom names. |
| `api-docs` | `JavaApiDocsGenerator` | `metaobjects-codegen-spring` | The Java SDK api reference: one page per entity, value object, projection, served report and template, an index and `AGENT-API.md`, under `<outputDir>/<apiSubDir>`. A `<generator>` entry like any other, run by `metaobjects:generate` and checked by `metaobjects:verify`. Args: `outputDir` (required; give it generated files only, since `verify` compares the whole tree), `apiSubDir` (default `api/java`), `layout` (`flat`, the default, or `package`), `projectName` (the agent page's header label, default `project`) and `modelBaseUrl` (absolute base for the links to the model pages; with none set the pages carry no `Model / metadata` link, since nothing writes a page for it to point at). The `metaobjects:docs` goal was removed in 8.1.0 ([migration](../features/migrations/docs-are-generators.md#java-and-kotlin)). Ejectable: the copy takes the page IR, the builder, the renderer, the page paths and the page templates with it. |
| `plantuml` | `PlantUMLGenerator` | `metaobjects-codegen-plantuml` | **Deprecated — removed in Maven 8.5.0.** One PlantUML class diagram of the object model (`outputDir`, `outputFilename`; `showAttrs`, `showFields`, `showAbstracts`, `drawKeys`, `drawRefs` choose what is drawn). Prints one warning per run; use `docs-site` (`DocsSiteGenerator`) for model diagrams instead (`docs-site` builds an interactive HTML model explorer and does not write a plain `.puml` file). Ejectable (`mvn metaobjects:eject -Dnames=plantuml` takes `PlantUMLWriter` with it; an ejected copy belongs to your project and does not warn). |
| `metamodel-docs` | `MetamodelDocsGenerator` | `metaobjects-codegen-base` | The reference of the built-in metamodel as Markdown: `INDEX.md`, `providers.md` and one `types/<family>.md` per type family, rendered from the shared `templates/metamodel/` Mustache set over the build's own registry, so every port writes the same pages. Args: `outputDir` (required, generated files only), `subDir` (default `metamodel`; empty writes at the root) and `metamodelTemplateDir` (a directory holding `metamodel/<page>.mustache` that win over the packaged ones; a same-path resource earlier on the classpath does too). Reads no model objects. Ejectable: the page data and templates stay in the package. |
| `requirements` | `RequirementsGenerator` | `metaobjects-codegen-base` | The requirement ledger as `requirements.toon`, for tools, rendered from the shared `templates/requirements/` Mustache page over the model's docs view, so every port writes the same bytes (`fixtures/docs-page-conformance/`). People read the ledger in the explorer (`docs-site`); no port writes a human `requirements.md`. Args: `outputDir` (required, generated files only), `subDir` (default empty: the root) and `templateDir` (a directory holding `requirements/<page>.mustache` that win over the packaged ones). No `requirement.*` node, no file. Ejectable: the page data and templates stay in the package. |
| `agent-docs` | `AgentDocsGenerator` | `metaobjects-codegen-base` | Pages written for a coding agent, from the shared `templates/agent/` Mustache pages over the docs view: `agent/requirements.md` (the node index and the ledger) and the model-only `agent/schema.md` (tables, views, relationships and enums, without the SQL types, defaults, indexes and checks only the TypeScript migration engine knows). `agent/ui.md` stays a TypeScript page. Byte-identical to the TypeScript pages (`fixtures/docs-page-conformance/`). Args: `outputDir` (required, generated files only), `subDir` (the directory the pages land in, default `agent`; `llm` writes `llm/schema.md`, empty writes at the root, as in every port) and `templateDir` (`agent/<page>.mustache` and `requirements/<page>.mustache` overrides). The schema page says to change the schema with `meta migrate` when `.metaobjects/config.json` sets `migrate.dialect`. No requirement, no requirement page; no table and no view, no schema page. Ejectable. |
| `docs-site` | `DocsSiteGenerator` | `metaobjects-codegen-base` | The model explorer, with no Node: under `<outputDir>/<subDir>` (default `site`) it writes the explorer app (`index.html` and `assets/`, the same bytes in every port), `explorer.json` (the docs view, built from the model this run loaded; byte-identical to TypeScript's for the same inputs, gated by `fixtures/explorer-conformance/`), `explorer-model.js` and `explorer-stamp.js`. Each object lists the files generated for it (`generatedBy`, `sourceNode`): this execution's, and what the committed hash manifest records for the module's other `<execution>`s. The execution builds the site after every other generator it runs, so `metaobjects:verify` renders the lists the write run wrote. Args: `outputDir` (required), `subDir`, `title` (default: the module directory's name), `stamp` (footer text, default none), `prompts` (a directory of prompt `.mustache` sources beside the metadata and `templates/`), `verifyFile` (a `verify --format json` payload from the Node CLI, for the requirement verdicts; without it the requirement tree shows claims but no verdicts), `routesFile` (the routes the application mounts, `[{ node, method, path }]` with `node` a resolution key; without it no node lists routes) and `genStateDir` (default `.metaobjects/.gen-state`; read only when the generator runs outside `metaobjects:generate` and `metaobjects:verify`). An owned theme under `codegen/docs-site/` (`assets/explorer.css`, `assets/explorer.js`, `templates/explorer-*.mustache`) wins over the packaged one. Not ejectable: the builder is engine, the theme is what you own. The page-per-screen static export and the classic site stay TypeScript's. |
| `html-docs` | `MetaDataHtmlDocumentationGenerator` | `metaobjects-codegen-base` | **Deprecated — removed in Maven 8.5.0.** One HTML page describing the registered metamodel types (`outputDir`, `outputFilename`). Prints one warning per run; use `metamodel-docs` (`MetamodelDocsGenerator`) instead. Ejectable (`mvn metaobjects:eject -Dnames=html-docs` takes `MetaDataHtmlDocumentationWriter` with it; an ejected copy belongs to your project and does not warn). |
| `ai-docs` | `MetaDataAIDocumentationGenerator` | `metaobjects-codegen-base` | **Deprecated — removed in Maven 8.5.0.** The same type reference as JSON, laid out for an AI reader (`outputDir`, `outputFilename`). Prints one warning per run; use `metamodel-docs` (`MetamodelDocsGenerator`) instead. Ejectable (`mvn metaobjects:eject -Dnames=ai-docs` takes `MetaDataAIDocumentationWriter` with it; an ejected copy belongs to your project and does not warn). |
| `json-schema` | `MetaDataFileJsonSchemaGenerator` | `metaobjects-codegen-base` | A JSON Schema that validates metadata files, built from the type registry (`outputDir`, `outputFilename`). Ejectable: the copy takes `MetaDataFileSchemaWriter` with it. |

The `mustache` generator (`MustacheTemplateGenerator`, module `metaobjects-codegen-mustache`) was
removed in 1.3.0: a pom that names it fails with a `ClassNotFoundException`. Use `template`, its
replacement.

**Retiring in Maven 8.5.0: `html-docs`, `ai-docs` and `plantuml` (ADR-0034 Amendment 13).**
In the 8.4 line all three keep producing the exact same files as before and print one warning
line per configured generator in each run; their Java classes are annotated
`@Deprecated(since = "8.4.2", forRemoval = true)`. Replace `html-docs` and `ai-docs` with
`metamodel-docs` (`com.metaobjects.generator.MetamodelDocsGenerator`), which writes Markdown
reference pages (`INDEX.md`, `providers.md`, `types/<family>.md`) for both people and agents.
Replace `plantuml` with `docs-site` (`com.metaobjects.generator.DocsSiteGenerator`), which draws
the model's diagrams in its offline HTML model explorer; **`docs-site` does not write a plain
`.puml` file**. Projects that need to keep the old output past 8.5.0 can eject any of the three
with `mvn metaobjects:eject -Dnames=html-docs|ai-docs|plantuml` before upgrading: an ejected
copy belongs to the project and does not warn.

Wire any generator via the Maven plugin's `<generator>` entry pointing at its class.
Every one is independently configurable; the typical starting set is
`SpringControllerGenerator` + `SpringDtoGenerator` + `SpringRepositoryGenerator` +
`SpringFilterAllowlistGenerator` + `SpringValueObjectGenerator` (controller, DTO and
repository, plus the filter allowlist the controller reads and the value-object records a DTO
carries).

**Extractors are their own entry.** `ExtractorCodeGenerator` is the one generator that
writes `<Name>Extractor` classes, as in the other four ports: the pom lists it, or none are
written. Give it the `entity` entry's `outputDir`, naming args and `<filters>`, so each
extractor lands beside its class. A pom with more than one `entity` entry lists one
`extractor` entry per `entity` entry. Through 8.0, `entity` wrote them itself when no
`extractor` was listed; that was output no entry declared, and 8.1.0 removed it
(ADR-0034 Amendment 9).

**`<filters>` name globs.** A generator's `<filters>` take the `scope` pattern grammar:
`*` stays inside one `::` segment, a whole segment `**` spans packages, anything else is
literal (`@` and `?` were wildcards through 8.1.x and no longer are). A `!` prefix excludes.
A pattern that selected objects before 8.2.0 and now selects fewer fails generation naming
the pattern and its `**` replacement, so output cannot vanish silently. Upgrade:
`acme::*` becomes `acme::**` wherever it must reach nested packages. `acme::*Store` keeps
matching direct children as `acme::*Store`; nested children need `acme::**::*Store` as a
second entry. `@` becomes `*`.

### Declared operations — `service` and `service-routes`

A declared operation (`operation.command` or `operation.query` under an `api.operational`,
ADR-0066) is mounted by these two generators. The generated code holds the order of the checks
and you hold the bodies:

1. The route reads the input: the query string of a GET or DELETE, else the JSON body. A keyed
   operation's key comes from its path and replaces the input member that borrows it.
2. An undeclared key answers `400 {"error": "unknown_fields"}`; a failed constraint answers
   `400 {"error": "validation", "issues": [...]}`.
3. The service asks your `<Stem>Policy` (`allows(PermissionRequest)`) unless the operation is
   `@public`; a refusal answers `401 {"error": "unauthenticated"}` when no actor is present and
   `403 {"error": "forbidden"}` when an actor is present (ADR-0066 Amendment 1).
4. Your body runs. `ctx.refuse(code)` answers one of the operation's `@errors` as 409;
   `ctx.notFound()` answers 404. A command with no `@outputRef` answers 204.

```java
NotesService<Actor> service = new NotesService<>(bodies, policy);
NotesServiceRoutes<Actor> routes = new NotesServiceRoutes<>(service,
        request -> actorFrom(request), objectMapper, validator);
```

Register the routes object as a bean (or build it in a `@Configuration`) with Spring's
`ObjectMapper` and `Validator`.

### Guarded CRUD routes (`api.guard: required`)

`mvn metaobjects:init` writes `"api": { "guard": "required" }` into `.metaobjects/config.json`.
Under `api.guard: required` (ADR-0066 Amendment 1):

- Every generated `<Entity>Controller<A>` (entities, M:N traversals, read-only projections,
  view-backed reports, and TPH bases/subtypes) injects the package's `<Stem>Policy<A>` (emitted by
  `SpringServiceGenerator`, even when the package declares no operations) and `Actors<A>` (emitted
  per package by `SpringControllerGenerator` and `SpringServiceRoutesGenerator`). The Spring
  context fails to start until both beans are registered.
- Every derived CRUD route asks `<Stem>Policy` for `<package>.<Entity>.<verb>` (`PUT` asks
  `update`, M:N traversal asks the target's `list`, projections/reports ask under their own names
  with write verbs answering `405 method_not_allowed` before any permission check, TPH subtypes
  ask under their own concrete names), passing the permission name and actor with no row. Refusal
  answers `401 {"error": "unauthenticated"}` when no actor is present and `403 {"error": "forbidden"}`
  when an actor is present.
- `mvn metaobjects:generate` requires `SpringServiceGenerator` (`service`) in the same
  `<generators>` list alongside `SpringControllerGenerator` (`routes`) when `api.guard: required`.
- Existing projects without `api.guard` keep open routes and receive the non-failing
  `WARN_ROUTES_UNGUARDED` advisory from `mvn metaobjects:verify`; explicit `"api": { "guard": "open" }`
  silences it. Gated by `fixtures/api-contract-conformance/guarded/` in the generated lane.
- With `tenancy` set in `.metaobjects/config.json`, every generator that writes data access refuses to run: this port
  does not scope generated data access to a tenant yet ([tenant scoping](../features/tenancy.md#other-languages)).
- An `object.entity` with `@appendOnly: true` (inherited via `extends`, ADR-0074) keeps its read
  and create paths; its patch DTO, update, delete and lifecycle transitions are left out, `PATCH`,
  `PUT` and `DELETE` answer `405 {"error": "method_not_allowed"}`, and `ObjectManagerDB` refuses
  update and delete at runtime ([append-only objects](../features/audit.md#append-only-objects)).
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

### Output paths and REST collection names

Every per-object file lands in the directory of its metadata package: `acme::blog::Author` is the
Java package `acme.blog` and the file `acme/blog/Author.java`, so two objects named `Note` in two
packages are two files. Two different metadata packages that would land in one directory (names
that differ only in letter case, or `a.b` beside `a::b`) are refused before any generator runs,
with `ERR_NAME_COLLISION` naming both objects. Nothing is renamed to avoid a clash. So is a REST
collection claimed twice (`ERR_COLLECTION_NAME_COLLISION`), and `mvn metaobjects:verify` runs both
refusals before it compares, so a model `metaobjects:generate` refuses cannot verify clean.

A controller's REST collection segment is the object's `@collectionName` when it declares one
(snake_cased: `CaseHistory` is `/case_history`), else the pluralizer `naming.collections` names in
`.metaobjects/config.json`, else the rule every port has always served (`/authors`). A pluralizer
applies only when the project configures one, so an unconfigured project's routes do not move.
The api-docs, report export and collision check read the same segment. Reverse finders are named
by the foreign-key field (`findByAuthorId`), so a collection name does not change them. The Kotlin
generators share this rule.

### Copying a value object (`emitToBuilder`)

A generated value-object record has a static `builder()`. Set `<emitToBuilder>true</emitToBuilder>` in
the `<args>` of `SpringValueObjectGenerator` to add `toBuilder()`, a builder that starts from the
record's own values. It is off by default. A record with a component named `toBuilder` gets none.

### Shared enums and `@provided` types

A package-level abstract `field.enum` that fields extend is one top-level Java `enum`,
`<pkg>/<Name>.java`, referenced by every DTO, value-object record and output parser that
reaches it (directly or through another field). `SpringDtoGenerator` owns those files and
writes all of them. `SpringValueObjectGenerator` and `SpringOutputParserGenerator` write none
unless asked, which is what keeps a separate `outputDir` per generator from compiling two
copies of one class:

```xml
<generator>
  <classname>com.metaobjects.generator.spring.SpringValueObjectGenerator</classname>
  <args>
    <outputDir>${project.build.directory}/generated-sources/java</outputDir>
    <!-- Only when the DTO generator is NOT in this build. -->
    <emitSharedEnums>true</emitSharedEnums>
  </args>
</generator>
```

A `@provided` enum or concrete `object.value` (`@provided: true`) is never generated. Every Java
generator that references it (`SpringDtoGenerator`, `SpringValueObjectGenerator`,
`SpringRenderHelperGenerator`, `SpringOutputParserGenerator`, `SpringServiceGenerator`,
`SpringServiceRoutesGenerator`, and `JavaApiDocsGenerator`) resolves its external package from
`providedEnumPackages` (`<metaPackage>=<namespace>` entries separated by `;`) or the fallback
`providedEnumNamespace` (one namespace for every provided type), and stops at generate time,
naming both the type and its declaring metadata package, when neither resolves it. Set them once
for every generator in the plugin's `<globals>`:

```xml
<configuration>
  <globals>
    <!-- One package for every @provided enum or value object ... -->
    <providedEnumNamespace>com.acme.domain</providedEnumNamespace>
    <!-- ... or one per metadata package: <metaPackage>=<javaPackage>, separated by ';'. -->
    <providedEnumPackages>acme::common=com.acme.money;acme::geo=com.acme.geo</providedEnumPackages>
  </globals>
</configuration>
```

**What your Java value-object class must provide.** Export a `public` `record` or POJO in the
configured Java package under the declared short name that is Jackson-serializable/deserializable
for the declared field names and exposes each declared field via a public `name()` accessor,
JavaBean `getName()`/`isName()` getter, or public field `name`. The validator reads the safe member
name first (`notify_` for `notify`, as generated records name it) and falls back to the declared
name, so either works. The stock generators name an
outside class by its configured package and declared short name, so a nested Java class
(`Outer.Inner`) cannot be named; use a top-level class or your own generator. No Jakarta Validation annotations
and no MetaObjects imports are required: model validation still runs through generated Jakarta
`@Constraint` validators on consuming DTOs, value objects, and service routes. See
[Field types — Externally provided value objects](../features/field-types.md#externally-provided-value-objects-provided)
for the cross-language guide.

**If you own `value-object` or `output-parser`.** A copy ejected before 1.1.0 nests a shared or
`@provided` enum inside the value-object record (`TicketPayload.Priority`) and parses into that
nested type. The packaged generators now reference the top-level enum. The two generators must
agree, so an old copy of one beside the packaged other generates code that does not compile
whenever a response value object has a field that reaches such an enum:

| You own (ejected before 1.1.0) | Packaged | What fails to compile |
|---|---|---|
| `output-parser` | `value-object` | The parser emits `<Payload>.<Enum>.valueOf(s)` for an enum the record no longer nests. |
| `value-object` | `output-parser` | The record still nests the enum, and the parser passes the top-level shared type to the record's constructor. |

Bring every copy you own of the two to the new shape in one change. `mvn metaobjects:eject -Dlist`
prints `[owned — identical]` or `[owned — DIFFERS: N behind, M of your own]` beside each
generator. `behind` counts reference lines your copy lacks; `of your own` counts lines of your
copy the reference does not have, which includes lines a release changed, so an unedited old
copy also reads `DIFFERS`. For a copy you did not edit, re-eject it, naming only the generators
you own:

```bash
mvn metaobjects:eject -Dnames=value-object,output-parser -Dport=java -Dforce
```

`-Dport=java` is there because `output-parser` is also a Kotlin generator. `-Dforce` replaces
the copy and rewrites `codegen/pom.xml`, so review both diffs. For an edited copy, diff the new
reference against it and apply the hunks by hand, as in
[Pulling an upstream fix into your copy](../features/own-your-codegen.md#what-eject-hands-over-and-what-stays-core).
An owned `dto` copy needs nothing for this: it carries its own `Fr019SharedEnum` and asks it for
each enum's type, so it follows the new rule without a change.

### Reports

A concrete `object.report` whose read source is a `source.rdb` of `@kind: view` is served
like a keyless read-only projection. Four generators write one file each for a report `<R>`:
`dto` writes `<R>Dto` (a record, one component per derived field), `repository` writes
`<R>Repository` (`list` and `count` only, which you implement against the view),
`filter-allowlist` writes `<R>FilterAllowlist`, and `routes` writes `<R>Controller` (one
`@GetMapping`, a `@PostMapping` answering 405, no `/{id}` mapping). Every derived field with
filter operators is filterable and sortable. A DTO component that can never be null carries
`@NotNull`, as any required field does: a `count`, a measure with `@default`, a dimension
reached through `@via` whose `@of` field is required and whose every hop is an enforced belongs-to
reference over a required foreign key (the join always finds a match, so the view's `LEFT OUTER`
join never nulls the column), and in a `@spine` report a
key or `@required` column of the spine entity (`@NotNull Long programKey`).
`SpringNamesGenerator` writes `<R>Names` for it,
the view and column names included; no generator writes an entity class. `gen` fails, naming the report and the dimension or measure, when a
derived field reads a `field.object`. A report with no view source generates only its
`<R>Names`, with no view or column; an abstract one generates nothing. The contract is in
[reporting](../features/reporting.md#how-a-report-is-served).

### Report export

`GET <apiPrefix>/<segment>?format=csv|json|xml` downloads a served report's rows (the contract is
[api-contract](../features/api-contract.md#report-export), the how-to
[reporting](../features/reporting.md#exporting-a-report)). Wire the `report-export` generator to turn
it on. The Maven plugin hands the whole configured generator list to the `routes` generator
(`com.metaobjects.generator.RunAware`), which mounts the `format` branch in each report
`<R>Controller` when that list holds a `report-export` generator (`EmitsReportExport`, so an
ejected copy counts too). The branch reads its cap from `<R>Export.MAX_ROWS`, so the cap is set
once, as `maxRows` on `report-export`. A project that does not wire it gets controllers
byte-identical to today, and `?format=` is ignored like any unknown parameter.

With `?format` set the export cap (`maxRows`, default 100,000) governs and `report_too_large` never
answers; without it `reportMaxRows` (default 10,000) is untouched. The handler reads `maxRows + 1`
rows and answers `export_too_large` before writing a byte. The request side (format parsing, the
three 400 envelopes, the `Content-Disposition` and `Content-Type` values) is
`com.metaobjects.generator.spring.runtime.ReportExport`, a JDK-only class. (The Kotlin port generates its own copy of these helpers into its writer module.) With the branch mounted, the list route answers an explicit `application/json`, so a
request's `Accept` header is never consulted (a client sending `Accept: text/csv` without `format`
still gets JSON, not a 406). `withCount` is read as text on such a route: `1` or `true` with `csv` or
`xml` is `export_with_count`, and `format=json&withCount=1` is the list route's `{ rows, total }`
envelope.

`xmlNulls` defaults to `empty`: a null field is an empty element, which is what Jackson's XML mapper
writes for a null, the Java standard (ADR-0019 Amendment 2). `nil` writes `xsi:nil="true"` and declares
`xmlns:xsi` on the root. A decimal cell is written as the `wire` setting writes the list route: under
`decimals: string` its canonical plain string (`12.5`), under the default `native` what Jackson writes
for a `BigDecimal` (`12.50`). A time or a zone-less timestamp keeps its seconds (`10:00:00`), as
Jackson's JSR-310 serializers write it, and an array or map dimension is its compact JSON text. The JSON export is
the list route's body through the application's `ObjectMapper`, so a `wire` setting applies to it as
it does to the list. CSV and XML are written as `byte[]`, which every Spring MVC setup has a converter
for.

### Page size and unknown body keys (`api` in `.metaobjects/config.json`)

The generated controllers read two project settings from the `api` block, the same file that
carries `naming` and `wire` (`NeutralConfig.getApiSettings()`, carried on the loaded root as
`ApiSettings`):

```json
{ "api": { "pagination": { "defaultLimit": 50, "maxLimit": 1000 }, "unknownFields": "reject" } }
```

What each setting answers, and the default with no block (50 rows, ceiling 1000), are in
[api-contract](../features/api-contract.md) ([page size](../features/api-contract.md#sort--pagination), [unknown fields](../features/api-contract.md#unknown-request-fields-apiunknownfields)).
Java-specific: the body keys are read off the raw `JsonNode`
(`UnknownBodyKeys`, shipped with the generated runtime) before the body is bound, so under
`reject` the generated create handler takes `@RequestBody JsonNode body` rather than the DTO.

### Call timers: the `timers` block

Off by default. Adding `"timers": { "generate": true }` to `.metaobjects/config.json` emits call
timers into generated Spring controllers (`SpringControllerGenerator`), declared-operation
services (`SpringServiceGenerator`), and `ObjectManagerDB` persistence calls. Absent or `false`
leaves generated code byte-identical. Nothing about timers is metadata.

```json
{
  "timers": { "generate": true }
}
```

Timers live in `com.metaobjects.timers` (`metaobjects-metadata`, zero new dependencies, no
background thread). Each `(name, kind)` pair keeps one fixed-size, thread-safe record — calls,
failures, total, fastest, slowest and 100 logarithmic buckets for `p50Ms`, `p95Ms` and `p99Ms` —
capped at 10,000 distinct names per process with a single overflow row (`__other__` / `overflow`)
for any beyond the cap. A call that passes through multiple instrumented layers (for example a
generated Spring controller calling `ObjectManagerDB`) is timed once at the outermost layer. A
failing or throwing call is counted and its exception passes through unchanged (refusals with a
status under 500 are counted as calls, not failures); timer internals never cause a call to fail.
Reading via `CallTimers.snapshot()` never resets counters.

Hand-written code can time any step in one line, whether `timers.generate` is on or off:

```java
import com.metaobjects.timers.CallTimers;

Quote quote = CallTimers.timed("acme::shipping::Shipment", "priceCheck", () -> priceOrder(order));
```

Pass the full model name (`package::Entity`) so the row matches generated rows.

### Reading timings: the `timers` library

Add `"libraries": ["timers"]` in `.metaobjects/config.json` (or declare `timers` under
`<loader><libraries>` in `pom.xml`) to add the `metaobjects::timers`
read surface (`TimerQuestion`, `TimerRow`, and `GET /timers` on `api.operational` `Timers` with
permission `timers.read`). It declares no tables and no new metadata words, and is independent of
`"timers": { "generate": true }` — it works with hand-written `CallTimers.timed(...)` calls alone.

Mount the Spring Web MVC answering route with `TimersRoute.route(...)` (`com.metaobjects.spring` in
`metaobjects-core-spring`), passing the **name** of the environment variable that holds a declared
secret of the project:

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

### Which fields a list sorts on

By default a generated list accepts `?sort=` on every scalar field that is not a credential, marked
or not. To limit sorting to the fields the metadata marks sortable (`@sortable: true`, or
`@filterable: true` with no `@sortable`), set `listSort` to `declared` on
`SpringControllerGenerator` in `pom.xml`:

```xml
<generator>
  <classname>com.metaobjects.generator.spring.SpringControllerGenerator</classname>
  <args>
    <outputDir>${project.build.directory}/generated-sources/java</outputDir>
    <listSort>declared</listSort>
  </args>
</generator>
```

Any other field then answers `400 {"error": "invalid_sort"}`. This narrows entities, projections
and single-table hierarchies; a view-backed `object.report` continues to sort on every derived
field that has filter operators. See
[keeping-lists-small.md](../features/keeping-lists-small.md#limit-sorting-to-marked-fields).

### Decimals and null members on the wire

What the generated records write is the project setting `wire` in `.metaobjects/config.json`
([api-contract.md, "The wire setting"](../features/api-contract.md#the-wire-setting)). With no
setting, the host's Jackson `ObjectMapper` decides: a decimal is a JSON number as Jackson writes
a `BigDecimal` (`12.50`, and `1E-7` under Spring Boot's defaults), and a value object's null
member is `null` with its key present. `"wire": { "decimals": "string" }` writes the canonical
string of ADR-0019 Amendment 1 (`"12.5"`, zero `"0"`), and `"nullMembers": "omit"` leaves a null
member out. `emit` writes what `native` writes. A top-level null field is always `null`.

Input is the same in every mode. It may be a string or a number, is read exactly, and is
`400 validation` when it has more fraction digits than `@scale` or more integer digits than
`@precision - @scale` (no `@scale` beside `@precision` means 0). A filter operand compares
exactly; a bad one is `400 invalid_filter_value`. On SQLite a decimal is read at 15 significant
digits. Every port runs the shared vectors in `fixtures/decimal-wire/`.

The generated DTO, Patch and value-object records read a `BigDecimal` through
`CanonicalDecimalDeserializer`, which checks the field's `@DeclaredDecimal(precision, scale)`.
Under `"decimals": "string"` they also write it through `CanonicalDecimalSerializer`, and under
`"nullMembers": "omit"` each value-object record carries `@JsonInclude(NON_NULL)`. A filter
allowlist lists its decimal fields in `DECIMAL_FIELDS`, and `FilterParser.parse(rawQuery, FIELDS,
OPS_BY_FIELD, DECIMAL_FIELDS)` hands the repository `BigDecimal` operands. These classes live in
`com.metaobjects.generator.spring.runtime`. `mvn metaobjects:verify` names the `wire`
block that reproduces committed output generated under another setting.

### `<Entity>Names` — the names, as constants

`SpringNamesGenerator` is opt-in, like every Java generator — there is no
default suite on the JVM; `<generators>` in the pom is the complete list, one
`<generator>` entry per generator you want:

```xml
<generator>
  <classname>com.metaobjects.generator.spring.SpringNamesGenerator</classname>
  <args><outputDir>${project.build.directory}/generated-sources/java</outputDir></args>
</generator>
```

It emits one `<Entity>Names.java` per object. This is the file for an object a table holds:

```java
// generated/acme/blog/AuthorNames.java (package line + import elided)
public abstract class AuthorNames {
    public static final String TYPE = "object";
    public static final String SUB_TYPE = "entity";
    /** Short name: unique inside its package; what the object manager takes. */
    public static final String NAME = "Author";
    /** Full name: package and name, unique in the whole model; what timers, logs and loader lookups take. */
    public static final String FULL_NAME = "acme::blog::Author";

    public static final String SOURCE_PRIMARY_TYPE = "source";
    public static final String SOURCE_PRIMARY_SUB_TYPE = "rdb";
    public static final String SOURCE_PRIMARY_KIND = "table";
    public static final String SOURCE_PRIMARY_TABLE = "authors";

    public static final String NAME_FIELD = "name";
    public static final String NAME_COLUMN = "name";

    public static final String IDENTITY_PK_TYPE = "identity";
    public static final String IDENTITY_PK_SUB_TYPE = "primary";
    public static final String IDENTITY_PK_NAME = "pk";

    public static final Map<String, String> COLUMNS_BY_FIELD = Map.ofEntries(
        Map.entry("name", NAME_COLUMN)
    );

    protected AuthorNames() {}
}
```

**An object with no table has names too.** A value object, and a projection or report with no
source, gets `TYPE`, `SUB_TYPE`, `NAME`, `FULL_NAME` and one `<FIELD>_FIELD` per field, and nothing
about a table or a column. An abstract object gets a class only when it has its own table or a stored object extends it.
A new file never takes a name another object's file already has: that object is skipped with
a warning naming it.
Upgrading to 1.4.1 adds files: a project that already lists the generator gets one for each
value object, and for each projection and report with no source, on its next `gen`. An ejected copy from before 1.4.1
writes none until you eject it again.

**The class MIRRORS THE METADATA TREE.** Every node carries its own `TYPE`,
`SUB_TYPE` and `NAME`, so `AuthorNames.NAME` is the OBJECT's name (`"Author"`)
and a physical name sits under the member that says what it IS —
`SOURCE_<ROLE>_TABLE` / `_VIEW` / `_MATERIALIZED_VIEW` / `_PROC` / `_FUNCTION`,
from the metamodel's own `@kind`-to-alias map. `<ROLE>` is `PRIMARY` or
`REPLICA`, so a write-through entity — one table, one replica view, two physical
names — has a member for each instead of one member between them.

`TYPE`/`SUB_TYPE` are on every node but a field, and that exception is
deliberate: a field's subType does not change what its column denotes, while an
object's decides table-vs-view and an identity's decides unique-vs-not
(ADR-0040 put uniqueness in the type). An `identity.secondary` or `index.lookup`
also carries `IDENTITY_<NAME>_INDEX` / `INDEX_<NAME>_INDEX`, the index name —
the declared name; on Postgres `meta migrate` creates a name over 63 bytes as
its first 63 bytes ([stored names](../features/migrations-and-drift.md#schema-conventions-names-for-objects-no-code-addresses)).
`identity.primary` deliberately carries none, because migrate names a
primary key by a dialect-conditional formula this artifact must not restate.

There is no `READ_ONLY`. It was never metadata — it is a derivation over
`@kind` — so ask `SOURCE_<ROLE>_KIND`.

**It follows `extends`, so a constant you do not find on a class is on its
base.** The class is `abstract` rather than `final` precisely so it can be
inherited (the constructor is `protected` for the same reason — a subclass's
implicit `super()` has to reach it), and an object that extends another
produces a class that extends the other's:

```java
public abstract class CouponAuthNames extends AuthNames {
    public static final String TYPE = "object";
    public static final String SUB_TYPE = "entity";
    public static final String NAME = "CouponAuth";      // its OWN name, not the base's
    public static final String FULL_NAME = "acme::billing::CouponAuth";

    public static final String COUPON_AMOUNT_FIELD = "couponAmount";
    public static final String COUPON_AMOUNT_COLUMN = "coupon_cents";
    // SOURCE_PRIMARY_* / ID_COLUMN / … are the base's. Java inherits static members,
    // so CouponAuthNames.SOURCE_PRIMARY_TABLE and CouponAuthNames.ID_COLUMN both resolve.
}
```

Which members a class declares is structural, and follows one rule: it declares
what the object DECLARES, and inherits the rest. A TPH subtype sharing its
base's single table declares no source of its own, so its whole
`SOURCE_PRIMARY_*` block comes from the base. Its `TYPE`/`SUB_TYPE`/`NAME`/`FULL_NAME` are
always restated, because they differ — `CouponAuthNames.NAME` has to say
`"CouponAuth"`. An abstract base a persisted entity extends gets a class of its
own carrying the columns and keys it declares and **no `SOURCE_*` block at all**
— it has no table, and must never acquire one. `COLUMNS_BY_FIELD` stays complete
on every class, inherited entries included.

**Prefer a typed handle where one exists.** If the ORM gives you a
type-checked object for the same thing, use that. Replacing it with a string
constant trades an error the compiler catches for one the database raises at
runtime. These constants are for the places with no typed handle: raw SQL, a
migration script, a log line, an external system's column mapping.

**In Java, that limit is never live advice — there is no typed handle to
prefer, anywhere.** `codegen-spring` emits no physical name anywhere else: the
generated `<Entity>Dto` is a record keyed by logical field names, and the
generated `<Entity>Repository` is a bare interface the consumer implements
with no JPA annotations — no `@Table`, no `@Column`. This artifact exists
purely for the hand-written persistence layer the consumer supplies (Spring
Data JPA, jOOQ, plain JDBC); nothing this toolchain itself generates ever
reads it. It is the *only* route to a compile-checked physical name in this
port, which is also why nothing else here can catch a wrong pairing for
free — a constant resolved under the wrong rule simply names a column the
migration never created.

`SpringNamesGenerator` resolves names through the project's `naming` setting in
`.metaobjects/config.json` (ADR-0058), the same setting `ObjectManagerDB` and every other
port read, default `snake_case`. A database whose columns are named exactly like the fields
declares `"naming": { "columns": "literal" }`. The 1.0 `columnNaming` generator arg and
`SimpleMappingHandlerDB.setColumnNaming(...)` are refused
([physical-naming.md](../features/migrations/physical-naming.md)), so codegen and the runtime
cannot be configured apart.

### The business-rules names — `rules-names`

`rules-names` (`SpringRulesNamesGenerator`) is ADR-0067's layer 0 for the
[business rules](../features/business-rules.md) vocabulary. It is opt-in, like every Java generator,
and writes nothing for a model that declares no lifecycle and no operation. For one that does it
writes, in the package of the node each file is about:

- `<Api>Operations.java` per `api.operational`: `API_FULL_NAME`, and a nested class per operation
  with `NAME`, `PERMISSION` (absent when `@public`) and `Errors` (its `@errors`);
- `<Entity>Rules.java` per entity with a lifecycle: a nested class per lifecycle field with
  `FIELD`, `INITIAL`, `TERMINAL_STATES`, the enums `States` and `Transitions`, and `Permissions`,
  one per transition that derives a command;
- `RulePermissions.java` per package that asks a permission: `ALL`, declared and derived;
- `RuleErrorCodes.java` per package: the codes the enforcing shell answers on its own, and
  `BUSINESS_ERRORS`, every `@errors` code the package declares.

```java
if (!grants.contains(ShippingOperations.PriceCheck.PERMISSION)) { /* 403 */ }
```

The names generator (`names`) writes the names of each `system.software` beside the object names:
`<System>Jobs` holds an entry per job with a `@schedule`, and `NIGHTLY_EXPORT_FULL_NAME`, the job's
address in the model (`acme::shipping::Warehouse.nightlyExport`); `<System>Resources` holds
`DROPS_NAME`, `DROPS_KIND` (the subtype, such as `objectStore`) and `DROPS_FULL_NAME` per resource.

Rename a node, and code that used its constant stops compiling. Two names that fold into one
constant are refused, naming both. A file never takes the name of a class another object or an
earlier file has: the later one is left out with a warning.

### Requirement tests — `JUnitRequirementTestsGenerator`

Declare what the software must do as `requirement.*` nodes and `mvn metaobjects:verify`
checks them on every run, in either mode: it logs the ledger summary, and an error (a
dangling reference on a live requirement, a link above the floor, a live policy applied to
nothing) fails the build. `-Dmeta.verify.requireImplementers=true` (or
`META_REQUIRE_IMPLEMENTERS=1`) also fails it on a live functional requirement that nothing
implements; once the ledger is clean, set it in the build or pre-push hook that runs the goal. Those checks are core and are not ejectable.
Every `mvn metaobjects:verify` also runs the model rules a provider registers (the systems rules, see [cli.md](../features/cli.md)), logs their summary line and findings, and fails the build on an `error` finding; Kotlin runs the same goal. The rules, the codes and the exit behaviour are in [cli.md](../features/cli.md).

This generator is the other half, and it is a reference helper and a recommended approach,
not a contract: it writes one JUnit Jupiter test per tested requirement. The test does not
assert anything itself: it calls a **witness**, a method you write, and a live requirement
with no witness fails. Generated tests are JUnit Jupiter only; a JUnit 4 project replaces
the text through the `renderer` arg, or ejects the generator.

```xml
<generator>
  <classname>com.metaobjects.generator.spring.JUnitRequirementTestsGenerator</classname>
  <args>
    <outputDir>${project.build.directory}/generated-test-sources/requirements</outputDir>
    <testPackage>com.acme.requirements</testPackage>
    <witnessClass>com.acme.requirements.Witnesses</witnessClass>
  </args>
</generator>
```

Per metamodel package it writes `Requirements_<pkgKey>_Witnesses.java` (an interface whose
default members fail with `unimplemented requirement: <id> - write <witnessClass>.<key>() so
that it fails when: <counterexample>`) and `Requirements_<pkgKey>_Test.java`. You write the
class `witnessClass` names, implementing every generated witness interface and overriding the
members you have witnesses for, with a public no-argument constructor:

```java
public class Witnesses implements Requirements_acme_shop_Witnesses {
    @Override public void req_acme_shop_Orders_Recorded__object_entity() { /* fails when a placed order has no row */ }
}
```

A requirement that becomes live adds a failing member (a red test, no compile break). One that
is retired or deleted removes its member, and a witness annotated `@Override` then stops
compiling. That signal depends on the annotation: without `@Override` a stale witness is an
ordinary method, compiles, and goes stale silently, so annotate every witness. A planned or
retired requirement is `@Disabled` and has no member. The generated files are rewritten whole,
so do not edit them; `mvn metaobjects:verify` reports them stale when a claim changes, and a
package that loses its last requirement loses its two files: the full `gen` deletes them,
because the hash manifest recorded them and they are untouched (an edited one is refused by
name), and until then `verify` reports them as `[stale-in-repo]`.

| Arg | Meaning |
|---|---|
| `testPackage`, `witnessClass` | Required once the model holds a requirement. The generated tests are in `testPackage`; `witnessClass` is a fully-qualified class name. |
| `grain` | `concern` (default): one test per distinct `<type>.<subType>` a requirement claims. `member`: one per distinct `implementedBy` reference that resolves. Anything else is refused. |
| `filter` | The name of a class implementing `com.metaobjects.requirement.RequirementTestFilter` (`boolean include(RequirementTestIdentities.View view)`) that **replaces** the default of functional requirements at level 4 and above. The view is a record: `subType()`, `level()` (an `Integer`, `null` when the requirement declares none), `status()`, `path()`, `pkg()` (the effective package) and `implementedByTypes()`. |
| `renderer` | The name of a class implementing `com.metaobjects.generator.requirement.RequirementTestRenderer`; it may return a `RenderedTest` to replace the text of one test, or `null` to keep the default. |
| `warnUncovered` | `true` (default): one warning naming up to five requirements the filter excluded. `false` silences it. |

`filter` and `renderer` are loaded from your project's classpath, so the class must be
compiled before the goal runs (a module the build already compiled). A class that is found
but fails to load is reported with its real cause, not as missing. Your test classpath needs
`org.junit.jupiter:junit-jupiter-api`. Which tests exist, their names and their digests are
shared by every language port and checked by one corpus.

To own the generator, `mvn metaobjects:eject -Dnames=requirement-tests -Dport=java` copies
`JUnitRequirementTestsGenerator.java`, with its default rendering, into a `codegen/` Maven
module under your package and prints the `<classname>` to wire. `-Dport` is needed because
`requirement-tests` is ejectable on both JVM ports: the goal infers the port only when your
project declares a dependency on exactly one of `metaobjects-codegen-spring` and
`metaobjects-codegen-kotlin`, and otherwise refuses with `ejectable on more than one port`.
The identity function, the digest and the hook types stay in the package, and the owned
copy imports them. The model and the other ports' spelling are in
[Generated requirement tests and witnesses](../features/requirements.md#generated-requirement-tests-and-witnesses).

### Publishing a shared model

`shared-model` (FR-023) publishes a slice of your model so another repository can depend on it.
Wire it like any generator:

```xml
<generator>
  <classname>com.metaobjects.generator.SharedModelGenerator</classname>
  <args>
    <outputDir>${project.basedir}/shared</outputDir>
    <name>acme-common</name>
    <include>acme::common::**</include>
    <files>src/main/metaobjects/meta.common.json</files>
  </args>
</generator>
```

It writes the artifact and the manifest with the same bytes as the TypeScript `sharedModelFile()`:
the shared corpus (`fixtures/shared-model-conformance/`) is the gate. The version comes from the
module's `<version>` unless you pass `version`. `requirement.*` nodes are published only when you pass
`<requirements>true</requirements>` (default off); `template.*` nodes are never published.
Moving the artifact into a registry, and recording a consumer's snapshot and lock, is the Node
`meta deps sync`'s job; this generator only produces the files.

To own it, `mvn metaobjects:eject -Dnames=shared-model -Dport=java` copies `SharedModelGenerator.java`
into a `codegen/` module (`-Dport` because the name is ejectable on both JVM ports). The artifact
engine, `com.metaobjects.config.SharedModel`, stays in the package, so the owned copy is thin.

### Authoring your own — two paths

**Own a generator.** `mvn metaobjects:eject -Dnames=<name,...>` copies a reference generator into a `codegen/` Maven module under your own package, and prints the module, dependency and `<classname>` to wire. See [Own your codegen → Java and Kotlin](../features/own-your-codegen.md#java-and-kotlin-mvn-metaobjectseject). Every generator in the table above can be ejected except `template` (see [the primitive](../features/own-your-codegen.md#java-and-kotlin-mvn-metaobjectseject)) and `docs-site`, whose builder stays packaged: for `docs-site` you own only the theme under `codegen/docs-site/`.

**`entity` and `extractor` eject from `metaobjects-codegen-base`, each with the rest of its emit.** `mvn metaobjects:eject -Dnames=entity,extractor -Dport=java` (pass `-Dport`: both names are ejectable on both JVM ports). `entity` copies seven files into one package: `JavaObjectCodeGenerator`, the bases it extends (`JavaCodeGenerator`, `BaseObjectCodeGenerator`) and the four writers that emit each class body (`BaseObjectCodeWriter`, `JavaCodeWriter`, `PojoAwareCodeWriter`, `ValueObjectCodeWriter`). The copies use one another, never the packaged copies, so you change a field, a constructor or an accessor by editing the writer. (The code writer they write through, `CodeWriter`, `JavaWriter` and `WriterOptions`, is engine and comes from the package.) `extractor` copies `ExtractorCodeGenerator` with `JavaCodeWriter` and `BaseObjectCodeWriter`, where it reads class names from; in the same package as `entity` the two share those writers. The file-by-file table is in [Own your codegen → Java `entity` and `extractor`](../features/own-your-codegen.md#java-entity-and-extractor).

**Class headers changed once, and `mvn metaobjects:verify` no longer depends on the clock.** The header comment of every class `entity` writes used to carry an `ObjectCodeWriter:` line (the writer's class name) and a `Generated On:` line (the wall-clock second of the run). Both are gone, so the first regeneration after upgrading changes every generated class file in its header comment and nowhere else. Because of the timestamp, `mvn metaobjects:verify` reported `[content-differs]` for every one of those files unless it ran in the same second as the generate it was checking. Output now holds nothing that varies between runs: regenerating an unchanged model writes the same bytes, and verify passes whenever it runs.

**Ejecting hands over the shared emit rules.** The `routes`, `dto`, `repository` and `value-object` generators apply rules they share (which fields a DTO and a patch carry, validation annotations, M:N finder names) through `SpringGeneratorSupport`. Ejecting any of them writes one copy of that class beside the owned generators, in their package, and points each owned generator's import at it, so an owned generator never calls the packaged rules and you can change them. The engine classes the copies still import (`SpringNaming`, `SpringTypeMapper`, `SpringM2mSupport`, `AutoSetSupport`, `TphPlan`, and the code writer `SpringJavaWriter` with `JavaWriter`) never call `SpringGeneratorSupport`; `SpringTypeMapper.mapValueObjectRefOf` is a type-mapping fact and stays engine. The copy is left alone without `-Dforce`, `-Dlist` marks it `identical` or `DIFFERS`, and `mvn metaobjects:verify` does not report it as stale output.

**Ejecting hands over the helper runtime too.** The `routes`, `dto` and `repository` output imports helper classes from `com.metaobjects.generator.spring.runtime` (`FilterParser`, `FilterParseResult`, `FilterPredicate`, `PatchValidationException`, `ConstraintErrors`, `RecordComponentNames`). These are helpers, not core. Ejecting one of those generators copies the classes its output imports into `src/main/java/<runtimePackage>/` (default `<groupId>.runtime`) of the module that compiles the generated code, and the owned generator's output imports that copy. The copies are JDK-only. The owned web tier then builds with no MetaObjects artifact on the application classpath, and you can fix a helper bug in your copy without waiting for a release. A packaged generator that must use the same copy takes `<args><runtimePackage>…</runtimePackage></args>`. What stays core: the loader and registry, render and extract, OMDB and `metaobjects-om`. `mvn metaobjects:verify` treats the copies as owned code, not stale output. The table, the aggregator rule and a diff recipe for pulling an upstream fix are in [Own your codegen → What eject hands over](../features/own-your-codegen.md#what-eject-hands-over-and-what-stays-core).


The built-in set above is not the ceiling. When you need a shape
it does not emit, the JVM port gives you **both** authoring paths, and which one to
reach for is a real decision — see the tradeoff table in
[`codegen-concepts.md` §3](../features/codegen-concepts.md).

**Programmatic.** Implement `com.metaobjects.generator.Generator` (or extend
`GeneratorBase`) in your own project and name your class in the `<classname>`
element. The plugin resolves it through the **project classloader**, so a generator
compiled in your own build is wired exactly like a built-in one — there is no
registration step and no plugin change. Reach for this when the logic is gnarly or
the run is hot.

**Declarative.** Write a Mustache template and wire
`TemplateScopeGenerator`, which needs no generator code at all. Reach for this when
the output *shape* is what you are iterating on, or when you want the same output
across languages — the template renders against the neutral, byte-gated data dict
every port shares, so one template emits identically here, in TypeScript, in C# and
in Python.

### Declarative template-codegen (`TemplateScopeGenerator`)

`com.metaobjects.generator.template.TemplateScopeGenerator` is wired as an ordinary
`<generator>` — the JVM needs no `--template-spec` flag because `<generator>` is
already the seam the CLI ports lack:

```xml
<generator>
  <classname>com.metaobjects.generator.template.TemplateScopeGenerator</classname>
  <args>
    <templatesDir>src/main/templates</templatesDir>
    <template>service/entity-service</template>
    <scope>perEntity</scope>
    <outputPattern>{package}/{Name}Service.java</outputPattern>
    <outputDir>${project.build.directory}/generated-sources/java</outputDir>
  </args>
</generator>
```

| Arg | Required | Meaning |
|---|---|---|
| `template` | yes | Template ref, resolved under `templatesDir` (`<templatesDir>/<ref>.mustache`) |
| `scope` | yes | `perEntity` \| `perPackage` \| `perModel` — the walk, declared instead of hand-written |
| `outputPattern` | yes | Output path per unit. Placeholders `{name}`, `{Name}`, `{package}`; `{package}` renders its `::` segments as nested directories. An unknown placeholder fails the build |
| `templatesDir` | yes | The project's templates root |
| `outputDir` | yes | Standard generator arg — where the rendered files land |
| `format` | no | Escaper format; defaults to `text` |

Abstract objects are excluded from every scope. The three walks, the data dict and
the output-pattern grammar are gated byte-identical against the shared
`fixtures/template-codegen-conformance/` corpus, so a template that renders here
renders the same everywhere.

Its output is recorded in the codegen hash manifest like the rest of the Java output, so your
template need not emit a marker. An unchanged file is not rewritten, a hand edit is refused by
name, and a file the template no longer renders is deleted when untouched. The rules for every
port are in [Hand edits and the hash manifest](../features/own-your-codegen.md#hand-edits-and-the-hash-manifest-every-port).

The data dict your template receives is documented in
[`codegen-data-shapes.md`](../features/codegen-data-shapes.md).

## Serializing generated objects

Two paths hand you a `MetaObjectAware` instance: the `JavaObjectCodeGenerator`
flavored codegen above (a `pojoAware` or `valueObject` class), and the OMDB
runtime (`ObjectManagerDB.getObjects(...)` / `MetaObject.newInstance()`, see
[Use](#use) above). Serialize either through the MetaObjects JSON layer
(`com.metaobjects.io.object.json`) — `JsonObjectWriter` for the write side,
`JsonObjectReader` for the read side — rather than a bare Jackson/Gson mapper:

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

StringWriter out = new StringWriter();
JsonObjectWriter.writeObject(author, out);
String json = out.toString();
// {"@type":"acme::blog::Author","name":"Ada"}

Author roundTripped = JsonObjectReader.readObject(Author.class, mo, new StringReader(json));
```

A default Jackson/Gson mapper pointed directly at a `pojoAware`-flavor class
fails on the `MetaObject` back-reference every generated `PojoObject` subtype
carries (the inherited `getMetaData()` getter leads a bean-style mapper into
the metadata graph, and on a modular JVM into `InaccessibleObjectException`)
— **this is expected, not a bug to work around.** If you want a type that
serializes cleanly with a bare default mapper, generate the `codegen-spring`
record surface instead (`SpringDtoGenerator` / `SpringValueObjectGenerator`) —
never `pojoAware`. Wire only one of `entity` and `value-object` for a given value object:
both emit a type named after it in its package, and the run's collision guard refuses
the pair.

**Wire form** (`field.date` / `field.timestamp`) — a Java rendering of the cross-port contract in [`normalization.md`](../../fixtures/persistence-conformance/normalization.md) (the single source of truth):

| Field | Wire form | Example |
|---|---|---|
| `field.date` | calendar date of the instant at UTC — `YYYY-MM-DD` | `"2026-06-03"` |
| `field.timestamp` + `@localTime: true` | wall clock of the instant at UTC, no `Z` | `"2026-06-03T14:30:00.123"` |
| `field.timestamp` (default, tz-aware) | UTC instant, with `Z` | `"2026-06-03T14:30:00.123Z"` |

The fraction is millisecond resolution, trailing zeros stripped, and the `.`
plus fraction omitted entirely when zero (`.123`→`.123`, `.120`→`.12`,
`.100`→`.1`, `.000`→omitted). A `null` value writes JSON `null`. Readers stay
tolerant and backward-compatible: a JSON **number** is still read as **legacy
epoch milliseconds**; a JSON **string** is tried in order as an ISO instant
(the `Z` form) → a local date-time (no `Z`) → a date-only form, and the error
message names all three accepted forms if none match.

A hand-constructed `field.date` value carrying a sub-day time component
writes as the calendar date only (truncated on first write, stable
thereafter) — this matches the shipped OMDB DATE codec, which anchors DATE
columns at midnight UTC.

## Universal Angular 18 client

The browser-side Angular 18 client (`@metaobjectsdev/angular` +
`@metaobjectsdev/codegen-ts-angular`, which live on the TypeScript side per
the [universal client recipe](typescript-client.md) — **source-only, not
published to npm**) interoperates with the
generated Spring controllers out of the box — the cross-port URL grammar and
JSON wire shape are identical. Consumers wire `EntityFetcherToken` to a
`fetch` wrapper that targets their Spring backend's `apiPrefix` (default
`/api`); no Java-specific Angular code is needed.

CORS is the only typical hookup item: a Spring dev-server on port 8080 + an
Angular dev-server on port 4200 will need `@CrossOrigin` on the generated
controllers (or a global `WebMvcConfigurer` `addCorsMappings(...)` registration
in the consumer's `@Configuration`). The generated controllers do not emit
`@CrossOrigin` — adding it cross-port would require a CORS-policy
configuration model that has not yet been specced.

## Known gaps

The full list is in
[KNOWN_GAPS.md](https://github.com/metaobjectsdev/metaobjects/blob/main/server/java/codegen-spring/src/main/java/com/metaobjects/generator/spring/KNOWN_GAPS.md).
In short: the generated controller and repository take the key's type from a single-field
primary key (`UUID`, `String`, `Integer` or `Long`; entities and projections with a composite primary key mount only collection routes and omit single-id `/{id}` and `/{id}/<relation>` routes and repository methods, with a Javadoc comment naming what was omitted), request and response share one `<Entity>Dto` (no separate insert or update types),
generated output parsers throw on bad input (there is no try-style variant) and need Jackson on
the runtime classpath, and no stored-procedure callable generator exists (FR-015 ships in
TypeScript, C# and Kotlin only). OMDB is data access only; schema migrations run in your own
tool, or in the Node `meta migrate` reference helper.

OMDB persists an int-backed `field.enum` array on Postgres, SQLite, MySQL and Derby; the stored
form, the Java specifics and the gating scenario are in
[Int-backed enum arrays](../features/field-types.md#int-backed-enum-arrays). A string-backed enum
array is not covered: a native array column is mapped only for `field.string`, `field.uuid`,
`field.decimal` and the int-backed enum.

## Capability snapshot

| Feature | Status |
|---|---|
| Entities + fields | Yes |
| Relationships + FK | Yes (via OMDB) |
| Source kinds (table / view / storedProc) | Yes |
| `field.currency` / `field.enum` / `field.object` + `@storage` | Yes |
| Templates + render (FR-004) | Yes (`metaobjects-render`; Mustache only — a Jinja body is refused with `ERR_TEMPLATE_ENGINE_UNSUPPORTED`, ADR-0061) |
| Payload-VO codegen | Yes — the payload IS the value object's own `record`, from `SpringValueObjectGenerator` (ADR-0056); no separate payload generator |
| Output parser codegen (FR-006) | Yes — `SpringOutputParserGenerator` (in `metaobjects-codegen-spring`) — see usage below |
| Migrations | Your own tool (Flyway, Liquibase) handed `meta schema`, or the Node reference helper (`@metaobjectsdev/cli migrate`) — the Java migration engine and the OMDB runtime auto-create path were both removed (ADR-0015, Amendment 2) |
| Drift verify | `Verify.check` / `Verify.checkOutputPrompt` (prompts). Live-DB schema-drift verification is part of the TS migration toolchain |
| Requirement gate + requirement tests | Yes (`mvn metaobjects:verify`, on every run; `JUnitRequirementTestsGenerator` emits JUnit Jupiter and is ejectable) |
| Business-rules gate (ADR-0066, experimental) | Yes (`mvn metaobjects:verify`, on every run; see [business rules](../features/business-rules.md)) |
| Runtime metadata | Full — OMDB ObjectManager |
| REST controller codegen | Spring Web MVC — `metaobjects-codegen-spring` (FR-008 §2.1) |

## FR-006 — response parsing

`SpringOutputParserGenerator` (in `metaobjects-codegen-spring`) emits one
`<PromptShortName>Parser` Java class per responding `template.prompt` — one declaring
`@responseRef` — a Jackson-backed, throw-only parser around the `@responseRef` value
object's own record, which `SpringValueObjectGenerator` emits in the value object's
package (ADR-0056; no shape re-declaration).
Registered in the module's generator registry as `output-parser`.

ADR-0052: the shape parsed INTO is `@responseRef`, never `@payloadRef` (which types the
request the prompt renders outbound), and `template.output` gets no parser at all. Both
types are the value objects' own records, named after the value objects (ADR-0056) —
nothing is named after the template.

```java
// generated/acme/ai/prompts/NpcResponseParser.java
import acme.ai.NpcReply;   // the @responseRef value object's own record

public final class NpcResponseParser {
    private static final ObjectMapper MAPPER = new ObjectMapper().findAndRegisterModules();

    private NpcResponseParser() {}

    /** @throws JsonProcessingException on malformed JSON or a schema mismatch. */
    public static NpcReply parse(String text) throws JsonProcessingException {
        return MAPPER.readValue(text, NpcReply.class);
    }
}
```

Consumer wiring:

```java
String llmResponse = myLlmClient.complete(promptText);

try {
    NpcReply npc = NpcResponseParser.parse(llmResponse);
    return ResponseEntity.ok(npc);
} catch (JsonProcessingException e) {
    return ResponseEntity.badRequest().body(Map.of("error", e.getMessage()));
}
```

The same `Verify` API guards the output side: `Verify.checkOutputPrompt(fragment,
requiredFieldNames)` checks the output-format prompt fragment names every required
field, and `Verify.check(...)` (with output-tag slots supplied via its
`VerifyOptions`) catches payload-VO ↔ parser drift at build time. Cross-port design is at
[ADR-0010](../../spec/decisions/ADR-0010-template-output-parser-codegen.md);
the feature reference is at
[`features/templates-and-payloads.md`](../features/templates-and-payloads.md#response-parsing-fr-006).
FR-010's tolerant `extractLenient(loader, text)` variant (returns an
`ExtractionResult<TPayload>` instead of throwing) ships alongside `parse()`.

## Conformance status

Per-corpus pass counts move every release — see
[`docs/CONFORMANCE.md`](../CONFORMANCE.md) for the current, authoritative
per-port numbers (metamodel, YAML, render, verify, persistence, API
contract). Java is green across all six active corpora today (Java doesn't
run the persistence corpus's migration scenarios — those exercise the Node reference helper only,
ADR-0015).

## See also

- [`server/java/README.md`](../../server/java/README.md) — module-level overview
- [`docs/features/`](../features/) — every feature shows the Java output inline
- [Kotlin port](kotlin.md) — built on top of this Java tier with idiomatic Kotlin codegen
- [`docs/superpowers/specs/2026-05-25-fr-004-java-template-port-design.md`](../superpowers/specs/2026-05-25-fr-004-java-template-port-design.md)
