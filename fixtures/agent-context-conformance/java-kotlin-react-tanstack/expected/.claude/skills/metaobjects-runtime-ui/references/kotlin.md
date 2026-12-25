# Kotlin server runtime

The Kotlin port runtime is **generated Exposed `Table` objects plus your own
JetBrains Exposed transactions** — there is no Kotlin-specific persistence engine.
`KotlinExposedTableGenerator` emits one `<Entity>Table.kt` per entity with a
`source.rdb`; you hand-write the (trivial) transaction bodies, since the table
column definitions and the generated `data class` entity are both generated
from the same metadata.

(If you want a fully metadata-driven engine instead of hand-written Exposed, the
Java **OMDB** runtime — `metaobjects-omdb`, `ObjectManagerDB` — is on the JVM and
callable from Kotlin; see the Java runtime reference. OMDB is pure data-access:
CRUD / query / codec / transactions. Schema migrations run in your own tool or the Node
`meta migrate` reference helper, not the runtime.)

## Contents
- The generated table
- Query + persist with Exposed
- Physical names outside the DSL
- Enum members and guarded status writes
- Return-type contract
- Serving the REST contract
- Guarding generated routes and declaring access rules

## The generated table

For an `Author` entity, `KotlinEntityGenerator` + `KotlinExposedTableGenerator`
emit a data class and an Exposed `Table`:

```kotlin
// generated/acme/blog/Author.kt
data class Author(
    val id: Long,
    val name: String,
    val bio: String? = null,
)

// generated/acme/blog/AuthorTable.kt
object AuthorTable : Table("authors") {
    val id   = long("id").autoIncrement()
    val name = varchar("name", 200)
    val bio  = varchar("bio", 2000).nullable()
    override val primaryKey = PrimaryKey(id)
}
```

With `KotlinNamesGenerator` in the same `<generators>` run the binding reads
`Table(AuthorNames.SOURCE_PRIMARY_TABLE)` and `varchar(AuthorNames.NAME_COLUMN, 200)`
instead of the literals above — the Maven plugin builds the whole generator list before executing any of
it, so adding the names generator turns the substitution on (an explicit `<useNames>`
still wins).

## Query + persist with Exposed

Obtain a `Database` (the generated `MetadataExposedConfig` `@Configuration` calls
`Database.connect(...)` for you, or do it yourself), then wrap reads/writes in
`transaction(db) { ... }`:

```kotlin
import org.jetbrains.exposed.sql.Database
import org.jetbrains.exposed.sql.selectAll
import org.jetbrains.exposed.sql.insert
import org.jetbrains.exposed.sql.transactions.transaction

@Service
class AuthorService(private val db: Database) {
    fun list(): List<Author> = transaction(db) {
        AuthorTable.selectAll().map {
            Author(
                id   = it[AuthorTable.id],
                name = it[AuthorTable.name],
                bio  = it[AuthorTable.bio],
            )
        }
    }

    fun create(name: String, bio: String? = null): Long = transaction(db) {
        AuthorTable.insert {
            it[AuthorTable.name] = name
            it[AuthorTable.bio]  = bio
        } get AuthorTable.id
    }
}
```

Filtered reads use Exposed's `selectAll()` plus a `where { ... }` op tree (e.g.
`AuthorTable.selectAll().where { AuthorTable.name eq someName }`), exactly as the
`integration-tests-kotlin` query-conformance runner does against Testcontainers
Postgres.

## Physical names outside the DSL

Inside Exposed, bind to the `Column` object — `AuthorTable.name`, type-checked column by
column — never `AuthorNames.NAME_COLUMN`. The constant is for what the DSL does not
reach: `exec("…")` raw SQL, a Flyway script, a log line, an external system's column
mapping. There it is `AuthorNames.SOURCE_PRIMARY_TABLE` / `AuthorNames.NAME_COLUMN`
(opt-in: `KotlinNamesGenerator` in the pom — see the codegen reference), never a literal.
Both read the project's one `naming` setting in `.metaobjects/config.json`, so the table
and the constants always agree about a column.

The object mirrors the metadata tree: `AuthorNames.NAME` is the OBJECT's name
(`"Author"`), and a physical name sits under the member that says what it IS —
`SOURCE_<ROLE>_TABLE` / `_VIEW` / `_PROC` and so on, `<ROLE>` being `PRIMARY` or `REPLICA`,
so a write-through entity's replica view has a member of its own. Index names are
`IDENTITY_<NAME>_INDEX` / `INDEX_<NAME>_INDEX`, which is what the generated
`init { uniqueIndex(…) }` block references.

## Enum members and guarded status writes

Each enum is a generated `enum class` (`OrderStatus`), and the Exposed column is typed by it. No
generated Kotlin service enforces a lifecycle yet, so a status change is an `update` whose
predicate names the state it moves from:

```kotlin
import org.jetbrains.exposed.sql.SqlExpressionBuilder.eq
import org.jetbrains.exposed.sql.and
import org.jetbrains.exposed.sql.transactions.transaction
import org.jetbrains.exposed.sql.update

val moved = transaction(db) {
    OrderTable.update({ (OrderTable.id eq id) and (OrderTable.status eq OrderStatus.PENDING) }) {
        it[status] = OrderStatus.PAID
    }
}
if (moved == 0) { /* it was not PENDING: refuse or skip, never ignore */ }
```

## Return-type contract

An Exposed read yields **native in-process Kotlin/JVM types** at the column, never
wire strings — this is verified by the port's runtime-return-type test:

- `field.decimal` (NUMERIC) → `java.math.BigDecimal` — exact, lossless, no float
  round-tripping.
- `field.long` → `Long`; other scalars to their native Kotlin types.
- a `timestamp`-with-tz field → `java.time.Instant` (the metaobjects
  `instantWithTimeZone` `Column<Instant>` path — native temporal, not a String).

Wire canonicalization (currency → integer minor units as `Long`, temporals →
ISO-8601, UUID → canonical hex) happens only when a row leaves over HTTP — at the
serialization boundary in your Spring controller — never inside the query path.
Compute with `BigDecimal`/`Instant` in-process; let the HTTP layer encode.

## Serving the REST contract

`KotlinSpringControllerGenerator` emits `<Entity>Controller.kt` per writable entity
(`source.rdb` `@kind="table"`) as a Spring `@RestController` on the cross-port REST
contract (five CRUD endpoints, `?sort`, `?limit`/`?offset`, `?withCount=1`
envelope). The same universal TS/Angular web client consumes those controllers
unchanged — the wire format matches the C# and Java backends byte-for-byte.

A view-only `object.projection` gets a READ-ONLY controller over its generated Exposed
object: list + get by id, and every write verb answering
`405 {"error": "method_not_allowed"}`. It reads through Exposed directly, so there is
nothing to implement.

**Filter brackets and Tomcat.** The filter grammar is `?filter[field][op]=value`, and
Tomcat — Spring Boot's default server — rejects a RAW `[` or `]` in a query with its own
HTML 400, before your controller runs (RFC 3986 admits neither there). The MetaObjects web
client percent-encodes them (`filter%5Bname%5D%5Beq%5D=…`), which Tomcat accepts and
Spring decodes. Any other client that sends them raw — `curl -g`, a hand-built URL in a
test, another team's frontend — needs the server to allow them:

```properties
server.tomcat.relaxed-query-chars=[,]
```

A stray `%` is the other raw character browsers send — `?filter[name][like]=A%` for a
typed wildcard. It is not a valid escape, and Tomcat DROPS a parameter holding one from the
servlet parameter map (`Character decoding failed … has been ignored`), so a filter read
from `@RequestParam` would vanish and the list would come back unfiltered. The generated
controller parses the raw query string instead and keeps the `%` literal, as the other
ports' servers do. Keep it that way if you edit the list handler.

### Guarding generated routes and declaring access rules

Under `"api": {"guard": "required"}` in `.metaobjects/config.json` (what `mvn metaobjects:init`
writes for a new project) and `service` wired beside `routes`, every generated controller asks
your `<Stem>Policy<A>` on every derived CRUD verb (`<package>.<Entity>.<verb>`, answering
`401 {"error": "unauthenticated"}` with no actor and `403 {"error": "forbidden"}` when refused).
The controller injects `<Stem>Policy<A>` and the per-package `Actors<A>`; without both beans
the Spring context fails at startup. `"api": {"guard": "open"}` leaves derived CRUD routes
unguarded, and `mvn metaobjects:verify` warns `WARN_ROUTES_UNGUARDED` for routes with no
guard setting.

Guard the mount in Spring Security as well when you need a sign-in check on non-generated
paths:

```kotlin
http.authorizeHttpRequests { it.requestMatchers("/api/authors/**").authenticated() }
```

**For any rule beyond derived CRUD permissions, declare it.** A named action or read is an
`operation.command` or `operation.query` under an `api.operational` with `@permission`, served
by `service` and `service-routes` (`<Stem>Bodies<A>`, `<Stem>Policy<A>`,
`<Stem>ServiceRoutes<A>`). The generated shell validates the input, asks your policy for
`@permission` (answering 401 with no actor, 403 when refused), and then runs your body. Never
type a permission check into a handler.

**For owner-scoped rows**, exclude that entity from the stock controllers and declare an
owner-scoped `operation.query` or `operation.command` with `@permission`. Its route, input
validation and permission point are generated, and the body reads `ctx.actor` to filter or
enforce ownership. A non-API response (an HTML page, SSE) may be hand-written, and asks the
same policy.

Not wiring a generated controller is **not** enough. Component scan picks up every
`@RestController`, so the controller stays mounted. Exclude the entity with `<filters>` on
`KotlinSpringControllerGenerator` in the pom:

```xml
<filters><filter>!acme::notes::Note</filter></filters>
```

Then run `mvn metaobjects:generate`, and delete any `<Entity>Controller` file that an
earlier run left on disk.
