# Python server runtime

The Python runtime tier is **`metaobjects.runtime.ObjectManagerDb`** — a
metadata-driven query/CRUD engine that reads the same metadata at runtime and drives
persistence with no per-entity ORM boilerplate. It is the DB-API implementation of the
abstract `ObjectManager` contract and the cross-port analog of Java's `ObjectManagerDB`
(OMDB): a method-based API (`find_by_id` / `find_many` / `count` / `create` / `update` /
`update_many` / `delete` / `delete_many` / `relate`) that compiles a Filter dict to parameterized SQL and runs it via a
pluggable driver. It is **pure data-access** (CRUD / query / codec); schema migrations run
in your own tool or the Node `meta migrate` reference helper, not the runtime.

## Contents
- Construct an `ObjectManagerDb`
- CRUD + query
- Return-type contract
- Serving the REST contract
- Guarding generated routes and declaring access rules
- Physical names in your repository implementation
- Enum members and guarded status writes

## Construct an `ObjectManagerDb`

`ObjectManagerDb(root, driver)` takes a loaded metadata `root` plus a driver
(`PostgresDriver`, `SqliteDriver` or `MySqlDriver`) wrapping any DB-API 2 connection
(pg8000 / psycopg for Postgres). `ObjectManager` is the abstract contract: constructing it
raises a `TypeError` naming `ObjectManagerDb`, so annotate hand-written code that only calls
the methods with `ObjectManager` and construct `ObjectManagerDb`:

```python
import pg8000
from metaobjects import load_directory
from metaobjects.runtime import ObjectManagerDb, PostgresDriver

result = load_directory("metaobjects")     # same canonical JSON every port reads
conn = pg8000.connect(...)                 # any DB-API 2 connection
om = ObjectManagerDb(result.root, PostgresDriver(conn))

with om.transaction():                     # one commit for every write in the block
    om.create("Author", {"name": "Ada"})   # a raise inside rolls all of it back
```

Outside `om.transaction()`, every write is committed at once. Use the block when writes belong together.

## CRUD + query

Rows come back as **plain dicts keyed by metadata field name**, values native (see
below). Write calls take a field-keyed dict of values in their native authoring forms;
the write codec coerces each to the native Python type the driver binds:

```python
# Create — returns the inserted row (incl. any server-generated PK) via RETURNING
author = om.create("Author", {"name": "Ada"})

# Read
one  = om.find_by_id("Author", author["id"])
rows = om.find_many("Author", {"name": {"like": "Ada%"}},
                    sort=[("createdAt", "desc")], limit=25, offset=0)
n    = om.count("Author", {"name": {"eq": "Ada"}})

# Update (partial, by PK), update by filter, delete
om.update("Author", author["id"], {"name": "Ada Lovelace"})   # None if no row matched
om.update_many("Author", {"name": "Ada"}, {"name": "Ada Lovelace"})  # rows written
om.delete("Author", author["id"])                             # bool
om.delete_many("Author", {"name": "Ada Lovelace"})            # rows removed; also works for a key with several parts
```

`create()` stamps `@autoSet` timestamps (`createdAt` / `updatedAt`) with a shared `now()`,
**overriding** any caller-supplied value, and `update()` strips `onCreate`-only columns. For
a data import/restore that must preserve original timestamps, use `insert_preserving()`.

The Filter dict is `{field: value}` (equality shortcut), `{field: {op: value}}` (typed
ops), or `{"and": [filter, ...]}` (combinator). The operator set is the closed cross-port
nine — `eq` `ne` `gt` `gte` `lt` `lte` `in` `like` `isNull`. `relate()` traverses an M:N
relationship from a source record to its related rows (hetero / directed / symmetric
self-joins), resolved generically from the junction's `identity.reference` children.

## Return-type contract

`ObjectManager` returns **native in-process Python types**, never wire strings (ADR-0019),
verified by the port's runtime-return-type test:

- `field.decimal` → `decimal.Decimal` — exact, **lossless end-to-end**, never via float.
- temporal fields → native `datetime` / `date` / `time`.
- `field.object` / jsonb → a native `dict` (pg8000 decodes jsonb).
- `field.uuid` → `uuid.UUID`; `field.currency` → a native `int` (integer minor units).

Wire canonicalization (currency → integer minor units, temporals → ISO-8601, UUID →
canonical hex) happens only at the serialization boundary, never inside the query path.
Compute with `Decimal` in-process; let the encoding layer emit the wire form. Currency is
integer minor units on the wire; the runtime never formats — formatting is client-side in
the universal (TS/Angular) web client. (Port-specific note: because pg8000 returns a plain
`int` for both INTEGER and BIGINT, `ObjectManager` exposes each query's per-column Postgres
OIDs via `last_column_oids` so the **canonical serializer** — the persistence-conformance
boundary — can apply the cross-port BIGINT→string rule. The generated FastAPI router serves
`field.long` as a JSON number, and the row *values* always stay native.)

## Serving the REST contract

The `routes` generator (run via `metaobjects gen`) emits a **FastAPI `APIRouter`** per
writable entity (`source.rdb @kind="table"`) on the cross-port REST contract (five CRUD
endpoints, `?filter[field][op]=`, `?sort=field:asc`, `?limit`/`?offset`, `?withCount=1`
envelope, 400/404 envelopes). Each router declares a repository **`Protocol`** you
implement and inject via FastAPI's `app.dependency_overrides` — back it with
`ObjectManager`, or your own SQLAlchemy Core / asyncpg code. There is **no** generated
`main.py`; create one and mount each guarded router (`author_router.include(app, policy=..., get_actor=...)`
under `api.guard: "required"`, the `metaobjects init` default). The same
universal TS/Angular web client consumes those routes unchanged.

Two shape notes (do **not** hand-edit generated files around them): the generated router
assumes a **single-field** PK (a composite PK takes `@fields[0]`), and the PK's type is
**derived from its field subtype** — a `field.uuid` PK binds `uuid.UUID` on the route and
Protocol, not `int`. The PATCH body is typed `dict[str, Any]` **deliberately**: the generated
`<Entity>Create` / `<Entity>Patch` Pydantic models already validate constraints over HTTP,
and the `dict` seam preserves the present-key PATCH tristate (absent ≠
explicit-null) — retyping the PATCH parameter to the model would collapse that tristate.

### Guarding generated routes and declaring access rules

Set `"api": {"guard": "required"}` in `.metaobjects/config.json` (what `metaobjects init`
writes for a new project) and include `service` beside `routes` in `metaobjects.config.yaml`.
Every generated router then asks your `<Stem>Policy` on every derived CRUD verb
(`<package>.<Entity>.<verb>`, answering `401 unauthenticated` with no actor and `403 forbidden`
when refused) and mounts through `include(app, *, policy, get_actor)` — omitting either raises
`TypeError` at import:

```python
author_router.include(app, policy=my_policy, get_actor=actor_from_request)
app.dependency_overrides[author_router.get_repository] = lambda: author_repo
```

**For any rule beyond derived CRUD permissions, declare it.** A named action or read is an
`operation.command` or `operation.query` under an `api.operational` with `@permission`, served
by `service` and `service-routes` (`<Stem>Bodies`, `<Stem>Policy`,
`<stem>_service_routes.router` included before CRUD routers). The generated shell validates
the input, asks your policy for `@permission` (answering 401 with no actor, 403 when refused),
and then runs your body. Never type a permission check into a handler.

**For owner-scoped rows**, omit stock CRUD for that entity (do not include its router, or
exclude it in `metaobjects.config.yaml`) and declare an owner-scoped `operation.query` or
`operation.command` with `@permission`. Its route, input validation and permission point are
generated, and the body reads `ctx.actor` to filter or enforce ownership. A non-API response
(an HTML page, SSE) may be hand-written, and asks the same policy.

## Physical names in your repository implementation

`ObjectManager` calls key by field name (`om.find_many("Author", {"name": …})`) and
resolve the column themselves, so that path never needs a physical name: use it first. Only
where it cannot express the query is SQL yours to write, with every value bound. The moment the
repository `Protocol` is backed by your own SQLAlchemy Core / asyncpg / psycopg code, it
does — and nothing Python generates carries one: the Pydantic models, create/patch
shapes, router and allowlist all key by field. Take it from the generated
`<entity_snake>_names.py` (`names` is opt-in — list it in a target's `generators`):

```python
from generated.author_names import (
    AUTHOR_SOURCE_PRIMARY_TABLE, AUTHOR_CREATED_AT_COLUMN, AUTHOR_ID_COLUMN,
)

row = await conn.fetchrow(
    f"SELECT {AUTHOR_CREATED_AT_COLUMN} FROM {AUTHOR_SOURCE_PRIMARY_TABLE} "
    f"WHERE {AUTHOR_ID_COLUMN} = $1",
    author_id,
)
```

This port generates no ORM handle, so the constants are the only checked names below the
`ObjectManager`.
The constants and the `ObjectManager` both resolve columns through the project's one `naming`
setting in `.metaobjects/config.json` (default `snake_case`), so the constant always names
the column a row lands in.

## Enum members and guarded status writes

An enum declared on a field generates `class OrderStatusEnum(str, Enum)` (`<Entity><Field>Enum`)
in the entity's module, beside the field, which stays typed `Literal[...]`. A shared enum (a
package-level abstract `field.enum` the field `extends`) generates `class OrderStatus(str, Enum)`
in `enums.py`. Member names are upper-cased and `.value` is the declared member.

No generated Python service enforces a lifecycle yet, and `om.update` is by primary key, so a
status change is an `om.update_many` whose filter names the state it moves from. It is one
statement and returns how many rows it wrote:

```python
from generated.Order import OrderStatusEnum

moved = om.update_many(
    "Order",
    {"id": order_id, "status": OrderStatusEnum.PENDING.value},
    {"status": OrderStatusEnum.PAID.value},
)
if moved == 0:
    ...  # it was not PENDING: refuse or skip, never ignore
```

A read-only object, an empty filter and data with no column are refused with `ValueError`.
`updatedAt`-style `@autoSet` columns are stamped as `update()` does. An enum with `@intValueMap` is
passed as its member here too.
