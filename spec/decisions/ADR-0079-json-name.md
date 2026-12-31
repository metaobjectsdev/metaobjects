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

### 3. Generator, validator, client, and OpenAPI behaviour

- Every port emits wire JSON serialization and deserialization using the field's effective JSON
  name (`[JsonPropertyName]` in C#, `@JsonProperty` in Java, `@get:JsonProperty` /
  `@param:JsonProperty` in Kotlin, `Field(alias=...)` + `ConfigDict(populate_by_name=True,
  serialize_by_alias=True)` in Python, `#[serde(rename = "...")]` in Rust, and wire-keyed schemas /
  `columnMap` wire mapping in TypeScript).
- One key means one field. Where a field's Python attribute name is another field's JSON name, that
  model does not turn `populate_by_name` on: each other aliased member lists its two accepted keys in
  `validation_alias=AliasChoices(...)`, so keyword construction by attribute name still works for
  them, and the shadowed member is built under its own JSON name.
- Models without `@jsonName` produce byte-identical generated output in every port.
- Post-escape member collision errors across all six ports direct the author to rename one field in
  the model and set `@jsonName` on it to keep its JSON wire name.
- OpenAPI 3.1, JSON Schema 2020-12, validators, REST filter/sort allowlists, and error issue paths
  use the effective JSON name so every HTTP surface speaks one wire vocabulary.
- CSV export headers and row cells use the effective JSON name (a file leaves the system through the
  same door as JSON); XML export tags, template/prompt payload slots, database names, and code
  identifiers keep the model name.
- When `@jsonName` is declared on a member of a `@storage: flattened` value object, ports that emit
  flat entity keys (TypeScript) keep `<field><Member>` and emit one clear warning naming the field
  (no mapping and no refusal, since the same value object may also be used nested elsewhere); ports
  that keep flattened value objects nested on the JSON wire apply `@jsonName` on the nested member.

## Consequences

- Models can represent outside APIs with hyphenated, `@`-prefixed, snake-cased, or colliding JSON
  keys without sacrificing idiomatic logical field names or changing database columns.
- Because `@jsonName` is optional on `field.base`, all existing models remain valid and generate
  byte-identical output.
- XML naming (`@xmlName`) and any other per-target names remain out of scope of this decision.
