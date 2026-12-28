// End-to-end proving tests for `security-tests` (PR 8).
//
// Generates real entity, route/service, and `securityTests()` artifacts into a workspace-local
// temp directory, writes a small adopter-owned `security.harness.ts` using in-memory `bun:sqlite`
// (zero seed data, zero Docker dependency), and executes the generated `security/security.test.ts`
// with `bun test`:
//   1. Green against all four TypeScript lanes (flat Fastify, flat Hono, service Fastify, service Hono)
//      on the `guarded` model, and against service Fastify on an operations model with `@public` and `@inputRef`.
//   2. Red with one hand-added unguarded `app.get("/api/x", ...)` on Fastify and on Hono, naming
//      `GET /api/x` in the route-inventory failure — then green again when added to `harness.allow`.
//   3. Red when the policy ignores the actor (fails case 1: no actor -> 401).
//   4. Red when the policy allows any authenticated actor regardless of grants (fails case 2: 403).

import { describe, expect, test, setDefaultTimeout } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, runGen } from "@metaobjectsdev/codegen-ts";
import {
  contractTypes,
  entityFile,
  routesFile,
  routesFileHono,
  securityTests,
  serviceFile,
  serviceRoutesFile,
  serviceRoutesHonoFile,
} from "@metaobjectsdev/codegen-ts/generators";
import { InMemoryStringSource, MetaDataLoader } from "@metaobjectsdev/metadata";
import { librarySources } from "@metaobjectsdev/metadata/library";
import { applyNearestNaming, loadMetadataFile } from "../src/load-metadata.ts";

setDefaultTimeout(120_000);

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, "..", "..", "..", "..", "..");
const GUARDED_DIR = join(REPO_ROOT, "fixtures", "api-contract-conformance", "guarded");
const GUARDED_META = join(GUARDED_DIR, "meta.json");
const OPS_DIR = join(REPO_ROOT, "fixtures", "security-tests-conformance", "operations-and-rules");
const OPS_META = join(OPS_DIR, "meta.json");
const GEN_TMP_ROOT = join(HERE, "..", ".gen-tmp");

const GUARDED_SQLITE_DDL = `
CREATE TABLE IF NOT EXISTS "items" (
  "id" INTEGER PRIMARY KEY AUTOINCREMENT,
  "name" TEXT NOT NULL,
  "category" TEXT NOT NULL,
  "priceCents" INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS "tags" (
  "id" INTEGER PRIMARY KEY AUTOINCREMENT,
  "name" TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS "item_tags" (
  "itemId" INTEGER NOT NULL,
  "tagId" INTEGER NOT NULL,
  PRIMARY KEY ("itemId", "tagId")
);
CREATE TABLE IF NOT EXISTS "assets" (
  "id" INTEGER PRIMARY KEY AUTOINCREMENT,
  "kind" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "pages" INTEGER,
  "durationSec" INTEGER
);
CREATE VIEW IF NOT EXISTS "v_item_summary" AS
  SELECT "id", "name", "priceCents" FROM "items";
CREATE VIEW IF NOT EXISTS "v_category_totals" AS
  SELECT "category", COUNT("id") AS "items", SUM("priceCents") AS "totalPriceCents"
  FROM "items" GROUP BY "category";
`;

const OPS_SQLITE_DDL = `
CREATE TABLE IF NOT EXISTS "shipments" (
  "id" INTEGER PRIMARY KEY AUTOINCREMENT,
  "trackingNumber" TEXT NOT NULL,
  "destination" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'draft'
);
INSERT INTO "shipments" ("id", "trackingNumber", "destination", "status")
  VALUES (1, 'TRK-1', 'Berlin', 'draft');
`;

const tenantSqliteDdl = (noteKey = "id") => `
CREATE TABLE IF NOT EXISTS "orgs" ("id" INTEGER PRIMARY KEY AUTOINCREMENT, "name" TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS "notes" (
  "${noteKey}" INTEGER PRIMARY KEY AUTOINCREMENT,
  "org_id" INTEGER NOT NULL,
  "title" TEXT NOT NULL
);
INSERT INTO "orgs" ("id", "name") VALUES (1, 'Acme'), (2, 'Globex');
INSERT INTO "notes" ("${noteKey}", "org_id", "title") VALUES (1, 1, 'Ours'), (2, 2, 'Theirs');
`;

/** Two objects under `tenancy`: the tenant itself and one owned entity. */
async function loadTenantNotes(noteKey = "id", declared: readonly unknown[] = []) {
  const pk = { "identity.primary": { name: "pk", "@fields": "id", "@generation": "increment" } };
  const res = await new MetaDataLoader().load([
    new InMemoryStringSource(
      JSON.stringify({
        "metadata.root": {
          package: "acme::notes",
          children: [
            {
              "object.entity": {
                name: "Org",
                children: [
                  { "source.rdb": { "@table": "orgs" } },
                  { "field.long": { name: "id" } },
                  { "field.string": { name: "name", "@required": true } },
                  pk,
                ],
              },
            },
            {
              "object.entity": {
                name: "Note",
                children: [
                  { "source.rdb": { "@table": "notes" } },
                  { "field.long": { name: noteKey } },
                  { "field.long": { name: "orgId", "@required": true } },
                  { "field.string": { name: "title", "@required": true } },
                  { "identity.primary": { name: "pk", "@fields": noteKey, "@generation": "increment" } },
                  { "identity.reference": { name: "fkOrg", "@fields": "orgId", "@references": "Org" } },
                ],
              },
            },
            ...declared,
          ],
        },
      }),
      { id: "meta.json", format: "json" },
    ),
  ]);
  expect(res.errors).toEqual([]);
  res.root.apiGuard = "required";
  res.root.tenancy = { tenant: "acme::notes::Org", shared: [], ownedBy: {}, sharedDefaults: [] };
  return res.root;
}

function tenantHarness(leak: boolean): string {
  return `
import { Hono, type Context } from "hono";
import { db } from "../db";
import { createNotesService } from "../acme/notes/service/index";
import { notesServiceHonoRoutes } from "../acme/notes/transport/hono";

interface Actor { readonly grants: readonly string[]; readonly tenant: number; }
const getActor = (c: Context): Actor | undefined => {
  const name = c.req.header("x-actor");
  if (name === undefined) return undefined;
  const raw = c.req.header("x-grants") ?? "";
  return { grants: raw.split(","), tenant: Number(c.req.header("x-tenant")) };
};
const service = createNotesService<Actor>({
  db,
  policy: { allows: (p, actor) => actor?.grants.includes(p) ?? false },
  tenantOf: (actor) => ${leak ? "2" : "actor.tenant"},
});
const as = (tenant: number) => (grants: readonly string[] | null): Record<string, string> =>
  grants === null ? {} : { "x-actor": "tester", "x-grants": grants.join(","), "x-tenant": String(tenant) };

export const harness = {
  async createApp() {
    const app = new Hono();
    notesServiceHonoRoutes(app, { service, getActor });
    return {
      async request({ method, path, headers, body }: { method: string; path: string; headers?: Record<string, string>; body?: unknown }) {
        const res = await app.request(path, {
          method,
          headers: { "content-type": "application/json", ...headers },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        });
        return { status: res.status, json: () => res.json() };
      },
      routes: () => app.routes.map((r) => ({ method: r.method, path: r.path })),
    };
  },
  as: as(1),
  otherTenant: { as: as(2), rowId: () => "2" },
};
`;
}

/** `ignoresRow` answers from the grants alone, which is the defect the refused-row cases look for. */
function rowCheckHarness(ignoresRow: boolean): string {
  return `
import { Hono, type Context } from "hono";
import { db } from "../db";
import { createNotesService } from "../acme/notes/service/index";
import { notesServiceHonoRoutes } from "../acme/notes/transport/hono";

interface Actor { readonly grants: readonly string[]; }
const getActor = (c: Context): Actor | undefined => {
  const raw = c.req.header("x-grants");
  return raw === undefined ? undefined : { grants: raw.split(",") };
};
const service = createNotesService<Actor>({
  db,
  bodies: { peekNote: async (_input: unknown, ctx: { row: never }) => ctx.row },
  policy: {
    allows: (p, actor, row) =>
      (actor?.grants.includes(p) ?? false) && (${ignoresRow} || row === undefined || (row as { title?: string }).title !== "Theirs"),
  },
});

export const harness = {
  async createApp() {
    const app = new Hono();
    notesServiceHonoRoutes(app, { service, getActor });
    return {
      async request({ method, path, headers, body }: { method: string; path: string; headers?: Record<string, string>; body?: unknown }) {
        const res = await app.request(path, {
          method,
          headers: { "content-type": "application/json", ...headers },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        });
        return { status: res.status, json: () => res.json() };
      },
      routes: () => app.routes.map((r) => ({ method: r.method, path: r.path })),
    };
  },
  as: (grants: readonly string[] | null): Record<string, string> => (grants === null ? {} : { "x-grants": grants.join(",") }),
  // Only a note has a limit; an org's rows are never refused.
  rowCheck: { refusedRowId: (entity: string) => (entity === "Note" ? "2" : null), allowedRowId: () => "1" },
};
`;
}

function makeTmpDir(prefix: string): string {
  mkdirSync(GEN_TMP_ROOT, { recursive: true });
  return mkdtempSync(join(GEN_TMP_ROOT, prefix));
}

function writeSqliteDb(dir: string, ddl: string): void {
  writeFileSync(
    join(dir, "db.ts"),
    `
import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";

const sqlite = new Database(":memory:");
sqlite.exec(${JSON.stringify(ddl)});
export const db = drizzle(sqlite);
`,
    "utf8",
  );
}

function runBunTest(testFile: string): { exitCode: number; output: string } {
  // Bun prints no "(pass)" lines when CLAUDECODE is set, and callers match on them.
  const { CLAUDECODE: _agentShell, ...env } = process.env;
  const proc = Bun.spawnSync(["bun", "test", testFile], {
    cwd: dirname(testFile),
    stdout: "pipe",
    stderr: "pipe",
    env,
  });
  const output = `${new TextDecoder().decode(proc.stdout)}\n${new TextDecoder().decode(proc.stderr)}`;
  return { exitCode: proc.exitCode, output };
}

function writeFastifyFlatHarness(
  dir: string,
  opts: {
    extraRoute?: string;
    allow?: string[];
    policyBody?: string;
  } = {},
): void {
  const policyExpr =
    opts.policyBody ??
    "(permission: string, actor: { grants: readonly string[] } | undefined) => actor?.grants.includes(permission) ?? false";
  writeFileSync(
    join(dir, "security", "security.harness.ts"),
    `
import Fastify, { type FastifyRequest } from "fastify";
import { registerAllRoutes } from "../routes.index";

interface Actor { readonly grants: readonly string[]; }

const getActor = (req: FastifyRequest): Actor | undefined => {
  const name = req.headers["x-actor"];
  if (typeof name !== "string" || name === "") return undefined;
  const raw = req.headers["x-grants"];
  const grants = typeof raw === "string" && raw !== "" ? raw.split(",").map((s) => s.trim()) : [];
  return { grants };
};

const policy = { allows: ${policyExpr} };

export const harness = {
  async createApp() {
    const app = Fastify();
    const routes: Array<{ method: string; path: string }> = [];
    app.addHook("onRoute", (r) => {
      for (const method of Array.isArray(r.method) ? r.method : [r.method]) {
        routes.push({ method, path: r.url });
      }
    });
    await registerAllRoutes(app, { policy, getActor });
    ${opts.extraRoute ?? ""}
    await app.ready();
    return {
      async request({ method, path, headers, body }: { method: string; path: string; headers?: Record<string, string>; body?: unknown }) {
        const res = await app.inject({
          method: method as "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
          url: path,
          headers: body !== undefined ? { "content-type": "application/json", ...headers } : headers,
          ...(body !== undefined ? { payload: JSON.stringify(body) } : {}),
        });
        return { status: res.statusCode, json: () => res.json() };
      },
      routes: () => routes,
      close: () => app.close(),
    };
  },
  as: (grants: readonly string[] | null): Record<string, string> =>
    grants === null ? {} : { "x-actor": "tester", "x-grants": grants.join(",") },
  allow: ${JSON.stringify(opts.allow ?? [])},
};
`,
    "utf8",
  );
}

function writeHonoFlatHarness(
  dir: string,
  opts: { extraRoute?: string; allow?: string[] } = {},
): void {
  writeFileSync(
    join(dir, "security", "security.harness.ts"),
    `
import { Hono, type Context } from "hono";
import { db } from "../db";
import { registerAllRoutes } from "../routes.index.hono";

interface Actor { readonly grants: readonly string[]; }

const getActor = (c: Context): Actor | undefined => {
  const name = c.req.header("x-actor");
  if (name === undefined || name === "") return undefined;
  const raw = c.req.header("x-grants");
  return { grants: raw !== undefined && raw !== "" ? raw.split(",").map((s) => s.trim()) : [] };
};

const policy = {
  allows: (permission: string, actor: Actor | undefined) => actor?.grants.includes(permission) ?? false,
};

export const harness = {
  async createApp() {
    const app = new Hono();
    registerAllRoutes(app, { db, policy, getActor });
    ${opts.extraRoute ?? ""}
    return {
      async request({ method, path, headers, body }: { method: string; path: string; headers?: Record<string, string>; body?: unknown }) {
        const init: RequestInit = {
          method,
          headers: body !== undefined ? { "content-type": "application/json", ...headers } : headers,
        };
        if (body !== undefined) init.body = JSON.stringify(body);
        const res = await app.request(path, init);
        return { status: res.status, json: () => res.json() };
      },
      routes: () => app.routes.map((r) => ({ method: r.method, path: r.path })),
    };
  },
  as: (grants: readonly string[] | null): Record<string, string> =>
    grants === null ? {} : { "x-actor": "tester", "x-grants": grants.join(",") },
  allow: ${JSON.stringify(opts.allow ?? [])},
};
`,
    "utf8",
  );
}

describe("security-tests end-to-end proving tests", () => {
  test("generated security suite runs green against flat Fastify routes with zero seed data", async () => {
    const dir = makeTmpDir("sec-e2e-fastify-");
    try {
      const root = applyNearestNaming(await loadMetadataFile(GUARDED_META), GUARDED_DIR);
      await runGen({
        config: defineConfig({
          outDir: dir,
          extStyle: "none",
          outputLayout: "flat",
          dialect: "sqlite",
          dbImport: "./db",
          apiPrefix: "/api",
          generators: [entityFile(), routesFile({ registerAll: true }), securityTests({ framework: "bun" })],
        }),
        metadata: root,
        projectRoot: dir,
      });
      writeSqliteDb(dir, GUARDED_SQLITE_DDL);
      writeFastifyFlatHarness(dir);

      const res = runBunTest(join(dir, "security", "security.test.ts"));
      expect(res.exitCode, res.output).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("generated security suite runs green against flat Hono routes with zero seed data", async () => {
    const dir = makeTmpDir("sec-e2e-hono-");
    try {
      const root = applyNearestNaming(await loadMetadataFile(GUARDED_META), GUARDED_DIR);
      await runGen({
        config: defineConfig({
          outDir: dir,
          extStyle: "none",
          outputLayout: "flat",
          dialect: "sqlite",
          dbImport: "./db",
          apiPrefix: "/api",
          generators: [entityFile(), routesFileHono({ registerAll: true }), securityTests({ framework: "bun" })],
        }),
        metadata: root,
        projectRoot: dir,
      });
      writeSqliteDb(dir, GUARDED_SQLITE_DDL);
      writeHonoFlatHarness(dir);

      const res = runBunTest(join(dir, "security", "security.test.ts"));
      expect(res.exitCode, res.output).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("generated security suite runs green against service Fastify and service Hono lanes", async () => {
    for (const flavor of ["fastify", "hono"] as const) {
      const dir = makeTmpDir(`sec-e2e-svc-${flavor}-`);
      try {
        const root = applyNearestNaming(await loadMetadataFile(GUARDED_META), GUARDED_DIR);
        await runGen({
          config: defineConfig({
            outDir: dir,
            extStyle: "none",
            outputLayout: "flat",
            dialect: "sqlite",
            dbImport: "./db",
            apiPrefix: "/api",
            generators: [
              entityFile(),
              contractTypes(),
              serviceFile(),
              flavor === "fastify" ? serviceRoutesFile() : serviceRoutesHonoFile(),
              securityTests({ framework: "bun" }),
            ],
          }),
          metadata: root,
          projectRoot: dir,
        });
        writeSqliteDb(dir, GUARDED_SQLITE_DDL);

        if (flavor === "fastify") {
          writeFileSync(
            join(dir, "security", "security.harness.ts"),
            `
import Fastify, { type FastifyRequest } from "fastify";
import { db } from "../db";
import { createCatalogService } from "../acme/catalog/service/index";
import { catalogServiceRoutes } from "../acme/catalog/transport/fastify";

interface Actor { readonly grants: readonly string[]; }
const getActor = (req: FastifyRequest): Actor | undefined => {
  const name = req.headers["x-actor"];
  if (typeof name !== "string" || name === "") return undefined;
  const raw = req.headers["x-grants"];
  return { grants: typeof raw === "string" && raw !== "" ? raw.split(",").map((s) => s.trim()) : [] };
};
const service = createCatalogService<Actor>({
  db,
  policy: { allows: (p, actor) => actor?.grants.includes(p) ?? false },
});

export const harness = {
  async createApp() {
    const app = Fastify();
    const routes: Array<{ method: string; path: string }> = [];
    app.addHook("onRoute", (r) => {
      for (const method of Array.isArray(r.method) ? r.method : [r.method]) routes.push({ method, path: r.url });
    });
    await app.register(catalogServiceRoutes, { service, getActor });
    await app.ready();
    return {
      async request({ method, path, headers, body }: { method: string; path: string; headers?: Record<string, string>; body?: unknown }) {
        const res = await app.inject({
          method: method as "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
          url: path,
          headers: body !== undefined ? { "content-type": "application/json", ...headers } : headers,
          ...(body !== undefined ? { payload: JSON.stringify(body) } : {}),
        });
        return { status: res.statusCode, json: () => res.json() };
      },
      routes: () => routes,
      close: () => app.close(),
    };
  },
  as: (grants: readonly string[] | null): Record<string, string> =>
    grants === null ? {} : { "x-actor": "tester", "x-grants": grants.join(",") },
};
`,
            "utf8",
          );
        } else {
          writeFileSync(
            join(dir, "security", "security.harness.ts"),
            `
import { Hono, type Context } from "hono";
import { db } from "../db";
import { createCatalogService } from "../acme/catalog/service/index";
import { catalogServiceHonoRoutes } from "../acme/catalog/transport/hono";

interface Actor { readonly grants: readonly string[]; }
const getActor = (c: Context): Actor | undefined => {
  const name = c.req.header("x-actor");
  if (name === undefined || name === "") return undefined;
  const raw = c.req.header("x-grants");
  return { grants: raw !== undefined && raw !== "" ? raw.split(",").map((s) => s.trim()) : [] };
};
const service = createCatalogService<Actor>({
  db,
  policy: { allows: (p, actor) => actor?.grants.includes(p) ?? false },
});

export const harness = {
  async createApp() {
    const app = new Hono();
    catalogServiceHonoRoutes(app, { service, getActor });
    return {
      async request({ method, path, headers, body }: { method: string; path: string; headers?: Record<string, string>; body?: unknown }) {
        const init: RequestInit = {
          method,
          headers: body !== undefined ? { "content-type": "application/json", ...headers } : headers,
        };
        if (body !== undefined) init.body = JSON.stringify(body);
        const res = await app.request(path, init);
        return { status: res.status, json: () => res.json() };
      },
      routes: () => app.routes.map((r) => ({ method: r.method, path: r.path })),
    };
  },
  as: (grants: readonly string[] | null): Record<string, string> =>
    grants === null ? {} : { "x-actor": "tester", "x-grants": grants.join(",") },
};
`,
            "utf8",
          );
        }

        const res = runBunTest(join(dir, "security", "security.test.ts"));
        expect(res.exitCode, `${flavor}:\n${res.output}`).toBe(0);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  // ADR-0072: under `tenancy` the suite asks for another tenant's row. It must be able to fail, so
  // the second run signs every actor in to the other tenant, which is what a scoping defect looks like.
  for (const leak of [false, true]) {
    test(`the cross-tenant case is ${leak ? "red when another tenant's row is served" : "green on a scoped service"}`, async () => {
      const dir = makeTmpDir("sec-e2e-tenant-");
      try {
        const root = await loadTenantNotes();
        await runGen({
          config: defineConfig({
            outDir: dir,
            extStyle: "none",
            outputLayout: "flat",
            dialect: "sqlite",
            dbImport: "./db",
            apiPrefix: "/api",
            generators: [entityFile(), contractTypes(), serviceFile(), serviceRoutesHonoFile(), securityTests({ framework: "bun" })],
          }),
          metadata: root,
          projectRoot: dir,
        });
        writeSqliteDb(dir, tenantSqliteDdl());
        writeFileSync(join(dir, "security", "security.harness.ts"), tenantHarness(leak), "utf8");
        const res = runBunTest(join(dir, "security", "security.test.ts"));
        if (!leak) {
          expect(res.exitCode, res.output).toBe(0);
        } else {
          expect(res.exitCode).not.toBe(0);
          expect(res.output).toMatch(/\(fail\).*GET \/api\/notes\/\{id\} — another tenant's row -> 404/);
        }
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  }

  // ADR-0073: with `api.rowCheck` on the suite asks for a row the policy refuses, and it must be able
  // to fail: the second run's policy ignores the row.
  for (const ignoresRow of [false, true]) {
    test(`the refused-row cases are ${ignoresRow ? "red when the policy ignores the row" : "green when the policy refuses it"}`, async () => {
      const dir = makeTmpDir("sec-e2e-row-check-");
      try {
        const root = await loadTenantNotes("code", [
          {
            "object.value": {
              name: "PeekInput",
              children: [
                { "field.long": { name: "noteId", extends: "Note.code" } },
                { "field.string": { name: "label", "@required": true } },
              ],
            },
          },
          {
            "api.operational": {
              name: "Notes",
              children: [{ "operation.query": { name: "peekNote", "@inputRef": "PeekInput", "@outputRef": "Note" } }],
            },
          },
        ]);
        root.tenancy = undefined;
        root.apiRowCheck = "on";
        await runGen({
          config: defineConfig({
            outDir: dir,
            extStyle: "none",
            outputLayout: "flat",
            dialect: "sqlite",
            dbImport: "./db",
            apiPrefix: "/api",
            generators: [entityFile(), contractTypes(), serviceFile(), serviceRoutesHonoFile(), securityTests({ framework: "bun" })],
          }),
          metadata: root,
          projectRoot: dir,
        });
        writeSqliteDb(dir, tenantSqliteDdl("code"));
        writeFileSync(join(dir, "security", "security.harness.ts"), rowCheckHarness(ignoresRow), "utf8");
        const res = runBunTest(join(dir, "security", "security.test.ts"));
        if (!ignoresRow) {
          expect(res.exitCode, res.output).toBe(0);
        } else {
          expect(res.exitCode).not.toBe(0);
          for (const method of ["GET", "PATCH", "DELETE"]) {
            expect(res.output).toMatch(new RegExp(`\\(fail\\).*${method} /api/notes/\\{id\\} — a row the policy refuses -> 403`));
          }
          expect(res.output).toMatch(/\(fail\).*GET \/api\/notes\/\{code\}\/peekNote — a row the policy refuses -> 403/);
        }
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  }

  test("declared operation row-check allowed half passes for 404 and 409, and fails on 401, 403, or 500 naming the status", async () => {
    const runCase = async (mode: "ok" | "unauth-allowed" | "refuse-allowed" | "boom-500" | "ignore-row") => {
      const dir = makeTmpDir(`sec-e2e-row-check-allowed-${mode}-`);
      try {
        const root = await loadTenantNotes("code", [
          {
            "object.value": {
              name: "NoteKeyInput",
              children: [{ "field.long": { name: "noteId", extends: "Note.code" } }],
            },
          },
          {
            "api.operational": {
              name: "Notes",
              children: [
                { "operation.query": { name: "peekConflict", "@inputRef": "NoteKeyInput", "@outputRef": "Note" } },
                { "operation.query": { name: "peekMissing", "@inputRef": "NoteKeyInput", "@outputRef": "Note" } },
              ],
            },
          },
        ]);
        root.tenancy = undefined;
        root.apiRowCheck = "on";
        await runGen({
          config: defineConfig({
            outDir: dir,
            extStyle: "none",
            outputLayout: "flat",
            dialect: "sqlite",
            dbImport: "./db",
            apiPrefix: "/api",
            generators: [entityFile(), contractTypes(), serviceFile(), serviceRoutesHonoFile(), securityTests({ framework: "bun" })],
          }),
          metadata: root,
          projectRoot: dir,
        });
        writeSqliteDb(dir, tenantSqliteDdl("code"));
        const allowExpr =
          mode === "ignore-row"
            ? "true"
            : mode === "refuse-allowed"
              ? '(row === undefined || (p !== "acme::notes.peekConflict" && (row as { title?: string }).title !== "Theirs"))'
              : '(row === undefined || (row as { title?: string }).title !== "Theirs")';
        const conflictBody =
          mode === "boom-500"
            ? '() => { throw new Error("unexpected db crash"); }'
            : '() => refuse({ error: "already_locked" })';
        writeFileSync(
          join(dir, "security", "security.harness.ts"),
          `
import { Hono, type Context } from "hono";
import { notFound, refuse } from "@metaobjectsdev/runtime-ts/service";
import { db } from "../db";
import { createNotesService } from "../acme/notes/service/index";
import { notesServiceHonoRoutes } from "../acme/notes/transport/hono";

interface Actor { readonly grants: readonly string[]; }
const getActor = (c: Context): Actor | undefined => {
  ${mode === "unauth-allowed" ? 'if (c.req.path === "/api/notes/1/peekConflict") return undefined;' : ""}
  const raw = c.req.header("x-grants");
  return raw === undefined ? undefined : { grants: raw.split(",") };
};
const service = createNotesService<Actor>({
  db,
  bodies: {
    peekConflict: async ${conflictBody},
    peekMissing: async () => notFound(),
  },
  policy: {
    allows: (p, actor, row) => (actor?.grants.includes(p) ?? false) && ${allowExpr},
  },
});

export const harness = {
  async createApp() {
    const app = new Hono();
    notesServiceHonoRoutes(app, { service, getActor });
    return {
      async request({ method, path, headers, body }: { method: string; path: string; headers?: Record<string, string>; body?: unknown }) {
        const res = await app.request(path, {
          method,
          headers: { "content-type": "application/json", ...headers },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        });
        return { status: res.status, json: () => res.json() };
      },
      routes: () => app.routes.map((r) => ({ method: r.method, path: r.path })),
    };
  },
  as: (grants: readonly string[] | null): Record<string, string> => (grants === null ? {} : { "x-grants": grants.join(",") }),
  rowCheck: { refusedRowId: (entity: string) => (entity === "Note" ? "2" : null), allowedRowId: () => "1" },
};
`,
          "utf8",
        );
        return runBunTest(join(dir, "security", "security.test.ts"));
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    };

    const ok = await runCase("ok");
    expect(ok.exitCode, ok.output).toBe(0);

    const unauthAllowed = await runCase("unauth-allowed");
    expect(unauthAllowed.exitCode, unauthAllowed.output).not.toBe(0);
    expect(unauthAllowed.output).toMatch(/\(fail\).*GET \/api\/notes\/\{code\}\/peekConflict/);
    expect(unauthAllowed.output).toContain("401");

    const refusedAllowed = await runCase("refuse-allowed");
    expect(refusedAllowed.exitCode, refusedAllowed.output).not.toBe(0);
    expect(refusedAllowed.output).toMatch(/\(fail\).*GET \/api\/notes\/\{code\}\/peekConflict/);
    expect(refusedAllowed.output).toContain("403");

    const boom500 = await runCase("boom-500");
    expect(boom500.exitCode, boom500.output).not.toBe(0);
    expect(boom500.output).toMatch(/\(fail\).*GET \/api\/notes\/\{code\}\/peekConflict/);
    expect(boom500.output).toContain("500");

    const ignoreRow = await runCase("ignore-row");
    expect(ignoreRow.exitCode, ignoreRow.output).not.toBe(0);
    expect(ignoreRow.output).toMatch(/\(fail\).*GET \/api\/notes\/\{code\}\/peekConflict/);
    expect(ignoreRow.output).toMatch(/\(fail\).*GET \/api\/notes\/\{code\}\/peekMissing/);
  });

  test("declared operation row-check synthesizes valid input from metadata and marks unsatisfiable input as not covered", async () => {
    for (const ignoresRow of [false, true]) {
      const dir = makeTmpDir(`sec-e2e-row-check-input-${ignoresRow ? "ignore" : "ok"}-`);
      try {
        const root = await loadTenantNotes("code", [
          {
            "object.value": {
              name: "TagInput",
              children: [
                { "field.long": { name: "noteId", extends: "Note.code" } },
                {
                  "field.string": {
                    name: "label",
                    "@required": true,
                    children: [{ "validator.length": { name: "labelLen", "@min": 5, "@max": 12 } }],
                  },
                },
                {
                  "field.int": {
                    name: "priority",
                    "@required": true,
                    children: [{ "validator.numeric": { name: "prioRange", "@min": 10, "@max": 20 } }],
                  },
                },
                {
                  "field.string": {
                    name: "code",
                    "@required": true,
                    children: [
                      { "validator.length": { name: "codeLen", "@min": 4 } },
                      { "validator.regex": { name: "codeFmt", "@pattern": "^[0-9]{4}$" } },
                    ],
                  },
                },
                {
                  "field.enum": {
                    name: "tier",
                    "@values": ["gold", "silver"],
                    children: [{ "validator.required": { name: "tierReq" } }],
                  },
                },
              ],
            },
          },
          {
            "object.value": {
              name: "CheckInput",
              children: [
                { "field.long": { name: "noteId", extends: "Note.code" } },
                {
                  "field.string": {
                    name: "token",
                    "@required": true,
                    children: [
                      { "validator.length": { name: "tokenLen", "@min": 6 } },
                      { "validator.regex": { name: "tokenFmt", "@pattern": "^[a-z]+$" } },
                    ],
                  },
                },
              ],
            },
          },
          {
            "object.value": {
              name: "SecretInput",
              children: [
                { "field.long": { name: "noteId", extends: "Note.code" } },
                {
                  "field.string": {
                    name: "ticket",
                    "@required": true,
                    children: [
                      { "validator.regex": { name: "ticketFmt", "@pattern": "^[A-Z]{3}-[0-9]{3}$" } },
                    ],
                  },
                },
              ],
            },
          },
          {
            "api.operational": {
              name: "Notes",
              children: [
                { "operation.command": { name: "tagNote", "@inputRef": "TagInput", "@outputRef": "Note" } },
                { "operation.query": { name: "checkNote", "@inputRef": "CheckInput", "@outputRef": "Note" } },
                { "operation.command": { name: "verifySecret", "@inputRef": "SecretInput", "@outputRef": "Note" } },
              ],
            },
          },
        ]);
        root.tenancy = undefined;
        root.apiRowCheck = "on";
        await runGen({
          config: defineConfig({
            outDir: dir,
            extStyle: "none",
            outputLayout: "flat",
            dialect: "sqlite",
            dbImport: "./db",
            apiPrefix: "/api",
            generators: [entityFile(), contractTypes(), serviceFile(), serviceRoutesHonoFile(), securityTests({ framework: "bun" })],
          }),
          metadata: root,
          projectRoot: dir,
        });
        writeSqliteDb(dir, tenantSqliteDdl("code"));
        writeFileSync(
          join(dir, "security", "security.harness.ts"),
          `
import { Hono, type Context } from "hono";
import { db } from "../db";
import { createNotesService } from "../acme/notes/service/index";
import { notesServiceHonoRoutes } from "../acme/notes/transport/hono";

interface Actor { readonly grants: readonly string[]; }
const getActor = (c: Context): Actor | undefined => {
  const raw = c.req.header("x-grants");
  return raw === undefined ? undefined : { grants: raw.split(",") };
};
const service = createNotesService<Actor>({
  db,
  bodies: {
    tagNote: async (_input: unknown, ctx: { row: never }) => ctx.row,
    checkNote: async (_input: unknown, ctx: { row: never }) => ctx.row,
    verifySecret: async (_input: unknown, ctx: { row: never }) => ctx.row,
  },
  policy: {
    allows: (p, actor, row) =>
      (actor?.grants.includes(p) ?? false) && (${ignoresRow} || row === undefined || (row as { title?: string }).title !== "Theirs"),
  },
});

export const harness = {
  async createApp() {
    const app = new Hono();
    notesServiceHonoRoutes(app, { service, getActor });
    return {
      async request({ method, path, headers, body }: { method: string; path: string; headers?: Record<string, string>; body?: unknown }) {
        const res = await app.request(path, {
          method,
          headers: { "content-type": "application/json", ...headers },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        });
        return { status: res.status, json: () => res.json() };
      },
      routes: () => app.routes.map((r) => ({ method: r.method, path: r.path })),
    };
  },
  as: (grants: readonly string[] | null): Record<string, string> => (grants === null ? {} : { "x-grants": grants.join(",") }),
  rowCheck: { refusedRowId: (entity: string) => (entity === "Note" ? "2" : null), allowedRowId: () => "1" },
};
`,
          "utf8",
        );
        const res = runBunTest(join(dir, "security", "security.test.ts"));
        if (!ignoresRow) {
          expect(res.exitCode, res.output).toBe(0);
          expect(res.output).toMatch(/\(pass\).*POST \/api\/notes\/\{code\}\/tagNote — a row the policy refuses -> 403/);
          expect(res.output).toMatch(/\(pass\).*GET \/api\/notes\/\{code\}\/checkNote — a row the policy refuses -> 403/);
          // verifySecret has a pattern no plain sample matches: visibly skipped (not passed).
          expect(res.output).toMatch(/(?:\(skip\)|»).*verifySecret.*not covered/i);
          expect(res.output).toMatch(/\b1 skip\b/);
          expect(res.output).not.toMatch(/\(pass\).*POST \/api\/notes\/\{code\}\/verifySecret — a row the policy refuses/);
        } else {
          expect(res.exitCode, res.output).not.toBe(0);
          expect(res.output).toMatch(/\(fail\).*POST \/api\/notes\/\{code\}\/tagNote — a row the policy refuses -> 403/);
          expect(res.output).toMatch(/\(fail\).*GET \/api\/notes\/\{code\}\/checkNote — a row the policy refuses -> 403/);
        }
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  test("generated security suite runs green on declared operations (@public, @permission, @inputRef) and lifecycles", async () => {
    const dir = makeTmpDir("sec-e2e-ops-");
    try {
      const root = applyNearestNaming(await loadMetadataFile(OPS_META), OPS_DIR);
      await runGen({
        config: defineConfig({
          outDir: dir,
          extStyle: "none",
          outputLayout: "flat",
          dialect: "sqlite",
          dbImport: "./db",
          apiPrefix: "/api",
          generators: [
            entityFile(),
            contractTypes(),
            serviceFile(),
            serviceRoutesFile(),
            securityTests({ framework: "bun" }),
          ],
        }),
        metadata: root,
        projectRoot: dir,
      });
      writeSqliteDb(dir, OPS_SQLITE_DDL);
      writeFileSync(
        join(dir, "security", "security.harness.ts"),
        `
import Fastify, { type FastifyRequest } from "fastify";
import { db } from "../db";
import { createShippingService } from "../acme/shipping/service/index";
import { shippingServiceRoutes } from "../acme/shipping/transport/fastify";

interface Actor { readonly grants: readonly string[]; }
const getActor = (req: FastifyRequest): Actor | undefined => {
  const name = req.headers["x-actor"];
  if (typeof name !== "string" || name === "") return undefined;
  const raw = req.headers["x-grants"];
  return { grants: typeof raw === "string" && raw !== "" ? raw.split(",").map((s) => s.trim()) : [] };
};
const service = createShippingService<Actor>({
  db,
  policy: { allows: (p, actor) => actor?.grants.includes(p) ?? false },
  bodies: {
    track: async () => ({ id: 1, trackingNumber: "TRK-1", destination: "Berlin", status: "draft" }),
    bookShipment: async () => ({ trackingNumber: "TRK-1" }),
    cancelShipment: async () => "none",
    myShipments: async () => [],
  },
});

export const harness = {
  async createApp() {
    const app = Fastify();
    const routes: Array<{ method: string; path: string }> = [];
    app.addHook("onRoute", (r) => {
      for (const method of Array.isArray(r.method) ? r.method : [r.method]) routes.push({ method, path: r.url });
    });
    await app.register(shippingServiceRoutes, { service, getActor });
    await app.ready();
    return {
      async request({ method, path, headers, body }: { method: string; path: string; headers?: Record<string, string>; body?: unknown }) {
        const res = await app.inject({
          method: method as "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
          url: path,
          headers: body !== undefined ? { "content-type": "application/json", ...headers } : headers,
          ...(body !== undefined ? { payload: JSON.stringify(body) } : {}),
        });
        return { status: res.statusCode, json: () => res.json() };
      },
      routes: () => routes,
      close: () => app.close(),
    };
  },
  as: (grants: readonly string[] | null): Record<string, string> =>
    grants === null ? {} : { "x-actor": "tester", "x-grants": grants.join(",") },
};
`,
        "utf8",
      );

      const res = runBunTest(join(dir, "security", "security.test.ts"));
      expect(res.exitCode, res.output).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("hand-added unguarded app.get('/api/x') fails route inventory naming the route (Fastify and Hono), and harness.allow clears it", async () => {
    for (const flavor of ["fastify", "hono"] as const) {
      const dir = makeTmpDir(`sec-e2e-inv-${flavor}-`);
      try {
        const root = applyNearestNaming(await loadMetadataFile(GUARDED_META), GUARDED_DIR);
        await runGen({
          config: defineConfig({
            outDir: dir,
            extStyle: "none",
            outputLayout: "flat",
            dialect: "sqlite",
            dbImport: "./db",
            apiPrefix: "/api",
            generators: [
              entityFile(),
              flavor === "fastify" ? routesFile({ registerAll: true }) : routesFileHono({ registerAll: true }),
              securityTests({ framework: "bun" }),
            ],
          }),
          metadata: root,
          projectRoot: dir,
        });
        writeSqliteDb(dir, GUARDED_SQLITE_DDL);

        if (flavor === "fastify") {
          writeFastifyFlatHarness(dir, { extraRoute: 'app.get("/api/x", async () => ({ leak: true }));' });
        } else {
          writeHonoFlatHarness(dir, { extraRoute: 'app.get("/api/x", (c) => c.json({ leak: true }));' });
        }

        const red = runBunTest(join(dir, "security", "security.test.ts"));
        expect(red.exitCode, `${flavor} should fail on undeclared route`).not.toBe(0);
        expect(red.output).toContain("route inventory");
        expect(red.output).toContain("GET /api/x");

        // Adding the route to harness.allow makes the inventory check pass again.
        if (flavor === "fastify") {
          writeFastifyFlatHarness(dir, {
            extraRoute: 'app.get("/api/x", async () => ({ leak: true }));',
            allow: ["GET /api/x"],
          });
        } else {
          writeHonoFlatHarness(dir, {
            extraRoute: 'app.get("/api/x", (c) => c.json({ leak: true }));',
            allow: ["GET /api/x"],
          });
        }
        const green = runBunTest(join(dir, "security", "security.test.ts"));
        expect(green.exitCode, `${flavor} with allow:\n${green.output}`).toBe(0);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  test("a policy that ignores the actor fails case 1 (no actor -> 401)", async () => {
    const dir = makeTmpDir("sec-e2e-open-policy-");
    try {
      const root = applyNearestNaming(await loadMetadataFile(GUARDED_META), GUARDED_DIR);
      await runGen({
        config: defineConfig({
          outDir: dir,
          extStyle: "none",
          outputLayout: "flat",
          dialect: "sqlite",
          dbImport: "./db",
          apiPrefix: "/api",
          generators: [entityFile(), routesFile({ registerAll: true }), securityTests({ framework: "bun" })],
        }),
        metadata: root,
        projectRoot: dir,
      });
      writeSqliteDb(dir, GUARDED_SQLITE_DDL);
      writeFastifyFlatHarness(dir, { policyBody: "() => true" });

      const red = runBunTest(join(dir, "security", "security.test.ts"));
      expect(red.exitCode).not.toBe(0);
      expect(red.output).toContain("no actor -> 401");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a policy that allows any authenticated actor regardless of grants fails case 2 (actor without permission -> 403)", async () => {
    const dir = makeTmpDir("sec-e2e-wide-policy-");
    try {
      const root = applyNearestNaming(await loadMetadataFile(GUARDED_META), GUARDED_DIR);
      await runGen({
        config: defineConfig({
          outDir: dir,
          extStyle: "none",
          outputLayout: "flat",
          dialect: "sqlite",
          dbImport: "./db",
          apiPrefix: "/api",
          generators: [entityFile(), routesFile({ registerAll: true }), securityTests({ framework: "bun" })],
        }),
        metadata: root,
        projectRoot: dir,
      });
      writeSqliteDb(dir, GUARDED_SQLITE_DDL);
      writeFastifyFlatHarness(dir, { policyBody: "(_p: string, actor: unknown) => actor !== undefined" });

      const red = runBunTest(join(dir, "security", "security.test.ts"));
      expect(red.exitCode).not.toBe(0);
      expect(red.output).toContain("actor without permission -> 403");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("project with libraries:['timers'] passes all generated security tests while ordinary guarded operation still gets 401/403", async () => {
    const dir = makeTmpDir("sec-e2e-timers-lib-");
    try {
      const { root, errors } = await new MetaDataLoader({ strict: true }).load([
        ...librarySources(["timers"]),
        new InMemoryStringSource(
          JSON.stringify({
            "metadata.root": {
              package: "acme::notes",
              children: [
                {
                  "object.entity": {
                    name: "Note",
                    children: [
                      { "source.rdb": { "@table": "notes" } },
                      { "field.long": { name: "id" } },
                      { "field.string": { name: "title", "@required": true } },
                      { "identity.primary": { name: "pk", "@fields": "id", "@generation": "increment" } },
                    ],
                  },
                },
                {
                  "object.value": {
                    name: "NoteStats",
                    children: [{ "field.long": { name: "count" } }],
                  },
                },
                {
                  "api.operational": {
                    name: "Notes",
                    children: [
                      {
                        "operation.query": {
                          name: "stats",
                          "@outputRef": "NoteStats",
                          "@permission": "notes.stats",
                          children: [{ "binding.rest": { "@method": "GET", "@path": "/notes-stats" } }],
                        },
                      },
                    ],
                  },
                },
              ],
            },
          }),
          { id: "notes.json", format: "json" },
        ),
      ]);
      expect(errors).toEqual([]);
      root.apiGuard = "required";

      await runGen({
        config: defineConfig({
          outDir: dir,
          extStyle: "none",
          outputLayout: "package",
          dialect: "sqlite",
          dbImport: "./db",
          apiPrefix: "/api",
          generators: [
            entityFile(),
            contractTypes(),
            serviceFile(),
            serviceRoutesHonoFile(),
            securityTests({ framework: "bun" }),
          ],
        }),
        metadata: root,
        projectRoot: dir,
        libraries: ["timers"],
      });

      writeSqliteDb(dir, `CREATE TABLE IF NOT EXISTS "notes" ("id" INTEGER PRIMARY KEY AUTOINCREMENT, "title" TEXT NOT NULL);`);

      const writeTimersHarness = (envObj: Record<string, string>) => {
        writeFileSync(
          join(dir, "security", "security.harness.ts"),
          `
import { Hono, type Context } from "hono";
import { mountTimersRouteHono } from "@metaobjectsdev/runtime-ts/hono";
import { db } from "../db";
import { createNotesService } from "../acme/notes/service/index";
import { notesServiceHonoRoutes } from "../acme/notes/transport/hono";

interface Actor { readonly grants: readonly string[]; }
const getActor = (c: Context): Actor | undefined => {
  const name = c.req.header("x-actor");
  if (name === undefined) return undefined;
  const raw = c.req.header("x-grants") ?? "";
  return { grants: raw === "" ? [] : raw.split(",") };
};

export const harness = {
  async createApp() {
    const app = new Hono();
    const service = createNotesService<Actor>({
      db,
      policy: { allows: (p, actor) => actor?.grants.includes(p) ?? false },
      operations: {
        stats: async () => ({ ok: true as const, value: { count: 0 } }),
      },
    });
    notesServiceHonoRoutes(app, { service, getActor });
    mountTimersRouteHono({ app, keyEnv: "TIMERS_KEY", env: ${JSON.stringify(envObj)}, prefix: "/api" });
    return {
      async request(req: { method: string; path: string; headers?: Record<string, string>; body?: unknown }) {
        const headers: Record<string, string> = { ...(req.headers ?? {}) };
        const init: RequestInit = { method: req.method, headers };
        if (req.body !== undefined) {
          headers["content-type"] = "application/json";
          init.body = JSON.stringify(req.body);
        }
        const res = await app.request(req.path, init);
        return { status: res.status, json: () => res.json().catch(() => null) };
      },
      routes: () => app.routes.map((r) => ({ method: r.method, path: r.path })),
    };
  },
  as(grants: readonly string[] | null): Record<string, string> {
    return grants === null ? {} : { "x-actor": "tester", "x-grants": grants.join(",") };
  },
};
`,
          "utf8",
        );
      };

      // Both when TIMERS_KEY is set (GET /api/timers mounted by hand and answers 404 without key)
      // and when TIMERS_KEY is unset (GET /api/timers unregistered), the entire generated suite passes.
      for (const envObj of [{ TIMERS_KEY: "secret-timers-key" }, {}] as const) {
        writeTimersHarness(envObj);
        const green = runBunTest(join(dir, "security", "security.test.ts"));
        expect(green.exitCode, `env=${JSON.stringify(envObj)}:\n${green.output}`).toBe(0);
        expect(green.output).toContain("GET /api/notes-stats — no actor -> 401");
        expect(green.output).toContain("GET /api/notes-stats — actor without permission -> 403");
        expect(green.output).toContain("GET /api/notes-stats — actor with notes.stats -> allowed");
        expect(green.output).not.toContain("GET /api/timers — no actor -> 401");
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
