# Entities

An **entity** is a typed, named record shape declared in metadata. It is the unit of
codegen, the unit of persistence, and the unit of API exposure. Every port turns the
same `object.entity` declaration into idiomatic native code — a TS interface + Zod
schema, a Java POJO, a Kotlin `data class`, a C# entity class, a Python Pydantic model.

The entity is metadata-first: you don't write the class, the loader reads the
declaration, the codegen emits the class, and the runtime layer reads the same
declaration to drive CRUD, validation, and relationships. Pattern-derivable code
(FK columns, validator chains, type-safe finders) is generated from the metadata;
business logic stays hand-written.

## Authoring

### Canonical JSON (the on-disk interchange)

```json
{
  "metadata.root": {
    "package": "acme::blog",
    "children": [
      {
        "object.entity": {
          "name": "Author",
          "children": [
            { "source.rdb": { "@table": "authors" } },
            { "field.long":   { "name": "id" } },
            { "field.string": { "name": "name", "@required": true, "@maxLength": 200 } },
            { "field.string": { "name": "bio",  "@maxLength": 2000 } },
            { "identity.primary": { "@fields": "id", "@generation": "increment" } }
          ]
        }
      }
    ]
  }
}
```

### Sigil-free YAML (AI-first authoring front-end)

```yaml
metadata:
  package: acme::blog
  children:
    - object.entity:
        name: Author
        children:
          - source.rdb:
              table: authors
          - field.long:
              name: id
          - field.string:
              name: name
              required: true
              maxLength: 200
          - field.string:
              name: bio
              maxLength: 2000
          - identity.primary:
              fields: id
              generation: increment
```

YAML is desugared to canonical JSON at load time. See
[yaml-authoring.md](yaml-authoring.md) for the desugar rules.

## Anatomy of an entity

| Child node | Purpose | Required |
|---|---|---|
| `source.rdb` | Declares physical storage (table/view/storedProc). See [source-kinds.md](source-kinds.md). | Yes for persisted entities; abstract entities may omit. |
| `field.<subtype>` | One field per typed column. See [field-types.md](field-types.md). | At least one. |
| `relationship.composition` | An FK relationship to another entity. See [relationships.md](relationships.md). | No. |
| `identity.primary` | Designates the PK field(s). | Yes for persisted entities. |
| `identity.secondary` | Unique secondary index. | No. |
| `identity.reference` | Inbound FK from this entity to another. | No. |

> **`identity.primary` is a singleton — its name is optional.** An entity may carry
> at most one `identity.primary`; the loader names a name-less one `"primary"`
> automatically (so `{ "identity.primary": { "@fields": "id" } }` is the canonical
> minimal form — no need to invent a name). Declaring two primaries on one entity is
> an `ERR_TOO_MANY_OCCURRENCES` load error. `identity.secondary` / `identity.reference`
> are not singletons and DO require an explicit `name`.

An `@generation: increment` key's sequence can be given a start value (`@sequenceStart`) and
a physical name (`@sequenceName`); see
[migrations-and-drift.md](migrations-and-drift.md#an-increment-keys-sequence-sequencestart-and-sequencename).

## `extends:` for shared abstract bases

Common base fields (`id`, `createdAt`, `updatedAt`) live on an abstract entity that
concrete entities extend. The loader resolves `extends:` after all files load, so
the base can live in any file in the corpus.

```json
{
  "object.entity": {
    "name": "BaseEntity",
    "abstract": true,
    "children": [
      { "field.long":      { "name": "id" } },
      { "field.timestamp": { "name": "createdAt", "@required": true } }
    ]
  }
}
```

```json
{
  "object.entity": {
    "name": "Author",
    "extends": "BaseEntity",
    "children": [
      { "field.string": { "name": "name", "@required": true } },
      { "identity.primary": { "@fields": "id" } }
    ]
  }
}
```

**`BaseEntity` need not live in this project.** The same `extends:` resolves a base
published by a [metadata dependency](metadata-dependencies.md) exactly as it
resolves one declared locally — dependency files load first, in the same
`loader.load(...)`. The one rule that changes across that boundary: amending a node
you don't own (rather than extending it) must say `overlay: true`, so its removal
upstream fails loudly instead of silently becoming a new, disconnected object — see
[`abstracts-and-inheritance.md`](abstracts-and-inheritance.md#the-same-rule-across-a-repository-boundary).

## Collection names (`@collectionName`)

An object's **collection name** is what a port calls "the set of these": the C# `DbSet`
property, the REST collection segment (snake_cased: `ConsignmentHistory` → `/consignment_history`), the
TypeScript collection exports (`listConsignmentHistory`, `findConsignmentHistoryByConsignment`, the Drizzle
collection variable `consignmentHistory`) and the reverse `@via` hop another object walks to reach its
rows (`Consignment.consignmentHistory`). Declare it in the object's own casing; it need not be a grammatical
plural:

```yaml
- object.entity:
    name: ConsignmentHistory
    "@collectionName": ConsignmentHistory
```

Absent, the project's **pluralizer** derives it from the object's name. One setting,
`naming.collections` in `.metaobjects/config.json`, selects it by name, exactly as `naming.columns`
selects a column rule. Built in: `standard` (the default — the rule every port shares: an
already-plural name stays, else `-s`/`-es`/`-ies`) and `none` (the name as it is). An application
registers its own (`namingStrategies.collections` in `metaobjects.config.ts`; `registerPluralizer`
in TypeScript and Java, `NamingStrategies.RegisterPluralizer` in C#, `register_pluralizer` in
Python), and a name nothing answers is refused when the config is read. An object's own
`@collectionName` always wins.

`@collectionName` and `naming.collections` are implemented in every port (ruling R40 kind 1):
each port's route/controller path (and the C# `DbSet` name) reads the declared name or the
configured pluralizer. In C#, a project that configures no pluralizer keeps its historical DbSet names (which
add C#'s `-sis` → `-ses` rule).

## What each port generates

### TypeScript

`@metaobjectsdev/codegen-ts` emits one file per entity with a Drizzle table, a Zod
schema, a TS type, and (with `queriesFile()` + `routesFile()`) typed finders and
Fastify routes. `namesFile()` — wired by `meta init` — emits `Author.names.ts` beside
it, holding the short name, the full name, and the physical table and column names as constants; the table binding
references those rather than respelling them.

```ts
// generated/acme/blog/Author.names.ts
export const AuthorNames = {
  type: "object",
  subType: "entity",
  /** Short name: unique inside its package; what the object manager takes. */
  name: "Author",
  /** Full name: package and name, unique in the whole model; what timers, logs and loader lookups take. */
  fullName: "acme::blog::Author",
  sources: {
    primary: { type: "source", subType: "rdb", kind: "table", table: "authors" },
  },
  fields: {
    bio:  { name: "bio",  column: "bio" },
    id:   { name: "id",   column: "id" },
    name: { name: "name", column: "name" },
  },
  identities: {
    pk: { type: "identity", subType: "primary", name: "pk" },
  },
  indexes: {},
} as const;
```

```ts
// generated/acme/blog/Author.ts
import { pgTable, bigint, varchar } from "drizzle-orm/pg-core";
import { z } from "zod";
import { AuthorNames } from "./Author.names";

export const author = pgTable(AuthorNames.sources.primary.table, {
  id:   bigint(AuthorNames.fields.id.column, { mode: "number" }).primaryKey().generatedByDefaultAsIdentity(),
  name: varchar(AuthorNames.fields.name.column, { length: 200 }).notNull(),
  bio:  varchar(AuthorNames.fields.bio.column,  { length: 2000 }),
});

export const AuthorSchema = z.object({
  id:   z.number(),
  name: z.string().max(200),
  bio:  z.string().max(2000).optional(),
});

export type Author = z.infer<typeof AuthorSchema>;
```

### Java

`metaobjects-maven-plugin` with `MetaDataGeneratorMojo` writes a POJO + an OMDB-backed
descriptor. The OMDB ObjectManager reads the same metadata at runtime to drive
CRUD.

```java
// generated/acme/blog/Author.java
package acme.blog;

public class Author {
    private Long id;
    private String name;     // required, maxLength=200
    private String bio;      // optional, maxLength=2000

    public Long getId() { return id; }
    public void setId(Long id) { this.id = id; }
    public String getName() { return name; }
    public void setName(String name) { this.name = name; }
    public String getBio() { return bio; }
    public void setBio(String bio) { this.bio = bio; }
}
```

### Kotlin

`metaobjects-codegen-kotlin` (`KotlinEntityGenerator`) emits a plain
`data class` (no `@Serializable` — entities are Jackson-compatible, not
kotlinx-serialized) and (with `KotlinExposedTableGenerator`) an Exposed
`Table` object.

```kotlin
// generated/acme/blog/Author.kt
package acme.blog

data class Author(
    val id: Long,
    val name: String,
    val bio: String? = null,
)
```

```kotlin
// generated/acme/blog/AuthorTable.kt
package acme.blog

import org.jetbrains.exposed.sql.Table

object AuthorTable : Table("authors") {
    val id   = long("id").autoIncrement()
    val name = varchar("name", 200)
    val bio  = varchar("bio", 2000).nullable()
    override val primaryKey = PrimaryKey(id)
}
```

### C#

`MetaObjects.Codegen` (via `dotnet meta gen`) emits an EF Core entity class (a mutable
`class` with data-annotation attributes, not a `record`), a `DbSet` on the generated
`AppDbContext`, and a `CREATE TABLE` in the migration EF Core Migrations scaffolds, or the one
the Node `meta migrate` reference helper emits (ADR-0015). The sample below is the output of `EntityGenerator` with
`--namespace Acme.Blog`.

```csharp
// generated/Author.g.cs
// <auto-generated/>
// Generated by MetaObjects entity-generator. Change the model and run dotnet meta gen. A hand edit here is not merged, and dotnet meta verify --codegen fails on it.
#nullable enable
using System;
using System.Collections.Generic;
using System.ComponentModel.DataAnnotations;
using System.ComponentModel.DataAnnotations.Schema;

namespace Acme.Blog;

[Table("authors")]
public class Author
{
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
}
```

```csharp
// generated/AppDbContext.cs (excerpt)
public partial class AppDbContext : DbContext
{
    public DbSet<Author> Authors => Set<Author>();
}
```

### Python

`metaobjects.codegen` emits one Pydantic `BaseModel` per entity (not a `@dataclass`), with a
`<Name>Create` and a `<Name>Patch` input model beside it, plus a shipped
FastAPI `APIRouter` (`router_generator`, FR-008 §2.3) and a shipped
`ObjectManagerDb` runtime (`metaobjects.runtime.object_manager_db`, the DB-API implementation of the abstract `ObjectManager`) for CRUD
against the same metadata.

```python
# generated/Author.py
from __future__ import annotations

from pydantic import BaseModel, Field


class Author(BaseModel):
    id: int | None = None
    name: str = Field(max_length=200)
    bio: str | None = Field(default=None, max_length=2000)


class AuthorCreate(BaseModel):
    """GENERATED — CREATE input: auto-gen PK / @mutability readOnly omitted (writeOnce is settable here, once); @default/@autoSet optional; present values validated (FR-036)."""

    name: str = Field(min_length=1, max_length=200)
    bio: str | None = Field(default=None, max_length=2000)


class AuthorPatch(BaseModel):
    """GENERATED — PATCH input: all fields optional (PK, @mutability readOnly and writeOnce excluded); present values validated (FR-036)."""

    name: str | None = Field(default=None, min_length=1, max_length=200)
    bio: str | None = Field(default=None, max_length=2000)
```

```python
from metaobjects.runtime import ObjectManagerDb

om = ObjectManagerDb(root, driver)   # driver wraps a DB-API 2 connection; ObjectManager is the abstract contract
row = om.create("Author", {"name": "Ada", "bio": None})
found = om.find_by_id("Author", row["id"])
```

## Cross-field validators

`validator.comparison`, `validator.requiredWhen`, `validator.presentIff`, `validator.atLeastOne`
and `validator.exactlyOne` are declared as children of the entity and reference sibling fields by
name. They are enforced in two places:

- **The generated full record (create) model**, in every port, with the language's native
  mechanism: a Zod refinement on the insert schema (TypeScript), a class-level Bean Validation
  constraint on the create DTO (Java, Kotlin), `IValidatableObject` (C#) and a Pydantic
  `model_validator` (Python). A store with no `CHECK` support, such as a graph or document
  database, is therefore still covered.
- **A database `CHECK` constraint**, derived by `meta migrate`.

The two share one set of semantics: absent or null is SQL `NULL`; `comparison` passes when either
side is null; `requiredWhen` is violated only when the gate equals `@equals` and the target is null;
`presentIff` requires the target to be present exactly when the gate equals `@equals`; `atLeastOne`
needs one non-null field; `exactlyOne` needs exactly one. `@equals` is read per the gating field's
subtype.

Any of the five can carry a `@condition`, an expression over the entity's fields that says when the
rule applies (the grammar and its load-time checks are in
[migrations-and-drift.md](migrations-and-drift.md#checks-from-validators-names-conditions-how-many)). The rule is checked only
when the condition is true. A condition that is false, or unknown because a field it reads is null,
lets the record through, exactly as the `CHECK`'s `NOT (condition) OR (rule)` does in SQL.

```json
{ "object.entity": { "name": "Shift", "children": [
  { "field.int": { "name": "startDay" } },
  { "field.int": { "name": "endDay" } },
  { "field.int": { "name": "startMin" } },
  { "field.int": { "name": "endMin" } },
  { "validator.comparison": { "name": "sameDayTimes", "@left": "endMin", "@op": "gt", "@right": "startMin",
    "@condition": { "op": "eq", "left": { "field": "startDay" }, "right": { "field": "endDay" } } } }
] } }
```

The shared cases in `fixtures/validation-conformance/cross-field-cases.json` gate all six ports.

One difference: a `comparison` orders only fields of the same kind. Numerics compare with each other;
strings, temporals and durations compare only with their own subtype and `@localTime` flag. `eq` and `ne` also
apply to two booleans, enums, `uuid`, `uri` or `inet` fields, and ordering on a boolean or enum is not
enforced. Any other pair is skipped in the generated model, never rejected, but the DB `CHECK` still
covers it where the database can compare the two columns. A comparison inside an `@condition` follows
the same rule: when two fields it reads are of different kinds, the generated model leaves the whole
validator to the database. The full rule is in `fixtures/validation-conformance/README.md`.

PATCH and partial-update models do **not** enforce these rules, because a partial body cannot see
the merged row. The database `CHECK` is the enforcement there.

## Verified by

The following conformance fixtures gate this feature's behavior across ports:

**Basic entity loading**

- [`fixtures/conformance/smoke-empty-metadata/`](../../fixtures/conformance/smoke-empty-metadata/) — empty metadata loads without error
- [`fixtures/conformance/loader-basic-single-entity/`](../../fixtures/conformance/loader-basic-single-entity/) — single `object.entity` round-trip
- [`fixtures/conformance/subtype-entity-with-identity/`](../../fixtures/conformance/subtype-entity-with-identity/) — `object.entity` accepts `identity.primary`
- [`fixtures/conformance/subtype-entity-missing-primary-warning/`](../../fixtures/conformance/subtype-entity-missing-primary-warning/) — warning when an entity has no primary identity
- [`fixtures/conformance/subtype-value-without-identity/`](../../fixtures/conformance/subtype-value-without-identity/) — `object.value` does NOT require identity

**Inheritance via `extends:`**

- [`fixtures/conformance/extends-single-level/`](../../fixtures/conformance/extends-single-level/) — basic `extends` resolution
- [`fixtures/conformance/extends-multi-level/`](../../fixtures/conformance/extends-multi-level/) — multi-hop ancestor chain
- [`fixtures/conformance/extends-abstract-base/`](../../fixtures/conformance/extends-abstract-base/) — `abstract: true` parents are not instantiable
- [`fixtures/conformance/extends-cross-file/`](../../fixtures/conformance/extends-cross-file/) — deferred resolution across files
- [`fixtures/conformance/error-extends-nonexistent/`](../../fixtures/conformance/error-extends-nonexistent/) — `ERR_UNRESOLVED_SUPER` when parent missing

**Identity**

- [`fixtures/conformance/identity-primary-and-secondary/`](../../fixtures/conformance/identity-primary-and-secondary/) — multiple identities on one entity
- [`fixtures/conformance/identity-reference-simple/`](../../fixtures/conformance/identity-reference-simple/) — FK via `identity.reference`

**Attributes (`@`-prefixed)**

- [`fixtures/conformance/attr-properties-basic/`](../../fixtures/conformance/attr-properties-basic/) — typed attr parsing
- [`fixtures/conformance/attr-default-polymorphic/`](../../fixtures/conformance/attr-default-polymorphic/) — `@default` adopts the field's value type
- [`fixtures/conformance/error-attr-missing-required/`](../../fixtures/conformance/error-attr-missing-required/) — `ERR_MISSING_REQUIRED_ATTR`
- [`fixtures/conformance/error-attr-wrong-type/`](../../fixtures/conformance/error-attr-wrong-type/) — `ERR_BAD_ATTR_VALUE` on type mismatch
- [`fixtures/conformance/error-attr-bad-allowed-value/`](../../fixtures/conformance/error-attr-bad-allowed-value/) — out-of-enumeration attr value rejected
- [`fixtures/conformance/error-reserved-word-as-attr/`](../../fixtures/conformance/error-reserved-word-as-attr/) — `ERR_RESERVED_ATTR` on `@`-prefixing a reserved word

**Documentation common attrs (`description`, `notes`, `title`, …)**

- [`fixtures/conformance/doc-common-attrs-basic/`](../../fixtures/conformance/doc-common-attrs-basic/) — single-line description
- [`fixtures/conformance/doc-common-attrs-multiline/`](../../fixtures/conformance/doc-common-attrs-multiline/) — multi-line description preserved
- [`fixtures/conformance/doc-common-attrs-on-all-types/`](../../fixtures/conformance/doc-common-attrs-on-all-types/) — common attrs accepted on every node kind
- [`fixtures/conformance/doc-common-attrs-stringarray-shapes/`](../../fixtures/conformance/doc-common-attrs-stringarray-shapes/) — `seeAlso` / `aliases` array shapes

**Auto-set timestamps**

- [`fixtures/conformance/auto-set-on-create/`](../../fixtures/conformance/auto-set-on-create/) — `@autoSetOnCreate` honored
- [`fixtures/conformance/auto-set-on-update/`](../../fixtures/conformance/auto-set-on-update/) — `@autoSetOnUpdate` honored
- [`fixtures/conformance/auto-set-on-create-and-update/`](../../fixtures/conformance/auto-set-on-create-and-update/) — both flags coexist

**Filter / sort / data-grid layout**

- [`fixtures/conformance/attr-filter-shorthand/`](../../fixtures/conformance/attr-filter-shorthand/) — `@filterable: true` shorthand
- [`fixtures/conformance/attr-filter-explicit-ops/`](../../fixtures/conformance/attr-filter-explicit-ops/) — explicit op-list form
- [`fixtures/conformance/error-attr-filter-bad-field/`](../../fixtures/conformance/error-attr-filter-bad-field/) — `@filterable` on a non-field rejected
- [`fixtures/conformance/error-attr-filter-bad-op/`](../../fixtures/conformance/error-attr-filter-bad-op/) — unknown operator rejected
- [`fixtures/conformance/error-attr-filter-legacy-string/`](../../fixtures/conformance/error-attr-filter-legacy-string/) — legacy string form rejected
- [`fixtures/conformance/loader-filterable-on-indexed-no-warning/`](../../fixtures/conformance/loader-filterable-on-indexed-no-warning/) — indexed field + `@filterable` is silent
- [`fixtures/conformance/warning-filterable-no-index/`](../../fixtures/conformance/warning-filterable-no-index/) — `@filterable` without an index emits a warning
- [`fixtures/conformance/warning-sortable-no-index/`](../../fixtures/conformance/warning-sortable-no-index/) — so does `@sortable`
- [`fixtures/conformance/warning-index-lookup-leading-field/`](../../fixtures/conformance/warning-index-lookup-leading-field/) — the first field of an `index.lookup` is silent, a later one is not (note: the cross-port loader warning checks the metadata tree alone; `meta verify`'s `unindexed-query-field` advisory is its schema-aware counterpart on concrete tables — see [Advisory findings](cli.md#advisory-findings-meta-verify))
- [`fixtures/conformance/layout-data-grid-basic/`](../../fixtures/conformance/layout-data-grid-basic/) — `layout.dataGrid` columns + sort
- [`fixtures/conformance/layout-data-grid-multiple-named/`](../../fixtures/conformance/layout-data-grid-multiple-named/) — multiple named grids per entity
- [`fixtures/conformance/error-data-grid-bad-sort-field/`](../../fixtures/conformance/error-data-grid-bad-sort-field/) — `@defaultSortField` must be a real field

**Overlay / merge**

- [`fixtures/conformance/overlay-same-object-different-files/`](../../fixtures/conformance/overlay-same-object-different-files/) — same `package` + `name` merge across files
- [`fixtures/conformance/overlay-attr-last-writer-wins/`](../../fixtures/conformance/overlay-attr-last-writer-wins/) — a MARKED overlay overriding an attr: last-writer-wins, and **no error**
- [`fixtures/conformance/merge-conflict-unmarked-attr-redeclaration/`](../../fixtures/conformance/merge-conflict-unmarked-attr-redeclaration/) — the same collision UNMARKED: `ERR_MERGE_CONFLICT`
- [`fixtures/conformance/overlay-merge-flag-explicit/`](../../fixtures/conformance/overlay-merge-flag-explicit/) — `overlay: true` is explicit-merge-intent

### `overlay: true` licenses an attribute override

Two files can set the same attribute to different values two ways, and they mean
different things:

- **Unmarked** — two declarations of the same `(type, package::name)` that collided
  *without knowing about each other*. The value merges last-writer-wins so the loader
  sees one canonical tree, and the load emits **`ERR_MERGE_CONFLICT`** so somebody can
  fix it.
- **Marked `overlay: true`** — the author saying *"I know about the other declaration
  and I mean to change it."* The value wins and the load is **silent**.

The loader already treats the flag specially — `overlay: true` is find-or-throw, a plain
redeclaration is create-or-find — and this makes it mean one coherent thing rather than
two. It is how an adopter retunes an inherited attribute (a library's `@status`, a
dependency's `@maxLength`) without the toolchain calling a deliberate act a defect.

**Mark the whole ancestor chain, not just the leaf.** Addressing a nested node means
re-declaring its ancestors, and every one of them must carry `overlay: true` too. Left
plain, each ancestor is a same-shape redeclaration and emits
`WARN_DUPLICATE_DECLARATION` — three warnings to change one leaf in a depth-4 tree.
Marked, the load is silent.

Cross-port runner coverage: TS / Java / Kotlin / C# / Python all execute these
via their respective conformance runners. See [`docs/CONFORMANCE.md`](../CONFORMANCE.md)
for the per-port pass/skip ledger.

## See also

- [field-types.md](field-types.md) — all `field.*` subtypes and their per-port mappings
- [source-kinds.md](source-kinds.md) — `source.rdb` `@kind` (table / view / storedProc / tableFunction)
- [relationships.md](relationships.md) — composition + identity.reference for FKs
- [migrations-and-drift.md](migrations-and-drift.md) — how the codegen output evolves with metadata
