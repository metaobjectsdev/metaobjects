// The generated `iam` policy (`iam-policy`) against real databases: the project's own generated
// tests (`security/policy.test.ts`) run green on SQLite, Postgres and MySQL and red when the policy
// is broken; seeding works on Cloudflare D1, which limits a statement; the generated service asks the policy, in its own transaction; and every file compiles
// on each dialect, layout and compiler profile.

import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { proveCase } from "@metaobjectsdev/conformance/proof";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import mysql from "mysql2/promise";
import { drizzle as drizzleD1 } from "drizzle-orm/d1";
import pgDriver from "pg";
import ts from "typescript";
import { defineConfig, runGen, type OutputLayout } from "@metaobjectsdev/codegen-ts";
import { contractTypes, entityFile, iamPolicyFile, routesFile, securityTests, serviceFile } from "@metaobjectsdev/codegen-ts/generators";
import { InMemoryStringSource, MetaDataLoader, type MetaObject, type MetaRoot } from "@metaobjectsdev/metadata";
import { librarySources } from "@metaobjectsdev/metadata/library";
import { getTimerSnapshot, parseTimerQuestion, queryTimers } from "@metaobjectsdev/runtime-ts";
import { generateCanonicalSchemaSql } from "../src/canonical-schema.ts";
import { execScript, startLocalD1 } from "../src/query-scenario-d1.ts";
import { startMysql, type MysqlContainerHandle } from "../src/mysql-container.ts";
import { pgPoolCloser } from "../src/pg-pool-close.ts";
import { startPostgres, type RunningPg } from "../src/postgres-container.ts";
import { executeSql } from "../src/postgres-sql.ts";

setDefaultTimeout(120_000);

const GEN_TMP = join(dirname(fileURLToPath(import.meta.url)), "..", ".gen-tmp");
mkdirSync(GEN_TMP, { recursive: true });

const IAM = "metaobjects::iam";
const SHOP = [
  {
    "object.entity": {
      name: "Order",
      children: [
        { "source.rdb": { "@table": "orders" } },
        { "field.uuid": { name: "id" } },
        { "identity.primary": { name: "pk", "@fields": "id", "@generation": "uuid" } },
        { "field.uuid": { name: "organisationId", "@required": true } },
        { "identity.reference": { name: "organisation", "@fields": "organisationId", "@references": `${IAM}::Group` } },
        { "field.string": { name: "title", "@required": true, "@maxLength": 80 } },
        {
          "field.enum": {
            name: "status", "@values": ["open", "paid"], "@default": "open",
            children: [{ "transition.action": { name: "pay", "@from": ["open"], "@to": "paid", "@permission": "orders.pay" } }],
          },
        },
      ],
    },
  },
];

/** The shop over the `iam` library; `tenancy` makes an iam organisation the tenant, `more` adds packages. */
async function loadShop(tenancy = false, more: ReadonlyArray<{ package: string; children: unknown[] }> = []): Promise<MetaRoot> {
  const { root, errors } = await new MetaDataLoader({ strict: true }).load([
    ...librarySources(["iam/db"]),
    new InMemoryStringSource(JSON.stringify({ "metadata.root": { package: "acme::shop", children: SHOP } })),
    ...more.map((body) => new InMemoryStringSource(JSON.stringify({ "metadata.root": body }))),
  ]);
  expect(errors.map((e) => e.message)).toEqual([]);
  root.apiGuard = "required";
  if (tenancy) {
    root.tenancy = { tenant: `${IAM}::Group`, shared: [], sharedDefaults: [], ownedBy: { [`${IAM}::Group`]: "organisationId" } };
  }
  return root;
}

const inShop = (e: MetaObject): boolean => e.name === "Order";

async function generate(root: MetaRoot, dialect: "postgres" | "sqlite" | "mysql", outputLayout: OutputLayout = "flat", extStyle: "none" | "js" = "none"): Promise<string> {
  const dir = mkdtempSync(join(GEN_TMP, "iam-policy-"));
  const run = await runGen({
    config: defineConfig({
      outDir: dir, extStyle, outputLayout, dialect, dbImport: "./db", apiPrefix: "/api",
      generators: [
        entityFile(), contractTypes(), serviceFile({ filter: inShop }), iamPolicyFile(),
        // The flat routes take no tenant and their policy no row, so the service alone serves those.
        ...(root.tenancy === undefined && root.apiRowCheck === undefined ? [routesFile({ registerAll: true })] : []),
        // The library's junctions carry no tenant, so a project with `tenancy` leaves them out of its API.
        securityTests({ framework: "bun", ...(root.tenancy !== undefined && { filter: inShop }) }),
      ],
    }),
    metadata: root,
    projectRoot: dir,
  });
  expect(run.warnings).toEqual([]);
  return dir;
}

const POLICY_HARNESS = `
import { db } from "../db";
export const harness = {} as never;
export const policyHarness = { db: () => db };
`;

function writeDb(dir: string, text: string): void {
  writeFileSync(join(dir, "db.ts"), text, "utf8");
  writeFileSync(join(dir, "security", "security.harness.ts"), POLICY_HARNESS, "utf8");
}

const pgDb = (uri: string): string => `
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
export const pool = new pg.Pool({ connectionString: ${JSON.stringify(uri)}, idleTimeoutMillis: 100 });
export const db = drizzle(pool);
`;

const sqliteDb = (ddl: string): string => `
import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";
const sqlite = new Database(":memory:");
sqlite.exec("PRAGMA foreign_keys = ON;" + ${JSON.stringify(ddl)});
export const db = drizzle(sqlite);
`;

function runPolicyTests(dir: string): { exitCode: number; output: string } {
  const proc = Bun.spawnSync(["bun", "test", join(dir, "security", "policy.test.ts")], { cwd: dir, stdout: "pipe", stderr: "pipe", env: process.env });
  return { exitCode: proc.exitCode, output: `${proc.stdout.toString()}\n${proc.stderr.toString()}` };
}

describe("the generated policy tests on SQLite", () => {
  test("green on the generated policy, and red on each broken one", async () => {
    const root = await loadShop();
    const dir = await generate(root, "sqlite");
    try {
      writeDb(dir, sqliteDb(await generateCanonicalSchemaSql(root, { dialect: "sqlite" })));
      const green = runPolicyTests(dir);
      expect(green.exitCode, green.output).toBe(0);

      const path = join(dir, "security", "policy.ts");
      const policy = readFileSync(path, "utf8");
      // One rule taken out each time; the test that covers it has to fail.
      const broken: ReadonlyArray<readonly [string, string, string]> = [
        ["eq(groupMembers.status, \"active\"),\n", "", "a membership that is missing or not active grants nothing"],
        ["eq(users.status, \"active\"),\n", "", "a user who is not active is refused"],
        ["or(isNull(roles.organisationId), eq(roles.organisationId, organisationId)),\n", "", "another organisation's role never counts"],
        ["eq(groups.organisationId, organisationId),\n", "", "a role granted in another organisation grants nothing here"],
        ["or(isNull(roles.groupTypeId), eq(roles.groupTypeId, groups.groupTypeId)),\n", "", "a role limited to one kind of group"],
        ["isNull(roles.organisationId),\n", "", "a built-in role granted outside any group counts everywhere"],
        ["or(isNull(whole.status), eq(whole.status, \"active\")),\n", "", "an ended membership of the organisation"],
        ["or(isNull(roles.organisationId), eq(roles.organisationId, organisationId)),\n", "isNull(roles.organisationId),\n", "an organisation's own role counts the same"],
        // What the form made for one request keeps, and what it must not.
        ["const known = kept.get(key);", "const known = undefined as Promise<Held> | undefined;", "a request reads what a person holds once"],
        ["  kept.set(key, reading);\n  reading.catch(() => kept.delete(key));", "  void reading.then(() => kept.set(key, reading), () => undefined);", "a request reads what a person holds once"],
        ["reading.catch(() => kept.delete(key));", "", "a read that fails fails every question waiting for it"],
        ["const from = db === deps.db ? kept : undefined;", "const from = kept;", "a question asked with a transaction reads through it"],
        ["once(kept.everywhere, userId,", "once(kept.everywhere, \"\",", "in one request, another person and another organisation"],
        ["once(people, userId,", "once(people, \"\",", "in one request, another person and another organisation"],
        ["kept.inOrganisation.get(organisationId)", "[...kept.inOrganisation.values()][0]", "in one request, another person and another organisation"],
        [
          "  return {\n    ...policyOver(deps, undefined),\n    forRequest: () => policyOver(deps, { everywhere: new Map(), inOrganisation: new Map() }),",
          "  const kept: Kept = { everywhere: new Map(), inOrganisation: new Map() };\n  return {\n    ...policyOver(deps, undefined),\n    forRequest: () => policyOver(deps, kept),",
          "a role taken away stops counting on the next request",
        ],
      ];
      for (const [rule, without, name] of broken) {
        expect(policy).toContain(rule);
        writeFileSync(path, policy.replaceAll(rule, without), "utf8");
        const red = runPolicyTests(dir);
        expect(red.exitCode, `without ${rule}`).not.toBe(0);
        expect(red.output).toMatch(new RegExp(`\\(fail\\).*${name}`));
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    proveCase("own/iam-policy");
  });

  test("one request reads the iam tables twice, whether it asks 1, 5 or 21 questions, on its own or through the generated service", async () => {
    const root = await loadShop();
    const dir = await generate(root, "sqlite", "package");
    try {
      writeDb(dir, `
import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";
const sqlite = new Database(":memory:");
sqlite.exec(${JSON.stringify(await generateCanonicalSchemaSql(root, { dialect: "sqlite" }))});
export const statements: string[] = [];
export const db = drizzle(sqlite, { logger: { logQuery: (text: string) => { statements.push(text); } } });
`);
      const load = async (path: string): Promise<any> => import(pathToFileURL(join(dir, path)).href);
      const { db, statements } = await load("db.ts");
      const { iamPolicy, seedPermissions } = await load("security/policy.ts");
      const { Permissions } = await load("security/permissions.ts");
      const { createShopService } = await load("acme/shop/service/index.ts");
      await seedPermissions(db);
      const id = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
      const [type, org, person, clerk] = [1, 2, 3, 4].map(id);
      const at = "'2026-01-01T00:00:00.000Z'";
      for (const statement of [
        `INSERT INTO iam_group_type (id, key, name, created_at, updated_at) VALUES ('${type}', 'org', 'Organisation', ${at}, ${at})`,
        `INSERT INTO iam_group (id, group_type_id, organisation_id, key, name, created_at, updated_at) VALUES ('${org}', '${type}', '${org}', 'acme', 'Acme', ${at}, ${at})`,
        `INSERT INTO iam_user (id, username, email, display_name, created_at, updated_at) VALUES ('${person}', 'p', 'p@example.test', 'P', ${at}, ${at})`,
        `INSERT INTO iam_group_member (user_id, group_id, joined_at) VALUES ('${person}', '${org}', ${at})`,
        `INSERT INTO iam_role (id, key, name, created_at, updated_at) VALUES ('${clerk}', 'clerk', 'Clerk', ${at}, ${at})`,
        `INSERT INTO iam_role_permission (role_id, permission_id) SELECT '${clerk}', id FROM iam_permission`,
        `INSERT INTO iam_group_member_role (user_id, group_id, role_id, granted_at) VALUES ('${person}', '${org}', '${clerk}', ${at})`,
      ]) db.run(statement);

      const policy = iamPolicy({ db, userOf: (a: string) => a, organisationOf: () => org });
      const trips = async (work: () => Promise<unknown>): Promise<number> => {
        statements.length = 0;
        await work();
        return statements.filter((s: string) => s.includes("iam_")).length;
      };
      expect(Permissions.length).toBeGreaterThanOrEqual(21);
      for (const n of [1, 5, 21]) {
        const ask = (form: { allows(p: string, a: string): Promise<boolean> }) => async (): Promise<void> => {
          for (const p of Permissions.slice(0, n)) expect(await form.allows(p, person!)).toBe(true);
        };
        expect(await trips(ask(policy)), `${n} asked one by one`).toBe(2 * n);
        expect(await trips(ask(policy.forRequest())), `${n} asked in one request`).toBe(2);
        // The service passes its own connection as `tx`, which is no transaction.
        const service = createShopService({ db, policy: policy.forRequest() });
        expect(await trips(async () => {
          for (let i = 0; i < n; i++) expect((await service.listOrders({}, { actor: person })).ok).toBe(true);
        }), `${n} service calls in one request`).toBe(2);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("with timers.generate: true, allows() records a row under metaobjects::iam::Permission / allows and counts refusals as calls, not failures", async () => {
    const root = await loadShop();
    root.timers = { generate: true };
    const dir = await generate(root, "sqlite");
    try {
      writeDb(dir, sqliteDb(await generateCanonicalSchemaSql(root, { dialect: "sqlite" })));
      const dbMod = (await import(pathToFileURL(join(dir, "db.ts")).href)) as { db: unknown };
      const policyMod = (await import(pathToFileURL(join(dir, "security", "policy.ts")).href)) as {
        iamPolicy: (deps: {
          db: unknown;
          userOf: (a: { userId: string; organisationId?: string }) => string;
          organisationOf: (a: { userId: string; organisationId?: string }) => string | undefined;
        }) => { allows: (p: string, a: { userId: string; organisationId?: string } | undefined, r?: unknown, i?: unknown, tx?: unknown) => Promise<boolean> };
        seedPermissions: (db: unknown) => Promise<string[]>;
      };
      await policyMod.seedPermissions(dbMod.db);

      const before = getTimerSnapshot().find((r) => r.name === "metaobjects::iam::Permission" && r.kind === "allows");
      const baseCalls = before?.calls ?? 0;
      const baseFailed = before?.failed ?? 0;

      const policy = policyMod.iamPolicy({
        db: dbMod.db,
        userOf: (a) => a.userId,
        organisationOf: (a) => a.organisationId,
      });

      // Refused permission checks (no actor, unknown user) must be recorded as calls, NOT failures.
      expect(await policy.allows("orders.pay", undefined)).toBe(false);
      expect(await policy.allows("orders.pay", { userId: "00000000-0000-0000-0000-000000000001", organisationId: "00000000-0000-0000-0000-000000000002" })).toBe(false);

      // A failing DB read must be recorded as a failure and rethrown.
      const broken = { select: () => { throw new Error("read failed"); } };
      await expect(policy.allows("orders.pay", { userId: "u1", organisationId: "o1" }, undefined, undefined, broken)).rejects.toThrow("read failed");

      const parsed = parseTimerQuestion({});
      expect(parsed.ok).toBe(true);
      if (parsed.ok) {
        const listed = queryTimers(parsed.question);
        const row = listed.rows.find((r) => r.name === "metaobjects::iam::Permission" && r.kind === "allows");
        expect(row).toBeDefined();
        expect(row!.calls - baseCalls).toBe(3);
        expect(row!.failed - baseFailed).toBe(1);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// ADR-0073: with `api.rowCheck` on, the application's own `allowsRow` narrows what a role gives.
describe("the generated policy with the row check on, on SQLite", () => {
  test("its tests are green, and red when the limit is not asked or replaces the roles", async () => {
    const root = await loadShop();
    root.apiRowCheck = "on";
    const dir = await generate(root, "sqlite");
    try {
      writeDb(dir, sqliteDb(await generateCanonicalSchemaSql(root, { dialect: "sqlite" })));
      const green = runPolicyTests(dir);
      expect(green.exitCode, green.output).toBe(0);

      const path = join(dir, "security", "policy.ts");
      const policy = readFileSync(path, "utf8");
      const broken: ReadonlyArray<readonly [string, string]> = [
        ["return (await deps.allowsRow({ permission, actor, row, input, db })) === true;", "return true;"],
        ["if (!(await holdsInOrganisation(db, from, userId, organisationId, permission))) return false;", ""],
      ];
      for (const [rule, instead] of broken) {
        expect(policy).toContain(rule);
        writeFileSync(path, policy.replace(rule, instead), "utf8");
        const red = runPolicyTests(dir);
        expect(red.exitCode, `without ${rule}`).not.toBe(0);
        expect(red.output).toMatch(/\(fail\).*the application's row limit narrows what a role allows, and never widens it/);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("the generated service refuses one order and allows another to the same person", async () => {
    const root = await loadShop();
    root.apiRowCheck = "on";
    const dir = await generate(root, "sqlite", "package");
    try {
      writeDb(dir, sqliteDb(await generateCanonicalSchemaSql(root, { dialect: "sqlite" })));
      const load = async (path: string): Promise<any> => import(pathToFileURL(join(dir, path)).href);
      const { db } = await load("db.ts");
      const { iamPolicy, seedPermissions } = await load("security/policy.ts");
      const { createShopService } = await load("acme/shop/service/index.ts");
      await seedPermissions(db);
      const id = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
      const [type, org, person, clerk, own, other] = [1, 2, 3, 4, 5, 6].map(id);
      const at = "'2026-01-01T00:00:00.000Z'";
      for (const statement of [
        `INSERT INTO iam_group_type (id, key, name, created_at, updated_at) VALUES ('${type}', 'org', 'Organisation', ${at}, ${at})`,
        `INSERT INTO iam_group (id, group_type_id, organisation_id, key, name, created_at, updated_at) VALUES ('${org}', '${type}', '${org}', 'acme', 'Acme', ${at}, ${at})`,
        `INSERT INTO iam_user (id, username, email, display_name, created_at, updated_at) VALUES ('${person}', 'p', 'p@example.test', 'P', ${at}, ${at})`,
        `INSERT INTO iam_group_member (user_id, group_id, joined_at) VALUES ('${person}', '${org}', ${at})`,
        `INSERT INTO iam_role (id, key, name, created_at, updated_at) VALUES ('${clerk}', 'clerk', 'Clerk', ${at}, ${at})`,
        `INSERT INTO iam_role_permission (role_id, permission_id) SELECT '${clerk}', id FROM iam_permission WHERE key LIKE 'acme::shop.Order.%' OR key = 'orders.pay'`,
        `INSERT INTO iam_group_member_role (user_id, group_id, role_id, granted_at) VALUES ('${person}', '${org}', '${clerk}', ${at})`,
        `INSERT INTO orders (id, organisation_id, title, status) VALUES ('${own}', '${org}', 'Mine', 'open'), ('${other}', '${org}', 'Theirs', 'open')`,
      ]) db.run(statement);

      const deps = { db, userOf: (a: string) => a, organisationOf: () => org };
      const status = async (call: Promise<{ ok: true } | { ok: false; status: number }>): Promise<unknown> => call.then((r) => (r.ok ? "ok" : r.status));
      const answers = async (policy: unknown, key: string): Promise<unknown[]> => {
        const service = createShopService({ db, policy });
        const by = { actor: person };
        return [
          await status(service.getOrder(key, by)),
          await status(service.updateOrder(key, { title: "New" }, by)),
          await status(service.payOrder(key, by)),
          await status(service.deleteOrder(key, by)),
        ];
      };
      const limited = iamPolicy({ ...deps, allowsRow: (q: { row: { id: string } }) => q.row.id === own });
      expect(await answers(limited, other!)).toEqual([403, 403, 403, 403]);
      expect(await answers(limited, own!)).toEqual(["ok", "ok", "ok", "ok"]);
      // Without a limit the roles alone decide, as before.
      expect(await answers(iamPolicy(deps), other!)).toEqual(["ok", "ok", "ok", "ok"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// D1 refuses a statement with more than 100 bound values; the local runtime holds to it.
describe("seeding the permissions on Cloudflare D1", () => {
  test("adds more than 100 rows to a table with the project's own columns, and only the missing ones again", async () => {
    const root = await loadShop(false, [
      {
        package: IAM,
        children: [{
          "object.entity": {
            name: "Permission", overlay: true,
            children: Array.from({ length: 8 }, (_, i) => ({ "field.string": { name: `note${i}`, "@maxLength": 20, "@default": "none" } })),
          },
        }],
      },
      {
        package: "acme::stock",
        children: Array.from({ length: 20 }, (_, i) => ({
          "object.entity": {
            name: `Item${i}`,
            children: [
              { "source.rdb": { "@table": `items_${i}` } },
              { "field.uuid": { name: "id" } },
              { "identity.primary": { name: "pk", "@fields": "id", "@generation": "uuid" } },
            ],
          },
        })),
      },
    ]);
    const dir = await generate(root, "sqlite");
    const local = await startLocalD1();
    try {
      await execScript(local.d1, await generateCanonicalSchemaSql(root, { dialect: "d1" }));
      const db = drizzleD1(local.d1 as unknown as Parameters<typeof drizzleD1>[0]);
      const load = async (path: string): Promise<any> => import(pathToFileURL(join(dir, "security", path)).href);
      const { missingPermissions, seedPermissions } = await load("policy.ts");
      const { Permissions } = await load("permissions.ts");
      expect(Permissions.length).toBeGreaterThan(100);

      expect(await seedPermissions(db)).toEqual([...Permissions]);
      expect(await missingPermissions(db)).toEqual([]);
      expect(await seedPermissions(db)).toEqual([]);
      await local.d1.exec("DELETE FROM iam_permission WHERE key = 'orders.pay'");
      expect(await seedPermissions(db)).toEqual(["orders.pay"]);
    } finally {
      await local.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("the generated policy on Postgres", () => {
  let pg: RunningPg;
  beforeAll(async () => {
    pg = await startPostgres();
  }, 120_000);
  afterAll(async () => {
    await pg?.stop();
  }, 60_000);

  const fresh = async (root: MetaRoot): Promise<void> => {
    await executeSql(pg.connectionUri, "DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    await executeSql(pg.connectionUri, await generateCanonicalSchemaSql(root));
  };

  for (const layout of ["flat", "package"] as const) {
    test(`the generated policy tests are green [${layout}]`, async () => {
      const root = await loadShop();
      await fresh(root);
      const dir = await generate(root, "postgres", layout);
      try {
        writeDb(dir, pgDb(pg.connectionUri));
        const green = runPolicyTests(dir);
        expect(green.exitCode, green.output).toBe(0);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  }

  test("the generated service asks it, for the tenant the actor works in, and in its own transaction", async () => {
    const root = await loadShop(true);
    await fresh(root);
    const dir = await generate(root, "postgres", "package");
    const client = new pgDriver.Client({ connectionString: pg.connectionUri });
    await client.connect();
    let closePool: (() => Promise<void>) | undefined;
    try {
      writeDb(dir, pgDb(pg.connectionUri));
      const load = async (path: string): Promise<any> => import(pathToFileURL(join(dir, path)).href);
      const { db, pool } = await load("db.ts");
      closePool = pgPoolCloser(pool);
      const { iamPolicy, seedPermissions } = await load("security/policy.ts");
      const { Permissions } = await load("security/permissions.ts");
      const { createShopService } = await load("acme/shop/service/index.ts");
      expect(Permissions).toContain("orders.pay");
      expect(Permissions).toContain("acme::shop.Order.create");
      expect(await seedPermissions(db)).toEqual([...Permissions]);

      const id = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
      const [type, acme, beta, person, clerk] = [id(1), id(2), id(3), id(4), id(5)];
      await client.query(`
        INSERT INTO iam_group_type (id, key, name) VALUES ('${type}', 'org', 'Organisation');
        INSERT INTO iam_group (id, group_type_id, organisation_id, key, name) VALUES ('${acme}', '${type}', '${acme}', 'acme', 'Acme'), ('${beta}', '${type}', '${beta}', 'beta', 'Beta');
        INSERT INTO iam_user (id, username, email, display_name) VALUES ('${person}', 'p', 'p@example.test', 'P');
        INSERT INTO iam_group_member (user_id, group_id) VALUES ('${person}', '${acme}'), ('${person}', '${beta}');
        INSERT INTO iam_role (id, organisation_id, key, name) VALUES ('${clerk}', '${acme}', 'clerk', 'Clerk');
        INSERT INTO iam_role_permission (role_id, permission_id) SELECT '${clerk}', id FROM iam_permission WHERE key IN ('acme::shop.Order.create', 'orders.pay');
        INSERT INTO iam_group_member_role (user_id, group_id, role_id) VALUES ('${person}', '${acme}', '${clerk}');
      `);
      interface Actor { readonly user: string; readonly org: string }
      const organisationOf = (a: Actor) => a.org;
      const policy = iamPolicy({ db, userOf: (a: Actor) => a.user, organisationOf });
      const service = createShopService({ db, policy, tenantOf: organisationOf });
      const status = async (call: Promise<{ ok: true } | { ok: false; status: number }>): Promise<unknown> => call.then((r) => (r.ok ? "ok" : r.status));
      const inAcme = { actor: { user: person, org: acme } };

      const { value: order } = await service.createOrder({ title: "One" }, inAcme);
      expect(order.organisationId).toBe(acme);
      expect(await status(service.payOrder(order.id, inAcme))).toBe("ok");
      // Held in Acme only, a permission the role lacks, and nobody at all.
      expect(await status(service.createOrder({ title: "Two" }, { actor: { user: person, org: beta } }))).toBe(403);
      expect(await status(service.deleteOrder(order.id, inAcme))).toBe(403);
      expect(await status(service.createOrder({ title: "Three" }))).toBe(401);

      // The caller's transaction: a grant it took away, not yet committed, already refuses there,
      // also in the form made for one request, which goes on with what it read outside.
      const request = policy.forRequest();
      expect(await request.allows("orders.pay", inAcme.actor)).toBe(true);
      await db.transaction(async (tx: any) => {
        await tx.execute('DELETE FROM iam_group_member_role');
        expect(await request.allows("orders.pay", inAcme.actor, undefined, undefined, tx)).toBe(false);
        expect(await request.allows("orders.pay", inAcme.actor)).toBe(true);
        expect(await policy.allows("orders.pay", inAcme.actor, undefined, undefined, tx)).toBe(false);
        expect(await policy.allows("orders.pay", inAcme.actor)).toBe(true);
      });
      expect(await policy.allows("orders.pay", inAcme.actor)).toBe(false);
    } finally {
      await closePool?.();
      await client.end();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// `meta migrate` writes no MySQL, so the tables are written here, as a MySQL adopter writes them.
const MYSQL_DDL = `
CREATE TABLE iam_user (id CHAR(36) PRIMARY KEY, email_verified_at DATETIME(3), last_seen_at DATETIME(3), created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3), updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3), username VARCHAR(64) NOT NULL UNIQUE, email VARCHAR(254) NOT NULL UNIQUE, display_name VARCHAR(120), status VARCHAR(20) NOT NULL DEFAULT 'active');
CREATE TABLE iam_group_type (description VARCHAR(500), id CHAR(36) PRIMARY KEY, created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3), updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3), \`key\` VARCHAR(64) NOT NULL UNIQUE, name VARCHAR(200) NOT NULL);
CREATE TABLE iam_group (id CHAR(36) PRIMARY KEY, created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3), updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3), group_type_id CHAR(36) NOT NULL, organisation_id CHAR(36) NOT NULL, parent_id CHAR(36), \`key\` VARCHAR(64) NOT NULL, description VARCHAR(500), name VARCHAR(200) NOT NULL);
CREATE TABLE iam_role (description VARCHAR(500), id CHAR(36) PRIMARY KEY, created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3), updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3), organisation_id CHAR(36), \`key\` VARCHAR(64) NOT NULL, name VARCHAR(200) NOT NULL, group_type_id CHAR(36));
CREATE TABLE iam_permission (id CHAR(36) PRIMARY KEY, created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3), updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3), \`key\` VARCHAR(128) NOT NULL UNIQUE, description VARCHAR(500));
CREATE TABLE iam_group_member (user_id CHAR(36) NOT NULL, group_id CHAR(36) NOT NULL, status VARCHAR(20) NOT NULL DEFAULT 'active', source VARCHAR(20), joined_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3), PRIMARY KEY (user_id, group_id));
CREATE TABLE iam_role_permission (role_id CHAR(36) NOT NULL, permission_id CHAR(36) NOT NULL, PRIMARY KEY (role_id, permission_id));
CREATE TABLE iam_user_role (user_id CHAR(36) NOT NULL, role_id CHAR(36) NOT NULL, granted_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3), PRIMARY KEY (user_id, role_id));
CREATE TABLE iam_group_member_role (user_id CHAR(36) NOT NULL, group_id CHAR(36) NOT NULL, role_id CHAR(36) NOT NULL, granted_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3), PRIMARY KEY (user_id, group_id, role_id));
`;

describe("the generated policy tests on MySQL", () => {
  let server: MysqlContainerHandle;
  beforeAll(async () => {
    server = await startMysql();
  }, 240_000);
  afterAll(() => server?.stop());

  test("green on the generated policy", async () => {
    const connection = await mysql.createConnection({ uri: server.url, multipleStatements: true });
    await connection.query(MYSQL_DDL);
    await connection.end();
    const dir = await generate(await loadShop(), "mysql");
    try {
      writeDb(dir, `
import { drizzle } from "drizzle-orm/mysql2";
import mysql from "mysql2/promise";
export const db = drizzle(mysql.createPool({ uri: ${JSON.stringify(server.url)}, idleTimeout: 100, maxIdle: 0 }));
`);
      const green = runPolicyTests(dir);
      expect(green.exitCode, green.output).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

/** Declares `bun:test`, which the generated tests import. */
const BUN_TYPES = fileURLToPath(import.meta.resolve("bun-types/index.d.ts"));
const PROFILES: ReadonlyArray<readonly [string, ts.CompilerOptions]> = [
  ["defaults", { strict: true, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, skipLibCheck: true }],
  ["tsc --init", {
    module: ts.ModuleKind.NodeNext, moduleResolution: ts.ModuleResolutionKind.NodeNext, target: ts.ScriptTarget.ESNext, types: [],
    noUncheckedIndexedAccess: true, exactOptionalPropertyTypes: true, strict: true, verbatimModuleSyntax: true, isolatedModules: true,
    noUncheckedSideEffectImports: true, moduleDetection: ts.ModuleDetectionKind.Force, skipLibCheck: true,
  }],
];

// What an application writes: one policy for the service's `deps` and for the flat routes' option.
const wiring = (layout: OutputLayout): string => `
import type { RoutePolicy } from "@metaobjectsdev/runtime-ts/drizzle-fastify";
import type { ServiceDeps } from "./acme/shop/service/index.js";
import type { Permission } from "./security/permissions.js";
import { iamPolicy, type IamPolicyDeps } from "./security/policy.js";
interface Actor { readonly userId: string; readonly organisationId: string }
export const wire = (db: IamPolicyDeps<Actor>["db"]) => {
  const policy = iamPolicy<Actor>({ db, userOf: (a) => a.userId, organisationOf: (a) => a.organisationId });
  const service: ServiceDeps<Actor>["policy"] = policy;
  const routes: RoutePolicy<Permission, Actor> = policy;
  // One line where a request begins: the same policy, reading once for that request.
  const inRequest: ServiceDeps<Actor>["policy"] & RoutePolicy<Permission, Actor> = policy.forRequest();
  return { service, routes, inRequest, layout: ${JSON.stringify(layout)} };
};
`;

describe("the generated policy compiles", () => {
  test("with the row check on, and the application's limit wired", async () => {
    const root = await loadShop();
    root.apiRowCheck = "on";
    const dir = await generate(root, "postgres", "flat", "js");
    try {
      writeFileSync(join(dir, "wiring.ts"), `
import type { ServiceDeps } from "./acme/shop/service/index.js";
import { iamPolicy, type IamPolicyDeps } from "./security/policy.js";
interface Actor { readonly userId: string; readonly organisationId: string }
export const wire = (db: IamPolicyDeps<Actor>["db"]): ServiceDeps<Actor>["policy"] =>
  iamPolicy<Actor>({
    db, userOf: (a) => a.userId, organisationOf: (a) => a.organisationId,
    allowsRow: async ({ permission, actor, row }) => permission !== "orders.pay" || (row as { organisationId: string }).organisationId === actor.organisationId,
  });
`);
      writeFileSync(join(dir, "package.json"), JSON.stringify({ type: "module" }));
      writeFileSync(join(dir, "security", "security.harness.ts"), [
        'import type { PolicyHarness } from "./policy.test.js";',
        'import type { SecurityHarness } from "./security.test.js";',
        "export declare const harness: SecurityHarness;",
        "export declare const policyHarness: PolicyHarness;",
      ].join("\n"));
      const files = [BUN_TYPES, join(dir, "wiring.ts"), ...readdirSync(join(dir, "security")).map((f) => join(dir, "security", f))];
      for (const [, options] of PROFILES) {
        const program = ts.createProgram(files, { ...options, noEmit: true });
        expect(ts.getPreEmitDiagnostics(program).map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n"))).toEqual([]);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  for (const layout of ["flat", "package"] as const) {
    for (const dialect of ["postgres", "sqlite", "mysql"] as const) {
      for (const [profile, options] of PROFILES) {
        test(`${layout} / ${dialect} [${profile}]`, async () => {
          const dir = await generate(await loadShop(), dialect, layout, "js");
          try {
            writeFileSync(join(dir, "wiring.ts"), wiring(layout));
            writeFileSync(join(dir, "package.json"), JSON.stringify({ type: "module" }));
            writeFileSync(join(dir, "security", "security.harness.ts"), [
              'import type { PolicyHarness } from "./policy.test.js";',
              'import type { SecurityHarness } from "./security.test.js";',
              "export declare const harness: SecurityHarness;",
              "export declare const policyHarness: PolicyHarness;",
            ].join("\n"));
            const files = [BUN_TYPES, join(dir, "wiring.ts"), ...readdirSync(join(dir, "security")).map((f) => join(dir, "security", f))];
            const program = ts.createProgram(files, { ...options, noEmit: true });
            const diagnostics = ts.getPreEmitDiagnostics(program).map((d) =>
              `${d.file?.fileName.replace(dir, "") ?? ""}:${d.file && d.start !== undefined ? d.file.getLineAndCharacterOfPosition(d.start).line + 1 : ""} ${ts.flattenDiagnosticMessageText(d.messageText, "\n")}`);
            expect(diagnostics).toEqual([]);
          } finally {
            rmSync(dir, { recursive: true, force: true });
          }
        });
      }
    }
  }
});
