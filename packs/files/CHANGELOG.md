# Changelog — `@metaobjectsdev/pack-files`

Independent pack changelog ([ADR-0069](../../spec/decisions/ADR-0069-independent-packs.md)).
Pack releases are tagged `pack-files-v<version>`.

## [0.1.1] (preview)

- Added `databaseKeys` option to `recordCodecFile()`: `"include"` (default) keeps all primary
  identity fields in the codec; `"omit"` excludes primary key fields with `generation: increment`
  or `uuid` from the type, decode, and encode. Useful when the file format does not include
  database-made keys. Assigned keys and keys without a generation always stay.
- Added `optionalFields` option to `recordCodecFile()`: `"null"` (default) types optional fields
  as `T | null` and writes absent values as `null`; `"omit"` types them as `name?: T`, leaves absent
  values out on decode, and omits them on encode. Works recursively in nested objects and lists.
  Fields with `@default` are unaffected.
  In this mode `rewrite<Name>` takes an optional field out of the record when its change is `null`.
- The READMEs no longer carry comments inside their command blocks; the explanations moved into the
  prose around them, and the development checks are listed as a numbered list before the block.

## [0.1.0] (preview)

The first version on npm: `npm install --save-dev @metaobjectsdev/pack-files`. The entries below also say what changed since the
test builds (`0.1.0-rc.N`).

- **Requires core 1.4 (`>=1.4.0 <2.0.0`).** The range of the first test builds was `>=1.3.0 <2.0.0`.
  Upgrading: move core to 1.4 in the same change.
- Added provider `metaobjects-files` extending core `field.*` with optional `@fileKey`,
  per-subtype `@fileFormat` (`timestamp`: `iso8601 | unixSeconds | unixMillis`; `date`:
  `isoDate | basicDate`; `boolean`: `trueFalse | onOff | yesNo | oneZero`; `string`:
  `auto | quoted | singleQuoted | raw`), and `@fileListFormat` (`comma | space | colon | json`).
- Added zero-dependency `recordCodecFile()` generator emitting `_codec.ts` (with `decodeLines`)
  and per-object `<Name>.codec.ts` (`decode<Name>`, `encode<Name>`, TPH discriminator dispatch
  with `unknown_variant`, and `parse<Name>KeyValue` / `format<Name>KeyValue` for flat scalar and
  scalar-array objects).
- Added `rewrite<Name>(raw, changes?)` to every concrete record codec: a lossless rewrite that
  keeps unchanged members as written (unknown and nested ones included) and adds no declared member the source record does not
  carry (no null fill-in for absent optional fields, no materialized `@default` values).
  `decode<Name>` / `encode<Name>` are unchanged.
- `decodeLines` now states its repeated-key rule and lets a project choose it: a key repeated
  inside one JSON Lines record keeps the **last** occurrence by default (the `JSON.parse`
  behavior, now documented); `duplicateKeys: "first"` keeps the first occurrence, and
  `duplicateKeys: "refuse"` rejects the line with a `duplicate_key` issue naming the line and
  the key. Keys are compared decoded, so two spellings of one key count as the same key.
- A `bad_json` issue names the line or field and never quotes the text it could not read. It used to
  carry the JSON parser's own message, which repeats part of the file.
- Added `readAppendOnly(bytes, fromByte, decode, options?)` to `_codec.ts`: the append-only log
  reader — it reads the complete newline-delimited JSON records a file gained after a byte
  position, leaves a last line without a newline for the next read, counts UTF-8 bytes rather
  than characters, and restarts at the beginning (line 1) when the position is past the end of a
  truncated or rotated file. `nextLine` carries issue line numbers across reads.
- Added `parseMarkdownList` / `formatMarkdownList` to `_codec.ts`: a flat Markdown list of `- `
  items. Blank lines are skipped, item content is trimmed, and every other non-blank line is a
  `bad_line` issue naming its line number; nested lists and other bullet styles are out of scope.
- The TypeScript package now ships a README (one short example per record-file format) and small
  valid and invalid `samples/` per format, with the sample model they describe, in the published
  files list. The test suite verifies every sample on each run.
