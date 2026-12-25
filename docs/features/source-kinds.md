# Source kinds

`source.rdb` is the single relational-database source subtype. The pre-v2 split
of `source.dbTable` / `source.dbView` is **retired**; the form is now
`source.rdb` with a `@kind` attribute that determines read-only-ness and codegen
dispatch.

| `@kind` | Read-only | Default? | Typical use |
|---|---|---|---|
| `table` | No | Yes (when `@kind` omitted) | Persisted entity |
| `view` | Yes | – | Projection — read-only Zod, read-only routes, read-only finders |
| `materializedView` | Yes | – | Same as `view`, refresh discipline is host-app's concern |
| `storedProc` | Yes | – | Read-only projection backed by a stored procedure |
| `tableFunction` | Yes | – | Read-only projection backed by a parameterized table-valued function |

Read-only-ness drives the codegen dispatch: a `view`-kind projection emits read-only
Zod, no mutation routes, and read-only finders. A `table` emits the full CRUD surface.

A read-only `@kind` (`view` / `materializedView` / `storedProc` / `tableFunction`) may
only be an object's **primary** source on an `object.projection` — a derived, read-only
representation (see [ADR-0028](../../spec/decisions/ADR-0028-object-taxonomy-projection-value-purity.md)).
An `object.entity`'s primary source must be a writable `@kind` (`table`); declaring an
entity over a read-only primary source is a load error
(`ERR_ENTITY_PRIMARY_SOURCE_READONLY`). A read-only source may still appear on an entity
in a non-primary read `@role`.

## Authoring

### Table (default)

```json
{
  "object.entity": {
    "name": "Author",
    "children": [
      { "source.rdb": { "@table": "authors" } },
      { "field.long":   { "name": "id" } },
      { "field.string": { "name": "name", "@required": true } },
      { "identity.primary": { "@fields": "id" } }
    ]
  }
}
```

`@kind` is omitted — it defaults to `"table"`. `@table` is the physical table name
(NOT `@name`).

### Entity read-view — the `SELECT A.*, extras` legacy shape

The single most common legacy view is an entity's **own** columns plus a joined extra:

```sql
CREATE VIEW order_with_customer AS
  SELECT o.*, c.name AS customer_name
  FROM   orders o JOIN customers c ON o.customer_id = c.id;
```

This is **not** a projection — it is the `Order` entity *with a read route*. Reach for an
**entity read-view** first: an `object.entity` that keeps its writable `table` source and
adds a **non-primary** read-only `view` source, declaring only the *extra* as a derived
(`origin.*`) field. The entity's own field set **is** the `o.*`, so you re-state nothing
but the extra. The FR-024 §7 contract: writes route to the table (derived fields don't exist
there and are excluded from the write codecs); reads route to the view; the `CREATE VIEW` DDL
is emitted by `meta migrate` from the **same assembly logic** as a projection view — one
emitter, two hosts.

> **Status — shipped in all six ports.** Both halves have landed: the schema/write half
> ([#213](https://github.com/metaobjectsdev/metaobjects/issues/213)) keeps derived fields OFF
> the write table and emits the replica view (verified by a real-Postgres round-trip), and the
> codegen READ half ([#214](https://github.com/metaobjectsdev/metaobjects/issues/214)) routes
> generated **reads** to the replica view and carries the derived fields on the entity read
> **type** — a create/update re-reads the row through the view by primary key, so the returned
> value carries the derived columns (read-your-writes). Writes still target the table and exclude
> derived fields. (A flattened `field.object` on a write-through entity is refused at `meta gen`
> with a `CodegenError` in TypeScript: the replica view has no flattened-member form yet. Use
> `@storage: jsonb` there. See [field-types.md](field-types.md).)

```json
{
  "object.entity": {
    "name": "Order",
    "children": [
      { "source.rdb": { "@role": "primary", "@table": "orders" } },
      { "source.rdb": { "@role": "replica", "@kind": "view", "@table": "v_order_with_customer" } },
      { "field.long":   { "name": "id" } },
      { "field.long":   { "name": "customerId", "@required": true } },
      { "field.string": { "name": "customerName",
        "children": [ { "origin.passthrough": { "@from": "Customer.name" } } ] } },
      { "relationship.association": { "name": "customer", "@objectRef": "Customer", "@cardinality": "one" } },
      { "identity.primary":   { "name": "pk", "@fields": "id" } },
      { "identity.reference": { "name": "ref_customer", "@fields": ["customerId"], "@references": "Customer" } }
    ]
  }
}
```

#### Keep the view on a second object: extend the entity

When the plain entity should stay as it is, put the view and the extra fields on a second
entity that `extends` it:

```json
{
  "object.entity": {
    "name": "OrderListing",
    "extends": "Order",
    "children": [
      { "source.rdb": { "@role": "replica", "@kind": "view", "@view": "v_order_listing" } },
      { "field.string": { "name": "customerName",
        "children": [ { "origin.passthrough": { "@from": "Customer.name", "@via": "Order.customer" } } ] } }
    ]
  }
}
```

`OrderListing` inherits its writable source, so it does not repeat `orders`. Both objects are
served. A write to either one goes to the one table, `OrderListing` is read through its view,
and `customerName` is read-only. `meta migrate` makes one table and one view for the pair, and
no port's generated code declares the table twice. A model that also repeats the table on
`OrderListing` loads and means the same.

The pair shares the table only while both of these hold:

- **The extending entity declares a read-only source of its own.** Without one it reads the same
  rows as its base under a second name, and `meta migrate` refuses the pair.
- **It stores nothing the base's table does not.** Every field it adds is derived, and it adds no
  key, index, enforced reference or validator.

It may declare an inherited field, key, index, relationship or validator again, as long as the
column or constraint stays the same. That is how the extending entity gets its own form or grid
view of an inherited field. Use `extends` so that the field keeps its length, column and the rest:

```json
{ "field.string": { "name": "note", "extends": "Order.note",
  "children": [ { "view.textarea": { "name": "form" } } ] } }
```

A view, a title, a description or a filter flag never matters. An attribute that shapes the column
or constraint does: `@column`, `@maxLength`, `@required`, `@default`, `@fields`, `@onDelete` and
the like, the subtype, `isArray` and a field's validators. When one differs, `meta migrate` refuses
the pair with `ERR_DUPLICATE_SQL_NAME` and says what differs, for example
`field "note": @maxLength is 10 on acme::OrderListing and 200 on acme::Order`. Declare the storage
on the base, or give the extending entity a table of its own.

Two entities on one table that do not extend one another are still refused the same way, and an
object with no writable source, own or inherited, is still refused at load
(`ERR_SOURCE_NO_PRIMARY`). `fixtures/shared-table-conformance/` holds the cases every port answers.

A derived field must be **providable** — a read-capable source must be able to carry it. A
derived field on a table-only entity (no read source) is a load error
(`ERR_DERIVED_FIELD_NO_READ_SOURCE`), with one exception: an entity's `origin.first` or
`origin.computed` field that some projection **reaches** — through a `@filter` key or to-one
path, a passthrough `@from`, or a field bound to it with `extends` — needs no read source of its
own. The projection's view inlines it where it is reached (an `origin.computed` as its expression
over the reached row, an `origin.first` as a correlated subquery keyed on it); an
`origin.aggregate` has no row-level form and is refused there. The entity's table gets no column
for it: the generated entity, DbContext, Kotlin, Python `ObjectManager` and Java OMDB mappings
leave such a field out of table reads and writes. `fixtures/conformance/entity-derived-filter-gate`
pins the shape: an agreement flag declared once on `Member` and filtered on by every gated
projection.

### Entity read-view vs projection — which to reach for

| Use an **entity read-view** when | Use a **projection** when |
|---|---|
| the extras sit over the entity's **own** table | it is an independent **exposure contract** |
| same read trust-domain — a new entity field appearing in the view is correct, not a leak | a subset / **renamed** columns / versioned / external consumers |
| you can still INSERT the base and it is the record of truth | keyless, multi-base, or proc-backed; all-derived; borrowed / no identity |

Two boundaries push you to a projection instead of an entity read-view:

- **Renamed base columns.** A field carries one `@column` per paradigm, so renaming a base
  column *in the view* is the projection's whole point — a projection field maps an
  `extends`-bound source column to a new `@column`.
- **Row-filtered views** (`… WHERE status = 'active'`, soft-delete). An entity read-view
  exposes the whole entity; a projection can carry a row-scope `@filter`
  ([#207](https://github.com/metaobjectsdev/metaobjects/issues/207)) that lowers to the view's
  outer `WHERE` — the metadata-managed alternative to a hand-written soft-delete/status view.

### View — projection over an existing entity

When the read shape is an **independent exposure contract** (a subset, renamed columns, a
versioned or externally-consumed shape — see the decision table above) rather than the
owning entity's own columns, declare it as an `object.projection`, not an `object.entity`
(an entity's primary source must be writable). A projection's identity is optional and, when
present, MUST extend an entity identity; the example below omits it (a keyless read
model).

> **Projection identities and the `@fields` attribute.** When a projection declares an
> identity by extending an entity's identity, the `@fields` attribute is optional. When
> omitted, the loader derives the identity key from the projection's fields that pass
> through the base identity's key field(s). When a projection passes the key through on a
> renamed field, omitting `@fields` (the recommended form) lets the loader automatically
> compute the key — if you instead declare `@fields` explicitly and name a different field,
> the declaration is honored but diverges from what the key actually is. Use the derived
> form (omit `@fields`) whenever the projection's key field is derived from or passed
> through from the base identity, and use explicit `@fields` only when the key is redefined
> to an unrelated field.

**The view's SQL is generated — never hand-write it.** The `CREATE VIEW` body is
derived from the projection's `origin.*` children (passthrough columns, aggregates,
collections) and emitted by the Node `meta migrate` (the Node migrate engine is the
reference helper for every port, a native tool equally good — ADR-0015 Amendment 2). Hand-authoring the view SQL for a shape the origins can
express is a second source of truth that drifts silently — and because an unmodeled DB
view is *unmanaged*, `meta verify --db` can't even see it. Reach for a hand-written
view **only** when a construct origins can't express (recursive CTE, window function,
set operation) blocks projection authoring — then carry that body in the `source.rdb`
**`@sql`** escape ([#208](https://github.com/metaobjectsdev/metaobjects/issues/208), ADR-0043),
which keeps it tool-managed (registered, fingerprinted, drift-checked) instead of
accidentally-unmanaged in a hand-edited migration file.

On Postgres every relation a generated view reads is **schema-qualified**: its `@schema`, or
`public` when none is declared (`FROM public.orders o`, `JOIN crm.customers c`; ruling R54). A
bare name binds through the `search_path` current when the view is created, so a view in
`reporting` over a bare `orders` is one `search_path` away from reading a `reporting.orders`.
SQLite and D1 have no schemas there and stay bare. A report view follows the same rule.

```json
{
  "object.projection": {
    "name": "AuthorView",
    "children": [
      { "source.rdb": { "@kind": "view", "@table": "v_author" } },
      { "field.long":   { "name": "id", "@required": true,
        "children": [ { "origin.passthrough": { "@from": "Author.id" } } ] } },
      { "field.string": { "name": "name", "@required": true,
        "children": [ { "origin.passthrough": { "@from": "Author.name" } } ] } },
      { "field.long":   { "name": "postCount",
        "children": [ { "origin.aggregate": {
          "@agg": "count", "@of": "Post.id", "@via": "Author.posts" } } ] } }
    ]
  }
}
```

`origin.*` children declare where each field's value comes from — see
[templates-and-payloads.md](templates-and-payloads.md) for the full `origin`
vocabulary (`passthrough`, `aggregate`, `collection`, `computed`, `first`).

A `count`/`sum`/`avg`/`min`/`max` can be **row-scoped** with an optional `@filter` — a
structured predicate (the same shape as a preset filter) that the view emitter renders
as SQL `FILTER (WHERE …)` (Postgres) or a portable `CASE WHEN` (SQLite). For example, a
max over only the active rows — the filtered-scalar shape a plain aggregate can't express:

```json
{ "field.int": { "name": "activeMax", "children": [
  { "origin.aggregate": { "@agg": "max", "@of": "Week.ordinal",
    "@via": "Program.weeks", "@filter": { "status": "active" } } }
]}}
```

**`sum` / `avg` / `min` / `max` need a scalar `@of`.** A value-object field (`field.object`,
flattened or jsonb) is several columns or a document, so there is no one column to reduce, and a
Money-shaped sum would add amounts in different currencies. The loader refuses it in every port
(`ERR_INVALID_ORIGIN`); model the amount as its own scalar field and group by its currency.
`count` still counts rows.

**More `origin.aggregate` reductions (#195).** Beyond the scalar reduces, `@agg` also takes
`any` / `all` (predicate quantifiers over a `@filter` — `@of` forbidden; empty set →
`any=false`, `all=true`) and `collect` (an array rollup of `@of` into an `isArray` field,
with optional `@distinct` / `@orderBy`; `[]` on the empty set). Two sibling origin subtypes
round out the read-model vocabulary: **`origin.computed`** carries a closed `@expr`
expression grammar (a derived scalar computed from other fields), and **`origin.first`** picks
one related row's column along a `@via` path (an argmax-style projection; nullable).

**Expressions and relative dates.** An `origin.computed` `@expr` may use `case`
(`{ "case": [ { "when": …, "then": … } ], "else": … }`, or with an `operand` for the simple
form) and `now` (the current instant), and a `{ "field": … }` ref in it names one of the
projection's own fields first (a passthrough, an `origin.first` or another `origin.computed`,
never itself or an aggregate), else a base field. An `origin.first` or `origin.aggregate`
`@filter`, like a projection's, may hold a relative date (`{ "now": "-P7D" }`, see
[reporting.md](reporting.md#relative-dates-in-filters)). Every port's loader validates these.

**Segments and correlated filters.** An `origin.first` or `origin.aggregate` may scope its
related rows by a `@segment` declared on that entity (ANDed with its `@filter`), and its
`@filter` may compare a related column with a base-row field
(`{ "statusId": { "eq": { "field": "statusId" } } }`); the null-safe `isDistinctFrom` /
`isNotDistinctFrom` take only such an operand. Every port's loader validates them
(`ERR_INVALID_ORIGIN` for a `@segment` the entity does not declare, `ERR_BAD_ATTR_FILTER` for
an unknown base field or another op).

All of the above lowers into the view `meta migrate` creates, which every port reads: a segment's
predicate is ANDed into the related rows' scope, a base-row operand compares against the base
alias (`IS [NOT] DISTINCT FROM` on Postgres, `IS NOT` / `IS` on SQLite), and a relative date is
evaluated when the view is queried, on the UTC clock.

**Projection row-scope `@filter` (#207).** Distinct from the *per-aggregate* `@filter` above,
an **object-level `@filter` on an `object.projection`** scopes the whole view's rows — it
lowers to the view's outer `WHERE`. This is the metadata-managed way to express a
soft-delete / status / type view without hand-writing SQL:

```json
{ "object.projection": { "name": "ActivePrograms",
  "@filter": { "status": { "eq": "active" } },
  "children": [
    { "source.rdb": { "@kind": "view", "@view": "v_active_programs" } },
    { "field.long":   { "name": "id",   "extends": "Program.id" } },
    { "field.string": { "name": "name", "children": [ { "origin.passthrough": { "@from": "Program.name" } } ] } },
    { "identity.primary": { "name": "id", "extends": "Program.id" } }
]}}
```

For a genuinely-irreducible view body (recursive CTE, window function) that no `origin.*`
can express, carry it in the `source.rdb` **`@sql`** escape rather than hand-writing it
outside the tool — see [migrations-and-drift.md](migrations-and-drift.md) and
[ADR-0043](../../spec/decisions/ADR-0043-ddl-ownership-escape-valves.md).

### Stored procedure

```json
{
  "object.projection": {
    "name": "AuthorStats",
    "children": [
      { "source.rdb": { "@kind": "storedProc", "@table": "sp_author_stats" } },
      { "field.long":   { "name": "authorId" } },
      { "field.long":   { "name": "publishedCount" } }
    ]
  }
}
```

### `@schema` for namespaced databases

```json
{ "source.rdb": { "@table": "authors", "@schema": "blog" } }
```

Postgres default is `public`; SQLite rejects non-default `@schema` values at load
time.

A generated view follows the tables it reads: on Postgres a projection or report
view qualifies a relation — its base table and every joined one — with that
entity's `@schema` only when the entity declares one, so a table in the default
schema stays unqualified and the view resolves it through the connection's
`search_path`, exactly as the table DDL does. SQLite and MySQL view bodies never
qualify.

## Multi-source via `@role`

An entity may have multiple `source.rdb` children. `@role` is exactly
`primary | replica` (#212 — the former `index` / `cache` / `publish` / `mirror`
members are retired, reserved-not-registered; a role member re-enters the
registry only when a shipping consumer dispatches on it). Exactly one source
must carry `@role: "primary"` (`primary` is also the default when `@role` is
omitted), and an entity that declares only a `replica` may inherit it from the entity it extends; every additional source is `@role: "replica"` — typically a
read-replica or the read-only view of an entity read-view (#214). `@role` is a
**designation**, not a routing mechanism: consumers test "is this the primary?"
— writes go to the primary source and reads to a read-only-kind replica — and
nothing ever dispatched on the retired members (ADR-0007 Amendment 2). Only `source.rdb`
children count toward the one-primary rule; `source.document` and `source.search` take no
`@role`, and an object whose only sources are those is treated as having no relational source.
Migrating a retired member:
[value-assembly-origins-and-source-role-shrink.md](migrations/value-assembly-origins-and-source-role-shrink.md).

```json
{
  "object.entity": {
    "name": "Author",
    "children": [
      { "source.rdb": { "@role": "primary", "@table": "authors" } },
      { "source.rdb": { "@role": "replica", "@table": "authors_ro" } }
    ]
  }
}
```

## What each port generates

### TypeScript

A `table`-kind source generates a `pgTable(...)` + writable Zod + the full CRUD
route surface. A `view`-kind source generates a `pgView(...)` + read-only Zod + a
read-only finder, and `meta migrate` emits the `CREATE VIEW` DDL inferred from the
`origin.*` children.

```ts
// generated/acme/blog/AuthorView.ts
import { pgView, bigint, text } from "drizzle-orm/pg-core";
import { AuthorViewNames } from "./AuthorView.names";

// View declaration — Drizzle uses this for typed SELECT queries. The SQL view is
// created/managed by migrate-ts; .existing() tells Drizzle not to emit DDL for it.
export const authorViewView = pgView(AuthorViewNames.sources.primary.view, {
  id:        bigint(AuthorViewNames.fields.id.column, { mode: "number" }).notNull(),
  // `text`, not `varchar(200)`: origin.passthrough does not inherit the source field's
  // attrs, so the projection's `name` carries no @maxLength of its own.
  name:      text(AuthorViewNames.fields.name.column).notNull(),
  postCount: bigint(AuthorViewNames.fields.postCount.column, { mode: "number" }),
}).existing();

export const AuthorViewSchema = z.object({
  id: z.number(),
  name: z.string(),
  postCount: z.number().nullable(),
});

export type AuthorView = z.infer<typeof AuthorViewSchema>;
// no createAuthorView / updateAuthorView / deleteAuthorView — read-only.
```

Read-schema nullability mirrors the view column: a field that is not `@required`
(here `postCount`, a derived aggregate) is nullable in the view's SELECT type, so
its Zod read field is emitted as `.nullable()` — matching what
`db.select().from(view)` actually returns. A `@required` field (`name`) stays
non-null, and so does every field of the projection's **primary identity** even
without `@required` (`id` here): the base entity's PK sits on the `FROM` side of
every synthesized view, so it can never be NULL — the view column gets
`.notNull()` and the read schema stays non-nullable, matching the generated
queries (`find<Projection>ById(db, id: string)`) and api-docs, which already
treat the PK as non-null.

### Java

OMDB resolves the physical write table via `@table` and reads through the object's own
read-only `@kind: "view"` source when it declares one — including a `@role: "replica"`
read view on a writable or extended entity (writes still target the primary `@table`,
leaving derived `origin.*` fields out of INSERT/UPDATE). A `@kind: "view"` primary source on
an `object.projection` is read-only at the ObjectManager layer (mutating ops throw). The
`CREATE VIEW` body
is emitted by the TS toolchain (`meta migrate`) from the `origin.*` aggregate /
passthrough metadata; the `meta:migrate` Maven goal was removed.

```java
// OMDB ObjectManager — exact API:
List<Author>      authors = om.getObjectsBy(Author.class, /* filter */);
List<AuthorView>  views   = om.getObjectsBy(AuthorView.class, /* filter */);
// om.persist(view) → throws — AuthorView is read-only.
```

### Kotlin

`KotlinExposedTableGenerator` generates an Exposed `Table` object for `@kind:
"table"`. For `@kind: "view"` it generates a read-only `Table` wrapper with the
same column mapping; the `CREATE VIEW` body is emitted by the TS toolchain
(`meta migrate`) — the `meta:migrate` Maven goal was removed.

```kotlin
// generated/acme/blog/AuthorViewTable.kt — read-only
object AuthorViewTable : Table("v_author") {
    val id        = long("id")
    val name      = varchar("name", 200)
    val postCount = long("post_count")
    override val primaryKey = PrimaryKey(id)
}
```

### C#

`MetaObjects.Codegen` emits `OwnsOne` / `DbSet` wiring as appropriate; for `@kind:
"view"` the generated `AppDbContext` calls `entity.ToView(AuthorViewNames.SourcePrimaryView)` —
`names` is the opt-in C# constants generator, so when selected the view name is referenced from the
generated constants artifact, not respelled. The `CREATE VIEW` body is emitted by the
**Node** `meta migrate` reference helper, or printed by `meta schema` for your own migration tool
(ADR-0015; the C# migrate surface was removed), not by `dotnet meta`.

```csharp
// generated/AppDbContext.cs (excerpt) — view registration
modelBuilder.Entity<AuthorView>().ToView(AuthorViewNames.SourcePrimaryView).HasKey(v => v.Id);
```

Other `@kind` values (`storedProc`, `tableFunction`, `materializedView`) — partial
coverage; see [`ports/csharp.md`](../ports/csharp.md) for current support.

### Python

The Python loader recognizes `source.rdb` and all `@kind` values; the codegen
emits a Pydantic `BaseModel` either way (read-only-ness is a runtime concern). Persistence
+ migration codegen for non-`table` kinds are in progress.

```python
# generated/AuthorView.py — a read-only model, shaped like a table-kind entity's
class AuthorView(BaseModel):
    id: int | None = None
    name: str
    postCount: int | None = None
```

## Verified by

The following conformance fixtures gate this feature's behavior across ports:

**`source.rdb` paradigm**

- [`fixtures/conformance/source-rdb-column/`](../../fixtures/conformance/source-rdb-column/) — `@column` (renamed from `@dbColumn`) physical-name attr
- [`fixtures/conformance/source-rdb-referential-actions/`](../../fixtures/conformance/source-rdb-referential-actions/) — `@onDelete` / `@onUpdate` on relationships

**`@kind: "table"` (pre-v2 `source.dbTable`)**

- [`fixtures/conformance/source-db-table-explicit/`](../../fixtures/conformance/source-db-table-explicit/) — explicit table source
- [`fixtures/conformance/source-db-table-with-schema/`](../../fixtures/conformance/source-db-table-with-schema/) — `@schema` honored
- [`fixtures/conformance/source-db-table-default-schema-omitted/`](../../fixtures/conformance/source-db-table-default-schema-omitted/) — default schema omitted from output

**`@kind: "view"` projections (pre-v2 `source.dbView`)**

- [`fixtures/conformance/source-db-view-projection/`](../../fixtures/conformance/source-db-view-projection/) — view with origins
- [`fixtures/conformance/source-db-view-with-schema/`](../../fixtures/conformance/source-db-view-with-schema/) — `@schema` on view

**Entity read-view (derived field must be providable)**

- [`fixtures/conformance/error-derived-field-no-read-source/`](../../fixtures/conformance/error-derived-field-no-read-source/) — a derived (`origin.*`) field on a table-only entity (no read-capable source) is `ERR_DERIVED_FIELD_NO_READ_SOURCE`

**Multi-source via `@role`**

- [`fixtures/conformance/source-multi-source-roles/`](../../fixtures/conformance/source-multi-source-roles/) — primary + secondary sources on one object
- [`fixtures/conformance/error-source-multiple-primary/`](../../fixtures/conformance/error-source-multiple-primary/) — exactly one primary required
- [`fixtures/conformance/error-source-no-primary/`](../../fixtures/conformance/error-source-no-primary/) — at least one primary required

**Query semantics against `source.rdb`** (cross-port runtime contract)

- [`fixtures/persistence-conformance/queries/`](../../fixtures/persistence-conformance/queries/) — `get-by-id`, `list-*`, `count`, `filter-*`, `projection-aggregate` against the shared `canonical/` metadata. Every port that ships a runtime tier asserts identical normalized result rows.

Cross-port runner coverage: TS / Java / Kotlin / C# / Python all execute these
via their respective conformance runners. See [`docs/CONFORMANCE.md`](../CONFORMANCE.md)
for the per-port pass/skip ledger.

## See also

- [entities.md](entities.md) — the host node `object.entity`
- [templates-and-payloads.md](templates-and-payloads.md) — `origin.*` subtypes used by views
- [migrations-and-drift.md](migrations-and-drift.md) — how `meta migrate` emits view + table DDL
- [ADR-0007](../../spec/decisions/ADR-0007-source-v2-paradigm-subtypes-multisource.md) — design rationale
