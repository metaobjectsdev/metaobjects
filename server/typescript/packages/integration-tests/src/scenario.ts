// Scenario types + YAML loader for the persistence-conformance corpus.
// Same fixture format the C# runner consumes; this file is the TS-side parser.

import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { load as yamlLoad } from "js-yaml";

export interface MigrationScenario {
  readonly kind: "migration";
  readonly name: string;
  readonly description: string;
  readonly sourcePath: string;
  readonly seedMetadataDir: string | null;
  readonly seedData: string | null;
  readonly targetMetadataDir: string | null;
  readonly targetMetadataInline: string | null;
  /** `seed-schema-settings`: the project schema settings the seed schema is built with. */
  readonly seedSchemaSettings: MigrationSchemaSettings;
  /** `schema-settings`: the project schema settings the target is built with (`migrate.*`). */
  readonly schemaSettings: MigrationSchemaSettings;
  /** `provision`: SQL run as the administrator before anything else (the roles a model grants). */
  readonly provision: string | null;
  /**
   * `connect-as`: who the migration logs in as. `owner` leaves the login out of the address, so
   * the run takes the model's owner and its password from `env`; any other value is a login
   * named in the address, with its password from `env` under `<LOGIN>_PASSWORD`. Absent, the
   * administrator, as every scenario before this one.
   */
  readonly connectAs: string | null;
  /** `env`: the environment the run reads a password from. */
  readonly env: Readonly<Record<string, string>>;
  readonly expect: MigrationExpect;
}

/** The `migrate` settings in `.metaobjects/config.json` a scenario can set, by their config names. */
export interface MigrationSchemaSettings {
  readonly foreignKeyIndexes?: boolean;
}

export interface MigrationExpect {
  readonly blocked: ReadonlyArray<{ kind: string; reasonContains: string }>;
  readonly upContains: ReadonlyArray<string>;
  readonly upEmpty: boolean | null;
  readonly applyUpThenQuery: { sql: string; rows: ReadonlyArray<Record<string, unknown>> } | null;
  /** `refused`: the run is refused with this code before it changes anything. */
  readonly refused: string | null;
  /** `session-user`: the login the migration ran as. */
  readonly sessionUser: string | null;
}

export const QUERY_ENGINES = ["postgres", "mysql", "sqlite", "d1"] as const;
export type QueryEngine = (typeof QUERY_ENGINES)[number];

export interface QueryScenario {
  readonly kind: "query";
  readonly name: string;
  readonly description: string;
  readonly sourcePath: string;
  readonly seedData: string | null;
  /**
   * Per-engine replacement for `seed-data`, keyed by engine name (`sqlite`, `mysql`, `d1`).
   * `seed-data` is Postgres SQL; an engine listed here runs ITS seed instead of a translation
   * of it. Used only where an engine has no spelling to translate to (the relative-date seed
   * calls the database clock, and every engine spells that differently).
   */
  readonly seedDataEngine: Readonly<Record<string, string>> | null;
  /**
   * The engines that run this scenario (`postgres`, `mysql`, `sqlite`, `d1`), or null when the
   * file does not say. Absent keeps the historical rule: Postgres runs every scenario and the
   * other engines run the `report-*` ones. Present is EXACT: only the engines listed run it, so
   * a scenario whose subject an engine cannot hold (an exact decimal on SQLite, a double) is
   * declared once, in the file, instead of skipped by a runner.
   */
  readonly engines: ReadonlyArray<QueryEngine> | null;
  readonly queries: ReadonlyArray<QuerySpec>;
}

/** The guard of an `op: guardedUpdate`: state field, from-states, to-state, optional condition. */
export interface GuardSpec {
  readonly field: string;
  readonly from: readonly string[];
  readonly to: string;
  readonly condition: unknown;
}

export interface QuerySpec {
  readonly name: string;
  readonly op: "list" | "get" | "count" | "relate" | "create" | "createMany" | "update" | "updateMany" | "deleteMany" | "delete" | "roundtrip" | "guardedUpdate";
  readonly entity: string;
  readonly by: Record<string, unknown> | null;
  /**
   * For `op: create` / `op: update`: the row payload to write. On a TPH subtype
   * the discriminator is injected by the runtime (omit it). `op: update` also
   * requires `by: { id }`. `op: delete` requires only `by: { id }` (no `data`);
   * its `expect` is the boolean delete outcome (true = a row was deleted).
   */
  readonly data: Record<string, unknown> | null;
  /** For `op: createMany`: the row payloads to bulk-create. */
  readonly rows: Record<string, unknown>[] | null;
  /**
   * When true the op is expected to FAIL (throw/reject) — e.g. a TPH
   * cross-subtype write (unknown subtype column, or a different-subtype id).
   * The result `expect` is ignored. Portable across ports: each runner asserts
   * "the op raised an error", not a specific message.
   */
  readonly expectError: boolean;
  /**
   * For `op: relate`: the relationship name to traverse from the `by` source
   * record (e.g. an M:N navigation). The result is the related rows.
   */
  readonly relation: string | null;
  /**
   * For `op: roundtrip`: the field-keyed row to INSERT via the port's runtime
   * write path. The runner inserts it, reads the inserted row back by PK, then
   * asserts the normalized read-back equals `expect`. This exercises the WRITE
   * codec + the read path together (the structural complement to the read gate).
   * Values are the native authoring forms the runtime accepts on write (e.g. a
   * decimal as a string, a uuid as a string, a jsonb `field.object` as an
   * object); `expect` is the wire-normalized read-back form.
   */
  readonly insert: Record<string, unknown> | null;
  /**
   * For `op: guardedUpdate` (ADR-0066 §6 step 5): the transition's write. `field` is the state
   * field, `from` the states the row must be in, `to` the state written, and `condition` an
   * optional `@condition` expression node over the entity's field names. Requires `by: { id }`;
   * `expect` is whether a row matched the guard (true or false).
   */
  readonly guard: GuardSpec | null;
  /**
   * Either `{ field: { op: value } }` (each top-level key is a field name) or
   * `{ and: [filter, filter, ...] }` (compose by AND). Mixed forms are
   * ill-formed — pick one at each level.
   */
  readonly filter: Record<string, unknown> | null;
  readonly sort: ReadonlyArray<{ field: string; dir: "asc" | "desc" }> | null;
  readonly limit: number | null;
  readonly offset: number | null;
  readonly expect: unknown;
}

// ---------- public API ----------

export function loadMigrations(dir: string): MigrationScenario[] {
  return listYaml(dir).map(loadMigration);
}

export function loadQueries(dir: string): QueryScenario[] {
  return listYaml(dir).map(loadQuery);
}

/**
 * The query scenarios `engine` runs: exactly the ones whose `engines:` lists it, and for a file
 * with no `engines:` key, everything on Postgres and the `report-*` scenarios elsewhere.
 */
export function loadQueriesFor(dir: string, engine: QueryEngine): QueryScenario[] {
  return loadQueries(dir).filter((s) =>
    s.engines !== null ? s.engines.includes(engine) : engine === "postgres" || s.name.startsWith("report-"));
}

export function loadMigration(yamlPath: string): MigrationScenario {
  const raw = yamlLoad(readFileSync(yamlPath, "utf8")) as MigrationYaml;
  const base = dirname(yamlPath);
  return {
    kind: "migration",
    name: required(raw.name, yamlPath, "name"),
    description: raw.description ?? "",
    sourcePath: yamlPath,
    seedMetadataDir: resolveRel(base, raw["seed-metadata"]),
    seedData: raw["seed-data"] ?? null,
    targetMetadataDir: resolveRel(base, raw["target-metadata"]),
    targetMetadataInline: raw["target-metadata-inline"] ?? null,
    seedSchemaSettings: schemaSettings(raw["seed-schema-settings"], yamlPath, "seed-schema-settings"),
    schemaSettings: schemaSettings(raw["schema-settings"], yamlPath, "schema-settings"),
    provision: raw.provision ?? null,
    connectAs: raw["connect-as"] ?? null,
    env: raw.env ?? {},
    expect: {
      refused: raw.expect?.refused ?? null,
      sessionUser: raw.expect?.["session-user"] ?? null,
      blocked: (raw.expect?.blocked ?? []).map((b) => ({
        kind: b.kind ?? "",
        reasonContains: b["reason-contains"] ?? "",
      })),
      upContains: raw.expect?.["up-contains"] ?? [],
      upEmpty: raw.expect?.["up-empty"] ?? null,
      applyUpThenQuery: raw.expect?.["apply-up-then-query"]
        ? {
            sql: raw.expect["apply-up-then-query"].sql ?? "",
            rows: raw.expect["apply-up-then-query"].rows ?? [],
          }
        : null,
    },
  };
}

export function loadQuery(yamlPath: string): QueryScenario {
  const raw = yamlLoad(readFileSync(yamlPath, "utf8")) as QueryYaml;
  return {
    kind: "query",
    name: required(raw.name, yamlPath, "name"),
    description: raw.description ?? "",
    sourcePath: yamlPath,
    seedData: raw["seed-data"] ?? null,
    engines: parseEngines(raw.engines, yamlPath),
    seedDataEngine: (raw["seed-data-engine"] as Record<string, string> | undefined) ?? null,
    queries: (raw.queries ?? []).map((q) => ({
      name: required(q.name, yamlPath, "query.name"),
      op: required(q.op, yamlPath, "query.op") as QuerySpec["op"],
      entity: required(q.entity, yamlPath, "query.entity"),
      by: (q.by as Record<string, unknown> | undefined) ?? null,
      data: (q.data as Record<string, unknown> | undefined) ?? null,
      rows: (q.rows as Record<string, unknown>[] | undefined) ?? null,
      expectError: q["expect-error"] === true,
      relation: q.relation ?? null,
      insert: (q.insert as Record<string, unknown> | undefined) ?? null,
      guard: parseGuard(q.guard, yamlPath),
      filter: (q.filter as Record<string, unknown> | undefined) ?? null,
      sort: q.sort
        ? q.sort.map((s) => ({ field: s.field ?? "", dir: (s.dir as "asc" | "desc") ?? "asc" }))
        : null,
      limit: q.limit ?? null,
      offset: q.offset ?? null,
      expect: q.expect,
    })),
  };
}

// ---------- helpers ----------

function parseGuard(raw: unknown, path: string): GuardSpec | null {
  if (raw === undefined || raw === null) return null;
  const g = raw as Record<string, unknown>;
  const from = g["from"];
  if (typeof g["field"] !== "string" || typeof g["to"] !== "string" || !Array.isArray(from) || from.length === 0
    || !from.every((f) => typeof f === "string")) {
    throw new Error(`${path}: 'guard' needs a string 'field', a non-empty string list 'from' and a string 'to'`);
  }
  return { field: g["field"], from: from as string[], to: g["to"], condition: g["condition"] ?? null };
}

function listYaml(dir: string): string[] {
  return readdirSync(dir)
    .filter((f) => f.endsWith(".yaml"))
    .sort()
    .map((f) => join(dir, f));
}

function required<T>(value: T | undefined | null, path: string, field: string): T {
  if (value === undefined || value === null) throw new Error(`${path}: missing '${field}'`);
  return value;
}

function resolveRel(base: string, rel: string | undefined | null): string | null {
  return rel ? resolve(base, rel) : null;
}

// A key this runner does not know is refused, so a typo cannot silently run the default.
function schemaSettings(raw: Record<string, unknown> | undefined, path: string, key: string): MigrationSchemaSettings {
  if (raw === undefined || raw === null) return {};
  const out: { foreignKeyIndexes?: boolean } = {};
  for (const [k, v] of Object.entries(raw)) {
    if (k === "foreignKeyIndexes" && typeof v === "boolean") out.foreignKeyIndexes = v;
    else throw new Error(`${path}: ${key}.${k} is not a schema setting this runner applies (known: foreignKeyIndexes, a boolean)`);
  }
  return out;
}

// ---------- YAML wire shapes (hyphenated keys per the fixture format) ----------

interface MigrationYaml {
  name?: string;
  description?: string;
  "seed-metadata"?: string;
  "seed-data"?: string;
  "target-metadata"?: string;
  "target-metadata-inline"?: string;
  "seed-schema-settings"?: Record<string, unknown>;
  "schema-settings"?: Record<string, unknown>;
  provision?: string;
  "connect-as"?: string;
  env?: Record<string, string>;
  expect?: {
    refused?: string;
    "session-user"?: string;
    blocked?: { kind?: string; "reason-contains"?: string }[];
    "up-contains"?: string[];
    "up-empty"?: boolean;
    "apply-up-then-query"?: { sql?: string; rows?: Record<string, unknown>[] };
  };
}

interface QueryYaml {
  name?: string;
  description?: string;
  "seed-data"?: string;
  "seed-data-engine"?: unknown;
  engines?: unknown;
  queries?: {
    name?: string;
    op?: string;
    entity?: string;
    by?: unknown;
    data?: unknown;
    rows?: unknown;
    "expect-error"?: boolean;
    relation?: string;
    insert?: unknown;
    guard?: unknown;
    filter?: unknown;
    sort?: { field?: string; dir?: string }[];
    limit?: number;
    offset?: number;
    expect?: unknown;
  }[];
}

function parseEngines(raw: unknown, yamlPath: string): QueryEngine[] | null {
  if (raw === undefined || raw === null) return null;
  if (!Array.isArray(raw) || raw.length === 0 || !raw.every((e) => (QUERY_ENGINES as readonly unknown[]).includes(e))) {
    throw new Error(`${yamlPath}: 'engines' must be a non-empty list drawn from ${QUERY_ENGINES.join(", ")}`);
  }
  return raw as QueryEngine[];
}
