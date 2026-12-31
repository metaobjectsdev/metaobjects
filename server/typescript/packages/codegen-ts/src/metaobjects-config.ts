import type { SchemaConventions } from "@metaobjectsdev/migrate-ts";
import { physicalNamingRemovedMessage, type MetaDataTypeProvider, type MetaObject, type NamingFunction } from "@metaobjectsdev/metadata";
import { physicalNamingGuideUrl } from "@metaobjectsdev/metadata/release-docs";
import type { RoutesExpose } from "./routes-expose.js";
import type { Generator } from "./generator.js";
import type { ExtStyle } from "./render-context.js";
import { DEFAULT_OUTPUT_LAYOUT, type OutputLayout, type ResolvedTarget } from "./import-path.js";
import { generatorRegistry } from "./generator-registry.js";
import { normalizeTimestampMode } from "./dialect-module.js";
import { OTHER_LANGUAGES_GENERATORS } from "./port-gaps.generated.js";

/**
 * A config `generators` entry. Either a typed generator (the primary, fully
 * typed form — `entityFile()`) OR a STABLE-NAME STRING resolved via the
 * {@link generatorRegistry} (e.g. `"entity"`). The string form is the
 * cross-port-consistent selection mechanism (matches C#/Python
 * `--generators entity,routes`); it always uses the generator's DEFAULT
 * options. Adopters needing options use the factory form.
 *
 * ADR-0021 #1 (TS parity).
 */
export type GeneratorSpec = Generator | string;

/** The closed set of codegen dialects. `d1` is deliberately absent: it is a `meta migrate` transport. */
export const CODEGEN_DIALECTS = ["sqlite", "postgres", "mysql"] as const;

/**
 * The SQL dialect generated code targets. `mysql` is codegen + runtime only: `meta migrate`
 * does not own a MySQL schema (ADR-0015), so the adopter writes the DDL.
 */
export type Dialect = (typeof CODEGEN_DIALECTS)[number];

/**
 * Refuse a `dialect` that is not one of {@link CODEGEN_DIALECTS}. Without this an unknown value
 * (most often `"d1"`) fell through to the Postgres branch of every dialect switch and emitted
 * `pgTable` code that cannot run on the target database, with no diagnostic.
 */
export function assertCodegenDialect(dialect: unknown): asserts dialect is Dialect | undefined {
  if (dialect === undefined || (CODEGEN_DIALECTS as readonly unknown[]).includes(dialect)) return;
  const valid = CODEGEN_DIALECTS.map((d) => `"${d}"`).join(", ");
  const shown = typeof dialect === "string" ? `"${dialect}"` : String(dialect);
  const d1Hint =
    dialect === "d1"
      ? ` Cloudflare D1 is SQLite: set \`dialect: "sqlite"\` in metaobjects.config.ts. "d1" names only the \`meta migrate\` transport (\`migrate.dialect\` in .metaobjects/config.json, \`--dialect d1\`), which drives Wrangler; code generation has no separate D1 output, so a "d1" here would otherwise have been generated as Postgres.`
      : "";
  throw new Error(`invalid codegen dialect ${shown} in metaobjects.config.ts; expected one of: ${valid}.${d1Hint}`);
}

/**
 * The ORM the application uses (#479). `drizzle` (the default): the entity module carries the
 * Drizzle tables and the DB layer. `prisma`: the schema is `schema.prisma`, written by the
 * `prisma-schema` generator, so every target is contract-only by default (Zod schemas and
 * types, the `runtime: false` path) and the generators that write Drizzle code are refused.
 */
export const ORMS = ["drizzle", "prisma"] as const;
export type Orm = (typeof ORMS)[number];
export const ORM_DRIZZLE: Orm = "drizzle";
export const ORM_PRISMA: Orm = "prisma";

/**
 * The generators whose output is Drizzle code: the queries, the routes over them and the
 * stored-procedure wrappers. `orm: "prisma"` refuses them by these stable names.
 */
export const DRIZZLE_BOUND_GENERATORS = ["queries", "routes", "routes-hono", "callable"] as const;

/** Re-exported from metadata so codegen-ts consumers see one canonical type. */
export type { ColumnNamingStrategy, MetaDataTypeProvider } from "@metaobjectsdev/metadata";
export type { ExtStyle };
export type { OutputLayout };
export type { ResolvedTarget };

/** The implicit target synthesized from top-level config (outDir/outputLayout/dbImport). */
export const DEFAULT_TARGET_NAME = "default";

/** User-facing per-target output config. */
export interface TargetConfig {
  outDir: string;
  importBase?: string;
  outputLayout?: OutputLayout;
  dbImport?: string;
  /**
   * Whether this target emits server runtime bindings. Defaults to `true` (a full
   * server package: Drizzle tables/views + the DB layer). Set `false` for a
   * contract-only target — Zod schemas + inferred TS types only, no `drizzle-orm`
   * / `runtime-ts` import — e.g. a shared wire-contract package consumed by a web
   * client with no database. See {@link ResolvedTarget.runtime}. Under `orm: "prisma"` it
   * defaults to `false`, and `true` is refused.
   */
  runtime?: boolean;
}

/**
 * Module specifier(s) for externally-PROVIDED named types (`@provided: true` on an
 * abstract package-level `field.enum` or on an `object.value`). Either:
 *  - a single module specifier string applied to every package (e.g. `"@your-app/types"`), or
 *  - a map keyed by declaring metadata package (e.g. `{ "acme::common": "@acme/money", "acme::geo": "@acme/geo" }`).
 */
export type ProvidedModuleConfig = string | Readonly<Record<string, string>>;

/** Subset of MetaobjectsGenConfig surfaced to generators via GenContext. */
export interface ResolvedGenConfig {
  outDir: string;
  extStyle: ExtStyle;
  dbImport: string;
  dialect: Dialect;
  /** "package" (default, R63) — files placed in a sub-path derived from each object's metadata package; "flat" — all files in outDir. */
  outputLayout?: OutputLayout;
  /** Whether the OPT-IN Hono routes generator (routesFileHono) is active in the
   *  run — aggregated by the runner from the suite's `provides.routes` (framework "hono") declarations.
   *  api-docs reads this to AUTO-DETECT whether to document the Hono CRUD surface
   *  (it otherwise mirrors the default Fastify-only suite). Undefined ⇒ false. */
  includeHonoRoutes?: boolean;
  /** Whether a generator in the run writes the `<Entity>.ts` entity modules (the suite's
   *  `provides.entityModule` declarations, or an `entity-file` by name). api-docs documents the model,
   *  its Zod schemas and its `relations()` only then. Undefined ⇒ documented. */
  includeEntityModule?: boolean;
  /** Whether a generator in the run writes the `<Entity>.queries.ts` modules (the suite's
   *  `provides.queries` declarations, or a `queries-file` by name). api-docs documents the query
   *  helpers only then. Undefined ⇒ documented, which is what a caller that is not a run
   *  (a thin docs entrypoint) wants. */
  includeQueries?: boolean;
  /** Likewise for the Fastify REST routes: a routes generator that mounts them (`provides.routes`
   *  on a non-Hono generator, or a `routes-file` by name). Undefined ⇒ documented. */
  includeRestRoutes?: boolean;
  /** Whether a service transport generator (`service-routes` or `service-routes-hono`) is active in the run. */
  includeServiceRoutes?: boolean;
  /** Whether the `iam` policy generator (`iam-policy`) is active in the run; `security-tests` then
   *  writes the policy's tests too. */
  includeIamPolicy?: boolean;
  /** The `expose` option the run's routes generators were built with (`runRoutesExpose`), per
   *  routes surface, for the api reference to document only the verbs they mount. Absent documents all five. */
  routesExpose?: RoutesExpose;
  /** §A6 — whether the OPT-IN names generator (namesFile) is active in the run,
   *  aggregated by the runner from the suite's `provides.names` declarations. A generator that
   *  wants to REFERENCE `<Entity>Names` reads this to know the artifact will exist:
   *  the names generator is opt-in under ADR-0034 scaffold-and-own, so an
   *  unconditional import would break every project that has not enabled it.
   *  Undefined ⇒ false. Templates read the same fact off `RenderContext.includeNames`,
   *  which the runner sets from this same aggregation. */
  includeNames?: boolean;
  /** Whether the `report-export` generator is active in the route file's target (aggregated from
   *  the suite's `provides.reportExport` declarations). A report's routes mount the `?format=` branch, and
   *  import the `<Report>.export` module, only when this is true. Undefined => false. */
  includeReportExport?: boolean;
  /** Whether the `report-export` generator is active in ANY target of the run: the same fact for a
   *  generator that describes the routes from a target of its own. Undefined => false. */
  reportExportInRun?: boolean;
  /** Whether an export generator in ANY target of the run writes `obj`'s export module. */
  exportsListInRun?: (obj: MetaObject) => boolean;
  /** Whether any CLIENT UI generator (form, hook, grid, columns) is active in the
   *  run — aggregated by the runner from the suite's `provides.uiTier` declarations.
   *  `agent/ui.md` reads this to decide whether a UI tier exists to describe;
   *  a metadata predicate can only say a UI *could* be generated. Undefined ⇒ false. */
  includeUiTier?: boolean;
  /** Whether `includeUiTier` came from the config rather than from the marker
   *  aggregation. An explicit `false` means "no UI anywhere", so `agent/ui.md` skips the
   *  page without advising; an unset key that resolved to `false` still advises.
   *  Set by the runner only. Undefined ⇒ false. */
  includeUiTierExplicit?: boolean;
  /**
   * FR-019 / ADR-0026: the module specifier (or per-package map) from which
   * externally-PROVIDED shared enums (`@provided: true` on an abstract package-level
   * `field.enum`) and `@provided` value objects (`@provided: true` on `object.value`)
   * are imported. MetaObjects emits NO type or file for a provided enum or value
   * object — consuming modules import it from the configured specifier. A bare string
   * applies to every package; a map keys on the declaring metadata package (e.g.
   * `{ "acme::common": "@acme/money" }`). The per-port namespace/module is codegen
   * config, never a metadata attr (ADR-0001). Referencing a provided type whose
   * package has no entry is a codegen-time error.
   */
  providedEnumModule?: ProvidedModuleConfig;
}

/** Default dialect / entity-import when a value-object-only project omits them.
 *  Inert — they are only ever read when DB code is generated, and a project that
 *  would generate DB code is required to set them explicitly (see `runGen`'s guard). */
export const DEFAULT_DIALECT = "sqlite" satisfies Dialect;
export const DEFAULT_DB_IMPORT = "./db";
/** Import-specifier suffix when the config names none: `./x.js`, right for Node ESM + tsc. */
export const DEFAULT_EXT_STYLE: ExtStyle = "js";

/**
 * The user-facing codegen config. `dbImport` / `dialect` are OPTIONAL here (unlike the
 * resolved `ResolvedGenConfig` the generators consume): a value-object-only project
 * (no `object.entity` / `object.projection`) generates zero database / query / route
 * code, so requiring them would be a dead-but-mandatory `tsc` obligation. `runGen`
 * fills inert defaults when they are absent AND the model emits no DB artifacts, and
 * throws a clear error when they are absent but the model DOES emit DB code (#194).
 */
/** `namingStrategies` in `metaobjects.config.ts`: application strategies by name (ADR-0058 Amendment 1). */
export interface NamingStrategies {
  readonly columns?: Readonly<Record<string, NamingFunction>>;
  readonly tables?: Readonly<Record<string, NamingFunction>>;
  /** rc.19 (R57): pluralizers by name, selected by `naming.collections`. */
  readonly collections?: Readonly<Record<string, NamingFunction>>;
}

export interface MetaobjectsGenConfig extends Omit<ResolvedGenConfig, "dbImport" | "dialect" | "extStyle" | "routesExpose" | "reportExportInRun" | "exportsListInRun" | "includeUiTierExplicit" | "includeServiceRoutes" | "includeIamPolicy"> {
  dbImport?: string;
  dialect?: Dialect;
  /** Import-specifier suffix in generated code. Defaults to `"js"` (`./x.js`), which is
   *  right for Node ESM + tsc. Optional because `meta init` scaffolds a config without it,
   *  and that config must pass the scaffolded `tsconfig.codegen.json`. */
  extStyle?: ExtStyle;
  /**
   * Generators to run. Each entry is either a typed generator factory result
   * (`entityFile()`) or a stable-name string (`"entity"`) resolved via the
   * registry. Mixed arrays are allowed (`["entity", routesFile()]`). String
   * entries use the generator's default options. ADR-0021 #1.
   */
  generators: GeneratorSpec[];
  /**
   * Generator categories turned OFF, by stable name (`"queries"`, `"form"`, `"grid"`,
   * `"hooks"`, `"names"` — the names `meta gen --list` prints). An entry named here stays in
   * `generators` with its options, and the run treats it as undeclared: nothing is written for
   * it, and a full `meta gen` removes the files it wrote before (an edited one is kept and
   * named), the same sweep that follows taking an entry out of the list. Delete the name to
   * turn the category back on: the next `meta gen` writes every file again.
   *
   *   generatorsOff: ["queries", "form"]   // nothing imports them yet
   *
   * The unit is the whole category. Narrowing within one (a generator's `filter` option,
   * `meta gen <Entity>`) still works and is never required.
   */
  generatorsOff?: string[];
  /**
   * The project's own schema conventions for `meta migrate`: the names and physical choices
   * for database objects no code addresses (PK/FK constraint names, FK indexes, unique key
   * kind). Wins over a `migrate.conventions` preset name in `.metaobjects/config.json`.
   * Start from a preset: `{ ...efcoreConventions, id: "acme", primaryKeyName: ... }`.
   */
  schemaConventions?: SchemaConventions;
  /**
   * The project's own physical-naming strategies (ADR-0058 Amendment 1), by name. Every `meta`
   * command registers them BEFORE it reads `.metaobjects/config.json`, which then selects one
   * exactly as it selects a built-in: `"naming": { "columns": "<name>" }`. A strategy is a
   * function from a bare metadata name to a physical name; wrapping a built-in is one line:
   * `{ columns: { "pascal-acronyms": (n) => (n === "npi" ? "NPI" : columnNamingStrategy("pascal")(n)) } }`.
   * Column strategies name a field with no `@column`; table rules name a source with no physical
   * name (the entity-name fallback is still pluralized after the rule). A built-in name cannot be
   * replaced. A program that loads the model itself registers with
   * `registerColumnNamingStrategy` / `registerTableNamingRule` from `@metaobjectsdev/metadata`.
   */
  namingStrategies?: NamingStrategies;
  /**
   * Auto-pluralize the Drizzle collection (table) variable name derived from
   * each entity (`AgentConfig` → `agentConfigs`). Defaults to `true`. Set
   * `false` to keep collection vars singular. Per-entity exceptions go in
   * {@link collectionNameOverrides}. Naming is a per-port codegen concern
   * (ADR-0001), so this is config — not a metadata attribute — and carries no
   * cross-port conformance cost.
   */
  pluralizeCollections?: boolean;
  /**
   * Per-entity exact collection-var-name overrides, keyed by the bare entity
   * name. Wins over {@link pluralizeCollections} — the escape hatch for the
   * handful of tables a global rule gets wrong
   * (e.g. `{ AuditLog: "auditLog", LlmTierConfig: "llmTierConfig" }`).
   */
  collectionNameOverrides?: Record<string, string>;
  /**
   * Prepend a module-level client-component directive — `"use client";` — to every
   * generated CLIENT artifact (forms, hooks, grid columns, grid hooks). Defaults to
   * `false`. FR-040 §6.4.
   *
   * **Why this is config and not a metadata attribute.** It is a fact about the
   * adopter's BUNDLER TOPOLOGY, not about the entity — the metamodel contains nothing
   * that could derive it, and every non-TS port would carry a registration it can never
   * dispatch on, which is the `source.rdb @role` mistake that retired four members in
   * 0.21.0. It sits here beside `extStyle` for the same
   * reason `pluralizeCollections` does: a per-port codegen concern (ADR-0001), so
   * config, and no cross-port conformance cost.
   *
   * **Why it defaults to `false`.** The generated form and hook modules genuinely ARE
   * client components, so the directive is a true statement about them — but it is only
   * REQUIRED by frameworks that compile server and client from one tree (React Server
   * Components). Elsewhere it is inert and provokes module-level-directive warnings in
   * some bundlers, so defaulting it on would put noise in every generated UI file for
   * the majority to save the minority one line. The asymmetry that would argue for
   * defaulting on — a runtime error for RSC adopters versus a build warning for
   * everyone else — is what FR-040 itself removed: before it, an RSC adopter had no
   * seam at all; now it is this flag, or `meta eject form` and a one-line prepend.
   *
   * Flipping the default needs EVIDENCE, not a guess about majorities — the standard
   * `extStyle` was held to in 0.20.1, where the default moved because the documented
   * quickstart provably failed under a stock `tsc --init`.
   */
  clientDirective?: boolean;
  /**
   * `true` makes each generated file that needs no form import `@metaobjectsdev/react/record`, so a
   * page that only shows records and lists does not load the form library, whichever bundler builds
   * it. Needs `@metaobjectsdev/react` 1.4.1 or later. Default `false`: imports are unchanged.
   */
  splitFormLibrary?: boolean;
  /**
   * Drizzle timestamp column mode. "string" (default) types timestamp columns as
   * ISO-8601 strings (matches the generated Zod + cross-port wire contract); "date"
   * uses drizzle's native JS-Date mode (for consumers whose hand-written code works
   * with `Date`).
   *
   * **Postgres-only.** Drizzle's sqlite-core `text()` timestamp column has no
   * Date-typed mode (only `pg-core`'s `timestamp()` does), so `"date"` is
   * normalized to `"string"` whenever `dialect: "sqlite"` (which also covers
   * Cloudflare D1 — D1 is sqlite-at-the-SQL-level, see the D1 note in the repo's
   * porting docs). This keeps the option a safe no-op on sqlite/D1 instead of
   * emitting a non-compiling column + a Zod schema disagreeing with it.
   *
   * Date-mode filtering (`?filter[<timestamp>][gte]=...`) IS supported: a
   * `@filterable` `field.timestamp` generated under this mode carries
   * `dateValues: true` in its `FilterAllowlist` rule, and `runtime-ts`'s filter
   * parser coerces the query-string value with `new Date(...)` rather than binding
   * a string against a Date-typed column (a malformed value is rejected as
   * `filter.invalid_value`). `field.date` / `field.time` are unaffected — Drizzle
   * types both as strings under every dialect.
   */
  timestampMode?: "date" | "string";
  /** Path prefix applied to generated route registrations + hook fetch URLs. Defaults to "". */
  apiPrefix?: string;
  /**
   * The directory template refs (`@textRef`, an email part ref) resolve from, relative to
   * the directory this config file sits in (or absolute). Read by `meta verify --templates`
   * and `meta prompt-snapshot`; an explicit `--prompts <dir>` still wins. Unset means
   * `prompts/` under the project root. The same key the Python port reads from
   * `metaobjects.config.yaml`. Nothing here affects codegen.
   */
  templates?: string;
  /**
   * Whether abstract entities (`@isAbstract: true`) emit their shape artifact
   * (the type-only interface / value-object file from the entity-file
   * generator). Defaults to `true`. Instance/write artifacts (forms, CRUD/read
   * hooks, grids) are NEVER emitted for abstract entities regardless of this
   * flag — that invariant lives in `instance-artifacts.ts`. This knob only
   * governs the shape, mirroring the cross-port `emitAbstractShapes` option.
   */
  emitAbstractShapes?: boolean;
  /** `meta verify` / `meta gen` advisory settings. Nothing here affects codegen.
   *  See {@link VerifyConfig}. */
  verify?: VerifyConfig;
  /** Named output destinations. Generators reference one via `target`. */
  targets?: Record<string, TargetConfig>;
  /** importBase for the default target (top-level outDir). */
  importBase?: string;
  /** The application's ORM. Default `"drizzle"`. See {@link ORMS}. */
  orm?: Orm;
  /**
   * Consumer-supplied {@link MetaDataTypeProvider}s. Threaded to `loadMemory`
   * by the CLI's gen/migrate commands so a project can register its own
   * subtypes/attrs (e.g. a `template.toolcall` subtype) without forking the
   * loader. Composed AFTER the default core+forge bundle.
   */
  providers?: readonly MetaDataTypeProvider[];
}

/** MetaobjectsGenConfig after applying defaults. All fields required.
 *  `targets` is Omitted from the base so it can narrow from the user-facing
 *  TargetConfig to the fully-resolved ResolvedTarget (incompatible under
 *  exactOptionalPropertyTypes otherwise). */
export interface NormalizedMetaobjectsGenConfig
  extends Omit<MetaobjectsGenConfig, "targets" | "generators" | "dbImport" | "dialect" | "extStyle"> {
  /** Resolved to a concrete value (the user's, else the inert default). */
  dbImport: string;
  dialect: Dialect;
  extStyle: ExtStyle;
  /** Fully resolved — every string spec has been mapped to its factory result. */
  generators: Generator[];
  pluralizeCollections: boolean;
  collectionNameOverrides: Record<string, string>;
  timestampMode: "date" | "string";
  clientDirective: boolean;
  splitFormLibrary: boolean;
  apiPrefix: string;
  emitAbstractShapes: boolean;
  outputLayout: OutputLayout;
  targets: Record<string, ResolvedTarget>;
}

/**
 * `meta verify` settings. Nothing here changes what codegen emits.
 *
 * This block existed once before, for `verify.testFiles`, and was removed in 0.24.0 with
 * the `@verifiedBy` vocabulary it served. It returns for exactly the reason it was added:
 * the advisory scans carry a list of conventions that is, unavoidably, a guess about
 * someone else's repository. Built-in defaults for the layouts that demonstrably exist,
 * PLUS a project-declared list, is the shape that survives being wrong.
 */
export interface VerifyConfig {
  /**
   * Path globs the "you hand-rolled what MetaObjects models" advisory skips entirely.
   * Relative to the project root, forward-slash, `**` spans separators; a glob matching a
   * directory prunes the whole subtree. ADDS to the built-in exclusions rather than
   * replacing them.
   *
   *   verify: { antiPatternIgnore: ["db/changelog/**", "vendor/sql/**"] }
   *
   * Reach for this when the advisory reports a file you cannot act on — a vendored SQL
   * archive, read-only reference DDL, a migration tool whose naming the built-ins do not
   * recognise. It is deliberately narrower than `--no-antipatterns`: silencing the whole
   * scan to quiet one directory is how a useful advisory gets switched off wholesale, the
   * same failure `--no-requirement-lint` was carved out to avoid.
   *
   * An OBJECT entry declines findings of any advisory row, and needs a reason:
   *
   *   verify: { antiPatternIgnore: [
   *     { rule: "unconsumed-generator", construct: "grid", reason: "the admin UI lands next" },
   *   ] }
   *
   * Every field it names must match the row (`path` is a glob on the row's file). An entry
   * with no `reason` is refused by name and declines nothing.
   */
  antiPatternIgnore?: Array<string | AdvisoryIgnoreEntry>;
}

/** One declined advisory finding in `verify.antiPatternIgnore`: what it matches, and why. */
export interface AdvisoryIgnoreEntry {
  /** A path glob on the finding's file. Absent matches every file. */
  path?: string;
  /** The finding's rule (`unconsumed-generator`, `retyped-generated-name`, ...). */
  rule?: string;
  /** The finding's construct (a generator category, a constant's access path, ...). */
  construct?: string;
  /** Why it is declined. Required. */
  reason: string;
}

/**
 * Where documentation goes in a project that has not chosen: the `outDir` `meta init`'s
 * comment and the migration guide give `targets.docs`. A SUB-directory on purpose: the
 * generated pages are MetaObjects' to own and overwrite, and `docs/` as a whole is not.
 */
export const DEFAULT_DOCS_DIR = "./docs/generated";

/** Identity passthrough; exists for IDE type-inference + autocomplete. */
export function defineConfig(config: MetaobjectsGenConfig): MetaobjectsGenConfig {
  return config;
}

/** Synthesize the implicit "default" target from top-level fields and resolve
 *  each named target (outputLayout + dbImport fall back to top-level;
 *  importBase does NOT inherit — it is a per-target identity). */
export function resolveTargets(config: MetaobjectsGenConfig): Record<string, ResolvedTarget> {
  const layout: OutputLayout = config.outputLayout ?? DEFAULT_OUTPUT_LAYOUT;
  // Under Prisma no target carries Drizzle bindings: Prisma owns the client and the schema.
  const runtime = resolveOrm(config) !== ORM_PRISMA;
  const out: Record<string, ResolvedTarget> = {
    [DEFAULT_TARGET_NAME]: {
      name: DEFAULT_TARGET_NAME,
      outDir: config.outDir,
      importBase: config.importBase,
      outputLayout: layout,
      dbImport: config.dbImport ?? DEFAULT_DB_IMPORT,
      // The default target is the server package: runtime bindings on, unless Prisma is the ORM.
      runtime,
    },
  };
  for (const [name, t] of Object.entries(config.targets ?? {})) {
    out[name] = {
      name,
      outDir: t.outDir,
      importBase: t.importBase,
      outputLayout: t.outputLayout ?? layout,
      dbImport: t.dbImport ?? config.dbImport ?? DEFAULT_DB_IMPORT,
      runtime: t.runtime ?? runtime,
    };
  }
  return out;
}

/**
 * Stable generator names that used to resolve and no longer do, each with what replaced
 * it. A name that worked in a config yesterday deserves better than "unknown generator":
 * that answer sends its reader looking for a typo.
 *
 * `mermaid-er` (removed in 1.1) wrote the ER diagram to a file of its own; `docs` (removed in
 * 1.3.0) wrote a Markdown page per object. The explorer (`docs-site`) is the model's
 * documentation for people, and `agent-docs` for a coding agent.
 */
export const REMOVED_GENERATOR_NAMES: Readonly<Record<string, string>> = {
  "mermaid-er":
    'generator "mermaid-er" was removed in 1.1, and the `docs` generator that drew its diagram ' +
    'in 1.3.0. Remove "mermaid-er" from `generators`; list "docs-site" (docsSiteFile()), the ' +
    "model explorer, with a `docs` target for the model map.",
  docs:
    'generator "docs" (docsFile(), the per-object Markdown pages) was removed in 1.3.0. Remove ' +
    'it from `generators`; list "docs-site" (docsSiteFile()), the model explorer, for people, ' +
    'and "agent-docs" (agentDocsFile()) for a coding agent, with a `docs` target. Delete the ' +
    "pages it wrote under the docs target (`README.md` and one `<Object>.md` per object).",
};

/**
 * What {@link resolveGenerators} says about a stable name it refuses as REMOVED, or
 * undefined for any other name. A config that lists the STRING makes `meta gen` fail
 * with this message. Public so a caller can ask instead of matching the sentence.
 */
export function removedGeneratorMessage(name: string): string | undefined {
  // An own-property test: a name such as "toString" must read as unknown, not as removed.
  return Object.hasOwn(REMOVED_GENERATOR_NAMES, name) ? REMOVED_GENERATOR_NAMES[name] : undefined;
}

/**
 * What a user is told who asks for a generator only another language ships (ADR-0078);
 * undefined for any other name. The texts are written from the capability list.
 */
export function otherLanguagesGeneratorMessage(name: string): string | undefined {
  return Object.hasOwn(OTHER_LANGUAGES_GENERATORS, name) ? OTHER_LANGUAGES_GENERATORS[name] : undefined;
}

/**
 * Materialize the config `generators` array: pass typed generators through
 * untouched and resolve each stable-name string via the {@link generatorRegistry}
 * to its factory result (default options). ADR-0021 #1. Every registered name resolves,
 * the documentation generators included (ADR-0034 Amendment 9).
 *
 * Errors:
 *  - a REMOVED name ({@link removedGeneratorMessage}) throws saying what replaced it.
 *  - an UNKNOWN name throws listing the available names.
 */
export function resolveGenerators(specs: readonly GeneratorSpec[]): Generator[] {
  return specs.map((spec) => {
    if (typeof spec !== "string") return spec;
    const removed = removedGeneratorMessage(spec);
    if (removed !== undefined) throw new Error(removed);
    const entry = generatorRegistry[spec];
    if (entry === undefined) {
      const elsewhere = otherLanguagesGeneratorMessage(spec);
      if (elsewhere !== undefined) throw new Error(elsewhere);
      const names = Object.values(generatorRegistry).map((e) => e.name).sort();
      throw new Error(`unknown generator "${spec}". Available generators: ${names.join(", ")}.`);
    }
    return entry.factory();
  });
}

/** The config's ORM, refusing a value that is not one (a JavaScript config can carry anything). */
export function resolveOrm(config: Pick<MetaobjectsGenConfig, "orm">): Orm {
  const orm: unknown = config.orm ?? ORM_DRIZZLE;
  if (!(ORMS as readonly unknown[]).includes(orm)) {
    throw new Error(`orm "${String(orm)}" is not one of ${ORMS.map((o) => `"${o}"`).join(", ")}.`);
  }
  return orm as Orm;
}

/**
 * Refuse what `orm: "prisma"` cannot run: a target that asks for Drizzle bindings, and a
 * generator that writes Drizzle code. Both would compile against tables nothing creates.
 */
function checkPrismaConfig(config: MetaobjectsGenConfig, generators: readonly Generator[]): void {
  for (const [name, t] of Object.entries(config.targets ?? {})) {
    if (t.runtime === true) {
      throw new Error(
        `orm: "prisma" writes no Drizzle bindings, and target "${name}" sets runtime: true. ` +
          "Remove it: under Prisma every target is contract-only (Zod schemas and types), and the " +
          "schema is schema.prisma, written by the prisma-schema generator.",
      );
    }
  }
  const bound = new Map<string, string>(
    DRIZZLE_BOUND_GENERATORS.map((n) => [generatorRegistry[n]!.factory().name, n]),
  );
  const refused = [...new Set(generators.map((g) => bound.get(g.name)).filter((n): n is string => n !== undefined))];
  if (refused.length > 0) {
    throw new Error(
      `orm: "prisma" refuses ${refused.map((n) => `"${n}"`).join(", ")}: ${refused.length === 1 ? "it writes" : "they write"} ` +
        "Drizzle code, over tables Prisma owns. Remove " + (refused.length === 1 ? "it" : "them") +
        " from `generators`, and query through the Prisma client. The entity generator still " +
        "writes the Zod schemas and types; prisma-schema writes schema.prisma.",
    );
  }
}

/** Apply defaults to a MetaobjectsGenConfig, returning a NormalizedMetaobjectsGenConfig. */
export function normalizeConfig(config: MetaobjectsGenConfig): NormalizedMetaobjectsGenConfig {
  // ADR-0058: column naming is `naming` in .metaobjects/config.json, read by every port. A
  // JavaScript config (or a cast) can still carry the 1.0 key; refuse rather than drop it,
  // because the value it held may be the one that matches this project's database.
  const removedNaming = (config as { columnNamingStrategy?: unknown }).columnNamingStrategy;
  if (removedNaming !== undefined) {
    throw new Error(physicalNamingRemovedMessage("columnNamingStrategy in metaobjects.config.ts", String(removedNaming), physicalNamingGuideUrl()));
  }
  assertCodegenDialect(config.dialect);
  const dialect = config.dialect ?? DEFAULT_DIALECT;
  const generators = resolveGenerators(config.generators);
  if (resolveOrm(config) === ORM_PRISMA) checkPrismaConfig(config, generators);
  return {
    ...config,
    dbImport: config.dbImport ?? DEFAULT_DB_IMPORT,
    dialect,
    extStyle: config.extStyle ?? DEFAULT_EXT_STYLE,
    generators,
    pluralizeCollections: config.pluralizeCollections ?? true,
    collectionNameOverrides: config.collectionNameOverrides ?? {},
    // "date" mode is Postgres-only (see the doc comment on timestampMode above) —
    // normalize to "string" on sqlite/D1 at this one choke point so the option
    // can never silently emit a non-compiling column + a disagreeing Zod schema.
    // MySQL is the reverse: always "date" (see normalizeTimestampMode).
    timestampMode: normalizeTimestampMode(dialect, config.timestampMode),
    clientDirective: config.clientDirective ?? false,
    splitFormLibrary: config.splitFormLibrary ?? false,
    apiPrefix: config.apiPrefix ?? "",
    emitAbstractShapes: config.emitAbstractShapes ?? true,
    outputLayout: config.outputLayout ?? DEFAULT_OUTPUT_LAYOUT,
    targets: resolveTargets(config),
  };
}
