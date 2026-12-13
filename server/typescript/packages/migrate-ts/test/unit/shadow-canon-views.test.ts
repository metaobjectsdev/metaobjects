/**
 * View batching + per-view fallback in `postgresShadowSchema()`.
 *
 * Uses PGlite (in-process WASM Postgres) behind a query-recording pool adapter so
 * every statement executed by `postgresShadowSchema` — SAVEPOINT, batched DDL,
 * RELEASE, ROLLBACK TO SAVEPOINT, and `introspectPostgres` — runs against real
 * Postgres without needing an external PG server.
 */

import { describe, test, expect } from "bun:test";
import { PGlite } from "@electric-sql/pglite";
import { Kysely, PostgresDialect } from "kysely";
import { diff } from "../../src/diff/index.js";
import { postgresShadowSchema, type ShadowOpener } from "../../src/shadow-canon.js";
import type { SchemaSnapshot } from "../../src/types.js";

interface RecordedRun {
  opener: ShadowOpener;
  queries: string[];
  closePg(): Promise<void>;
}

function makeRecordingPgliteOpener(): RecordedRun {
  // PGlite's Emscripten runtime leaks WASM exit status 99 into process.exitCode;
  // restore the caller's value on teardown (same workaround as replay-engine.ts).
  const hostExitCode = process.exitCode;
  const pg = new PGlite();
  const queries: string[] = [];
  const pool = {
    async connect() {
      return {
        async query(sqlText: unknown, params?: readonly unknown[]) {
          if (typeof sqlText !== "string") {
            throw new Error("cursors are not supported in test adapter");
          }
          queries.push(sqlText);
          if (!params || params.length === 0) {
            const results = await pg.exec(sqlText);
            const last = results[results.length - 1];
            return {
              command: "SELECT",
              rowCount: last?.affectedRows ?? last?.rows.length ?? 0,
              rows: last?.rows ?? [],
            };
          }
          const r = await pg.query(sqlText, [...params]);
          return {
            command: "SELECT",
            rowCount: r.affectedRows ?? r.rows.length,
            rows: r.rows,
          };
        },
        release() {},
      };
    },
    async end() {},
  };
  const db = new Kysely<Record<string, unknown>>({
    dialect: new PostgresDialect({ pool: pool as never }),
  });
  const opener: ShadowOpener = async () => ({
    db,
    close: async () => {},
  });
  return {
    opener,
    queries,
    closePg: async () => {
      try {
        await db.destroy();
        await pg.close();
      } finally {
        process.exitCode = hostExitCode ?? 0;
      }
    },
  };
}

const BASE_TABLES: SchemaSnapshot["tables"] = [
  {
    name: "items",
    schema: "public",
    columns: [
      { name: "id", sqlType: { kind: "integer", bits: 64 }, nullable: false },
      { name: "status", sqlType: { kind: "text" }, nullable: false },
      { name: "amount", sqlType: { kind: "integer", bits: 32 }, nullable: false },
    ],
    primaryKey: ["id"],
    indexes: [],
    foreignKeys: [],
    checks: [],
  },
];

describe("postgresShadowSchema — batched view application", () => {
  test("clean multi-view schema takes the single-savepoint batched path (3 view statements total)", async () => {
    const run = makeRecordingPgliteOpener();
    try {
      const expected: SchemaSnapshot = {
        tables: BASE_TABLES,
        views: [
          { name: "v_active", schema: "public", sql: `SELECT id, amount FROM items WHERE status = 'active'`, fingerprint: "fp1" },
          { name: "v_big", schema: "public", sql: `SELECT id, amount FROM v_active WHERE amount > 10`, fingerprint: "fp2" },
          { name: "v_summary", schema: "public", sql: `SELECT status, count(*) AS cnt FROM items GROUP BY status`, fingerprint: "fp3" },
          { name: "v_reporting", schema: "reporting", sql: `SELECT id, status FROM public.items`, fingerprint: "fp4" },
        ],
      };

      const res = await postgresShadowSchema(run.opener)(expected);
      expect("catalog" in res).toBe(true);
      if (!("catalog" in res)) return;

      const viewNames = res.catalog.views.map((v) => `${v.schema ?? "public"}.${v.name}`).sort();
      expect(viewNames).toEqual([
        "public.v_active",
        "public.v_big",
        "public.v_summary",
        "reporting.v_reporting",
      ]);

      const savepoints = run.queries.filter((q) => q === "SAVEPOINT mo_shadow_view");
      const releases = run.queries.filter((q) => q === "RELEASE SAVEPOINT mo_shadow_view");
      const rollbacks = run.queries.filter((q) => q === "ROLLBACK TO SAVEPOINT mo_shadow_view");
      const createViews = run.queries.filter((q) => q.includes("CREATE VIEW "));

      expect(savepoints).toHaveLength(1);
      expect(releases).toHaveLength(1);
      expect(rollbacks).toHaveLength(0);
      expect(createViews).toHaveLength(1);
      expect(createViews[0]).toContain(`"v_active"`);
      expect(createViews[0]).toContain(`"v_big"`);
      expect(createViews[0]).toContain(`"v_summary"`);
      expect(createViews[0]).toContain(`"reporting"."v_reporting"`);
    } finally {
      await run.closePg();
    }
  });

  test("falls back to per-view savepoints when one view references a missing relation and yields identical catalog", async () => {
    const runFallback = makeRecordingPgliteOpener();
    const runClean = makeRecordingPgliteOpener();
    try {
      const validViews: SchemaSnapshot["views"] = [
        { name: "v_before", schema: "public", sql: `SELECT id FROM items`, fingerprint: "fp1" },
        { name: "v_after", schema: "public", sql: `SELECT id, status FROM items`, fingerprint: "fp3" },
      ];
      const withMissingRef: SchemaSnapshot = {
        tables: BASE_TABLES,
        views: [
          validViews[0]!,
          { name: "v_live_only", schema: "public", sql: `SELECT id FROM only_on_live_db`, fingerprint: "fp2" },
          validViews[1]!,
        ],
      };
      const onlyValid: SchemaSnapshot = {
        tables: BASE_TABLES,
        views: validViews,
      };

      const fallbackRes = await postgresShadowSchema(runFallback.opener)(withMissingRef);
      const cleanRes = await postgresShadowSchema(runClean.opener)(onlyValid);
      expect("catalog" in fallbackRes).toBe(true);
      expect("catalog" in cleanRes).toBe(true);
      if (!("catalog" in fallbackRes) || !("catalog" in cleanRes)) return;

      // Exact same shadow catalog: tables and valid views intact, missing-relation view omitted.
      expect(fallbackRes.catalog).toEqual(cleanRes.catalog);
      expect(fallbackRes.catalog.views.map((v) => v.name).sort()).toEqual(["v_after", "v_before"]);

      const savepoints = runFallback.queries.filter((q) => q === "SAVEPOINT mo_shadow_view");
      const releases = runFallback.queries.filter((q) => q === "RELEASE SAVEPOINT mo_shadow_view");
      const rollbacks = runFallback.queries.filter((q) => q === "ROLLBACK TO SAVEPOINT mo_shadow_view");
      const createViews = runFallback.queries.filter((q) => q.includes("CREATE VIEW "));

      // 1 batch attempt (rolled back) + 3 per-view attempts (2 succeed, 1 rolled back).
      expect(savepoints).toHaveLength(4);
      expect(rollbacks).toHaveLength(2);
      expect(releases).toHaveLength(4);
      expect(createViews).toHaveLength(4);

      // End-to-end diff against a live snapshot containing tables + valid views reports
      // only the missing view as create-view, on the shadow path.
      const diffRes = await diff({
        expected: withMissingRef,
        actual: cleanRes.catalog,
        dialect: "postgres",
        scopeSchemas: ["public"],
        shadowSchema: postgresShadowSchema(runFallback.opener),
      });
      expect(diffRes.exprCanonPath).toBe("shadow");
      expect(diffRes.changes.map((c) => (c.kind === "create-view" ? `${c.kind}:${c.view.name}` : c.kind))).toEqual([
        "create-view:v_live_only",
      ]);
    } finally {
      await runFallback.closePg();
      await runClean.closePg();
    }
  });

  test("single failing view does not retry redundantly in the fallback loop", async () => {
    const run = makeRecordingPgliteOpener();
    try {
      const expected: SchemaSnapshot = {
        tables: BASE_TABLES,
        views: [
          { name: "v_only_bad", schema: "public", sql: `SELECT id FROM missing_table`, fingerprint: "fp1" },
        ],
      };

      const res = await postgresShadowSchema(run.opener)(expected);
      expect("catalog" in res).toBe(true);
      if (!("catalog" in res)) return;

      expect(res.catalog.tables.map((t) => t.name)).toEqual(["items"]);
      expect(res.catalog.views).toEqual([]);

      expect(run.queries.filter((q) => q === "SAVEPOINT mo_shadow_view")).toHaveLength(1);
      expect(run.queries.filter((q) => q === "ROLLBACK TO SAVEPOINT mo_shadow_view")).toHaveLength(1);
      expect(run.queries.filter((q) => q === "RELEASE SAVEPOINT mo_shadow_view")).toHaveLength(1);
      expect(run.queries.filter((q) => q.includes("CREATE VIEW "))).toHaveLength(1);
    } finally {
      await run.closePg();
    }
  });

  test("schema with zero views executes no view savepoints", async () => {
    const run = makeRecordingPgliteOpener();
    try {
      const expected: SchemaSnapshot = {
        tables: BASE_TABLES,
        views: [],
      };

      const res = await postgresShadowSchema(run.opener)(expected);
      expect("catalog" in res).toBe(true);
      if (!("catalog" in res)) return;

      expect(res.catalog.tables.map((t) => t.name)).toEqual(["items"]);
      expect(res.catalog.views).toEqual([]);
      expect(run.queries.filter((q) => q.includes("SAVEPOINT"))).toHaveLength(0);
    } finally {
      await run.closePg();
    }
  });
});
