# Field types

A **field** is a typed leaf of an entity. The metamodel ships a closed vocabulary
of field subtypes; each port maps the subtype to its idiomatic native type, its DB
column type, and (where appropriate) its validator. The wire format is identical
across ports — a `field.currency` is integer minor units everywhere; a
`field.timestamp` is ISO-8601 with timezone everywhere.

## Field subtype reference

| Subtype | TS | Java | Kotlin | C# | Python | DB (Postgres) |
|---|---|---|---|---|---|---|
| `field.string` | `string` | `String` | `String` | `string` | `str` | `varchar(@maxLength ?: 255)` |
| `field.int` | `number` | `Integer` | `Int` | `int` | `int` | `integer` |
| `field.long` | `number` (or bigint) | `Long` | `Long` | `long` | `int` | `bigint` |
| `field.double` | `number` | `Double` | `Double` | `double` | `float` | `double precision` |
| `field.float` | `number` | `Float` | `Float` | `float` | `float` | `real` |
| `field.decimal` | `string` | `BigDecimal` | `BigDecimal` | `decimal` | `Decimal` | `numeric(@precision, @scale)` |
| `field.boolean` | `boolean` | `Boolean` | `Boolean` | `bool` | `bool` | `boolean` |
| `field.date` | `Date` | `LocalDate` | `LocalDate` | `DateOnly` | `date` | `date` |
| `field.time` | `string` | `LocalTime` | `LocalTime` | `TimeOnly` | `datetime.time` | `time` |
| `field.timestamp` | `Date` | `Instant` | `Instant` | `DateTimeOffset` | `datetime` | `timestamp with time zone` |
| `field.currency` | `number` (minor units) | `Long` (minor units) | `Long` (minor units) | `long` (minor units) | `int` (minor units) | `bigint` |
| `field.uuid` | `string` | `UUID` | `UUID` | `Guid` | `UUID` | `uuid` |
| `field.uri` | `string` | `java.net.URI` | `java.net.URI` | `Uri` | `AnyUrl` | `text` |
| `field.inet` | `string` | `InetAddress` | `InetAddress` | `IPAddress` | `IPvAnyAddress` | `inet` |
| `field.duration` | `string` (ISO-8601) | `java.time.Duration` | `java.time.Duration` | `TimeSpan` | `timedelta` | `interval` |
| `field.enum` | union + `z.enum` | `Enum` | `enum class` | `enum` | `Literal` inline, with an importable `<Entity><Field>Enum` beside it; an `Enum` in `enums.py` when shared by `extends`; both have `UPPER_CASE` members | `varchar` + `CHECK` |
| `field.object` | nested type | nested class | nested data class | nested class | nested Pydantic model | per `@storage` |
| `field.map` | `Record<string, V>` | `Map<String, V>` | `Map<String, V>` | `Dictionary<string, V>` | `dict[str, V]` | `jsonb` |

That is the whole registered vocabulary — 18 concrete subtypes. `field.base` is an
abstract registry anchor, never authored (`ERR_ABSTRACT_SUBTYPE_AUTHORED`).

Five rows need a footnote:

- **`field.decimal`** is exact in every port's own type. TypeScript's type is a string.
  Postgres and MySQL keep the declared `numeric(@precision, @scale)` exactly; SQLite and D1 have
  no decimal type and keep 15 significant digits, so `meta migrate` warns for a decimal there
  with `@precision` above 15. On the JSON wire, each port writes its language's standard form
  by default: a number in C#, Java and Kotlin (`12.50`), and a string in Python and TypeScript
  (`"12.50"`). The project setting `"wire": { "decimals": "string" }` makes every port write
  the canonical string of ADR-0019 Amendment 1 (`"12.5"`, zero as `"0"`). Input takes a string
  or a number in every mode, and a value past `@scale` or `@precision` is refused, never
  rounded. [api-contract.md, "The wire setting"](api-contract.md#the-wire-setting) has the
  per-port table.

- **`field.uri` / `field.inet`** bind a native URL/IP type on every port but TypeScript,
  which has none (the same reason `field.uuid` is a `string` there). `@lenient: true`
  degrades both to a plain string with no validator, and takes the `inet` column down to
  `text`.
- **`field.duration`** is a fixed-length span: days, hours, minutes and seconds. A calendar
  span ("every 3 months") is not one, because a month has no fixed length: model it as an int
  and a unit. On the wire each port writes its own language's standard form by default (a C#
  `TimeSpan` is `"01:30:00"`), and `"wire": { "durations": "iso" }` in `.metaobjects/config.json`
  makes every port write one ISO-8601 form ([the wire setting](api-contract.md#the-wire-setting)).
  That form is `[-]PT[nH][nM][n[.f]S]`: hours are never folded into days (`PT26H`), and zero is `PT0S`.
  It is one form at each port's own precision: a port writes as many fractional digits as its
  own type holds (6 in TypeScript and Python, 7 in C#, 9 in Java and Kotlin) and truncates a
  longer fraction toward zero. A Postgres `interval` and the integer column below both hold
  microseconds, so a C#, Java or Kotlin server can answer a POST with more digits than the
  database kept: `PT0.1234567S` is answered as sent and read back as `PT0.123456S`. Read the row
  back when the stored value matters. The Java types above are generated code's: Java's
  metadata-driven runtime (OMDB) holds a duration as its canonical ISO-8601 `String`, and
  `java.time.Duration` appears only inside its JDBC codec. Every port reads that form and also leading
  week and day counts (`P1W` is 7 days, `P1DT2H` is 26 hours). Years and months are refused, and
  so are lowercase designators and fractional hours. The column is a Postgres `interval`; SQLite, D1 and MySQL store a 64-bit
  integer count of microseconds, the way Django stores a `DurationField` outside Postgres. Both
  order and compare as the span does, so every filter operator a number has (`eq`, `ne`, `gt`,
  `gte`, `lt`, `lte`, `in`, `isNull`) and `sort` work on every database. There is no shared upper
  bound: each port is limited only by its own type (a .NET `TimeSpan`, a Python `timedelta`) and
  each database by its own column, and refuses what it cannot hold rather than wrapping it. The
  rule and its cross-port vectors are in
  [`fixtures/duration-wire/`](../../fixtures/duration-wire/).
- **`field.map`** is the typed dict: string keys, and a value type set by exactly one of
  `@valueType` (a scalar subtype) or `@objectRef` (a value object) — `V` above. It is one
  jsonb column holding the JSON object; `isArray` does not apply, so no port wraps the map
  type in a list. **Codegen is now complete on all six ports.** Java emits
  `java.util.Map<String, V>` (and reaches a map's `@objectRef` value object in the
  value-object emission walk, so the referenced record is actually generated); C# emits the
  `Dictionary<string, V>` property AND the EF jsonb storage mapping — a column type plus an
  explicit converter/comparer pair, so the property lands on the `jsonb` column the expected
  schema declares instead of on whatever an unmapped dictionary would resolve to.

  **Nested map values are validated on every write path, on every port.** A posted map value
  that violates the referenced `object.value`'s own constraints is rejected with the cross-port
  `{"error":"validation", "issues": [...]}` envelope before the row is written. Scalar-valued maps
  (`@valueType`) carry no nested bean, so nothing extra runs for them.

  > This was a real hole until 1.0.1, and it is worth knowing what it was, because the failure
  > mode was **silent acceptance rather than an error** — reading your own source would never
  > have revealed it. **Java** validated nested map values on its vanilla create/PATCH handlers
  > but not on TPH (discriminator-rooted) write paths, which validate field-by-field with
  > `validateValue` — that does not cascade `@Valid` into a nested bean. **C#** validated them
  > on no write path at all: the map never reached the recursively-validating value-object arms
  > (they admit `field.object` only), and `ValueObjectValidator` treated a `Dictionary` as a
  > plain `IEnumerable`, so it validated `KeyValuePair` structs instead of the values.
  > TypeScript and Python were never affected, and Kotlin writes no map column.
  > ([#362](https://github.com/metaobjectsdev/metaobjects/issues/362); fixed in 1.0.1.) If you
  > added a boundary check of your own while this was open, it is now redundant rather than
  > load-bearing.

  **The RUNTIME tier is partial, and no persistence conformance corpus covers it.** No
  persistence-conformance fixture exercises `field.map`; the api-contract
  `jsonb/scenarios/jsonb-value-object-map-decimals.yaml` gates a map of value objects through
  each port's generated API. Of the runtime persistence layers, Python's `ObjectManager` encodes
  a map (its jsonb write codec names `FIELD_SUBTYPE_MAP` alongside `FIELD_SUBTYPE_OBJECT`), and
  Java's OMDB maps a `field.map @objectRef` to a jsonb column whose values are the value object
  (`GenericSQLDriver`). TypeScript's `runtime-ts` and the Kotlin Exposed persistence lane carry
  no map-of-value-object handling. Closing that gap across ports is a cross-port runtime
  workstream, not a codegen change, and it is the prerequisite for the shared `op: roundtrip`
  persistence scenario that would gate this subtype the way every other persistable subtype is gated.

  So: for data you intend to READ BACK THROUGH A PORT RUNTIME today, a stable key set is
  still better declared as an `object.value` behind `field.object`, which every runtime
  does round-trip. See [ADR-0037](../../spec/decisions/ADR-0037-metamodel-vocabulary-expansion-decision-framework.md)
  for which of the two a shape belongs in.

## Common field attributes

| Attr | Type | Purpose |
|---|---|---|
| `name` | string | Field name (camelCase). |
| `@required` | bool | If true, generated type omits `?` / `Optional`. |
| `@maxLength` | int | Length for string types (drives `varchar(N)`). |
| `@column` | string | Physical column name (overrides the project's `naming.columns` rule). |
| `@jsonName` | string | JSON property name on the wire (REST/HTTP JSON, OpenAPI, CSV, prompt replies), when it differs from the field name, e.g. `content-type` or `@type`. Does not change the column or record-file key; see [target-naming.md](target-naming.md#when-both-jsonname-and-filekey-are-set). |
| `@default` | any | The starting value, as a plain value: `0`, `true`, `Untitled()`. It is not SQL, except the six [old spellings](#default-values--default-and-dbdefault) still read as SQL. |
| `@dbDefault` | string | The starting value, as a SQL expression the database works out: `now()`, `CURRENT_TIMESTAMP(3)`. See [Default values](#default-values--default-and-dbdefault). |
| `@secret` | bool | Marks the field as a credential: hidden from API responses and report exports, ignored on HTTP writes, and excluded from filter/sort allowlists. On a value object's member, a generated route that would send the object refuses to generate. A `template.prompt` whose payload reaches the field does not load; see [templates-and-payloads.md](templates-and-payloads.md#a-prompts-payload-may-not-reach-a-credential). Replaces marking credentials through `view.password`; see [api-contract.md](api-contract.md#credentials-and-excluded-fields). |
| `@filterable` | bool | Field appears in the generated server-side filter allowlist, unless it is a credential (`@secret: true` or deprecated `view.password`); see [api-contract.md](api-contract.md). |
| `@sortable` | bool | Field appears in the server-side sort allowlist (defaults to `@filterable`), unless it is a credential. |

## Default values — `@default` and `@dbDefault`

A field takes its starting value from one of two attributes:

- **`@default` is a plain value.** What you write is what is stored, whatever it looks like:
  `@default: "Untitled()"` is the text `Untitled()`.
- **`@dbDefault` is a SQL expression.** The database works it out when the row is inserted. It is
  written into the column's `DEFAULT` as you wrote it, so it is in your database's own SQL.

```yaml
- field.string: { name: title, required: true, default: Untitled }
- field.timestamp: { name: createdAt, required: true, dbDefault: CURRENT_TIMESTAMP(3) }
```

A create may leave out a field with either one, even when it is `@required`. `@dbDefault` does not
say who may write the field: a value the caller sends is stored. To refuse one, add
[`@mutability`](api-contract.md). To have the application stamp a time instead of the database, use
`@autoSet`.

One exception: in Kotlin, a `@required` field that holds an [old spelling](#default-values--default-and-dbdefault)
in `@default` keeps its non-null type unless the server owns it on create (a generated key,
`@autoSet`, or a read-only field), so a create must still send it. Write it as `@dbDefault` to
leave it out.

Both attributes on one field, whether declared there or inherited, is a load error
(`ERR_DEFAULT_AND_DB_DEFAULT`), and so is a blank `@dbDefault` (`ERR_BAD_ATTR_VALUE`).

**Older models.** Before `@dbDefault`, a SQL expression was written in `@default`. Six spellings are
still read as SQL there, in every language: `now`, `now()`, `current_timestamp`, `current_date`,
`current_time` and `gen_random_uuid()`. The whole value must match, in upper or lower case, and
`field.enum` is left out, because a member may be called `now`. `meta verify` advises on each one
(`WARN_DEFAULT_IS_EXPRESSION`), and `meta upgrade --apply` rewrites it as `@dbDefault`. Any other
`@default` is a plain value, so an expression such as `uuid_generate_v4()` must be written as
`@dbDefault`. `meta upgrade` leaves a spelling as written, and reports it, when the same field also
sets a plain `@default` through `extends` or in another file.

## Column naming — `@column` and the `naming` setting

A field has **two names**: the one your code calls it (`createdAt`, the metadata
`name`, and what every port's generated property/attribute is called) and the one the
database calls it. `@column` sets the second. It never changes the first.

With no `@column`, the physical name comes from the project's **column rule**:
`snake_case` (the default), `literal` (the field name verbatim), `kebab-case` or
`pascal` (the first letter upper-cased, the rest verbatim), or a rule your application
registers under a name of its own (see [physical-naming.md](migrations/physical-naming.md)). That
is CONFIG, not metadata, on purpose: the same model has to be able to drive a
snake_case Postgres schema and a literal-column one. It is ONE setting for the whole
project, `naming` in `.metaobjects/config.json` (ADR-0058):

```json
{ "schema_version": 1, "naming": { "columns": "literal" } }
```

Every port reads it: `meta migrate`, every port's codegen (its `names` generator
included), every runtime `ObjectManager`, and `verify`. They cannot disagree, because
none of them is configured separately. Table names follow the same pattern:
`naming.tables` (`snake_case`, the default, or `literal`) applies to a source with no
`@table`/`@view`/`@proc`/`@function`, after its own `name` and before the object's name
is made plural.

Every port ships a per-object `names` generator that resolves physical names through
that setting: one generated constants file per object (on Rust, one module), so a hand-written consumer
references a constant instead of respelling a physical name as a string literal.
Enablement differs by port; see each port's own doc
(`docs/ports/{typescript,csharp,java,kotlin,python,rust}.md`).

**The setting is the answer.** Set it once, to the rule `meta migrate` created the schema
with (that is `snake_case` unless you changed it), and every generated artifact in every
port agrees with the database. A per-field `@column` is for a column whose name
genuinely cannot be derived at all (a legacy column, a table whose schema is owned
outside this project), not a substitute for the setting.

Through 1.0 each port had its own column-naming option and its own default, and C#,
Java and Python defaulted to `literal` while `meta migrate` created `snake_case`. Those
options are refused in 1.1.0; [the migration guide](migrations/physical-naming.md) gives
the one line that keeps 1.0's `literal` names where a database needs them.

A field can still declare `@column` explicitly for the case the setting cannot
cover — a name that no strategy would ever produce:

```json
{ "field.timestamp": { "name": "createdAt", "@column": "created_at" } }
```

That declares the column `created_at`. The TypeScript property is still `createdAt`,
the C# property `CreatedAt`, the Python model field `createdAt` — the language-level
name follows the metadata `name` in every port, always.

## Currency

`field.currency` declares "this column stores money as integer minor units"
(cents for USD, yen for JPY). The server never formats currency; all formatting
is client-side via locale-aware code.

```json
{ "field.currency": {
    "name": "priceCents",
    "@currency": "USD",
    "@required": true,
    "children": [ { "view.currency": { "@locale": "en-US" } } ]
}}
```

Wire format invariant: integer minor units. `@currency` is ISO 4217. `@locale` is
BCP 47.

## Enum

`field.enum` is a first-class string-backed enum field. `@values` is required and
must be a non-empty set of unique members matching `^[A-Za-z_][A-Za-z0-9_]*$`.

```json
{ "field.enum": {
    "name": "status",
    "@required": true,
    "@values": ["DRAFT", "PUBLISHED", "ARCHIVED"]
}}
```

The loader enforces members own-only and emits `ERR_BAD_ATTR_VALUE` on a bad
member or `ERR_MISSING_REQUIRED_ATTR` on missing `@values`.

**Column length:** a string-stored enum is an unbounded text column unless it has a length.
`@maxLength` on the field gives it one, and `"enums": { "maxLength": n }` in
`.metaobjects/config.json` gives every enum without its own `@maxLength` a default:

```json
{ "field.enum": { "name": "status", "@values": ["DRAFT", "PUBLISHED", "ARCHIVED"], "@maxLength": 16 } }
```

The column is then `VARCHAR(n)`: `meta migrate` creates it, and the generated column bindings
that carry a length name the same one: TypeScript's Drizzle and Prisma, C#'s EF Core
(`HasMaxLength(n)`) and Kotlin's Exposed. Java and Python generate no such binding; their loaders
apply the same member-length refusals, and the database column holds the length. Every member must fit. A member
longer than `@maxLength` is refused at load, and one longer than the project default is refused
when the column is sized, both as `ERR_ENUM_VALUE_EXCEEDS_MAX_LENGTH`, with the member named.
`@maxLength` beside `@intValueMap` is refused (`ERR_ENUM_MAX_LENGTH_WITH_INT_VALUE_MAP`): an
int-backed enum's column is an integer. An array of enums stays a `text[]` column.
Turning a length on for a column that already exists (text to `VARCHAR(n)`) fails on any longer
row, so `meta migrate` gates it behind `--allow type-change`; turning it off widens the column and
is allowed. SQLite does not enforce the length, so there is nothing to change there.

**Int-backed storage:** `@intValueMap` switches the DB column from string to integer while
preserving the string wire format and generated enum type. Keys must match `@values` exactly;
values must be unique integers. Display labels and native Postgres `ENUM` types remain
deferred (see [enum-datatype-design.md](../superpowers/specs/2026-05-23-enum-datatype-design.md)).

Two rules follow from int-backing being a **persistence-layer codec**:

- **An array is mapped element by element.** See [Int-backed enum arrays](#int-backed-enum-arrays)
  below.
- **A stored integer that maps to no member throws on read**, in every port. The row holds
  data the model says is impossible (a hand-written `INSERT`, or a member removed without a
  migration); surfacing the raw integer would hand you a "member" that is not one — and is
  not even representable in the ports that type the property as a closed enum — while
  returning null would hide the corruption behind a nullable column. The write side is left
  to the database: an unmapped symbol binds unchanged, so the column type and its `CHECK`
  reject it.

**A stored spelling per member (rc.21):** `@stringValueMap` gives each member of a
string-stored enum the string its column holds, when the database's spelling is not the
member symbol — a legacy column holding lowercase `draft`, or `LEGACY_A`:

```json
{ "field.enum": { "name": "status", "@values": ["Draft", "Published"],
    "@stringValueMap": { "Draft": "draft", "Published": "published" } } }
```

The generated enum type and the wire keep the members (`Draft`); the column, its `CHECK`,
its length (`@maxLength` must fit the longest stored string), a `@default` and a `@condition`
or `@equals` literal hold the stored strings. It is the string twin of `@intValueMap`, with its
rules: keys must match `@values` exactly, values are unique non-empty strings, and a shared
enum declares it on the shared declaration. It is refused beside `@intValueMap` and on an array
enum (`ERR_BAD_ATTR_VALUE`). A stored string that maps to no member throws on read, as an
unmapped integer does. Where each port maps it: the C# EF converter and `CHECK`; `meta migrate`,
the Drizzle column codec, the runtime ObjectManager and the view, report and Cube lowerings
(TypeScript); the OMDB codec (Java); the Exposed `customEnumeration` (Kotlin); the generated
Spring enum's `dbValue()` (for a hand-written repository); the Python ObjectManager.

### Int-backed enum arrays

This section is the one description of the int-backed enum array for every port; the port pages
name only their own classes and point here.

An enum field with `isArray: true` that carries `@intValueMap` (its own, or inherited from a
shared enum) stores each element as its declared integer: an `integer[]` column on Postgres, and
a JSON array of numbers (`[5,0]`) where an engine keeps arrays as JSON text (SQLite, D1, MySQL).
Each element reads back as its member, in order. A null array stays null and an empty one stays
empty. A stored integer with no member throws on read, as it does for a scalar. The array column
has no `CHECK` (membership of an enum array is checked by the application), while a scalar column
sharing the enum keeps its integer `CHECK`. The generated type is the port's list of the enum
(`List<E>`, `IList<TEnum>`, an array of the union).

| Port | Engines it stores the array on | Where the mapping lives |
|---|---|---|
| TypeScript | Postgres, SQLite, D1, MySQL | the Drizzle column codec and the runtime ObjectManager |
| C# | Postgres, SQLite, MySQL | the element converter of an EF Core primitive collection; a non-required array is `IList<TEnum>?` |
| Java | Postgres, SQLite, MySQL, Derby | the OMDB codec (`JdbcCodecs`; `PostgresDriver.nativeArrayElementType` on Postgres). A member with no declared integer is refused on write with an `SQLException` naming the field. A repository you write yourself maps each element through the generated enum's `dbValue()` and `fromDbValue(int)` |
| Kotlin | Postgres, SQLite, MySQL | the generated `portableIntEnumArray<E>(name, { toInt }, { fromInt })` column, emitted into `MetaIntEnumArrayColumnType.kt` only in a package that has such a column. Its two lambdas are generated `when` expressions, so a member with no integer is a compile error |
| Python | Postgres, SQLite, MySQL | the codec in `metaobjects.runtime.values`, called by `ObjectManagerDb`; the SQLite and MySQL dialects bind the array as JSON text and decode each element |

The `roundtrip-int-enum-array` persistence scenario
([fixtures/persistence-conformance/README.md](../../fixtures/persistence-conformance/README.md#int-backed-enum-array-scenario))
gates the Postgres, MySQL, SQLite and D1 columns of this table on the ports that run it. Derby is
not in that corpus. A **string-backed** enum array is a different case: Java's OMDB
maps no native array column for it, and Kotlin's Exposed generator emits a scalar column for it,
so a generated Kotlin controller for such an entity does not compile
([KNOWN_GAPS.md](../../server/java/codegen-kotlin/src/main/kotlin/com/metaobjects/generator/kotlin/KNOWN_GAPS.md)).

### Sharing one enum — abstract `field.enum` + `extends`

Reuse a constraint set across entities by declaring one **abstract** `field.enum`
(with the `@values`) and having each concrete field `extends` it — including
**across packages** (declare the shared enum in a common package and reference it
by FQN). Every field that reaches the same abstract enum, directly or through other
fields, collapses onto one generated enum type, so the members stay in exactly one
place:

```jsonc
// meta.common.json — package acme::common
{ "field.enum": { "name": "RecordStatus", "abstract": true,
    "@values": ["DRAFT", "ACTIVE", "CLOSED"] } }

// meta.orders.json — package acme::orders
{ "field.enum": { "name": "status", "extends": "acme::common::RecordStatus" } }
```

Two rules the loader/codegen enforce:

- **A field extending a shared abstract enum must NOT declare its own `@values`.**
  A shared enum is one type with one member set, so an own `@values` on the
  extending field would be silently dropped by the shared-enum collapse — it is a
  load error, `ERR_ENUM_EXTENDS_VALUES_CONFLICT`. Remove the own `@values` to
  inherit the shared set. If you need a **different** member set, declare a
  separate `field.enum` with its own `@values` rather than extending the shared
  one — extending is for *reuse* of one member set, not for overriding it.
- **A field keeps the shared type through any number of `extends` hops.** A field
  that extends another field which itself reaches the shared abstract enum has the
  SAME generated type as a field that extends it directly, whatever object hosts it
  (entity, projection, value object):

  ```jsonc
  { "field.enum": { "name": "status",  "extends": "acme::common::RecordStatus" } }   // on Order
  { "field.enum": { "name": "current", "extends": "acme::orders::Order.status" } }   // on OrderView: RecordStatus too
  ```

  The walk stops at the first field that declares its own `@values` or
  `@intValueMap`: that field starts a new vocabulary, so it and everything extending
  it get a per-object inline enum instead. A chain that never reaches a package-level
  abstract enum is inline as well. Declaring the vocabulary at package level is how
  you ask for one type.

**In TypeScript the shared module also exports the members without zod.** Each shared
enum yields the union type, `<E>Values` (the members, `as const`) and `<E>Enum` (the
Zod validator, built from `<E>Values`). Browser code that needs only the members, for
example to fill a select, imports `<E>Values` from `enums.ts`, and its bundle carries no
zod.

**Two package-level shared enums with one name are refused.** TypeScript and Python
generate every shared enum into one shared module under its own name, so a second
`Tier` in another package would keep the first and silently type its fields with the
first's members; the pair is a codegen error, `ERR_NAME_COLLISION`, naming both
declarations. Place them apart: the package output layout does not split the shared
module (rename one). C# puts each in its package's own namespace when
`csharp.packageNamespaces` is on; without it both would declare one type in one
namespace, and the pair is refused the same way. Java and Kotlin write each in its
package's own directory, so the pair never meets.

## Embedded value objects — `field.object` + `@storage`

`field.object` declares an embedded structured value backed by another `object`
declaration. The `@storage` attr controls how the embedded shape persists.

| `@storage` | Persistence shape | Use case |
|---|---|---|
| `flattened` | One DB column per sub-field: `<prefix><sub>`, the prefix `<parent>_` by default | EF Core `OwnsOne` / DDD value-objects |
| `jsonb` | One `jsonb` column | Structured-but-evolvable user-defined shapes |
| `subdocument` | Single jsonb column | A hint for document-store targets |
| not set (the default) | One `jsonb` column, as `jsonb` | Pre-`@storage` projects |

Example: an `Author` with an embedded `Address` flattened to per-sub-field columns:

```json
{ "field.object": {
    "name": "address",
    "@objectRef": "Address",
    "@storage": "flattened"
}}
```

For `flattened`, the generated table gets `address_street`, `address_city`,
`address_postal_code` columns instead of one `address` jsonb.

Each member's column is a **prefix** followed by the member's own column (its `@column`, else
its name under the project's column rule). The prefix defaults to the embedding field's column
and `_` (`address_`; with `@column: "bill"`, `bill_`; under the `pascal` rule, `Address_`,
EF Core's own default). **`@flattenedColumnPrefix`** on the embedding field replaces it,
verbatim:

```json
{ "field.object": { "name": "homeAddress", "@objectRef": "Address", "@storage": "flattened",
    "@flattenedColumnPrefix": "" } }
```

gives `street`, `city`, `postal_code`; `"@flattenedColumnPrefix": "home_"` gives `home_street`, and
so on. The prefix belongs to the embedding field, not the value object, because it is a fact
about the owning table: one `Address` embedded twice needs two prefixes. Every port names these
columns through the same core function (`resolveFlattenedColumnName` and its per-port
equivalents), so `meta migrate`, the Prisma schema, the C# EF mapping and the Kotlin Exposed
tables agree, and the owning object's names artifact carries each one as a constant
(`ShipmentNames.ShipToStreetColumn` in C#; see the codegen skill's physical-names reference
for every port). The field itself has no column constant, because the table has no column of
that name. On a field whose `@storage` is not `flattened` the attribute is refused at load
(`ERR_FLATTENED_COLUMN_PREFIX_WITHOUT_FLATTENED_STORAGE`): no other storage gives the members
columns of their own.

Two member columns that come out the same are refused at load (`ERR_COLUMN_NAME_COLLISION`):
two embeddings that share a prefix (two `""` embeddings of one `Address` both give `street`), or
a `""` member beside a field of the same name. When two files both declare the same field (a
merge, not an `overlay`) with different prefixes, `""` included, the loader reports
`ERR_MERGE_CONFLICT`.

### Externally provided value objects (`@provided`)

When your codebase or a third-party library already owns a value-object class (such as `Money` or
`Address`), add `@provided: true` to the `object.value` declaration ([ADR-0026](../../spec/decisions/ADR-0026-shared-and-provided-named-types.md)):

```json
{
  "metadata.root": {
    "package": "acme::common",
    "children": [
      {
        "object.value": {
          "name": "Money",
          "@provided": true,
          "children": [
            { "field.decimal": { "name": "amount", "@required": true, "@precision": 12, "@scale": 2 } },
            { "field.string":  { "name": "currency", "@required": true, "@maxLength": 3 } }
          ]
        }
      }
    ]
  }
}
```

In YAML:

```yaml
metadata:
  package: acme::common
  children:
    - object.value:
        name: Money
        provided: true
        children:
          - field.decimal: { name: amount, required: true, precision: 12, scale: 2 }
          - field.string:  { name: currency, required: true, maxLength: 3 }
```

The fields stay in the model so storage (`jsonb` or `flattened`), API shapes, prompt template
checks, and validation do not change; only class/schema/file generation for that value object is
suppressed. `@provided` is registered on `object.value` and `field.enum` only — setting it on
`object.entity`, `object.projection`, or `object.report` is a load error. It is read **own-only**:
a concrete `object.value` that `extends` a `@provided` value object is materialized under its own
name with all effective fields unless it also sets `@provided: true`.

#### Where each language locates your class

Per [ADR-0001](../../spec/decisions/ADR-0001-cross-language-type-binding.md), language namespaces
never live in metadata. Bind each declaring metadata package to the outside module, namespace,
package, or crate in your port's generator config — the same setting `@provided` enums use. If a
`@provided` value object's declaring package is unmapped, generation stops and names both the
value object and its package.

| Language | Setting (bound to declaring metadata package) | Fallback |
|---|---|---|
| **TypeScript** | `providedEnumModule: { "acme::common": "../domain/money" }` in `metaobjects.config.ts` | Single module string: `providedEnumModule: "../domain/types"` |
| **C#** | `GenConfig.PackageNamespaces["acme::common"] = "Acme.Domain"` (or `csharp.packageNamespaces` in `.metaobjects/config.json`) | `GenConfig.ProvidedEnumNamespace = "Acme.Domain"` |
| **Java** | `<providedEnumPackages>acme::common=com.acme.domain</providedEnumPackages>` in Maven plugin `<globals>` | `<providedEnumNamespace>com.acme.domain</providedEnumNamespace>` |
| **Kotlin** | `<providedEnumPackages>acme::common=com.acme.domain</providedEnumPackages>` in Maven plugin `<globals>` | `<providedEnumNamespace>com.acme.domain</providedEnumNamespace>` |
| **Python** | `providedEnumPackages: { "acme::common": "my_app.domain.money" }` in `metaobjects.config.yaml` (or `GenConfig.provided_enum_packages`) | `providedEnumNamespace: "my_app.domain"` (or `GenConfig.provided_enum_namespace`) |
| **Rust** | `"providedPackages": { "acme::common": { "crate": "acme-money", "module": "...", "path": "..." } }` in `metaobjects.config.json` (source: exactly one of `path`, `workspace: true`, or `version`) | None (every package with a `@provided` type must be listed) |

In TypeScript the two marks treat a relative specifier differently. A `@provided` value object's
relative path is read from the `outDir` root and adjusted for each importing file. A `@provided`
enum's configured string is written as it is.

In Java and Kotlin, the stock generators name an outside class by its configured package and
declared short name, so a nested Java class (`Outer.Inner`) cannot be named; use a top-level class
or your own generator.

#### What your hand-written class must provide

Model validation always runs on `@provided` value objects — generated validators inspect the
object's fields directly, so your class needs **no MetaObjects imports and no validation
annotations or schemas**:

- **TypeScript:** Export a plain `interface`, `type`, or data class under the declared short name
  with public properties matching the model field names and types (no Zod schema needed).
- **C#:** Export a `public` class in the configured namespace with the PascalCased model name, a
  public parameterless constructor, and public PascalCase `{ get; set; }` properties matching the
  model fields (no DataAnnotations or `[JsonPropertyName]` needed; may live in a separate
  assembly).
- **Java:** Export a `public` `record` or POJO in the configured package with the declared short
  name, Jackson-serializable/deserializable for the declared field names, exposing each field via
  a public `name()` accessor, JavaBean `getName()`/`isName()` getter, or public field `name` (no
  Jakarta Validation annotations needed). An inline `field.enum` member may be a `String` or your
  own enum matching the declared member names (or a `List` of either for an array), since
  generated parsers bind through Jackson.
- **Kotlin:** Export a `public` `data class` or `class` in the configured package with the
  declared short name, Jackson-serializable/deserializable for the declared field names, exposing
  each field via a public property/getter (no Jakarta Validation annotations needed). An inline
  `field.enum` member must be a `String` (or `List<String>` for an array) so generated
  `@responseRef` parsers (`toStrict()`) can pass the member string directly to the constructor.
- **Python:** Export a standard-library `@dataclass` or plain Pydantic `BaseModel` under the
  declared short name with typed attributes matching the model field names (keyword construction
  and attribute access; no `Field(...)` constraints needed). For fields Python cannot name directly
  (`from`, `_links`), use the escaped trailing-underscore attribute name (`from_`, `links_`), just
  like generated classes; the validator checks the escaped attribute first and falls back to the
  raw name if set dynamically. See the [Python port guide](../ports/python.md) (the `@provided` section).
- **Rust:** Export a `pub struct` at the configured crate/module path with the declared PascalCase
  name, `pub` `snake_case` fields matching the model (an inline enum field is a `String`), and
  `#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]` (no `validate()`
  method or `meta_support` dependency needed). The struct must serialize under the model's field
  names, for example with `#[serde(rename_all = "camelCase")]` or a per-field
  `#[serde(rename = "...")]`.

## What each port generates

### TypeScript

The physical names the strategy above resolved are emitted **once**, into
`Author.names.ts` (`AuthorNames.fields.createdAt.column === "created_at"`); every other
generated file references that constant rather than respelling it. So the table binding
below names no column directly — to read the resolved spelling, open the names artifact.

A `@storage: flattened` field binds one Drizzle column per member, keyed `<field><Member>` (for
the `address` example above, `addressStreet`, `addressCity`, …) and named by the same core
function `meta migrate` uses. The Row and Insert types, the Zod schemas, the filter and sort
allowlists, the OpenAPI parameters and the form and grid generators all expose those flat keys;
a client reads and writes `addressStreet`, not a nested `address` object. A flattened field
declared on a TPH subtype keeps one column named for the field, as `meta migrate` creates it.
A flattened field that carries an `origin.*` is derived: it owns no columns, so it exposes no flat
keys in any of those surfaces, and a write cannot set them. A flattened field on a write-through
entity is refused at `meta gen` ([source-kinds.md](source-kinds.md)).

```ts
// generated/acme/blog/Author.ts
import { AuthorNames } from "./Author.names";

export const author = pgTable(AuthorNames.sources.primary.table, {
  id:         bigint(AuthorNames.fields.id.column, { mode: "number" }).primaryKey().generatedByDefaultAsIdentity(),
  name:       varchar(AuthorNames.fields.name.column, { length: 200 }).notNull(),
  bio:        varchar(AuthorNames.fields.bio.column, { length: 2000 }),
  priceCents: bigint(AuthorNames.fields.priceCents.column, { mode: "number" }).notNull(),  // currency: minor units
  status:     varchar(AuthorNames.fields.status.column, { length: 32 }).notNull(),         // enum: CHECK constraint emitted by meta migrate
  createdAt:  timestamp(AuthorNames.fields.createdAt.column, { withTimezone: true }).notNull(),
});

export const AuthorSchema = z.object({
  id:         z.number(),
  name:       z.string().max(200),
  bio:        z.string().max(2000).optional(),
  priceCents: z.number().int(),
  status:     z.enum(["DRAFT", "PUBLISHED", "ARCHIVED"]),
  createdAt:  z.date(),
});
```

### Java

```java
// generated/acme/blog/Author.java
public class Author {
    private Long id;
    private String name;             // required, maxLength=200
    private String bio;
    private Long priceCents;          // currency: minor units (USD)
    private Status status;            // enum
    private Instant createdAt;
    // … getters / setters …
}

public enum Status { DRAFT, PUBLISHED, ARCHIVED }
```

### Kotlin

```kotlin
// generated/acme/blog/Author.kt
data class Author(
    val id: Long,
    val name: String,
    val bio: String? = null,
    val priceCents: Long,         // currency: minor units (USD)
    val status: AuthorStatus,
    val createdAt: Instant,
)

@Serializable
enum class AuthorStatus { DRAFT, PUBLISHED, ARCHIVED }
```

```kotlin
// generated/acme/blog/AuthorTable.kt
object AuthorTable : Table("authors") {
    val id         = long("id").autoIncrement()
    val name       = varchar("name", 200)
    val bio        = varchar("bio", 2000).nullable()
    val priceCents = long("price_cents")
    val status     = enumerationByName("status", 32, AuthorStatus::class)  // sized enum; with no length: customEnumeration("status", "TEXT", ...)
    val createdAt  = timestampWithTimeZone("created_at")
    override val primaryKey = PrimaryKey(id)
}
```

### C#

```csharp
// generated/Author.g.cs (usings and header elided)
namespace Acme.Blog;

[Table("authors")]
public class Author
{
    public enum AuthorStatus { DRAFT, PUBLISHED, ARCHIVED }
    [Key]
    [Column("id")]
    public long Id { get; set; }
    [Column("name")]
    [Required(AllowEmptyStrings = true)]
    [MaxLength(200)]
    [MinLength(1)]
    public string Name { get; set; } = default!;
    [Column("bio")]
    [MaxLength(2000)]
    public string? Bio { get; set; }
    [Column("price_cents")]
    public long PriceCents { get; set; }                  // currency: minor units
    [Column("status")]
    public AuthorStatus Status { get; set; }
    [Column("created_at")]
    public DateTimeOffset CreatedAt { get; set; }
}
```

EF Core enum-as-string is wired in `AppDbContext`:

```csharp
modelBuilder.Entity<Author>()
    .Property(a => a.Status)
    .HasConversion<string>();
```

### Python

```python
# generated/Author.py (the Create and Patch input models are elided)
from __future__ import annotations

import datetime
from enum import Enum
from typing import Literal

from pydantic import BaseModel, Field


class AuthorStatusEnum(str, Enum):
    DRAFT = "DRAFT"
    PUBLISHED = "PUBLISHED"
    ARCHIVED = "ARCHIVED"


class Author(BaseModel):
    id: int | None = None
    name: str = Field(max_length=200)
    bio: str | None = Field(default=None, max_length=2000)
    priceCents: int                                   # currency: minor units
    status: Literal["DRAFT", "PUBLISHED", "ARCHIVED"]
    createdAt: datetime.datetime
```

## Verified by

The following conformance fixtures gate this feature's behavior across ports:

**Scalar field attributes**

- [`fixtures/conformance/field-string-maxlength/`](../../fixtures/conformance/field-string-maxlength/) — `field.string @maxLength`
- [`fixtures/conformance/field-decimal-precision-scale/`](../../fixtures/conformance/field-decimal-precision-scale/) — `field.decimal @precision @scale`

**Currency**

- [`fixtures/conformance/currency-default-usd/`](../../fixtures/conformance/currency-default-usd/) — `field.currency` defaults `@currency=USD` when omitted
- [`fixtures/conformance/currency-explicit-jpy/`](../../fixtures/conformance/currency-explicit-jpy/) — explicit ISO 4217 honored
- [`fixtures/conformance/currency-precedence-field-vs-view/`](../../fixtures/conformance/currency-precedence-field-vs-view/) — field `@currency` wins over `view.currency` override

**Enum**

- [`fixtures/conformance/enum-inline/`](../../fixtures/conformance/enum-inline/) — inline `field.enum @values`
- [`fixtures/conformance/enum-array/`](../../fixtures/conformance/enum-array/) — array-of-enum field
- [`fixtures/conformance/enum-abstract-extends/`](../../fixtures/conformance/enum-abstract-extends/) — reuse via abstract `field.enum` + `extends`
- [`fixtures/conformance/enum-extends-two-hop-projection/`](../../fixtures/conformance/enum-extends-two-hop-projection/) — inherited members resolve through two `extends` hops (projection → entity → shared)
- [`fixtures/conformance/error-enum-extends-values-conflict/`](../../fixtures/conformance/error-enum-extends-values-conflict/) — `ERR_ENUM_EXTENDS_VALUES_CONFLICT` when extending a shared abstract enum and also declaring own `@values`
- [`fixtures/conformance/error-enum-missing-values/`](../../fixtures/conformance/error-enum-missing-values/) — `ERR_MISSING_REQUIRED_ATTR` when `@values` absent
- [`fixtures/conformance/error-enum-empty-values/`](../../fixtures/conformance/error-enum-empty-values/) — empty `@values` rejected
- [`fixtures/conformance/error-enum-duplicate-member/`](../../fixtures/conformance/error-enum-duplicate-member/) — duplicate member symbols rejected
- [`fixtures/conformance/error-enum-non-identifier-member/`](../../fixtures/conformance/error-enum-non-identifier-member/) — non-identifier member names rejected

**Embedded value objects (`field.object` + `@storage`)**

- [`fixtures/conformance/field-object-storage-flattened/`](../../fixtures/conformance/field-object-storage-flattened/) — `@storage=flattened` owned-type unfurled to columns
- [`fixtures/conformance/field-object-storage-flattened-nullable/`](../../fixtures/conformance/field-object-storage-flattened-nullable/) — nullable owned-type with `@nullable: true`
- [`fixtures/conformance/field-object-storage-jsonb-single/`](../../fixtures/conformance/field-object-storage-jsonb-single/) — `@storage=jsonb` single-record column
- [`fixtures/conformance/field-object-storage-jsonb-array/`](../../fixtures/conformance/field-object-storage-jsonb-array/) — `@storage=jsonb` on array field
- [`fixtures/conformance/error-field-object-storage-flattened-array/`](../../fixtures/conformance/error-field-object-storage-flattened-array/) — `@storage=flattened` on array field is illegal
- [`fixtures/conformance/error-field-object-flattened-column-prefix-without-flattened-storage/`](../../fixtures/conformance/error-field-object-flattened-column-prefix-without-flattened-storage/) and [`…-default-storage/`](../../fixtures/conformance/error-field-object-flattened-column-prefix-default-storage/) — `@flattenedColumnPrefix` without `@storage=flattened` is illegal
- [`fixtures/naming-conformance/physical-names/`](../../fixtures/naming-conformance/physical-names/) — flattened member columns under every column rule, with and without `@flattenedColumnPrefix`
- [`fixtures/conformance/error-field-object-storage-no-object-ref/`](../../fixtures/conformance/error-field-object-storage-no-object-ref/) — `field.object` without `@objectRef` rejected
- [`fixtures/conformance/object-value-provided/`](../../fixtures/conformance/object-value-provided/) — `@provided: true` on `object.value` (and rejected on `object.entity` / `object.projection`)
- [`fixtures/codegen-conformance/provided-value-object/`](../../fixtures/codegen-conformance/provided-value-object/) — shared cross-language fixture for `@provided` value objects (fields, arrays, maps, flattened & jsonb storage, nested VOs, inheritance, projections, and prompts)

Cross-port runner coverage: TS / Java / Kotlin / C# / Python all execute these
via their respective conformance runners. See [`docs/CONFORMANCE.md`](../CONFORMANCE.md)
for the per-port pass/skip ledger.

## See also

- [entities.md](entities.md) — host node `object.entity`
- [relationships.md](relationships.md) — relationships are separate from fields, despite sharing the column space
- [yaml-authoring.md](yaml-authoring.md) — array-suffix sugar for repeated fields (`field.long[]: weekIds`)
- [enum-datatype-design](../superpowers/specs/2026-05-23-enum-datatype-design.md) — enum design rationale + int-backed storage
