# Target-specific naming: database, files, wire, and queues

A MetaObjects model declares **one logical field name** in idiomatic `camelCase`
(for example `occurredAt`, `workerWaitSecs`, `decisionKey`). That logical name is what
your application code, generated types, validators, and docs use.

External systems rarely agree on spelling. The same object can be stored in a PostgreSQL
table (`occurred_at`), read from a Bash-written JSONL log (`ts`), edited in a `key=value`
config file (`worker_wait_secs`), served over HTTP JSON (`occurredAt`), or published to a
Kafka topic (`event_ts`).

This page explains how MetaObjects keeps **one logical model** while letting each target
use its own physical or serialized name — and when to use a separate object instead.

## The rule: one logical field, one override per target

MetaObjects never uses a single generic `@externalName` or `@map` attribute, because one
field often crosses more than one boundary at the same time. Instead, **each storage or
serialization target owns its own optional attribute on `field.*`**, contributed by that
target's provider ([ADR-0007](../../spec/decisions/ADR-0007-source-v2-paradigm-subtypes-multisource.md),
[ADR-0018](../../spec/decisions/ADR-0018-per-kind-physical-name-attrs.md),
[ADR-0062](../../spec/decisions/ADR-0062-provider-attribute-ownership.md)):

| Target | Per-field override | Default rule when absent | Provider |
|---|---|---|---|
| Relational database (`source.rdb`) | `@column` | `naming.columns` in `.metaobjects/config.json` (default `snake_case`) | `metaobjects-db` (core) |
| Local / record files (`json`, `jsonLines`, `keyValue`) | `@fileKey` | Per-file/generator `keys` rule (default `literal`) | `metaobjects-files` ([`packs/files`](../../packs/files/README.md)) |
| Environment variables (`object.settings`) | `@envName` | `<GROUP>_<FIELD>` in `UPPER_SNAKE_CASE` | `metaobjects-config` ([`packs/config`](../../packs/config/README.md)) |
| HTTP / JSON wire | `@jsonName` | `literal` (`field.name`) | `metaobjects-core-types` (core, [ADR-0079](../../spec/decisions/ADR-0079-json-name.md)) |
| XML | *(verbatim `field.name` today; `@xmlName` reserved beside `@xmlText`)* | `literal` (`field.name`) | core / XML serializer |
| Kafka / Eventing payloads | *(verbatim `field.name` today; `@messageField` reserved — never `@key`, which is the partition key)* | `literal` (`field.name`) | eventing |

### One entity crossing two boundaries

Because each target owns a distinct attribute name, they compose on the same field without
conflict:

<!-- meta-example: external-provider -->
```json
{
  "object.entity": {
    "name": "LedgerEvent",
    "children": [
      { "source.rdb": { "@table": "ledger_events" } },
      { "field.string":    { "name": "key",        "@column": "event_key",   "@fileKey": "key",  "@required": true } },
      { "field.timestamp": { "name": "occurredAt", "@column": "occurred_at", "@fileKey": "ts",   "@fileFormat": "unixMillis", "@required": true } },
      { "field.boolean":   { "name": "resolved",   "@column": "is_resolved", "@fileKey": "done", "@fileFormat": "oneZero", "@default": false } },
      { "identity.primary": { "name": "pk", "@fields": ["key"] } }
    ]
  }
}
```

- **TypeScript / Java / C# / Python code** always reads `event.occurredAt` and `event.resolved`.
- **SQL / Drizzle / `meta migrate`** uses columns `event_key`, `occurred_at`, `is_resolved`.
- **File codec (`events.jsonl`)** reads and writes JSON keys `key`, `ts` (Unix millis), `done` (`1`/`0`).
- **REST API** serves `key`, `occurredAt`, `resolved` using the REST wire contract — or, if a field sets `@jsonName`, uses that JSON name for reading and writing REST JSON, OpenAPI schemas, filters, sorts, and validation paths without changing database columns (`@column`) or record files (`@fileKey`). Hand-written code behind a route (a repository, a service body, a filter predicate) always sees the field name: the two are exchanged in one place, at the border ([ADR-0079](../../spec/decisions/ADR-0079-json-name.md)).

### When both `@jsonName` and `@fileKey` are set

Each target owns its own override independently:

- **REST API / HTTP JSON / CSV export / JSON prompt replies / OpenAPI** reads `@jsonName` (falling back to `field.name`) and ignores `@fileKey`.
- **Record files (`json`, `jsonLines`, `keyValue` from `packs/files`)** read `@fileKey` first — **`@fileKey` always wins for files** — and keep their per-file `keys` rule and `field.name` default unchanged. Setting `@jsonName` on a field never changes the key written to or read from a JSON or JSONL record file.
- **Templates/prompt payload slots, XML tags, database columns, and code identifiers** keep the model name (or `@column`) and are unaffected by `@jsonName`.
- **Stored documents** (a `field.object` in a JSON column, a row of the audit table) hold the JSON names. Setting or changing `@jsonName` on a field of such a value therefore needs a change of the data already stored.
- **Subtypes** may give one JSON name to different fields. On the route of the whole table a filter or sort on that name answers 400 and names the subtype's route.
- **Flattened value objects (`@storage: flattened`)**: when a member of a flattened value object carries `@jsonName`, flat wire surfaces (TypeScript) keep `<field><Member>` and emit one clear warning naming the field (no mapping, no refusal, because the same value object may also be used nested elsewhere); nested JSON surfaces apply `@jsonName` on the nested member as usual.

## Precedence (always metadata-first)

For every target, resolution follows the same order:

1. **Per-field attribute** (`@column`, `@jsonName`, `@fileKey`, `@envName`, …) — **always wins, verbatim**, including when inherited via `extends`. For record files, `@fileKey` wins over `@jsonName`; for REST/HTTP JSON wire, `@jsonName` wins and `@fileKey` is not consulted.
2. **Per-file / per-generator key rule** (for files: e.g. `keys: "snake_case"` when an entire config file uses `snake_case` and only odd fields need `@fileKey`).
3. **Project-level `naming` block in `.metaobjects/config.json`** ([ADR-0058](../../spec/decisions/ADR-0058-one-physical-naming-setting.md)) — governs database `columns`, `tables`, and `collections` across every port.
4. **Target default** (`snake_case` for SQL columns; `literal` for files, JSON wire, XML, and messages; `<GROUP>_<FIELD>` for env vars).

## File value formats (`@fileFormat` and `@fileListFormat`)

File formats are likewise owned by `metaobjects-files` (`packs/files`) as optional attributes on `field.*`. When omitted, the generated file codec uses the canonical wire form (ISO-8601 UTC `Z` for `field.timestamp`, `YYYY-MM-DD` for `field.date`, `true`/`false` for `field.boolean`, native JSON arrays in JSON/JSONL, comma-separated lists in `key=value`, auto-quoted strings in `key=value`). You only annotate the exceptions:

- **`@fileFormat`** — per-subtype closed enum enforced by the loader:
  - `field.timestamp`: `iso8601` (default) | `unixSeconds` | `unixMillis`
  - `field.date`: `isoDate` (default) | `basicDate` (`YYYYMMDD`)
  - `field.boolean`: `trueFalse` (default) | `onOff` | `yesNo` | `oneZero`
  - `field.string`: `auto` (default) | `quoted` | `singleQuoted` | `raw` (flat `key=value` quoting; no-op in JSON/JSONL)
- **`@fileListFormat`** — how an `isArray: true` scalar field is joined/split (`comma` | `space` | `colon` | `json`). Composes with `@fileFormat` on array elements, and is refused by `recordCodecFile()` on non-array fields or object arrays.

See [`recipes/read-and-write-record-files.md`](../recipes/read-and-write-record-files.md) for a full worked example of generating codecs and reading, tailing, appending, and atomically rewriting files with Node built-ins.

## When to use `@fileKey` vs a rule vs a separate object

Pick the lightest mechanism that matches how far the external format differs from your
domain model:

| Situation | Use | Example |
|---|---|---|
| Whole file uses one casing (`snake_case`, `UPPER_SNAKE`) | **Key rule** (`keys: "snake_case"`) — zero per-field annotations | `workerWaitSecs` ↔ `worker_wait_secs` |
| A few fields have legacy or terse external names | **Per-field `@jsonName`** (REST/JSON wire), **`@fileKey`** (record files), or **`@column`** (database) | `contentType` ↔ `content-type`, `occurredAt` ↔ `ts`, `decisionKey` ↔ `key` |
| A field has a different scalar syntax in a file | **Per-field `@fileFormat`** (and `@fileListFormat` for arrays) | `workers: boolean` ↔ `on`/`off`, `occurredAt: timestamp` ↔ Unix seconds |
| The **structure** differs (nested vs flat, split/merged fields, computed fields, or a public contract that must decouple from internal fields) | **A second `object.value` or `object.projection` with `origin.passthrough`** | Mapping a raw partner webhook or legacy multi-alias inbox payload into a clean domain record |

**Rule of thumb:** Per-target name attributes (`@column`, `@jsonName`, `@fileKey`) handle **1-to-1
spelling differences** on the same logical field. When the **shape** changes — or when a
public API or event schema must evolve independently of your database table — declare a
dedicated `object.value` or `object.projection` instead of piling overrides onto one entity.
