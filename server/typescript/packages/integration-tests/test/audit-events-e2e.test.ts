// The `audit` library's generated write hook (`audit-events`) against real databases: one row for
// each write of the generated service, kept or undone with it, no secret in a row, no way to change
// a row over HTTP, and each organisation reading its own. Every file also compiles on each dialect,
// layout and compiler profile.

import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { proveCase } from "@metaobjectsdev/conformance/proof";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import Fastify from "fastify";
import mysql from "mysql2/promise";
import ts from "typescript";
import { defineConfig, runGen, type OutputLayout } from "@metaobjectsdev/codegen-ts";
import { auditEvents, contractTypes, entityFile, serviceFile, serviceRoutesFile } from "@metaobjectsdev/codegen-ts/generators";
import { InMemoryStringSource, MetaDataLoader, type MetaObject, type MetaRoot } from "@metaobjectsdev/metadata";
import { librarySources } from "@metaobjectsdev/metadata/library";
import { generateCanonicalSchemaSql } from "../src/canonical-schema.ts";
import { startMysql, type MysqlContainerHandle } from "../src/mysql-container.ts";
import { startPostgres, type RunningPg } from "../src/postgres-container.ts";
import { executeSql } from "../src/postgres-sql.ts";

setDefaultTimeout(120_000);

const GEN_TMP = join(dirname(fileURLToPath(import.meta.url)), "..", ".gen-tmp");
const PG_POOL_CLOSE_URL = pathToFileURL(join(dirname(fileURLToPath(import.meta.url)), "..", "src", "pg-pool-close.ts")).href;
mkdirSync(GEN_TMP, { recursive: true });

type Dialect = "postgres" | "sqlite" | "mysql";
const ENTRY = "metaobjects::audit::AuditEntry";
const uuidKey = [{ "field.uuid": { name: "id" } }, { "identity.primary": { name: "pk", "@fields": "id", "@generation": "uuid" } }];
const text = (name: string, attrs: Record<string, unknown> = {}, children: unknown[] = []) => ({ "field.string": { name, "@maxLength": 80, ...attrs, children } });
const secret = (name: string) => text(name, {}, [{ "view.password": { name: "form" } }]);

const SHOP = [
  { "object.entity": { name: "Organisation", children: [{ "source.rdb": { "@table": "organisations" } }, ...uuidKey, text("name")] } },
  { "object.value": { name: "Payment", children: [text("method"), secret("cardToken")] } },
  { "object.value": { name: "NoteInput", children: [{ "field.uuid": { name: "orderId", "@required": true } }, text("note", { "@required": true })] } },
  {
    "object.entity": {
      name: "Order",
      children: [
        { "source.rdb": { "@table": "orders" } },
        ...uuidKey,
        { "field.uuid": { name: "organisationId", "@required": true } },
        { "identity.reference": { name: "organisation", "@fields": "organisationId", "@references": "Organisation" } },
        text("title", { "@required": true }),
        text("note"),
        secret("pin"),
        text("tokenHash"),
        { "field.object": { name: "payment", "@objectRef": "Payment", "@storage": "jsonb" } },
        { "field.timestamp": { name: "updatedAt", "@autoSet": "onUpdate" } },
        {
          "field.enum": {
            name: "status", "@values": ["open", "paid"], "@default": "open",
            children: [{ "transition.action": { name: "pay", "@from": ["open"], "@to": "paid", "@public": true } }],
          },
        },
      ],
    },
  },
  { "api.operational": { name: "Shop", children: [{ "operation.command": { name: "annotate", "@inputRef": "NoteInput", "@public": true } }] } },
];
/** What the generator's own refusal tells a project with `tenancy` to add. */
const OWNED_ENTRY = [{
  "object.entity": {
    name: "AuditEntry", overlay: true,
    children: [
      { "field.uuid": { name: "organisationId", "@required": true } },
      { "identity.reference": { name: "organisation", "@fields": ["organisationId"], "@references": "acme::shop::Organisation", "@enforce": false } },
    ],
  },
}];

const source = (pkg: string, children: unknown[]) => new InMemoryStringSource(JSON.stringify({ "metadata.root": { package: pkg, children } }));

/** The shop over the `audit` library, with each order and audit row owned by an organisation. */
async function loadShop(tenancy = true): Promise<MetaRoot> {
  const { root, errors } = await new MetaDataLoader({ strict: true }).load([
    ...librarySources(["audit/db"]),
    source("acme::shop", SHOP),
    ...(tenancy ? [source("metaobjects::audit", OWNED_ENTRY)] : []),
  ]);
  expect(errors.map((e) => e.message)).toEqual([]);
  if (tenancy) root.tenancy = { tenant: "acme::shop::Organisation", shared: [], sharedDefaults: [], ownedBy: {} };
  return root;
}

const served = (e: MetaObject): boolean => e.resolutionKey() !== ENTRY && e.name !== "Organisation";

async function generate(root: MetaRoot, dialect: Dialect, outputLayout: OutputLayout = "package", extStyle: "none" | "js" = "none", timestampMode?: "date"): Promise<string> {
  const dir = mkdtempSync(join(GEN_TMP, "audit-events-"));
  const run = await runGen({
    config: defineConfig({
      outDir: dir, extStyle, outputLayout, dialect, dbImport: "./db", ...(timestampMode && { timestampMode }),
      generators: [
        entityFile(), contractTypes(), serviceFile({ filter: served }), serviceRoutesFile({ filter: served }),
        auditEvents({ omit: ["acme::shop::Order.tokenHash"] }),
      ],
    }),
    metadata: root,
    projectRoot: dir,
  });
  expect(run.warnings).toEqual([]);
  return dir;
}

interface Actor { readonly id: string; readonly org: string }
const id = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [ACME, BETA] = [id(1), id(2)];
const ann = { actor: { id: "ann", org: ACME } };
const bob = { actor: { id: "bob", org: BETA } };

/** What one database needs from the test: the module that opens it, and how it answers raw SQL. */
interface Store {
  readonly dbModule: string;
  rows(db: any, sql: string): Promise<Array<Record<string, any>>>;
}

/** Everything the library promises, over one store. */
async function proveOn(dialect: Dialect, store: Store, tenancy = true): Promise<void> {
  const dir = await generate(await loadShop(tenancy), dialect);
  let close: (() => Promise<void>) | undefined;
  try {
    writeFileSync(join(dir, "db.ts"), store.dbModule, "utf8");
    const load = async (path: string): Promise<any> => import(pathToFileURL(join(dir, path)).href);
    const dbMod = await load("db.ts");
    const { db } = dbMod;
    close = dbMod.close;
    const { createShopService } = await load("acme/shop/service/index.ts");
    const { auditShopEvents } = await load("acme/shop/audit/events.ts");
    const { createAuditService } = await load("metaobjects/audit/service/index.ts");
    const { auditServiceRoutes } = await load("metaobjects/audit/transport/fastify.ts");
    const { sql } = await import("drizzle-orm");

    const own: string[] = [];
    let reason: (event: any) => string | undefined = () => undefined;
    let ownFails = false;
    const options = {
      actor: (a: Actor | undefined) => ({ kind: a === undefined ? "system" : "user", id: a?.id }),
      reason: (event: any) => reason(event),
      ...(!tenancy && { organisation: (event: any) => event.actor?.org }),
    };
    const hook = { onWrite: async (event: any) => { own.push(event.kind); if (ownFails) throw new Error("own hook"); } };
    const scope = tenancy ? { tenantOf: (a: Actor) => a.org } : {};
    const service = createShopService({
      db, ...scope,
      bodies: {
        annotate: async (input: any, ctx: any) => {
          const q = sql`UPDATE orders SET note = ${input.note} WHERE id = ${input.orderId}`;
          await (ctx.tx.execute ? ctx.tx.execute(q) : ctx.tx.run(q));
        },
      },
      events: auditShopEvents(options, hook),
    });
    const parsed = (v: unknown) => (typeof v === "string" ? JSON.parse(v) : v);
    const trail = async () =>
      (await store.rows(db, "SELECT * FROM audit_entry ORDER BY occurred_at, id")).map((r) => ({
        ...r, values_before: parsed(r.values_before), values_after: parsed(r.values_after),
      })) as Array<Record<string, any>>;
    /** The rows `work` added. */
    const added = async (work: () => Promise<unknown>) => {
      const before = new Set((await trail()).map((r) => r.id));
      await work();
      return (await trail()).filter((r) => !before.has(r.id));
    };
    const orders = async () => (await store.rows(db, "SELECT * FROM orders")).length;
    const who = { actor_kind: "user", actor_id: "ann", organisation_id: ACME, object_name: "acme::shop::Order" };
    const owner = tenancy ? {} : { organisationId: ACME };

    // A create: one row, with who, where, and what was written, and no secret.
    let order: any;
    const [created, ...more] = await added(async () => {
      const made = await service.createOrder({
        title: "One", pin: "S3CRET", tokenHash: "H4SH", payment: { method: "card", cardToken: "T0KEN" }, ...owner,
      }, ann);
      expect(made.ok, JSON.stringify(made)).toBe(true);
      order = made.value;
    });
    expect(more).toEqual([]);
    expect(created).toMatchObject({ ...who, action: "create", record_key: order.id, values_before: null, reason: null });
    expect(created!.values_after).toMatchObject({ id: order.id, title: "One", status: "open", organisationId: ACME, payment: { method: "card" } });
    expect(Object.keys(created!.values_after)).not.toContain("tokenHash");
    expect(Number.isNaN(new Date(created!.occurred_at).getTime())).toBe(false);

    // A change: the changed fields alone, with the stamp the update set, and the reason given.
    reason = () => "asked by phone";
    const changed = await added(() => service.updateOrder(order.id, { title: "Two", note: null }, ann));
    reason = () => undefined;
    expect(changed).toHaveLength(1);
    expect(changed[0]).toMatchObject({ ...who, action: "update", record_key: order.id, reason: "asked by phone" });
    expect(changed[0]!.values_before.title).toBe("One");
    expect(changed[0]!.values_after.title).toBe("Two");
    expect(Object.keys(changed[0]!.values_after).filter((k) => k !== "updatedAt")).toEqual(["title"]);

    // Writing the same value, or nothing, changes nothing and leaves no row.
    expect(await added(() => service.updateOrder(order.id, { title: "Two" }, ann))).toEqual([]);
    expect(await added(() => service.updateOrder(order.id, {}, ann))).toEqual([]);
    // A change to a field that is left out leaves a row that says no more than that.
    const hidden = await added(() => service.updateOrder(order.id, { tokenHash: "0THER", pin: "N3W" }, ann));
    expect(hidden).toHaveLength(1);
    expect(Object.keys(hidden[0]!.values_after).filter((k) => k !== "updatedAt")).toEqual([]);

    // A lifecycle command, and a declared command, whose row says that it ran.
    const [paid] = await added(() => service.payOrder(order.id, ann));
    expect(paid).toMatchObject({ ...who, action: "transition", operation: "payOrder", values_before: { status: "open" }, values_after: { status: "paid" } });
    const noted = await added(async () => {
      const r = await service.annotate({ orderId: order.id, note: "hi" }, ann);
      expect(r.ok, JSON.stringify(r)).toBe(true);
    });
    expect(noted).toHaveLength(1);
    expect(noted[0]).toMatchObject({ actor_id: "ann", organisation_id: ACME, action: "command", operation: "annotate", values_before: null, values_after: null });

    // Several records in one transaction: a row each, and all undone together.
    const { withWriteTransaction } = await import("@metaobjectsdev/runtime-ts/service");
    const write = (tx: any, title: string) => service.createOrder({ title, ...owner }, { ...ann, tx });
    const both = await added(() => withWriteTransaction(db, async (tx: any) => { await write(tx, "a"); await write(tx, "b"); }));
    expect(both.map((r) => r.values_after.title).sort()).toEqual(["a", "b"]);
    const count = await orders();
    const undone = await added(() => withWriteTransaction(db, async (tx: any) => {
      await write(tx, "c");
      throw new Error("changed my mind");
    }).catch((e: Error) => expect(e.message).toBe("changed my mind")));
    expect(undone).toEqual([]);
    expect(await orders()).toBe(count);

    // An audit row that cannot be written undoes the change, whatever the change was.
    const fails = async (work: () => Promise<unknown>) => {
      const before = await orders();
      const rows = await added(async () => { await expect(work()).rejects.toThrow(); });
      expect(rows).toEqual([]);
      expect(await orders()).toBe(before);
    };
    reason = () => { throw new Error("no audit"); };
    await fails(() => service.createOrder({ title: "lost", ...owner }, ann));
    await fails(() => service.updateOrder(order.id, { title: "lost" }, ann));
    await fails(() => service.deleteOrder(order.id, ann));
    expect((await service.getOrder(order.id, ann)).value.title).toBe("Two");
    reason = () => undefined;
    // And so does the database refusing the row (SQLite has no length limit to refuse with).
    if (dialect !== "sqlite") {
      reason = () => "x".repeat(2001);
      await fails(() => service.createOrder({ title: "lost", ...owner }, ann));
      reason = () => undefined;
    }

    // The project's own hook runs for each write, and its failure undoes both.
    expect(own).toContain("create");
    expect(own).toContain("delete");
    ownFails = true;
    await fails(() => service.createOrder({ title: "lost", ...owner }, ann));
    ownFails = false;

    // A delete: one row, with what was there.
    const deleted = await added(() => service.deleteOrder(order.id, ann));
    expect(deleted).toHaveLength(1);
    expect(deleted[0]).toMatchObject({ ...who, action: "delete", record_key: order.id, values_after: null });
    expect(deleted[0]!.values_before).toMatchObject({ title: "Two", status: "paid", payment: { method: "card" } });

    // Nowhere in the table is there a value the model or the project marks.
    const all = JSON.stringify(await trail());
    for (const value of ["S3CRET", "N3W", "H4SH", "0THER", "T0KEN"]) expect(all).not.toContain(value);

    // Over HTTP the trail is read, by the organisation whose it is, and never written.
    await service.createOrder({ title: "Beta's", ...(!tenancy ? { organisationId: BETA } : {}) }, bob);
    const audit = createAuditService({ db, ...scope });
    expect(Object.keys(audit).sort()).toEqual(["getAuditRecord", "listAuditRecords"]);
    const app = Fastify();
    await app.register(auditServiceRoutes, {
      service: audit,
      getActor: (req: any) => (req.headers["x-org"] ? { id: "reader", org: String(req.headers["x-org"]) } : undefined),
    });
    try {
      const call = (method: any, url: string, org = ACME) =>
        app.inject({ method, url, headers: { "x-org": org }, ...(method !== "GET" && method !== "DELETE" && { payload: { reason: "edited" } }) });
      const list = async (org: string): Promise<any[]> => {
        const res = await call("GET", "/audit_records?limit=100", org);
        expect(res.statusCode, res.body).toBe(200);
        const body = res.json();
        return Array.isArray(body) ? body : body.rows ?? body.data;
      };
      const mine = await list(ACME);
      expect(mine.find((r) => r.id === created!.id)?.valuesAfter).toMatchObject({ title: "One", payment: { method: "card" } });
      const theirs = (await trail()).find((r) => r.organisation_id === BETA)!;
      if (tenancy) {
        expect(new Set(mine.map((r) => r.organisationId))).toEqual(new Set([ACME]));
        expect((await list(BETA)).map((r) => r.id)).toEqual([theirs.id]);
        expect((await call("GET", `/audit_records/${theirs.id}`)).statusCode).toBe(404);
      }
      expect((await call("GET", `/audit_records/${created!.id}`)).statusCode).toBe(200);
      const before = await trail();
      for (const [method, url] of [
        ["POST", "/audit_records"], ["PATCH", `/audit_records/${created!.id}`], ["PUT", `/audit_records/${created!.id}`], ["DELETE", `/audit_records/${created!.id}`],
      ] as const) {
        expect((await call(method, url)).statusCode, `${method} ${url}`).toBe(405);
      }
      expect(await trail()).toEqual(before);
    } finally {
      await app.close();
    }
  } finally {
    await close?.();
    rmSync(dir, { recursive: true, force: true });
  }
}

const SEED = `INSERT INTO organisations (id, name) VALUES ('${ACME}', 'Acme'), ('${BETA}', 'Beta');`;

describe("the audit rows on SQLite", () => {
  test("one row a write, in its transaction", async () => {
    const ddl = await generateCanonicalSchemaSql(await loadShop(), { dialect: "sqlite" });
    await proveOn("sqlite", {
      dbModule: `
import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";
const sqlite = new Database(":memory:");
sqlite.exec(${JSON.stringify(`PRAGMA foreign_keys = ON;${ddl}${SEED}`)});
export const db = drizzle(sqlite);
export const close = async () => sqlite.close();
`,
      rows: async (db, q) => db.$client.query(q).all(),
    });
    proveCase("own/audit-events");
  });
});

describe("the audit rows on Postgres", () => {
  let pg: RunningPg;
  beforeAll(async () => {
    pg = await startPostgres();
  }, 120_000);
  afterAll(async () => {
    await pg?.stop();
  }, 60_000);

  for (const tenancy of [true, false]) {
    test(`one row a write, in its transaction [${tenancy ? "tenancy" : "no tenancy"}]`, async () => {
      await executeSql(pg.connectionUri, "DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
      await executeSql(pg.connectionUri, await generateCanonicalSchemaSql(await loadShop(tenancy)));
      await executeSql(pg.connectionUri, SEED);
      await proveOn("postgres", {
        dbModule: `
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { pgPoolCloser } from ${JSON.stringify(PG_POOL_CLOSE_URL)};
const pool = new pg.Pool({ connectionString: ${JSON.stringify(pg.connectionUri)}, idleTimeoutMillis: 100 });
export const db = drizzle(pool);
export const close = pgPoolCloser(pool);
`,
        rows: async (db, q) => (await db.execute(q)).rows,
      }, tenancy);
    });
  }
});

// `meta migrate` writes no MySQL, so the tables are written here, as a MySQL adopter writes them.
const MYSQL_DDL = `
CREATE TABLE organisations (id CHAR(36) PRIMARY KEY, name VARCHAR(80));
CREATE TABLE orders (id CHAR(36) PRIMARY KEY, organisation_id CHAR(36) NOT NULL, title VARCHAR(80) NOT NULL, note VARCHAR(80), pin VARCHAR(80), token_hash VARCHAR(80), payment JSON, updated_at DATETIME(3), status VARCHAR(20) DEFAULT 'open', FOREIGN KEY (organisation_id) REFERENCES organisations (id));
CREATE TABLE audit_entry (id CHAR(36) PRIMARY KEY, occurred_at DATETIME(3) NOT NULL, actor_kind VARCHAR(40) NOT NULL, actor_id VARCHAR(200), organisation_id CHAR(36) NOT NULL, object_name VARCHAR(200), record_key VARCHAR(200), action VARCHAR(20) NOT NULL, operation VARCHAR(200), values_before JSON, values_after JSON, reason VARCHAR(2000));
CREATE VIEW audit_record AS SELECT * FROM audit_entry;
`;

describe("the audit rows on MySQL", () => {
  let server: MysqlContainerHandle;
  beforeAll(async () => {
    server = await startMysql();
  }, 240_000);
  afterAll(() => server?.stop());

  test("one row a write, in its transaction", async () => {
    const connection = await mysql.createConnection({ uri: server.url, multipleStatements: true });
    await connection.query(MYSQL_DDL + SEED);
    await connection.end();
    await proveOn("mysql", {
      dbModule: `
import { drizzle } from "drizzle-orm/mysql2";
import mysql from "mysql2/promise";
const pool = mysql.createPool({ uri: ${JSON.stringify(server.url)} });
export const db = drizzle(pool);
export const close = () => pool.end();
`,
      rows: async (db, q) => (await db.execute(q))[0],
    });
  });
});

const PROFILES: ReadonlyArray<readonly [string, ts.CompilerOptions]> = [
  ["defaults", { strict: true, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, skipLibCheck: true }],
  ["tsc --init", {
    module: ts.ModuleKind.NodeNext, moduleResolution: ts.ModuleResolutionKind.NodeNext, target: ts.ScriptTarget.ESNext, types: [],
    noUncheckedIndexedAccess: true, exactOptionalPropertyTypes: true, strict: true, verbatimModuleSyntax: true, isolatedModules: true,
    noUncheckedSideEffectImports: true, moduleDetection: ts.ModuleDetectionKind.Force, skipLibCheck: true,
  }],
];

// What an application writes.
const wiring = (tenancy: boolean): string => `
import { auditShopEvents } from "./acme/shop/audit/events.js";
import { createShopService, type ServiceDeps } from "./acme/shop/service/index.js";
interface Actor { readonly id: string; readonly org: string }
export const wire = (deps: Omit<ServiceDeps<Actor>, "events">) =>
  createShopService<Actor>({
    ...deps,
    events: auditShopEvents<Actor>(
      { actor: (a) => ({ kind: "user", id: a?.id }), reason: async (event) => event.kind${tenancy ? "" : ", organisation: (event) => event.actor?.org"} },
      { onWrite: async () => {} },
    ),
  });
`;

describe("the generated hook compiles", () => {
  const CASES: ReadonlyArray<readonly [Dialect, OutputLayout, boolean, "date" | undefined]> = [
    ["postgres", "package", true, undefined], ["postgres", "flat", false, undefined], ["postgres", "flat", true, "date"],
    ["sqlite", "package", false, undefined], ["sqlite", "flat", true, undefined],
    ["mysql", "package", true, undefined], ["mysql", "flat", false, undefined],
  ];
  for (const [dialect, layout, tenancy, mode] of CASES) {
    for (const [profile, options] of PROFILES) {
      test(`${dialect} / ${layout}${tenancy ? " / tenancy" : ""}${mode ? ` / ${mode}` : ""} [${profile}]`, async () => {
        const dir = await generate(await loadShop(tenancy), dialect, layout, "js", mode);
        try {
          writeFileSync(join(dir, "wiring.ts"), wiring(tenancy));
          writeFileSync(join(dir, "package.json"), JSON.stringify({ type: "module" }));
          const program = ts.createProgram([join(dir, "wiring.ts")], { ...options, noEmit: true });
          const diagnostics = ts.getPreEmitDiagnostics(program).map((d) =>
            `${d.file?.fileName.replace(dir, "") ?? ""}:${d.file && d.start !== undefined ? d.file.getLineAndCharacterOfPosition(d.start).line + 1 : ""} ${ts.flattenDiagnosticMessageText(d.messageText, "\n")}`);
          expect(diagnostics).toEqual([]);
        } finally {
          rmSync(dir, { recursive: true, force: true });
        }
      });
    }
  }
});
