# A small app with no database

A run log for scheduled jobs. A shell script appends one line to a file when a job starts and
one when it finishes. A TypeScript server reads the file and serves the runs as JSON. A browser
page lists them, and a command prints the same JSON for scripts.

There is no database, no ORM and no second service. There are still four places where a shape
leaves one program and enters another, and each one is declared once in
[`metaobjects/meta.runlog.yaml`](metaobjects/meta.runlog.yaml):

| Seam | Written by | Read by | Declared as |
|---|---|---|---|
| One line of `data/events.jsonl` | [`bin/record-event.sh`](bin/record-event.sh) (bash) and `appendEvent` | `readEvents` in [`src/store.ts`](src/store.ts) | `object.value RunEvent` |
| The JSON `GET /api/runs` answers with | [`src/server.ts`](src/server.ts) | [`src/page.ts`](src/page.ts), in the browser | `object.entity Run`, with no source |
| The JSON `runs` prints | [`src/cli.ts`](src/cli.ts) | scripts, with `jq` | the same `Run` |
| The notice for a finished run | [`src/notice.ts`](src/notice.ts) | a person | `template.output RunFinishedNotice`, payload `RunNotice` |

`meta gen` writes, from [`metaobjects/meta.runlog.yaml`](metaobjects/meta.runlog.yaml) and
[`metaobjects/meta.rules.yaml`](metaobjects/meta.rules.yaml):

- `src/generated/`: a TypeScript type and a Zod schema for each object, a generated constant
  module (`constants/maxEventLineBytes.ts`, emitted by [`codegen/constants-generator.ts`](codegen/constants-generator.ts)
  from a project-owned `constant` provider in [`codegen/constants-provider.ts`](codegen/constants-provider.ts)),
  and a typed `renderRunFinishedNotice`. The entity modules import `zod` and nothing else.
- `schema/`: JSON Schema for each object, for a reader or writer in a language MetaObjects has
  no generator for. The shell script is one.
- `docs/generated/site/`: the model explorer, a static site with a map of the objects and of
  the system declared at the end of the model file (the job, the server, the page and the
  directory the log lives in). The systems vocabulary is experimental.

None of it is committed: the generated directories are in `.gitignore`, as in the other
examples, and the test below regenerates them.

## What is hand-written, and why

MetaObjects does not generate code that reads, writes or appends to a file. The file store is
the fifty lines of [`src/store.ts`](src/store.ts): it parses each line, checks it with the
generated `RunEventInsertSchema`, and fails with the file name, the line number and the field
when a line is not what the model allows. A key the model does not declare is dropped, so a
writer can add one before the reader knows about it. The server, the page and the command are
hand-written too. All of them compile against the generated types.

## What the model catches

- **A line the model does not allow.** `{"kind":"exploded"}` in the log stops the server and
  the command with `events.jsonl:<line>: kind: ...`. Without the check it would have been a
  run that never finishes.
- **A renamed field.** Rename `exitCode` on `Run` in the model. `meta verify` exits 1 because
  the generated files are stale. After `meta gen`, `tsc` fails in `src/store.ts` and in
  `src/page.ts`: the server and the page cannot disagree about the field.
- **A template that names a field the payload does not have.** Put `{{minutes}}` in
  `templates/notices/run-finished.mustache` and `meta verify` exits 1.
- **A broken requirement link or failing requirement test.** `metaobjects/meta.rules.yaml`
  links `OversizedLinesRejected` to `maxEventLineBytes` through a typed `ref` attribute.
  Rename the constant and the loader refuses the model; break the size check in `src/store.ts`
  and `meta verify --requirement-results results.xml --require-verified` exits 1.

## Run it

The example carries no `package.json`. From a project that has `@metaobjectsdev/cli`,
`@metaobjectsdev/codegen-ts`, `@metaobjectsdev/render`, `zod`, `typescript` and Bun or Node:

- `meta gen` writes `src/generated/`, `schema/` and `docs/generated/site/`.
- `bun src/cli.ts runs` prints the runs, as JSON.
- `bun src/cli.ts notice r1` prints `nightly-backup passed after 0s (exit 0).`
- `bun build` makes the page's script: about 1 KB, no runtime dependency.
- `bun src/server.ts` serves `http://localhost:4310`.

```sh
meta gen
bun test tests/requirements.test.ts --reporter=junit --reporter-outfile=results.xml
meta verify --prompts templates --requirement-results results.xml --require-verified
bin/record-event.sh data/events.jsonl r1 nightly-backup started
bin/record-event.sh data/events.jsonl r1 nightly-backup finished 0
bun src/cli.ts runs
bun src/cli.ts notice r1
bun build src/page.ts --outdir public
bun src/server.ts
```

[`small-app-example.test.ts`](../../server/typescript/packages/cli/test/integration/small-app-example.test.ts)
runs all of this on every change to this repository, including the failure cases above.

The walk-throughs:
- [A small app with no database](../../docs/recipes/small-app-file-store.md)
- [Link requirements to your own concepts](../../docs/recipes/link-requirements-to-your-own-concepts.md)
