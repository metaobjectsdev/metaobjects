// Real-Postgres generated-code test for TPH subtypes sharing one table where
// two subtypes map the same logical field (`code`) to different physical `@column`
// names (`bridge_code` vs `coupon_code`).
//
// Provisions Postgres directly from `meta migrate`'s DDL, verifies the generated
// Drizzle table matches `meta migrate`, and proves create, read, update, filter,
// sort, search, cursor paging, and polymorphic base list/get across generated
// queries, flat Fastify routes, and service routes.

import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { FastifyInstance } from "fastify";
import { getTableConfig } from "drizzle-orm/pg-core";
import pg from "pg";
import { InMemoryStringSource, MetaDataLoader } from "@metaobjectsdev/metadata";
import { buildExpectedSchema, diff, emit } from "@metaobjectsdev/migrate-ts";
import { defineConfig, runGen } from "@metaobjectsdev/codegen-ts";
import { entityFile, namesFile, queriesFile, routesFile } from "@metaobjectsdev/codegen-ts/generators";
import { apiGenerators, serveApi } from "../src/api-lane.ts";
import { executeSql } from "../src/postgres-sql.ts";
import { startPostgres } from "../src/postgres-container.ts";

const META = JSON.stringify({
  "metadata.root": {
    package: "demo",
    children: [
      {
        "object.entity": {
          name: "Auth",
          "@discriminator": "type",
          children: [
            { "source.rdb": { "@table": "auths" } },
            { "field.long": { name: "id" } },
            { "field.enum": { name: "type", "@values": ["Bridge", "Coupon", "Permit"], "@filterable": true } },
            { "field.string": { name: "reference", "@required": true, "@filterable": true } },
            { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
          ],
        },
      },
      {
        "object.entity": {
          name: "BridgeAuth",
          extends: "Auth",
          "@discriminatorValue": "Bridge",
          children: [
            { "field.string": { name: "code", "@column": "bridge_code", "@required": true, "@filterable": true, "@sortable": true } },
          ],
        },
      },
      {
        "object.entity": {
          name: "CouponAuth",
          extends: "Auth",
          "@discriminatorValue": "Coupon",
          children: [
            { "field.string": { name: "code", "@column": "coupon_code", "@required": true, "@filterable": true, "@sortable": true } },
          ],
        },
      },
      {
        "object.entity": {
          name: "PermitAuth",
          extends: "Auth",
          "@discriminatorValue": "Permit",
          children: [
            { "field.string": { name: "approver", "@required": true } },
          ],
        },
      },
    ],
  },
});

async function queryRawAuths(pool: pg.Pool): Promise<Array<Record<string, unknown>>> {
  const res = await pool.query('SELECT id, type, reference, bridge_code, coupon_code, approver FROM "auths" ORDER BY id ASC');
  return res.rows as Array<Record<string, unknown>>;
}

async function jsonReq(baseUrl: string, path: string, init?: RequestInit): Promise<{ status: number; body: any }> {
  const res = await fetch(`${baseUrl}${path}`, {
    ...init,
    headers: { ...(init?.body !== undefined ? { "content-type": "application/json" } : {}), ...(init?.headers ?? {}) },
  });
  return { status: res.status, body: res.status === 204 ? null : await res.json() };
}

test("TPH subtypes with different @column for one field read, write, filter, and sort their own column on Postgres", async () => {
  const { root, errors } = await new MetaDataLoader().load([new InMemoryStringSource(META, { id: "auth.json" })]);
  expect(errors).toEqual([]);

  // 1. Provision Postgres using `meta migrate`'s own expected schema + DDL emitter.
  const expected = buildExpectedSchema(root, { dialect: "postgres" });
  const plan = await diff({ expected, actual: { tables: [], views: [] }, dialect: "postgres" });
  const ddl = emit(plan.changes, { dialect: "postgres" });
  const migrateCols = expected.tables.find((t) => t.name === "auths")!.columns.map((c) => c.name).sort();
  expect(migrateCols).toEqual(["approver", "bridge_code", "coupon_code", "id", "reference", "type"]);

  const here = dirname(fileURLToPath(import.meta.url));
  const genTmpRoot = join(here, "..", ".gen-tmp");
  mkdirSync(genTmpRoot, { recursive: true });
  const routesTmp = mkdtempSync(join(genTmpRoot, "tph-col-routes-"));
  const serviceTmp = mkdtempSync(join(genTmpRoot, "tph-col-service-"));

  const pgContainer = await startPostgres();
  try {
    await executeSql(pgContainer.connectionUri, ddl.up);

    const bigintTypesImport = pathToFileURL(join(here, "..", "src", "pg-bigint-number-types.ts")).href;
    const dbSource = `
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { bigintAsNumberTypes } from ${JSON.stringify(bigintTypesImport)};
export const pool = new pg.Pool({ connectionString: ${JSON.stringify(pgContainer.connectionUri)}, types: bigintAsNumberTypes });
export const db = drizzle(pool);
`;

    // Generate BOTH flat routes + queries AND service + transport.
    for (const [dir, lane] of [[routesTmp, "routes"], [serviceTmp, "service"]] as const) {
      const gen = await runGen({
        config: defineConfig({
          outDir: dir,
          extStyle: "none",
          outputLayout: "flat",
          dbImport: "./db",
          dialect: "postgres",
          apiPrefix: "/api",
          generators: apiGenerators(lane, [namesFile(), entityFile(), queriesFile()], () => [routesFile()]),
        }),
        metadata: root,
      });
      expect(gen.warnings).toEqual([]);
      writeFileSync(join(dir, "db.ts"), dbSource, "utf8");
    }

    // 2. Compare generated Drizzle table columns directly against `meta migrate`.
    const authMod = (await import(pathToFileURL(join(routesTmp, "Auth.ts")).href)) as Record<string, any>;
    const drizzleCols = getTableConfig(authMod.auths).columns.map((c) => c.name).sort();
    expect(drizzleCols).toEqual(migrateCols);

    const dbMod = (await import(pathToFileURL(join(routesTmp, "db.ts")).href)) as { pool: pg.Pool; db: any };
    const queriesMod = (await import(pathToFileURL(join(routesTmp, "Auth.queries.ts")).href)) as Record<string, any>;

    try {
      // 3. Generated Drizzle queries: create, read, update, polymorphic base reads.
      const qBridge = await queriesMod.createBridgeAuth(dbMod.db, { type: "Bridge", reference: "Q-B", code: "BR-Q1" });
      const qCoupon = await queriesMod.createCouponAuth(dbMod.db, { type: "Coupon", reference: "Q-C", code: "CP-Q1" });
      expect(qBridge.code).toBe("BR-Q1");
      expect(qCoupon.code).toBe("CP-Q1");
      expect("bridgeCode" in qBridge).toBe(false);
      expect("couponCode" in qCoupon).toBe(false);

      // Verify each subtype wrote to its OWN physical column in Postgres.
      const rawAfterCreate = await queryRawAuths(dbMod.pool);
      expect(rawAfterCreate.map((r) => [r.type, r.bridge_code, r.coupon_code])).toEqual([
        ["Bridge", "BR-Q1", null],
        ["Coupon", null, "CP-Q1"],
      ]);

      expect((await queriesMod.findBridgeAuthById(dbMod.db, qBridge.id))?.code).toBe("BR-Q1");
      expect((await queriesMod.findCouponAuthById(dbMod.db, qCoupon.id))?.code).toBe("CP-Q1");

      const updatedBridge = await queriesMod.updateBridgeAuthById(dbMod.db, qBridge.id, { code: "BR-Q2" });
      const updatedCoupon = await queriesMod.updateCouponAuthById(dbMod.db, qCoupon.id, { code: "CP-Q2" });
      expect(updatedBridge?.code).toBe("BR-Q2");
      expect(updatedCoupon?.code).toBe("CP-Q2");

      const rawAfterUpdate = await queryRawAuths(dbMod.pool);
      expect(rawAfterUpdate.map((r) => [r.type, r.bridge_code, r.coupon_code])).toEqual([
        ["Bridge", "BR-Q2", null],
        ["Coupon", null, "CP-Q2"],
      ]);

      // Polymorphic base queries dispatch via parseAuth using logical `code`.
      const allBase = await queriesMod.listAuths(dbMod.db);
      expect(allBase.map((r: any) => [r.type, r.code])).toEqual([
        ["Bridge", "BR-Q2"],
        ["Coupon", "CP-Q2"],
      ]);
      expect((await queriesMod.findAuthById(dbMod.db, qCoupon.id))?.code).toBe("CP-Q2");

      // 4. Exercise BOTH generated HTTP lanes (flat Fastify routes AND service routes).
      for (const [label, dir, lane] of [
        ["routes", routesTmp, "routes"],
        ["service", serviceTmp, "service"],
      ] as const) {
        await executeSql(pgContainer.connectionUri, 'TRUNCATE TABLE "auths" RESTART IDENTITY;');
        const laneDb = (await import(pathToFileURL(join(dir, "db.ts")).href)) as { pool: pg.Pool; db: any };
        const served = await serveApi(lane, dir, laneDb.db, async (fastify: FastifyInstance) => {
          const rMod = (await import(pathToFileURL(join(dir, "Auth.routes.ts")).href)) as Record<string, any>;
          await fastify.register(rMod.authRoutes);
        });

        try {
          // Create two rows of each colliding subtype + one non-colliding subtype.
          const b1 = await jsonReq(served.baseUrl, "/api/auths/bridge", {
            method: "POST",
            body: JSON.stringify({ reference: `${label}-b1`, code: "BR-Z" }),
          });
          const b2 = await jsonReq(served.baseUrl, "/api/auths/bridge", {
            method: "POST",
            body: JSON.stringify({ reference: `${label}-b2`, code: "BR-A" }),
          });
          const c1 = await jsonReq(served.baseUrl, "/api/auths/coupon", {
            method: "POST",
            body: JSON.stringify({ reference: `${label}-c1`, code: "CP-Z" }),
          });
          const c2 = await jsonReq(served.baseUrl, "/api/auths/coupon", {
            method: "POST",
            body: JSON.stringify({ reference: `${label}-c2`, code: "CP-A" }),
          });
          const p1 = await jsonReq(served.baseUrl, "/api/auths/permit", {
            method: "POST",
            body: JSON.stringify({ reference: `${label}-p1`, approver: "Alice" }),
          });

          for (const res of [b1, b2, c1, c2, p1]) {
            expect(res.status).toBe(201);
            expect("bridgeCode" in res.body).toBe(false);
            expect("couponCode" in res.body).toBe(false);
          }
          expect(b1.body.code).toBe("BR-Z");
          expect(c1.body.code).toBe("CP-Z");

          // Verify physical Postgres columns directly.
          const rawRows = await queryRawAuths(dbMod.pool);
          expect(rawRows.map((r) => [r.type, r.bridge_code, r.coupon_code])).toEqual([
            ["Bridge", "BR-Z", null],
            ["Bridge", "BR-A", null],
            ["Coupon", null, "CP-Z"],
            ["Coupon", null, "CP-A"],
            ["Permit", null, null],
          ]);

          // Update both subtypes via PATCH and confirm each writes its own column.
          const patchB = await jsonReq(served.baseUrl, `/api/auths/bridge/${b1.body.id}`, {
            method: "PATCH",
            body: JSON.stringify({ code: "BR-M" }),
          });
          const patchC = await jsonReq(served.baseUrl, `/api/auths/coupon/${c1.body.id}`, {
            method: "PATCH",
            body: JSON.stringify({ code: "CP-M" }),
          });
          expect(patchB.status).toBe(200);
          expect(patchB.body.code).toBe("BR-M");
          expect("bridgeCode" in patchB.body).toBe(false);
          expect(patchC.status).toBe(200);
          expect(patchC.body.code).toBe("CP-M");
          expect("couponCode" in patchC.body).toBe(false);

          // Single-item GET on both subtypes.
          const getB = await jsonReq(served.baseUrl, `/api/auths/bridge/${b1.body.id}`);
          const getC = await jsonReq(served.baseUrl, `/api/auths/coupon/${c1.body.id}`);
          expect(getB.body.code).toBe("BR-M");
          expect(getC.body.code).toBe("CP-M");

          // Filter on `code` on BOTH subtypes.
          const filtB = await jsonReq(served.baseUrl, "/api/auths/bridge?filter[code][eq]=BR-M");
          expect(filtB.status).toBe(200);
          expect(filtB.body.map((r: any) => r.code)).toEqual(["BR-M"]);

          const filtC = await jsonReq(served.baseUrl, "/api/auths/coupon?filter[code][eq]=CP-M");
          expect(filtC.status).toBe(200);
          expect(filtC.body.map((r: any) => r.code)).toEqual(["CP-M"]);

          // Sort asc and desc on `code` on BOTH subtypes.
          const sortBAsc = await jsonReq(served.baseUrl, "/api/auths/bridge?sort=code:asc");
          expect(sortBAsc.body.map((r: any) => r.code)).toEqual(["BR-A", "BR-M"]);
          const sortCDesc = await jsonReq(served.baseUrl, "/api/auths/coupon?sort=code:desc");
          expect(sortCDesc.body.map((r: any) => r.code)).toEqual(["CP-M", "CP-A"]);

          // Search + keyset/marker paging on colliding `code` column.
          const searchC = await jsonReq(served.baseUrl, "/api/auths/coupon?search=cp-a");
          expect(searchC.body.map((r: any) => r.code)).toEqual(["CP-A"]);

          const page1 = await jsonReq(served.baseUrl, "/api/auths/coupon?sort=code:asc&limit=1&withNext=true");
          expect(page1.body.rows.map((r: any) => r.code)).toEqual(["CP-A"]);
          expect(typeof page1.body.next).toBe("string");
          const page2 = await jsonReq(served.baseUrl, `/api/auths/coupon?sort=code:asc&limit=1&withNext=true&after=${encodeURIComponent(page1.body.next)}`);
          expect(page2.body.rows.map((r: any) => r.code)).toEqual(["CP-M"]);

          // Polymorphic base list & get: every row answers with logical `code`; column names never reach the wire.
          const baseList = await jsonReq(served.baseUrl, "/api/auths");
          expect(baseList.status).toBe(200);
          expect(baseList.body.map((r: any) => [r.type, r.code ?? null])).toEqual([
            ["Bridge", "BR-M"],
            ["Bridge", "BR-A"],
            ["Coupon", "CP-M"],
            ["Coupon", "CP-A"],
            ["Permit", null],
          ]);
          for (const row of baseList.body) {
            expect("bridgeCode" in row).toBe(false);
            expect("couponCode" in row).toBe(false);
          }

          const baseGet = await jsonReq(served.baseUrl, `/api/auths/${c1.body.id}`);
          expect(baseGet.status).toBe(200);
          expect(baseGet.body.code).toBe("CP-M");
          expect("bridgeCode" in baseGet.body).toBe(false);
          expect("couponCode" in baseGet.body).toBe(false);
        } finally {
          await served.close();
          if (laneDb.pool !== dbMod.pool) await laneDb.pool.end();
        }
      }
    } finally {
      await dbMod.pool.end();
    }
  } finally {
    await pgContainer.stop();
    rmSync(routesTmp, { recursive: true, force: true });
    rmSync(serviceTmp, { recursive: true, force: true });
  }
}, 120_000);
