# Recipe: a small app with no database

**A new app should start with MetaObjects for its object model.** Declare the objects first
and generate from them from the first commit. That holds for a small app too, and for one with
no database: what MetaObjects needs is not a table. It is a shape that leaves one program and
enters another, and nearly every app has several.

This page walks through the smallest one in this repository,
[`examples/small-app/`](../../examples/small-app/): a run log for scheduled jobs, with a file
store, a TypeScript server, a browser page and a command. It is run on every change by
[`small-app-example.test.ts`](../../server/typescript/packages/cli/test/integration/small-app-example.test.ts).

## Find the seams

A seam is a place where one program writes a shape and another reads it. The two sides can be
in one repository, one of them can be a shell script, and nothing needs to have gone wrong yet.

| Seam | In the example |
|---|---|
| A file or record one program writes and another reads | `bin/record-event.sh` appends a line to `data/events.jsonl`; the server parses it |
| JSON a server sends to a page | `GET /api/runs`, read by `src/page.ts` in the browser |
| JSON a command prints for scripts | `cli.ts runs` |
| A store kept in files or an event log | the event log is the only store |
| A message built from objects | the notice for a finished run |

Each of these is a second copy of a shape, kept in step by hand. The shell script's `printf`
and the server's parser agree about a line only because somebody remembers to change both.

## Declare each shape once

```yaml
metadata:
  package: runlog
  children:
    - object.value:
        name: RunEvent
        children:
          - field.string: { name: runId, required: true, maxLength: 64 }
          - field.string: { name: job, required: true, maxLength: 120 }
          - field.enum: { name: kind, required: true, values: [started, finished] }
          - field.timestamp: { name: at, required: true }
          - field.int: { name: exitCode }
    - object.entity:
        name: Run
        children:
          - field.string: { name: id, required: true, maxLength: 64 }
          # ...
          - identity.primary: { name: id, fields: id }
```

`RunEvent` is an `object.value`: a pure shape. `Run` is an `object.entity` with an identity
and **no `source`**. An object with no source generates its type and its validators and
nothing else: no table, no migration, no route. The project sets no `dialect` at all.

## Generate what each side compiles against

```ts
export default defineConfig({
  outDir: "src/generated",
  outputLayout: "flat",
  targets: {
    contract: { outDir: "src/generated", runtime: false },
    schema: { outDir: "schema" },
    docs: { outDir: "docs/generated" },
  },
  generators: [
    entityFile({ target: "contract" }),   // a type and a Zod schema per object
    renderHelper({ target: "contract" }), // a typed render function per template
    jsonSchemaFile({ target: "schema" }), // JSON Schema, for a side in any other language
    docsSiteFile(),                       // the model explorer
  ],
});
```

`runtime: false` is the contract-only setting: the generated modules import `zod` and nothing
from MetaObjects. The four generators come from `@metaobjectsdev/codegen-ts/generators`.

## Write the store by hand, over the generated validator

MetaObjects does not generate code that reads, writes or appends to a file. That part is yours,
and it is short, because the checking is generated:

```ts
import { type RunEvent, RunEventInsertSchema } from "./generated/RunEvent.js";

export function readEvents(path: string): RunEvent[] {
  // for each line: JSON.parse it, then
  const parsed = RunEventInsertSchema.safeParse(raw);
  // on failure: throw `${path}:${lineNumber}: ${field}: ${message}`
}
```

A line is checked when it enters the program. A line the model does not allow stops the reader
with the file name, the line number and the field. A key the model does not declare is dropped,
so a writer can add one before the reader knows about it.

The shell script has no generated code. `schema/schemas/runlog/RunEvent.schema.json` is the
same shape as JSON Schema, for a check in a language with no generator.

## Send the same type to the page

The server builds its response as `Run[]`, and the page imports the same type:

```ts
import type { Run } from "./generated/Run.js";

const runs = (await (await fetch("/api/runs")).json()) as Run[];
```

A type-only import adds nothing to the bundle: the page's script is about 1 KB. Import the Zod
schema in its place when the page should check the response as well.

## Render the message from a template

The notice is a `template.output` with a declared payload. The words live in
`templates/notices/run-finished.mustache`, and `renderRunFinishedNotice(payload, provider)` is
generated with a typed payload. `meta gen` reads template text from `templates/`, so the gate
is `meta verify --prompts templates`.

## What you get

- **Rename a field in the model** and `meta verify` exits 1 until you regenerate. After
  `meta gen` the compiler fails in the store and in the page, at every use of the old name.
- **Write a line the model does not allow** and the reader names the line.
- **Name a field in the template that the payload lacks** and `meta verify` exits 1.
- **A map of the system.** The model file ends with a `system.software` naming the job, the
  server, the page and the data directory. The model explorer (`docs/generated/site/`) shows
  them with the objects. The systems vocabulary is experimental (ADR-0070), and the core
  generates no application code from it.

## What you do not get today

- Generated file readers, writers and appenders, and file locking. The store is hand-written.
- A generated route for an object with no source. The reference route generators write
  routes for stored entities; this server is a few hand-written lines over the generated type.
- A check that the shell script writes what the model declares. The reader catches a bad line
  when it reads it; nothing checks the script before it runs.

If your app needs one of these, it is a MetaObjects work item to file, and until it lands the
answer is hand-written code over the generated types, or
[a generator you write](write-your-own-generator.md).

## Where to go from here

- Already have an app? Run the [fit assessment](https://metaobjects.dev/assess.md): it lists
  your seams and says how far to take MetaObjects.
- Keeping hand-written types for now? [Adopting existing models](../features/adopting-existing-models.md)
  proves a generated shape equal to one you already have.
- Adding a database later? Give `Run` a `source.rdb` and the persistence generators apply
  ([the TypeScript port](../ports/typescript.md)).
