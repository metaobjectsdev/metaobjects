import { describe, test, expect, afterAll, afterEach, spyOn } from "bun:test";
import { existsSync } from "node:fs";
import { chmod, mkdtemp, rm, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "kysely";
import { describeDatabaseTarget, formatUpgradeCommand, migrateCommand } from "../src/commands/migrate.js";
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

async function projectWithMigrations(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "mts-status-"));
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

describe("describeDatabaseTarget", () => {
  test("formats Postgres URLs as '<db> on <host>' without credentials", () => {
    expect(describeDatabaseTarget("postgres://db1/shop")).toBe("shop on db1");
    expect(describeDatabaseTarget("postgresql://user:***@db1:5432/shop?sslmode=require")).toBe("shop on db1:5432");
  });

  test("formats SQLite file URLs cleanly", () => {
    expect(describeDatabaseTarget("file:/var/data/app.db")).toBe("/var/data/app.db");
    expect(describeDatabaseTarget("file:dev.sqlite")).toBe("dev.sqlite");
    expect(describeDatabaseTarget("file::memory:")).toBe(":memory:");
  });
});

describe("formatUpgradeCommand", () => {
  test("prints redacted --db URLs as --db <url> and carries --dialect and --out-dir", () => {
    expect(
      formatUpgradeCommand(
        {
          databaseUrl: "postgres://alice:secret@db1/shop",
          databaseUrlSource: "--db",
          cliDialect: "postgres",
          cliOutDir: "./db/migrations",
        },
        "postgres://alice:***@db1/shop",
      ),
    ).toBe("meta migrate apply-pending --db <url> --dialect postgres --out-dir ./db/migrations");

    expect(
      formatUpgradeCommand(
        {
          databaseUrl: "postgres://db1/shop",
          databaseUrlSource: "--db",
          cliDialect: undefined,
          cliOutDir: undefined,
        },
        "postgres://db1/shop",
      ),
    ).toBe("meta migrate apply-pending --db postgres://db1/shop");

    expect(
      formatUpgradeCommand(
        {
          databaseUrl: "postgres://alice:secret@db1/shop",
          databaseUrlSource: "DATABASE_URL",
          cliDialect: undefined,
          cliOutDir: "./custom/mig",
        },
        "postgres://alice:***@db1/shop",
      ),
    ).toBe("meta migrate apply-pending --out-dir ./custom/mig");
  });
});

describe("meta migrate status (sqlite)", () => {
  test("behind on a non-existent SQLite file exits 1, lists pending, says file does not exist yet, and creates no file", async () => {
    const root = await projectWithMigrations();
    const db = join(root, "does-not-exist.db");
    const customMig = join(root, ".metaobjects", "migrations");
    const code = await migrateCommand(
      ["status", "--db", `file:${db}`, "--dialect", "sqlite", "--out-dir", customMig],
      root,
    );
    expect(code).toBe(1);
    const out = infos.join("\n");
    expect(out).toContain(`${db} (from --db): BEHIND by 2: 0001-init, 0002-view`);
    expect(out).toContain(`Database file does not exist yet: ${db}`);
    expect(out).toContain(`To upgrade: meta migrate apply-pending --db file:${db} --dialect sqlite --out-dir ${customMig}`);
    // Read-only: no SQLite file may be created on disk.
    expect(existsSync(db)).toBe(false);
  });

  test("behind on an existing SQLite file with no ledger table exits 1, writes nothing, and does not say file missing", async () => {
    const root = await projectWithMigrations();
    const db = join(root, "existing.db");
    const k = await buildKyselyFromUrl(`file:${db}`, "sqlite");
    try {
      await sql`CREATE TABLE "preexisting" ("id" integer primary key)`.execute(k.db);
    } finally {
      await k.close();
    }

    const code = await migrateCommand(["status", "--db", `file:${db}`, "--dialect", "sqlite"], root);
    expect(code).toBe(1);
    const out = infos.join("\n");
    expect(out).toContain(`${db} (from --db): BEHIND by 2: 0001-init, 0002-view`);
    expect(out).not.toContain("does not exist yet");
    expect(await relationNames(db)).toEqual(["preexisting"]);
  });

  test("read-only SQLite file with no ledger table succeeds (exits 1 for behind, writes nothing)", async () => {
    const root = await projectWithMigrations();
    const db = join(root, "ro.db");
    const k = await buildKyselyFromUrl(`file:${db}`, "sqlite");
    try {
      await sql`CREATE TABLE "preexisting" ("id" integer primary key)`.execute(k.db);
    } finally {
      await k.close();
    }
    await chmod(db, 0o444);
    try {
      const code = await migrateCommand(["status", "--db", `file:${db}`, "--dialect", "sqlite"], root);
      expect(code).toBe(1);
      expect(infos.join("\n")).toContain("BEHIND by 2: 0001-init, 0002-view");
      expect(await relationNames(db)).toEqual(["preexisting"]);
    } finally {
      await chmod(db, 0o644);
    }
  });

  test("up to date exits 0 and reports database name, source, and migration count", async () => {
    const root = await projectWithMigrations();
    const db = join(root, "t.db");
    expect(await migrateCommand(["apply-pending", "--db", `file:${db}`, "--dialect", "sqlite"], root)).toBe(0);
    infos = [];

    const code = await migrateCommand(["status", "--db", `file:${db}`, "--dialect", "sqlite"], root);
    expect(code).toBe(0);
    expect(infos.join("\n")).toBe(`${db} (from --db): up to date (2 migrations)`);
  });

  test("existing empty migrations folder with non-existent SQLite file exits 0 and creates no file", async () => {
    const root = await mkdtemp(join(tmpdir(), "mts-status-empty-"));
    dirs.push(root);
    await mkdir(join(root, ".metaobjects", "migrations"), { recursive: true });
    const db = join(root, "t.db");

    const code = await migrateCommand(["status", "--db", `file:${db}`, "--dialect", "sqlite"], root);
    expect(code).toBe(0);
    const out = infos.join("\n");
    expect(out).toContain(`${db} (from --db): up to date (0 migrations)`);
    expect(out).toContain(`Database file does not exist yet: ${db}`);
    expect(existsSync(db)).toBe(false);
  });

  test("ahead only exits 0, lists extra migrations, says nothing changed, and reports ahead in json", async () => {
    const root = await projectWithMigrations();
    const db = join(root, "t.db");
    expect(await migrateCommand(["apply-pending", "--db", `file:${db}`, "--dialect", "sqlite"], root)).toBe(0);
    await rm(join(root, ".metaobjects", "migrations", "0002-view"), { recursive: true, force: true });
    infos = [];

    const code = await migrateCommand(["status", "--db", `file:${db}`, "--dialect", "sqlite"], root);
    expect(code).toBe(0);
    const out = infos.join("\n");
    expect(out).toContain(`${db} (from --db): up to date for this code (1 migration).`);
    expect(out).toContain("1 more is applied that this code does not have: 0002-view");
    expect(out).toContain("Nothing was changed.");

    infos = [];
    const jsonCode = await migrateCommand(
      ["status", "--db", `file:${db}`, "--dialect", "sqlite"],
      root,
      undefined,
      "json",
    );
    expect(jsonCode).toBe(0);
    const parsed = JSON.parse(infos.join("\n")) as {
      command: string;
      state: string;
      databaseSource: string;
      applied: string[];
      pending: string[];
      ahead: string[];
    };
    expect(parsed.command).toBe("status");
    expect(parsed.state).toBe("ahead");
    expect(parsed.databaseSource).toBe("--db");
    expect(parsed.applied).toEqual(["0001-init"]);
    expect(parsed.pending).toEqual([]);
    expect(parsed.ahead).toEqual(["0002-view"]);
  });

  test("behind and ahead exits 1, lists both pending and ahead, and changes nothing", async () => {
    const root = await projectWithMigrations();
    const db = join(root, "t.db");
    expect(await migrateCommand(["apply-pending", "--db", `file:${db}`, "--dialect", "sqlite"], root)).toBe(0);
    await rm(join(root, ".metaobjects", "migrations", "0002-view"), { recursive: true, force: true });
    await mkdir(join(root, ".metaobjects", "migrations", "0003-extra"), { recursive: true });
    await writeFile(
      join(root, ".metaobjects", "migrations", "0003-extra", "up.sql"),
      `CREATE TABLE "gadgets" ("id" integer primary key);`,
      "utf8",
    );
    infos = [];

    const code = await migrateCommand(["status", "--db", `file:${db}`, "--dialect", "sqlite"], root);
    expect(code).toBe(1);
    const out = infos.join("\n");
    expect(out).toContain(`${db} (from --db): BEHIND by 1: 0003-extra`);
    expect(out).toContain("1 more is applied that this code does not have: 0002-view");
    expect(out).toContain("To upgrade:");
    // Must not apply 0003-extra.
    expect(await relationNames(db)).not.toContain("gadgets");

    infos = [];
    const jsonCode = await migrateCommand(
      ["status", "--db", `file:${db}`, "--dialect", "sqlite"],
      root,
      undefined,
      "json",
    );
    expect(jsonCode).toBe(1);
    const parsed = JSON.parse(infos.join("\n")) as {
      state: string;
      applied: string[];
      pending: string[];
      ahead: string[];
    };
    expect(parsed.state).toBe("behind-and-ahead");
    expect(parsed.applied).toEqual(["0001-init"]);
    expect(parsed.pending).toEqual(["0003-extra"]);
    expect(parsed.ahead).toEqual(["0002-view"]);
  });

  test("changed already-applied migration exits 1", async () => {
    const root = await projectWithMigrations();
    const db = join(root, "t.db");
    expect(await migrateCommand(["apply-pending", "--db", `file:${db}`, "--dialect", "sqlite"], root)).toBe(0);
    await writeFile(
      join(root, ".metaobjects", "migrations", "0001-init", "up.sql"),
      `CREATE TABLE "widgets" ("id" integer primary key, "name" text);`,
      "utf8",
    );
    infos = [];
    errors = [];

    const code = await migrateCommand(["status", "--db", `file:${db}`, "--dialect", "sqlite"], root);
    expect(code).toBe(1);
    expect(errors.join("\n")).toContain("0001-init");
    expect(errors.join("\n")).toMatch(/checksum changed/i);
  });

  test("missing migrations folder exits 1 and names the folder", async () => {
    const root = await mkdtemp(join(tmpdir(), "mts-status-missing-"));
    dirs.push(root);
    const db = join(root, "t.db");
    const expectedDir = join(root, ".metaobjects", "migrations");

    const code = await migrateCommand(["status", "--db", `file:${db}`, "--dialect", "sqlite"], root);
    expect(code).toBe(1);
    expect(errors.join("\n")).toContain(expectedDir);
  });

  test("missing database exits 2 with refused message", async () => {
    const root = await projectWithMigrations();
    const saved = process.env.DATABASE_URL;
    delete process.env.DATABASE_URL;
    try {
      const code = await migrateCommand(["status", "--dialect", "sqlite"], root);
      expect(code).toBe(2);
      expect(errors.join("\n")).toContain("refused: no database was given");
    } finally {
      if (saved !== undefined) process.env.DATABASE_URL = saved;
    }
  });

  test("reports DATABASE_URL and migrate.databaseUrl sources accurately", async () => {
    const root = await projectWithMigrations();
    const db = join(root, "t.db");
    expect(await migrateCommand(["apply-pending", "--db", `file:${db}`, "--dialect", "sqlite"], root)).toBe(0);

    // Source: DATABASE_URL
    const saved = process.env.DATABASE_URL;
    process.env.DATABASE_URL = `file:${db}`;
    try {
      infos = [];
      expect(await migrateCommand(["status", "--dialect", "sqlite"], root)).toBe(0);
      expect(infos.join("\n")).toContain(`${db} (from DATABASE_URL): up to date (2 migrations)`);
      // apply-pending prints the same first line
      infos = [];
      expect(await migrateCommand(["apply-pending", "--dialect", "sqlite"], root)).toBe(0);
      expect(infos.join("\n")).toContain(`${db} (from DATABASE_URL): already up to date (2 migrations)`);
    } finally {
      if (saved === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = saved;
    }

    // Source: migrate.databaseUrl in .metaobjects/config.json
    await writeFile(
      join(root, ".metaobjects", "config.json"),
      JSON.stringify({ schema_version: 1, migrate: { databaseUrl: `file:${db}`, dialect: "sqlite" } }),
      "utf8",
    );
    const saved2 = process.env.DATABASE_URL;
    delete process.env.DATABASE_URL;
    try {
      infos = [];
      expect(await migrateCommand(["status"], root)).toBe(0);
      expect(infos.join("\n")).toContain(`${db} (from migrate.databaseUrl): up to date (2 migrations)`);
      infos = [];
      expect(await migrateCommand(["apply-pending"], root)).toBe(0);
      expect(infos.join("\n")).toContain(`${db} (from migrate.databaseUrl): already up to date (2 migrations)`);
    } finally {
      if (saved2 !== undefined) process.env.DATABASE_URL = saved2;
    }
  });

  test("d1 is refused with exit 2 and pointer to wrangler d1 migrations list", async () => {
    const root = await projectWithMigrations();
    const code = await migrateCommand(["status", "--dialect", "d1"], root);
    expect(code).toBe(2);
    expect(errors.join("\n")).toContain("wrangler d1 migrations list");
  });

  test("flyway is refused with exit 2 and pointer to flyway validate", async () => {
    const root = await projectWithMigrations();
    const code = await migrateCommand(["status", "--dialect", "sqlite", "--migration-format", "flyway"], root);
    expect(code).toBe(2);
    expect(errors.join("\n")).toContain("flyway validate");
  });
});
