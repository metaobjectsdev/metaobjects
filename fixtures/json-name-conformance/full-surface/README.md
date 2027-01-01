# `@jsonName` Full-Surface Cross-Language Conformance Suite

Shared test cases covering every wire and boundary surface affected by `@jsonName` (ADR-0079):

- **Read & Write**: renamed primary key (`record_id`), hyphenated (`content-type`, `status-code`), `@`-prefixed (`@type`, `@kind`), `$`-prefixed (`$tag`), `@autoSet` (`created_at`/`updated_at`), `@default` (`status-code`), decimal (`unit_price`), swapped pair (`code` -> `legacy_code` int, `statusLabel` -> `code` string), `@secret` redaction with renamed field (`class` -> `secret_key` redacted while `publicClass` -> `class` preserved).
- **Nested**: single JSONB VO (`api_envelope`), array VO (`line_items`), map VO (`meta_labels`), and separate `@storage: flattened` model (`meta.json-name-flattened.json`) pinning `<field><Member>` + generator warning in TypeScript and nested JSON in Python/C#/Java/Kotlin.
- **List, Filter, Sort, Pagination, CSV**: JSON-name filters/sorts, swapped-field filter/sort without model-name fallback, `@sortableDefaultOrder`, renamed-PK keyset pagination (`withNext=1` / `after`), non-null marker check, and CSV export headers + populated cells.
- **TPH**: renamed discriminator (`@kind`), subtype create/patch stripping spoofed `@kind`, sibling unmapped column preservation (`Tunnel.span` survives when `Bridge.span` -> `bridge_span`).
- **Tenancy & Views** (`meta.json-name-views.json`): a tenant-scoped reference with a renamed field, a write-through entity and a projection whose view rows answer by JSON name.
- **View Groups, Keyed Operations, Lifecycle & Prompts**: explicit `create`/`update` view groups + view validators, keyed `operation.command` borrowing renamed PK, lifecycle `@condition` referencing renamed field, Mustache template keeping model names (`{{contentType}}`), JSON prompt reply using `@jsonName`, and XML prompt reply keeping model names.
- **Error Text / Paths**: validation `issues[].path` using JSON names for required, scalar, view-group, nested single/array/map, and `@provided` VO errors.
