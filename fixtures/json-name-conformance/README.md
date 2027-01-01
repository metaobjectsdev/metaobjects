# `@jsonName` Conformance Corpus

Cross-language conformance corpus for the optional `@jsonName` attribute on `field.*` (ADR-0079).

## What this corpus tests

1. **Foreign JSON keys**: `contentType` (`@jsonName: "content-type"`) and `atType` (`@jsonName: "@type"`) — names a model or language cannot declare directly as field identifiers — round-trip JSON as `"content-type"` and `"@type"` while database columns stay derived from the model field names (`content_type`, `at_type`).
2. **Renamed JSON keys & inheritance**: `createdAt` (`@jsonName: "created_at"`) declared on an abstract base (`StampedBase`) and inherited by `ApiRecord` via `extends`, plus explicit `@column` independence (`statusCode` with `@jsonName: "status-code"` and `@column: "http_status"`).
3. **Resolved post-escape clashes**: pairs that previously collided after language-specific escaping (`class` + `class_`, `from` + `from_`, `self` + `self_`, `default` + `defaultValue`, `apiRecord` + `apiRecord_`) are now held together in the same object by renaming one field in the model and setting `@jsonName` on it.
4. **Load-time collision rejection**: `collisions/duplicate-json-name.json` declares two fields whose effective JSON names collide (one via `@jsonName`, one via field name) and must fail load with `ERR_JSON_NAME_COLLISION` naming both fields.

Every port's conformance test loads `model/meta.json-name.json`, generates, compiles/lints, **reads and writes** `payload.json` verifying exact wire keys and values, verifies database column names match `expectedColumns`, verifies filter/sort allowlists use the JSON names, and verifies `collisions/duplicate-json-name.json` fails load with `ERR_JSON_NAME_COLLISION`.

## The doors (`doors/`)

[`doors/`](doors/README.md) sends swapped names through every place where a value enters or leaves:
bodies, replies, query words, error paths, and files and texts. Every language runs the same cases, and
every generator names its case.

## Full-surface suite (`full-surface/`)

`full-surface/` adds a cross-language full-surface model (`model/meta.json-name-full.json`), flattened-storage model (`model/meta.json-name-flattened.json`), prompt templates (`prompts/`), and shared test cases (`cases.json`) exercising read, write, nested VOs, list/filter/sort/keyset pagination, CSV export, TPH discriminator & sibling columns, view groups, keyed operations, lifecycles, template/prompt payload & reply separation, and validation error paths.
