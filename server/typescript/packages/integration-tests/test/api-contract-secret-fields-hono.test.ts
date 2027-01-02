// The shared case secret-fields/tph over the generated Hono and Fastify routes on SQLite in
// memory, comparing like with like:
//   - flat Hono (`routesFileHono`) vs flat Fastify (`routesFile`) on base reads and base list queries;
//   - flat Hono's intentional base write surface (400 `unknown_fields` on subtype-only keys, DB untouched);
//   - service Hono (`serviceRoutesHonoFile`) vs service Fastify (`serviceRoutesFile`) on both
//     the read-only base routes and every per-subtype route.
//
// All four servers are the real emitted artifacts imported unmodified over a bun:sqlite database.
// No container.

import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { Database } from "bun:sqlite";
import { Hono } from "hono";
import Fastify, { type FastifyInstance } from "fastify";
import { MetaDataLoader, InMemoryStringSource } from "@metaobjectsdev/metadata";
import { runGen, defineConfig } from "@metaobjectsdev/codegen-ts";
import {
  contractTypes,
  entityFile,
  routesFile,
  routesFileHono,
  serviceFile,
  serviceRoutesFile,
  serviceRoutesHonoFile,
} from "@metaobjectsdev/codegen-ts/generators";
import { API_CONTRACT_SECRET_FIELDS_TPH_DIR } from "../src/paths.ts";

interface TphRow {
  id: number;
  type: string;
  reference: string;
  quantity: number | null;
  couponAmount: string | null;
  approver: string | null;
  issuedCurrency: string | null;
  autoCreatedAt: string;
  autoUpdatedAt: string;
}

const SEED = JSON.parse(
  readFileSync(join(API_CONTRACT_SECRET_FIELDS_TPH_DIR, "seed.json"), "utf8"),
) as { auths: TphRow[] };
const META_JSON = readFileSync(join(API_CONTRACT_SECRET_FIELDS_TPH_DIR, "meta.json"), "utf8");

describe("api contract secret-fields/tph — Hono and Fastify like-for-like parity (sqlite)", () => {
  const genTmpRoot = join(dirname(fileURLToPath(import.meta.url)), "..", ".gen-tmp");
  mkdirSync(genTmpRoot, { recursive: true });
  const dir = mkdtempSync(join(genTmpRoot, "api-contract-secret-fields-hono-"));
  let sqlite: Database;
  let flatHono: Hono;
  const flatFastify: FastifyInstance = Fastify();
  let serviceHono: Hono;
  const serviceFastify: FastifyInstance = Fastify();

  beforeAll(async () => {
    const { root, errors } = await new MetaDataLoader({ strict: true }).load([
      new InMemoryStringSource(META_JSON, { id: "secret-fields-tph.json" }),
    ]);
    if (errors.length > 0) {
      throw new Error(`secret-fields/tph meta.json failed to load: ${errors.map((e) => e.message).join("; ")}`);
    }
    root.physicalNaming = { columns: "literal" };
    await runGen({
      config: defineConfig({
        outDir: dir,
        extStyle: "none",
        outputLayout: "flat",
        dbImport: "./db",
        dialect: "sqlite",
        apiPrefix: "/api",
        generators: [
          entityFile(),
          routesFileHono(),
          routesFile(),
          contractTypes(),
          serviceFile(),
          serviceRoutesFile(),
          serviceRoutesHonoFile(),
        ],
      }),
      metadata: root,
    });

    writeFileSync(
      join(dir, "db.ts"),
      `import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";
export const sqlite = new Database(":memory:");
export const db = drizzle(sqlite);
`,
    );
    const mod = (await import(pathToFileURL(join(dir, "db.ts")).href)) as { sqlite: Database; db: unknown };
    sqlite = mod.sqlite;
    // The one physical table of the hierarchy, in the emitted spelling (literal column names).
    sqlite.run(`CREATE TABLE "auths" (
      "id" INTEGER PRIMARY KEY AUTOINCREMENT,
      "type" TEXT,
      "reference" TEXT NOT NULL,
      "issuedCurrency" TEXT,
      "autoCreatedAt" TEXT,
      "autoUpdatedAt" TEXT,
      "quantity" INTEGER,
      "couponAmount" TEXT,
      "approver" TEXT
    )`);
    const columns = Object.keys(SEED.auths[0] as unknown as Record<string, unknown>);
    for (const row of SEED.auths) {
      sqlite.run(
        `INSERT INTO "auths" (${columns.map((c) => `"${c}"`).join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`,
        columns.map((c) => (row as unknown as Record<string, unknown>)[c] as never),
      );
    }

    // Flat Hono routes of the base entity, mounted unmodified.
    flatHono = new Hono();
    const honoRoutes = (await import(pathToFileURL(join(dir, "Auth.routes.hono.ts")).href)) as Record<string, unknown>;
    (honoRoutes.registerAuthRoutes as (app: Hono, deps: { db: unknown }) => void)(flatHono, { db: mod.db });

    // Flat Fastify routes of the same model, mounted beside them.
    const fastifyRoutes = (await import(pathToFileURL(join(dir, "Auth.routes.ts")).href)) as {
      authRoutes: (app: FastifyInstance) => Promise<void>;
    };
    await flatFastify.register(fastifyRoutes.authRoutes);
    await flatFastify.ready();

    // Service layer behind both transports (Hono and Fastify).
    const svcMod = (await import(pathToFileURL(join(dir, "acme/auth/service/index.ts")).href)) as {
      createAuthService: (deps: { db: unknown }) => unknown;
    };
    const service = svcMod.createAuthService({ db: mod.db });
    const svcFastifyMod = (await import(pathToFileURL(join(dir, "acme/auth/transport/fastify.ts")).href)) as {
      authServiceRoutes: (app: FastifyInstance, opts: { service: unknown }) => Promise<void>;
    };
    await serviceFastify.register(svcFastifyMod.authServiceRoutes, { service });
    await serviceFastify.ready();

    serviceHono = new Hono();
    const svcHonoMod = (await import(pathToFileURL(join(dir, "acme/auth/transport/hono.ts")).href)) as {
      authServiceHonoRoutes: (app: Hono, opts: { service: unknown }) => void;
    };
    svcHonoMod.authServiceHonoRoutes(serviceHono, { service });
  });

  afterAll(async () => {
    await flatFastify.close();
    await serviceFastify.close();
    sqlite.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const storedApprover = (): unknown =>
    (sqlite.query('SELECT approver FROM "auths" WHERE id = 3').get() as { approver: unknown }).approver;

  test("flat base list and single-row reads answer the same from Hono and Fastify, omitting approver", async () => {
    const honoRes = await flatHono.request("/api/auths?sort=id:asc");
    expect(honoRes.status).toBe(200);
    const honoRows = (await honoRes.json()) as Array<Record<string, unknown>>;
    const fastifyRes = await flatFastify.inject({ method: "GET", url: "/api/auths?sort=id:asc" });
    expect(fastifyRes.statusCode).toBe(200);
    const fastifyRows = JSON.parse(fastifyRes.body) as Array<Record<string, unknown>>;
    expect(honoRows).toEqual(fastifyRows);
    expect(honoRows.map((r) => r.id)).toEqual([1, 2, 3]);
    for (const row of honoRows) expect(Object.keys(row)).not.toContain("approver");

    // Envelope with withCount=1 omits approver on every row on both.
    const honoEnv = await flatHono.request("/api/auths?sort=id:asc&withCount=1");
    expect(honoEnv.status).toBe(200);
    const fastifyEnv = await flatFastify.inject({ method: "GET", url: "/api/auths?sort=id:asc&withCount=1" });
    expect(fastifyEnv.statusCode).toBe(200);
    const honoEnvBody = (await honoEnv.json()) as { rows: Array<Record<string, unknown>>; total: number };
    expect(honoEnvBody).toEqual(JSON.parse(fastifyEnv.body));
    expect(honoEnvBody.total).toBe(3);
    for (const row of honoEnvBody.rows) expect(Object.keys(row)).not.toContain("approver");

    for (const id of [1, 2, 3]) {
      const h = await flatHono.request(`/api/auths/${id}`);
      expect(h.status).toBe(200);
      const hRow = (await h.json()) as Record<string, unknown>;
      const f = await flatFastify.inject({ method: "GET", url: `/api/auths/${id}` });
      expect(f.statusCode).toBe(200);
      expect(hRow).toEqual(JSON.parse(f.body));
      expect(Object.keys(hRow)).not.toContain("approver");
    }
  });

  test("flat base filter and sort queries naming a subtype or secret column answer 400 on both Hono and Fastify", async () => {
    const queries = [
      ["/api/auths?filter[approver][eq]=Dr.%20Smith", "invalid_filter_field", "approver"],
      ["/api/auths?filter[quantity][eq]=5", "invalid_filter_field", "quantity"],
      ["/api/auths?sort=approver:asc", "invalid_sort", "approver"],
      ["/api/auths?sort=quantity:asc", "invalid_sort", "quantity"],
    ] as const;
    for (const [url, error, field] of queries) {
      const h = await flatHono.request(url);
      expect(h.status).toBe(400);
      const hBody = (await h.json()) as { error: string; field: string };
      expect(hBody.error).toBe(error);
      expect(hBody.field).toBe(field);

      const f = await flatFastify.inject({ method: "GET", url });
      expect(f.statusCode).toBe(400);
      const fBody = JSON.parse(f.body) as { error: string; field: string };
      expect(fBody.error).toBe(error);
      expect(fBody.field).toBe(field);
    }
  });

  test("service Hono and service Fastify answer identically on both base and subtype routes", async () => {
    // Base reads match and omit approver.
    const shList = await serviceHono.request("/api/auths?sort=id:asc");
    const sfList = await serviceFastify.inject({ method: "GET", url: "/api/auths?sort=id:asc" });
    expect(shList.status).toBe(200);
    expect(sfList.statusCode).toBe(200);
    const shRows = (await shList.json()) as Array<Record<string, unknown>>;
    expect(shRows).toEqual(JSON.parse(sfList.body));
    for (const row of shRows) expect(Object.keys(row)).not.toContain("approver");

    // Base writes are not mounted on either service transport (nor on flat Fastify): 404.
    const shBasePatch = await serviceHono.request("/api/auths/3", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ approver: "someone else" }),
    });
    const sfBasePatch = await serviceFastify.inject({
      method: "PATCH",
      url: "/api/auths/3",
      payload: { approver: "someone else" },
    });
    const ffBasePatch = await flatFastify.inject({
      method: "PATCH",
      url: "/api/auths/3",
      payload: { approver: "someone else" },
    });
    expect(shBasePatch.status).toBe(404);
    expect(sfBasePatch.statusCode).toBe(404);
    expect(ffBasePatch.statusCode).toBe(404);

    // Subtype writes naming the sibling credential ignore it (200), omit it from echo, and leave DB untouched.
    for (const [path, id] of [["/api/auths/permit/3", 3], ["/api/auths/coupon/2", 2]] as const) {
      const shPatch = await serviceHono.request(path, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ approver: "someone else" }),
      });
      const sfPatch = await serviceFastify.inject({
        method: "PATCH",
        url: path,
        payload: { approver: "someone else" },
      });
      const ffPatch = await flatFastify.inject({
        method: "PATCH",
        url: path,
        payload: { approver: "someone else" },
      });
      expect(shPatch.status).toBe(200);
      expect(sfPatch.statusCode).toBe(200);
      expect(ffPatch.statusCode).toBe(200);
      const shEcho = (await shPatch.json()) as Record<string, unknown>;
      expect(shEcho.id).toBe(id);
      expect(Object.keys(shEcho)).not.toContain("approver");
      expect(Object.keys(JSON.parse(sfPatch.body) as Record<string, unknown>)).not.toContain("approver");
      expect(Object.keys(JSON.parse(ffPatch.body) as Record<string, unknown>)).not.toContain("approver");
    }
    expect(storedApprover()).toBe("Dr. Smith");

    // Subtype list filter on a non-secret subtype column works on both service transports.
    const shBridge = await serviceHono.request("/api/auths/bridge?filter[quantity][eq]=5");
    const sfBridge = await serviceFastify.inject({ method: "GET", url: "/api/auths/bridge?filter[quantity][eq]=5" });
    expect(shBridge.status).toBe(200);
    expect(sfBridge.statusCode).toBe(200);
    expect(await shBridge.json()).toEqual(JSON.parse(sfBridge.body));
  });

  test("flat Hono base writes refuse subtype-only columns with 400 and keep approver hidden on base updates", async () => {
    // Flat Hono serves the base table as one CRUD resource whose knownFields are the base's own
    // columns, so a subtype-only or secret column is refused with 400 unknown_fields and the DB
    // stays untouched.
    for (const [body, field] of [
      [{ approver: "someone else" }, "approver"],
      [{ quantity: 99 }, "quantity"],
    ] as const) {
      const patch = await flatHono.request("/api/auths/3", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      expect(patch.status).toBe(400);
      expect(await patch.json()).toEqual({ error: "unknown_fields", fields: [field] });
    }
    expect(storedApprover()).toBe("Dr. Smith");

    // An ordinary write of a base column stores and omits approver from its echo.
    const ref = await flatHono.request("/api/auths/3", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ reference: "REF-3b" }),
    });
    expect(ref.status).toBe(200);
    const echo = (await ref.json()) as Record<string, unknown>;
    expect(Object.keys(echo)).not.toContain("approver");
    expect(
      (sqlite.query('SELECT reference FROM "auths" WHERE id = 3').get() as { reference: unknown }).reference,
    ).toBe("REF-3b");
    expect(storedApprover()).toBe("Dr. Smith");
  });
});
