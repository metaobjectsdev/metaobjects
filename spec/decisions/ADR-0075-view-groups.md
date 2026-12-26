# ADR-0075: Named view groups (`group.views`) and validators on views

## Status

**Accepted** (2026-12-25). Bundled in `metaobjects-screens` (`spec/metamodel/screens.json`),
included in the default provider set of all six ports (TypeScript, C#, Java, Kotlin, Python and
Rust) under metamodel `1.4` (`metamodelVersion` stays `"1.4"`, already claimed on `main`).
This record covers the vocabulary (`group.views` with `@views`, and `validator.*` admitted under
`view.*`), the load checks, the two authoring advisories, the default-resolution helper
`groupViews(object, name)`, the names kept free for applications, and server `create`/`update`
route enforcement across all six ports. Generated forms, grids, records, docs output and further
entry kinds land in follow-up changes.

## Context

An object needs to say which views of its fields a list, a record, a form or a picker shows, and
in what order — without repeating the full field list across `list`, `view`, `create`, `update`
and `choice`, and without losing the ability to attach validators to a specific view.

An earlier draft modeled a group as a container of field entries keyed by field name, with the
surface picking how each field was drawn. That design was rejected because it cannot express a real
grid pattern: showing **the same field twice in one group under different views** (for example, `id`
once as plain text and once as a link `id.link` that opens the record). Keying entries by field
name also left a view without its own identity inside a group, which blocked attaching
view-specific validators.

## Decision

### 1. Vocabulary (`metaobjects-screens`)

One new type and two extensions are registered by the bundled provider **`metaobjects-screens`**
from [`spec/metamodel/screens.json`](../metamodel/screens.json), composed into the default bundle
of all six ports:

| Word | Default short form | Parent | Own attributes | Why it cannot be derived |
|---|---|---|---|---|
| `group.views` | `group` | any `object.*` (entity, value, projection, report) | `@views` (`string[]`, optional; `@title` and `@description` come from `metaobjects-documentation`) | Which views a screen shows, in what order, and whether a field appears twice under two views is an authoring choice; existing metadata cannot derive it. |
| `validator.*` under `view.*` | existing `validator.*` | any `view.*` | none (existing validator attributes) | A check that holds only when a field is entered through a specific view cannot be inferred from the field's always-on validators. |

There is no `member.*` type. Each item in `@views` is an entry string whose resolution on the
owning object says what it draws:

- **`field`** — a field of the object (own or inherited), drawn with its first declared `view.*`
  child, or with no explicit view (meaning derived from the field's type).
- **`field.view`** — that named `view.*` child declared (or inherited) on that field.

Further entry kinds (`relationship`, `relationship.group`, nested `group` sections, actions, and
places) are added in follow-up builds. Until then, any entry other than `field` or `field.view`
is refused as `ERR_GROUP_VIEW_UNRESOLVED`, so adding new kinds only relaxes the check.

**View validators on the server:** Generated `create` and `update` types and routes in all six
ports enforce the field's own validators together with the validators attached to the views
resolved by the reserved `create` and `update` groups (first entry wins when a field appears
twice in a group). A validator attached to a view referenced only by another group (such as a
custom `review` group) is a **form check only** and does not run on the server. Generated forms,
lists and docs land in follow-up builds.

`metaobjects-screens` is bundled rather than an independent pack under `packs/` because core form,
grid, record and route generators read groups, and core never depends on an independent pack
(ADR-0069).

### 2. Inheritance is the loader's own `extends`

No group-specific inheritance rule exists:

- An object inherits its base object's `group.views` children through the ordinary resolving
  accessors (ADR-0039). Views declared on an abstract base object's fields (such as `Tracked.id`
  carrying `view.text plain` and `view.hotlink link`) or on a base field extended via `extends`
  are inherited identically and can be named as `id` and `id.link` on any subclass.
- A `group.views` with the same name on a child object replaces the inherited group.
- A `group.views` may `extends` another `group.views` by dotted name (`Base.list`, `Order.create`).
  Its `@views` attribute is **inherited whole or replaced whole** — there is no merge of entries.
- Unknown attributes on `group.views` (such as `@add` or `@omit`) are refused by the loader's
  strict attribute check (`ERR_UNKNOWN_ATTR`).

### 3. Reserved names and defaults (`groupViews(object, name)`)

Five group names are reserved with standard defaults (any other name is a section or an
application-defined group, loaded and checked identically):

| Name | Meaning | Default when no effective `group.views` with that name exists |
|---|---|---|
| `list` | Columns of a list or grid | `layout.dataGrid @columns` when written (preferring a grid named `list`, else the first grid with non-empty `@columns`), else every effective field of the object, in order. A written `list` group wins over `layout.dataGrid @columns`. |
| `view` | Entries of a record view | Every effective field of the object, in order. |
| `create` | Entries a create form collects | Every effective field of the object settable on create (excludes `@formExclude: true`, credentials, `@mutability: "readOnly"`, non-empty `@autoSet`, derived fields with `origin.*`, generated primary keys, and DB auto-defaults `CURRENT_TIMESTAMP` / `NOW` / `NOW()`). |
| `update` | Entries an edit form collects | Same as `create`, plus excludes `@mutability: "writeOnce"` (write-once fields are open on create only). |
| `choice` | Summary used when picking or referencing a record | The first required non-credential scalar `field.string`, else the first non-credential scalar `field.string`, else the primary key field(s) (`identity.primary @fields`). |

Every port exposes a resolving helper (`groupViews(object, name)` in TypeScript,
`MetaGroups.GroupViews` in C#, `MetaGroups.groupViews` in Java, `groupViews` in Kotlin,
`group_views` in Python and Rust) returning ordered `GroupViewEntry` records with `(text, field, view)`,
where a bare `field` entry resolves `view` to the field's first effective `view.*` child or
`undefined`/`null`/`None` (meaning derived from the field's type). TypeScript also exposes
`groups()` and `group(name)` on `MetaObject`, and `validators()` / `ownValidators()` on `MetaView`.

### 4. Load checks and `meta verify` advisories

One validation pass runs in every port after `extends` is resolved, on effective nodes read
through the resolving accessors, with the same error code, source location and message text:

1. **`ERR_GROUP_VIEW_UNRESOLVED`** — an entry in effective `@views` does not resolve to an
   effective `field` or `field.view` of the owning object (also catches cross-object group
   `extends` when the owning object lacks a field or view, and an inherited group whose field or
   view was dropped by an override). The message names what can be written (`field` or
   `<field>.<view>`).
2. **`ERR_GROUP_VIEW_AMBIGUOUS`** — an entry in effective `@views` matches more than one target
   on the owning object. Registered and implemented in all six ports now; with only `field` and
   `field.view` entries in this build it is unreachable (a field's name is unique on an object and
   a view's name is unique on a field), so its shared error fixture lands in the follow-up build
   that adds relationship, nested-group and action entries.
3. **`ERR_GROUP_EXTENDS_NOT_GROUP`** — a `group.views` has an `extends` target that resolves to
   a node whose type is not `group` (for example, an `object.entity` or a `field.*`).
4. **`ERR_GROUP_EXTENDS_CYCLE`** — a `group.views` participates in an `extends` cycle (reported
   once per cycle on its starting group).

(`ERR_GROUP_NESTING_CYCLE` lands with nested group entries in the follow-up build.)

Two non-failing advisories run in TypeScript's `meta verify` (rule `groups`, severity `warn`):

- **`WARN_GROUP_REPLACES_BASE`** — an object declares a `group.views` with the same name as an
  inherited `group.views` on its supertype without extending that base group.
- **`WARN_GROUP_EMPTY`** — a declared `group.views` has no effective views and no other group in
  the model extends it.

### 5. Names kept free for applications

Core permanently leaves `group.fields`, `action.*`, `page.*` and `widget.*` free. A downstream
project already registers `group.fields` and `action.*` in its own custom provider; keeping core
on `group.views` and off those names lets a downstream project compose its own provider beside
`metaobjects-screens` with zero conflicts (gated by the `group-beside-app-own-words` conformance
fixture).

## Consequences

- Models that declare no groups load and serialize byte-identically to 1.3.6 (`no-groups-unchanged`
  conformance fixture).
- Because `group` has default subtype `views`, YAML authors write
  `- group: { name: list, views: [id, id.link, orderNumber] }`, and can attach validators directly
  under any `view.*` child of a field.
- All six ports share one provider definition (`spec/metamodel/screens.json`), one registry
  manifest (`fixtures/registry-conformance/expected-registry.json`), and shared conformance and
  YAML fixtures covering one field twice (`id`, `id.link`), a view inherited from an abstract base,
  a validator under a view, inherited and replaced groups, error codes, coexistence with custom
  providers, and backwards compatibility.
