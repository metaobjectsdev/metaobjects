# @metaobjectsdev/cli

The MetaObjects CLI — scaffolds `metaobjects/` + `.metaobjects/`, runs codegen and migrations against MetaObjects metadata.

**Status:** v0.3. TS reference implementation with Projects D–G shipped end-to-end.

**Upgrading from 1.0.x:** see the [1.0 to 1.1 upgrade guide](https://github.com/metaobjectsdev/metaobjects/blob/v1.1.0/docs/features/migrations/upgrading-1.0-to-1.1.md) before you regenerate. It lists every step and change that needs action, per port.

## Install

```bash
bun add -D @metaobjectsdev/cli
```

The SQLite/Turso driver (`@libsql/kysely-libsql`) is an optional peer, because it carries a native binary per platform and libc: `meta init` adds it to a SQLite project's `package.json` (run your package manager's install afterwards), and a project that skipped `init` adds it itself. Without it, a local `file:` URL opens through Node's built-in `node:sqlite` (Node 22.13 or later); a remote `libsql:` URL, or an older Node, stops with the install command for your package manager. Postgres is an optional peer too (install only if you target Postgres):
- SQLite on Node before 22.13, or a remote `libsql:` URL: `bun add -D @libsql/kysely-libsql`
- Postgres: `bun add -D pg`

If a required driver is ever missing, the CLI prints an install command matching your project's package manager (npm / pnpm / yarn / bun, detected from the lockfile).

## Standalone binary (no Node/Bun toolchain to run)

The CLI can be compiled to a **single-file native executable** with [`bun build --compile`](https://bun.sh/docs/bundler/executables). The Bun runtime is embedded in the binary, so the schema operations (`meta migrate` and `meta verify --db`) run on any machine with **no Node or Bun installed** — the same "schema is a standalone tool" packaging as Flyway or Atlas. This lets a non-TS backend (Java, C#, Python, Go, …) adopt MetaObjects' migration + drift-detection layer without bringing in a JS toolchain.

Build the host-target binary:

```bash
bun run build:binary        # → dist/meta (compiled for the build host's OS/arch)
./dist/meta --help
```

The build externalizes two optional Biome WASM backends (`@biomejs/wasm-bundler`, `@biomejs/wasm-web`) that the CLI never loads — the owned-copy comparison uses the Node WebAssembly backend (`@biomejs/wasm-nodejs`), generation runs no formatter, and the native Biome binary is not installed with the CLI.

### Cross-compiling for other platforms

`bun build --compile` cross-compiles by passing `--target`. To build for a platform other than the host, append the target to the `build:binary` invocation:

```bash
bun build ./bin/meta.ts --compile --target=bun-linux-x64   --outfile dist/meta-linux-x64   --external @biomejs/wasm-bundler --external @biomejs/wasm-web
bun build ./bin/meta.ts --compile --target=bun-linux-arm64 --outfile dist/meta-linux-arm64 --external @biomejs/wasm-bundler --external @biomejs/wasm-web
bun build ./bin/meta.ts --compile --target=bun-darwin-arm64 --outfile dist/meta-darwin-arm64 --external @biomejs/wasm-bundler --external @biomejs/wasm-web
bun build ./bin/meta.ts --compile --target=bun-darwin-x64  --outfile dist/meta-darwin-x64  --external @biomejs/wasm-bundler --external @biomejs/wasm-web
bun build ./bin/meta.ts --compile --target=bun-windows-x64 --outfile dist/meta-windows-x64.exe --external @biomejs/wasm-bundler --external @biomejs/wasm-web
```

### SQLite driver inside the binary

The standalone binary uses Bun's built-in **`bun:sqlite`** for the `sqlite` dialect (it ships inside the embedded Bun runtime). The npm/Node distribution uses the `@libsql/kysely-libsql` driver your project declares, or Node's built-in `node:sqlite` for a local file when it declares none. This is automatic — the same `--db file:./app.db --dialect sqlite` flags work in both. (Postgres in the standalone binary still requires the `pg` peer to be resolvable, because `pg` is a native module that `--compile` cannot embed; sqlite is the fully self-contained path.)

Run schema ops from the compiled binary:

```bash
./dist/meta migrate --db file:./app.db --dialect sqlite --slug initial --apply
./dist/meta verify  --db file:./app.db --dialect sqlite    # exit 0 when in sync, 1 on drift
```

(`dist/` is git-ignored — build the binary in CI/release, don't commit it.)

## Quick start

```bash
# 1. Scaffold metaobjects/ + .metaobjects/ + codegen/generators/ + metaobjects.config.ts
#    Codegen is OPT-IN: the scaffolded selection is empty.
meta init

# 2. Author entity metadata
$EDITOR metaobjects/meta.myapp.json    # see .metaobjects/AGENTS.md for format

# 3. Choose your generators. --probe runs each one against YOUR model and reports
#    how many files it would emit, so you can see what your metadata already asks for.
meta gen --list --probe

# 4. Wire the ones you want. The catalog prints the import that runs each generator as
#    shipped; add it to metaobjects.config.ts and call it in `generators: [...]`.
#    What to install is on the structured row only (`install.dev`, `install.runtime`),
#    beside the config keys the generator reads (`configKeys`):
meta gen --list --format json

#    Need to change what one emits? Copy it into your repo and own it. Prints the import
#    to swap in, the entry to wire, and what to install.
meta eject entity

#    Need an output none of them emits (a client, a data dictionary, a search mapping)? Write
#    your own: this scaffolds a working, commented generator and wires it into the config.
meta generator new data-dictionary --scope model

# 5. Generate TS code (config-driven via metaobjects.config.ts)
meta gen

# 4. Diff metadata against your DB and emit migration SQL
meta migrate --db file:./local.db --slug initial
```

## Global options

These apply to every command:

- `--cwd <path>`, `-C <path>` — run as if launched from `<path>` (default: current directory)
- `--format <toon|json|text>` — output format. The default is **TTY-aware**: a human at a terminal gets human-readable `text`, while a pipe or agent gets [TOON](https://github.com/toon-format/toon) (a compact, token-efficient structured format). Pass `--format json` for plain JSON, or force `--format text` when piping but still wanting the human view. Currently honored by `gen` and `migrate`.
- `--help`, `-h` — print help. Bare `meta --help` prints the full command reference; `meta <command> --help` prints focused usage for that command (e.g. `meta migrate --help`).
- `--version`, `-v` — print the CLI version.

Running `meta` with no arguments prints a concise status line (whether a `metaobjects/` directory is present) plus the most relevant next-step commands, rather than the full manual.

**Exit codes:** `0` success (including idempotent no-op runs, such as `meta init` on an initialized project), `1` runtime error (including metadata that does not load, in every command), `2` usage error (bad flag, missing required argument, invalid `--format`). An unknown flag is refused by name with the command's valid flags listed. Under `--format json|toon` stdout carries exactly one document — narration goes to stderr — and `meta verify` and `meta migrate` put their errors in that document too; the other commands print errors on stderr.

## Commands

### `meta init`

Scaffolds `metaobjects/` (visible entity declarations, with a placeholder `meta.common.json`), `.metaobjects/` (hidden tool state: `config.json`, the always-on `AGENTS.md`, `.gitignore`, `.gen-state/`), the `metaobjects-*` skills under `.claude/skills/` (or `--skills-dir`), a root `AGENTS.md` / `CLAUDE.md` import of the always-on file, an **empty** `codegen/generators/` plus its `tsconfig.codegen.json`, and `metaobjects.config.ts` at the repo root. The scaffolded config carries `outputLayout: "package"` — one directory per metadata package, so two objects with one name in two packages are two files. The engine default stays `flat`; delete the line (or set `"flat"`) for the old layout.

**It copies no generators.** It declares one dependency, the SQLite driver, and only in a SQLite project (see [Install](#install)). Codegen is opt-in (ADR-0034 Amendment 2): the scaffolded config carries `generators: []` and a comment pointing at the catalog. `meta gen --list --probe` shows what each generator would emit for your model, with the import line that runs it as shipped; `meta gen --list --format json` adds what to install (`install.dev`, `install.runtime`) and the config keys each generator reads (`configKeys`), which the text listing does not print. Import a generator from its package to use it unchanged; `meta eject <name>...` copies the ones you want to change into `codegen/generators/` — **yours to edit** — and prints the import line to swap in, the entry to add, the install command and any config keys those generators read. `meta gen` runs whatever `generators: [...]` holds: the package's generator where you imported it, your copy where you ejected it.

Flags:
- `--force` — overwrite scaffold files (memory records preserved)
- `--quiet` — suppress next-steps output
- `--print-only` — show what would be created without writing
- `--refresh-docs` — refresh `.metaobjects/AGENTS.md` and the skills after a CLI upgrade
- `--skills-dir <dir>` — install the skills somewhere other than `.claude/skills` (Claude Code's directory), such as `.agents/skills` for assistants that read that; remembered for later refreshes
- `--no-wire-root` — do not add the `.metaobjects/AGENTS.md` import to the root `AGENTS.md` / `CLAUDE.md`
- `--dialect sqlite|postgres|mysql|d1` — the database the project targets. Writes the codegen `dialect`, and `migrate.dialect` in `.metaobjects/config.json` for sqlite, postgres and d1 (`--d1` is `--dialect d1`; a conflicting pair is refused). MySQL is codegen-only: `meta migrate` does not own its schema. Default `sqlite`; the next steps print that dialect's first migration.

### `meta gen [<entity>...]`

Generates TS code (Drizzle schema, Zod validators, query helpers, TanStack Query hooks, etc.) from `metaobjects/` entity metadata. Generator wiring lives in `metaobjects.config.ts`; `meta gen` errors out if that file is missing.

Flags:
- `--dry-run` — preview only: renders and reports what would be written, touching nothing on disk (no output files, no `.gen-state/` snapshot)
- `--no-antipatterns` — suppress the advisory anti-pattern pass (see below)
- `--force` — render and write everything even when nothing changed since the last run; without it a run that matches the stored key renders nothing ([docs/features/cli.md](../../../../docs/features/cli.md#gen-skips-a-run-when-nothing-changed--and---force-runs-it-anyway-adr-0064))

Positional args filter entities by name. All other knobs (`outDir`, `targets`, `dialect`, `dbImport`, `extStyle`, `apiPrefix`, generator list) live in `metaobjects.config.ts`.

On a real write run (not `--dry-run`), `meta gen` also runs an **advisory anti-pattern pass** — the same "verify-as-teacher" scan as `meta verify`. It scans your authored source for hand-rolled aggregates, money-as-float, and `CHECK (... IN (...))` enums and points you at the construct that models them (`origin.aggregate` / `field.currency` / `field.enum`). It emits **warnings only** and never changes the exit code. Opt out with `--no-antipatterns` or `META_NO_ANTIPATTERNS=1`.

### `meta generator new <name>`

Writes a generator of your own — the primary way to get an output MetaObjects does not ship (a client, a service layer, a data dictionary). `codegen/generators/<name>.ts` is a small, commented generator that already runs: it emits one JSON file per unit describing the model, read through the resolving accessors. The command also adds the import and the `<camelName>Generator()` entry to `metaobjects.config.ts` when the config has one literal `generators: [...]`, and otherwise prints the two lines to add. `meta gen` runs it and `meta verify --codegen` gates it with nothing to register; change the emit from there.

Flags:
- `--scope entity|package|model` — one file per object (default), per metadata package, or for the whole model
- `--force` — overwrite an existing `codegen/generators/<name>.ts`
- `--no-wire` — write the file only; print the import and entry to add

A reference generator's name is refused — eject that one instead. Every port's shape, and worked examples to copy, are in the repository guide `docs/recipes/write-your-own-generator.md`.

### `meta types [<query>]`

Searches the metadata vocabulary (types, subtypes, `@attrs`) without loading it all into context — apropos + `kubectl explain` over the live registry. Use it to find the declarative construct for a piece of data logic instead of hand-writing it.

```
meta types relationship                 # subtypes/attrs whose name matches "relationship"
meta types --all money                   # search names AND descriptions ("find by what it does")
meta types --type field --kind subtype   # all field subtypes (terse)
meta types field.enum --detail           # one construct: description + when-to-use + valid @attrs
meta types --type origin --json          # machine-readable subtree
```

`QUERY` is a case-insensitive substring matched on the name (`type.subType` / `@attr`).

Flags:
- `--desc` / `--all` — also match `QUERY` against descriptions + when-to-use guidance (not just names)
- `--kind <type|subtype|attr>` — filter by category (comma-list ok)
- `--type <name>` — scope to one top-level type (e.g. `--type field`)
- `--detail` — drill in: full description, when-to-use, and valid `@attrs`
- `--json` — emit the matching registry subtree verbatim (stable-sorted)
- `--limit <N>` — cap results (default 20; `0` = unlimited)
- `--no-headers` — omit the `N of M`/match-count footer (parse-friendly)

Default output is one terse line per match.

### `meta migrate`

Diffs `metaobjects/` metadata against a live DB and emits paired migration SQL files (per-migration subdirectories with `up.sql` and `down.sql`).

Subcommands `apply-pending` (replay committed migrations, no diff), `status` (read-only: is the database up to date for this code) and `baseline` are documented in [migrations-and-drift.md](../../../../docs/features/migrations-and-drift.md).

Flags:
- `--db <url>` (required or via `$DATABASE_URL` or `.metaobjects/config.json`)
  - Supported schemes: `file:`, `libsql:`, `postgres:`, `postgresql:`
- `--dialect sqlite|postgres|d1` — auto-detected from URL scheme; use `d1` for Cloudflare D1
- `--shadow-db <url>` — Postgres scratch database the expected schema is applied to for `--from-db` / `--apply` drift (also `SHADOW_DATABASE_URL` or `migrate.shadowDatabaseUrl`). Read [How CHECK constraints and expression indexes are compared](../../../../docs/features/migrations-and-drift.md#how-check-constraints-and-expression-indexes-are-compared) for the three paths.
- `--out-dir <path>` (default `./.metaobjects/migrations`)
- `--slug <name>` — required when changes are pending (e.g., `add-user-shipping`)
- `--allow <csv>` — destructive-change permissions: `drop-column,drop-table,type-change,drop-index,drop-fk,drop-check,drop-view,drop-view-cascade,drop-column-read-by-view,adopt-view,nullable-to-not-null,drop-identity-default,drop-unmanaged,drop-comment`
- `--on-ambiguous abort|rename|drop-add` (default `abort`) — non-interactive
- `--rename-table [schema.]old=new` / `--rename-column [schema.]table.old=new` — declare a rename using database table and column names, not metadata names (repeatable), so the migration is `RENAME` instead of drop+add whatever the rename heuristic makes of the names. When renaming a table and one of its columns in the same run, pass `--rename-table` before `--rename-column` and write `--rename-column` with the new table name. A flag that does not apply is refused: it prints the one replacement flag when a new-side model name resolves uniquely, lists dropped and added names to choose from otherwise (including the run's dropped and added tables when `--rename-table` is missing), rejects a duplicate flag, or asks for a two-step migration when the column's shape also changed. See [Renames and populated tables](../../../../docs/features/migrations-and-drift.md#renames-and-populated-tables).
- `--dry-run` — print the SQL pair, write nothing (under `--format json|toon` the pair is the document's `sql` field, so stdout stays one parseable document)
- `--apply` — after writing migration files, immediately apply all pending migrations against the DB (runs `up.sql` for each unapplied entry, tracked in the migration ledger). Mutually exclusive with `--rollback`. Postgres and SQLite only (D1 uses `--apply` to invoke `wrangler d1 migrations apply` instead).
- `--rollback <version>` — roll back applied migrations newer than `<version>` by running their `down.sql` in reverse order, ledger-tracked. Pass an empty string (`--rollback ""`) to roll back everything. Mutually exclusive with `--apply`. Postgres and SQLite only.

**D1-specific flags** (only relevant with `--dialect d1`):
- `--d1 <binding>` — explicit D1 binding from `wrangler.toml` (auto-detected when there's exactly one)
- `--remote` — target remote D1 (default: local)
- `--apply` — invoke `wrangler d1 migrations apply` after writing
- `--yes` — skip the `--remote --apply` 2-second confirmation pause

**Requirements for D1:** `wrangler` >= 3 on PATH (`npm i -D wrangler`).

### `meta schema`

Prints the expected schema the metadata implies, without touching a database: the `CREATE` statements `meta migrate` would write for an empty database (default), or the neutral JSON document with `--as json`. Built the same way as `meta migrate`; reads no database and no snapshot, and writes nothing unless `--out <file>` is given. Use it to hand the schema to a native migration tool.

Flags:
- `--dialect postgres|sqlite|d1` — default: `migrate.dialect`, else the dialect in `metaobjects.config.ts`
- `--as ddl|json` — default `ddl`
- `--out <file>` — write to a file instead of stdout

The JSON document is described in [schema-snapshot-format.md](../../../../docs/features/schema-snapshot-format.md).

### `meta metadata-snapshot`

Writes the project's metadata snapshot: one JSON file with the model, the definition of every type this build knows (your own providers' types included) and facts about the build and the declared environments, for a server that reads snapshots. It sends nothing, does not run `meta verify`, and writes no value from an environment's settings.

Flags:
- `--out <file>` — write to a file instead of stdout
- `--application <name>`, `--organization <name>` — default: the system the project declares, and the organization that owns it. The command line wins; a name neither gives is an error
- `--environment <name>` — the environment the file is about: the short or full name of a declared one, whose purpose, lifespan and owner are added. A name that matches none is an error, except in a project that declares none, where the purpose is recorded as not declared
- `--checks <file>` — add a saved `meta verify --format json` result
- `--repository <name>` — what you call the repository (`acme/shop`), for the `sources` block, which says which file each declaration came from. An address or a token is refused, and so is any name when the top of the repository is not known
- `--repository-root <dir>` — the top of the repository, where there is no `.git`
- `--build <id>`, `--commit <sha>`, `--build-version <v>`, `--built-at <time>` — the build's facts

The file is described in [metadata-snapshot-format.md](../../../../docs/features/metadata-snapshot-format.md).

## Configuration

Two config files, by design:

**`metaobjects.config.ts`** (at repo root) — generator wiring and codegen knobs, type-checked TS. It starts with `generators: []`. Import a stock generator from its package to run it as shipped (`meta gen --list` prints each line):

```ts
import { defineConfig } from "@metaobjectsdev/cli";
import { entityFile, queriesFile, routesFile, namesFile, barrel } from "@metaobjectsdev/codegen-ts/generators";

export default defineConfig({
  outDir: "packages/database/src/generated",
  extStyle: "none",
  dbImport: "../index",
  dialect: "sqlite",
  apiPrefix: "/api",
  generators: [entityFile(), queriesFile(), routesFile(), namesFile(), barrel()],
});
```

To change what one emits, `meta eject <name>` copies it into `codegen/generators/`
(ADR-0034 scaffold-and-own) and prints the local import to put in place of the package
one, for example `import { entityFile } from "./codegen/generators/entity";`. The factory
keeps its name, so nothing else in the config changes.

> `entityFile`, `queriesFile`, `routesFile` and `barrel` were removed from
> `@metaobjectsdev/codegen-ts/generators` at 1.0 and restored in 1.1 (ADR-0034
> Amendment 5). Both the import and an owned copy are supported.

### Multiple output targets

By default every generator writes to `outDir`. To route each generator's output
to a different directory/package — so generated code lands with its runtime
concern — declare named **targets** and point generators at them with `target`:

```ts
import { defineConfig } from "@metaobjectsdev/cli";
// Stock generators, run as shipped. An owned copy (`meta eject`) is wired the same way,
// from "./codegen/generators/<name>".
import { entityFile, queriesFile, routesFile, barrel } from "@metaobjectsdev/codegen-ts/generators";
import { formFile } from "@metaobjectsdev/codegen-ts-react";
import { tanstackQuery, tanstackGrid } from "@metaobjectsdev/codegen-ts-tanstack";

export default defineConfig({
  // The top-level outDir is the implicit "default" target — it holds the entity
  // modules (Drizzle + Zod), so it needs an importBase that other targets use to
  // import them.
  outDir: "packages/database/src/generated",
  importBase: "@acme/database/generated",
  dbImport: "../index",
  dialect: "sqlite",
  outputLayout: "package",
  apiPrefix: "/api",

  targets: {
    // routes run on the server; import db from the database package
    api: { outDir: "apps/api/src/generated", dbImport: "@acme/database" },
    // hooks/forms/grids run in the browser
    web: { outDir: "apps/web/src/generated" },
  },

  generators: [
    entityFile(), queriesFile(), barrel(),     // → default (entity-module) target
    routesFile({ target: "api" }),
    formFile({ target: "web" }),
    tanstackQuery({ target: "web" }),
    tanstackGrid({ target: "web" }),
  ],
});
```

A **target** is `{ outDir, importBase?, outputLayout?, dbImport? }`. `outputLayout`
and `dbImport` fall back to the top-level values; `importBase` does not inherit (it
is each target's own identity). Generators with no `target` use the implicit
`default` target (the top-level `outDir`).

**How cross-target imports resolve.** Every generated artifact imports the entity
module (queries, routes, hooks, columns, forms). When a generator's target differs
from the entity-module target (the one holding `entityFile()` output), that import
is emitted as an **extension-less package path** built from the entity-module
target's `importBase` — e.g. `@acme/database/generated/acme/commerce/Program` —
instead of a relative `./Program`. Same-target imports stay relative and honor
`extStyle`. The entity-module target therefore **must** set `importBase` whenever
any generator routes elsewhere (the runner errors with a fix-it message otherwise),
and the package it lives in must expose those modules via its `exports` map (e.g.
`"./generated/*": "./src/generated/*.ts"`).

With no `targets` and no per-generator `target`, output is byte-identical to a
single-`outDir` project.

**`.metaobjects/config.json`** — static project state parseable by non-TS tooling:

```json
{
  "schema_version": 1,
  "pending_in_git": true,
  "confidence_thresholds": { "pending_promote": 0.8, "drift_warn": 0.7 },
  "sources": [],
  "extract": {},
  "migrate": {
    "outDir": "./.metaobjects/migrations",
    "databaseUrl": "file:./local.db",
    "onAmbiguous": "abort",
    "allow": []
  }
}
```

For D1 projects, the `migrate` block instead looks like:

```jsonc
{
  "migrate": {
    "dialect": "d1",
    "d1": { "binding": "DB", "remote": false, "autoApply": false }
  }
}
```

Precedence for `meta migrate`: CLI flag > env var (`DATABASE_URL` only) > `.metaobjects/config.json` > built-in default.

### Metadata sources (`sources`)

`sources` is the single authority on **where metadata lives**. Every read command
(`gen`, `migrate`, `verify`, `export`, `metadata-snapshot`) resolves it. When the key is absent or
empty — which is what `meta init` scaffolds — it takes its default value, the
`metaobjects/` directory beside the config, so existing projects are unaffected.

```jsonc
"sources": [
  { "path": "metaobjects" },                        // a directory, relative to this config
  { "path": "../model/src/main/resources/metadata" }, // a sibling module — read IN PLACE
  { "path": "vendor/model/meta.catalog.json" }      // a single file
]
```

- A relative `path` resolves against the directory holding this `.metaobjects/`
  folder, never against the ambient cwd. A directory is walked recursively for
  `.json` / `.yaml` / `.yml`, skipping `_pending/`.
- **`sources` is a set** — reordering it cannot change what resolves, and two entries
  may overlap.
- A `path` that does not exist is an error (`ERR_SOURCE_UNRESOLVED`), never a silent
  skip.
- `{ "resource": "…" }` and `{ "package": "…" }` parse but do not resolve yet
  (`ERR_SOURCE_KIND_UNSUPPORTED`). The file is validated **strictly**, so a
  misspelled key is a load error rather than a silently ignored extra.

**Discovery.** The CLI walks **up** from the working directory (`--cwd` moves the
start) for the nearest `.metaobjects/config.json` — nearest wins — and stops after a
directory containing `.git`, so a checkout never adopts a parent checkout's config.

### Output scope (`scope`)

```jsonc
"scope": {
  "include": ["acme::billing::**", "acme::common::*"],
  "exclude": ["acme::billing::internal::**"]
}
```

Patterns match an object's fully-qualified name (`<package>::<Name>`). `*` matches
within **one** segment and never crosses `::`; a segment that is exactly `**` matches
**one or more** whole segments; everything else is literal; absent/empty `include`
means everything; `exclude` applies after `include`; matching is case-sensitive.

**The collection always loads in full — `scope` filters output, never input.** It
applies to `meta gen` and to `meta verify --codegen` (which regenerates under the
same scope, so a scoped `gen` is not reported as drift). The documentation generators are
not scoped: the model pages, the api reference, the agent pages and the site document the
whole loaded collection, whatever `scope` says. `meta export` and
`meta metadata-snapshot` are deliberately **not** scoped — they write the whole loaded collection. `meta gen
<Entity>` arguments intersect with `scope`; both must pass.

The TypeScript-only per-generator `filter` function is unchanged and remains the
escape hatch for predicate-shaped filtering.

### Per-command scope (`migrate.scope`)

```jsonc
"migrate": {
  "outDir": "./.metaobjects/migrations",
  "scope": ["acme::billing::**"]
}
```

An include-only array of the same patterns, for a database this project **shares with
another owner**. Tables and views whose declaring object falls outside it are neither
created nor dropped — they leave the expected schema *and* are suppressed on the
actual side — and `meta migrate` prints how many it left alone. `meta verify --db`
reports them as out-of-scope instead of as drift. `meta migrate baseline` is
deliberately unscoped: a `--from-db` baseline has no metadata provenance to scope by.

Declare a `migrate` block only in the project that holds `.metaobjects/migrations/`
and the schema snapshot — that project owns the schema. Run `meta migrate` from that
directory (or point `--cwd` at it): `migrate.scope` comes from the discovered config,
but the rest of the block is read from `.metaobjects/config.json` in the directory the
command runs in.

Full adopter guide, including vendoring for airgapped builds and a worked polyglot
example: [docs/features/metadata-sources.md](../../../../docs/features/metadata-sources.md).

## Metadata format

`.metaobjects/AGENTS.md` (scaffolded by `meta init`) holds the short working loop and rules; the `metaobjects-authoring` skill it points to has the metamodel detail and worked examples. Deeper references:

- `@metaobjectsdev/metadata` [METAMODEL.md](../metadata/METAMODEL.md) — full metaobjects metamodel reference
- `@metaobjectsdev/sdk` [FORGE-METADATA.md](../sdk/FORGE-METADATA.md) — MetaObjects metadata additions

## Not yet shipped

- `meta gen --watch` (dropped) — re-run on demand
- Module-reference DB connections — URL-only
- Reified SDK APIs for adding/promoting descriptive records — hand-edit JSON for now

## License

Apache-2.0.
