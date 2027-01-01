# ADR-0079: Per-field JSON property name (`@jsonName`)

## Status

**Accepted** (2026-12-31). Registered on `field.base` in `metaobjects-core-types`
(`spec/metamodel/field.json`) across all six ports under metamodel `1.5` (unreleased on `main`).

## Context

A MetaObjects field has one logical name (for example `contentType`, `atType`, `createdAt`) used
for application identifiers, database column derivation, and references inside the model.

Real external APIs and wire contracts routinely expose JSON property names that a logical field
name either cannot carry or cannot hold alongside another field:

1. **Characters outside identifier syntax**: hyphenated HTTP headers (`content-type`), JSON-LD keys
   (`@type`, `@id`), or names containing dots or `$`.
2. **Post-escape identifier collisions**: a target language escapes a reserved word or illegal
   member name (for example `class` → `class_`, `from` → `from_`, `_links` → `links_`,
   `Item.item` → `Item_`, `self` → `self_`). When an outside API carries both `class` and `class_`
   on one object, both collide on the same generated member unless one field is given a distinct
   logical name and its original wire key is declared explicitly.
3. **Wire casing differing from logical naming**: e.g. `createdAt` in application code serialized
   as `created_at` on the JSON wire while keeping `createdAt` as the logical field name and
   `created_at` (or `@column`) as the database column.

Per [ADR-0062](ADR-0062-provider-attribute-ownership.md) and `docs/features/target-naming.md`,
each target owns its own optional per-field naming attribute (`@column` for relational databases,
`@fileKey` for record files, `@envName` for environment variables). The Java `metadata` module
already read an attribute named `jsonName` in `JsonIOUtil.getJsonName(MetaField)` for Gson I/O.

## Decision

### 1. Attribute name and ownership

Add optional string attribute `@jsonName` to `field.base` in `metaobjects-core-types`, inherited by
every concrete `field.*` subtype and resolved through `extends` (ADR-0039).

- **Name**: `@jsonName` (replacing the previously reserved `@jsonKey` placeholder in
  `docs/features/target-naming.md`, matching the existing `JsonIOConstants.ATTR_JSONNAME` in Java
  so there is one word rather than two).
- **Default**: when omitted, the field's JSON name is its logical `field.name`.
- **Database independence**: `@jsonName` never changes the physical database column (`@column` and
  `naming.columns` continue to derive from `field.name`).
- **Precedence with `@fileKey`**: `@jsonName` governs HTTP/JSON wire serialization, validators,
  OpenAPI/JSON Schema, clients, and JSON prompt replies; `@fileKey` (from `packs/files`) governs
  local record files (`json`, `jsonLines`, `keyValue`). When both are set on the same field,
  `@fileKey` wins for record files and `@jsonName` wins for HTTP/JSON wire.

### 2. Load validation (identical in every port)

| Check | Code |
|---|---|
| `@jsonName` must be a non-empty, non-blank string when present. | `ERR_BAD_ATTR_VALUE` |
| Two effective fields of one object (declared or inherited via `extends`) resolve to the same effective JSON name — whether both declare `@jsonName` or one declares `@jsonName` matching another field's logical name. The error names both fields and the colliding JSON name. | `ERR_JSON_NAME_COLLISION` |

### 3. Names are converted in one place, at the border

Inside generated code and its runtime there are only model names. In JSON there are only JSON names.
Each language has one names table and one converter, and every value that crosses the border goes
through it. No other place chooses between the two names.

**The names table** is written per concrete type, never per table: the model name and the JSON name of
each field, and for a nested value the table of its type. A type with subtypes has its discriminator
field and one table per subtype. Two subtypes are never joined by name, because one JSON name may mean
different fields in them. A model without `@jsonName` writes no table.

**A value crosses at one of five doors:**

| Door | Direction | What happens |
|---|---|---|
| Body | in | JSON names become model names, in nested values and maps too. A key that is no field's JSON name is unknown, also when it is a model name. |
| Reply | out | Model names become JSON names, each row by its own subtype. Secrets are taken out here, by model name, for that subtype only. |
| Query word | in | `filter`, `sort`, nested `or` and `and`, and paging markers. A repository receives the model name. |
| Error path | out | Every `issues[].path`, one step at a time. A JSON name that contains a dot is one step. |
| File or text | both | A CSV header goes out in JSON names, and the JSON reply of a language model comes in. XML tags and the words of a template are model names and are not converted. |

Contract types, OpenAPI, JSON Schema and the generated API client describe the outside, so they hold
JSON names. The generated API pages show both names.

**Subtypes.** A subtype's route drops a key that only a sibling subtype has, and refuses a key that no
type of the hierarchy has. On the route of the whole table a query word is allowed only if it means the
same field in every subtype that has it. Otherwise the answer is 400 and names the subtype's route.

**Stored documents keep JSON names.** A JSON column and a row of an audit table hold the JSON names, and
the step to the database uses the same converter. Setting, changing or removing `@jsonName` on a field of
a value that is stored as a document therefore needs a change of the stored data. Database columns never
move with it.

**Flattened storage.** When `@jsonName` is declared on a member of a `@storage: flattened` value object,
a port that emits flat entity keys (TypeScript) keeps `<field><Member>` and prints one warning that names
the field. It does not refuse, since the same value object may be nested elsewhere. Ports that keep
the value nested in JSON use the member's `@jsonName`.

**Models without `@jsonName`** generate the output they generated before, byte for byte, except for the
three Rust corrections below.

**Escaped names.** An error about two members that collide after escaping advises the author to rename
one field in the model and to keep its JSON name with `@jsonName`.

### 4. The one place in each language

| Language | Converter |
|---|---|
| TypeScript, server | `fromJson` and `toJson` in `@metaobjectsdev/metadata/json-names`, over the `<Type>JsonNames` table of the generated module. A reply function takes a `WireBody`, which only the converter makes, so a reply that was not converted does not compile. Schemas, tables, query functions, services and rows use model names. |
| TypeScript, browser | `jsonFetcher` in `@metaobjectsdev/runtime-web` wraps the application's fetcher and converts body, reply and error paths. The one query builder converts the words. A generated UI file declares the tables it needs itself. |
| Python | `metaobjects.codegen.runtime.wire_names`. Pydantic aliases stay on the models, and the door chooses the direction: aliases on the way in, attribute names from the repository. This needs Pydantic 2.11. |
| C# | `[JsonPropertyName]` on the class of each subtype. The conversion happens when ASP.NET writes the result, so there is no type that marks a converted value. ASP.NET reads names without regard to capitals, so the C# generator refuses two JSON names of one object that differ only in capitals. The loader accepts them, because this is a limit of one language. |
| Java, Kotlin | The serializer attributes on the type of one subtype. The type of the whole table has no JSON attributes and never meets the serializer: a create goes from the subtype's type to it by model name, and a reply goes back the same way. In Kotlin this step is a small generated object beside the type. The shared parser changes the query words, so `FilterPredicate.field` is a model name. |
| Rust | `#[serde(rename = "…")]` and one plan per type. The store and the query specs of this port work with JSON names inside generated code. A hand-written policy and event hook are handed rows, inputs and the lifecycle field under model names, by one conversion over name tables taken from that plan (emitted into the service module; there is no separate `model_names.rs` file). |

Rust already converted in one place, but the shared cases corrected four answers. The first needs a
`@jsonName`; the other three change for every model. A JSON name with a dot is one step of an error path.
A required member that is missing in a nested value is named by its whole path. The rules of a value inside
a `field.map` are checked. A subtype's route drops a key that only a sibling subtype has, where it
answered 400 before. What Rust still does not serve is in
[What differs by language](../../docs/features/language-differences.md#field-json-name).

**Copied generators.** The converter lives in a package that generated code already imports, or in a file
written next to it (Kotlin), so a copied generator gets later fixes of it. A TypeScript generator
copied before this decision must be copied again before its model uses `@jsonName`.

### 5. One case file, and a door without a case fails

[`fixtures/json-name-conformance/doors/`](../../fixtures/json-name-conformance/doors/README.md) holds one
model in which every JSON name is the model name of another field, so a name that is not converted gives a
wrong value. Every language sends the same values through every door and compares what the repository received
with what the client got.

`fixtures/generator-registry-conformance/registry.json` names the case of every generator in
`jsonDoor`, or says why it needs none. A generator without an entry fails the check, and the test run of each
language also fails on a generated route that no case called.

### Rejected: repair each place that chooses a name

The first version let every generator choose the name where it needed one. Faults were found and repaired
three times, and a reading of every such place still found 24. Swapped names pass silently wherever one
place is missed, so the choice was taken away from the generators.

## Consequences

- Models can represent outside APIs with hyphenated, `@`-prefixed, snake-cased, or colliding JSON
  keys without sacrificing idiomatic logical field names or changing database columns.
- Because `@jsonName` is optional on `field.base`, all existing models remain valid.
- Hand-written code behind a generated route (a repository, a service body, a hook, a policy) sees model names only. In Rust the `meta_store::Query` a body of a list query is handed is for the store, and names fields as the JSON does.
- A new generator, or a new route of an old one, needs a case before the checks pass.
- XML naming (`@xmlName`) and any other per-target names remain out of scope of this decision.
