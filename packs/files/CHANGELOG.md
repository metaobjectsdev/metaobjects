# Changelog — `@metaobjectsdev/pack-files`

Independent pack changelog ([ADR-0069](../../spec/decisions/ADR-0069-independent-packs.md)).
Pack releases are tagged `pack-files-v<version>`.

## [0.1.0] - Unreleased (preview)

- Added provider `metaobjects-files` extending core `field.*` with optional `@fileKey`,
  per-subtype `@fileFormat` (`timestamp`: `iso8601 | unixSeconds | unixMillis`; `date`:
  `isoDate | basicDate`; `boolean`: `trueFalse | onOff | yesNo | oneZero`; `string`:
  `auto | quoted | singleQuoted | raw`), and `@fileListFormat` (`comma | space | colon | json`).
- Added zero-dependency `recordCodecFile()` generator emitting `_codec.ts` (with `decodeLines`)
  and per-object `<Name>.codec.ts` (`decode<Name>`, `encode<Name>`, TPH discriminator dispatch
  with `unknown_variant`, and `parse<Name>KeyValue` / `format<Name>KeyValue` for flat scalar and
  scalar-array objects).
- Added `rewrite<Name>(raw, changes?)` to every concrete record codec: a lossless rewrite that
  keeps unknown members with their values and adds no declared member the source record does not
  carry (no null fill-in for absent optional fields, no materialized `@default` values).
  `decode<Name>` / `encode<Name>` are unchanged.
