---
paths:
  - "packages/**"
  - "templates/**"
  - "**/codegen/**"
  - "server/java/codegen-spring/**"
  - "fixtures/codegen-conformance/**"
  - "fixtures/template-codegen-conformance/**"
---

## Codegen architecture (Vite-style plugins)

`@metaobjectsdev/codegen-ts` follows a Vite-style plugin model.

**Core interface** — every emitter implements `Generator`:

```ts
import type { Generator, GenContext, EmittedFile } from "@metaobjectsdev/codegen-ts";

interface Generator {
  name: string;                          // kebab-case; surfaces in diagnostics
  filter?: (entity: MetaData) => boolean;
  generate(ctx: GenContext): EmittedFile[] | Promise<EmittedFile[]>;
}
```

Helpers `perEntity()`, `perPackage()` and `perModel()` cover the per-object / per-package /
whole-model scopes (`oncePerRun()` is the deprecated alias of `perModel()`).

**Writing a generator of your own is the primary path** (ADR-0034 Amendment 4): `meta
generator new <name> [--scope entity|package|model]` writes a working one into
`codegen/generators/` and wires it into the config. Model reads an owned generator needs
are exported from the package root (`objectRefTarget`, `enumValues`, `servedPath`, the case
helpers); the guide and every port's shape are in `docs/recipes/write-your-own-generator.md`.

**Built-in factories**: `entityFile`, `queriesFile`, `routesFile`, `formFile`, `barrel`. Per ADR-0034 (scaffold-and-own) and its Amendment 2 (opt-in codegen), `meta init` scaffolds `codegen/generators/` EMPTY with `generators: []`; `meta gen --list --probe` is the catalog, and `meta eject <name>...` copies each chosen reference template into the consumer repo at `codegen/generators/*.ts` and prints the import and entry to wire. `entityFile`/`queriesFile`/`routesFile`/`barrel` are also importable from `@metaobjectsdev/codegen-ts/generators` to run them as shipped (that export was removed at the 1.0 cut and **restored in 1.1**, ADR-0034 Amendment 5); the owned copy is how you change what one emits.

**User wiring** (`metaobjects.config.ts`):

```ts
import { defineConfig } from "@metaobjectsdev/cli";
// Owned generators, copied in by `meta eject` (ADR-0034 scaffold-and-own; `meta init` wires none).
import { entityFile } from "./codegen/generators/entity";
import { queriesFile } from "./codegen/generators/queries";
import { routesFile } from "./codegen/generators/routes";
import { barrel } from "./codegen/generators/barrel";

export default defineConfig({
  outDir: "packages/database/src/generated",
  dialect: "sqlite",
  apiPrefix: "/api",
  generators: [entityFile(), queriesFile(), routesFile(), barrel()],
});
```

**Per-target output directories.** Each generator can write to its own
directory/package via a named `targets` registry + per-generator `target`, so
generated code lands with its runtime concern (model → database package, routes →
API app, hooks/forms/grids → web app). A target is `{ outDir, importBase?,
outputLayout?, dbImport? }`; the top-level `outDir` is the implicit `default`
(entity-module) target. Cross-target references to the entity module are emitted as
extension-less `importBase` package paths (`@acme/database/generated/acme/commerce/Program`)
while same-target references stay relative; the entity-module target must set
`importBase` when any generator routes elsewhere. With no `targets`, output is
byte-identical to a single-`outDir` project. Full config reference: `@metaobjectsdev/cli`
README, "Multiple output targets".

**Two config files, by design:**
- `metaobjects.config.ts` (TypeScript) — generator wiring, type-checked.
- `.metaobjects/config.json` (JSON) — static project state. Parseable by non-TS tooling (CI scripts, etc.).

The runner `runGen()` (1) loads metadata, (2) resolves targets + derives the
entity-module target, (3) precomputes shared render state once, (4) runs each
generator with a per-target `RenderContext`, (5) errors on *conflicting* duplicate
full output paths — two emissions of the same path whose CONTENT differs, where the
result would depend on generator order — while byte-identical duplicates collapse to
one file (#266: a shared artifact rendered from the whole loaded root, like the shared
`enums.ts`, is emitted by every `entityFile()` instance); also errors on an unknown
target, missing `importBase` for cross-target imports, or any generator throw, (6) writes each file under its target's `outDir`, deciding from
`.metaobjects/.gen-state/` — a three-way merge against the snapshot body when one is
present, else the committed `.hashes/` (hash matches what we recorded writing ⇒
overwrite; unrecorded ⇒ refused; edited ⇒ merged against a base rebuilt from HEAD when that
base hashes to the record, else refused). The `@generated` header is **informational**:
every use of it is an emitter stamping the marker into output, and the overwrite decision
never reads it. The note after it says to change the model and run `meta gen`; when you change
that text, move the old one to `RETIRED_EDIT_NOTES` (`codegen-ts/src/constants.ts`) so `gen` and
`verify` still recognise files that carry it. Because the snapshot bodies are gitignored while `.hashes/` is
committed, a fresh clone or CI runner takes the second branch. `meta gen` supplies the
rebuilt base (`cli/src/lib/head-merge-base.ts`) only when the generators and config are the
same as at HEAD; an embedder calling `runGen()` passes `rebuildMergeBase` or gets the refusal.

### Filter syntax + sort (Project D)

Generated CRUD endpoints support a typed, metadata-driven filter + sort layer:

**URL grammar** (bracketed qs): `?filter[field][op]=value&sort=field:asc|desc&limit=N&offset=N`. Bare value is sugar for `eq`.

**Nine operators**, gated by field subtype:
- `eq`, `ne`, `gt`, `gte`, `lt`, `lte`, `in`, `like`, `isNull`
- Strings get `eq/ne/in/like/isNull`; numbers + dates get `eq/ne/gt/gte/lt/lte/in/isNull`; booleans get `eq/isNull`.

**Authoring:** mark fields with `@filterable: true`. `@sortable` inherits from `@filterable` by default.

**Generated artifacts per entity**:
- `<Entity>FilterAllowlist` — server-side allowlist
- `<Entity>SortAllowlist` — server-side sort allowlist
- `<Entity>Filter` — client TS filter type

**Client usage:**
```tsx
import { useSubscribers } from "./generated/Subscriber.hooks";

const { data } = useSubscribers({
  email: { like: "amy@%" },
  subscribed: true,
  sort: "createdAt:desc",
  limit: 25,
});
```

**Server validation:** every request validated against the allowlist. Unknown field / disallowed op / invalid value → 400 with structured error code.

**Leading wildcards are rejected by default (TS generated routes):** the generated allowlist ships `leadingWildcard: false` on every field, so a `like` pattern starting with `%` (e.g. `"%@example.com"`) → 400 `filter.leading_wildcard_disallowed` — an unanchored LIKE defeats index usage, so it is fail-closed. Opt in per field by hand-editing that field's entry in the generated `<Entity>FilterAllowlist` to `leadingWildcard: true` (hand edits inside generated files are preserved by the three-way merge). The gate is part of the REST contract since 1.3.0 (`docs/features/api-contract.md`, "The list query: search, combinators and refusals"), and each other port takes it on in its 1.3.0 REST-standard work.

**Architecture:** `parseFilterParams` (in `@metaobjectsdev/runtime-ts/drizzle-fastify`) translates parsed qs into a Drizzle expression tree. `buildFilterQs` (in `@metaobjectsdev/runtime-web` and `@metaobjectsdev/tanstack`) serializes a typed filter object back to a bracketed qs URL.

### Source-aware objects + projections (Project E)

`source` is a top-level metadata type describing where an object's data lives.
There is ONE subtype — **`source.rdb`** (the v2 paradigm, ADR-0007) — and
read-only-ness comes from **`@kind`**: `table` (writable, the default) vs
`view` / `materializedView` / `storedProc` / `tableFunction` (read-only).
The physical name is the **kind-matching alias** (`@table` / `@view` / …,
ADR-0018), never `@name`.

> The pre-v2 `source.dbTable` / `source.dbView` subtypes are **RETIRED** and no
> longer load. Multi-source objects use `@role` (exactly one `primary`).

**Authoring a projection.** A read-only derived representation is
**`object.projection`**, not an entity: an `object.entity`'s primary source must
be a writable `@kind`, so an entity whose only source is a view is
`ERR_ENTITY_PRIMARY_SOURCE_READONLY` (ADR-0028 B4b). Its fields are
`extends`-bound or `origin`-derived, and its identity extends the base entity's.

```jsonc
{ "object.projection": {
    "name": "ProgramSummary",
    "children": [
      { "source.rdb": { "@kind": "view", "@view": "v_program_summary" }},
      { "field.string": { "name": "title", "extends": "Program.title" }},
      { "field.int": { "name": "weekCount", "children": [
        { "origin.aggregate": {
            "@agg": "count", "@of": "Week.id", "@via": "Program.weeks" }}
      ]}},
      { "identity.primary": { "name": "pk", "extends": "Program.pk" }}
    ]
}}
```

**`origin`** subtypes: `passthrough`, `aggregate`, `collection`, `computed`,
`first` (`base` is the abstract root). Origins drive view DDL. The four assembly
origins live on `object.projection` only.

**Source-aware codegen dispatch:**
- Projection (read-only `@kind` only) → read-only Zod, read-only routes (GET list
  + GET by id; every write verb answers `405 {"error":"method_not_allowed"}`),
  read-only hooks.
- Write-through (`@role:primary` table + `@role:replica` view) → mutations target
  the table, reads route through the view. The table may be inherited: an entity that extends
  a saved entity and adds only the view writes through its base's table mapping.
- Vanilla entity → standard behavior.

Gated end-to-end by `fixtures/api-contract-conformance/projection/` (view-only)
and `.../write-through/` (table + replica view).

**Column and table naming** is `naming` in `.metaobjects/config.json` (ADR-0058), read by every port: `columns` `snake_case` (default) | `literal` | `kebab-case` | `pascal` (upper-cases the first letter only) | a name the application registered (ADR-0058 Amendment 1), `tables` `snake_case` (default) | `literal`. Generators read it as `ctx.columnNamingStrategy` (set from the loaded root); `metaobjects.config.ts` no longer takes it.

### Currency (Project F)

`field.currency` declares "this column stores money as integer minor units."

```jsonc
{ "field.currency": {
    "name": "priceCents",
    "@currency": "USD",
    "children": [
      { "view.currency": { "@locale": "en-US" }}
    ]
}}
```

**Storage:** integer minor units (cents for USD, yen for JPY). Wire format is unchanged from `long`. Server never formats currency; all formatting is client-side via `Intl.NumberFormat`.

**Runtime imports** (browser-safe sub-paths):

```tsx
import { formatCurrency, parseCurrency } from "@metaobjectsdev/runtime-web";
import { CurrencyInput } from "@metaobjectsdev/react";
```

**Cross-language ports** must preserve the wire contract: integer minor-unit storage, `@currency` (ISO 4217), `@locale` (BCP 47) attrs.

### TanStack codegen + metadata-driven grids (Project B)

`@metaobjectsdev/codegen-ts-tanstack` ships two generators:

- `tanstackQuery()` — emits `<Entity>.hooks.ts` per entity (5 hooks: `useEntity`, `useEntities`, `useCreate/Update/Delete<Entity>`).
- `tanstackGrid()` — emits `<Entity>.columns.tsx` per entity with a `layout.dataGrid` child.

**Grid metadata:**

```jsonc
{ "layout.dataGrid": {
    "name": "default",
    "@columns": ["email", "firstName", "subscribed", "createdAt"],
    "@defaultSortField": "createdAt",
    "@defaultSortOrder": "desc",
    "@pageSize": 25
}}
```

**Runtime surface (`@metaobjectsdev/runtime-web` and `@metaobjectsdev/tanstack`)**:
- `<EntityFetcherProvider value={fetcher}>` — supplies the fetcher function.
- `<CellRendererProvider value={{...}}>` — renderer overrides keyed by view subtype.
- `<EntityGrid columns={...} grid={...} data={...} />` — opinionated TanStack Table component.

**Narrowing what emits**: wire only the generators whose output you import, and narrow one with its `filter` option — `filter` is ANDed with the generator's built-in gates, so it can only narrow. There is no `@emit*` metadata attribute for this (`@emitTanstack` / `@emitRoutes` / `@emitForm` / `@emitGrid` / `@emitAngular` were never registered vocabulary — they passed `meta gen` and failed `meta verify`; `meta upgrade --apply` removes them). The one opt-IN, a TPH subtype's own per-subtype grid, widens rather than narrows, so it is a generator option: `tanstackGrid({ tphSubtypeGrids })`, with the same predicate passed to `tanstackGridHook()`.