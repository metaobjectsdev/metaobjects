# Read and write local record files with generated codecs

Use MetaObjects to describe the typed records stored in local files (JSON, JSON Lines, flat
`key=value` configs, or flat Markdown lists), generate **zero-dependency** TypeScript codecs from the [`files`](../../packs/files/README.md)
independent pack (`@metaobjectsdev/pack-files`), and keep all file I/O in your own application
code using standard Node built-ins (`node:fs/promises`).

The generated codecs import nothing outside their own generated directory — no Zod, no
`@metaobjectsdev/*` runtime, and no filesystem calls.

Install the pack beside the tool. It needs Node.js, and its version is its own:

```bash
npm install --save-dev @metaobjectsdev/cli @metaobjectsdev/pack-files
```

## 1. Model the records

Register `filesProvider` alongside `coreProviders` when loading metadata so the loader recognizes
`@fileKey`, `@fileFormat`, and `@fileListFormat` (see
[`features/target-naming.md`](../features/target-naming.md)).

### Polymorphic JSON Lines ledger (`meta.fleet.json`)

An abstract entity with `@discriminator` emits a discriminated union codec whose wire keys (`v`,
`ts`, `task`, `key`) and Unix-second timestamps map cleanly to idiomatic TypeScript properties
(`version`, `occurredAt`, `taskId`, `decisionKey`):

<!-- meta-example: external-provider -->
```json
{
  "metadata.root": {
    "package": "acme::fleet",
    "children": [
      {
        "object.entity": {
          "name": "FleetEvent",
          "abstract": true,
          "@discriminator": "type",
          "children": [
            { "field.int": { "name": "version", "@required": true, "@fileKey": "v" } },
            { "field.string": { "name": "type", "@required": true } },
            { "field.timestamp": { "name": "occurredAt", "@required": true, "@fileKey": "ts", "@fileFormat": "unixSeconds" } },
            { "identity.primary": { "name": "eventKey", "@fields": ["occurredAt", "type"] } }
          ]
        }
      },
      {
        "object.entity": {
          "name": "TaskDispatched",
          "extends": "acme::fleet::FleetEvent",
          "@discriminatorValue": "task.dispatched",
          "children": [
            { "field.string": { "name": "taskId", "@required": true, "@fileKey": "task" } },
            { "field.string": { "name": "branch", "@required": true } },
            { "field.string": { "name": "note" } }
          ]
        }
      },
      {
        "object.entity": {
          "name": "TaskStatus",
          "extends": "acme::fleet::FleetEvent",
          "@discriminatorValue": "task.status",
          "children": [
            { "field.string": { "name": "taskId", "@required": true, "@fileKey": "task" } },
            {
              "field.enum": {
                "name": "state",
                "@required": true,
                "@values": ["working", "paused", "done", "blocked", "failed"]
              }
            },
            { "field.string": { "name": "decisionKey", "@fileKey": "key" } }
          ]
        }
      }
    ]
  }
}
```

### Flat `key=value` settings (`meta.ops.json`)

Any non-abstract object whose fields are all scalars (or scalar arrays) automatically gets
`parse<Name>KeyValue` and `format<Name>KeyValue` alongside `decode<Name>` / `encode<Name>`:

<!-- meta-example: external-provider -->
```json
{
  "metadata.root": {
    "package": "acme::ops",
    "children": [
      {
        "object.value": {
          "name": "IdleExitConfig",
          "children": [
            { "field.boolean": { "name": "workers", "@default": true, "@fileFormat": "onOff" } },
            { "field.boolean": { "name": "secondmates", "@default": false, "@fileFormat": "onOff" } },
            { "field.int": { "name": "graceSeconds", "@default": 300 } },
            { "field.string": { "name": "watchedQueues", "isArray": true, "@fileListFormat": "comma" } }
          ]
        }
      }
    ]
  }
}
```

## 2. Generate the codecs (and optional JSON Schemas)

Run `recordCodecFile()` from `@metaobjectsdev/pack-files` — and optionally `jsonSchemaFile()` from
`@metaobjectsdev/codegen-ts/generators` for external validators and Bash/`jq` tools:

```ts
import { composeRegistry, coreProviders, MetaDataLoader } from "@metaobjectsdev/metadata";
import { effectivePackage, runGen } from "@metaobjectsdev/codegen-ts";
import { jsonSchemaFile } from "@metaobjectsdev/codegen-ts/generators";
import { filesProvider, recordCodecFile } from "@metaobjectsdev/pack-files";

const registry = composeRegistry([...coreProviders, filesProvider]);
const loaded = await MetaDataLoader.fromDirectory("metaobjects", { registry, strict: true });
if (loaded.errors.length > 0 || !loaded.root) {
  throw new Error(loaded.errors.map((e) => e.message).join("\n"));
}

await runGen({
  metadata: loaded.root,
  config: {
    outDir: "src/generated",
    generators: [
      // Literal wire keys by default; @fileKey overrides individual fields.
      recordCodecFile({ filter: (o) => effectivePackage(o) === "acme::fleet" }),
      // Snake-case default for a flat key=value settings file.
      recordCodecFile({ filter: (o) => o.name === "IdleExitConfig", keys: "snake_case" }),
      // Optional JSON Schema for non-TypeScript writers.
      jsonSchemaFile(),
    ],
  },
});
```

What `recordCodecFile()` writes into `outDir`:

- `_codec.ts` — shared zero-dependency runtime (`decodeLines`, `readAppendOnly`,
  `parseMarkdownList`/`formatMarkdownList`, `parseKeyValueLines`, scalar/format/list checkers).
- `<Name>.codec.ts` — TypeScript interface/union, `decode<Name>(raw: unknown)` (returns `{ ok: true, value } | { ok: false, issues }`), `encode<Name>(value)` (returns a plain JSON object; by default top-level optional fields are written as `null`, see `optionalFields` below), plus `parse<Name>KeyValue` / `format<Name>KeyValue` when the object is flat.

**Generator options for file formats without database keys or with omitted optional fields:**

Some file formats do not include storage-generated primary keys, or represent absent optional fields
by omission rather than `null`. Two options on `recordCodecFile()` handle these cases:

- **`databaseKeys: "omit"`** — excludes primary key fields with `generation: increment` or `uuid`
  from the codec (type, decode, and encode). Useful when the file format does not carry database-made
  keys. Assigned keys and keys without a generation always stay. Example: a JSONL ledger where the database assigns
  the `seq` column but the file format does not include it.

- **`optionalFields: "omit"`** — types optional fields without defaults as `name?: T` instead of `T | null`,
  leaves absent values out on decode (instead of setting to `null`), and omits them on encode (instead
  of writing `null`). Works recursively in nested objects and lists. Example: a config file where
  unset options are simply absent rather than written as `"key": null`. To clear one with
  `rewrite<Name>`, pass `null` in `changes`.

Both options default to the existing behavior (`"include"` and `"null"` respectively), so existing
code is unaffected.

**Contract rules to keep in mind:**

- **Unknown fields are ignored on decode and omitted on encode.** `decode` tolerates extra keys written by newer tools without failing, and drops them from the typed value; `encode` emits only declared fields.
- **Top-level optional fields are written as `null` on encode by default**, matching MetaObjects' contract serializer rule. `optionalFields: "omit"` leaves them out instead.
- **`rewrite<Name>(raw, changes?)` is the lossless direction** for records you own: it keeps unknown members with their values and never adds a declared member the source record does not carry. See [atomic rewrite](#atomic-rewrite-single-owner-files-only) below.
- **A repeated key inside one record is a stated decision.** By default the last occurrence wins — that is what `JSON.parse` does, and it is the documented rule. Pass `duplicateKeys: "first"` to `decodeLines` to keep the first occurrence, or `duplicateKeys: "refuse"` to reject the line with a `duplicate_key` issue naming the line and the key.
- **Unknown discriminator variants** return an issue with `code: "unknown_variant"` on `path: "<discriminator>"`; pass `{ skipUnknownVariants: true }` to `decodeLines` to skip future event types cleanly during rolling upgrades.

## 3. Read, tail, append, and rewrite with Node built-ins

### Read a whole JSON Lines file

```ts
import { readFile } from "node:fs/promises";
import { decodeLines } from "./generated/_codec.js";
import { decodeFleetEvent, type FleetEvent } from "./generated/FleetEvent.codec.js";

export async function readLedger(path: string): Promise<FleetEvent[]> {
  const text = await readFile(path, "utf8");
  const { records, issues } = decodeLines(text, decodeFleetEvent, {
    eof: true,
    skipUnknownVariants: true,
  });
  for (const issue of issues) {
    console.warn(`${path}:${issue.line} (${issue.path || "$"}): [${issue.code}] ${issue.message}`);
  }
  return records;
}
```

A record whose JSON object repeats a key keeps the **last** occurrence by default. To decide
instead, pass `duplicateKeys`:

```ts
// Keep the first occurrence of a repeated key:
const firstWins = decodeLines(text, decodeFleetEvent, { duplicateKeys: "first" });

// Or refuse such lines outright — each refused line gets an issue naming the line and the key:
// { line: 2, path: "branch", code: "duplicate_key", message: 'duplicate key "branch"' }
const strict = decodeLines(text, decodeFleetEvent, { duplicateKeys: "refuse" });
```

### Tail a live append-only JSONL file (byte offset + torn-line buffer + rotation reset)

`readAppendOnly` reads the complete records a file gained after a byte position. An unfinished
trailing line with no final newline is left for the next read (underneath, `decodeLines` leaves it
in `rest` when `eof` is omitted or `false`, so a watcher reading mid-write never parses a torn
JSON line); positions count UTF-8 bytes, not characters; and a position past the end of the file
means the file was truncated or rotated, so reading restarts at the beginning, at line 1. `nextLine` carries
the issue line numbers across reads:

```ts
import { readFile } from "node:fs/promises";
import { readAppendOnly } from "./generated/_codec.js";
import { decodeFleetEvent, type FleetEvent } from "./generated/FleetEvent.codec.js";

export class LedgerTailer {
  private offset = 0;
  private line = 1;

  constructor(private readonly path: string) {}

  async poll(): Promise<FleetEvent[]> {
    const bytes = await readFile(this.path);
    const res = readAppendOnly(bytes, this.offset, decodeFleetEvent, {
      startLine: this.line,
      skipUnknownVariants: true,
    });
    for (const issue of res.issues) {
      console.warn(`${this.path}:${issue.line} (${issue.path || "$"}): [${issue.code}] ${issue.message}`);
    }
    this.offset = res.nextByte;
    this.line = res.nextLine;
    return res.records;
  }
}
```

### Append one record to a JSONL file

```ts
import { appendFile } from "node:fs/promises";
import { encodeFleetEvent, type FleetEvent } from "./generated/FleetEvent.codec.js";

export async function appendLedgerEvent(path: string, event: FleetEvent): Promise<void> {
  const line = JSON.stringify(encodeFleetEvent(event)) + "\n";
  await appendFile(path, line, "utf8");
}
```

### Atomic rewrite (single-owner files only)

> **Warning — do not rewrite shared files:** `decode` ignores unknown fields and `encode` writes
> only declared fields. Rewriting a file that another program also writes **drops any undeclared
> fields** the other writer added. For shared logs or ledgers, **append rather than rewrite**. Use
> atomic rewrite only for files your application owns exclusively (such as a settings snapshot or
> single-writer state file).

To rewrite a record you own without losing anything, use the emitted `rewrite<Name>(raw, changes?)`:
it validates the record, applies `changes` (keyed by logical field name), keeps every unchanged
member as written (unknown members and nested objects included), and adds no declared member the source record does not carry — an optional field the
file never had stays out, and a `@default` value is not materialized. `encode<Name>` is the lossy
direction: it writes only declared fields and, by default, fills absent optional fields with `null` (with `optionalFields: "omit"`, it leaves them out). For a
polymorphic (TPH) record, narrow with the emitted `is<Subtype>` guards and rewrite the concrete
subtype.

```ts
import { readFile } from "node:fs/promises";
import { rewriteIdleExitConfig } from "./generated/IdleExitConfig.codec.js";

export async function bumpGrace(path: string): Promise<void> {
  const raw: unknown = JSON.parse(await readFile(path, "utf8"));
  const rewritten = rewriteIdleExitConfig(raw, { graceSeconds: 600 });
  if (!rewritten.ok) throw new Error(rewritten.issues.map((i) => `${i.path}: ${i.message}`).join("; "));
  await writeFileAtomic(path, `${JSON.stringify(rewritten.value, null, 2)}\n`);
}
```

```ts
import { randomBytes } from "node:crypto";
import { dirname, join } from "node:path";
import { rename, unlink, writeFile } from "node:fs/promises";

export async function writeFileAtomic(targetPath: string, content: string): Promise<void> {
  const tmpPath = join(dirname(targetPath), `.${randomBytes(6).toString("hex")}.tmp`);
  try {
    await writeFile(tmpPath, content, { encoding: "utf8", mode: 0o600 });
    await rename(tmpPath, targetPath);
  } catch (err) {
    await unlink(tmpPath).catch(() => {});
    throw err;
  }
}
```

### Simple advisory lock around multi-step file updates

When two local processes coordinate writes to the same single-owner file, use an exclusive
lockfile (`wx`) beside it:

```ts
import { open, unlink } from "node:fs/promises";

export async function withFileLock<T>(lockPath: string, fn: () => Promise<T>): Promise<T> {
  const fh = await open(lockPath, "wx");
  try {
    await fh.writeFile(`${process.pid}\n`, "utf8");
    return await fn();
  } finally {
    await fh.close().catch(() => {});
    await unlink(lockPath).catch(() => {});
  }
}
```

### Read and write flat `key=value` settings

```ts
import { readFile } from "node:fs/promises";
import {
  formatIdleExitConfigKeyValue,
  parseIdleExitConfigKeyValue,
  type IdleExitConfig,
} from "./generated/IdleExitConfig.codec.js";

export async function loadIdleExitConfig(path: string): Promise<IdleExitConfig> {
  const text = await readFile(path, "utf8").catch(() => "");
  const { value, issues } = parseIdleExitConfigKeyValue(text);
  for (const issue of issues) {
    console.warn(`${path}: ${issue.path} — ${issue.message} (using default)`);
  }
  return value;
}

export async function saveIdleExitConfig(path: string, cfg: IdleExitConfig): Promise<void> {
  await writeFileAtomic(path, formatIdleExitConfigKeyValue(cfg));
}
```

`parseIdleExitConfigKeyValue` skips blank lines and `#` comments, lets the last duplicate key win,
strips one pair of surrounding quotes (unless `@fileFormat: "raw"`), converts `on`/`off` back to
real TypeScript booleans, and falls back to each field's `@default` while returning issues that
name the offending key.

### Read and write a flat Markdown list

A flat Markdown list — lines of `- item` — is a record-file format for string lists:
`parseMarkdownList` / `formatMarkdownList` in `_codec.ts`. Blank lines are skipped, item content is
trimmed, and every other non-blank line is a `bad_line` issue naming its line number. Nested
lists, `*`/`+` bullets, numbered lists and headings are not part of the format — the file is a
flat list, full stop.

```ts
import { readFile } from "node:fs/promises";
import { formatMarkdownList, parseMarkdownList } from "./generated/_codec.js";

export async function loadWatchedQueues(path: string): Promise<string[]> {
  const text = await readFile(path, "utf8").catch(() => "");
  const { items, issues } = parseMarkdownList(text);
  for (const issue of issues) {
    console.warn(`${path}: ${issue.message}`);
  }
  return items;
}

export async function saveWatchedQueues(path: string, queues: string[]): Promise<void> {
  await writeFileAtomic(path, formatMarkdownList(queues));
}
```

## 4. Validate Bash / `jq` writers against `jsonSchemaFile()`

When shell scripts write JSON or JSON Lines records alongside your TypeScript reader, emit JSON
Schema alongside your codecs with `jsonSchemaFile()` (`@metaobjectsdev/codegen-ts/generators`).

Note that `jsonSchemaFile()` emits schemas using each field's **logical** name and canonical wire
types (matching standard JSON records without `@fileKey` / `@fileFormat` remapping). For models
whose JSON files use logical field names directly, Bash scripts can construct records with `jq`
and validate them in CI or pre-append hooks against the generated `<Name>.schema.json`:

```bash
#!/usr/bin/env bash
set -euo pipefail

SCHEMA="src/generated/AuditEntry.schema.json"
LOG_FILE="state/audit.jsonl"

record=$(jq -cn \
  --arg actor "${USER:-system}" \
  --argjson code 200 \
  --arg occurredAt "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
  '{actor: $actor, code: $code, occurredAt: $occurredAt, reason: null}')

# Validate in CI or a dev hook with ajv-cli (or check-jsonschema):
printf '%s\n' "$record" | npx --yes ajv-cli validate --spec=draft2020 -c ajv-formats -s "$SCHEMA" -d /dev/stdin

# Append atomically as one complete line:
printf '%s\n' "$record" >> "$LOG_FILE"
```

When a file uses terse `@fileKey` aliases or `@fileFormat` encodings (such as `ts` Unix seconds
in `FleetEvent`), validate the file in CI by piping it through your generated TypeScript codec
(`decodeLines(..., { eof: true })`) — one short script imports the generated `.codec.ts` directly
with `bun` or `node` and exits non-zero on any `issues`.
