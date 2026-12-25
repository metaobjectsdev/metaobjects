/**
 * `meta migrate apply-pending` against a real Postgres (env-gated on MIGRATE_TS_PG_URL;
 * throwaway database per test):
 *  - Missing migrations folder refuses (exit 1) and names the folder; existing empty folder stays exit 0.
 *  - Database ahead of code lists unknown migrations without claiming "already up to date",
 *    changes nothing, and exits 0 (and when also behind, applies pending and lists unknown).
 *  - `--dry-run` writes nothing: does not create `_metaobjects_migrations`, works for a read-only
 *    role, and reads the ledger when it already exists.
 */
import { describe, test, expect, afterAll, afterEach, spyOn } from "bun:test";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import { migrateCommand } from "../../src/commands/migrate.js";
import { log } from "../../src/lib/log.js";

const PG_URL = process.env.MIGRATE_TS_PG_URL;
const EXPECT_PG = process.env.MIGRATE_TS_PG_EXPECT === "1";

const dirs: string[] = [];
afterAll(async () => { for (const d of dirs) await rm(d, { recursive: true, force: true }); });

let infos: string[] = [];
let errors: string[] = [];
const infoSpy = spyOn(log, "info").mockImplementation((m: string) => { infos.push(m); });
const errorSpy = spyOn(log, "error").mockImplementation((m: string) => { errors.push(m); });
afterEach(() => { infos = []; errors = []; });
afterAll(() => { infoSpy.mockRestore(); errorSpy.mockRestore(); });

async function withDatabase(fn: (url: string, client: pg.Client) => Promise<void>): Promise<void> {
  const admin = new pg.Client({ connectionString: PG_URL });
  await admin.connect();
  const db = `mt_ap_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
  await admin.query(`CREATE DATABASE ${db}`);
  const url = new URL(PG_URL!);
  url.pathname = `/${db}`;
  const client = new pg.Client({ connectionString: url.toString() });
  await client.connect();
  try {
    await fn(url.toString(), client);
  } finally {
    await client.end();
    await admin.query(`DROP DATABASE IF EXISTS ${db} WITH (FORCE)`);
    await admin.end();
  }
}

async function projectWithMigrations(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "mts-applypending-pg-"));
  dirs.push(root);
  const migDir = join(root, ".metaobjects", "migrations");
  await mkdir(join(migDir, "0001-init"), { recursive: true });
  await writeFile(
    join(migDir, "0001-init", "up.sql"),
    `CREATE TABLE "widgets" ("id" integer primary key, "name" text not null);`,
    "utf8",
  );
  await mkdir(join(migDir, "0002-view"), { recursive: true });
  await writeFile(
    join(migDir, "0002-view", "up.sql"),
    `CREATE VIEW "widget_names" AS SELECT "name" FROM "widgets";`,
    "utf8",
  );
  return root;
}

async function tableExists(client: pg.Client, schema: string, table: string): Promise<boolean> {
  const r = await client.query<{ c: string }>(
    `SELECT count(*)::text AS c
     FROM pg_catalog.pg_class c
     JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = $1 AND c.relname = $2 AND c.relkind IN ('r', 'p')`,
    [schema, table],
  );
  return Number(r.rows[0]?.c ?? 0) > 0;
}

describe("meta migrate apply-pending — postgres (env-gated)", () => {
  if (PG_URL === undefined || PG_URL.length === 0) {
    if (EXPECT_PG) {
      test("MIGRATE_TS_PG_URL is set where MIGRATE_TS_PG_EXPECT=1 says a Postgres is", () => {
        expect(PG_URL).toBeDefined();
      });
    } else {
      test.skip("skipped — MIGRATE_TS_PG_URL not set", () => {});
    }
    return;
  }

  test("missing migrations folder refuses with exit 1, names the folder, and writes nothing", async () => {
    await withDatabase(async (url, client) => {
      const root = await mkdtemp(join(tmpdir(), "mts-ap-pg-missing-"));
      dirs.push(root);
      const expectedDir = join(root, ".metaobjects", "migrations");

      const code = await migrateCommand(["apply-pending", "--db", url, "--dialect", "postgres"], root);
      expect(code).toBe(1);
      expect(errors.join("\n")).toContain(expectedDir);
      expect(infos.join("\n")).not.toContain("already up to date");
      expect(await tableExists(client, "public", "_metaobjects_migrations")).toBe(false);
    });
  });

  test("existing empty migrations folder stays exit 0", async () => {
    await withDatabase(async (url) => {
      const root = await mkdtemp(join(tmpdir(), "mts-ap-pg-empty-"));
      dirs.push(root);
      await mkdir(join(root, ".metaobjects", "migrations"), { recursive: true });

      const code = await migrateCommand(["apply-pending", "--db", url, "--dialect", "postgres"], root);
      expect(code).toBe(0);
      expect(infos.join("\n")).toContain("already up to date");
    });
  });

  test("database ahead lists unknown migrations, changes nothing, and exits 0", async () => {
    await withDatabase(async (url, client) => {
      const root = await projectWithMigrations();
      expect(await migrateCommand(["apply-pending", "--db", url, "--dialect", "postgres"], root)).toBe(0);
      // Simulate older code that lacks 0002-view.
      await rm(join(root, ".metaobjects", "migrations", "0002-view"), { recursive: true, force: true });
      infos = [];
      errors = [];

      const code = await migrateCommand(["apply-pending", "--db", url, "--dialect", "postgres"], root);
      expect(code).toBe(0);
      const out = infos.join("\n");
      expect(out).not.toContain("already up to date");
      expect(out).toContain("0002-view");
      expect(out).toMatch(/two projects.*ledger/i);
      const rows = await client.query<{ name: string }>(
        `SELECT name FROM "public"."_metaobjects_migrations" ORDER BY name`,
      );
      expect(rows.rows.map((r) => r.name)).toEqual(["0001-init", "0002-view"]);
    });
  });

  test("database both behind and ahead applies pending and lists unknown migrations, exits 0", async () => {
    await withDatabase(async (url, client) => {
      const root = await projectWithMigrations();
      expect(await migrateCommand(["apply-pending", "--db", url, "--dialect", "postgres"], root)).toBe(0);
      await rm(join(root, ".metaobjects", "migrations", "0002-view"), { recursive: true, force: true });
      await mkdir(join(root, ".metaobjects", "migrations", "0003-extra"), { recursive: true });
      await writeFile(
        join(root, ".metaobjects", "migrations", "0003-extra", "up.sql"),
        `CREATE TABLE "gadgets" ("id" integer primary key);`,
        "utf8",
      );
      infos = [];
      errors = [];

      const code = await migrateCommand(["apply-pending", "--db", url, "--dialect", "postgres"], root);
      expect(code).toBe(0);
      const out = infos.join("\n");
      expect(out).toContain("0003-extra");
      expect(out).toContain("0002-view");
      expect(out).toMatch(/two projects.*ledger/i);
      expect(await tableExists(client, "public", "gadgets")).toBe(true);
      const rows = await client.query<{ name: string }>(
        `SELECT name FROM "public"."_metaobjects_migrations" ORDER BY name`,
      );
      expect(rows.rows.map((r) => r.name)).toEqual(["0001-init", "0002-view", "0003-extra"]);
    });
  });

  test("--dry-run writes nothing: no ledger table created, and reads an existing ledger", async () => {
    await withDatabase(async (url, client) => {
      const root = await projectWithMigrations();
      const dry1 = await migrateCommand(
        ["apply-pending", "--db", url, "--dialect", "postgres", "--dry-run"],
        root,
      );
      expect(dry1).toBe(0);
      expect(infos.join("\n")).toContain("2 pending: 0001-init, 0002-view");
      expect(await tableExists(client, "public", "widgets")).toBe(false);
      expect(await tableExists(client, "public", "_metaobjects_migrations")).toBe(false);

      // Apply only 0001-init, then dry-run with both 0001-init and 0002-view present.
      await rm(join(root, ".metaobjects", "migrations", "0002-view"), { recursive: true, force: true });
      expect(await migrateCommand(["apply-pending", "--db", url, "--dialect", "postgres"], root)).toBe(0);
      await mkdir(join(root, ".metaobjects", "migrations", "0002-view"), { recursive: true });
      await writeFile(
        join(root, ".metaobjects", "migrations", "0002-view", "up.sql"),
        `CREATE VIEW "widget_names" AS SELECT "name" FROM "widgets";`,
        "utf8",
      );
      infos = [];

      const dry2 = await migrateCommand(
        ["apply-pending", "--db", url, "--dialect", "postgres", "--dry-run"],
        root,
      );
      expect(dry2).toBe(0);
      expect(infos.join("\n")).toContain("1 pending: 0002-view");
      expect(infos.join("\n")).not.toContain("0001-init");
    });
  });

  test("--dry-run succeeds with a read-only Postgres role when no ledger exists", async () => {
    await withDatabase(async (url, client) => {
      const root = await projectWithMigrations();
      const role = `ro_ap_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
      await client.query(`CREATE ROLE "${role}" LOGIN PASSWORD 'ro_pass'`);
      await client.query(`REVOKE CREATE ON SCHEMA public FROM PUBLIC`);
      await client.query(`REVOKE CREATE ON SCHEMA public FROM "${role}"`);
      const roUrl = new URL(url);
      roUrl.username = role;
      roUrl.password = "ro_pass";
      try {
        const code = await migrateCommand(
          ["apply-pending", "--db", roUrl.toString(), "--dialect", "postgres", "--dry-run"],
          root,
        );
        expect(code).toBe(0);
        expect(infos.join("\n")).toContain("2 pending: 0001-init, 0002-view");
        expect(await tableExists(client, "public", "_metaobjects_migrations")).toBe(false);
      } finally {
        await client.query(`DROP ROLE IF EXISTS "${role}"`);
      }
    });
  });

  test("apply-pending prints database name and source on the first line", async () => {
    await withDatabase(async (url) => {
      const root = await projectWithMigrations();
      const dbName = new URL(url).pathname.slice(1);
      const host = new URL(url).host;
      expect(await migrateCommand(["apply-pending", "--db", url, "--dialect", "postgres"], root)).toBe(0);
      expect(infos[0]).toContain(`${dbName} on ${host} (from --db):`);
    });
  });

  test("status on Postgres: behind (read-only, no ledger), up to date, ahead, behind+ahead, tamper, missing dir", async () => {
    await withDatabase(async (url, client) => {
      const root = await projectWithMigrations();
      const dbName = new URL(url).pathname.slice(1);
      const host = new URL(url).host;

      // 1. Fresh DB (no ledger): BEHIND by 2, exit 1, no ledger table created.
      // URL carries a password, so To upgrade prints --db <url> and carries --dialect and --out-dir.
      const migDir = join(root, ".metaobjects", "migrations");
      const behindCode = await migrateCommand(
        ["status", "--db", url, "--dialect", "postgres", "--out-dir", migDir],
        root,
      );
      expect(behindCode).toBe(1);
      const behindOut = infos.join("\n");
      expect(behindOut).toContain(`${dbName} on ${host} (from --db): BEHIND by 2: 0001-init, 0002-view`);
      expect(behindOut).toContain(`To upgrade: meta migrate apply-pending --db <url> --dialect postgres --out-dir ${migDir}`);
      expect(behindOut).not.toContain("***");
      expect(await tableExists(client, "public", "_metaobjects_migrations")).toBe(false);

      // 2. Read-only role on fresh DB with no ledger: succeeds (exit 1 for behind, writes nothing).
      const role = `ro_st_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
      await client.query(`CREATE ROLE "${role}" LOGIN PASSWORD 'ro_pass'`);
      await client.query(`REVOKE CREATE ON SCHEMA public FROM PUBLIC`);
      await client.query(`REVOKE CREATE ON SCHEMA public FROM "${role}"`);
      const roUrl = new URL(url);
      roUrl.username = role;
      roUrl.password = "ro_pass";
      infos = [];
      try {
        expect(await migrateCommand(["status", "--db", roUrl.toString(), "--dialect", "postgres"], root)).toBe(1);
        expect(infos.join("\n")).toContain("BEHIND by 2: 0001-init, 0002-view");
        expect(await tableExists(client, "public", "_metaobjects_migrations")).toBe(false);
      } finally {
        await client.query(`DROP ROLE IF EXISTS "${role}"`);
      }

      // 3. Apply both, then test permission denied on the existing ledger: must exit 2 (not 1).
      expect(await migrateCommand(["apply-pending", "--db", url, "--dialect", "postgres"], root)).toBe(0);
      const noPrivRole = `nopriv_st_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
      await client.query(`CREATE ROLE "${noPrivRole}" LOGIN PASSWORD 'np_pass'`);
      await client.query(`REVOKE ALL ON TABLE "public"."_metaobjects_migrations" FROM PUBLIC, "${noPrivRole}"`);
      const noPrivUrl = new URL(url);
      noPrivUrl.username = noPrivRole;
      noPrivUrl.password = "np_pass";
      errors = [];
      try {
        expect(await migrateCommand(["status", "--db", noPrivUrl.toString(), "--dialect", "postgres"], root)).toBe(2);
        expect(errors.join("\n")).toMatch(/permission denied/i);
      } finally {
        await client.query(`DROP ROLE IF EXISTS "${noPrivRole}"`);
      }

      // 4. Status via DATABASE_URL: up to date (2 migrations), exit 0.
      const savedEnv = process.env.DATABASE_URL;
      process.env.DATABASE_URL = url;
      infos = [];
      try {
        expect(await migrateCommand(["status", "--dialect", "postgres"], root)).toBe(0);
        expect(infos.join("\n")).toBe(`${dbName} on ${host} (from DATABASE_URL): up to date (2 migrations)`);
      } finally {
        if (savedEnv === undefined) delete process.env.DATABASE_URL;
        else process.env.DATABASE_URL = savedEnv;
      }

      // 4. Ahead only: exit 0, lists ahead, JSON exposes "ahead".
      await rm(join(root, ".metaobjects", "migrations", "0002-view"), { recursive: true, force: true });
      infos = [];
      expect(await migrateCommand(["status", "--db", url, "--dialect", "postgres"], root)).toBe(0);
      const aheadOut = infos.join("\n");
      expect(aheadOut).toContain(`${dbName} on ${host} (from --db): up to date for this code (1 migration).`);
      expect(aheadOut).toContain("1 more is applied that this code does not have: 0002-view");
      expect(aheadOut).toContain("Nothing was changed.");

      infos = [];
      expect(await migrateCommand(["status", "--db", url, "--dialect", "postgres"], root, undefined, "json")).toBe(0);
      const aheadJson = JSON.parse(infos.join("\n")) as { state: string; applied: string[]; pending: string[]; ahead: string[] };
      expect(aheadJson.state).toBe("ahead");
      expect(aheadJson.applied).toEqual(["0001-init"]);
      expect(aheadJson.pending).toEqual([]);
      expect(aheadJson.ahead).toEqual(["0002-view"]);

      // 5. Behind and ahead: exit 1, lists both, writes nothing.
      await mkdir(join(root, ".metaobjects", "migrations", "0003-extra"), { recursive: true });
      await writeFile(
        join(root, ".metaobjects", "migrations", "0003-extra", "up.sql"),
        `CREATE TABLE "gadgets" ("id" integer primary key);`,
        "utf8",
      );
      infos = [];
      expect(await migrateCommand(["status", "--db", url, "--dialect", "postgres"], root)).toBe(1);
      const bothOut = infos.join("\n");
      expect(bothOut).toContain(`${dbName} on ${host} (from --db): BEHIND by 1: 0003-extra`);
      expect(bothOut).toContain("1 more is applied that this code does not have: 0002-view");
      expect(await tableExists(client, "public", "gadgets")).toBe(false);

      // 6. Tampered already-applied migration: exit 1.
      await writeFile(
        join(root, ".metaobjects", "migrations", "0001-init", "up.sql"),
        `CREATE TABLE "widgets" ("id" integer primary key, "name" text);`,
        "utf8",
      );
      errors = [];
      expect(await migrateCommand(["status", "--db", url, "--dialect", "postgres"], root)).toBe(1);
      expect(errors.join("\n")).toMatch(/checksum changed/i);

      // 7. Missing migrations folder: exit 1, names the folder.
      const missingRoot = await mkdtemp(join(tmpdir(), "mts-st-pg-missing-"));
      dirs.push(missingRoot);
      errors = [];
      expect(await migrateCommand(["status", "--db", url, "--dialect", "postgres"], missingRoot)).toBe(1);
      expect(errors.join("\n")).toContain(join(missingRoot, ".metaobjects", "migrations"));
    });
  });
});
