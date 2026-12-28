/**
 * View migration lifecycle — the REAL gate, against a live Postgres.
 *
 * THE BUG THIS EXISTS TO PREVENT
 *
 * Postgres does not store view SQL. It stores the parse tree, and `pg_get_viewdef()`
 * deparses it back in Postgres's own style — so the text we emit can never be read
 * back. The diff used to compare those two texts, which meant every managed view
 * reported as "changed" on EVERY migrate, forever, on a schema with zero metadata
 * changes. `meta migrate` never converged and `verify --db` was permanently red for any
 * project with a projection.
 *
 * Nothing caught it because nothing in the repo ever ran the migrate pipeline TWICE
 * against a real database with a view in it. Every view test either hand-built both
 * sides of the comparison (so they matched by construction — a state that cannot occur
 * against real PG) or applied once and then queried rows. `emit` and `introspect` had
 * never been in the same room.
 *
 * So: every test below applies to a REAL engine and then RE-DIFFS. A gate that cannot
 * see the round trip cannot see this class of bug.
 */

import { splitSqlStatements } from "@metaobjectsdev/migrate-ts";
import { describe, test, expect, beforeAll, afterAll, beforeEach } from "bun:test";
import {
  buildExpectedSchema, diff, emit, introspectPostgres, postgresViewReplaceProbe, collectUnmanagedNames,
  type AllowOptions, type SchemaSnapshot,
} from "@metaobjectsdev/migrate-ts";
import { buildProjectionViews } from "@metaobjectsdev/codegen-ts";
import { MetaDataLoader, InMemoryStringSource } from "@metaobjectsdev/metadata";
import { Kysely, PostgresDialect, sql } from "kysely";
import { Pool } from "pg";
import { pgPoolCloser } from "../src/pg-pool-close.ts";
import { startPostgres, type RunningPg } from "../src/postgres-container.ts";

/** The project setting `"naming": { "columns": "literal" }` (ADR-0058), set where the
 *  project-aware load sets it: on the loaded root. */
function literalColumns<T>(root: T): T {
  (root as unknown as { physicalNaming: unknown }).physicalNaming = { columns: "literal", tables: "snake_case" };
  return root;
}

/**
 * A Program table plus a ProgramSummary projection over it (one passthrough + one
 * aggregate). `extraFields` lets a test append or insert projection fields to exercise
 * the replace-vs-drop decision.
 */
function meta(opts: { summaryFields: string[] }): string {
  return `{
    "metadata.root": {
      "package": "acme",
      "children": [
        { "object.entity": { "name": "Program", "children": [
          { "source.rdb": {} },
          { "field.long":   { "name": "id" } },
          { "field.string": { "name": "title",  "@required": true } },
          { "field.string": { "name": "status", "@required": true } },
          { "identity.primary": { "name": "id", "@fields": "id", "@generation": "increment" } },
          { "relationship.aggregation": { "name": "weeks", "@cardinality": "many", "@objectRef": "Week" } }
        ] } },
        { "object.entity": { "name": "Week", "children": [
          { "source.rdb": {} },
          { "field.long": { "name": "id" } },
          { "field.long": { "name": "programId", "@required": true } },
          { "identity.primary":   { "name": "id", "@fields": "id", "@generation": "increment" } },
          { "identity.reference": { "name": "ref_program", "@fields": "programId", "@references": "Program" } }
        ] } },
        { "object.projection": { "name": "ProgramSummary", "children": [
          { "source.rdb": { "@kind": "view", "@table": "v_program_summary" } },
          { "identity.primary": { "name": "id", "extends": "Program.id", "@fields": "id" } },
          { "field.long": { "name": "id", "extends": "Program.id", "children": [
            { "origin.passthrough": { "@from": "Program.id" } } ] } },
          ${opts.summaryFields.join(",\n          ")}
        ] } }
      ]
    }
  }`;
}

const PASSTHROUGH_TITLE = `{ "field.string": { "name": "title", "children": [
            { "origin.passthrough": { "@from": "Program.title" } } ] } }`;
const PASSTHROUGH_STATUS = `{ "field.string": { "name": "status", "children": [
            { "origin.passthrough": { "@from": "Program.status" } } ] } }`;
const AGG_WEEK_COUNT = `{ "field.long": { "name": "weekCount", "children": [
            { "origin.aggregate": { "@agg": "count", "@of": "Week.id", "@via": "Program.weeks" } } ] } }`;

// #208 — an @sql projection view: a hand-written body the tool REGISTERS + fingerprints
// + drift-checks but never parses. The body is verbatim SQL over `programs`; the fields
// are pure extends-bound shape (no origin.* — that would be two sources of truth). This
// rides the exact fingerprint/adopt-view pipeline the synthesized body already uses.
const SQL_VIEW_BODY = `SELECT id AS id, title AS title FROM programs WHERE status = 'active'`;
function metaSql(): string {
  return `{
    "metadata.root": {
      "package": "acme",
      "children": [
        { "object.entity": { "name": "Program", "children": [
          { "source.rdb": {} },
          { "field.long":   { "name": "id" } },
          { "field.string": { "name": "title",  "@required": true } },
          { "field.string": { "name": "status", "@required": true } },
          { "identity.primary": { "name": "id", "@fields": "id", "@generation": "increment" } }
        ] } },
        { "object.projection": { "name": "ActivePrograms", "children": [
          { "source.rdb": { "@kind": "view", "@view": "v_active_programs", "@sql": ${JSON.stringify(SQL_VIEW_BODY)} } },
          { "identity.primary": { "name": "id", "extends": "Program.id", "@fields": "id" } },
          { "field.long":   { "name": "id",    "extends": "Program.id" } },
          { "field.string": { "name": "title", "extends": "Program.title" } }
        ] } }
      ]
    }
  }`;
}

// #208 @unmanaged — Flyway / a hand-migration owns the DB object's DDL. meta migrate
// must never create, drop, or drift-check it.
function metaUnmanagedView(): string {
  return `{
    "metadata.root": { "package": "acme", "children": [
      { "object.entity": { "name": "Program", "children": [
        { "source.rdb": {} },
        { "field.long":   { "name": "id" } },
        { "field.string": { "name": "title", "@required": true } },
        { "identity.primary": { "name": "id", "@fields": "id", "@generation": "increment" } }
      ] } },
      { "object.projection": { "name": "ExtPrograms", "children": [
        { "source.rdb": { "@kind": "view", "@view": "v_ext_programs", "@unmanaged": true } },
        { "identity.primary": { "name": "id", "extends": "Program.id", "@fields": "id" } },
        { "field.long":   { "name": "id",    "extends": "Program.id" } },
        { "field.string": { "name": "title", "extends": "Program.title" } }
      ] } }
    ] }
  }`;
}

// An @unmanaged TABLE (the Flyway-owned-entity case) with a MANAGED table holding an FK
// into it — exercises the entityToTable retention (the FK must resolve the external
// table's physical name even though we emit no descriptor for it).
function metaUnmanagedTable(): string {
  return `{
    "metadata.root": { "package": "acme", "children": [
      { "object.entity": { "name": "Legacy", "children": [
        { "source.rdb": { "@table": "legacy_accounts", "@unmanaged": true } },
        { "field.long": { "name": "id" } },
        { "identity.primary": { "name": "id", "@fields": "id", "@generation": "increment" } }
      ] } },
      { "object.entity": { "name": "Order", "children": [
        { "source.rdb": { "@table": "orders" } },
        { "field.long": { "name": "id" } },
        { "field.long": { "name": "legacyId", "@required": true } },
        { "identity.primary":   { "name": "id", "@fields": "id", "@generation": "increment" } },
        { "identity.reference": { "name": "ref_legacy", "@fields": "legacyId", "@references": "Legacy" } }
      ] } }
    ] }
  }`;
}

let pg: RunningPg;
let k: Kysely<Record<string, unknown>>;
let closeK: (() => Promise<void>) | undefined;

// One container for the file; each test gets a pristine `public` schema. Spinning a
// container per test costs ~5s each and blows the hook timeout.
beforeAll(async () => {
  pg = await startPostgres();
  const pool = new Pool({ connectionString: pg.connectionUri });
  k = new Kysely<Record<string, unknown>>({
    dialect: new PostgresDialect({ pool }),
  });
  closeK = pgPoolCloser(pool, () => k.destroy());
}, 120_000);

afterAll(async () => {
  await closeK?.();
  await pg?.stop();
}, 60_000);

beforeEach(async () => {
  await sql.raw("DROP SCHEMA IF EXISTS reporting CASCADE").execute(k);
  await sql.raw("DROP SCHEMA public CASCADE").execute(k);
  await sql.raw("CREATE SCHEMA public").execute(k);
  await sql.raw("CREATE SCHEMA reporting").execute(k);
});

/**
 * A downstream application's own view, built on ours and living in ITS OWN schema.
 *
 * The separate schema is the realistic shape AND the sharp edge: the diff scopes itself
 * to the schemas the model declares, so `reporting` is invisible to it — but a
 * `DROP ... CASCADE` does not care about our scoping and would destroy this anyway.
 */
async function createDownstreamDependent(): Promise<void> {
  await sql.raw(
    `CREATE VIEW reporting."downstream_report" AS SELECT "title" FROM public."v_program_summary"`,
  ).execute(k);
}

async function applyRaw(text: string): Promise<void> {
  // Statement-split must not shred the CASCADE warning banner or a view body — split on
  // ";\n" boundaries the emitter actually produces, then drop empties.
  for (const stmt of splitSqlStatements(text)) {
    await sql.raw(stmt.endsWith(";") ? stmt : `${stmt};`).execute(k);
  }
}

async function expectedFor(metaJson: string): Promise<SchemaSnapshot> {
  const root = (await new MetaDataLoader().load([new InMemoryStringSource(metaJson)])).root;
  return buildExpectedSchema(literalColumns(root), {
    views: buildProjectionViews(literalColumns(root), { dialect: "postgres" }),
  });
}

/** The full production pipeline: build → introspect → diff → emit → apply. The CLI
 *  threads collectUnmanagedNames into the diff (#208 §7); mirror that here so an
 *  @unmanaged object is excluded from the act side. */
async function migrate(metaJson: string, allow: AllowOptions = {}) {
  const root = (await new MetaDataLoader().load([new InMemoryStringSource(metaJson)])).root;
  const expected = buildExpectedSchema(literalColumns(root), {
    views: buildProjectionViews(literalColumns(root), { dialect: "postgres" }),
  });
  const unmanagedNames = collectUnmanagedNames(root);
  const result = await diff({ expected, actual: await introspectPostgres(k), dialect: "postgres", viewReplaceProbe: postgresViewReplaceProbe(k), allow, unmanagedNames });
  const emittable = result.changes.filter((c) => c.status.state !== "blocked");
  const { up, down } = emittable.length === 0
    ? { up: "", down: "" }
    : emit(emittable, { dialect: "postgres" });
  if (result.blocked.length === 0 && up.trim().length > 0) await applyRaw(up);
  return { expected, unmanagedNames, result, up, down };
}

/** THE gate: a second `meta migrate` against the just-migrated DB must be a no-op. */
async function assertConverged(expected: SchemaSnapshot, allow: AllowOptions = {}, unmanagedNames: string[] = []): Promise<void> {
  const followup = await diff({ expected, actual: await introspectPostgres(k), dialect: "postgres", viewReplaceProbe: postgresViewReplaceProbe(k), allow, unmanagedNames });
  if (followup.changes.length > 0) {
    console.error("NOT CONVERGED — a second `meta migrate` would emit:");
    for (const c of followup.changes) console.error("  -", c.kind, JSON.stringify(c).slice(0, 200));
  }
  expect(followup.changes).toEqual([]);
}

async function viewCols(name: string): Promise<string[]> {
  const r = await sql.raw(
    `SELECT column_name FROM information_schema.columns
      WHERE table_name = '${name}' ORDER BY ordinal_position`,
  ).execute(k);
  return (r.rows as { column_name: string }[]).map((x) => x.column_name);
}

/** `name` may be bare (assumed public) or schema-qualified. */
async function relationExists(name: string): Promise<boolean> {
  const qualified = name.includes(".") ? name : `public.${name}`;
  const r = await sql.raw(`SELECT to_regclass('${qualified}') IS NOT NULL AS ok`).execute(k);
  return (r.rows[0] as { ok: boolean }).ok;
}

async function viewComment(name: string): Promise<string | null> {
  const r = await sql.raw(
    `SELECT obj_description('public.${name}'::regclass, 'pg_class') AS c`,
  ).execute(k);
  return (r.rows[0] as { c: string | null }).c;
}

describe("view lifecycle — real Postgres", () => {
  // -------------------------------------------------------------------------
  // The bug itself.
  // -------------------------------------------------------------------------

  test("CONVERGENCE: a projection view migrates once, then a second migrate is a NO-OP", async () => {
    const m = meta({ summaryFields: [PASSTHROUGH_TITLE, AGG_WEEK_COUNT] });
    const { expected, up } = await migrate(m);

    // The view is stamped with a fingerprint of the body we generated. Without the
    // stamp there is nothing to compare against, because Postgres will hand back a
    // DEPARSED body that never equals what we wrote.
    expect(up).toContain(`CREATE VIEW "v_program_summary" AS`);
    expect(up).toMatch(/COMMENT ON VIEW "v_program_summary" IS 'metaobjects:v1:sha256:[0-9a-f]{64}'/);
    expect(await viewComment("v_program_summary")).toMatch(/^metaobjects:v1:sha256:[0-9a-f]{64}$/);

    // THE regression gate. Before the fix this re-diff emitted `replace-view` — on
    // every run, forever, with zero metadata changes.
    await assertConverged(expected);
  });

  test("CONVERGENCE holds across a THIRD migrate (the pipeline is genuinely idempotent)", async () => {
    const m = meta({ summaryFields: [PASSTHROUGH_TITLE, AGG_WEEK_COUNT] });
    await migrate(m);
    const second = await migrate(m);
    expect(second.up.trim()).toBe("");
    await assertConverged(second.expected);
  });

  // #213 — a write-through ENTITY (FR-024 §7 read-view): the writable table carries
  // NO derived column, its replica view IS emitted, and the whole thing converges on
  // a real engine (emit → apply → introspect → re-diff EMPTY). This gates BOTH holes
  // end-to-end: hole 1 (derived-field leak into the table) and hole 2 (view never
  // emitted). literal naming strategy → column names are the field names verbatim.
  test("CONVERGENCE: a write-through entity's table (no derived col) + replica view migrate once, then NO-OP (#213)", async () => {
    const m = JSON.stringify({ "metadata.root": { package: "acme", children: [
      { "object.entity": { name: "Customer", children: [
        { "source.rdb": { "@table": "customers" } },
        { "field.long": { name: "id" } },
        { "field.string": { name: "name" } },
        { "identity.primary": { name: "pk", "@fields": "id" } },
      ] } },
      { "object.entity": { name: "Order", children: [
        { "source.rdb": { "@role": "primary", "@table": "orders" } },
        { "source.rdb": { "@role": "replica", "@kind": "view", "@table": "v_order_with_customer" } },
        { "field.long": { name: "id" } },
        { "field.long": { name: "customerId", "@required": true } },
        { "field.string": { name: "customerName", children: [
          { "origin.passthrough": { "@from": "Customer.name", "@via": "Order.customer" } } ] } },
        { "relationship.association": { name: "customer", "@objectRef": "Customer", "@cardinality": "one" } },
        { "identity.primary": { name: "pk", "@fields": "id" } },
        { "identity.reference": { name: "ref_customer", "@fields": "customerId", "@references": "Customer" } },
      ] } },
    ]}});
    const { expected, up } = await migrate(m);

    // The writable table is created WITHOUT the derived column; the replica view is created.
    expect(up).toContain(`CREATE TABLE "orders"`);
    expect(up).toContain(`CREATE VIEW "v_order_with_customer" AS`);
    // The orders TABLE carries only the stored fields — never the derived customerName.
    expect(await viewCols("orders")).toEqual(["id", "customerId"]);
    // The VIEW exposes o.* (stored) + the derived join column.
    expect(await viewCols("v_order_with_customer")).toEqual(["id", "customerId", "customerName"]);

    // THE gate: a second migrate against the just-migrated DB is a no-op.
    await assertConverged(expected);
  });

  // #214 — the READ half runtime data contract. The generated read-half code writes the
  // TABLE (no derived col) then re-reads the row THROUGH the replica view by PK (create's
  // re-read, findById, list all SELECT from the view). This exercises exactly that query
  // shape against real PG — insert stored columns into the table, re-read from the view by
  // the inserted PK — and asserts the derived customerName is populated from the join. (The
  // generated code that emits this shape is separately gated to type-check by
  // issue-214-read-half-compile.test.ts on both dialects.)
  test("READ HALF: a row written to the table re-reads through the view by PK WITH the derived field (#214)", async () => {
    const m = JSON.stringify({ "metadata.root": { package: "acme", children: [
      { "object.entity": { name: "Customer", children: [
        { "source.rdb": { "@table": "customers" } },
        { "field.long": { name: "id" } },
        { "field.string": { name: "name" } },
        { "identity.primary": { name: "pk", "@fields": "id", "@generation": "increment" } },
      ] } },
      { "object.entity": { name: "Order", children: [
        { "source.rdb": { "@role": "primary", "@table": "orders" } },
        { "source.rdb": { "@role": "replica", "@kind": "view", "@table": "v_order_with_customer" } },
        { "field.long": { name: "id" } },
        { "field.long": { name: "customerId", "@required": true } },
        { "field.string": { name: "customerName", children: [
          { "origin.passthrough": { "@from": "Customer.name", "@via": "Order.customer" } } ] } },
        { "relationship.association": { name: "customer", "@objectRef": "Customer", "@cardinality": "one" } },
        { "identity.primary": { name: "pk", "@fields": "id", "@generation": "increment" } },
        { "identity.reference": { name: "ref_customer", "@fields": "customerId", "@references": "Customer" } },
      ] } },
    ]}});
    await migrate(m);

    // Write ONLY the stored columns to the base table (the derived customerName is
    // never written — it does not exist on the table, per #213). Capture the inserted PK,
    // exactly as the generated create does via `.returning()`.
    await sql.raw(`INSERT INTO "customers" ("name") VALUES ('Acme Corp')`).execute(k);
    const ins = await sql.raw(
      `INSERT INTO "orders" ("customerId") VALUES ((SELECT "id" FROM "customers" WHERE "name" = 'Acme Corp')) RETURNING "id"`,
    ).execute(k);
    const newId = (ins.rows[0] as { id: number }).id;

    // The generated create/findById RE-READ shape: SELECT from the VIEW WHERE pk = <inserted>.
    // The derived customerName is populated from the join — read-your-writes returns it.
    const reread = await sql.raw(
      `SELECT "id", "customerId", "customerName" FROM "v_order_with_customer" WHERE "id" = ${newId} LIMIT 1`,
    ).execute(k);
    expect(reread.rows.length).toBe(1);
    expect((reread.rows[0] as { customerName: string }).customerName).toBe("Acme Corp");
  });

  // #207 — a projection row-scope @filter lowers to an outer WHERE. The view must
  // round-trip on a real engine (emit → apply → introspect → re-diff EMPTY, exactly
  // like the convergence gate above — Postgres deparses the WHERE, so a text compare
  // would never converge), AND it must actually FILTER: rows failing the predicate
  // are absent from the view. literal naming → column names are the field names.
  test("CONVERGENCE + SUBSET: a projection @filter lowers to a WHERE, converges, and the view returns only matching rows (#207)", async () => {
    const m = JSON.stringify({ "metadata.root": { package: "acme", children: [
      { "object.entity": { name: "Program", children: [
        { "source.rdb": { "@table": "programs" } },
        { "field.long": { name: "id" } },
        { "field.string": { name: "title", "@required": true } },
        { "field.string": { name: "status", "@required": true } },
        { "identity.primary": { name: "id", "@fields": "id", "@generation": "increment" } },
      ] } },
      { "object.projection": { name: "ActivePrograms", "@filter": { status: { eq: "active" } }, children: [
        { "source.rdb": { "@kind": "view", "@table": "v_active_programs" } },
        { "identity.primary": { name: "id", extends: "Program.id", "@fields": "id" } },
        { "field.long": { name: "id", extends: "Program.id", children: [
          { "origin.passthrough": { "@from": "Program.id" } } ] } },
        { "field.string": { name: "title", children: [
          { "origin.passthrough": { "@from": "Program.title" } } ] } },
        { "field.string": { name: "status", children: [
          { "origin.passthrough": { "@from": "Program.status" } } ] } },
      ] } },
    ]}});
    const { expected, up } = await migrate(m);

    // The view carries the row-scope WHERE (literal strategy → bare column, base alias p).
    expect(up).toContain(`CREATE VIEW "v_active_programs" AS`);
    expect(up).toMatch(/WHERE p\.status = 'active'/);

    // THE gate: the filtered view round-trips (a deparsed WHERE would never text-match).
    await assertConverged(expected);

    // And it actually FILTERS: two matching rows + one non-matching; the view omits the latter.
    await sql.raw(
      `INSERT INTO "programs" ("title","status") VALUES ('Keep','active'),('Drop','archived'),('Keep2','active')`,
    ).execute(k);
    const rows = await sql.raw(`SELECT "title" FROM "v_active_programs" ORDER BY "title"`).execute(k);
    expect((rows.rows as { title: string }[]).map((r) => r.title)).toEqual(["Keep", "Keep2"]);
  });

  // #195 — the four projection read-model origin kinds (predicateAgg any/all,
  // collectAgg, computed, first) VALUE-probed on a real engine. The DDL-text tests
  // (codegen-ts view-ddl-emit.test.ts) pin the emitted COALESCE defaults but never
  // EXECUTE them; this runs the emitted view against real PG and asserts the
  // converged values — in particular the empty-related-set pins that only a real
  // engine can prove: any=false / all=true / collect=[] / first=null over zero rows.
  test("#195 VALUE PROBE: any/all/collect/computed/first converge on real PG, incl. empty-set pins", async () => {
    const m = JSON.stringify({ "metadata.root": { package: "acme", children: [
      { "object.entity": { name: "Program", children: [
        { "source.rdb": { "@table": "programs" } },
        { "field.long": { name: "id" } },
        { "field.string": { name: "status", "@required": true } },
        { "identity.primary": { name: "id", "@fields": "id", "@generation": "increment" } },
        { "relationship.aggregation": { name: "weeks", "@cardinality": "many", "@objectRef": "Week" } },
      ] } },
      { "object.entity": { name: "Week", children: [
        { "source.rdb": { "@table": "weeks" } },
        { "field.long": { name: "id" } },
        { "field.long": { name: "programId", "@required": true } },
        { "field.string": { name: "label", "@required": true } },
        { "field.int": { name: "durationMinutes", "@required": true } },
        { "field.timestamp": { name: "createdAt", "@required": true } },
        { "identity.primary": { name: "id", "@fields": "id", "@generation": "increment" } },
        { "identity.reference": { name: "ref_program", "@fields": "programId", "@references": "Program" } },
      ] } },
      // #335 — the curated value object a WHOLE-OBJECT collect rolls Week rows up into.
      // Week also declares programId / durationMinutes / createdAt; the brief omits them,
      // and the emitted jsonb must contain ONLY the two declared members.
      { "object.value": { name: "WeekBrief", children: [
        { "field.long": { name: "id" } },
        { "field.string": { name: "label" } },
      ] } },
      { "object.projection": { name: "ProgramSummary", children: [
        { "source.rdb": { "@kind": "view", "@table": "v_program_summary" } },
        { "identity.primary": { name: "id", extends: "Program.id", "@fields": "id" } },
        { "field.long": { name: "id", extends: "Program.id", children: [
          { "origin.passthrough": { "@from": "Program.id" } } ] } },
        // predicateAgg — any/all over weeks whose durationMinutes > 60.
        { "field.boolean": { name: "anyLongWeek", children: [
          { "origin.aggregate": { "@agg": "any", "@via": "Program.weeks", "@filter": { durationMinutes: { gt: 60 } } } } ] } },
        { "field.boolean": { name: "allLongWeeks", children: [
          { "origin.aggregate": { "@agg": "all", "@via": "Program.weeks", "@filter": { durationMinutes: { gt: 60 } } } } ] } },
        // collectAgg — the week labels as a native array, ordered for determinism.
        { "field.string": { name: "weekLabels", isArray: true, children: [
          { "origin.aggregate": { "@agg": "collect", "@of": "Week.label", "@via": "Program.weeks", "@orderBy": ["label:asc"] } } ] } },
        // #335 collectObjectAgg — the whole WeekBrief per related row, beside the scalar
        // collect above, so both collect arms are exercised in ONE view on one engine.
        { "field.object": { name: "weekBriefs", isArray: true, "@objectRef": "WeekBrief", children: [
          { "origin.aggregate": { "@agg": "collect", "@via": "Program.weeks" } } ] } },
        // first — the most-recent week's label (null over an empty related set).
        { "field.string": { name: "latestWeekLabel", children: [
          { "origin.first": { "@of": "Week.label", "@via": "Program.weeks", "@orderBy": ["createdAt:desc"] } } ] } },
        // computed — a base-row expression (no related rows involved).
        { "field.boolean": { name: "isPublished", children: [
          { "origin.computed": { "@expr": { op: "eq", left: { field: "status" }, right: { value: "PUBLISHED" } } } } ] } },
      ] } },
    ]}});
    const { expected, up } = await migrate(m);
    expect(up).toContain(`CREATE VIEW "v_program_summary" AS`);
    // The empty-set COALESCE defaults are present in the emitted body...
    expect(up).toMatch(/COALESCE\(bool_or\([^)]*\) FILTER \(WHERE [^)]*\), FALSE\) AS "anyLongWeek"/);
    expect(up).toMatch(/COALESCE\(bool_and\([^)]*\) FILTER \(WHERE [^)]*\), TRUE\) AS "allLongWeeks"/);
    expect(up).toMatch(/COALESCE\(array_agg\([^)]*\) FILTER \(WHERE [^)]*\), '\{\}'\) AS "weekLabels"/);
    // #335 — jsonb, not json: PG's `json` has no equality or ordering operator, so the
    // json_agg(json_build_object(…) ORDER BY …) form does not even run.
    expect(up).toContain(
      `COALESCE(jsonb_agg(jsonb_build_object('id', w.id, 'label', w.label) ORDER BY w.id ASC) FILTER (WHERE w.id IS NOT NULL), '[]'::jsonb) AS "weekBriefs"`,
    );
    // THE gate: the view (aggregates + correlated-subquery + computed) round-trips.
    await assertConverged(expected);

    // Seed a POPULATED program and an EMPTY one (zero weeks).
    await sql.raw(`INSERT INTO "programs" ("id","status") VALUES (1,'PUBLISHED'),(2,'DRAFT')`).execute(k);
    await sql.raw(
      `INSERT INTO "weeks" ("id","programId","label","durationMinutes","createdAt") VALUES
         (1, 1, 'A', 30, '2026-01-01T00:00:00Z'),
         (2, 1, 'B', 90, '2026-02-01T00:00:00Z')`,
    ).execute(k);

    const rows = await sql.raw(
      `SELECT "id","anyLongWeek","allLongWeeks","weekLabels","weekBriefs","latestWeekLabel","isPublished"
         FROM "v_program_summary" ORDER BY "id"`,
    ).execute(k);
    type Row = {
      id: string; anyLongWeek: boolean; allLongWeeks: boolean;
      weekLabels: string[]; weekBriefs: { id: number; label: string }[];
      latestWeekLabel: string | null; isPublished: boolean;
    };
    const byId = new Map((rows.rows as Row[]).map((r) => [String(r.id), r]));

    // Populated program (id 1): one 30-min + one 90-min week.
    const full = byId.get("1")!;
    expect(full.anyLongWeek).toBe(true);        // 90 > 60
    expect(full.allLongWeeks).toBe(false);      // 30 is NOT > 60
    expect(full.weekLabels).toEqual(["A", "B"]); // native PG array, ordered by label
    // #335 — the node-postgres driver parses jsonb, so this is a real array of OBJECTS
    // (not a string). Members are the DECLARED two, in related-PK order; if programId /
    // durationMinutes / createdAt appear, "the declared VO IS the exposure" (#270) has
    // broken at the SQL tier.
    //
    // NOTE the id types, which are deliberately asserted rather than normalised away:
    // `Week.id` is a field.long -> BIGINT, and a TOP-LEVEL bigint column arrives as the
    // STRING "1" (node-postgres stringifies bigint to avoid precision loss) — see the
    // `id: string` row type above. The SAME value inside the rollup arrives as the NUMBER
    // 1, because jsonb_build_object serialises it as a JSON number and JSON has no bigint.
    // That asymmetry is inherent to a JSON-valued rollup, not a codegen bug, and it is
    // lossy above 2^53. Pinned here so a future change to either tier has to face it.
    expect(full.weekBriefs).toEqual([
      { id: 1, label: "A" },
      { id: 2, label: "B" },
    ]);
    expect(full.latestWeekLabel).toBe("B");     // most recent by createdAt
    expect(full.isPublished).toBe(true);        // status = 'PUBLISHED'

    // Empty program (id 2): ZERO weeks — the empty-set pins.
    const empty = byId.get("2")!;
    expect(empty.anyLongWeek).toBe(false);      // any over ∅ = false
    expect(empty.allLongWeeks).toBe(true);      // all over ∅ = true (vacuous)
    expect(empty.weekLabels).toEqual([]);       // collect over ∅ = [] (NOT null)
    expect(empty.weekBriefs).toEqual([]);       // whole-object collect over ∅ = [] too
    expect(empty.latestWeekLabel).toBeNull();   // first over ∅ = null
    expect(empty.isPublished).toBe(false);      // status = 'DRAFT'
  });

  // -------------------------------------------------------------------------
  // Non-destructive replace — the part that protects downstream applications.
  // -------------------------------------------------------------------------

  test("APPEND a projection field → CREATE OR REPLACE, and a downstream dependent SURVIVES", async () => {
    await migrate(meta({ summaryFields: [PASSTHROUGH_TITLE, AGG_WEEK_COUNT] }));

    await createDownstreamDependent();

    // Append a field — declared LAST, which is what makes it non-destructive: Postgres
    // permits CREATE OR REPLACE VIEW only when the existing columns are a PREFIX of the
    // new ones, and projection columns come out in declaration order.
    const m2 = meta({ summaryFields: [PASSTHROUGH_TITLE, AGG_WEEK_COUNT, PASSTHROUGH_STATUS] });
    const { expected, result, up } = await migrate(m2);

    const kinds = result.changes.map((c) => c.kind);
    expect(kinds).toContain("replace-view");
    expect(kinds).not.toContain("drop-view");     // ← the whole point
    expect(up).toContain("CREATE OR REPLACE VIEW");

    expect(await viewCols("v_program_summary")).toEqual(["id", "title", "weekCount", "status"]);
    // The downstream app's view is untouched and still queryable.
    expect(await relationExists("reporting.downstream_report")).toBe(true);
    await sql.raw(`SELECT * FROM reporting."downstream_report"`).execute(k);

    await assertConverged(expected);
  });

  test("REORDER (insert a field mid-list) → Postgres forbids OR REPLACE, so drop+create", async () => {
    await migrate(meta({ summaryFields: [PASSTHROUGH_TITLE, AGG_WEEK_COUNT] }));

    // status inserted in the MIDDLE — the existing columns are no longer a prefix of the
    // new ones, so an OR REPLACE would be rejected by Postgres at APPLY time. The diff
    // must decide that at PLAN time and route through drop+create instead.
    const m2 = meta({ summaryFields: [PASSTHROUGH_TITLE, PASSTHROUGH_STATUS, AGG_WEEK_COUNT] });
    const { expected, result } = await migrate(m2, { dropView: true });

    const kinds = result.changes.map((c) => c.kind);
    expect(kinds).toContain("drop-view");
    expect(kinds).toContain("create-view");
    expect(kinds).not.toContain("replace-view");

    expect(await viewCols("v_program_summary")).toEqual(["id", "title", "status", "weekCount"]);
    await assertConverged(expected);
  });

  // -------------------------------------------------------------------------
  // Loud cascades.
  // -------------------------------------------------------------------------

  test("a drop that would CASCADE into an unmanaged dependent is BLOCKED, and names it", async () => {
    await migrate(meta({ summaryFields: [PASSTHROUGH_TITLE, AGG_WEEK_COUNT] }));
    await createDownstreamDependent();

    // A reorder forces drop+create. Our view comes back — but the DROP cascades through
    // to the downstream app's view, which does NOT. That must not be silent.
    const m2 = meta({ summaryFields: [PASSTHROUGH_TITLE, PASSTHROUGH_STATUS, AGG_WEEK_COUNT] });
    const expected = await expectedFor(m2);
    const result = await diff({
      expected, actual: await introspectPostgres(k), dialect: "postgres", viewReplaceProbe: postgresViewReplaceProbe(k),
      allow: { dropView: true },   // even WITH drop-view, the cascade is still gated
    });

    const blocked = result.blocked.find((c) => c.kind === "drop-view");
    expect(blocked).toBeDefined();
    expect(blocked!.status.blockedReason).toContain("CASCADE");
    expect(blocked!.status.blockedReason).toContain("downstream_report");

    // And the dependent is still standing, because nothing was applied.
    expect(await relationExists("reporting.downstream_report")).toBe(true);
  });

  test("with allow.dropViewCascade the drop proceeds, the SQL carries a warning banner, and the dependent is destroyed", async () => {
    await migrate(meta({ summaryFields: [PASSTHROUGH_TITLE, AGG_WEEK_COUNT] }));
    await createDownstreamDependent();

    const m2 = meta({ summaryFields: [PASSTHROUGH_TITLE, PASSTHROUGH_STATUS, AGG_WEEK_COUNT] });
    const { expected, up } = await migrate(m2, { dropView: true, dropViewCascade: true });

    // The banner lives in the committed migration file, where a reviewer sees it.
    expect(up).toContain("WARNING: CASCADE DROP");
    expect(up).toContain("reporting.downstream_report (view)");
    // #313 — forward drops carry IF EXISTS so a committed chain replays from empty.
    expect(up).toContain(`DROP VIEW IF EXISTS "v_program_summary" CASCADE;`);

    // Ours came back; theirs did not — which is exactly what the operator opted into.
    expect(await relationExists("v_program_summary")).toBe(true);
    expect(await relationExists("reporting.downstream_report")).toBe(false);

    await assertConverged(expected, { dropView: true, dropViewCascade: true });
  });

  // -------------------------------------------------------------------------
  // The adopt gate — fail closed on a view we cannot prove is ours.
  // -------------------------------------------------------------------------

  test("an UNSTAMPED view at a projection's name is BLOCKED (hand-written, or pre-fingerprint)", async () => {
    // Exactly what the world looks like after upgrading from a toolchain that did not
    // stamp — and also what a hand-written view looks like. Postgres deparses the body,
    // so the two are INDISTINGUISHABLE. Fail closed.
    const m = meta({ summaryFields: [PASSTHROUGH_TITLE, AGG_WEEK_COUNT] });
    await migrate(m);
    await sql.raw(`COMMENT ON VIEW "v_program_summary" IS NULL`).execute(k);

    const expected = await expectedFor(m);
    const result = await diff({ expected, actual: await introspectPostgres(k), dialect: "postgres", viewReplaceProbe: postgresViewReplaceProbe(k) });
    const blocked = result.blocked.find((c) => c.kind === "replace-view");
    expect(blocked).toBeDefined();
    expect(blocked!.status.blockedReason).toContain("no MetaObjects fingerprint");
    expect(blocked!.status.blockedReason).toContain("allow.adoptView");
  });

  test("with allow.adoptView the unstamped view is adopted, stamped, and then CONVERGES", async () => {
    const m = meta({ summaryFields: [PASSTHROUGH_TITLE, AGG_WEEK_COUNT] });
    await migrate(m);
    await sql.raw(`COMMENT ON VIEW "v_program_summary" IS NULL`).execute(k);

    const { expected } = await migrate(m, { adoptView: true });
    expect(await viewComment("v_program_summary")).toMatch(/^metaobjects:v1:sha256:[0-9a-f]{64}$/);

    // The one-time upgrade cost: loud once, then silent forever.
    await assertConverged(expected);
  });

  // -------------------------------------------------------------------------
  // Restorable down migrations — a free win from the deparser that caused the bug.
  // -------------------------------------------------------------------------

  test("the DOWN migration restores the previous view body", async () => {
    await migrate(meta({ summaryFields: [PASSTHROUGH_TITLE, AGG_WEEK_COUNT] }));
    expect(await viewCols("v_program_summary")).toEqual(["id", "title", "weekCount"]);

    const m2 = meta({ summaryFields: [PASSTHROUGH_TITLE, AGG_WEEK_COUNT, PASSTHROUGH_STATUS] });
    const { down } = await migrate(m2);
    expect(await viewCols("v_program_summary")).toEqual(["id", "title", "weekCount", "status"]);

    // pg_get_viewdef is useless for COMPARISON but is perfectly good SQL — so the very
    // deparser that caused the bug is what makes the down migration restorable.
    expect(down).not.toContain("cannot restore the original view definition");
    await applyRaw(down);
    expect(await viewCols("v_program_summary")).toEqual(["id", "title", "weekCount"]);
  });

  // -------------------------------------------------------------------------
  // #208 — @sql DDL-ownership escape valve: a hand-written body, tool-managed lifecycle.
  // -------------------------------------------------------------------------

  test("#208 @sql: a hand-written body emits VERBATIM + a fingerprint stamp, then a second migrate is a NO-OP", async () => {
    const { expected, up } = await migrate(metaSql());

    // The body is the author's verbatim SQL, wrapped in CREATE VIEW — NOT a synthesized
    // base-table passthrough SELECT — and stamped so drift-check has something to compare.
    expect(up).toContain(`CREATE VIEW "v_active_programs" AS`);
    expect(up).toContain(SQL_VIEW_BODY);
    expect(up).toMatch(/COMMENT ON VIEW "v_active_programs" IS 'metaobjects:v1:sha256:[0-9a-f]{64}'/);
    expect(await viewComment("v_active_programs")).toMatch(/^metaobjects:v1:sha256:[0-9a-f]{64}$/);

    // The hand body actually runs: a seeded active/inactive pair filters to the active one.
    await sql.raw(`INSERT INTO "programs" ("id","title","status") VALUES (1,'Live','active'),(2,'Old','archived')`).execute(k);
    const rows = await sql.raw(`SELECT id, title FROM "v_active_programs" ORDER BY id`).execute(k);
    expect(rows.rows).toEqual([{ id: "1", title: "Live" }]);

    // THE gate: opaque body (columns unknown) still converges — the fingerprint matches.
    await assertConverged(expected);
  });

  test("#208 @sql: a pre-existing UNSTAMPED view at the name is BLOCKED pending adopt-view, then adopts + converges", async () => {
    const m = metaSql();
    await migrate(m);
    // Strip the stamp: now indistinguishable from a hand-written view Postgres deparsed.
    await sql.raw(`COMMENT ON VIEW "v_active_programs" IS NULL`).execute(k);

    const expected = await expectedFor(m);
    const result = await diff({ expected, actual: await introspectPostgres(k), dialect: "postgres", viewReplaceProbe: postgresViewReplaceProbe(k) });
    const blocked = result.blocked.find((c) => c.kind === "replace-view");
    expect(blocked).toBeDefined();
    expect(blocked!.status.blockedReason).toContain("allow.adoptView");

    // The one-time adoption ceremony: `migrate --allow adopt-view` stamps it, then silent.
    const { expected: exp2 } = await migrate(m, { adoptView: true });
    expect(await viewComment("v_active_programs")).toMatch(/^metaobjects:v1:sha256:[0-9a-f]{64}$/);
    await assertConverged(exp2);
  });

  // -------------------------------------------------------------------------
  // #208 — @unmanaged: someone else (Flyway / a hand-migration) owns the DDL.
  // -------------------------------------------------------------------------

  test("#208 @unmanaged VIEW: never created; a pre-existing hand view at the name is left ALONE", async () => {
    const m = metaUnmanagedView();

    // First migrate builds the base table but NOT the @unmanaged view.
    const first = await migrate(m);
    expect(first.up).toContain(`CREATE TABLE "programs"`);
    expect(first.up).not.toContain("v_ext_programs");
    expect(await relationExists("v_ext_programs")).toBe(false);

    // Flyway creates the view out-of-band.
    await sql.raw(`CREATE VIEW "v_ext_programs" AS SELECT id, title FROM programs`).execute(k);

    // A second migrate is SILENT for it: declared-external → neither create-view nor
    // drop-view (contrast a genuinely unmodeled view, which would surface as a drop).
    const second = await migrate(m);
    expect(second.result.changes.filter((c) => c.kind === "create-view" || c.kind === "drop-view")).toEqual([]);
    expect(await relationExists("v_ext_programs")).toBe(true);
    await assertConverged(second.expected, {}, second.unmanagedNames);
  });

  test("#208 @unmanaged TABLE: an inbound FK resolves the external name; migrate never creates or drops it", async () => {
    // Flyway owns legacy_accounts.
    await sql.raw(`CREATE TABLE "legacy_accounts" ("id" bigint PRIMARY KEY)`).execute(k);

    const { up, result, unmanagedNames, expected } = await migrate(metaUnmanagedTable());

    // The managed table is created with an FK TARGETING the external table's physical
    // name (entityToTable retention) — but the external table is neither created...
    expect(up).toContain(`CREATE TABLE "orders"`);
    expect(up).toContain("legacy_accounts"); // FK target resolved
    expect(up).not.toMatch(/CREATE TABLE "legacy_accounts"/);
    // ...nor dropped.
    expect(result.changes.some((c) => c.kind === "drop-table" && c.table === "legacy_accounts")).toBe(false);
    expect(await relationExists("legacy_accounts")).toBe(true);

    // The FK is real: an order referencing an existing legacy row inserts; an orphan fails.
    await sql.raw(`INSERT INTO "legacy_accounts" ("id") VALUES (1)`).execute(k);
    await sql.raw(`INSERT INTO "orders" ("id","legacyId") VALUES (1, 1)`).execute(k);
    await expect(
      sql.raw(`INSERT INTO "orders" ("id","legacyId") VALUES (2, 999)`).execute(k),
    ).rejects.toThrow(/foreign key/i);

    await assertConverged(expected, {}, unmanagedNames);
  });
});
