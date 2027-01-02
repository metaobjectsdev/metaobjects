import { z } from "zod";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { SourceSpec } from "./sources.js";
import { DependencySpecSchema, type DependencySpec } from "./dependencies.js";
import {
  DEFAULT_PHYSICAL_NAMING,
  isRegisteredColumnNamingStrategy,
  isRegisteredTableNamingRule,
  isRegisteredPluralizer,
  unknownNamingStrategyMessage,
  DEFAULT_WIRE_FORMAT,
  DEFAULT_ENUM_DEFAULTS,
  type EnumDefaults,
  WIRE_DECIMALS,
  WIRE_NULL_MEMBERS,
  WIRE_DURATIONS,
  WIRE_KEY_DECIMALS,
  WIRE_KEY_NULL_MEMBERS,
  WIRE_KEY_DURATIONS,
  type WireDurations,
  type WireDecimals,
  type WireFormat,
  type WireNullMembers,
  type PhysicalNaming,
  RULES_PERMISSION_NAMES,
  RULES_LIFECYCLE_CREATE,
  RULES_LIFECYCLE_COMMANDS,
  VERIFY_LIFECYCLE_UNREACHABLE,
  VERIFY_REQUIREMENTS_MISSING,
  VERIFY_REQUIREMENTS_VERIFIED,
  VERIFY_REQUIREMENTS_LEVELS,
  rulesSettingsOf,
  type RulesSettings,
  API_KEY_PAGINATION,
  PAGINATION_KEY_DEFAULT_LIMIT,
  PAGINATION_KEY_MAX_LIMIT,
  API_KEY_UNKNOWN_FIELDS,
  UNKNOWN_FIELDS_MODES,
  API_KEY_GUARD,
  API_GUARD_MODES,
  API_GUARD_REQUIRED,
  API_KEY_ROW_CHECK,
  API_ROW_CHECK_MODES,
  API_ROW_CHECK_ON,
  type ApiGuardMode,
  type ApiRowCheckMode,
  TENANCY_KEY_OWNED_BY,
  TENANCY_KEY_SHARED,
  TENANCY_KEY_SHARED_DEFAULTS,
  TENANCY_KEY_TENANT,
  CONFIG_KEY_TIMERS,
  TIMERS_KEY_GENERATE,
  type TimersConfig,
  type TenancySettings,
  type ApiPagination,
  type UnknownFieldsMode,
} from "@metaobjectsdev/metadata";

const DialectEnum = z.enum(["sqlite", "postgres", "d1"]);

const OnAmbiguousEnum = z.enum(["abort", "rename", "drop-add"]);

/**
 * Kept in lockstep with the CLI's authoritative `ALLOW_TOKENS`
 * (`cli/src/lib/args.ts`) by hand — `sdk` has no dependency on `cli` (the
 * dependency runs the other way: `cli` depends on `sdk`), so this list
 * cannot import that one. `cli`'s `allow-tokens-pinned.test.ts` is the
 * drift guard: it imports BOTH `ALLOW_TOKENS` and this enum's `.options`
 * and asserts they're the same set, so an out-of-sync edit here fails that
 * test rather than silently rejecting a token the CLI itself accepts (as
 * happened before `drop-check`/`drop-view`/`drop-view-cascade`/
 * `adopt-view`/`drop-identity-default` were added to `cli` without a
 * matching update here).
 */
export const AllowTokenEnum = z.enum([
  "drop-column",
  "drop-table",
  "type-change",
  "drop-index",
  "drop-fk",
  "drop-check",
  "drop-view",
  "drop-view-cascade",
  "drop-column-read-by-view",
  "adopt-view",
  "nullable-to-not-null",
  "drop-identity-default",
  "drop-unmanaged",
  "drop-comment",
]);

// .strict(), like every other object in this schema: `.partial()` alone leaves
// zod's default STRIP policy in place, so a misspelled key is silently deleted
// and the block reads as if the author never wrote it.
const D1Block = z.object({
  binding: z.string(),
  remote: z.boolean(),
  autoApply: z.boolean(),
  wranglerConfigPath: z.string(),
}).partial().strict();

/** `verify.handEdits`: what `meta verify --codegen` does with a hand-edited generated file. */
export const HAND_EDITS_POLICIES = ["fail", "notice"] as const;
export type HandEditsPolicy = (typeof HAND_EDITS_POLICIES)[number];

/** #192 — migration output-format adapters; orthogonal to dialect. */
const MigrateFormatEnum = z.enum(["default", "flyway"]);

const MigrateBlock = z.object({
  outDir: z.string(),
  databaseUrl: z.string(),
  /** Postgres: a scratch database `meta verify --db` and `meta migrate` apply the expected schema to. */
  shadowDatabaseUrl: z.string(),
  dialect: DialectEnum,
  format: MigrateFormatEnum,
  onAmbiguous: OnAmbiguousEnum,
  allow: z.array(AllowTokenEnum),
  d1: D1Block,
  /** Restricts a `meta migrate` run to a subset of the loaded metadata, by the
   *  same package-glob pattern grammar as top-level `scope` (see `scope.ts`).
   *  Include-only — there's no `migrate.scope.exclude`, since a migration run
   *  is scoped to what it's touching, not filtered down from "everything". */
  scope: z.array(z.string().min(1)),
  /** Schema conventions for the database objects no code addresses: a preset name
   *  (`default`, `efcore`); meta migrate refuses a name it does not know. A project's own
   *  conventions object is supplied from metaobjects.config.ts instead. */
  conventions: z.string().min(1),
  /** Which validator CHECKs the expected schema carries. `skipRedundant` (default false) leaves
   *  out a CHECK the column type already enforces, for a database whose CHECKs were written by
   *  hand only where the type does not; a CHECK with a declared `@constraintName` is kept. */
  checks: z.object({ skipRedundant: z.boolean() }).partial().strict(),
  /** Index every foreign key the conventions leave without one, named
   *  `<table>_<column>[_<column>…]_idx`. Separate from `conventions`, so a project can have the
   *  indexes without the `efcore` preset's constraint names. Absent = false: the schema migrate
   *  has always built, and `meta verify` names each unindexed foreign key instead. Read by
   *  `meta migrate` and by every generator that maps indexes (Drizzle, Prisma, EF Core,
   *  Exposed); `meta init` writes it on for a new project. */
  foreignKeyIndexes: z.boolean(),
  /** What `meta migrate` and `meta verify --db` do with a foreign key whose target columns are not
   *  a unique key of the table they reference. `refuse` (the default) stops the run, naming every
   *  such reference; `warn` reports them and carries on, for a database whose unique index on the
   *  target was made by hand and is not declared in the metadata. The database is then the judge:
   *  Postgres refuses the foreign key at apply time if no unique index backs it. */
  foreignKeyTargets: z.enum(["refuse", "warn"]),
// .strict() for the same reason as the top level and the source arms below, and
// with sharper teeth here: `{ migrate: { scopee: [...], dialect: "postgres" } }`
// used to parse to `{ dialect: "postgres" }`, so a typo'd `scope` key meant
// "unscoped" — silently governing every table in the database, which is the
// hazard `migrate.scope` exists to remove.
}).partial().strict();

/**
 * Mirrors the hand-written `SourceSpec` union in `./sources.ts` — a
 * declared source kind, one of `path` (resolves today), `resource`, or
 * `package` (both reserved, throw `ERR_SOURCE_KIND_UNSUPPORTED` until a
 * later phase). `.strict()` on every arm: this project is fail-closed on
 * undeclared keys everywhere else (ADR-0023 makes an unregistered metadata
 * attribute a hard error for the same reason) — a config schema that
 * silently strips an unknown key would let `{ path: "model", pathh: "typo"
 * }` parse clean and resolve one source instead of erroring on the typo.
 * The pre-phase-1 `{ kind: "path", path: "..." }` shape (the dead 2-arm
 * discriminated union this replaces) never shipped to an adopter — `meta
 * init` has only ever scaffolded `"sources": []`, and nothing under `src/`
 * ever read the old shape — so there is no live config to be lenient for;
 * it only ever existed in this package's own tests, updated alongside this
 * schema.
 */
const SourceSpecSchema = z.union([
  // `reference: true` — the files load so references resolve against them, and the
  // nodes only they declare are generated by nobody here (another run owns them).
  z.object({ path: z.string().min(1), reference: z.boolean().optional() }).strict(),
  z.object({ resource: z.string().min(1) }).strict(),
  z.object({ package: z.string().min(1) }).strict(),
]);

// Compile-time parity, BOTH directions: if SourceSpecSchema and the
// hand-written SourceSpec (./sources.ts) ever drift, one of these two
// assignments stops compiling. Each direction alone catches only HALF the
// drift — `z.infer<...>` assignable to `SourceSpec` catches an arm added to
// the schema but missing from SourceSpec, while `SourceSpec` assignable to
// `z.infer<...>` catches the opposite: an arm added to the hand-written
// SourceSpec that the schema never gained. A single one-directional
// assignment (the prior form of this guard) let a SourceSpec-only addition
// compile clean — proven by deliberately breaking each direction in
// isolation; see the quality-pass report for both failing `tsc` outputs. A
// conditional type (`X extends Y ? true : never`) would silently resolve to
// `never` instead of erroring — this direct-assignment form fails for real.
const _sourceSpecParityInferToSpec: SourceSpec = {} as z.infer<typeof SourceSpecSchema>;
const _sourceSpecParitySpecToInfer: z.infer<typeof SourceSpecSchema> = {} as SourceSpec;
void _sourceSpecParityInferToSpec;
void _sourceSpecParitySpecToInfer;

// Compile-time parity, BOTH directions, for `DependencySpecSchema` /
// `DependencySpec` — same rationale as the `SourceSpec` pair above: a
// one-directional assignment would let either side add an arm the other
// never gained and still compile clean.
const _dependencySpecParityInferToSpec: DependencySpec = {} as z.infer<typeof DependencySpecSchema>;
const _dependencySpecParitySpecToInfer: z.infer<typeof DependencySpecSchema> = {} as DependencySpec;
void _dependencySpecParityInferToSpec;
void _dependencySpecParitySpecToInfer;

/** Mirrors the hand-written `Scope` interface in `./scope.ts`. An absent or
 *  empty `include` means "everything" — see `matchesScope`. */
const ScopeSchema = z
  .object({
    include: z.array(z.string().min(1)).optional(),
    exclude: z.array(z.string().min(1)).optional(),
  })
  .strict();

// .strict() at the TOP level too, not just the source-spec arms and the
// scope block: without it, a misspelled top-level key (e.g. "scopes" for
// "scope") is silently stripped by zod and the collection resolves as
// "everything in scope" — the exact silent fail-open .strict() on the
// nested arms exists to prevent, one level up.
/** One `api.pagination` size: a positive integer no larger than 2147483647 (so every port's
 *  integer type holds it), every failure (missing, wrong type, a fraction, zero, too large) named
 *  by its key rather than Zod's generic "expected number". The shared corpus
 *  fixtures/api-contract-conformance/api-settings/config-blocks.json holds every port to it. */
const PAGE_SIZE_MAX = 2147483647;
function pageSizeNumber(key: string) {
  const error = `"api.pagination.${key}" must be a positive integer`;
  return z.number({ error }).int({ error }).positive({ error }).max(PAGE_SIZE_MAX, { error });
}

/** An object's full name in the `tenancy` block (`acme::orders::Order`), refused by its key. */
function objectName(key: string) {
  const error = `"tenancy.${key}" must name objects by their full name, such as "acme::orders::Order"`;
  return z.string({ error }).min(1, { error });
}

const REMOVED_APPEND_ONLY_CONFIG_KEY = "appendOnly";
/** Error message when a project file still carries the removed `appendOnly` preview setting. */
export const REMOVED_APPEND_ONLY_CONFIG_MESSAGE =
  '"appendOnly" in .metaobjects/config.json was removed: mark each append-only entity with @appendOnly: true in the model instead.';

export const ConfigSchema = z.strictObject({
  schema_version: z.literal(1),
  pending_in_git: z.boolean().default(true),
  confidence_thresholds: z
    .object({
      pending_promote: z.number().min(0).max(1).default(0.8),
      drift_warn: z.number().min(0).max(1).default(0.7),
    })
    .prefault({}),
  sources: z.array(SourceSpecSchema).default([]),
  /** Declared metadata dependencies (FR-023) — read from this file at every
   *  rung of the source ladder, by every port, not just TypeScript (DESIGN
   *  §2.3). Names must be unique across the array. */
  dependencies: z
    .array(DependencySpecSchema)
    .default([])
    .refine((a) => new Set(a.map((d) => d.name)).size === a.length, {
      message: "dependencies: names must be unique",
    }),
  /**
   * MetaObjects-shipped libraries this project opts into (FR-043).
   *
   * Path-like tokens: `"iam"` is the core layer, `"iam/db"` adds its persistence layer
   * and IMPLIES the core. A library's CORE layer declares no `source.rdb`, so naming one
   * adds zero tables and zero generated code — the design is present and resolvable, and
   * nothing else happens until a layer is named.
   *
   * Declared HERE, beside `dependencies`, and no longer in `metaobjects.config.ts`
   * (FR-043 Amendment 1, §12 Q4). Two reasons: which designs a project adopts is a fact
   * about the PROJECT, not about how one port generates code from it, and this file is
   * the port-neutral one every port already reads. Moved outright with no dual-read,
   * because a sweep of the estate found zero configs using the old key — there is no
   * installed base to be compatible with.
   */
  libraries: z.array(z.string()).default([]),
  /** Output filter applied across every command — see `./scope.ts`. Absent
   *  means "everything" (no filtering), matching `Scope`'s own contract. */
  scope: ScopeSchema.optional(),
  extract: z
    .object({
      metaignore: z.string().optional(),
    })
    .default({}),
  migrate: MigrateBlock.optional(),
  /**
   * `meta verify` settings. `handEdits`: `fail` makes `meta verify --codegen` exit 1 when a
   * generated file carries a hand edit (`--allow-hand-edits` relaxes that for one run);
   * `notice` lists the file and exits 0 (`--forbid-hand-edits` tightens that for one run).
   * Absent means `notice`, what verify has always done; `meta init` writes `fail` for a new
   * project. Only the TypeScript `meta verify` reads it: the other ports' verify already fails
   * on any edit to a generated file. `lifecycle.unreachable`: the severity of a lifecycle state
   * no transition reaches from the initial state, and of a transition that starts only from
   * such states — `warn` (default), `error` or `off` (ADR-0066); read by every port's config reader.
   * `requirements.missing`: `warn` (default) lets the requirement gate advise a project that
   * declares writable entities and no requirement of its own; `off` silences it. Never fails a
   * build; read by every port's config reader. `requirements.levels`: `required` refuses a
   * requirement of the project's own that has no place in the tree (`optional`, the default,
   * does not). `requirements.levelOne`: how many functional level 1 requirements the project has
   * of its own; more is an error, and absent counts nothing. `requirements.answered`: the
   * packages whose non-functional requirements with no level, or at level 3 or deeper, each need
   * an answer. With
   * any of the three on, every port's code generation writes nothing while the requirement gate
   * reports an error (ADR-0057 Amendment 3).
   * `tenancy.globalKeys`: the `identity.secondary` keys of a tenant's objects that are unique
   * across all tenants on purpose, as `acme::User.byEmail` (ADR-0072). Each silences one advisory,
   * and an entry that names no key is reported. Only the TypeScript `meta verify` acts on it.
   */
  verify: z
    .strictObject({
      handEdits: z.enum(HAND_EDITS_POLICIES, {
        message: `"verify.handEdits" must be one of ${HAND_EDITS_POLICIES.map((v) => `"${v}"`).join(", ")}`,
      }).optional(),
      lifecycle: z.strictObject({
        unreachable: z.enum(VERIFY_LIFECYCLE_UNREACHABLE).optional(),
      }).optional(),
      requirements: z.strictObject({
        missing: z.enum(VERIFY_REQUIREMENTS_MISSING).optional(),
        verified: z.enum(VERIFY_REQUIREMENTS_VERIFIED).optional(),
        levels: z.enum(VERIFY_REQUIREMENTS_LEVELS).optional(),
        levelOne: z.number().int().nonnegative().optional(),
        answered: z.array(z.string().min(1)).optional(),
      }).optional(),
      tenancy: z.strictObject({
        globalKeys: z.array(z.string().min(1)).optional(),
      }).optional(),
    }, {
      error: (iss) => iss.code === "unrecognized_keys"
        ? `"verify" has an unknown key "${iss.keys[0]}" (expected "handEdits", "lifecycle", "requirements" or "tenancy")`
        : iss.code === "invalid_type" ? `"verify" must be an object` : undefined,
    })
    .optional(),
  /**
   * FR-023 — which dependencies' requirements this project takes on as its own ledger.
   * `inherit` lists scope patterns, and a pattern counts only when it NAMES a dependency's
   * package literally (`acme::common::**` names `acme::common`; `**` names nothing), the rule
   * `scope.include` follows. An imported requirement not named here is loaded, so an overlay
   * of it resolves, and is otherwise left alone: not listed, checked, summarised or given a
   * generated test. A separate key from `scope.include` on purpose: that one also selects a
   * package for code generation. Read by every port's config reader.
   */
  requirements: z
    .strictObject({
      inherit: z.array(z.string().min(1)).optional(),
    })
    .optional(),
  /**
   * How a metadata name becomes a physical database name when the metadata gives none
   * (ADR-0058). `columns` applies to a field with no `@column`; `tables` to an object whose
   * source names no table, view or procedure, through the frozen pluralizer. One setting for
   * the PROJECT, read here by every port, because every port reads and writes the one database
   * `meta migrate` created: codegen, migrate, the runtime and verify all resolve through it.
   * Absent means `snake_case` for both, which is what `meta migrate` has always created.
   * `collections` names the pluralizer (`standard`, `none` or one registered with
   * `registerPluralizer`) an object without `@collectionName` takes its collection name from.
   *
   * Each value is the NAME of a registered strategy (ADR-0058 Amendment 1): a built-in
   * (`columns`: `snake_case`, `literal`, `kebab-case`, `pascal`; `tables`: `snake_case`,
   * `literal`) or one the application registered (`namingStrategies` in
   * `metaobjects.config.ts`, or `registerColumnNamingStrategy` / `registerTableNamingRule`
   * before the load). A name no registered strategy answers is refused HERE, when the file is
   * read, never later and never by falling back to the default.
   */
  naming: z
    .object({
      columns: z.string()
        .superRefine((n, ctx) => {
          if (!isRegisteredColumnNamingStrategy(n)) ctx.addIssue({ code: "custom", message: unknownNamingStrategyMessage("columns", n) });
        })
        .optional(),
      tables: z.string()
        .superRefine((n, ctx) => {
          if (!isRegisteredTableNamingRule(n)) ctx.addIssue({ code: "custom", message: unknownNamingStrategyMessage("tables", n) });
        })
        .optional(),
      collections: z.string()
        .superRefine((n, ctx) => {
          if (!isRegisteredPluralizer(n)) ctx.addIssue({ code: "custom", message: unknownNamingStrategyMessage("collections", n) });
        })
        .optional(),
    })
    .strict()
    .optional(),
  /**
   * The OUTPUT form of a generated REST surface (ADR-0019 Amendment 2). `decimals`: `native`
   * (default; the string the in-process type holds) or `string` (canonical W1 string).
   * `nullMembers`: `native` (default; as stored), `emit` (every declared member, `null` when
   * unset) or `omit` (drop null members) for a value object's members. Input rules do not
   * follow those two. `durations`: `native` (default; the language's own serializer for its
   * duration type, both ways) or `iso` (canonical ISO-8601 in every port, both ways). Absent
   * means the default for each.
   */
  wire: z
    .strictObject({
      decimals: z.enum(WIRE_DECIMALS as unknown as [WireDecimals, ...WireDecimals[]], {
        message: `"wire.decimals" must be one of ${WIRE_DECIMALS.map((v) => `"${v}"`).join(", ")}`,
      }).optional(),
      nullMembers: z.enum(WIRE_NULL_MEMBERS as unknown as [WireNullMembers, ...WireNullMembers[]], {
        message: `"wire.nullMembers" must be one of ${WIRE_NULL_MEMBERS.map((v) => `"${v}"`).join(", ")}`,
      }).optional(),
      durations: z.enum(WIRE_DURATIONS as unknown as [WireDurations, ...WireDurations[]], {
        message: `"wire.durations" must be one of ${WIRE_DURATIONS.map((v) => `"${v}"`).join(", ")}`,
      }).optional(),
    }, {
      error: (iss) => iss.code === "unrecognized_keys"
        ? `"wire" has an unknown key "${iss.keys[0]}" (expected "${WIRE_KEY_DECIMALS}", "${WIRE_KEY_NULL_MEMBERS}" and/or "${WIRE_KEY_DURATIONS}")`
        : iss.code === "invalid_type" ? `"wire" must be an object` : undefined,
    })
    .optional(),
  /**
   * The page size of the generated list routes. `pagination.defaultLimit` is how many rows a list
   * with no `limit` returns; an explicit `limit` above `pagination.maxLimit` is refused with
   * `400 { "error": "limit_too_large", "maxLimit": N }`. Absent, lists still default to 50 rows
   * and refuse a `limit` above 1000. `meta init` writes 50 and 1000.
   *
   * `unknownFields` is what a generated create, PUT or PATCH route does with a body key the
   * entity does not declare: `reject` (the default, also when absent) answers
   * `400 { "error": "unknown_fields", "fields": [...] }`; `drop` ignores the key and writes the
   * rest. A declared key the client may not set is dropped under either value.
   *
   * `rowCheck: "on"` asks the policy of a guarded operation on one record a second time, with the
   * loaded row (ADR-0073). It needs `guard: "required"`. Absent or `off`, no generated output
   * changes. A port that does not generate the check refuses to generate the guarded service and
   * route tier while it is on.
   */
  api: z
    .strictObject({
      pagination: z
        .strictObject({
          defaultLimit: pageSizeNumber(PAGINATION_KEY_DEFAULT_LIMIT),
          maxLimit: pageSizeNumber(PAGINATION_KEY_MAX_LIMIT),
        }, {
          error: (iss) => iss.code === "unrecognized_keys"
            ? `"api.pagination" has an unknown key "${iss.keys[0]}" (expected "${PAGINATION_KEY_DEFAULT_LIMIT}" and "${PAGINATION_KEY_MAX_LIMIT}")`
            : iss.code === "invalid_type" && iss.input === undefined
              ? `"api.pagination" needs both "${PAGINATION_KEY_DEFAULT_LIMIT}" and "${PAGINATION_KEY_MAX_LIMIT}"`
              : iss.code === "invalid_type" ? `"api.pagination" must be an object` : undefined,
        })
        .refine((p) => p.defaultLimit <= p.maxLimit, {
          message: `"api.pagination.defaultLimit" must not exceed "api.pagination.maxLimit"`,
        })
        .optional(),
      unknownFields: z
        .enum(UNKNOWN_FIELDS_MODES, {
          error: `"api.${API_KEY_UNKNOWN_FIELDS}" must be ${UNKNOWN_FIELDS_MODES.map((m) => `"${m}"`).join(" or ")}`,
        })
        .optional(),
      guard: z
        .enum(API_GUARD_MODES, {
          error: `"api.${API_KEY_GUARD}" must be ${API_GUARD_MODES.map((m) => `"${m}"`).join(" or ")}`,
        })
        .optional(),
      rowCheck: z
        .enum(API_ROW_CHECK_MODES, {
          error: `"api.${API_KEY_ROW_CHECK}" must be ${API_ROW_CHECK_MODES.map((m) => `"${m}"`).join(" or ")}`,
        })
        .optional(),
    }, {
      error: (iss) => iss.code === "unrecognized_keys"
        ? `"api" has an unknown key "${iss.keys[0]}" (expected "${API_KEY_PAGINATION}", "${API_KEY_UNKNOWN_FIELDS}", "${API_KEY_GUARD}" or "${API_KEY_ROW_CHECK}")`
        : iss.code === "invalid_type" ? `"api" must be an object` : undefined,
    })
    .refine((a) => a.rowCheck !== API_ROW_CHECK_ON || a.guard === API_GUARD_REQUIRED, {
      message: `"api.${API_KEY_ROW_CHECK}": "${API_ROW_CHECK_ON}" needs "api.${API_KEY_GUARD}": "${API_GUARD_REQUIRED}": `
        + `without a required policy there is nothing to ask about the row`,
    })
    .optional(),
  /**
   * Tenant scoping (ADR-0072). `tenant` is the entity that separates one customer from another;
   * which field of an object holds its tenant is derived from the object's `identity.reference`.
   * `shared` lists the objects every tenant reads and none writes, `sharedDefaults` the objects
   * holding built-in rows beside one tenant's own, and `ownedBy` names the owning field where an
   * object references the tenant more than once. Absent, no generated output changes. Read by
   * every port's config reader: a port that does not generate tenant scoping refuses to generate
   * data access while it is set.
   */
  tenancy: z
    .strictObject({
      tenant: objectName(TENANCY_KEY_TENANT),
      shared: z.array(objectName(TENANCY_KEY_SHARED)).optional(),
      ownedBy: z.record(z.string().min(1), z.string({
        error: `"tenancy.${TENANCY_KEY_OWNED_BY}" must map an object's full name to a field name`,
      }).min(1)).optional(),
      sharedDefaults: z.array(objectName(TENANCY_KEY_SHARED_DEFAULTS)).optional(),
    }, {
      error: (iss) => iss.code === "unrecognized_keys"
        ? `"tenancy" has an unknown key "${iss.keys[0]}" (expected "${TENANCY_KEY_TENANT}", "${TENANCY_KEY_SHARED}", "${TENANCY_KEY_OWNED_BY}" or "${TENANCY_KEY_SHARED_DEFAULTS}")`
        : iss.code === "invalid_type" ? `"tenancy" must be an object` : undefined,
    })
    .optional(),
  /**
   * Call timing in generated code. `generate: true` emits timer hooks in generated routes,
   * services and queries; absent or `false` leaves generated code byte-identical.
   */
  timers: z
    .strictObject({
      generate: z.boolean({
        error: `"${CONFIG_KEY_TIMERS}.${TIMERS_KEY_GENERATE}" must be a boolean`,
      }).optional(),
    }, {
      error: (iss) => iss.code === "unrecognized_keys"
        ? `"${CONFIG_KEY_TIMERS}" has an unknown key "${iss.keys[0]}" (expected "${TIMERS_KEY_GENERATE}")`
        : iss.code === "invalid_type" ? `"${CONFIG_KEY_TIMERS}" must be an object` : undefined,
    })
    .optional(),
  /**
   * How a string-stored `field.enum` is stored. `maxLength` is the column length (VARCHAR(n))
   * of an enum that declares no `@maxLength` of its own; every member must fit. Absent means
   * no default: such an enum is an unbounded text column, as before. An `@intValueMap` enum is
   * an integer column and takes no length. Read by every port's config reader.
   */
  enums: z
    .strictObject({
      maxLength: z.number().int().positive().optional(),
    })
    .optional(),
  /**
   * ADR-0066 — the business-rules settings. Read only for a model that declares an operation
   * or a transition, and every absent key takes the behaviour such a model has without it.
   * `permissions.names`: `derive` (default; verify says nothing), `advise` (verify warns on an
   * operation or derived transition command with no explicit `@permission`, which asks about the
   * derived name `<package>.<operation>` or `<package>.<Entity>.<transition>`) or `require` (it
   * fails). `lifecycle.create`: `initial` (default; a create starts a row in the lifecycle's
   * initial state) or `any`; it is validated and has no effect yet, since no service shell reads
   * it. `lifecycle.commands`: which transitions derive a command of their
   * own, `unclaimed` (default; those no command lists in `@transitions`), `all` or `none`.
   * Read by every port's config reader.
   */
  rules: z
    .strictObject({
      permissions: z.strictObject({
        names: z.enum(RULES_PERMISSION_NAMES).optional(),
      }).optional(),
      lifecycle: z.strictObject({
        create: z.enum(RULES_LIFECYCLE_CREATE).optional(),
        commands: z.enum(RULES_LIFECYCLE_COMMANDS).optional(),
      }).optional(),
    })
    .optional(),
  /**
   * C#-scoped settings. `outDir` is where `dotnet meta gen` writes and a bare `dotnet meta
   * verify` diffs, relative to the directory holding `.metaobjects/`; `namespace` is the C#
   * namespace generated types that no package binding places land in. Only the C# port reads
   * them; they are declared here so the shared file validates and this reader does not warn on them.
   */
  csharp: z.strictObject({
    outDir: z.string().min(1).optional(),
    namespace: z.string().min(1).optional(),
    /**
     * The project's own metadata providers: each names a BUILT .NET assembly (a path relative
     * to the directory holding `.metaobjects/`) and the provider's full type name. Only the C#
     * port reads this; the TypeScript port validates it so the shared file loads, and takes
     * its providers from `defineConfig({ providers })` in `metaobjects.config.ts` instead.
     */
    providers: z.array(z.strictObject({
      assembly: z.string().min(1),
      type: z.string().min(1),
    })).optional(),
  }).optional(),
}, {
  error: (iss) =>
    iss.code === "unrecognized_keys" && iss.keys.includes(REMOVED_APPEND_ONLY_CONFIG_KEY)
      ? REMOVED_APPEND_ONLY_CONFIG_MESSAGE
      : undefined,
});

export type Config = z.infer<typeof ConfigSchema>;

/** The physical-naming rules a config declares, each absent rule at its default (ADR-0058). */
export function physicalNamingFromConfig(cfg: Pick<Config, "naming">): PhysicalNaming {
  return {
    columns: cfg.naming?.columns ?? DEFAULT_PHYSICAL_NAMING.columns,
    tables: cfg.naming?.tables ?? DEFAULT_PHYSICAL_NAMING.tables,
    ...(cfg.naming?.collections !== undefined ? { collections: cfg.naming.collections } : {}),
  };
}

/** The list page size a config declares (`api.pagination`); undefined when absent. */
export function apiPaginationFromConfig(cfg: Pick<Config, "api">): ApiPagination | undefined {
  const p = cfg.api?.pagination;
  return p === undefined ? undefined : { defaultLimit: p.defaultLimit, maxLimit: p.maxLimit };
}

/** The unknown-field rule a config declares (`api.unknownFields`); undefined when absent. */
export function apiUnknownFieldsFromConfig(cfg: Pick<Config, "api">): UnknownFieldsMode | undefined {
  return cfg.api?.unknownFields;
}

/** The route-guard mode a config declares (`api.guard`); undefined when absent. */
export function apiGuardFromConfig(cfg: Pick<Config, "api">): ApiGuardMode | undefined {
  return cfg.api?.guard;
}

/** Whether a config asks the policy again with the loaded row (`api.rowCheck`, ADR-0073); undefined when absent. */
export function apiRowCheckFromConfig(cfg: Pick<Config, "api">): ApiRowCheckMode | undefined {
  return cfg.api?.rowCheck;
}

/** The tenant scoping a config declares (`tenancy`, ADR-0072); undefined when absent. */
export function tenancyFromConfig(cfg: Pick<Config, "tenancy">): TenancySettings | undefined {
  const t = cfg.tenancy;
  if (t === undefined) return undefined;
  return { tenant: t.tenant, shared: t.shared ?? [], ownedBy: t.ownedBy ?? {}, sharedDefaults: t.sharedDefaults ?? [] };
}

/** The timers setting a config declares (`timers`); undefined when absent. */
export function timersFromConfig(cfg: Pick<Config, "timers">): TimersConfig | undefined {
  return cfg.timers === undefined ? undefined : { generate: cfg.timers.generate === true };
}

/** The keys a config declares global across tenants (`verify.tenancy.globalKeys`); none when absent. */
export function tenancyGlobalKeysFromConfig(cfg: Pick<Config, "verify">): readonly string[] {
  return cfg.verify?.tenancy?.globalKeys ?? [];
}

/** The enum storage defaults a config declares (`enums`); none when absent. */
export function enumDefaultsFromConfig(cfg: Pick<Config, "enums">): EnumDefaults {
  return cfg.enums?.maxLength === undefined ? DEFAULT_ENUM_DEFAULTS : { maxLength: cfg.enums.maxLength };
}

/** The wire format a config declares, each absent key at its default (ADR-0019 Amendment 2). */
export function wireFormatFromConfig(cfg: Pick<Config, "wire">): WireFormat {
  return {
    decimals: cfg.wire?.decimals ?? DEFAULT_WIRE_FORMAT.decimals,
    nullMembers: cfg.wire?.nullMembers ?? DEFAULT_WIRE_FORMAT.nullMembers,
    durations: cfg.wire?.durations ?? DEFAULT_WIRE_FORMAT.durations,
  };
}

/** The business-rules settings a config declares, each absent key at its default (ADR-0066). */
export function rulesSettingsFromConfig(cfg: Pick<Config, "rules" | "verify">): RulesSettings {
  return rulesSettingsOf(cfg);
}

export const DEFAULT_CONFIG: Config = ConfigSchema.parse({ schema_version: 1 });

/** `config.json`'s basename — the single owner. `discovery.ts` and
 *  `collection.ts` import this rather than each keeping their own copy of
 *  the literal (a duplication that had drifted into three separate
 *  declarations of the same string). */
export const CONFIG_FILE = "config.json";

/** Where an unknown-key warning goes. Replaceable so a host can route or capture it. */
let configWarningSink: (message: string) => void = (m) => { process.stderr.write(`${m}\n`); };
const warnedKeys = new Set<string>();

/** Route unknown-key warnings elsewhere (tests, a host with its own logger). Returns the previous sink. */
export function setConfigWarningSink(sink: (message: string) => void): (message: string) => void {
  const previous = configWarningSink;
  configWarningSink = sink;
  return previous;
}

/**
 * Read `.metaobjects/config.json`.
 *
 * FORWARD-TOLERANT at the top level: a key this version does not know is a WARNING, and the
 * key is ignored. The file is shared by every port and by every version in a mixed estate, so
 * a newer MetaObjects adds keys (1.1 added `naming`) that an older reader must not refuse —
 * a 1.0 reader's `.strict()` did exactly that, and the whole load failed on a key that was
 * perfectly valid. A key this version DOES know is still validated strictly, as is everything
 * nested inside it: a typo in `migrate.d1.bindingg` stays an error. The trade is that a
 * misspelled TOP-LEVEL key (`scopes` for `scope`) now warns rather than fails; the warning
 * names it. {@link ConfigSchema} itself stays strict, so `saveConfig` never writes an unknown key.
 */
export async function loadConfig(metaRoot: string): Promise<Config> {
  const path = join(metaRoot, CONFIG_FILE);
  const raw = await readFile(path, "utf8");
  const doc: unknown = JSON.parse(raw);
  if (typeof doc === "object" && doc !== null && !Array.isArray(doc) && Object.prototype.hasOwnProperty.call(doc, REMOVED_APPEND_ONLY_CONFIG_KEY)) {
    throw new Error(`${path} is not a valid MetaObjects config:\n  ${REMOVED_APPEND_ONLY_CONFIG_KEY}: ${REMOVED_APPEND_ONLY_CONFIG_MESSAGE}`);
  }
  const { known, unknownKeys } = splitUnknownTopLevelKeys(doc);
  const result = ConfigSchema.safeParse(known);
  if (!result.success) throw new Error(describeConfigError(path, result.error));
  for (const key of unknownKeys) {
    const id = `${path}\u0000${key}`;
    if (warnedKeys.has(id)) continue;
    warnedKeys.add(id);
    configWarningSink(
      `warning: ${path}: unknown top-level key "${key}" ignored. A newer MetaObjects may have written it; ` +
        `upgrade this tool, or remove the key if it is a misspelling. Known keys: ${CONFIG_TOP_LEVEL_KEYS.join(", ")}.`,
    );
  }
  return result.data;
}

/** The top-level keys this version reads. */
export const CONFIG_TOP_LEVEL_KEYS: readonly string[] = Object.keys(ConfigSchema.shape);

/** Split a parsed config document into the part this version validates and the keys it does not know. */
export function splitUnknownTopLevelKeys(doc: unknown): { known: unknown; unknownKeys: string[] } {
  if (typeof doc !== "object" || doc === null || Array.isArray(doc)) return { known: doc, unknownKeys: [] };
  const known: Record<string, unknown> = {};
  const unknownKeys: string[] = [];
  for (const [k, v] of Object.entries(doc)) {
    if (CONFIG_TOP_LEVEL_KEYS.includes(k)) known[k] = v;
    else unknownKeys.push(k);
  }
  return { known, unknownKeys };
}

/**
 * A config error in words: the file, one line per distinct problem, and — for a `sources`
 * entry — the shape that works. Zod's own message is a JSON dump of every union arm, which
 * printed the same issue three times and never named the accepted form.
 */
export function describeConfigError(path: string, error: z.ZodError): string {
  const lines = new Set<string>();
  // zod 4 reports a union arm's issue paths relative to the union, so carry the prefix down.
  const visit = (issues: readonly z.core.$ZodIssue[], prefix: readonly PropertyKey[]): void => {
    for (const issue of issues) {
      const full = [...prefix, ...issue.path];
      if (issue.code === "invalid_union") {
        for (const arm of issue.errors) visit(arm, full);
        continue;
      }
      const at = full.reduce<string>(
        (acc, seg) =>
          typeof seg === "number" ? `${acc}[${seg}]` : acc === "" ? String(seg) : `${acc}.${String(seg)}`,
        "",
      );
      lines.add(`  ${at === "" ? "(top level)" : at}: ${issue.message}`);
    }
  };
  visit(error.issues, []);
  const touchesSources = error.issues.some((i) => i.path[0] === "sources");
  return [
    `${path} is not a valid MetaObjects config:`,
    ...lines,
    ...(touchesSources
      ? ['Each `sources` entry is an object, for example { "path": "model" }, never a bare string.']
      : []),
  ].join("\n");
}

export async function saveConfig(metaRoot: string, config: Config): Promise<void> {
  ConfigSchema.parse(config); // validate before writing
  await writeFile(
    join(metaRoot, CONFIG_FILE),
    JSON.stringify(config, null, 2) + "\n",
    "utf8",
  );
}
