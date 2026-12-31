# Files pack (`@metaobjectsdev/pack-files`)

Independent pack ([ADR-0069](../../spec/decisions/ADR-0069-independent-packs.md)) for describing
how modeled objects serialize to and from local/record files (JSON, JSON Lines, flat
`key=value` settings files, and flat Markdown lists) and generating zero-dependency TypeScript codecs.

- **Provider id:** `metaobjects-files` (`filesProvider` / `provider`)
- **Stability:** `preview` (`0.1.0`)
- **Core range:** `>=1.4.0 <2.0.0` (metamodel `>=1.3 <2`, zero core metamodel changes)

## Install

`npm install --save-dev @metaobjectsdev/cli @metaobjectsdev/pack-files`. Generating needs Node.js. The code it
writes is TypeScript and imports nothing.

## Vocabulary

This pack adds **three optional attributes** to core `field.*` subtypes (no new top-level types):

| Attribute | On | Allowed values | Default | Purpose |
|---|---|---|---|---|
| `@fileKey` | `field.*` | any string | `keys` option (default `literal` `field.name`) | Serialized key name in files (JSON, JSONL, `key=value`), overriding logical `field.name` and any key-casing rule. |
| `@fileFormat` | `field.timestamp` | `iso8601`, `unixSeconds`, `unixMillis` | `iso8601` | Encodes/decodes timestamps as ISO-8601 UTC `Z`, integer Unix seconds, or integer Unix milliseconds. |
| `@fileFormat` | `field.date` | `isoDate`, `basicDate` | `isoDate` | Encodes/decodes calendar dates as `YYYY-MM-DD` or `YYYYMMDD`. |
| `@fileFormat` | `field.boolean` | `trueFalse`, `onOff`, `yesNo`, `oneZero` | `trueFalse` | Encodes/decodes booleans as `true`/`false`, `on`/`off`, `yes`/`no`, or `1`/`0`. |
| `@fileFormat` | `field.string` | `auto`, `quoted`, `singleQuoted`, `raw` | `auto` | Controls flat `key=value` quoting (`auto` quotes only when needed; `raw` neither adds nor strips quotes). No-op in JSON/JSONL. |
| `@fileListFormat` | `field.*` (`isArray: true`) | `comma`, `space`, `colon`, `json` | `comma` in `key=value`, native array in JSON | Delimiter/encoding for scalar array fields in flat text files (and delimited strings in JSON when explicitly set). Refused by `recordCodecFile()` on non-array fields. |

Putting a `@fileFormat` value on a field subtype that does not accept it (such as `unixSeconds` on
a `field.boolean`) is refused at load time with `ERR_BAD_ATTR_VALUE`.

## Wiring

```ts
// metaobjects.config.ts
import { defineConfig } from "@metaobjectsdev/cli";
import { effectivePackage } from "@metaobjectsdev/codegen-ts";
import { jsonSchemaFile } from "@metaobjectsdev/codegen-ts/generators";
import { filesProvider, recordCodecFile } from "@metaobjectsdev/pack-files";

export default defineConfig({
  outDir: "src/generated",
  outputLayout: "package",
  providers: [filesProvider],
  generators: [
    recordCodecFile({
      filter: (obj) => effectivePackage(obj) === "acme::fleet",
      keys: "literal", // "literal" (default) | "snake_case" | "kebab-case" | "upper_snake" | "pascal"
    }),
    jsonSchemaFile({ filter: (obj) => effectivePackage(obj) === "acme::fleet" }),
  ],
});
```

## What `recordCodecFile()` writes

- `<outDir>/_codec.ts` — shared pure TypeScript helpers (`CodecIssue`, `DecodeResult`,
  `decodeLines` with the `duplicateKeys` repeated-key policy, `readAppendOnly` for byte-positioned
  append-only reads, `parseMarkdownList` / `formatMarkdownList` for flat `- ` lists,
  `parseKeyValueLines`, scalar/format/list checks, `key=value` helpers). Imports nothing.
- `<Name>.codec.ts` — per selected object (plus any referenced `field.object` / `field.map` targets
  and concrete TPH subtypes), importing only `_codec.ts` and sibling `<Target>.codec.ts` modules
  (no `zod`, no `@metaobjectsdev/*` runtime):
  - `decode<Name>(raw: unknown)` — tolerant of unknown members (dropped), reports field paths
    using the resolved wire key, checks `@required`,
    `@default`, enum values, validators, and formats; on a TPH base dispatches on the discriminator
    and returns `code: "unknown_variant"` for unrecognized variants.
  - `encode<Name>(value)` — returns a plain JSON-ready object with only declared fields in model
    order, honoring `@fileKey` / `@fileFormat` / `@fileListFormat`, with top-level optional fields
    written as `null`.
  - `rewrite<Name>(raw, changes?)` — a lossless rewrite of a raw record: validates it, applies
    `changes` (keyed by logical field name), keeps unknown members with their values, and adds no
    declared member the source does not carry (no null fill-in for absent optional fields, no
    materialized `@default` values). Emitted for concrete objects; for a TPH base, narrow with the
    emitted guards and rewrite the concrete subtype.
  - `parse<Name>KeyValue(text)` / `format<Name>KeyValue(value)` — emitted for objects whose fields
    are all scalars or scalar arrays.

## Recipes and naming guidance

- [Read and write record files](../../docs/recipes/read-and-write-record-files.md) — Node built-ins
  for read, tail, append, atomic rewrite, locking, `key=value`, and Bash/`jq` validation against
  `jsonSchemaFile()`.
- [Target-specific naming](../../docs/features/target-naming.md) — how `@fileKey` composes with
  `@column`, `@envName`, and future wire/XML/messaging overrides.

## Development checks

In order, these:

1. regenerate `fixtures/expected-vocabulary.json`;
2. check that it is current and that the pack leaves core alone;
3. run the pack's load conformance fixtures;
4. check that `pack.json` agrees with `package.json`;
5. check that core never depends on packs;
6. install and test against the lowest published core (1.3.0).

```bash
bun scripts/pack-vocabulary.ts files --write
bun scripts/pack-vocabulary.ts files
bun scripts/pack-conformance.ts files
bun scripts/check-pack-manifests.ts
bun scripts/check-pack-boundary.ts
bun scripts/pack-core-floor-test.mjs files
```
