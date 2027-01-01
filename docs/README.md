# MetaObjects Documentation

This directory is the user-facing entry point to MetaObjects: the feature reference
(what the metamodel can express, and what each language port emits for it) and the
per-port quickstarts (how to install, wire, generate, and use the output).

If you are a developer adopting MetaObjects, start with your language's quickstart
under [`ports/`](ports/). If you are an LLM helping a developer adopt it, the feature
files under [`features/`](features/) are the source of truth — each file is
self-contained and shows the same `Author` entity across all five ports (TS / Java /
Kotlin / C# / Python) so you can copy-paste cross-port without context-switching.
The sixth port, Rust, is not yet in those `Author` side-by-sides; see
[`ports/rust.md`](ports/rust.md).

**Upgrading from 1.4.0 to 1.4.1?** Start at
[`features/migrations/upgrading-1.4.0-to-1.4.1.md`](features/migrations/upgrading-1.4.0-to-1.4.1.md).
**Upgrading from 1.3.x to 1.4?** Start at
[`features/migrations/upgrading-1.3-to-1.4.md`](features/migrations/upgrading-1.3-to-1.4.md):
the steps in order and every change that needs action, per port.
**Upgrading from 1.0.x to 1.1?** Start at
[`features/migrations/upgrading-1.0-to-1.1.md`](features/migrations/upgrading-1.0-to-1.1.md).

## Layout

```
docs/
├── README.md                    # this file
├── CONFORMANCE.md               # inverse index: fixture → feature doc + per-port pass status
├── features/                    # one file per metamodel feature — see `ls docs/features/`
│                                 # for the definitive, always-current list; as of this
│                                 # writing:
│   ├── entities.md
│   ├── source-kinds.md
│   ├── relationships.md
│   ├── field-types.md
│   ├── templates-and-payloads.md
│   ├── loaders.md
│   ├── migrations-and-drift.md
│   ├── fixed-rows.md                # rows every environment needs (statuses, countries, texts): one file, loaded by migrate, checked by verify
│   ├── schema-snapshot-format.md    # the expected schema as JSON: what `meta schema --as json` prints and migrate commits
│   ├── metadata-snapshot-format.md  # one application's model, vocabulary and build facts in one file, for a server that reads snapshots (ADR-0071)
│   ├── migrations/                  # per-version migration guides (upgrading-1.4.0-to-1.4.1.md for 1.4.0 → 1.4.1; upgrading-1.3-to-1.4.md for 1.3.x → 1.4; upgrading-1.0-to-1.1.md for 1.0.x → 1.1)
│   ├── api-contract.md          # cross-port REST contract (the universal browser client speaks it)
│   ├── keeping-lists-small.md   # drop-downs, totals, refreshes, list limits, proxy compression, and application requirements
│   ├── abstracts-and-inheritance.md # abstract: true + extends: — author-side shape reuse
│   ├── extending-with-providers.md  # custom metamodel subtypes/attrs via MetaDataTypeProvider
│   ├── yaml-authoring.md
│   ├── cli.md                       # CLI command matrix across all six ports
│   ├── language-differences.md      # what differs by language: Node for the schema, list defaults, error bodies, names, data access
│   ├── codegen-concepts.md          # declarative template-codegen scopes (perEntity/perPackage/perModel; TypeScript adds the docs-view scopes)
│   ├── codegen-data-shapes.md       # the neutral template data dict shared cross-port
│   ├── downstream-metadata-decisions.md # guidance for adopters extending the metamodel
│   ├── semantic-modelling.md        # how to shape vocabulary of your own: type, subtype, generator and configuration
│   ├── generated-mutations.md       # generated POST/PATCH mutation surface
│   ├── image-upload.md              # view.image form control (TS-web)
│   ├── ui-catalog.md                # UI catalog and component maps (TS-web)
│   ├── screens-shared-file.md       # Shared screen file (`defineScreens`, `Place`, `webOpen`, `GridState`, `PartState`, `words`; TS-web)
│   ├── screens-pages.md             # Whole pages: list page, record page, drawer, tabs, addresses (`webScreens()`; TS-web)
│   ├── screens-target-guide.md      # How to implement screens in another framework (five points + target test kit)
│   ├── metadata-sources.md          # where metadata comes from: sources, scope, discovery
│   ├── metadata-dependencies.md     # building on a metadata model published elsewhere (FR-023)
│   ├── tenancy.md                   # keeping each customer's rows apart: the `tenancy` setting (TypeScript, ADR-0072)
│   ├── audit.md                     # who changed what: the `audit` library, its generator (preview) and `@appendOnly` objects
│   ├── settings.md                  # .metaobjects/settings.json: platform, product, size and secret store, layered (TypeScript, ADR-0070)
│   ├── deployments.md               # generate a Docker Compose, systemd, Railway or Cloudflare deployment, for an app in any language
│   ├── libraries.md                 # reusable declared design you opt into, a layer at a time (FR-043)
│   ├── reporting.md                 # dimensions, measures, segments, reports: vocabulary and load rules (FR-044)
│   ├── business-rules.md            # operations, permission names and lifecycles: vocabulary, load rules, verify checks (ADR-0066)
│   ├── contract-emitters.md         # the contract-schema and openapi generators: JSON Schema and OpenAPI for the REST contract (FR-022)
│   ├── cube-export.md               # the cube-model generator: reporting vocabulary as Cube data-model files (FR-044)
│   ├── docs-view.md                 # the docs view (explorer.json): the port-neutral facts every docs page reads, built from the loaded model
│   ├── explorer-data.md             # the docs view's inputs: the verify ledger rows, manifest provenance, routes, export --effective
│   ├── explorer-site.md             # the model explorer site docsSiteFile() builds from explorer.json
│   ├── metadata-driven-runtime.md   # one grid, one form and one route mount for every entity, read from the loaded metadata (TypeScript example, measured)
│   ├── target-naming.md             # per-target field naming (@column, @fileKey, @envName) and file value formats (@fileFormat, @fileListFormat)
│   ├── own-your-codegen.md          # scaffold-and-own generator ownership (ADR-0034)
│   ├── end-of-turn-check.md         # Claude Code runs verify --codegen when it finishes (opt-in, every port)
│   └── stability-labels.md          # which pieces are stable, preview or experimental today (a list of facts, no promise)
└── ports/                       # one file per language/framework port
    ├── typescript.md
    ├── typescript-client.md     # browser-side TS (React, TanStack, Angular, codegen pairs)
    ├── java.md
    ├── kotlin.md
    ├── csharp.md
    ├── python.md
    └── rust.md                  # the Rust port: loader, validation, prompt render and reply parser, cargo meta (init/gen/verify/eject) and its generators, the service stack included
```

If this list and `ls docs/features/` ever disagree, trust the directory listing —
this tree is documentation, not the source of truth.

## When to read which

| You want to … | Read |
|---|---|
| Pick a language and ship a small CRUD app | [`ports/<lang>.md`](ports/) |
| Know what behaves differently per language (Node for migrations, list defaults, validation errors, field names, data access) | [`features/language-differences.md`](features/language-differences.md) |
| Understand what `object.entity`, `source.rdb`, `template.prompt` mean | [`features/`](features/) |
| Compare what TS vs Java vs Kotlin vs C# vs Python emit for the same metadata | any [`features/*.md`](features/) — every feature shows all five ports side-by-side (Rust: not yet — see [`ports/rust.md`](ports/rust.md)) |
| Author metadata in YAML instead of JSON | [`features/yaml-authoring.md`](features/yaml-authoring.md) |
| Point the toolchain at metadata that lives somewhere other than `metaobjects/`, or scope what a project generates and migrates | [`features/metadata-sources.md`](features/metadata-sources.md) |
| Generate the files that deploy an app in any language: Docker Compose, systemd, Railway or Cloudflare (needs Node to generate) | [`features/deployments.md`](features/deployments.md) |
| Say which platform, product, size and secret store a deployment uses, layered from a shared estate file (`.metaobjects/settings.json`, TypeScript) | [`features/settings.md`](features/settings.md) |
| Build on a metadata model another repository publishes (`dependencies`, `meta deps sync`, overlay/extend across the boundary) | [`features/metadata-dependencies.md`](features/metadata-dependencies.md) |
| Adopt a design MetaObjects already ships — users/groups/roles, an LLM trace envelope — instead of authoring it (`libraries`, `meta eject <library>`) | [`features/libraries.md`](features/libraries.md) |
| Serve several customers from one database and keep their rows apart (the `tenancy` setting, TypeScript) | [`features/tenancy.md`](features/tenancy.md) |
| Let someone act on one record and refuse them another (`api.rowCheck`, TypeScript) | [`features/api-contract.md`](features/api-contract.md#one-record-at-a-time-apirowcheck-adr-0073) |
| Record who changed what, with the values before and after (the `audit` library, preview) | [`features/audit.md`](features/audit.md) |
| Record what the system is supposed to do, and stop agents reviving retired features | [`features/requirements.md`](features/requirements.md) |
| Link requirements to your own concepts (rule numbers, tools, jobs, policies) and prove each with a test | [`recipes/link-requirements-to-your-own-concepts.md`](recipes/link-requirements-to-your-own-concepts.md) |
| Declare what the application does: named commands and queries, who may run them, and the allowed moves of a status field (`api.operational`, `operation.*`, `transition.action`; load-time checked, with a rules gate in `verify`) | [`features/business-rules.md`](features/business-rules.md) |
| Declare what a dashboard groups by and counts (`dimension`, `measure`, `segment`, `object.report`; load-time checked; a view-backed report becomes a SQL view served by a generated read-only list route and a TypeScript list hook) | [`features/reporting.md`](features/reporting.md) |
| Download a report as CSV, JSON or XML (`?format=`, the `report-export` generator, its cap and null forms) | [`features/reporting.md`](features/reporting.md#exporting-a-report) |
| Move existing Zod, Drizzle or Pydantic models into the model, and prove the generated types match before you switch | [`features/adopting-existing-models.md`](features/adopting-existing-models.md) |
| Keep Prisma as the ORM, with `schema.prisma` generated from the model and gated by `verify` (TypeScript) | [`recipes/prisma.md`](recipes/prisma.md) |
| Publish the API as JSON Schema or OpenAPI, and check a change against the last release | [`features/contract-emitters.md`](features/contract-emitters.md), [`recipes/check-api-against-last-release.md`](recipes/check-api-against-last-release.md) |
| Map one logical field name to different database, file, env, or wire names (`@column`, `@fileKey`, `@fileFormat`, `@fileListFormat`) | [`features/target-naming.md`](features/target-naming.md) |
| Generate zero-dependency TypeScript codecs for local JSON, JSON Lines, and `key=value` files and wire Node file I/O + Bash/`jq` validation | [`recipes/read-and-write-record-files.md`](recipes/read-and-write-record-files.md) |
| Restyle the generated forms, grids, and screens with your own components (`componentMap`; TypeScript) | [`features/ui-catalog.md`](features/ui-catalog.md) |
| Configure a web app's shared screen file (`defineScreens`, `Place`, `webOpen`, `GridState`, `PartState`, `words`, catalog v1 parts; TypeScript) | [`features/screens-shared-file.md`](features/screens-shared-file.md) |
| Get whole pages for your entities: a list page, a record page, a side drawer, related-list tabs and their addresses (`webScreens()`, `routeFetcher`; React) | [`features/screens-pages.md`](features/screens-pages.md) |
| Implement MetaObjects screens in another UI framework (the five target points, reference + Angular examples, and target test kit) | [`features/screens-target-guide.md`](features/screens-target-guide.md) |
| Order events, history replacement, live updates, and browser tests for hand-written screens around generated lists and forms | [`recipes/screen-events.md`](recipes/screen-events.md) |
| Export the reporting vocabulary to Cube (`cube-model`: cubes, joins, rollups; the `cube` lane that checks it against a real Cube) | [`features/cube-export.md`](features/cube-export.md) |
| Build the data a model explorer reads (the docs view, `explorer.json`, from the loaded model, `meta verify --format json`, the generated-file manifest and the routes) | [`features/docs-view.md`](features/docs-view.md), [`features/explorer-data.md`](features/explorer-data.md) |
| Send an application's metadata to a server that does not have its code, your own types included (the metadata snapshot file; read in TypeScript) | [`features/metadata-snapshot-format.md`](features/metadata-snapshot-format.md) |
| Build the model explorer site: what the software does, the model map, requirement pages, the matrix, trace and gaps (`docsSiteFile()`) | [`features/explorer-site.md`](features/explorer-site.md) |
| Wire prompt construction (FR-004) | [`features/templates-and-payloads.md`](features/templates-and-payloads.md) |
| Share a metadata shape across multiple instances (abstracts, `extends:`) | [`features/abstracts-and-inheritance.md`](features/abstracts-and-inheritance.md) |
| Decide how to model a domain of your own (what is a type, a subtype or an attribute; what belongs in the generator or in configuration and not in the model) | [`features/semantic-modelling.md`](features/semantic-modelling.md) |
| Add a custom metamodel subtype or attribute to a downstream project | [`features/extending-with-providers.md`](features/extending-with-providers.md) + [`recipes/extending-metaobjects-with-providers.md`](recipes/extending-metaobjects-with-providers.md) |
| Wire the universal browser client (React + TanStack, or Angular 18) to any backend | [`ports/typescript-client.md`](ports/typescript-client.md) (see [§Angular 18](ports/typescript-client.md#angular-18) for the Angular tier) + [`features/api-contract.md`](features/api-contract.md) |
| Keep drop-downs, totals, and refreshes from loading whole tables, know who compresses HTTP answers, and copy the two traffic requirements | [`features/keeping-lists-small.md`](features/keeping-lists-small.md) |
| Know which feature is supported in which port today | the capability matrix in the root [`README.md`](../README.md) or the per-port "Capability snapshot" table |
| See which conformance fixtures gate each feature (and which port passes which) | [`CONFORMANCE.md`](CONFORMANCE.md) |
| See a worked, non-toy model end to end (projections, value objects, TPH, prompt payloads on one runnable spine) | [`../examples/advanced-modeling/`](../examples/advanced-modeling/) |
| Serve and render every entity from the loaded metadata instead of generating a route, grid and form per entity (TypeScript; one grid and one form component, measured against the generators, with what it cannot do) | [`features/metadata-driven-runtime.md`](features/metadata-driven-runtime.md), [`../examples/dynamic-grid/`](../examples/dynamic-grid/) |
| Compare MetaObjects with a do-it-yourself stack on the same app (drift scenarios, self-measured scorecard) | [`../examples/head-to-head/`](../examples/head-to-head/) |
| Read the canonical spec (target-agnostic) | [`../spec/`](../spec/) |
| Start a new app, or see MetaObjects on a small one with no database (a file store, a TypeScript server and a browser page) | [`recipes/small-app-file-store.md`](recipes/small-app-file-store.md) |
| Find a release recipe (Cloudflare D1, etc.) | [`recipes/`](recipes/) |
| Keep drizzle-kit migrations while MetaObjects owns the model | [`recipes/drizzle-kit-migrations.md`](recipes/drizzle-kit-migrations.md) |
| Put generated routes behind your own auth (Fastify, Hono, `expose`) | [`recipes/guarding-generated-routes.md`](recipes/guarding-generated-routes.md) |
| Show that your `meta verify` CI gate actually fails on drift | [`recipes/prove-your-gate-fails.md`](recipes/prove-your-gate-fails.md) |
| Use a code-graph or code-search indexer on a MetaObjects repository | [`recipes/code-graph-indexers.md`](recipes/code-graph-indexers.md) |
| See the deeper design rationale for a feature | [`superpowers/specs/`](superpowers/specs/) |

## Conventions used in these docs

- **Named example.** Every feature file uses an `Author` entity in the `acme::blog`
  package, with `id` (long), `name` (string, required), and `bio` (string, optional).
  Stable across files so you can cross-reference behavior without re-loading
  unrelated context.
- **Both authoring formats shown.** Canonical JSON (the on-disk interchange) and
  sigil-free YAML (the AI-first authoring front-end, [ADR-0006](../spec/decisions/ADR-0006-ai-first-yaml-authoring.md)).
- **Generated output shown per port.** TS / Java / Kotlin / C# / Python. If a port
  doesn't yet support a feature, the section says so explicitly with a pointer to
  the port's roadmap.
- **Code blocks are complete.** No "rest omitted" — drop into a fresh project and run.

## See also

- Root [`README.md`](../README.md) — capability matrix and project status across ports
- [`../spec/roadmap.md`](../spec/roadmap.md) — release direction and the feature index (status lives in GitHub issues labelled `FR`; see [`ROADMAP-PROCESS.md`](ROADMAP-PROCESS.md))
- [`../spec/decisions/`](../spec/decisions/) — ADRs for cross-cutting contracts
- [`../fixtures/`](../fixtures/) — cross-language conformance corpora (metamodel,
  YAML, render, verify, persistence)
