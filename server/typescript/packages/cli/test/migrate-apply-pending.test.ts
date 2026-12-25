import { describe, test, expect, afterAll, afterEach, spyOn } from "bun:test";
import { existsSync } from "node:fs";
import { chmod, mkdtemp, rm, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "kysely";
import { migrateCommand } from "../src/commands/migrate.js";
import { buildKyselyFromUrl } from "../src/lib/kysely.js";
import { log } from "../src/lib/log.js";

const dirs: string[] = [];
afterAll(async () => { for (const d of dirs) await rm(d, { recursive: true, force: true }); });

let infos: string[] = [];
let errors: string[] = [];
const infoSpy = spyOn(log, "info").mockImplementation((m: string) => { infos.push(m); });
const errorSpy = spyOn(log, "error").mockImplementation((m: string) => { errors.push(m); });
afterEach(() => { infos = []; errors = []; });
afterAll(() => { infoSpy.mockRestore(); errorSpy.mockRestore(); });

// A project root with two committed migration files under the default migrations dir.
async function projectWithMigrations(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "mts-applypending-"));
  dirs.push(root);
  const migDir = join(root, ".metaobjects", "migrations");
  await mkdir(join(migDir, "0001-init"), { recursive: true });
  await writeFile(join(migDir, "0001-init", "up.sql"),
    `CREATE TABLE "widgets" ("id" integer primary key, "name" text not null);`, "utf8");
  await mkdir(join(migDir, "0002-view"), { recursive: true });
  await writeFile(join(migDir, "0002-view", "up.sql"),
    `CREATE VIEW "widget_names" AS SELECT "name" FROM "widgets";`, "utf8");
  return root;
}

async function relationNames(dbFile: string): Promise<string[]> {
  const k = await buildKyselyFromUrl(`file:${dbFile}`, "sqlite");
  try {
    const rows = await sql<{ name: string }>`
      SELECT name FROM sqlite_master WHERE type IN ('table','view') ORDER BY name`.execute(k.db);
    return rows.rows.map((r) => r.name);
  } finally {
    await k.close();
  }
}

describe("meta migrate apply-pending", () => {
  test("provisions a fresh DB from committed migrations, ledger-tracked", async () => {
    const root = await projectWithMigrations();
    const db = join(root, "t.db");
    const code = await migrateCommand(["apply-pending", "--db", `file:${db}`, "--dialect", "sqlite"], root);
    expect(code).toBe(0);
    expect(infos[0]).toContain(`${db} (from --db):`);
    const names = await relationNames(db);
    expect(names).toContain("widgets");
    expect(names).toContain("widget_names");
    expect(names).toContain("_metaobjects_migrations");
  });

  test("is idempotent — a second run applies nothing", async () => {
    const root = await projectWithMigrations();
    const db = join(root, "t.db");
    expect(await migrateCommand(["apply-pending", "--db", `file:${db}`, "--dialect", "sqlite"], root)).toBe(0);
    infos = [];
    // Second run: still exit 0, ledger unchanged (2 rows).
    expect(await migrateCommand(["apply-pending", "--db", `file:${db}`, "--dialect", "sqlite"], root)).toBe(0);
    expect(infos.join("\n")).toContain("already up to date");
    const k = await buildKyselyFromUrl(`file:${db}`, "sqlite");
    try {
      const r = await sql<{ n: number }>`SELECT count(*) AS n FROM _metaobjects_migrations`.execute(k.db);
      expect(Number(r.rows[0]!.n)).toBe(2);
    } finally { await k.close(); }
  });

  test("--dry-run on a non-existent SQLite file lists pending, says file does not exist yet, and creates no file", async () => {
    const root = await projectWithMigrations();
    const db = join(root, "never-created.db");
    const code = await migrateCommand(
      ["apply-pending", "--db", `file:${db}`, "--dialect", "sqlite", "--dry-run"], root);
    expect(code).toBe(0);
    const out = infos.join("\n");
    expect(out).toContain("0001-init");
    expect(out).toContain("0002-view");
    expect(out).toContain(`Database file does not exist yet: ${db}`);
    // No SQLite file may be created on disk.
    expect(existsSync(db)).toBe(false);
  });

  test("--dry-run on an existing SQLite file with no ledger table lists pending without creating the ledger table", async () => {
    const root = await projectWithMigrations();
    const db = join(root, "existing.db");
    const k = await buildKyselyFromUrl(`file:${db}`, "sqlite");
    try {
      await sql`CREATE TABLE "preexisting" ("id" integer primary key)`.execute(k.db);
    } finally {
      await k.close();
    }
    const code = await migrateCommand(
      ["apply-pending", "--db", `file:${db}`, "--dialect", "sqlite", "--dry-run"], root);
    expect(code).toBe(0);
    const out = infos.join("\n");
    expect(out).toContain("0001-init");
    expect(out).toContain("0002-view");
    expect(out).not.toContain("does not exist yet");
    // Nothing applied and no ledger table created.
    const names = await relationNames(db);
    expect(names).toEqual(["preexisting"]);
  });

  test("--dry-run reads an existing ledger and writes nothing", async () => {
    const root = await projectWithMigrations();
    const db = join(root, "t.db");
    // Remove 0002-view temporarily, apply 0001-init, then restore 0002-view.
    await rm(join(root, ".metaobjects", "migrations", "0002-view"), { recursive: true, force: true });
    expect(await migrateCommand(["apply-pending", "--db", `file:${db}`, "--dialect", "sqlite"], root)).toBe(0);
    await mkdir(join(root, ".metaobjects", "migrations", "0002-view"), { recursive: true });
    await writeFile(join(root, ".metaobjects", "migrations", "0002-view", "up.sql"),
      `CREATE VIEW "widget_names" AS SELECT "name" FROM "widgets";`, "utf8");
    infos = [];

    const code = await migrateCommand(
      ["apply-pending", "--db", `file:${db}`, "--dialect", "sqlite", "--dry-run"], root);
    expect(code).toBe(0);
    const out = infos.join("\n");
    expect(out).toContain("1 pending: 0002-view");
    expect(out).not.toContain("0001-init");
    const names = await relationNames(db);
    expect(names).not.toContain("widget_names");
  });

  test("--dry-run succeeds on a read-only SQLite database with no ledger table", async () => {
    const root = await projectWithMigrations();
    const db = join(root, "readonly.db");
    // Create an existing empty SQLite database, then make it read-only.
    const k = await buildKyselyFromUrl(`file:${db}`, "sqlite");
    try {
      await sql`CREATE TABLE "preexisting" ("id" integer primary key)`.execute(k.db);
    } finally {
      await k.close();
    }
    await chmod(db, 0o444);
    try {
      const code = await migrateCommand(
        ["apply-pending", "--db", `file:${db}`, "--dialect", "sqlite", "--dry-run"], root);
      expect(code).toBe(0);
      expect(infos.join("\n")).toContain("2 pending: 0001-init, 0002-view");
      const names = await relationNames(db);
      expect(names).toEqual(["preexisting"]);
    } finally {
      await chmod(db, 0o644);
    }
  });

  test("missing migrations folder refuses with exit 1 and names the folder", async () => {
    const root = await mkdtemp(join(tmpdir(), "mts-applypending-missing-"));
    dirs.push(root);
    const db = join(root, "t.db");
    const expectedDir = join(root, ".metaobjects", "migrations");

    const code = await migrateCommand(["apply-pending", "--db", `file:${db}`, "--dialect", "sqlite"], root);
    expect(code).toBe(1);
    expect(infos.join("\n")).not.toContain("already up to date");
    expect(errors.join("\n")).toContain(expectedDir);
  });

  test("missing --out-dir folder refuses with exit 1 on --dry-run too, naming the folder", async () => {
    const root = await mkdtemp(join(tmpdir(), "mts-applypending-missing-custom-"));
    dirs.push(root);
    const db = join(root, "t.db");
    const missing = join(root, "custom-migrations");

    const code = await migrateCommand(
      ["apply-pending", "--db", `file:${db}`, "--dialect", "sqlite", "--out-dir", missing, "--dry-run"], root);
    expect(code).toBe(1);
    expect(errors.join("\n")).toContain(missing);
    expect(infos.join("\n")).not.toContain("already up to date");
  });

  test("existing empty migrations folder stays exit 0", async () => {
    const root = await mkdtemp(join(tmpdir(), "mts-applypending-empty-"));
    dirs.push(root);
    await mkdir(join(root, ".metaobjects", "migrations"), { recursive: true });
    const db = join(root, "t.db");

    const code = await migrateCommand(["apply-pending", "--db", `file:${db}`, "--dialect", "sqlite"], root);
    expect(code).toBe(0);
    expect(infos.join("\n")).toContain("already up to date");
  });

  test("database ahead (migrations not in code) lists them, changes nothing, exits 0", async () => {
    const root = await projectWithMigrations();
    const db = join(root, "t.db");
    // Apply both 0001-init and 0002-view, then simulate older code without 0002-view.
    expect(await migrateCommand(["apply-pending", "--db", `file:${db}`, "--dialect", "sqlite"], root)).toBe(0);
    await rm(join(root, ".metaobjects", "migrations", "0002-view"), { recursive: true, force: true });
    infos = [];
    errors = [];

    const code = await migrateCommand(["apply-pending", "--db", `file:${db}`, "--dialect", "sqlite"], root);
    expect(code).toBe(0);
    const out = infos.join("\n");
    expect(out).not.toContain("already up to date");
    expect(out).toContain("0002-view");
    expect(out).toMatch(/two projects.*ledger/i);
    // Nothing changed: widget_names view and both ledger rows remain intact.
    const names = await relationNames(db);
    expect(names).toContain("widget_names");
    const k = await buildKyselyFromUrl(`file:${db}`, "sqlite");
    try {
      const r = await sql<{ name: string }>`SELECT name FROM _metaobjects_migrations ORDER BY name`.execute(k.db);
      expect(r.rows.map((row) => row.name)).toEqual(["0001-init", "0002-view"]);
    } finally { await k.close(); }
  });

  test("database both behind and ahead applies pending and lists unknown migrations, exits 0", async () => {
    const root = await projectWithMigrations();
    const db = join(root, "t.db");
    // Apply 0001-init and 0002-view, then drop 0002-view from disk and add 0003-extra.
    expect(await migrateCommand(["apply-pending", "--db", `file:${db}`, "--dialect", "sqlite"], root)).toBe(0);
    await rm(join(root, ".metaobjects", "migrations", "0002-view"), { recursive: true, force: true });
    await mkdir(join(root, ".metaobjects", "migrations", "0003-extra"), { recursive: true });
    await writeFile(join(root, ".metaobjects", "migrations", "0003-extra", "up.sql"),
      `CREATE TABLE "gadgets" ("id" integer primary key);`, "utf8");
    infos = [];
    errors = [];

    const code = await migrateCommand(["apply-pending", "--db", `file:${db}`, "--dialect", "sqlite"], root);
    expect(code).toBe(0);
    const out = infos.join("\n");
    expect(out).toContain("0003-extra");
    expect(out).toContain("0002-view");
    expect(out).toMatch(/two projects.*ledger/i);
    // Pending migration applied; unknown migration kept in ledger.
    const names = await relationNames(db);
    expect(names).toContain("gadgets");
    const k = await buildKyselyFromUrl(`file:${db}`, "sqlite");
    try {
      const r = await sql<{ name: string }>`SELECT name FROM _metaobjects_migrations ORDER BY name`.execute(k.db);
      expect(r.rows.map((row) => row.name)).toEqual(["0001-init", "0002-view", "0003-extra"]);
    } finally { await k.close(); }
  });

  test("--format json reports unknown migrations in payload", async () => {
    const root = await projectWithMigrations();
    const db = join(root, "t.db");
    expect(await migrateCommand(["apply-pending", "--db", `file:${db}`, "--dialect", "sqlite"], root)).toBe(0);
    await rm(join(root, ".metaobjects", "migrations", "0002-view"), { recursive: true, force: true });
    infos = [];

    const code = await migrateCommand(
      ["apply-pending", "--db", `file:${db}`, "--dialect", "sqlite"], root, undefined, "json");
    expect(code).toBe(0);
    const parsed = JSON.parse(infos.join("\n")) as { pending: string[]; applied: string[]; unknown: string[] };
    expect(parsed.pending).toEqual([]);
    expect(parsed.applied).toEqual([]);
    expect(parsed.unknown).toEqual(["0002-view"]);
  });

  test("missing --db → exit 2", async () => {
    const root = await projectWithMigrations();
    expect(await migrateCommand(["apply-pending", "--dialect", "sqlite"], root)).toBe(2);
  });

  test("d1 is rejected → exit 2", async () => {
    const root = await projectWithMigrations();
    expect(await migrateCommand(["apply-pending", "--dialect", "d1"], root)).toBe(2);
  });

  test("tamper guard surfaces as exit 1", async () => {
    const root = await projectWithMigrations();
    const db = join(root, "t.db");
    expect(await migrateCommand(["apply-pending", "--db", `file:${db}`, "--dialect", "sqlite"], root)).toBe(0);
    // Edit an already-applied up.sql → checksum guard throws → exit 1.
    await writeFile(join(root, ".metaobjects", "migrations", "0001-init", "up.sql"),
      `CREATE TABLE "widgets" ("id" integer primary key, "name" text);`, "utf8");
    expect(await migrateCommand(["apply-pending", "--db", `file:${db}`, "--dialect", "sqlite"], root)).toBe(1);
  });
});
