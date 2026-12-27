# docs-page-conformance

The shared corpus for the documentation pages every port writes from its docs view
(`docs/features/docs-view.md`): `requirements.toon`, `agent/requirements.md` and the
**model-only** `agent/schema.md`. Each port's builders read the view and nothing else: the
requirement rows from its `requirements`, the node index from each requirement's resolved
`implementedBy`, and the schema from its `storage` section plus the members of the nodes it
links (reference: `server/typescript/packages/codegen-ts/src/generators/docs-view-pages.ts`).

The human `requirements.md` page was retired in 1.3.0: people read the ledger in the explorer
(`docs-site`). Its template stays, as the ledger `agent/requirements.md` embeds.

**The TypeScript generators are the source of the expected bytes.** A port that disagrees
with a case is wrong, not the case.

## How a page is made

Every page is a shared Mustache template fed the data a builder computes:

| Page | Template (canonical copy) | Data |
|---|---|---|
| the ledger inside `agent/requirements.md` | `templates/requirements/requirements.md.mustache`, embedded form | `data/ledger.md.json` |
| `requirements.toon` | `templates/requirements/requirements.toon.mustache` | `data/requirements.toon.json` |
| `agent/requirements.md` | `templates/agent/requirements.md.mustache` | `data/agent-requirements.md.json` |
| `agent/schema.md` | `templates/agent/schema.md.mustache` | `data/agent-schema.md.json` |

The builder makes every decision: heading depth, which title survives, the fact bar, the
heading demotion of the embedded ledger, every table cell, TOON quoting. The template only
lays the lines out. So a port renders the SAME template file from the same data, and a case
has two checks:

1. **Builder.** The port's builder, run on `input/`, produces `expected/data/<page>.json`
   (compare as JSON values).
2. **Page.** Rendering the template with that data produces `expected/<page>` byte for byte.
   (The embedded ledger has no page of its own; it is checked inside `agent/requirements.md`.)

Under the page data sits one more layer, `expected/rows/`, the rows each builder starts from:

| Rows | What they are | The same shape as |
|---|---|---|
| `rows/requirements.json` | One row per requirement in the ledger, in declaration order: `path`, `depth`, `title`, `subType`, `level`, `status`, `disposition`, `trackedBy`, `statement`, `counterexample`, `description`, `implementedBy` (as written), `claimedConcerns` (the `type.subType` of each target that resolves). Both requirements pages are built from these. | What the docs site's explorer graph holds: the requirement node's attributes plus its verify ledger row |
| `rows/schema.json` | The model-only schema: tables (name, schema, description, primary key, columns with `nullable`, `identity` and `description`, foreign keys as columns → table and columns), views (name, schema), and `declaredBy` (each table or view → the declaring object). | A subset of `meta schema --as json` (the `serializeSnapshot` format), the storage lens's input |

Both are read off the docs view: `rows/requirements.json` from its `requirements`
(`requirementRowsFromView`), `rows/schema.json` from its `storage` (`schemaRowsFromView`). A
port checks its rows first (compare as JSON values), then its page data, then the bytes. The
TypeScript runner also holds the view-built rows and page equal to the ones it builds from the
expected schema (`schemaRows`, `agentSchemaPageData` with `physical: false`), so the model-only
page is the physical page less its physical facts. `cli/test/docs-page-shapes.test.ts` holds the
requirement rows equal to the docs view's (on `fixtures/explorer-conformance/shop/`) and
the schema rows to a subset of `meta schema`'s output.

A page the case does not list is a page the port must NOT write: a model with no
`requirement.*` node gets neither requirements page, and a model with no table and no view
gets no schema page. Every case builds its view with no verify ledger, manifest or routes.

Two rules a port must keep. `agent/requirements.md` carries the ledger as its `ledger`
value: the `requirements.md` template rendered in its `embedded` form (no `# Requirements`
title, every heading one level down, capped at h6), with its trailing line breaks removed.
The TOON page ends without a line break; the other pages end with exactly one.

## What the model-only schema page contains (design call 17)

Every port builds this page from its docs view's `storage` section, whose table and column
names come from the port's own naming helpers. TypeScript writes it the same way when the
project has no dialect, and with a dialect writes the physical page from the expected schema
instead. The page contains:

- **Tables**: one per object whose primary source is a table in the schema (abstract bases
  and sourceless values have none; a TPH subtype shares its base's table and adds its own
  columns after the base's), sorted by physical name. Each has the declaring object's FQN,
  its `description`, and a column table of column name, declaring field (first writer wins
  on a shared table), declared type (`field.<subType>`), nullability (`no` for a primary-key
  column or a required field) and key (`PK`, `PK (composite)`, `FK → <table>`). Column
  descriptions follow the table, then the foreign keys as columns → target table (target
  key columns).
- **Views**: one per view source, sorted by name, with the declaring object and the
  `origin.*` lineage of each column. The intro names a report's dimensions and measures when
  a view-backed `object.report` owns one of them.
- **Relationships**: every relationship as written in the model, with its cardinality read
  from the declaring side and the authored `@onDelete`.
- **Enums**: every enum field of a table-backed object, its members and its storage
  (string-backed, or int-backed with the member map).
- **View groups**: omitted when no concrete in-scope object declares or inherits a `group.views`;
  when present, one short line per declared or inherited group (unwritten defaults omitted),
  listing its ordered entries, the fields accepted on `create` and `update` saves, and any
  validators attached to views named in the group.

It leaves out the dialect facts: the SQL type and default columns, indexes (and the
`unique` / `indexed` key roles they give), checks (and the Enums sentence that points at
them), foreign-key constraint names and referential actions. Only the TypeScript page,
written from the expected schema, carries those; `agent/ui.md` stays a TypeScript page.

It also leaves out what is not the project's own storage: a dependency's object that
`scope.include` does not name gives the page no table, view, relationship or enum, in the
physical TypeScript page too. These cases load no dependency; each port's dependency-import
test holds that rule.

One project setting reaches the page: `hasMigrate` is true when the project's
`.metaobjects/config.json` sets `migrate.dialect` (it chose `meta migrate`, the reference
migration helper). The page then says to change the schema with `meta migrate`; otherwise with
the project's own migration tool, from the schema `meta schema` prints. A case sets it with
`input/.metaobjects/config.json`; a case without one is false.

## Cases

| Case | Pins |
|---|---|
| `ledger-and-claims` | A nested functional tree (L1 to L5, heading depth to h6 when embedded), a title that is kept, a description holding a `#` line, a statement with a line break and one with a `\|`, an architectural entry with no level, a retired entry (in the ledger, in no index), the node index with its statements, TOON quoting of commas, colons and line breaks. |
| `ledger-unclaimed` | One requirement (the singular count), no claim (the "No requirement resolves" paragraph), a disposition, a statement TOON must quote because it reads as a literal (`true`). |
| `schema-model` | Tables with descriptions, an increment key, a TPH subtype's column on its base table, a foreign key, a view with passthrough and aggregate lineage, relationships both ways, string- and int-backed enums, a sourceless value's enum left out, a project that chose `meta migrate` (`hasMigrate`). |
| `schema-report-view` | A report's view (the Views intro that names reports), the description nudge (naming `meta schema`: no migrate dialect), a `@default` left off the page. |
| `schema-view-groups` | Declared, inherited, replaced and extended `group.views` on entities and a projection, the `accepts:` field list on `create` and `update` (excluding generated keys, `@autoSet`, `@mutability: readOnly`/`writeOnce`, `@formExclude`, `@secret`), view validators on named and default views, and a control entity with no groups (unwritten defaults omitted). |

## Runners

- TypeScript: `server/typescript/packages/cli/test/docs-page-conformance.test.ts`.
  Regenerate with `UPDATE_DOCS_PAGE_FIXTURES=1 bun test test/docs-page-conformance.test.ts`
  from that package, and review the diff: it is the cross-port contract.
- Python: `server/python/tests/conformance/test_docs_page_conformance.py`.
- C#: `server/csharp/MetaObjects.Codegen.Tests/DocsPageConformanceTests.cs`.
- Java and Kotlin: `server/java/codegen-base/src/test/java/com/metaobjects/docs/pages/DocsPageConformanceTest.java` (the Kotlin generators call the same JVM page builder).
- Rust: `server/rust/metaobjects-codegen/tests/docs_page_conformance.rs`.

Each checks rows, page data, then the bytes its `requirements` and `agent-docs` generators write.
