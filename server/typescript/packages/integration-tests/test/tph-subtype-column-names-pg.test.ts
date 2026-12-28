// Real-Postgres generated-code test for TPH subtypes sharing one table where
// two subtypes map the same logical fields (`code` and lifecycle `status`) to
// different physical `@column` names (`bridge_code`/`bridge_status` vs
// `coupon_code`/`coupon_status`).
//
// Provisions Postgres directly from `meta migrate`'s DDL, verifies the generated
// Drizzle table matches `meta migrate`, and proves create, read, update, filter,
// sort, search, cursor paging, polymorphic base list/get, derived status-change
// transition commands (with colliding status column and @condition on colliding
// code column), single-key declared commands, bulk key-list declared commands,
// and ObjectManager createMany/updateMany/deleteMany via drizzleDriver.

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
import { ObjectManager } from "@metaobjectsdev/runtime-ts";
import { drizzleDriver } from "@metaobjectsdev/runtime-ts/drivers";
import { apiGenerators, serveApi } from "../src/api-lane.ts";
import { executeSql } from "../src/postgres-sql.ts";
import { pgPoolCloser } from "../src/pg-pool-close.ts";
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
            {
              "field.enum": {
                name: "status",
                "@column": "bridge_status",
                "@values": ["draft", "active"],
                "@default": "draft",
                children: [
                  { "transition.action": { name: "activate", "@from": ["draft"], "@to": "active", "@public": true } },
                ],
              },
            },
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
            {
              "field.enum": {
                name: "status",
                "@column": "coupon_status",
                "@values": ["draft", "approved", "redeemed", "archived"],
                "@default": "draft",
                children: [
                  {
                    "transition.action": {
                      name: "approve",
                      "@from": ["draft"],
                      "@to": "approved",
                      "@condition": { op: "isNotNull", arg: { field: "code" } },
                      "@public": true,
                    },
                  },
                  { "transition.action": { name: "redeem", "@from": ["draft", "approved"], "@to": "redeemed", "@public": true } },
                  { "transition.action": { name: "archive", "@from": ["redeemed"], "@to": "archived", "@public": true } },
                ],
              },
            },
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
      {
        "object.value": {
          name: "RedeemCouponInput",
          children: [
            { "field.long": { name: "couponId", extends: "CouponAuth.id" } },
            { "field.string": { name: "note" } },
          ],
        },
      },
      {
        "object.value": {
          name: "ArchiveCouponsInput",
          children: [
            { "field.long": { name: "couponIds", extends: "CouponAuth.id", isArray: true } },
          ],
        },
      },
      {
        "api.operational": {
          name: "AuthOps",
          children: [
            {
              "operation.command": {
                name: "redeemCoupon",
                "@objectRef": "CouponAuth",
                "@inputRef": "RedeemCouponInput",
                "@outputRef": "CouponAuth",
                "@transitions": ["redeem"],
                "@public": true,
              },
            },
            {
              "operation.command": {
                name: "archiveCoupons",
                "@objectRef": "CouponAuth",
                "@inputRef": "ArchiveCouponsInput",
                "@transitions": ["archive"],
                "@public": true,
              },
            },
          ],
        },
      },
    ],
  },
});

const DISAMBIGUATED_KEYS = ["bridgeCode", "couponCode", "bridgeStatus", "couponStatus"] as const;

function expectNoColumnNamesOnWire(row: Record<string, unknown>): void {
  for (const k of DISAMBIGUATED_KEYS) expect(k in row).toBe(false);
}

async function queryRawAuths(pool: pg.Pool): Promise<Array<Record<string, unknown>>> {
  const res = await pool.query(
    'SELECT id, type, reference, bridge_code, coupon_code, bridge_status, coupon_status, approver FROM "auths" ORDER BY id ASC',
  );
  return res.rows as Array<Record<string, unknown>>;
}

async function jsonReq(baseUrl: string, path: string, init?: RequestInit): Promise<{ status: number; body: any }> {
  const res = await fetch(`${baseUrl}${path}`, {
    ...init,
    headers: { ...(init?.body !== undefined ? { "content-type": "application/json" } : {}), ...(init?.headers ?? {}) },
  });
  return { status: res.status, body: res.status === 204 ? null : await res.json() };
}

test("TPH subtypes with different @column for one field read, write, filter, sort, transition, and run commands on Postgres", async () => {
  const { root, errors } = await new MetaDataLoader().load([new InMemoryStringSource(META, { id: "auth.json" })]);
  expect(errors).toEqual([]);

  // 1. Provision Postgres using `meta migrate`'s own expected schema + DDL emitter.
  const expected = buildExpectedSchema(root, { dialect: "postgres" });
  const plan = await diff({ expected, actual: { tables: [], views: [] }, dialect: "postgres" });
  const ddl = emit(plan.changes, { dialect: "postgres" });
  const migrateCols = expected.tables.find((t) => t.name === "auths")!.columns.map((c) => c.name).sort();
  expect(migrateCols).toEqual([
    "approver",
    "bridge_code",
    "bridge_status",
    "coupon_code",
    "coupon_status",
    "id",
    "reference",
    "type",
  ]);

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
    const closeDbPool = pgPoolCloser(dbMod.pool);
    const queriesMod = (await import(pathToFileURL(join(routesTmp, "Auth.queries.ts")).href)) as Record<string, any>;

    try {
      // 3. Generated Drizzle queries: create, read, update, polymorphic base reads.
      const qBridge = await queriesMod.createBridgeAuth(dbMod.db, { type: "Bridge", reference: "Q-B", code: "BR-Q1", status: "draft" });
      const qCoupon = await queriesMod.createCouponAuth(dbMod.db, { type: "Coupon", reference: "Q-C", code: "CP-Q1", status: "draft" });
      expect(qBridge.code).toBe("BR-Q1");
      expect(qCoupon.code).toBe("CP-Q1");
      expectNoColumnNamesOnWire(qBridge);
      expectNoColumnNamesOnWire(qCoupon);

      const rawAfterCreate = await queryRawAuths(dbMod.pool);
      expect(rawAfterCreate.map((r) => [r.type, r.bridge_code, r.coupon_code, r.bridge_status, r.coupon_status])).toEqual([
        ["Bridge", "BR-Q1", null, "draft", null],
        ["Coupon", null, "CP-Q1", null, "draft"],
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

      const allBase = await queriesMod.listAuths(dbMod.db);
      expect(allBase.map((r: any) => [r.type, r.code, r.status])).toEqual([
        ["Bridge", "BR-Q2", "draft"],
        ["Coupon", "CP-Q2", "draft"],
      ]);
      expect((await queriesMod.findAuthById(dbMod.db, qCoupon.id))?.code).toBe("CP-Q2");

      // 3b. ObjectManager bulk operations (createMany / updateMany / deleteMany) over drizzleDriver.
      const om = new ObjectManager({
        metadata: root,
        driver: drizzleDriver({ db: dbMod.db, dialect: "postgres", schema: { auths: authMod.auths } }),
      });
      const bulkCreated = await om.createMany("CouponAuth", [
        { reference: "OM-1", code: "OM-C1", status: "draft" },
        { reference: "OM-2", code: "OM-C2", status: "draft" },
      ]);
      expect(bulkCreated.map((r) => [r.code, r.status])).toEqual([["OM-C1", "draft"], ["OM-C2", "draft"]]);
      const updatedCount = await om.updateMany("CouponAuth", { code: "OM-C1" }, { code: "OM-C1-UPD" });
      expect(updatedCount).toBe(1);
      const rawAfterOm = await queryRawAuths(dbMod.pool);
      expect(rawAfterOm.filter((r) => String(r.reference).startsWith("OM-")).map((r) => [r.bridge_code, r.coupon_code])).toEqual([
        [null, "OM-C1-UPD"],
        [null, "OM-C2"],
      ]);
      const deletedCount = await om.deleteMany("CouponAuth", { code: { $in: ["OM-C1-UPD", "OM-C2"] } });
      expect(deletedCount).toBe(2);

      // 4. Exercise BOTH generated HTTP lanes (flat Fastify routes AND service routes).
      for (const [label, dir, lane] of [
        ["routes", routesTmp, "routes"],
        ["service", serviceTmp, "service"],
      ] as const) {
        await executeSql(pgContainer.connectionUri, 'TRUNCATE TABLE "auths" RESTART IDENTITY;');
        const laneDb = (await import(pathToFileURL(join(dir, "db.ts")).href)) as { pool: pg.Pool; db: any };
        const closeLanePool = laneDb.pool === dbMod.pool ? undefined : pgPoolCloser(laneDb.pool);
        const seenSingleCmdRows: Array<Record<string, unknown>> = [];
        const seenBulkCmdRows: Array<Array<Record<string, unknown>>> = [];
        const serviceExtras = lane === "service"
          ? {
              deps: {
                bodies: {
                  redeemCoupon: async (_input: unknown, ctx: { row: Record<string, unknown> }) => {
                    seenSingleCmdRows.push(ctx.row);
                    return "redeem" as const;
                  },
                  archiveCoupons: async (_input: unknown, ctx: { rows: readonly Record<string, unknown>[] }) => {
                    seenBulkCmdRows.push([...ctx.rows]);
                    return "archive" as const;
                  },
                },
              },
            }
          : {};
        const served = await serveApi(
          lane,
          dir,
          laneDb.db,
          async (fastify: FastifyInstance) => {
            const rMod = (await import(pathToFileURL(join(dir, "Auth.routes.ts")).href)) as Record<string, any>;
            await fastify.register(rMod.authRoutes);
          },
          serviceExtras,
        );

        try {
          // Create two rows of each colliding subtype + one non-colliding subtype.
          // On the service lane omit `status` to prove checkCreateState stamps "draft" into each subtype's own column.
          const initStatus = lane === "service" ? {} : { status: "draft" };
          const b1 = await jsonReq(served.baseUrl, "/api/auths/bridge", {
            method: "POST",
            body: JSON.stringify({ reference: `${label}-b1`, code: "BR-Z", ...initStatus }),
          });
          const b2 = await jsonReq(served.baseUrl, "/api/auths/bridge", {
            method: "POST",
            body: JSON.stringify({ reference: `${label}-b2`, code: "BR-A", ...initStatus }),
          });
          const c1 = await jsonReq(served.baseUrl, "/api/auths/coupon", {
            method: "POST",
            body: JSON.stringify({ reference: `${label}-c1`, code: "CP-Z", ...initStatus }),
          });
          const c2 = await jsonReq(served.baseUrl, "/api/auths/coupon", {
            method: "POST",
            body: JSON.stringify({ reference: `${label}-c2`, code: "CP-A", ...initStatus }),
          });
          const p1 = await jsonReq(served.baseUrl, "/api/auths/permit", {
            method: "POST",
            body: JSON.stringify({ reference: `${label}-p1`, approver: "Alice" }),
          });

          for (const res of [b1, b2, c1, c2, p1]) {
            expect(res.status).toBe(201);
            expectNoColumnNamesOnWire(res.body);
          }
          expect(b1.body.code).toBe("BR-Z");
          expect(c1.body.code).toBe("CP-Z");

          // Verify physical Postgres columns directly.
          const rawRows = await queryRawAuths(dbMod.pool);
          expect(rawRows.map((r) => [r.type, r.bridge_code, r.coupon_code, r.bridge_status, r.coupon_status])).toEqual([
            ["Bridge", "BR-Z", null, "draft", null],
            ["Bridge", "BR-A", null, "draft", null],
            ["Coupon", null, "CP-Z", null, "draft"],
            ["Coupon", null, "CP-A", null, "draft"],
            ["Permit", null, null, null, null],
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
          expectNoColumnNamesOnWire(patchB.body);
          expect(patchC.status).toBe(200);
          expect(patchC.body.code).toBe("CP-M");
          expectNoColumnNamesOnWire(patchC.body);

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

          // Polymorphic base list & get: every row answers with logical `code` & `status`; column names never reach the wire.
          const baseList = await jsonReq(served.baseUrl, "/api/auths");
          expect(baseList.status).toBe(200);
          expect(baseList.body.map((r: any) => [r.type, r.code ?? null, r.status ?? null])).toEqual([
            ["Bridge", "BR-M", "draft"],
            ["Bridge", "BR-A", "draft"],
            ["Coupon", "CP-M", "draft"],
            ["Coupon", "CP-A", "draft"],
            ["Permit", null, null],
          ]);
          for (const row of baseList.body) expectNoColumnNamesOnWire(row);

          const baseGet = await jsonReq(served.baseUrl, `/api/auths/${c1.body.id}`);
          expect(baseGet.status).toBe(200);
          expect(baseGet.body.code).toBe("CP-M");
          expect(baseGet.body.status).toBe("draft");
          expectNoColumnNamesOnWire(baseGet.body);

          // 5. Service-lane status change (derived transition), single-key command, and bulk key-list command on CouponAuth (second subtype).
          if (lane === "service") {
            // (a) Derived transition command (`renderTransitionCommand`) on colliding `status` field with `@condition` on colliding `code` field.
            const trRes = await jsonReq(served.baseUrl, `/api/auths/coupon/${c2.body.id}/approve`, { method: "POST" });
            expect(trRes.status).toBe(200);
            expect(trRes.body.status).toBe("approved");
            expect(trRes.body.code).toBe("CP-A");
            expectNoColumnNamesOnWire(trRes.body);

            // (b) Single-key declared command (`renderDeclaredOperation` keyed) returning updated target row.
            const singleCmd1 = await jsonReq(served.baseUrl, `/api/auths/coupon/${c1.body.id}/redeemCoupon`, {
              method: "POST",
              body: JSON.stringify({ note: "from-draft" }),
            });
            expect(singleCmd1.status).toBe(200);
            expect(singleCmd1.body.status).toBe("redeemed");
            expect(singleCmd1.body.code).toBe("CP-M");
            expectNoColumnNamesOnWire(singleCmd1.body);
            expect(seenSingleCmdRows).toHaveLength(1);
            expect(seenSingleCmdRows[0]!.code).toBe("CP-M");
            expect(seenSingleCmdRows[0]!.status).toBe("draft");
            expectNoColumnNamesOnWire(seenSingleCmdRows[0]!);

            const singleCmd2 = await jsonReq(served.baseUrl, `/api/auths/coupon/${c2.body.id}/redeemCoupon`, {
              method: "POST",
              body: JSON.stringify({ note: "from-approved" }),
            });
            expect(singleCmd2.status).toBe(200);
            expect(singleCmd2.body.status).toBe("redeemed");
            expect(seenSingleCmdRows[1]!.status).toBe("approved");

            // (c) Bulk key-list declared command (`renderDeclaredOperation` keyList) loading both CouponAuth rows and moving them to `archived`.
            const bulkCmd = await jsonReq(served.baseUrl, "/api/auths/coupon/archiveCoupons", {
              method: "POST",
              body: JSON.stringify({ couponIds: [c1.body.id, c2.body.id] }),
            });
            expect(bulkCmd.status).toBe(204);
            expect(seenBulkCmdRows).toHaveLength(1);
            expect(seenBulkCmdRows[0]!.map((r) => [r.code, r.status])).toEqual([
              ["CP-M", "redeemed"],
              ["CP-A", "redeemed"],
            ]);
            for (const r of seenBulkCmdRows[0]!) expectNoColumnNamesOnWire(r);

            // Verify raw Postgres columns: Coupon rows have `coupon_status = 'archived'` and `bridge_status IS NULL`.
            const rawAfterCmds = await queryRawAuths(dbMod.pool);
            expect(rawAfterCmds.map((r) => [r.type, r.bridge_status, r.coupon_status])).toEqual([
              ["Bridge", "draft", null],
              ["Bridge", "draft", null],
              ["Coupon", null, "archived"],
              ["Coupon", null, "archived"],
              ["Permit", null, null],
            ]);
          }
        } finally {
          await served.close();
          if (closeLanePool) await closeLanePool();
        }
      }
    } finally {
      await closeDbPool();
    }
  } finally {
    await pgContainer.stop();
    rmSync(routesTmp, { recursive: true, force: true });
    rmSync(serviceTmp, { recursive: true, force: true });
  }
}, 120_000);
