# Relationships

A **relationship** declares a typed connection from one entity to another. The
metamodel has two relationship-shaped node types: `relationship.composition` (the
"this entity owns / aggregates instances of that entity" direction) and
`identity.reference` (the "this entity has an FK column pointing at that entity"
direction). They are the two sides of the same FK; codegen + persistence + drift
detection all flow from them.

## Authoring

The named example: an `Author` has many `Posts`. Composition lives on the parent
side; an `identity.reference` lives on the child side. Codegen on each side knows
how to find its counterpart.

### Canonical JSON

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
            { "field.string": { "name": "name", "@required": true } },
            { "relationship.composition": {
              "name": "posts",
              "@objectRef": "Post",
              "@cardinality": "many",
              "@onDelete": "cascade"
            }},
            { "identity.primary": { "@fields": "id", "@generation": "increment" } }
          ]
        }
      },
      {
        "object.entity": {
          "name": "Post",
          "children": [
            { "source.rdb": { "@table": "posts" } },
            { "field.long":   { "name": "id" } },
            { "field.string": { "name": "title", "@required": true } },
            { "field.long":   { "name": "authorId", "@required": true } },
            { "identity.primary":   { "@fields": "id", "@generation": "increment" } },
            { "identity.reference": {
              "name": "fkAuthor",
              "@fields": "authorId",
              "@references": "Author",
              "@onDelete": "cascade"
            }}
          ]
        }
      }
    ]
  }
}
```

### Sigil-free YAML

```yaml
metadata:
  package: acme::blog
  children:
    - object.entity:
        name: Author
        children:
          - source.rdb: { table: authors }
          - field.long:   { name: id }
          - field.string: { name: name, required: true }
          - relationship.composition:
              name: posts
              objectRef: Post
              cardinality: many
              onDelete: cascade
          - identity.primary: { fields: id, generation: increment }

    - object.entity:
        name: Post
        children:
          - source.rdb: { table: posts }
          - field.long:   { name: id }
          - field.string: { name: title, required: true }
          - field.long:   { name: authorId, required: true }
          - identity.primary: { fields: id, generation: increment }
          - identity.reference:
              name: fkAuthor
              fields: authorId
              references: Author
              onDelete: cascade
```

## Attributes

| Attr | Where | Values | Purpose |
|---|---|---|---|
| `@objectRef` | `relationship.composition` | Entity name | Target entity |
| `@cardinality` | `relationship.composition` | `one` / `many` | Multiplicity on the target side |
| `@fields` | `identity.reference` | One field name or array | The FK column(s) on this entity |
| `@references` | `identity.reference` | Entity name | The target entity (PK on the other side) |
| `@through` | `relationship.*` | Junction entity name | Makes the relationship M:N. With `@cardinality: many`, names the junction entity whose two `identity.reference` children the FK columns are DERIVED from — the relationship never restates them. |
| `@sourceRefField` | `relationship.*` | FK field name | On an M:N, names the source-side FK field on the junction (a DIRECTED self-join). On a `@cardinality: one` relationship, picks which of several `identity.reference` nodes onto the same target it navigates (see below). Mutually exclusive with `@symmetric`. |
| `@symmetric` | `relationship.*` | `true` | Marks an UNDIRECTED M:N self-join (union-on-read). Valid only when `@objectRef` is the relationship's own subject. Mutually exclusive with `@sourceRefField`. |
| `@onDelete` | `relationship.*` and `identity.reference` | `cascade` / `set-null` / `restrict` / `no-action` | RDB referential action. Default derives from the relationship subtype: composition -> `cascade`, aggregation -> `set-null`, association -> `restrict`. |
| `@onUpdate` | `relationship.*` and `identity.reference` | same as `@onDelete` (default `cascade` when a relationship correlates) | RDB referential action |

`@onDelete` / `@onUpdate` are registered on `relationship.association` /
`aggregation` / `composition` **and** — as the explicit per-FK override
([ADR-0047](../../spec/decisions/ADR-0047-referential-actions-on-identity-reference.md))
— on `identity.reference` itself. Resolution precedence for the FK's emitted
action, highest first:

1. `@onDelete` / `@onUpdate` declared directly on the `identity.reference` —
   the reference IS the FK, so the action may be declared right where the FK
   is. This is the only way to put an action on a **reference-only FK** (no
   relationship node) or on an **M:N junction's** FK sides (no relationship
   ever correlates with a junction FK).
2. A relationship declared on the FK-owning (child) entity targeting the
   referenced entity (matched package-aware, so bare and FQN spellings pair
   correctly; an M:N `@through` relationship never correlates with a direct
   FK): its explicit action, else its subtype default.
3. A relationship declared on the **referenced (parent) entity** pointing back
   at the FK-owning entity — the canonical parent-side authoring above
   (`Author` declares `posts`): its explicit action, else its subtype default.
   Guards: the M:N exclusion again; when the child holds more than one FK to
   the same parent the parent-side relationship contributes to none of them
   (it cannot say which FK carries the ownership edge); and an inferred
   set-null default (aggregation, no explicit `@onDelete`) on a NOT NULL FK
   contributes nothing — SET NULL cannot fire there (an explicit `set-null`
   instead fails migration generation loudly, telling you to make the FK
   nullable).
4. None of the above → the FK is emitted with no `ON DELETE` / `ON UPDATE`
   clause (SQL `NO ACTION`).

**Declaring both sides.** A 1:N can be declared on the parent (`Author` →
`posts`), on the FK-owning child (`Post` → `author`), or on both. When both are
declared, tier 2 beats tier 3: the **child's** relationship sets the FK's actions
and the parent's has no effect on the constraint. That matters when the subtypes
disagree. A parent-side `relationship.composition` (cascade) paired with a
child-side `relationship.association` (restrict) emits `ON DELETE RESTRICT`, so
deleting a parent that still has children is refused. `meta verify` names each such
foreign key in its advisory tier (rule `overridden-referential-action`) and
`meta migrate` warns while writing it. Settle it on the foreign key: declare
`@onDelete` on the `identity.reference` (tier 1 overrides both), or make the two
subtypes agree.

Prefer declaring the action on the relationship (the subtype carries the
semantics and the default); reach for the reference-level attr only when no
relationship exists or a single FK needs to deviate. The values are
load-validated everywhere — a misspelling (e.g. the retired `setnull` alias)
fails load with `ERR_BAD_ATTR_VALUE`.

The kebab-case metamodel values map to the SCREAMING_SNAKE forms in Exposed / EF
Core / the target ORM or DDL at codegen time.

## Navigating a relationship or reference in a projection (`@via`)

A projection's `origin.*` `@via` join path (FR-024) may name **either** a
`relationship.*` **or** an `identity.reference`. A reference-only FK is a navigable
edge in its own right — it declares the target (`@references`) and the join column
(`@fields`), and codegen derives the join key from the reference for *every* hop (a
correlated relationship only adds a name + cardinality). So a FK-only or
reverse-engineered model can `@via` its reference directly:

```yaml
# Enrollment has `identity.reference: { name: refProgram, references: Program }`
# and NO relationship — the projection still joins Program:
- origin.passthrough: { from: "Program.title", via: "Enrollment.refProgram" }
```

A reference hop is inherently **to-one** (a child names the parent it points at), so it
is valid in a `passthrough` and rejected in an `aggregate`.

The same reference can be walked **backwards**, parent → many children, with no relationship
declared for it: the hop is named by the referencing entity's collection name, lowerFirst
(`contracts` for `Contract`; its `@collectionName`, else the project's pluralizer — see
[entities](entities.md#collection-names-collectionname)), and it is to-many, so it is valid in an
`aggregate` or `first` and rejected in a `passthrough`:

```yaml
# Contract has `identity.reference: { name: player, references: Player }`; Player declares nothing:
- origin.aggregate: { agg: count, of: "Contract.id", via: "Player.contracts" }
```

A relationship or reference of that name on the parent wins. Two references from `Contract`
to `Player` make `Player.contracts` ambiguous, and the loader refuses it naming both
(`ERR_AMBIGUOUS_PATH`); declare a relationship for the hop instead. Explicit `@via` resolves
every kind; single-hop-unique inference stays relationship-only.

**Inherited computed columns.** An entity that `extends` another gets the base's computed
columns (`origin.*`) in its own view. A reference that targets the base (`Log.assetRef -> Asset`,
with `Vehicle extends Asset`) is used for a join from `Vehicle` when both read the same table
(a shared table or a single-table hierarchy). When the tables differ (the extending entity has its
own `@table`, or an abstract base has several concrete tables), the join is refused by name,
naming the entity, field and path (`view join to "<Entity>" refused`). To fix it, declare an
`identity.reference` on the referencing entity that targets the extending entity itself.

## Filtering and computing over joined rows (rc.19)

A projection view can read more than the columns it outputs. Each form below lowers to SQL in
the view `meta migrate` creates (every port's view is built by that one lowering; C# and the
other ports validate the metadata the same way and map the view's columns).

**A filter path** (G7). A projection `@filter` key may name a base-entity field the view does
not output, or a *path* of to-one hops from the base — named as an `@via` names them — then a
field of the entity reached. The view joins along the path (sharing any join an origin already
walks) and filters on the column. A to-many hop would multiply the base rows and is refused
(`ERR_BAD_ATTR_FILTER`).

```yaml
"@filter": { "orderId.status": open }        # JOIN orders o … WHERE o.status = 'open'
```

**A derived field declared once on an entity** (entity-derived). An entity may declare an
`origin.first` or `origin.computed` field with no read source of its own, as long as some
projection reaches it — through a filter key or path, a passthrough `@from`, or a field bound
to it. It is no column of the table (no ORM property either); where a projection reaches it,
its derivation is inlined: an `origin.computed` as its expression on the reached row, an
`origin.first` as its correlated subquery keyed on the reached row. An `origin.aggregate` is
not inlinable. Unreached, the entity still needs a read source (`ERR_DERIVED_FIELD_NO_READ_SOURCE`).

**A segment on an origin** (origin-segment). `@segment` on `origin.first` or `origin.aggregate`
names a `segment.filter` of the related entity; its predicate scopes the related rows, ANDed
with `@filter`, exactly as `measure.aggregate @segment` does. An unknown name is
`ERR_INVALID_ORIGIN`.

**Relative dates** (now). `{ now: "<ISO-8601 duration>", startOf? }` is legal in a
projection's `@filter` and an origin's `@filter` as well as on the reporting hosts, on a date
or timestamp field, under `gt`/`gte`/`lt`/`lte`; and as an expression leaf, where it takes the
kind of the field it is compared with. It is evaluated when the view is queried, on the UTC
clock.

**A base-row operand** (correlated-filter). In an origin's `@filter`, `{ field: "<base field>" }`
is the base row's column: `{ statusId: { eq: { field: statusId } } }`. It takes
`eq`/`ne`/`gt`/`gte`/`lt`/`lte` and the null-safe `isDistinctFrom` / `isNotDistinctFrom`
(`IS [NOT] DISTINCT FROM` on Postgres, `IS [NOT]` on SQLite), which take only such an operand.

**Expressions over joined fields and CASE** (computed-over-joined, case). In an
`origin.computed` expression, `{ field: X }` names one of the projection's own fields first — a
passthrough (joined or not), an `origin.first`, or another `origin.computed` — else a base
field; never an aggregate, and a cycle is refused. A `case` node is searched
(`{ case: [ { when: <predicate>, then: <expr> } ], else: <expr> }`) or, with `operand`, simple
(each `when` a value compared with it); every result has one type.

The league-gate shape uses all of them at once: a `segment.filter` on `Contract` with `now`, a
boolean on `Player` declared as `origin.first { @via: Player.contracts, @segment: … }`, and
`@filter: { "campId.playerId.hasActiveLeagueContract": true }` on every gated projection.
`fixtures/conformance/entity-derived-league-gate` pins the metadata;
`codegen-ts/test/projection/league-gate-entity-derived.test.ts` pins the view and runs it.

### rc.21: the rest of what a view needs

These constructs let a projection build the views that needed a hand-written `@sql` body. Every
one is a closed, typed construct: nothing is free SQL. Only the TypeScript view emitter lowers
them (C# validates them at load; Java and Python accept them under strict load).

**A cast** (`{ cast: <expr>, as: <field subtype>, dbColumnType? }`). `as` is one of `string`,
`int`, `long`, `double`, `float`, `decimal`, `boolean`, `date`, `timestamp`, `uuid`, and the
column type is that subtype's. A string cast may name a text `@dbColumnType` spelling (`text`,
`varchar`, `character varying`, `varchar(n)`, `character varying(n)`, `character(n)`): a typed
NULL of an unbounded varchar is `{ cast: { value: null }, as: string, dbColumnType: varchar }`.
An enum casts to an integer only when it is stored as one (`@intValueMap`), which is also how an
int-stored enum and an int meet in one `case`: `then: { cast: { field: status }, as: int }`.
A literal compared with an enum (`{ value: <member> }`) is written as the member's stored value,
on either side and on any operand that yields the enum, a computed one included.

**Functions** (`{ fn, args }`). Beside `coalesce`: `greatest` and `least` (ordered arguments of
one type), `nullif` (two of one type), `lower`, `upper`, `btrim` (a string, optionally the
characters), `splitPart` (string, delimiter, integer), `concat` (scalars; NULL reads as empty),
`concatWs` (a separator, then scalars), `substring` (string, start, optional length), `replace`,
`left` and `right` (string, integer), and `length` (string to int). Each argument is typed; a
NULL literal fits any. On SQLite each is spelled with SQLite's own functions where the meaning
is the same (`greatest` keeps Postgres's NULL-skipping), and refused where it is not:
`splitPart` beyond the first part.

**A path in an expression or an operand.** On a projection, `{ field: "customerId.regionId" }`
in an `origin.computed` expression, or `{ field: "orderId.customerId" }` as a correlated operand in an
origin's `@filter`, is a path of to-one hops from the base and a field of the entity reached:
the view joins it without outputting it.

**An expression over an aggregate.** `{ field }` may name a scalar `origin.aggregate` of the
projection (`count`/`sum`/`avg`/`min`/`max`, `any`/`all`), read on the grouped row:
`{ fn: greatest, args: [ { field: updatedAt }, { field: lastEvent } ] }`. Such a value is not
filterable (it exists only after grouping). A grouped view also groups every joined column its
expressions read.

**A database function the project owns** (`origin.function`). `@function` and `@schema` name it
(plain identifiers), `@args` the fields passed to it in order, `@params` their declared types and
`@returns` the result's (field subtypes). Each argument must have its parameter's type — pass an
`origin.computed` field that casts it (`{ cast: { field: x }, as: int }`) otherwise — and
`@returns` must be the carrying field's subtype; the view casts the call to the field's full
column type, the one its table column would have (length or `@dbColumnType` spelling, precision and
scale, a local or zoned timestamp). The signature is a declaration that `meta verify --db` checks:
it reads the function from `pg_proc` and fails on a missing function, or a parameter or return
type that Postgres would not accept for the call, so the cast never hides a wrong `@returns`. A
declared arity between the function's required and full parameter counts matches (the rest take
their defaults). A declared `integer`, `bigint`, `numeric` or `real` matches a wider numeric
parameter that Postgres widens it to implicitly, and a polymorphic `any*` parameter takes any
type. A variadic function's trailing parameter count and type are not checked, though its required
fixed parameters still are. Beyond those, the comparison is by plain type name: a json, array, enum
or user-defined kind is not type-checked (only the arity is), and a domain is compared by its own
name, so a domain-typed parameter or result is reported as a mismatch. Declared on an entity, it is
entity-derived: a projection reaching the entity reads it like any derived field. MetaObjects
never creates the function (it is owned SQL, created before the view). Postgres only.

```yaml
- field.int:
    name: riskScore
    children: [ { origin.function: { "@function": compute_risk_score, "@schema": app, "@args": [id], "@params": [long], "@returns": int } } ]
```

**One row per array element** (`@grain`, `@grainOrdinal`). A projection whose `@grain` names a
base-entity `field.object` array stored as jsonb has one row per element (`jsonb_array_elements
… WITH ORDINALITY` on Postgres, `json_each` on SQLite); a base row with no element has no row. A
field whose `origin.passthrough @from` names the array's value object (`Contact.kind`) reads that
member of the element, cast to the field's type; the base's own fields read the parent row.
`@grainOrdinal` names a `field.int`/`field.long` of the projection that holds the 1-based
position. No `origin.aggregate` on such a projection.

**A union** (`@union`, `@unionAll`). A projection that extends one branch and names the others in
`@union` is the UNION of their rows; each branch has its own base, joins and `@filter`, and every
branch has the same fields in order (name, subtype, array-ness, `@column`), checked at load
(`ERR_BAD_ATTR_VALUE`). Duplicates are removed (UNION, SQL's default) unless `@unionAll: true`.

**Two related rules.** A reference walked backwards is to-one for a passthrough when its holder
declares a unique identity (`identity.primary` or `identity.secondary`) over exactly its fields.
And a projection that extends another and declares no identity of its own keeps the identity its
super anchors with, so a TPH root's projection can add a subtype's column and still read the
root's shared table.

## When one entity has two references to the same target

An entity may legitimately declare more than one `identity.reference` onto the same
target — a `Match` entity with both `alphaRef` and `betaRef` pointing at `Team`. A
`@cardinality: one` relationship names only the target, via `@objectRef`; it does not
say which reference it means. With two candidates, the target alone is not enough to
pick the FK ([#368](https://github.com/metaobjectsdev/metaobjects/issues/368)).

Resolution follows a ladder, checked in order:

1. **Exactly one candidate** `identity.reference` targeting the relationship's
   `@objectRef` → that one. This is the common case (one reference per target) and
   needs no extra authoring.
2. **`@sourceRefField` declared** on the relationship → the unique candidate whose
   first FK field it names; otherwise the unique candidate that carries it in any FK
   column (so two composite references `(tenantId, buyerId)` and `(tenantId, sellerId)`
   are told apart by `sourceRefField: buyerId` or `sellerId`). This is a short-circuit:
   a declared value that names no candidate, or matches more than one candidate (such
   as a shared column like `tenantId`), is a load error regardless of how many
   candidates exist — it never picks the first declared one and never falls through to
   name-pairing.
3. **Exactly one candidate name-pairs with the relationship** → that one. A candidate
   pairs when its own name or its FK field — lowercased, with one trailing suffix from
   `reference` / `ref` / `id` / `key` optionally stripped — equals the relationship's
   name (lowercased, never stripped): first checking each candidate's name and first FK
   column for a unique match, and otherwise checking its name and any FK column for a
   unique match. A relationship named `awayTeam` pairs with a reference named
   `awayTeamRef` or with one whose FK field is `awayTeamId`, with no extra authoring.
4. **Otherwise** → `ERR_INVALID_RELATIONSHIP` at load, naming every candidate. Fix it
   by declaring `@sourceRefField` with the FK field this relationship means, or by
   naming the relationship so it pairs with exactly one candidate.

```yaml
# Match declares TWO references onto Team: alphaRef (alphaFk) and betaRef (betaFk).
# "winner" pairs with neither name, so it must be disambiguated explicitly.
- relationship.association:
    name: winner
    objectRef: Team
    cardinality: one
    sourceRefField: alphaFk   # picks alphaRef; drop this and the load fails,
                              # naming alphaRef(alphaFk) and betaRef(betaFk)
- relationship.association:
    name: loser
    objectRef: Team
    cardinality: one
    sourceRefField: betaFk
```

**Limitations, documented rather than fixed:**

- Two composite references sharing a prefix column (such as `(tenantId, buyerId)` and
  `(tenantId, sellerId)`) can be told apart by naming any column unique to one of them
  in `@sourceRefField` (or by name-pairing on that unique column), and naming a shared
  column that is not the first column of exactly one of them refuses at load with
  `ERR_INVALID_RELATIONSHIP` listing every candidate's full field tuple
  (`name(fieldA, fieldB, ...)`). The remaining limitation is a reference that has **no**
  column unique to it and starts with the same column as another (for example,
  `(a, b)` and `(a, b)`, or `(a, b, c)` and `(a, c, b)`): `@sourceRefField` names a
  single column, so no value selects that reference.
- The load-time gate covers `@cardinality: one` relationships only. A
  `many`-cardinality relationship, and a bare `identity.reference` pair with no
  relationship wrapper at all, reach codegen unvalidated — an ambiguous reference set
  in either shape is not caught at load.
- The load-time gate covers a `@cardinality: one` relationship only when its **holder
  declares at least one `identity.reference` at the target**. Rule (e)'s
  `candidates.length <= 1` skip (`validation-passes.ts`, and its three ports) skips
  **zero** as well as one, so an inverted shape — the relationship on one entity, both
  FKs on the far side — loads clean, and codegen then **silently drops the relation**:
  no join, no error, no diagnostic.
- A projection's `@via` hop (above) resolves the identical ambiguity for the hop it
  names, including `origin.first` when it declares `@via` (one hop or several). When
  `origin.first` omits `@via`, it correlates directly between the base and `@of`
  entities: a mutual 1:1 (one reference on each side) takes the base-side reference,
  and two references held by the same side are refused as ambiguous — declare `@via`
  on `origin.first` to name the hop, or reduce to a single reference.
- `@via` and `@sourceRefField` are different mechanisms on different node types:
  `@via` lives on `origin.*` and names a projection join hop; `@sourceRefField` lives
  on `relationship.*` and names an FK field. A projection ambiguity error points you at
  `@via`; a relationship ambiguity error points you at `@sourceRefField` — don't reach
  for one to fix the other.

See [ADR-0029](../../spec/decisions/ADR-0029-entity-child-extends-and-via-inference.md)
Amendment 1 for the full ladder specification, including why suffix-stripping applies
to candidates only.

## Cardinality-one relationships on TPH subtypes or abstract levels

A `@cardinality: one` relationship may be declared on a TPH subtype or on an abstract
level between the base and a subtype. Both cases are treated the same way:

- The relationship is **folded onto the discriminator base's `relations()` block**, the
  same way the subtype's own columns are folded into the base's table.
- **Abstract levels with no concrete descendant beneath them file nothing.** An abstract
  level's FK column reaches the base's table only through a concrete @discriminatorValue
  descendant, so a concrete descendant's RESOLVING walk will file the identical entry
  again — the dedupe collapses both copies. With no concrete descendant there is no
  folded column, so an entry would name a column the table does not have. `meta gen`
  exits 0 but the generated relations() block would fail to compile.

```yaml
# Base entity with a discriminator and a subtype-declared belongs-to.
- object.entity:
    name: Auth                      # the TPH base
    "@discriminator": type
    children:
      - source.rdb: { "@table": auths }
      - field.long: { name: id }
      - field.enum:
          name: type
          "@values": ["Bridge", "Coupon"]
      - field.long: { name: approverId }  # FK to the approver
      - identity.reference:
          name: fkApprover
          fields: approverId
          references: User
      - identity.primary: { "@fields": id }

    - object.entity:
        name: BridgeAuth                # subtype declares the belongs-to
        extends: Auth
        "@discriminatorValue": Bridge
        children:
          - relationship.association:
              name: approver
              objectRef: User           # navigable as `one(users, ...)`
              cardinality: one
              sourceRefField: fkApprover

    - object.entity:
        name: User
        children:
          - source.rdb: { "@table": users }
          - field.long: { name: id }
          - identity.primary: { "@fields": id }
```

In the generated TypeScript Drizzle schema, the `auths` table carries both `approverId`
(folded from BridgeAuth) and the relations() block emits it on the Auth base:

```ts
// generated schema mixin on Auth (not on BridgeAuth, which has no module)
export const authRelations = relations(auth, ({ one }) => ({
  approver: one(users, {
    fields: [auth.approverId],
    references: [users.id]
  }),
}));
```

The same rule governs **concrete subtypes and abstract mid-level declarers alike**:
every relationship resolved by a concrete subtype is reached through that subtype's
RESOLVING walk and files an entry under the base's key, with structurally identical
entries deduplicated. For M:N relationships (which mount under each subtype's segment),
entries stay keyed per declaring entity so routes can mount them per-subtype; only
cardinality-one entries — which render in the shared relations() block on the base —
are re-keyed to the base.

**Known limit of the reference generators: an entity navigation for an M:N on a TPH
subtype.** Every port mounts the traversal route for an M:N declared on a TPH subtype, at
the same URL (`/<base-plural>/<subtype>/{id}/<relation>`). Only the Python `entity`
generator also emits a navigation property for it on the generated model; the TypeScript,
C#, Java and Kotlin entity generators do not, and nothing observable over HTTP differs.
This is a limit of the reference generators, not a core guarantee ([ADR-0034 Amendment
3](../../spec/decisions/ADR-0034-codegen-scaffold-and-own.md)): if you need the navigation,
add it to your own ejected copy. (In C#, adding it naively to a subtype of a
bidirectional junction conflicts with EF Core's TPH relationship model.)

## Inheriting an M:N relationship through `extends`

An M:N relationship declared on an abstract base is visible on every entity that
`extends` it — relationship accessors are RESOLVING, so `Post` sees the `tags`
relationship its `PostBase` declared. The junction's two `identity.reference`
children are what give the FK direction, and under inheritance there are two
defensible entities for the source-side reference to name:

- the **declaring base** (`PostBase`) — the entity the relationship is written on, and
  what `@objectRef` names for a self-join hoisted onto a base; or
- the **concrete child** (`Post`) — usually what the FK actually references, because
  an abstract base has no table for a foreign key to point at.

**Both are accepted, and only those two.** The FK derivation treats the declaring
entity and the entity you are navigating from as the relationship's *subject*: the
source-side junction reference may name either, and `@objectRef` naming either makes
the relationship a self-join. Nothing else counts — in particular an entity lying
strictly *between* the declaring base and the navigating entity in a deeper hierarchy
is **not** accepted, and a junction reference naming one fails with
`ERR_INVALID_RELATIONSHIP`.

**Since 2026-09-20 that failure is at LOAD, in every port.** Declaring two
`identity.reference` children is not enough — the loader now checks what they point
at, by running the same FK derivation and reporting its failure. Before, this was
only ever caught downstream, and not consistently: TypeScript and C# warned and
emitted no traversal route (so `GET /posts/1/tags` simply 404'd, with nothing in the
build output to fail on), while Java, Kotlin and Python failed the build. The check
runs for every concrete entity that can navigate the relationship, so an inherited
M:N that pairs from one subtype and not another is reported against the subtype that
cannot pair — which is the one whose endpoint would have gone missing.

```yaml
# PostBase (abstract) declares the M:N; Post extends it. The junction may reference
# EITHER PostBase or Post — both derive postId/tagId for Post.tags.
- object.entity:
    name: PostBase
    abstract: true
    children:
      - relationship.association:
          name: tags
          objectRef: Tag
          cardinality: many
          through: PostTag
- object.entity:
    name: Post
    extends: PostBase
- object.entity:
    name: PostTag
    children:
      - identity.reference:
          name: fkPost
          fields: postId
          references: Post        # or PostBase — either resolves
      - identity.reference:
          name: fkTag
          fields: tagId
          references: Tag
```

The same rule governs an inherited **self-join**: a base declaring
`@objectRef: <itself>` with `@symmetric` or `@sourceRefField` derives the same two FK
sides whichever subclass you reach it through. The derivation's answer never depends
on which entity's effective view got there first — that independence is the point, and
it is what
[#368](https://github.com/metaobjectsdev/metaobjects/issues/368)'s loader fix
established for validation and this rule extends to FK derivation.

**Cross-package targets are safe.** All six ports resolve `@objectRef` and each junction
`identity.reference` to an ENTITY and compare identity — on **both** sides of the
derivation, the source-side match and the target-side match alike. So a genuine
cross-package hetero M:N whose target's short name happens to match the source's
(`a::Account` relating to `b::Account`, or `a::NodeBase` to `b::NodeBase`) binds each
junction reference to its own entity instead of matching one of them twice. A
package-qualified name resolves exactly
([ADR-0041](../../spec/decisions/ADR-0041-cross-package-reference-resolution.md)); a bare
name matches a short name, where a collision across packages is the deferred follow-up
[#174](https://github.com/metaobjectsdev/metaobjects/issues/174), the same as everywhere
else a bare reference is resolved. Two consequences worth knowing when authoring: a
junction `@references` that *is* package-qualified must resolve **exactly** — a
partially-qualified or stale package no longer falls back to a bare-tail match — and a
**bare** `@references` whose short name exists in more than one package binds the first
declared, which is #174 and not specific to M:N.

## What each port generates

### TypeScript

`@metaobjectsdev/codegen-ts` emits Drizzle `references()` on the FK column and (with
`queriesFile()`) typed reverse finders over the FK. The Drizzle `references()` call
carries no referential action; the action lives in the DDL `meta migrate` writes.
A `@cardinality: many` relationship declared on the parent generates no Drizzle
`many()` member of its own: reverse navigation is the finder pair
`find<ChildPlural>By<Fk>` / `…In` on the child's queries module
([ADR-0038](../../spec/decisions/ADR-0038-reverse-navigation-via-explicit-finders.md)).
The child's `@cardinality: one` relationship is what emits the Drizzle `one()`
relation.

```ts
// generated/acme/blog/Post.ts
import { AnyPgColumn } from "drizzle-orm/pg-core";
import { PostNames } from "./Post.names";

export const post = pgTable(PostNames.sources.primary.table, {
  id:       bigint(PostNames.fields.id.column, { mode: "number" }).primaryKey().generatedByDefaultAsIdentity(),
  title:    varchar(PostNames.fields.title.column, { length: 255 }).notNull(),
  authorId: bigint(PostNames.fields.authorId.column, { mode: "number" })
              .notNull()
              .references((): AnyPgColumn => author.id),
});

// generated/acme/blog/Post.queries.ts (excerpt; findPostsByAuthorIn batches it)
export async function findPostsByAuthor(db: Db, authorId: number): Promise<Post[]> {
  return db.select().from(post).where(eq(post.authorId, authorId));
}
```

Every `.references()` callback carries the explicit `(): AnyPgColumn` return type
(`AnySQLiteColumn` for the `sqlite` dialect). Drizzle requires this to break circular
type inference — not only for self-referential FKs but also for cross-module circular
references (table A → B while B → A), which otherwise surface as TS7022 (`implicitly has
type 'any' … referenced … in its own initializer`) under `strict`. It is a harmless
explicit supertype for acyclic FKs, so codegen emits it unconditionally.

### Java

OMDB resolves relationships at runtime via the same metadata; FK columns are
applied through the `identity.reference` child of the target entity. CRUD on the
parent cascades per `@onDelete` if the ObjectManager is configured to honor it.

```java
// runtime usage
Author author = om.getObjectById(Author.class, 42L);
List<Post> posts = om.getObjectsBy(Post.class, new ValueObject().set("authorId", author.getId()));
```

### Kotlin

`KotlinExposedTableGenerator` emits FK columns with Exposed `references(...,
onDelete = ReferenceOption.CASCADE)`. For the to-many side it skips the column on
that table and emits an ergonomic query helper in `<Entity>Relations.kt`.

```kotlin
// generated/acme/blog/PostTable.kt
object PostTable : Table("posts") {
    val id       = long("id").autoIncrement()
    val title    = varchar("title", 255)
    val authorId = long("author_id")
        .references(AuthorTable.id, onDelete = ReferenceOption.CASCADE)
    override val primaryKey = PrimaryKey(id)
}

// generated/acme/blog/AuthorRelations.kt
fun AuthorTable.postsQuery(authorId: Long): Query =
    PostTable.selectAll().where { PostTable.authorId eq authorId }
```

Consumer code reads as `AuthorTable.postsQuery(author.id).toList()`.

### C#

`MetaObjects.Codegen` emits EF Core `HasOne(...).WithMany(...).HasForeignKey(...)`
in the generated `AppDbContext`, and `meta migrate` emits `CONSTRAINT ... FOREIGN
KEY ... ON DELETE CASCADE` in the Postgres DDL.

```csharp
// generated/AppDbContext.cs (excerpt)
modelBuilder.Entity<Post>().HasOne<Author>().WithMany()
    .HasForeignKey(e => e.AuthorId).OnDelete(DeleteBehavior.Cascade);
```

The FK property is named by a typed lambda, not `nameof(Post.AuthorId)`. This line sits
inside the generated `DbContext` class body, where C# simple-name lookup binds `Post` to a
*member* of the context before it considers the type — and the context declares one `DbSet`
property per entity. So an entity whose type name equals any `DbSet` property name made
`nameof` read the `DbSet` and fail to compile (`CS1061`), which stock metadata can reach:
`Pluralize("Address") == "Addresses"`, so a model with both an `Address` and an `Addresses`
entity broke. A lambda parameter is local, so nothing can shadow it, and unlike a bare string
literal it keeps the property name compile-checked. A composite reference emits
`.HasForeignKey(e => new { e.OrgId, e.SiteId })`.

The action rides on the call that establishes the foreign key, never a later
`GetForeignKeys(...)` mutation: EF Core reconciles TPH relationships *after*
`OnModelCreating` returns and can replace the foreign-key metadata object, which
silently discards a post-hoc assignment ([#294](https://github.com/metaobjectsdev/metaobjects/issues/294)).
`WithMany()` is inverse-less because the port emits no reverse collection
navigations at all — reverse traversal is the explicit FK finders of ADR-0038.

That premise is load-bearing, and it is worth stating as a premise: the
navigation-**less** `HasOne<Target>()` overload is correct *because* the stock entity
generator emits no reference navigations. If you substitute your own entity generator and it
**does** emit navigation properties, EF's conventions discover them and build their own
relationship over the same FK column — and this navigation-less configuration claiming that
column leaves the convention-built one unable to identify its dependent
(`The dependent side could not be determined for the one-to-one relationship between 'X.Y'
and 'Y.X'`). That fails model validation, and a failed model takes down every query in the
application, not just the one relationship. The generator cannot detect the situation, so it
is an opt-out: override `EmitsReferenceForeignKeys` to `false` on `DbContextGenerator` and
configure those relationships yourself against the navigations only you know about. Nothing
else the generator emits is affected.

```csharp
sealed class AppDbContextGenerator : DbContextGenerator
{
    protected override bool EmitsReferenceForeignKeys => false;
}
```

`@onUpdate` has no EF Core representation (`DeleteBehavior` covers deletes only),
so it stays a DDL-level fact in the expected schema (`meta schema`, `meta migrate`).

```sql
-- emitted by `meta migrate`
ALTER TABLE "posts"
  ADD CONSTRAINT "fk_posts_author"
  FOREIGN KEY ("authorId") REFERENCES "authors" ("id")
  ON DELETE CASCADE;
```

### Python

The Python loader recognizes `relationship.composition` and `identity.reference`
and exposes them on the navigation API. The generated Pydantic models carry the
foreign key as a plain field and no navigation accessors; reverse traversal is the
explicit FK finder pair (ADR-0038) on the router's repository `Protocol`, the same
shape every port emits. A M:N relationship also emits the nested collection and a
`GET /<source-plural>/{id}/<relation>` traversal route. The runtime is the shipped
DB-API-2 `ObjectManager`.

```python
# generated/Post.py
class Post(BaseModel):
    id: int | None = None
    title: str
    authorId: int  # FK to Author.id, a plain field: no navigation accessor on the model
```

```python
# generated/post_router.py (excerpt of the repository Protocol)
class PostRepository(Protocol):
    def find_posts_by_author(self, author_id: Any) -> _list[Any]: ...
    def find_posts_by_author_in(self, author_id_values: _list[Any]) -> _list[Any]: ...
```

## Verified by

The following conformance fixtures gate this feature's behavior across ports:

- [`fixtures/conformance/relationship-one-to-many/`](../../fixtures/conformance/relationship-one-to-many/) — `relationship.composition` 1:N with the parent owning the collection
- [`fixtures/conformance/identity-reference-simple/`](../../fixtures/conformance/identity-reference-simple/) — `identity.reference` declares the FK column-set on the child
- [`fixtures/conformance/source-rdb-referential-actions/`](../../fixtures/conformance/source-rdb-referential-actions/) — `@onDelete` / `@onUpdate` on relationships
- [`fixtures/conformance/identity-reference-referential-actions/`](../../fixtures/conformance/identity-reference-referential-actions/) — the parent-side `@cardinality: many` composition (subtype-default cascade) + `@onDelete` / `@onUpdate` declared directly on `identity.reference` (ADR-0047)
- [`fixtures/conformance/error-unknown-relationship-subtype/`](../../fixtures/conformance/error-unknown-relationship-subtype/) — unknown `relationship.<subtype>` rejected
- [`fixtures/conformance/relationship-one-two-refs-sourcerefield/`](../../fixtures/conformance/relationship-one-two-refs-sourcerefield/) — two `identity.reference` nodes onto the same target, disambiguated by `@sourceRefField` (ladder stage 2)
- [`fixtures/conformance/relationship-one-two-refs-name-pairing/`](../../fixtures/conformance/relationship-one-two-refs-name-pairing/) — the same shape resolved by name-pairing alone (ladder stage 3)
- [`fixtures/conformance/error-relationship-one-refs-ambiguous/`](../../fixtures/conformance/error-relationship-one-refs-ambiguous/) — neither `@sourceRefField` nor a pairing name given: `ERR_INVALID_RELATIONSHIP` at load (#368, ADR-0029 Amendment 1)
- [`fixtures/conformance/relationship-one-two-refs-dotted-references/`](../../fixtures/conformance/relationship-one-two-refs-dotted-references/) — the same two-reference shape with `@references` in the dotted `Entity.field` form: the entity half is the segment before the first `.`, so the ladder resolves identically to the bare form
- [`fixtures/conformance/error-relationship-one-unresolved-objectref-sourceref/`](../../fixtures/conformance/error-relationship-one-unresolved-objectref-sourceref/) — a `@cardinality: one` relationship whose `@objectRef` names no object while it declares `@sourceRefField`: one `ERR_INVALID_RELATIONSHIP` for the unresolved reference, and the reference ladder is not run against a target that does not exist
- [`fixtures/conformance/error-relationship-m2m-junction-unpairable/`](../../fixtures/conformance/error-relationship-m2m-junction-unpairable/) — a junction declaring its two `identity.reference` children but neither resolving to the navigating entity: `ERR_INVALID_RELATIONSHIP` at load in every port (owner ruling 2026-09-20)

Cross-port runner coverage: TS / Java / Kotlin / C# / Python all execute these
via their respective conformance runners. See [`docs/CONFORMANCE.md`](../CONFORMANCE.md)
for the per-port pass/skip ledger.

**Not fixture-gated, and why.** The M:N junction-FK DERIVATION — including the
inherited-relationship rule above — cannot be expressed in `fixtures/conformance/`:
that corpus is a load→canonical-serialize round-trip, and the serializer preserves the
declared `@objectRef` / `@through` / `@sourceRefField` strings without ever surfacing
which junction column the derivation picked. Two models that derive differently
serialize identically. It is gated instead by per-port unit tests over the shared
derivation helper (`relationship-m2m.test.ts`, `M2MSlimVocabularyTest.java`,
`M2MInheritedDeclaringEntityTests.cs`, `test_derive_m2m_declaring_entity.py`,
`KotlinM2mCodegenTest.kt`), which is the same call the M:N FQN-collision cases already
made.

## See also

- [entities.md](entities.md) — host node `object.entity`
- [field-types.md](field-types.md) — all field subtypes (incl. `field.object` for embedded VOs)
- [source-kinds.md](source-kinds.md) — `source.rdb` `@kind` controls FK emission
- [migrations-and-drift.md](migrations-and-drift.md) — FK clause in `meta migrate` output
