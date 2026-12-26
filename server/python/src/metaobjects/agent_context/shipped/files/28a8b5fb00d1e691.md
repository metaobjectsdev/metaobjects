# Java server runtime

The Java runtime tier is **OMDB** (`metaobjects-omdb`) —
`com.metaobjects.manager.db.ObjectManagerDB`, a metadata-driven persistence engine
on modernized JDBC + Spring-tx. It reads the same metadata at runtime and drives
CRUD with no per-entity ORM boilerplate. OMDB is pure data-access (CRUD / query /
codec / transactions); schema migrations run in your own tool or the Node `meta migrate`
reference helper, not OMDB.

## Contents
- Construct an `ObjectManagerDB`
- CRUD + query
- Serializing a row
- Spring wiring
- Return-type contract
- Serving the REST contract
- Guarding generated routes and declaring access rules
- Physical names in your repository implementation
- Enum members and guarded status writes

## Construct an `ObjectManagerDB`

`ObjectManagerDB` has a no-arg constructor. Set its `DataSource` (and a
`DatabaseDriver` for the dialect), then call `init()`:

```java
import com.metaobjects.manager.ObjectConnection;
import com.metaobjects.manager.db.ObjectManagerDB;
import com.metaobjects.manager.db.driver.PostgresDriver;
import com.metaobjects.object.MetaObject;
import com.metaobjects.object.ValueObject;

import javax.sql.DataSource;
import java.util.Collection;

ObjectManagerDB om = new ObjectManagerDB();
om.setDatabaseDriver(new PostgresDriver());
om.setDataSource(/* javax.sql.DataSource */);
om.init();
```

## CRUD + query

Every CRUD/query call takes an `ObjectConnection` obtained from
`om.getConnection()`; release it with `om.releaseConnection(oc)` when done. Objects
are `ValueObject` instances created from a `MetaObject` (look the `MetaObject` up by
its fully-qualified name on the loader's registry).

```java
ObjectConnection oc = om.getConnection();
try {
    MetaObject mo = registry.findMetaObjectByName("acme::blog::Author");

    // Create
    ValueObject author = (ValueObject) mo.newInstance();
    author.setString("name", "Ada");
    om.createObject(oc, author);

    // Load (refresh an object's state by its identity)
    om.loadObject(oc, author);

    // Update
    author.setString("name", "Ada Lovelace");
    om.updateObject(oc, author);

    // Query — all rows of the MetaObject
    Collection<?> all = om.getObjects(oc, mo);

    // Delete
    om.deleteObject(oc, author);
} finally {
    om.releaseConnection(oc);
}
```

`getObjects` also has a filtered overload `om.getObjects(oc, mo, queryOptions)`
taking a `QueryOptions` (built from an `Expression`). `ValueObject` is the
map-backed runtime carrier. `om.updateObjects(oc, mo, expression, values)` writes `values` to every
matching row in one statement and returns the row count.

## Serializing a row

A `ValueObject` **is** a `Map<String, Object>`, so a default Jackson
`ObjectMapper` map-serializes it without special configuration — you may not
hit a hard failure at all. The hard failure other shapes hit is the
**`pojoAware`** codegen flavor's bean shape (a public `getMetaData()`
back-reference a bean-style mapper walks into) and any direct Gson field walk
over a `MetaObjectAware` instance — an OMDB `ValueObject` row sidesteps both.

Even so, the MetaObjects JSON layer (`JsonObjectWriter`/`JsonObjectReader`,
`com.metaobjects.io.object.json`) is the sanctioned path for an OMDB row
regardless of mapper friendliness — it's what applies the temporal wire form
(`field.date`/`field.timestamp` render per the cross-port contract; a default
mapper has no idea what shape those should take). See the codegen reference's
"Serializing generated objects" section for the write+read snippet.

## Spring wiring

`metaobjects-core-spring` (or the Spring Boot starter) declares an
`ObjectManagerDB` bean from the Spring `DataSource` and enrolls it in Spring-managed
transactions — annotate your service methods `@Transactional` and OMDB participates.
Inject the bean into your services rather than constructing it by hand.

## Return-type contract

OMDB returns **native in-process Java types**, never wire strings:

- `field.decimal` → `java.math.BigDecimal` — exact, **lossless end-to-end**, no
  float round-tripping.
- temporal fields → native date/instant types.
- `field.object` (jsonb) → a native `Map`.

Wire canonicalization (currency → integer minor units as `Long`, temporals →
ISO-8601, UUID → canonical hex) happens only when a row leaves over HTTP — at the
serialization boundary in your Spring controllers — never inside the OMDB query
path. Compute with `BigDecimal` in-process; let the HTTP layer encode.

## Serving the REST contract

`codegen-spring`'s `SpringControllerGenerator` emits `<Entity>Controller.java` per
writable entity, on the cross-port REST contract (five CRUD endpoints, `?sort`,
`?limit`/`?offset`, `?withCount=1` envelope, 404/400 envelopes). The generated
`<Entity>Repository.java` is a stubbed interface you implement against OMDB (or any
persistence layer) — wire the controller to call it. The same universal TS/Angular
web client consumes those controllers unchanged.

A view-only `object.projection` gets a READ-ONLY controller (list + get by id; every
write verb answers `405 {"error": "method_not_allowed"}`) and a read-only
`<Projection>Repository` of three methods — `list`, `count`, `findById`. **Implement it:**
the controller is picked up by component scan like any other, so a projection with no bean
behind its repository stops the application from starting
(`required a bean of type '…ShipmentSummaryRepository' that could not be found`).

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

```java
http.authorizeHttpRequests(a -> a.requestMatchers("/api/authors/**").authenticated());
```

**For any rule beyond derived CRUD permissions, declare it.** A named action or read is an
`operation.command` or `operation.query` under an `api.operational` with `@permission`, served
by `service` and `service-routes` (`<Stem>Bodies<A>`, `<Stem>Policy<A>`,
`<Stem>ServiceRoutes<A>`). The generated shell validates the input, asks your policy for
`@permission` (answering 401 with no actor, 403 when refused), and then runs your body. Never
type a permission check into a handler.

**For owner-scoped rows**, exclude that entity from the stock controllers and declare an
owner-scoped `operation.query` or `operation.command` with `@permission`. Its route, input
validation and permission point are generated, and the body reads `ctx.actor()` to filter or
enforce ownership. A non-API response (an HTML page, SSE) may be hand-written, and asks the
same policy.

Not wiring a generated controller is **not** enough. Component scan picks up every
`@RestController`, so the controller stays mounted. Exclude the entity with `<filters>` on
`SpringControllerGenerator` in the pom:

```xml
<filters><filter>!acme::notes::Note</filter></filters>
```

Then run `mvn metaobjects:generate`, and delete any `<Entity>Controller` file that an
earlier run left on disk.

## Physical names in your repository implementation

OMDB resolves columns itself — `setString("name", …)` and `getObjects` key by field — and
nothing `codegen-spring` emits carries a physical name (the DTO is a record of logical
names; the repository is a bare interface). Back the repository with the `ObjectManager` CRUD
above wherever it can express the query. Physical names appear only where it cannot, in SQL
**you** write behind `<Entity>Repository` (JDBC, jOOQ, a Spring Data query). Take them from the
generated `<Entity>Names`, never a literal, and bind every value:

```java
jdbc.query("SELECT " + AuthorNames.NAME_COLUMN + " FROM " + AuthorNames.SOURCE_PRIMARY_TABLE
         + " WHERE " + AuthorNames.ID_COLUMN + " = ?", mapper, id);
```

The class mirrors the metadata tree. Every node carries its own `TYPE`/`SUB_TYPE`/`NAME`,
so `AuthorNames.NAME` is the OBJECT's name (`"Author"`) and the physical name sits under
the member that says what it IS: `SOURCE_<ROLE>_TABLE` / `_VIEW` / `_MATERIALIZED_VIEW` /
`_PROC` / `_FUNCTION`. `<ROLE>` is `PRIMARY` or `REPLICA`, so a write-through entity's read
view has a member of its own rather than sharing the write table's. Alongside them sit
`SOURCE_<ROLE>_KIND` and, when declared, `SOURCE_<ROLE>_SCHEMA`; there is no `READ_ONLY` —
it was derived from `@kind`, never declared, so ask `SOURCE_<ROLE>_KIND`. An
`identity.secondary` or `index.lookup` carries `IDENTITY_<NAME>_INDEX` /
`INDEX_<NAME>_INDEX`, the database index name; `identity.primary` deliberately has none,
because migrate names a primary key by a dialect-conditional formula this artifact must not
restate.

`AuthorNames.COLUMNS_BY_FIELD` carries the whole map when you need to build a projection
list. It is opt-in on the JVM — add `SpringNamesGenerator` to the pom's `<generators>`
(see the codegen reference). It resolves columns through the project's one `naming` setting
in `.metaobjects/config.json` (default `snake_case`), the same setting OMDB reads at
runtime, so the constant always names the column a row lands in. This port generates no ORM
handle, so below the `ObjectManager` `<Entity>Names` is the only compile-checked route to a
physical name.

## Enum members and guarded status writes

An enum declared on a field is nested in the DTO (`OrderDto.OrderStatus`); a shared one is its
own type.

No generated Java service enforces a lifecycle yet, and `updateObject` is by primary key, so a
status change is an `updateObjects` whose `Expression` names the state it moves from. It is one
statement and returns how many rows it wrote:

```java
import acme.OrderDto.OrderStatus;
import com.metaobjects.manager.exp.Expression;

int moved = om.updateObjects(oc, order,
    new Expression("id", id).and(new Expression("status", OrderStatus.PENDING.name())),
    Map.of("status", OrderStatus.PAID.name()));
if (moved == 0) { /* it was not PENDING: refuse or skip, never ignore */ }
```

`order` is the entity's `MetaObject`, and names are field names. A read-only object, a null
expression and values with no writable field are refused. An enum with `@intValueMap` is passed as
its member here too.
