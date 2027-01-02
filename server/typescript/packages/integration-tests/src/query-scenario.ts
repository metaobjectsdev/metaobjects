// query-scenario.ts — execute a QueryScenario end-to-end:
//   1. Provision the schema by executing the committed canonical schema DDL
//      (fixtures/persistence-conformance/canonical/schema.postgres.sql).
//   2. Execute seed-data SQL.
//   3. For each QuerySpec: translate to ObjectManager call, normalize, compare.
//
// TS no longer synthesizes the query-scenario schema from metadata — it is the
// single PRODUCER of one committed DDL artifact (drift-checked by
// schema-artifact.test.ts) that every port executes verbatim. See
// docs/superpowers/specs/2026-05-30-ts-schema-authority-consolidation-design.md.
//
// COMMENT ON / enum CHECK are still C#-only (TS migrate-ts doesn't emit them).
// None of the current query scenarios depend on those, so the artifact omits them.

import { ObjectManager, type Filter } from "@metaobjectsdev/runtime-ts";
import { proveFile } from "@metaobjectsdev/conformance/proof";
import { kyselyDriver } from "@metaobjectsdev/runtime-ts/drivers";
import {
  type ExprNode, type MetaRoot,
  TYPE_OBJECT, TYPE_IDENTITY, TYPE_FIELD, FIELD_SUBTYPE_DECIMAL,
  IDENTITY_SUBTYPE_PRIMARY, IDENTITY_ATTR_FIELDS,
} from "@metaobjectsdev/metadata";
import { Kysely, PostgresDialect } from "kysely";
import { Pool } from "pg";

import { readCanonicalSchemaSql } from "./canonical-schema.ts";
import { reportDecimalFields, toWireRow, type WireEngine } from "./engine-wire.ts";
import { loadMetadataDir } from "./load-metadata.ts";
import { canonicalJson, normalizeRow } from "./normalization.ts";
import { pgPoolCloser } from "./pg-pool-close.ts";
import { executeSql } from "./postgres-sql.ts";
import type { QueryScenario, QuerySpec } from "./scenario.ts";
import { registerTemporalParsers } from "./temporal-parsers.ts";

// node-postgres type parsers are process-global; register the canonical
// temporal parsers once at module load so every pg-backed read (Kysely
// included) returns the wire forms pinned in normalization.md.
registerTemporalParsers();

export async function runQueryScenario(
  scenario: QueryScenario,
  connectionUri: string,
  canonicalDir: string,
): Promise<void> {
  // 1. Provision the schema from the committed canonical DDL — the single
  //    TS-produced artifact every port executes. (No per-scenario synthesis.)
  await executeSql(connectionUri, readCanonicalSchemaSql());

  // The ObjectManager still needs the loaded metadata to map entities → rows.
  const root = await loadMetadataDir(canonicalDir);

  // 2. Seed data.
  if (scenario.seedData && scenario.seedData.trim().length > 0)
    await executeSql(connectionUri, scenario.seedData);

  // Pin the session timezone to UTC so TIMESTAMPTZ wire text always renders a
  // `+00` offset; canonicalTimestamptz converts any offset to UTC regardless,
  // but UTC sessions keep the read deterministic across host timezones.
  const pool = new Pool({ connectionString: connectionUri, options: "-c timezone=UTC" });
  const kysely = new Kysely<Record<string, never>>({
    dialect: new PostgresDialect({ pool }),
  });
  const closePool = pgPoolCloser(pool, () => kysely.destroy());
  try {
    // kyselyDriver wants Kysely<Record<string, Row>>; the actual row types are
    // resolved per-query so the placeholder generic is harmless.
    const driver = kyselyDriver({ db: kysely as never, dialect: "postgres" });
    // The runtime's column naming is the root's, from the corpus's
    // .metaobjects/config.json (ADR-0058) — the same file the committed schema artifact
    // was generated under, so the ObjectManager addresses the columns the schema has.
    const om = new ObjectManager({ metadata: root, driver });
    await runScenarioQueries(scenario, om, root, "postgres");
  } finally {
    await closePool();
  }
}

/**
 * Run a scenario's queries through `om` and hold each result to `expect`, the Postgres wire
 * value, unchanged for every engine: a non-Postgres engine's driver spelling is mapped onto it
 * first (engine-wire.ts), the expectation is never loosened. Shared by every engine's runner so
 * the DSL translation and the comparison cannot drift between them.
 */
export async function runScenarioQueries(
  scenario: QueryScenario,
  om: ObjectManager,
  root: MetaRoot,
  /** The driver's wire spelling. The D1 lane passes "sqlite" — D1 IS SQLite at the SQL level. */
  engine: "postgres" | WireEngine,
  /** Failure-message label, when the wire spelling is not the engine's name (the D1 lane). */
  label?: string,
): Promise<void> {
  for (const spec of scenario.queries) {
    if (spec.expectError) {
      let threw = false;
      try {
        await execute(om, root, spec);
      } catch {
        threw = true;
      }
      if (!threw) {
        throw new Error(
          `${scenario.sourcePath} / ${spec.name}: expected the ${spec.op} to FAIL, but it succeeded`,
        );
      }
      continue;
    }
    const actual = toEngineWire(engine, spec, await execute(om, root, spec));
    assertDecimalsTyped(scenario.sourcePath, spec, actual, root, label ?? engine);
    assertResult(scenario.sourcePath, spec, actual, label ?? engine);
  }
  proveFile(scenario.sourcePath);
}

/** ADR-0019 Amendment 1, W1 — written out here, not imported, so the gate does not trust the code under test. */
const DECIMAL_CANONICAL_RE = /^-?(0|[1-9][0-9]*)(\.[0-9]*[1-9])?$/;

/**
 * The typed decimal gate (ADR-0019 Amendment 1, W1). `normalizeRow` routes by the SHAPE of a
 * value, so a decimal that arrived as a binary float (or as `"100.50"`) would be rewritten into
 * the expected string and pass. Before normalizing, every field the MODEL declares `decimal`
 * (an entity's own, or a report's, from report-shapes.json) must already be null or a string in
 * the canonical spelling the runtime owes the wire.
 */
function assertDecimalsTyped(scenarioPath: string, spec: QuerySpec, actual: unknown, root: MetaRoot, engine: string): void {
  if (spec.op === "count" || spec.op === "updateMany" || spec.op === "deleteMany" || spec.op === "delete" || spec.op === "guardedUpdate" || actual === null || actual === undefined) return;
  const rows = (Array.isArray(actual) ? actual : [actual]) as Record<string, unknown>[];
  const names = decimalFieldNames(root, spec.entity);
  if (names.length === 0) return;
  for (const row of rows) {
    for (const name of names) {
      const v = row[name];
      if (v === undefined || v === null) continue;
      if (typeof v !== "string") {
        throw new Error(
          `${scenarioPath} / ${spec.name}: decimal ${spec.entity}.${name} arrived as a binary ${typeof v} (${String(v)}) on ${engine}; ` +
            `a decimal is a canonical string at the runtime boundary`,
        );
      }
      if (!DECIMAL_CANONICAL_RE.test(v)) {
        throw new Error(
          `${scenarioPath} / ${spec.name}: decimal ${spec.entity}.${name} is ${JSON.stringify(v)} on ${engine}, not canonical ` +
            `(plain notation, no trailing fraction zeros)`,
        );
      }
    }
  }
}

function decimalFieldNames(root: MetaRoot, entity: string): readonly string[] {
  const own = root.children().find((c) => c.type === TYPE_OBJECT && c.name === entity);
  const declared = own === undefined
    ? []
    // ADR-0039: resolving. A decimal may be inherited via extends.
    : own.children().filter((c) => c.type === TYPE_FIELD && c.subType === FIELD_SUBTYPE_DECIMAL).map((c) => c.name);
  return [...new Set([...declared, ...reportDecimalFields(entity)])];
}

/** A row result from a non-Postgres engine, mapped from its driver's spelling onto the corpus' wire form. */
function toEngineWire(engine: "postgres" | WireEngine, spec: QuerySpec, actual: unknown): unknown {
  if (engine === "postgres") return actual;
  if ((spec.op === "list" || spec.op === "createMany") && Array.isArray(actual))
    return (actual as Record<string, unknown>[]).map((row) => toWireRow(engine, spec.entity, row));
  // get / create / update / roundtrip each return a single row (or null for a missing one).
  if ((spec.op === "get" || spec.op === "create" || spec.op === "update" || spec.op === "roundtrip")
    && actual !== null && typeof actual === "object" && !Array.isArray(actual))
    return toWireRow(engine, spec.entity, actual as Record<string, unknown>);
  return actual;
}

// ---------------------------------------------------------------------------
// DSL → ObjectManager
// ---------------------------------------------------------------------------

async function execute(om: ObjectManager, root: MetaRoot, spec: QuerySpec): Promise<unknown> {
  // The corpus DSL uses unprefixed op names (`eq`, `gt`, etc.); the runtime-ts
  // Filter uses the $-prefixed form. Translate at the boundary.
  const filter = spec.filter ? toRuntimeFilter(spec.filter) : undefined;
  const sort = spec.sort?.map((s) => [s.field, s.dir] as [string, "asc" | "desc"]);

  if (spec.op === "get") {
    if (!spec.by) throw new Error(`${spec.name}: op:get requires 'by'`);
    const ids = Object.values(spec.by);
    if (ids.length !== 1) throw new Error(`${spec.name}: op:get supports single-field 'by' only`);
    return await om.findById(spec.entity, ids[0]);
  }
  if (spec.op === "create") {
    if (!spec.data) throw new Error(`${spec.name}: op:create requires 'data'`);
    return await om.create(spec.entity, spec.data);
  }
  if (spec.op === "createMany") {
    if (!spec.rows) throw new Error(`${spec.name}: op:createMany requires 'rows'`);
    return await om.createMany(spec.entity, spec.rows);
  }
  if (spec.op === "update") {
    if (!spec.by) throw new Error(`${spec.name}: op:update requires 'by' (the record key)`);
    if (!spec.data) throw new Error(`${spec.name}: op:update requires 'data'`);
    const ids = Object.values(spec.by);
    if (ids.length !== 1) throw new Error(`${spec.name}: op:update supports single-field 'by' only`);
    return await om.update(spec.entity, ids[0], spec.data, { ifMissing: "throw" });
  }
  if (spec.op === "delete") {
    if (!spec.by) throw new Error(`${spec.name}: op:delete requires 'by' (the record key)`);
    const ids = Object.values(spec.by);
    if (ids.length !== 1) throw new Error(`${spec.name}: op:delete supports single-field 'by' only`);
    // Returns a boolean (true = a row was deleted). `expect: true|false`.
    return await om.delete(spec.entity, ids[0]);
  }
  if (spec.op === "updateMany") {
    // Returns the row count. An absent filter reaches the manager as empty, which it must refuse.
    if (!spec.data) throw new Error(`${spec.name}: op:updateMany requires 'data'`);
    return await om.updateMany(spec.entity, filter ?? {}, spec.data);
  }
  if (spec.op === "deleteMany") {
    return await om.deleteMany(spec.entity, filter ?? {});
  }
  if (spec.op === "count") {
    return await om.count(spec.entity, filter);
  }
  if (spec.op === "guardedUpdate") {
    if (!spec.by) throw new Error(`${spec.name}: op:guardedUpdate requires 'by' (the record key)`);
    if (!spec.guard) throw new Error(`${spec.name}: op:guardedUpdate requires 'guard'`);
    const ids = Object.values(spec.by);
    if (ids.length !== 1) throw new Error(`${spec.name}: op:guardedUpdate supports single-field 'by' only`);
    const { field, from, to, condition } = spec.guard;
    // Answers whether a row matched the guard; a follow-up get or count reads what was written.
    const row = await om.guardedUpdate(spec.entity, ids[0], {
      field, from, to, ...(condition === null ? {} : { condition: condition as ExprNode }),
    });
    return row !== null;
  }
  if (spec.op === "relate") {
    if (!spec.by) throw new Error(`${spec.name}: op:relate requires 'by' (the source record key)`);
    if (!spec.relation) throw new Error(`${spec.name}: op:relate requires 'relation'`);
    return await om.relate(spec.entity, spec.by, spec.relation);
  }
  if (spec.op === "roundtrip") {
    // WRITE round-trip: INSERT the row through the runtime write path (NOT raw
    // SQL), then read it back by PK so the write codec + read path are both
    // exercised. The inserted row's PK (server-generated or explicit) drives the
    // read-back, so identity-generated PKs (increment / gen_random_uuid) are
    // covered too.
    if (!spec.insert) throw new Error(`${spec.name}: op:roundtrip requires 'insert' (the row to write)`);
    const created = await om.create(spec.entity, spec.insert as Record<string, unknown>);
    const pkField = primaryKeyField(root, spec.entity);
    const readBack = await om.findById(spec.entity, created[pkField]);
    // The PK is excluded from the comparison: a server-/runtime-generated PK
    // (gen_random_uuid / increment) is non-deterministic, so `expect` asserts the
    // written field VALUES, not the identity. (A scenario that supplies an
    // explicit PK still has it dropped here — assert PK round-trips via op:get.)
    if (readBack !== null) delete (readBack as Record<string, unknown>)[pkField];
    return readBack;
  }
  // op: list
  const opts: { orderBy?: [string, "asc" | "desc"][]; limit?: number; offset?: number } = {};
  if (sort && sort.length > 0) opts.orderBy = sort;
  if (spec.limit != null) opts.limit = spec.limit;
  if (spec.offset != null) opts.offset = spec.offset;
  return await om.findMany(spec.entity, filter, opts);
}

/**
 * The single-field primary-key NAME for an entity, read from its
 * `identity.primary` `@fields`. `op: roundtrip` reads the inserted row back by
 * this key. Composite PKs are not supported by roundtrip (none of the
 * roundtrip-target entities declare one).
 */
function primaryKeyField(root: MetaRoot, entityName: string): string {
  // ADR-0039: effective children — resolve rather than rely on root being unextended.
  const entity = root.children().find((c) => c.type === TYPE_OBJECT && c.name === entityName);
  if (!entity) throw new Error(`op:roundtrip: unknown entity '${entityName}'`);
  // ADR-0039: effective children — a TPH subtype inherits its primary identity via extends.
  const primary = entity.children().find(
    (c) => c.type === TYPE_IDENTITY && c.subType === IDENTITY_SUBTYPE_PRIMARY,
  );
  if (!primary) throw new Error(`op:roundtrip: entity '${entityName}' has no primary identity`);
  // ADR-0039: effective attr — @fields may be inherited via the identity's extends.
  const raw = primary.attr(IDENTITY_ATTR_FIELDS);
  const fields = Array.isArray(raw) ? raw.map(String) : typeof raw === "string" ? [raw] : [];
  if (fields.length !== 1)
    throw new Error(`op:roundtrip: entity '${entityName}' requires a single-field primary key`);
  return fields[0]!;
}

function toRuntimeFilter(filter: Record<string, unknown>): Filter {
  // Lower every key on the filter object: `and` / `or` combinator arrays become `$and` / `$or`,
  // and field entries become `{ $op: value }`. Keeping all keys ensures sibling fields beside
  // `and` / `or` are never silently dropped.
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(filter)) {
    if (key === "and" && Array.isArray(value)) {
      out["$and"] = (value as Record<string, unknown>[]).map(toRuntimeFilter);
      continue;
    }
    if (key === "or" && Array.isArray(value)) {
      out["$or"] = (value as Record<string, unknown>[]).map(toRuntimeFilter);
      continue;
    }
    const ops$: Record<string, unknown> = {};
    for (const [op, operand] of Object.entries(value as Record<string, unknown>)) ops$["$" + op] = operand;
    out[key] = ops$;
  }
  return out as Filter;
}

// ---------------------------------------------------------------------------
// Assertions
// ---------------------------------------------------------------------------

const RECENT_TIMESTAMP_SENTINEL = "$recentTimestamp";
const RECENT_TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
const RECENT_WINDOW_MS = 60_000;

function assertResult(scenarioPath: string, spec: QuerySpec, actual: unknown, engine: string): void {
  const expectedJson = canonicalizeExpected(spec.expect, spec.op);
  const actualJson = canonicalizeActual(actual, spec.op, spec.expect, scenarioPath, spec.name, engine);
  if (expectedJson !== actualJson)
    throw new Error(
      `${scenarioPath} / ${spec.name}: result mismatch on ${engine}\n  expected: ${expectedJson}\n  actual:   ${actualJson}`,
    );
}

function matchTimestampSentinels(
  row: Record<string, unknown>,
  expectedRow: unknown,
  scenarioPath: string,
  queryName: string,
  engine: string,
): Record<string, unknown> {
  if (expectedRow === null || typeof expectedRow !== "object" || Array.isArray(expectedRow)) return row;
  const exp = expectedRow as Record<string, unknown>;
  let out: Record<string, unknown> | null = null;
  for (const [k, ev] of Object.entries(exp)) {
    if (ev !== RECENT_TIMESTAMP_SENTINEL) continue;
    const av = row[k];
    if (typeof av !== "string" || !RECENT_TIMESTAMP_RE.test(av)) {
      throw new Error(
        `${scenarioPath} / ${queryName}: expected ${k} to be a recent UTC ISO timestamp on ${engine}, got ${JSON.stringify(av)}`,
      );
    }
    const ms = Date.parse(av);
    if (Number.isNaN(ms) || Math.abs(Date.now() - ms) > RECENT_WINDOW_MS) {
      throw new Error(
        `${scenarioPath} / ${queryName}: expected ${k} to be within ${RECENT_WINDOW_MS}ms of now on ${engine}, got ${JSON.stringify(av)}`,
      );
    }
    out ??= { ...row };
    out[k] = RECENT_TIMESTAMP_SENTINEL;
  }
  return out ?? row;
}

function canonicalizeExpected(expect: unknown, op: QuerySpec["op"]): string {
  if (op === "count" || op === "updateMany" || op === "deleteMany") {
    const n = typeof expect === "number" ? expect : Number.parseInt(String(expect), 10);
    if (Number.isNaN(n)) throw new Error(`op:${op} expects an integer, got: ${expect}`);
    return String(n);
  }
  // `delete` returns a boolean outcome (true = a row was deleted).
  if (op === "delete" || op === "guardedUpdate") return String(expect === true);
  // `relate` (M:N navigation) is a SET — order is not part of the contract, so
  // sort both sides for a deterministic, port-agnostic comparison. `list` keeps
  // its order (the scenario pins it via `sort:`).
  if (op === "relate") return canonicalRowSet((expect ?? []) as Record<string, unknown>[]);
  return canonicalJson(expect);
}

function canonicalizeActual(
  actual: unknown,
  op: QuerySpec["op"],
  expected: unknown,
  scenarioPath: string,
  queryName: string,
  engine: string,
): string {
  if (op === "count" || op === "updateMany" || op === "deleteMany") return String(actual);
  if (op === "delete" || op === "guardedUpdate") return String(actual === true);
  if (op === "relate") {
    const rows = (Array.isArray(actual) ? actual : actual == null ? [] : [actual]) as Record<string, unknown>[];
    return canonicalRowSet(rows.map(normalizeRow));
  }
  if (actual === null || actual === undefined) return "null";
  // get / create / update / roundtrip each return a single row.
  if (op === "get" || op === "create" || op === "update" || op === "roundtrip") {
    const normalized = normalizeRow(actual as Record<string, unknown>);
    return canonicalJson(matchTimestampSentinels(normalized, expected, scenarioPath, queryName, engine));
  }
  // op: list / createMany
  const rows = actual as Record<string, unknown>[];
  const expectedRows = Array.isArray(expected) ? expected : [];
  return canonicalJson(
    rows.map((r, i) => matchTimestampSentinels(normalizeRow(r), expectedRows[i], scenarioPath, queryName, engine)),
  );
}

/** Canonicalize a row collection as an order-independent set (sorted by row JSON). */
function canonicalRowSet(rows: Record<string, unknown>[]): string {
  const each = rows.map((r) => canonicalJson(r)).sort();
  return `[${each.join(",")}]`;
}
