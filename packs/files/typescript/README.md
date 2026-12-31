# @metaobjectsdev/pack-files — TypeScript

The MetaObjects files pack: the `@fileKey` / `@fileFormat` / `@fileListFormat` field attributes
and the zero-dependency `recordCodecFile()` generator that emits record codecs for local files —
JSON records, JSON Lines ledgers, flat `key=value` settings, and flat Markdown lists.

Vocabulary and pack layout: the [pack README](../README.md). Full walkthrough:
[recipe — read and write record files](../../../docs/recipes/read-and-write-record-files.md).

## What the generator writes

- `_codec.ts` — shared helpers, importing nothing: `decodeLines`, `readAppendOnly`,
  `parseMarkdownList` / `formatMarkdownList`, `parseKeyValueLines`, and the scalar/format/list
  checkers.
- `<Name>.codec.ts` — per object: `decode<Name>`, `encode<Name>`, `rewrite<Name>`, and
  `parse<Name>KeyValue` / `format<Name>KeyValue` for flat objects.

## One example per format

The examples assume codecs generated for the sample model (`samples/meta.sample.json`):
`SampleEntry` with required `name` and `count`, a Unix-second `occurredAt`, optional `note`, and
a comma list `tags`. Generate them with `recordCodecFile()` from `@metaobjectsdev/pack-files`
(see the recipe).

### JSON record

```ts
import { readFile, writeFile } from "node:fs/promises";
import { decodeSampleEntry, encodeSampleEntry, rewriteSampleEntry } from "./generated/SampleEntry.codec.js";

const raw = JSON.parse(await readFile("record.json", "utf8"));
const dec = decodeSampleEntry(raw);
if (dec.ok) {
  // encode writes every declared field; an absent optional field becomes null (the default; `optionalFields: "omit"` leaves it out).
  await writeFile("record.json", JSON.stringify(encodeSampleEntry(dec.value), null, 2));
  // rewrite keeps unchanged members as written and never null-fills an absent one.
  const rewritten = rewriteSampleEntry(raw, { count: 4 });
}
```

### JSON Lines

```ts
import { readFile } from "node:fs/promises";
import { decodeLines } from "./generated/_codec.js";
import { decodeSampleEntry } from "./generated/SampleEntry.codec.js";

const { records, issues } = decodeLines(await readFile("ledger.jsonl", "utf8"), decodeSampleEntry, {
  eof: true,
  // A key repeated inside one record keeps the last occurrence by default (the JSON.parse
  // behavior); "first" keeps the first occurrence, "refuse" rejects the line naming it.
  duplicateKeys: "refuse",
});
```

### Append-only log, continuing from a byte position

```ts
import { readFile } from "node:fs/promises";
import { readAppendOnly } from "./generated/_codec.js";
import { decodeSampleEntry } from "./generated/SampleEntry.codec.js";

let position = 0;
const res = readAppendOnly(await readFile("ledger.jsonl"), position, decodeSampleEntry);
position = res.nextByte; // UTF-8 bytes; a last line without a newline waits for the next read
```

### Flat `key=value` settings

```ts
import { readFile } from "node:fs/promises";
import { parseSampleEntryKeyValue } from "./generated/SampleEntry.codec.js";

const { value, issues } = parseSampleEntryKeyValue(await readFile("settings.conf", "utf8"));
for (const issue of issues) console.warn(`${issue.path}: ${issue.message}`);
// formatSampleEntryKeyValue(value) writes the flat text back.
```

### Flat Markdown list

```ts
import { readFile, writeFile } from "node:fs/promises";
import { formatMarkdownList, parseMarkdownList } from "./generated/_codec.js";

const { items, issues } = parseMarkdownList(await readFile("list.md", "utf8"));
for (const issue of issues) console.warn(issue.message);
await writeFile("list.md", formatMarkdownList(items));
```

## Samples

`samples/` ships small valid and invalid files per format, plus the model they describe
(`samples/meta.sample.json`), so shell scripts and CI jobs can check a reader or a writer against
known-good and known-bad input. The pack's own test suite verifies every sample on each run.

| Files | Format | Valid | Invalid |
|---|---|---|---|
| `record-*.json` | JSON record | decodes clean | `count` is a string → `bad_type` |
| `ledger-*.jsonl` | JSON Lines | 2 clean records | a torn line (`bad_json`) + a bad value |
| `settings-*.conf` | `key=value` | parses clean | a bad int + a line without `=` |
| `list-*.md` | Markdown list | 3 items | a heading and a `*` bullet → `bad_line` |

A shell script can check JSON and JSON Lines with `jq` alone. The first command below exits 0 and the second exits
non-zero, as expected:

```bash
jq -e . samples/ledger-valid.jsonl > /dev/null
jq -e . samples/ledger-invalid.jsonl > /dev/null
```

For codec-level checks — wire keys, `@fileFormat`, `@fileListFormat` — generate the codecs and
pipe a file through them with a short `bun` or `node` script; the recipe's closing section shows
the pattern.