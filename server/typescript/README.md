# MetaObjects — TypeScript

TypeScript implementation of the MetaObjects standard.

## Packages

| Package | Purpose |
|---|---|
| `@metaobjectsdev/metadata` | Loader, registry, typed views |
| `@metaobjectsdev/codegen-ts` | Code generation (TS targets) |
| `@metaobjectsdev/codegen-ts-react` | React codegen (form-file generator) |
| `@metaobjectsdev/codegen-ts-tanstack` | TanStack hooks + grid codegen |
| `@metaobjectsdev/runtime-ts` | Server-side runtime (Node, Fastify integration) |
| `@metaobjectsdev/runtime-web` (under `client/web/`) | Browser core: currency, filter-qs, fetcher types |
| `@metaobjectsdev/react` (under `client/web/`) | React runtime: `useEntityForm`, `<CurrencyInput>` |
| `@metaobjectsdev/tanstack` (under `client/web/`) | TanStack runtime: `EntityFetcherProvider`, `<EntityGrid>` |
| `@metaobjectsdev/migrate-ts` | Database migration tooling |
| `@metaobjectsdev/sdk` | Programmatic SDK (memory, paths, workspace) |
| `@metaobjectsdev/cli` | The `meta` CLI binary (`init`, `gen`, `migrate`) |

## Getting started

Bun workspace — the workspace root is the **repository root** (run `bun install` there, not here).

Run `bun install` once, at the repo root. `bun test` runs the server suite from this directory;
`bun run typecheck` checks core's workspace from the repo root.

```bash
bun install
bun test
bun run typecheck
```

## CLI

The CLI binary is `meta`:

`meta init` scaffolds a new project, `meta gen` generates code from metadata, and `meta migrate`
handles database migrations:

```bash
meta init
meta gen
meta migrate
```

## Releasing

Publishing these packages to npm: see [docs/RELEASING.md](../../docs/RELEASING.md) — the
RC → smoke-test → promote procedure plus the must-know gotchas (pack with bun, not `npm publish`;
`node scripts/lock-versions.mjs && bun install --frozen-lockfile` after every version bump;
runtime imports must be `dependencies`).

## Project layout in a consumer

```
my-project/
├── metaobjects/             # entity declarations (one file per domain)
│   ├── meta.common.json
│   ├── meta.commerce.json
│   └── ...
├── .metaobjects/            # tool state (gitignored: .gen-state/)
│   ├── config.json
│   └── .gen-state/
└── metaobjects.config.ts    # generator wiring + per-target output
```
