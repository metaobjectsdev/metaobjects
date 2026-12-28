// ADR-0021 D3 — stable-name generator registry.
//
// Generators are identified by a STABLE string id (e.g. `entity`, `routes`,
// `render-helper`) rather than by a language-specific factory import. The id is
// the cross-port contract: the same logical generator carries the same stable
// name in every port. This module is the discoverability + identity surface
// behind `meta gen --list`.
//
// It is ADDITIVE. The existing `defineConfig({ generators: [entityFile(), ...] })`
// factory-array config keeps working unchanged — the registry powers `--list`
// and a stable identity, it does not replace the config path.
//
// **This is a SLICE, not the whole catalog.** `codegen-ts` cannot import
// `codegen-ts-react` / `codegen-ts-tanstack` (dependency direction), so those two
// packages export their own slices and the CLI unions all three
// (`cli/src/lib/catalog.ts`). Set equality against the cross-port manifest is a
// property of the COMPOSED catalog and is asserted there; this package's own
// conformance test can only check one direction — no rogue names.
//
// Tiering (ADR-0020):
//   - "native"  — idiomatic per-port emission: what this port's generated code is.
//   - "neutral" — language-neutral pages that describe the MODEL the same way in every
//                 port (`docs`, `requirements`, `agent-docs`, `metamodel-docs`,
//                 `docs-site`). A description of the output, not a door: every entry,
//                 either tier, runs when the project's `generators` list declares it, and
//                 only then (ADR-0034 Amendment 9).

import type { MetaRoot } from "@metaobjectsdev/metadata";
import type { Generator } from "./generator.js";
import type { MetaobjectsGenConfig } from "./metaobjects-config.js";
import { REFERENCE_GENERATOR_NAMES } from "./reference-templates.js";
import {
  entityFile,
  queriesFile,
  routesFile,
  barrel,
  callableFile,
  routesFileHono,
  namesFile,
  rulesNamesFile,
  contractTypes,
  plainContracts,
  reportExport,
  promptRender,
  outputParser,
  extractor,
  outputPrompt,
  renderHelper,
  apiDocsFile,
  templateGenerator,
  traceHelperFile,
  sharedModelFile,
  requirementTests,
  iamPolicyFile,
  securityTests,
  auditEvents,
  requirementsFile,
  agentDocsFile,
  metamodelDocsFile,
  docsSiteFile,
  screenMapFile,
  cubeModel,
  jsonSchemaFile,
  openApiFile,
  prismaSchemaFile,
  nodeSqliteQueriesFile,
  schemaModuleFile,
  serviceFile,
  serviceRoutesFile,
  serviceRoutesHonoFile,
  apiClientFile,
} from "./generators/index.js";

export type GeneratorTier = "native" | "neutral";

/**
 * The seven layers a generator can belong to — the axis an adopter SELECTS BY.
 *
 * Cross-port: `layer` is gated by every port's registry-conformance test against
 * `fixtures/generator-registry-conformance/registry.json`, exactly as `tier` is, so a
 * polyglot agent groups the catalog by the same words everywhere.
 *
 * Seven, not ten. The first four are app-shape decisions a builder makes, and `service` (ADR-0067
 * §5.6) the one between persistence and the transport: the operations a route, a job or an agent
 * tool calls, each write in one transaction. `docs` holds the
 * pages written about the model and the code; `capability` holds the ones the MODEL has already made — nobody
 * picks `prompt-render` by browsing a taxonomy, they pick it because they declared a
 * `template.prompt`, which `meta gen --list --probe` reports with a real file count. A
 * layer with one member does no grouping work, so do not split `capability` to tidy it.
 */
export const GENERATOR_LAYERS = [
  "model",
  "persistence",
  "service",
  "api",
  "client",
  "docs",
  "capability",
] as const;
export type Layer = (typeof GENERATOR_LAYERS)[number];

/**
 * The framework a generator's OUTPUT targets. Absent = framework-neutral.
 *
 * Exclusivity is an ADVISORY and only on the `api` layer (spec §8a): `routes` and
 * `routes-hono` emit to different paths, so wiring both is legal and silently produces
 * two HTTP surfaces — worth a warning, never an error, because migrating between them is
 * legitimate. There is NO general per-layer rule: `@metaobjectsdev/tanstack` peers on
 * `react`, so `form` (react) + `hooks`/`grid` (tanstack) is the intended composition.
 */
export type GeneratorFramework = "fastify" | "hono" | "react" | "tanstack";

export interface GeneratorRegistryEntry {
  /** Stable, cross-port-consistent id. Equals the registry map key. */
  name: string;
  /**
   * Catalog discriminator. Today every entry is a generator; FR-043 adds
   * `kind: "library"` rows to the same table rather than building a parallel one.
   */
  kind: "generator";
  /** The selection axis — see {@link GENERATOR_LAYERS}. Gated cross-port. */
  layer: Layer;
  /** One-line (no newline) human description for `--list`. */
  description: string;
  /** "native" = idiomatic per-port output; "neutral" = language-neutral model pages. */
  tier: GeneratorTier;
  /** Constructs the generator with sensible defaults. Calling it must not throw. */
  factory: () => Generator;
  /**
   * The name this generator's factory is exported under from its package's public
   * factory module — `@metaobjectsdev/codegen-ts/generators` for this package, the
   * package root for the framework packages. It is what an adopter imports to run the
   * generator as shipped, so `meta gen --list` prints it.
   *
   * Resolved, not trusted: a gate imports that module and requires a function under this
   * name whose generator carries the same implementation name as {@link factory}'s.
   */
  factoryExport: string;
  /** Optional one-line options summary for `--list`. */
  options?: string;
  /** The framework this generator's OUTPUT targets. Absent = framework-neutral. */
  framework?: GeneratorFramework;
  /**
   * Stable names whose emitted output THIS generator's output imports.
   *
   * Resolved, not trusted: a gate dry-runs every generator, resolves each emitted
   * RELATIVE import back to whichever generator emits that path, and asserts the result
   * is a subset of this list — so a generator that quietly starts depending on `entity`
   * cannot ship claiming it depends on nothing.
   */
  requires?: readonly string[];
  /** Optional run-aware narrowing of {@link requires} for `warnUnsatisfiedRequires`; static catalog/eject still read `requires`. */
  requiresForRun?: (ctx: {
    generator: Generator;
    generators: readonly Generator[];
    root: MetaRoot;
  }) => readonly string[];
  /**
   * The `@metaobjectsdev` runtime packages the EMITTED code imports.
   *
   * PLURAL, against the design's first sketch, because the emitted code is: an
   * `output-parser` module imports `@metaobjectsdev/metadata`, `/render` AND
   * `/runtime-ts`, and a `hooks` module imports `/runtime-web` and `/tanstack`. A
   * singular field would have forced two of the three to go undeclared, which is the
   * exact under-declaration the gate exists to catch. Resolved, not trusted — the
   * emitted files are read back and every `@metaobjectsdev` import must appear here.
   */
  runtimePackages?: readonly string[];
  /**
   * Third-party packages the EMITTED code imports.
   *
   * Per generator rather than derived from {@link runtimePackages}, because
   * `@metaobjectsdev/runtime-ts`'s peers are a union (drizzle-orm, fastify, hono, kysely,
   * zod) — deriving per package would tell someone ejecting `entity` to install both
   * Fastify and Hono. Version RANGES are read from the runtime package's own
   * `peerDependencies`, never written here. Gated the same way `requires` is.
   */
  runtimePeers?: readonly string[];
  /**
   * Config keys this generator reads. Typed against the real config so a renamed key
   * breaks the build instead of going quietly stale — the same "resolved, not trusted"
   * doctrine as `requires`, obtained here for free from the type system.
   */
  configKeys?: readonly (keyof MetaobjectsGenConfig)[];
  /** True iff this package ships a `src/reference/<name>.ts` for `meta eject`. */
  ejectable: boolean;
  /** Optional one-line note shown under the entry in `--list`. */
  note?: string;
}

/** True iff this package ships a copyable reference template for `name`. */
function ejectable(name: string): boolean {
  return (REFERENCE_GENERATOR_NAMES as readonly string[]).includes(name);
}

// The `template` generator is a PRIMITIVE: callers supply { name, walk,
// template }. For registry identity + `--list` we expose a no-op default so the
// factory constructs a valid Generator without throwing; real use passes opts
// via the config factory-array path.
function templatePrimitive(): Generator {
  return templateGenerator({
    name: "template",
    template: "",
    walk: () => [],
  });
}

export const generatorRegistry: Record<string, GeneratorRegistryEntry> = {
  // ----- model ------------------------------------------------------------
  entity: {
    name: "entity",
    kind: "generator",
    layer: "model",
    description: "Per-entity Drizzle table + typed model module (the entity module).",
    tier: "native",
    factory: () => entityFile(),
    factoryExport: "entityFile",
    options: "filter?, target?",
    requires: [],
    runtimePackages: ["@metaobjectsdev/runtime-ts"],
    runtimePeers: ["drizzle-orm", "zod"],
    configKeys: ["dialect", "extStyle", "outputLayout",
      "pluralizeCollections", "collectionNameOverrides", "providedEnumModule", "apiPrefix"],
    ejectable: ejectable("entity"),
  },
  names: {
    name: "names",
    kind: "generator",
    layer: "model",
    description: "Per-entity physical database name constants (table/view, schema, columns).",
    tier: "native",
    factory: () => namesFile(),
    factoryExport: "namesFile",
    options: "filter?, target?",
    ejectable: ejectable("names"),
  },
  "rules-names": {
    name: "rules-names",
    kind: "generator",
    layer: "model",
    description: "Per-package rules name constants: lifecycle states and transitions, derived commands, operations, permissions and business errors.",
    tier: "native",
    factory: () => rulesNamesFile(),
    factoryExport: "rulesNamesFile",
    options: "filter?, target?",
    ejectable: ejectable("rules-names"),
  },
  "contract-types": {
    name: "contract-types",
    kind: "generator",
    layer: "model",
    description: "Contract types with no persistence mapping: read, create and update shapes, operation inputs and outputs, and the wire error bodies.",
    tier: "native",
    factory: () => contractTypes(),
    factoryExport: "contractTypes",
    options: "filter?, target?",
    requires: [],
    runtimePeers: ["zod"],
    ejectable: ejectable("contract-types"),
  },
  "plain-contracts": {
    name: "plain-contracts",
    kind: "generator",
    layer: "model",
    description: "Contracts with no run-time dependency: an interface and a parse<Name>() validator per shape, enforcing the rules the Zod schemas do.",
    tier: "native",
    factory: () => plainContracts(),
    factoryExport: "plainContracts",
    options: "filter?, target?",
    requires: [],
    ejectable: ejectable("plain-contracts"),
  },
  barrel: {
    name: "barrel",
    kind: "generator",
    layer: "model",
    description: "Single index.ts re-exporting every generated entity module.",
    tier: "native",
    factory: () => barrel(),
    factoryExport: "barrel",
    options: "target?",
    requires: ["entity"],
    configKeys: ["extStyle"],
    ejectable: ejectable("barrel"),
  },

  // ----- persistence ------------------------------------------------------
  queries: {
    name: "queries",
    kind: "generator",
    layer: "persistence",
    description: "Per-entity typed query helpers (findById/create/...).",
    tier: "native",
    factory: () => queriesFile(),
    factoryExport: "queriesFile",
    options: "filter?, target?",
    requires: ["entity"],
    // zod: a TYPE-only import — the create inputs are `z.input` of the entity's create schema.
    runtimePeers: ["drizzle-orm", "zod"],
    configKeys: ["dialect", "extStyle", "pluralizeCollections", "collectionNameOverrides"],
    ejectable: ejectable("queries"),
  },
  "prisma-schema": {
    name: "prisma-schema",
    kind: "generator",
    layer: "persistence",
    description:
      "A Prisma schema (schema.prisma) for the model's tables, and schema.checks.sql for the CHECK constraints Prisma cannot declare, for a project that keeps Prisma as its ORM. Under orm: \"prisma\", entity writes the types and Zod schemas with no Drizzle table.",
    tier: "native",
    factory: () => prismaSchemaFile(),
    factoryExport: "prismaSchemaFile",
    options: "provider?, fileName?, header?, checks?, filter?, target?",
    // The schema imports nothing; Prisma itself is the project's own dependency.
    requires: [],
    runtimePackages: [],
    runtimePeers: [],
    configKeys: ["dialect", "orm"],
    ejectable: ejectable("prisma-schema"),
  },
  "node-sqlite-queries": {
    name: "node-sqlite-queries",
    kind: "generator",
    layer: "persistence",
    description:
      "The functions queries writes, as plain SQL over a node:sqlite DatabaseSync the caller passes in (<Entity>.sqlite.ts, and one shared node-sqlite-support.ts), for a package that ships with no added runtime dependency. Adds count<Plural>, find<Entity>By<Key>, upsert<Entity>By<Key>, import<Entity> (for generated keys), onBadRow skipping, and allFields: true for server-side filtering and sorting on every non-secret stored column without a limit cap. SQLite only.",
    tier: "native",
    factory: () => nodeSqliteQueriesFile(),
    factoryExport: "nodeSqliteQueriesFile",
    options: "filter?, target?, allFields?",
    // Each module declares its own types and imports only node:sqlite's, so it stands alone.
    requires: [],
    runtimePackages: [],
    runtimePeers: [],
    configKeys: ["dialect", "extStyle", "pluralizeCollections", "collectionNameOverrides"],
    ejectable: ejectable("node-sqlite-queries"),
  },
  "schema-module": {
    name: "schema-module",
    kind: "generator",
    layer: "persistence",
    description:
      "The model's SQLite DDL as one importable module (schema-module.ts: SCHEMA_SQL, SCHEMA_TABLES, and SCHEMA_VIEWS when there are views), the text `meta schema --dialect sqlite` prints, so a shipped package can create its own tables in an empty database. It imports nothing. SQLite only.",
    tier: "native",
    factory: () => schemaModuleFile(),
    factoryExport: "schemaModuleFile",
    options: "package?, file?, prefix?, target?",
    requires: [],
    runtimePackages: [],
    runtimePeers: [],
    configKeys: ["dialect"],
    ejectable: ejectable("schema-module"),
  },

  // ----- service ----------------------------------------------------------
  service: {
    name: "service",
    kind: "generator",
    layer: "service",
    description:
      "The service layer (ADR-0067): one module per package, a function per derived list, get, create, update and delete, each write in one transaction with the declared write rules.",
    tier: "native",
    factory: () => serviceFile(),
    factoryExport: "serviceFile",
    options: "filter?, runtimeImport?, target?, interactiveTransactions?",
    requires: ["entity", "contract-types"],
    runtimePackages: ["@metaobjectsdev/runtime-ts"],
    runtimePeers: ["drizzle-orm", "zod"],
    configKeys: ["dialect", "extStyle", "outputLayout", "pluralizeCollections", "collectionNameOverrides"],
    ejectable: ejectable("service"),
  },

  // ----- api --------------------------------------------------------------
  "contract-schema": {
    name: "contract-schema",
    kind: "generator",
    layer: "api",
    description:
      "JSON Schema 2020-12 for the model's wire shapes (<Name>.schema.json, .create, .update), or one self-contained structured-output schema per object with profile: \"strict\". Faithful to the REST contract and the wire setting.",
    tier: "neutral",
    factory: () => jsonSchemaFile(),
    factoryExport: "jsonSchemaFile",
    options: "profile?, filter?, target?",
    // The files import nothing, and a validator is whatever the reader already has.
    requires: [],
    runtimePackages: [],
    runtimePeers: [],
    configKeys: [],
    ejectable: ejectable("contract-schema"),
  },
  openapi: {
    name: "openapi",
    kind: "generator",
    layer: "api",
    description:
      "One OpenAPI 3.1 document for the generated REST surface: the routes, the filter, sort and paging parameters, the error envelope, and the wire shapes as components.",
    tier: "neutral",
    factory: () => openApiFile(),
    factoryExport: "openApiFile",
    options: "title?, version?, description?, servers?, securitySchemes?, security?, expose?, filter?, target?",
    // The document imports nothing. It reads the routes generators' `expose` when they are wired,
    // and does not need them: another port's routes answer the same contract.
    requires: [],
    runtimePackages: [],
    runtimePeers: [],
    configKeys: ["apiPrefix"],
    ejectable: ejectable("openapi"),
  },
  routes: {
    name: "routes",
    kind: "generator",
    layer: "api",
    description: "Per-entity Fastify CRUD routes (drizzle-fastify mountCrudRoutes).",
    tier: "native",
    factory: () => routesFile(),
    factoryExport: "routesFile",
    options: "filter?, target?",
    framework: "fastify",
    requires: ["entity"],
    runtimePackages: ["@metaobjectsdev/runtime-ts"],
    runtimePeers: ["fastify"],
    configKeys: ["dbImport", "apiPrefix", "dialect", "extStyle", "outputLayout"],
    ejectable: ejectable("routes"),
  },
  "service-routes": {
    name: "service-routes",
    kind: "generator",
    layer: "api",
    description: "A thin Fastify transport per package over the service layer: each route parses, calls one operation and sends its result.",
    tier: "native",
    factory: () => serviceRoutesFile(),
    factoryExport: "serviceRoutesFile",
    options: "filter?, runtimeImport?, target?",
    framework: "fastify",
    requires: ["service", "contract-types"],
    runtimePackages: ["@metaobjectsdev/runtime-ts"],
    runtimePeers: ["fastify"],
    configKeys: ["apiPrefix", "extStyle", "outputLayout"],
    ejectable: ejectable("service-routes"),
  },
  "service-routes-hono": {
    name: "service-routes-hono",
    kind: "generator",
    layer: "api",
    description: "A thin Hono transport per package over the service layer: the service-routes routes on a Hono app.",
    tier: "native",
    factory: () => serviceRoutesHonoFile(),
    factoryExport: "serviceRoutesHonoFile",
    options: "filter?, runtimeImport?, target?",
    framework: "hono",
    requires: ["service", "contract-types"],
    runtimePackages: ["@metaobjectsdev/runtime-ts"],
    runtimePeers: ["hono"],
    configKeys: ["apiPrefix", "extStyle", "outputLayout"],
    ejectable: ejectable("service-routes-hono"),
  },
  "api-client": {
    name: "api-client",
    kind: "generator",
    layer: "client",
    description:
      "A typed fetch client per api.operational: one method per declared operation at the route the service serves, answering the contract types' output or typed error body; base URL and bearer token from the API's address and credential variables.",
    tier: "native",
    factory: () => apiClientFile(),
    factoryExport: "apiClientFile",
    options: "filter?, target?",
    // The client imports the contract types and calls fetch: no runtime package, no framework.
    requires: ["contract-types"],
    runtimePackages: [],
    runtimePeers: [],
    configKeys: ["apiPrefix", "extStyle", "outputLayout"],
    ejectable: ejectable("api-client"),
  },
  "routes-hono": {
    name: "routes-hono",
    kind: "generator",
    layer: "api",
    description: "Per-entity Hono CRUD routes (runtime-ts/hono mountCrudRoutes).",
    tier: "native",
    factory: () => routesFileHono(),
    factoryExport: "routesFileHono",
    options: "filter?, target?",
    framework: "hono",
    requires: ["entity"],
    runtimePackages: ["@metaobjectsdev/runtime-ts"],
    runtimePeers: ["hono"],
    configKeys: ["dbImport", "apiPrefix", "dialect", "extStyle"],
    ejectable: ejectable("routes-hono"),
  },

  "report-export": {
    name: "report-export",
    kind: "generator",
    layer: "api",
    description:
      "Per-report export module (CSV, JSON and XML writers over a served object.report's derived fields) plus one shared writer module per project; wires the ?format= branch into the report list routes.",
    tier: "native",
    factory: () => reportExport(),
    factoryExport: "reportExport",
    options: "maxRows?, xmlNulls?, csvBom?, filter?, target?",
    // Imports nothing: the emitted modules import only each other. The route files import the
    // per-report module, and the mount helper takes it, so a project wires this beside `routes`
    // or `routes-hono`.
    requires: [],
    configKeys: ["extStyle", "outputLayout"],
    ejectable: ejectable("report-export"),
    note: "standalone, never implied by a library; routes emit the ?format= branch only when it is wired.",
  },

  // ----- docs -------------------------------------------------------------
  // Each writes to the `docs` target unless its `target` option names another, and is refused
  // when `targets` declares none (ADR-0034 Amendment 9).
  "api-docs": {
    name: "api-docs",
    kind: "generator",
    layer: "docs",
    description:
      "Per-entity/template SDK API reference (the generated code's API, human + agent forms).",
    tier: "native",
    factory: () => apiDocsFile(),
    factoryExport: "apiDocsFile",
    options: "subDir?, modelBaseUrl?, modelSurface?, filter?, target?",
    ejectable: ejectable("api-docs"),
  },
  requirements: {
    name: "requirements",
    kind: "generator",
    layer: "docs",
    description: "The requirement ledger as requirements.toon, for tools; people read it in the explorer (docs-site).",
    tier: "neutral",
    factory: () => requirementsFile(),
    factoryExport: "requirementsFile",
    options: "outDir?, target?",
    ejectable: ejectable("requirements"),
    note: "a project that declares no requirement.* node gets no file.",
  },
  "agent-docs": {
    name: "agent-docs",
    kind: "generator",
    layer: "docs",
    description: "Pages written for a coding agent working in the project: the schema, the UI surface and the requirements.",
    tier: "neutral",
    factory: () => agentDocsFile(),
    factoryExport: "agentDocsFile",
    options: "subDir?, schema?, target?",
    ejectable: ejectable("agent-docs"),
  },
  "metamodel-docs": {
    name: "metamodel-docs",
    kind: "generator",
    layer: "docs",
    description: "The reference of the built-in metamodel: every type, subtype and attribute this build registers, by provider.",
    tier: "neutral",
    factory: () => metamodelDocsFile(),
    factoryExport: "metamodelDocsFile",
    options: "subDir?, target?",
    ejectable: ejectable("metamodel-docs"),
  },
  "docs-site": {
    name: "docs-site",
    kind: "generator",
    layer: "docs",
    description: "The browsable HTML site of the model: navigation, search, a page per package and per object, ER diagrams.",
    tier: "neutral",
    factory: () => docsSiteFile(),
    factoryExport: "docsSiteFile",
    options: "prompts?, subDir?, title?, stamp?, target?",
    ejectable: ejectable("docs-site"),
    note: "its builder stays packaged; `meta eject docs-site` copies the site's templates and assets into codegen/docs-site/.",
  },
  "screen-map": {
    name: "screen-map",
    kind: "generator",
    layer: "docs",
    description: "Standalone SVG diagram of every screen place and move (hand pages marked, steps inside their page, free arrows grey, written arrows colored).",
    tier: "neutral",
    factory: () => screenMapFile(),
    factoryExport: "screenMapFile",
    options: "subDir?, fileName?, title?, target?",
    ejectable: ejectable("screen-map"),
  },

  // ----- capability -------------------------------------------------------
  // Not chosen by browsing this list — chosen because the MODEL already asks for
  // them. `meta gen --list --probe` reports a real file count per entry.
  callable: {
    name: "callable",
    kind: "generator",
    layer: "capability",
    description: "Per-entity callable/service surface wrapping the query helpers.",
    tier: "native",
    factory: () => callableFile(),
    factoryExport: "callableFile",
    options: "filter?, target?",
    requires: ["entity"],
    runtimePeers: ["drizzle-orm"],
    ejectable: ejectable("callable"),
  },
  "prompt-render": {
    name: "prompt-render",
    kind: "generator",
    layer: "capability",
    description: "Per-template prompt-render helper over the render engine.",
    tier: "native",
    factory: () => promptRender(),
    factoryExport: "promptRender",
    options: "filter?, target?",
    // ADR-0056: the handles take each payload value object's OWN interface, which entityFile() emits.
    requires: ["entity"],
    runtimePackages: ["@metaobjectsdev/render"],
    ejectable: ejectable("prompt-render"),
  },
  "output-parser": {
    name: "output-parser",
    kind: "generator",
    layer: "capability",
    description: "Per-template response parser: a strict parse<Name> / safeParse<Name> for a reply that is bare JSON in the @responseRef shape, plus a tolerant extractLenient<Name>WithLoader(root, text) for a raw model reply (prose, code fences) that reports per field instead of throwing on a bad reply; it throws only when root does not declare the response value object.",
    tier: "native",
    factory: () => outputParser(),
    factoryExport: "outputParser",
    options: "filter?, target?",
    // ADR-0056: the strict parse returns the response value object's OWN interface (entityFile()).
    requires: ["entity"],
    runtimePackages: ["@metaobjectsdev/metadata", "@metaobjectsdev/render", "@metaobjectsdev/runtime-ts"],
    runtimePeers: ["zod"],
    ejectable: ejectable("output-parser"),
  },
  extractor: {
    name: "extractor",
    kind: "generator",
    layer: "capability",
    description: "Per-template typed extract<Name> helper: tolerant recovery of the typed response from dirty model text; throws only when a @required field is lost.",
    tier: "native",
    factory: () => extractor(),
    factoryExport: "extractor",
    options: "filter?, target?",
    requires: ["entity", "output-parser"],
    runtimePackages: ["@metaobjectsdev/metadata", "@metaobjectsdev/render"],
    ejectable: ejectable("extractor"),
  },
  "output-prompt": {
    name: "output-prompt",
    kind: "generator",
    layer: "capability",
    description: "Per-template output-format prompt fragment generator.",
    tier: "native",
    factory: () => outputPrompt(),
    factoryExport: "outputPrompt",
    options: "filter?, target?",
    runtimePackages: ["@metaobjectsdev/render"],
    ejectable: ejectable("output-prompt"),
  },
  "render-helper": {
    name: "render-helper",
    kind: "generator",
    layer: "capability",
    description: "Per-template.output render helper (document/email typed wrappers).",
    tier: "native",
    factory: () => renderHelper(),
    factoryExport: "renderHelper",
    options: "filter?, target?",
    // ADR-0056: the helper takes the payload value object's OWN interface (entityFile()).
    requires: ["entity"],
    runtimePackages: ["@metaobjectsdev/render"],
    configKeys: ["extStyle"],
    ejectable: ejectable("render-helper"),
  },
  template: {
    name: "template",
    kind: "generator",
    layer: "capability",
    description: "Generic Mustache template primitive (walk + template → files).",
    tier: "native",
    factory: () => templatePrimitive(),
    factoryExport: "templateGenerator",
    options: "name, walk, template, format?, filter?, provider?, target?",
    ejectable: ejectable("template"),
  },
  "trace-helper": {
    name: "trace-helper",
    kind: "generator",
    layer: "capability",
    description:
      "Per-entity typed record<Entity>/call<Entity> trace helpers (extract + buildLlmCallRow + persist; LlmCallBase-derived entities only), plus the llm-call.ts call loop they use.",
    tier: "native",
    factory: () => traceHelperFile(),
    factoryExport: "traceHelperFile",
    options: "outDir?, target?",
    // ADR-0056: typed by the request/response value objects' OWN interfaces (entityFile()).
    requires: ["entity"],
    // What the emitted `<Entity>.trace.ts` imports. The `call<Entity>` half's call loop is
    // `llm-call.ts`, written into the project by this generator, not a package (ADR-0024
    // Amendment 2).
    runtimePackages: [
      "@metaobjectsdev/metadata",
      "@metaobjectsdev/render",
      "@metaobjectsdev/runtime-ts",
    ],
    ejectable: ejectable("trace-helper"),
  },
  "requirement-tests": {
    name: "requirement-tests",
    kind: "generator",
    layer: "capability",
    description: "Per-requirement test stub, one per requirement.functional claim in the ledger.",
    tier: "native",
    factory: () => requirementTests(),
    factoryExport: "requirementTests",
    options: "filter?, grain?, target?",
    ejectable: ejectable("requirement-tests"),
  },
  "security-tests": {
    name: "security-tests",
    kind: "generator",
    layer: "capability",
    description:
      "Generated HTTP security test suite proving 401 with no actor, 403 without permission, non-401/403 with exact permission, 400 limit_too_large above maxLimit, and route inventory against an adopter-owned harness.",
    tier: "native",
    factory: () => securityTests(),
    factoryExport: "securityTests",
    options: "harnessImport?, framework?, expose?, surface?, filter?, path?, target?",
    requires: [],
    runtimePackages: [],
    runtimePeers: [],
    configKeys: ["apiPrefix", "extStyle"],
    ejectable: ejectable("security-tests"),
  },

  "audit-events": {
    name: "audit-events",
    kind: "generator",
    layer: "capability",
    description:
      "The write hook that records who changed what in the audit library's table (audit/db): one row for each write of the generated services, in the write's own transaction.",
    tier: "native",
    factory: () => auditEvents(),
    factoryExport: "auditEvents",
    options: "omit?, runtimeImport?, target?",
    // It writes through the audit table's module, and joins the services' write hook.
    requires: ["entity", "service"],
    runtimePackages: ["@metaobjectsdev/runtime-ts"],
    runtimePeers: ["drizzle-orm"],
    configKeys: ["dialect", "extStyle", "outputLayout", "timestampMode", "pluralizeCollections", "collectionNameOverrides"],
    ejectable: ejectable("audit-events"),
  },
  "iam-policy": {
    name: "iam-policy",
    kind: "generator",
    layer: "capability",
    description:
      "The policy the generated services and routes ask, answered from the iam library's tables (iam/db), and the list of every permission the model asks about, with a seed and a check for the permission table.",
    tier: "native",
    factory: () => iamPolicyFile(),
    factoryExport: "iamPolicyFile",
    options: "target?",
    // The policy queries the tables the entity modules declare.
    requires: ["entity"],
    runtimePackages: [],
    runtimePeers: ["drizzle-orm"],
    configKeys: ["dialect", "extStyle"],
    ejectable: ejectable("iam-policy"),
  },
  "cube-model": {
    name: "cube-model",
    kind: "generator",
    layer: "capability",
    description: "Cube data model files (model/cubes/*.yml, model/views/*.yml) for the reporting vocabulary: cubes, joins, dimensions, measures, segments, a rollup per served report and a view per served @spine report.",
    tier: "native",
    factory: () => cubeModel(),
    factoryExport: "cubeModel",
    options: "dialect?, filter?, target?",
    // The emitted YAML imports nothing: Cube reads it from its own project.
    requires: [],
    runtimePackages: [],
    runtimePeers: [],
    configKeys: ["dialect"],
    ejectable: ejectable("cube-model"),
  },
  "shared-model": {
    name: "shared-model",
    kind: "generator",
    layer: "capability",
    description:
      "FR-023: a publisher's flattened shared-model artifact + manifest for a consumer's `meta deps sync`.",
    tier: "native",
    // `name`/`include` are required at run time (an empty include matches
    // everything, so a placeholder here constructs without throwing — real use
    // always supplies both, same as `template`'s templatePrimitive() above).
    factory: () => sharedModelFile({ name: "shared-model", include: [] }),
    factoryExport: "sharedModelFile",
    options: "name, include, exclude?, files?, version?, target?",
    ejectable: ejectable("shared-model"),
  },
};

/** All registry entries, native first then neutral, alphabetical within tier. */
export function listGenerators(): GeneratorRegistryEntry[] {
  const entries = Object.values(generatorRegistry);
  const byName = (a: GeneratorRegistryEntry, b: GeneratorRegistryEntry) =>
    a.name.localeCompare(b.name);
  return [
    ...entries.filter((e) => e.tier === "native").sort(byName),
    ...entries.filter((e) => e.tier === "neutral").sort(byName),
  ];
}

/** Resolve a generator entry by its stable id, or undefined if unknown. */
export function getGenerator(id: string): GeneratorRegistryEntry | undefined {
  return generatorRegistry[id];
}
