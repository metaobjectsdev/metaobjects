# ADR-0075: Named field groups (`group.members` and `member.field`)

## Status

**Accepted** (2026-12-25). Bundled in `metaobjects-screens` (`spec/metamodel/screens.json`),
included in the default provider set of all six ports (TypeScript, C#, Java, Kotlin, Python and
Rust) under metamodel `1.4` (`metamodelVersion` stays `"1.4"`, already claimed on `main`).
This record covers the vocabulary, the four loader refusals, the two authoring advisories, the
default-resolution helper `groupMembers(object, name)`, and the reserved names for later parts.
Generator, form, grid and route consumption land in the follow-up changes.

## Context

An object needs to say which of its fields a form collects, a record shows, or a list displays,
and in what order — without repeating the full field list across `create`, `update`, `view` and
`list`, and without inventing a second inheritance mechanism that only a generator understands.

Before this record, only `layout.dataGrid @columns` could order fields for one grid, and
`@formExclude: true` could exclude a field from forms. Neither could express distinct ordered
subsets for `create`, `update`, `view`, `list` or application-defined surfaces, and neither
composed through the loader's standard `extends`.

## Decision

### 1. Vocabulary (`metaobjects-screens`)

Two types are registered by a new bundled provider **`metaobjects-screens`** from
[`spec/metamodel/screens.json`](../metamodel/screens.json), composed into the default bundle of
all six ports:

| Word | Default short form | Parent | Own attributes | Why it cannot be derived |
|---|---|---|---|---|
| `group.members` | `group` | any `object.*` (entity, value, projection, report) | none (`name`, `extends`, `abstract` and common doc attrs such as `@title` / `@description` are already universal) | Which members a surface shows, and in what order, is an authoring choice; existing metadata cannot derive distinct subsets for `create`, `update`, `view` and `list`. |
| `member.field` | `member` | `group.members` only | none (`name` is the field name) | It is one entry of that choice. Modeling each entry as a child node rather than a list attribute lets the loader's ordinary `extends` add to a group or replace one entry in place, with no `@add` / `@omit` / `@basedOn` mechanism. |

`metaobjects-screens` is bundled rather than an independent pack under `packs/` because core form,
grid and route generators read groups, and core never depends on an independent pack (ADR-0069).

### 2. Inheritance is the loader's own `extends`

No group-specific inheritance rule exists:

- A group on a base object is inherited by every object that extends the base.
- A group that writes `extends: <Object>.<group>` inherits that group's effective members; each
  new `member` appends after the inherited ones, and a `member` with the same name replaces the
  inherited member in place.
- A group on a child object with the same name as an inherited group replaces the inherited group
  unless it explicitly writes `extends: <Base>.<group>`.
- Unknown attributes on `group.members` or `member.field` (such as `@add`, `@omit` or `@basedOn`)
  are refused by the loader's existing strict attribute check (`ERR_UNKNOWN_ATTR`).

### 3. Conventional names and defaults (`groupMembers(object, name)`)

Five group names carry standard meaning (any other name is an application's own group, loaded and
checked identically):

| Name | Meaning | Default when no effective `group.members` with that name exists |
|---|---|---|
| `create` | Fields a create form collects and create routes accept | Every effective field of the object except `@formExclude: true`, credentials (`@secret: true` or `view.password`), `@mutability: "readOnly"`, non-empty `@autoSet`, derived fields (`origin.*`), generated primary keys (`identity.primary` with `@generation != "assigned"`), and DB auto-defaults (`CURRENT_TIMESTAMP`, `NOW`, `NOW()`). |
| `update` | Fields an edit form collects and PATCH/PUT routes accept | The object's `create` group (declared, inherited, or default). |
| `view` | Fields a record view displays | Every effective field of the object, in order. |
| `list` | Columns of a list or grid | `layout.dataGrid @columns` when written (preferring a grid named `list`, else the first grid with non-empty `@columns`), else every effective field of the object, in order. |
| `choice` | Reserved name for record pickers and links | Empty list when undeclared. |

Every port exposes a small resolving helper (`groupMembers(object, name)` in TypeScript,
`MetaGroups.GroupMembers` in C#, `MetaGroups.groupMembers` in Java, `groupMembers` in Kotlin,
`group_members` in Python and Rust), and TypeScript adds `groups()` and `group(name)` on
`MetaObject`. Every check and helper reads through the resolving accessors (ADR-0039).

### 4. Four load refusals and two `meta verify` advisories

One validation pass runs in every port after `extends` is resolved, on effective members, with the
same code, source location and wording:

1. **`ERR_GROUP_MEMBER_UNRESOLVED`** — an effective `member.field` of a `group.members` names no
   effective field of the owning object (for `object.report`, derived fields from the report
   shape). Because it runs on effective members, extending a group on another object whose fields
   do not all exist on the owning object is refused too.
2. **`ERR_GROUP_EXTENDS_NOT_GROUP`** — a `group.members` has an `extends` target that resolves to
   a node whose type is not `group` (for example, an `object.entity` or a `field.*`).
3. **`ERR_GROUP_EXTENDS_CYCLE`** — a `group.members` participates in an `extends` cycle (reported
   once per cycle on its starting group).
4. **`ERR_GROUP_MEMBER_FORM_EXCLUDED`** — the effective members of a group named `create` or
   `update` include a field whose effective `@formExclude` is `true` (contradicting the exclusion).
   `view`, `list` and custom groups may still include `@formExclude` fields.

Two non-failing advisories run in TypeScript's `meta verify` (rule `groups`, severity `warn`):

- **`WARN_GROUP_REPLACES_BASE`** — an object declares a `group.members` with the same name as an
  inherited `group.members` on its supertype without extending that base group.
- **`WARN_GROUP_EMPTY`** — a declared `group.members` has no effective `member.field` and no other
  group in the model extends it.

### 5. Reserved names and names kept free for applications

- **Reserved for later parts** (not registered here): `member.related`, `member.group` and
  `member.action`. Reserving them now lets later parts extend `group.members` additively without
  breaking models written on this vocabulary.
- **Kept free for applications, permanently**: `group.fields`, `action.*`, `page.*` and
  `widget.*`. A downstream project already registers `group.fields` (with an array attribute) and
  `action.*` in its own custom provider. Keeping core on `group.members` / `member.field` and off
  those names allows a downstream project to compose its own provider beside `metaobjects-screens`
  with zero conflicts and migrate when it chooses (gated by the `group-beside-app-own-words`
  conformance fixture).

## Consequences

- Models that declare no groups load and serialize byte-identically to 1.3.6 (`no-groups-unchanged`
  conformance fixture).
- Because `group` and `member` have default subtypes (`members` and `field`), YAML authors can
  write `- group: { name: create, children: [member: name, member: site] }`. A downstream project
  that registers its own `group.fields` continues writing `group.fields` explicitly so bare `group:`
  resolves unambiguously to `group.members`.
- All six ports share one provider definition (`spec/metamodel/screens.json`), one registry
  manifest (`fixtures/registry-conformance/expected-registry.json`), and shared conformance and
  YAML fixtures covering happy paths, inheritance, error codes, coexistence with custom providers,
  and backwards compatibility.
