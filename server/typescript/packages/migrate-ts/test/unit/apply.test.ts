import { test, expect, describe, afterEach, beforeEach } from "bun:test";
import { chmodSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Kysely, sql } from "kysely";
import { LibsqlDialect } from "@libsql/kysely-libsql";
import { applyPending, migrationStatus, MigrationApplyError } from "../../src/apply/apply.js";
import { ensureLedger, appliedNames, recordBaseline, MIGRATIONS_TABLE } from "../../src/apply/ledger.js";
import { openReplayEngine } from "../../src/verify/replay-engine.js";

function writeMig(root: string, name: string, up: string): void {
  const dir = join(root, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "up.sql"), up, "utf8");
  writeFileSync(join(dir, "down.sql"), "", "utf8");
}

async function tableExists(db: Kysely<Record<string, unknown>>, name: string): Promise<boolean> {
  const rows = await sql<{ c: number }>`
    SELECT count(*) AS c FROM sqlite_master WHERE type='table' AND name=${name}
  `.execute(db);
  return (rows.rows[0]?.c ?? 0) > 0;
}

describe("applyPending — ordered, transactional, ledger-tracked", () => {
  let db: Kysely<Record<string, unknown>>;
  let tmp: string;
  let migDir: string;
  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), "apply-test-"));
    migDir = join(tmp, "migrations");
    mkdirSync(migDir, { recursive: true });
    db = new Kysely<Record<string, unknown>>({
      dialect: new LibsqlDialect({ url: `file:${join(tmp, "test.db")}` }),
    });
  });
  afterEach(async () => {
    await db.destroy();
    rmSync(tmp, { recursive: true, force: true });
  });

  // F58/F71 — the failure has to name WHICH file, and where it sits in the chain.
  //
  // The driver reports what the database refused ("no such table: x") and nothing about
  // who asked, so every caller printed that over a directory of migrations. `verify
  // --replay` then guessed at a remedy, and the guess was wrong: it prescribed a NEW
  // migration, which sorts AFTER the file that failed and cannot create what that file
  // needs. Choosing correctly requires the POSITION, which is why it rides on the error
  // rather than being re-derived by each caller.
  test("a failing migration throws MigrationApplyError naming the file and its position", async () => {
    writeMig(migDir, "20260101000000-a", "CREATE TABLE a (id INTEGER PRIMARY KEY);");
    writeMig(migDir, "20260102000000-b", "INSERT INTO nonexistent VALUES (1);");
    writeMig(migDir, "20260103000000-c", "CREATE TABLE c (id INTEGER PRIMARY KEY);");
    await ensureLedger(db);

    const err = await applyPending(db, migDir, { dryRun: false }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(MigrationApplyError);
    const applyErr = err as MigrationApplyError;
    expect(applyErr.migration).toBe("20260102000000-b");
    expect(applyErr.index).toBe(1);
    expect(applyErr.pendingCount).toBe(3);
    // The driver's own text survives — the message adds the file, it does not replace
    // what the database said.
    expect(applyErr.message).toContain("20260102000000-b");
    expect(applyErr.message).toMatch(/nonexistent/);
    // The run stopped there: 'a' applied, 'c' never ran.
    expect(await tableExists(db, "a")).toBe(true);
    expect(await tableExists(db, "c")).toBe(false);
  });

  test("index is 0 when the FIRST migration in the chain fails — the case with its own remedy", async () => {
    writeMig(migDir, "20260101000000-a", "INSERT INTO nonexistent VALUES (1);");
    writeMig(migDir, "20260102000000-b", "CREATE TABLE b (id INTEGER PRIMARY KEY);");
    await ensureLedger(db);

    const err = (await applyPending(db, migDir, { dryRun: false })
      .catch((e: unknown) => e)) as MigrationApplyError;
    expect(err.index).toBe(0);
    expect(err.migration).toBe("20260101000000-a");
  });

  test.skipIf(process.getuid?.() === 0)("an unreadable migrations directory is an error, not an empty one", async () => {
    writeMig(migDir, "20260101000000-a", "CREATE TABLE a (id INTEGER PRIMARY KEY);");
    chmodSync(migDir, 0o000);
    try {
      await expect(migrationStatus(db, migDir)).rejects.toThrow(migDir);
      await expect(applyPending(db, migDir, { dryRun: false })).rejects.toThrow(migDir);
    } finally {
      chmodSync(migDir, 0o755);
    }
  });

  test("runs only pending files, in order, and records them", async () => {
    writeMig(migDir, "20260101000000-a", "CREATE TABLE a (id INTEGER PRIMARY KEY);");
    writeMig(migDir, "20260102000000-b", "CREATE TABLE b (id INTEGER PRIMARY KEY);");
    await ensureLedger(db);

    const result = await applyPending(db, migDir, { dryRun: false });

    // Neither is in the ledger yet, so both are pending and both get applied in order.
    expect(result.applied).toEqual(["20260101000000-a", "20260102000000-b"]);
    expect(await tableExists(db, "a")).toBe(true);
    expect(await tableExists(db, "b")).toBe(true);
    expect((await appliedNames(db)).size).toBe(2);
  });

  test("skips already-applied files (idempotent on re-run)", async () => {
    writeMig(migDir, "20260101000000-a", "CREATE TABLE a (id INTEGER PRIMARY KEY);");
    await applyPending(db, migDir, { dryRun: false });
    // Second run: nothing pending.
    const second = await applyPending(db, migDir, { dryRun: false });
    expect(second.applied).toEqual([]);
    expect((await appliedNames(db)).size).toBe(1);
  });

  test("a failing statement rolls back that file's tx and leaves it UNrecorded", async () => {
    writeMig(migDir, "20260101000000-a", "CREATE TABLE a (id INTEGER PRIMARY KEY);");
    // Second file: first stmt valid, second is broken → whole file must roll back.
    writeMig(
      migDir,
      "20260102000000-bad",
      "CREATE TABLE b (id INTEGER PRIMARY KEY);\nCREATE TABLE b (id INTEGER PRIMARY KEY);",
    );

    await expect(applyPending(db, migDir, { dryRun: false })).rejects.toThrow(
      /table b already exists/i,
    );

    // a applied + recorded; bad rolled back (table b absent) + not recorded.
    expect(await tableExists(db, "a")).toBe(true);
    expect(await tableExists(db, "b")).toBe(false);
    const names = await appliedNames(db);
    expect(names.has("20260101000000-a")).toBe(true);
    expect(names.has("20260102000000-bad")).toBe(false);
  });

  test("retries a previously-failed file on re-run", async () => {
    writeMig(migDir, "20260101000000-a", "CREATE TABLE a (id INTEGER PRIMARY KEY); INVALID SQL;");
    await expect(applyPending(db, migDir, { dryRun: false })).rejects.toThrow(
      /near "INVALID": syntax error/i,
    );
    expect((await appliedNames(db)).has("20260101000000-a")).toBe(false);

    // Fix the file and re-run; it should now apply.
    writeFileSync(join(migDir, "20260101000000-a", "up.sql"), "CREATE TABLE a (id INTEGER PRIMARY KEY);", "utf8");
    const result = await applyPending(db, migDir, { dryRun: false });
    expect(result.applied).toEqual(["20260101000000-a"]);
    expect(await tableExists(db, "a")).toBe(true);
  });

  test("hand-edited file SQL is applied verbatim (incl. data steps)", async () => {
    writeMig(
      migDir,
      "20260101000000-seed",
      "CREATE TABLE t (id INTEGER PRIMARY KEY, name TEXT);\nINSERT INTO t (id, name) VALUES (1, 'hand-edited');",
    );
    await applyPending(db, migDir, { dryRun: false });
    const rows = await sql<{ name: string }>`SELECT name FROM t WHERE id=1`.execute(db);
    expect(rows.rows[0]?.name).toBe("hand-edited");
  });

  test("checksum drift on a previously-applied file → error (tamper guard)", async () => {
    writeMig(migDir, "20260101000000-a", "CREATE TABLE a (id INTEGER PRIMARY KEY);");
    await applyPending(db, migDir, { dryRun: false });
    // Tamper the already-applied file's content.
    writeFileSync(join(migDir, "20260101000000-a", "up.sql"), "CREATE TABLE a (id INTEGER PRIMARY KEY, extra TEXT);", "utf8");
    await expect(applyPending(db, migDir, { dryRun: false })).rejects.toThrow(/checksum|tamper|changed/i);
  });

  test("dryRun returns the plan, applies nothing, and does not create the ledger table", async () => {
    writeMig(migDir, "20260101000000-a", "CREATE TABLE a (id INTEGER PRIMARY KEY);");
    const result = await applyPending(db, migDir, { dryRun: true });
    expect(result.pending).toEqual(["20260101000000-a"]);
    expect(result.applied).toEqual([]);
    expect(result.unknown).toEqual([]);
    expect(await tableExists(db, "a")).toBe(false);
    expect(await tableExists(db, MIGRATIONS_TABLE)).toBe(false);
    expect((await appliedNames(db)).size).toBe(0);
  });

  test("reports unknown ledger migrations (ahead-only, behind+ahead, dryRun) and ignores baseline marker", async () => {
    writeMig(migDir, "20260101000000-a", "CREATE TABLE a (id INTEGER PRIMARY KEY);");
    writeMig(migDir, "20260102000000-b", "CREATE TABLE b (id INTEGER PRIMARY KEY);");
    await applyPending(db, migDir, { dryRun: false });
    await recordBaseline(db, "sqlite", "base-checksum");

    // Simulate older code that lacks b.
    rmSync(join(migDir, "20260102000000-b"), { recursive: true, force: true });
    const ahead = await applyPending(db, migDir, { dryRun: false });
    expect(ahead.pending).toEqual([]);
    expect(ahead.applied).toEqual([]);
    expect(ahead.unknown).toEqual(["20260102000000-b"]);

    const dryAhead = await applyPending(db, migDir, { dryRun: true });
    expect(dryAhead.pending).toEqual([]);
    expect(dryAhead.applied).toEqual([]);
    expect(dryAhead.unknown).toEqual(["20260102000000-b"]);

    // Add c while b is still missing from disk → behind and ahead.
    writeMig(migDir, "20260103000000-c", "CREATE TABLE c (id INTEGER PRIMARY KEY);");
    const both = await applyPending(db, migDir, { dryRun: false });
    expect(both.pending).toEqual(["20260103000000-c"]);
    expect(both.applied).toEqual(["20260103000000-c"]);
    expect(both.unknown).toEqual(["20260102000000-b"]);
    expect(await tableExists(db, "c")).toBe(true);
  });
});

describe("applyPending — postgres (in-process PGlite)", () => {
  test("dryRun creates neither schema nor ledger table, and reads an existing ledger", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "apply-pglite-"));
    const migDir = join(tmp, "migrations");
    mkdirSync(migDir, { recursive: true });
    writeMig(migDir, "20260101000000-a", "CREATE TABLE a (id integer PRIMARY KEY);");
    const engine = await openReplayEngine("postgres");
    try {
      const custom = { schema: "dryrun_ns", table: "mo_mig" };
      const dryDefault = await applyPending(engine.db, migDir, { dryRun: true, dialect: "postgres" });
      expect(dryDefault.pending).toEqual(["20260101000000-a"]);
      expect(dryDefault.applied).toEqual([]);
      expect(dryDefault.unknown).toEqual([]);

      const dryCustom = await applyPending(engine.db, migDir, { dryRun: true, dialect: "postgres", ledger: custom });
      expect(dryCustom.pending).toEqual(["20260101000000-a"]);
      expect(dryCustom.applied).toEqual([]);
      expect(dryCustom.unknown).toEqual([]);

      const defLedger = await sql<{ c: string }>`
        SELECT count(*)::text AS c FROM pg_catalog.pg_class c
        JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relname = ${MIGRATIONS_TABLE}
      `.execute(engine.db);
      expect(defLedger.rows[0]?.c).toBe("0");

      const customNs = await sql<{ c: string }>`
        SELECT count(*)::text AS c FROM pg_catalog.pg_namespace WHERE nspname = 'dryrun_ns'
      `.execute(engine.db);
      expect(customNs.rows[0]?.c).toBe("0");

      // Apply a, then add b and dry-run again: must read existing ledger.
      await applyPending(engine.db, migDir, { dryRun: false, dialect: "postgres" });
      writeMig(migDir, "20260102000000-b", "CREATE TABLE b (id integer PRIMARY KEY);");
      const dryAfter = await applyPending(engine.db, migDir, { dryRun: true, dialect: "postgres" });
      expect(dryAfter.pending).toEqual(["20260102000000-b"]);
      expect(dryAfter.applied).toEqual([]);
      expect(dryAfter.unknown).toEqual([]);
    } finally {
      await engine.dispose();
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("reports unknown ledger migrations on ahead-only and behind+ahead runs", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "apply-pglite-unk-"));
    const migDir = join(tmp, "migrations");
    mkdirSync(migDir, { recursive: true });
    writeMig(migDir, "20260101000000-a", "CREATE TABLE a (id integer PRIMARY KEY);");
    writeMig(migDir, "20260102000000-b", "CREATE TABLE b (id integer PRIMARY KEY);");
    const engine = await openReplayEngine("postgres");
    try {
      await applyPending(engine.db, migDir, { dryRun: false, dialect: "postgres" });
      rmSync(join(migDir, "20260102000000-b"), { recursive: true, force: true });

      const ahead = await applyPending(engine.db, migDir, { dryRun: false, dialect: "postgres" });
      expect(ahead.pending).toEqual([]);
      expect(ahead.applied).toEqual([]);
      expect(ahead.unknown).toEqual(["20260102000000-b"]);

      writeMig(migDir, "20260103000000-c", "CREATE TABLE c (id integer PRIMARY KEY);");
      const both = await applyPending(engine.db, migDir, { dryRun: false, dialect: "postgres" });
      expect(both.pending).toEqual(["20260103000000-c"]);
      expect(both.applied).toEqual(["20260103000000-c"]);
      expect(both.unknown).toEqual(["20260102000000-b"]);
    } finally {
      await engine.dispose();
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("migrationStatus is read-only and reports applied, pending, and ahead", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "status-pglite-"));
    const migDir = join(tmp, "migrations");
    mkdirSync(migDir, { recursive: true });
    writeMig(migDir, "20260101000000-a", "CREATE TABLE a (id integer PRIMARY KEY);");
    writeMig(migDir, "20260102000000-b", "CREATE TABLE b (id integer PRIMARY KEY);");
    const engine = await openReplayEngine("postgres");
    try {
      const s0 = await migrationStatus(engine.db, migDir, { dialect: "postgres" });
      expect(s0).toEqual({
        applied: [],
        pending: ["20260101000000-a", "20260102000000-b"],
        ahead: [],
      });
      const led = await sql<{ c: string }>`
        SELECT count(*)::text AS c FROM pg_catalog.pg_class c
        JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relname = ${MIGRATIONS_TABLE}
      `.execute(engine.db);
      expect(led.rows[0]?.c).toBe("0");

      await applyPending(engine.db, migDir, { dryRun: false, dialect: "postgres" });
      rmSync(join(migDir, "20260102000000-b"), { recursive: true, force: true });
      writeMig(migDir, "20260103000000-c", "CREATE TABLE c (id integer PRIMARY KEY);");
      const s1 = await migrationStatus(engine.db, migDir, { dialect: "postgres" });
      expect(s1).toEqual({
        applied: ["20260101000000-a"],
        pending: ["20260103000000-c"],
        ahead: ["20260102000000-b"],
      });
    } finally {
      await engine.dispose();
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
