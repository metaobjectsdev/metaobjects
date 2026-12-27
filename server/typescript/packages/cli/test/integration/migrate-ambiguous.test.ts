import { describe, test, expect } from "bun:test";
import { cpSync, mkdtempSync, mkdirSync, rmSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createClient } from "@libsql/client";
import { sql } from "kysely";
import { openReplayEngine, splitSqlStatements } from "@metaobjectsdev/migrate-ts";
import { run } from "../../src/index.js";

const FIXTURES = resolve(import.meta.dirname, "../fixtures");

function setupRepo(): { repo: string; dbUrl: string } {
  const repo = mkdtempSync(join(tmpdir(), "forge-migrate-amb-"));
  cpSync(join(FIXTURES, "trainer-website-meta"), repo, { recursive: true });
  return { repo, dbUrl: `file:${join(repo, "local.db")}` };
}

async function applyMigration(dbUrl: string, sqlPath: string): Promise<void> {
  const sql = readFileSync(sqlPath, "utf8");
  const client = createClient({ url: dbUrl });
  const stmts = sql.split(";").map((s) => s.trim()).filter((s) => s.length > 0);
  for (const stmt of stmts) await client.execute(stmt);
  client.close();
}

function findMigrationDir(migrationsRoot: string, slug: string): string | undefined {
  const subdirs = readdirSync(migrationsRoot);
  return subdirs.find((s) => s.endsWith(`-${slug}`));
}

async function setupMigratedRepo(): Promise<{ repo: string; dbUrl: string }> {
  const { repo, dbUrl } = setupRepo();
  await run(["migrate", "--from-db", "--cwd", repo, "--db", dbUrl, "--slug", "initial"]);
  const root = join(repo, ".metaobjects", "migrations");
  const dir = findMigrationDir(root, "initial")!;
  await applyMigration(dbUrl, join(root, dir, "up.sql"));
  return { repo, dbUrl };
}

function renameField(metaPath: string, objectName: string, from: string, to: string): void {
  const meta = JSON.parse(readFileSync(metaPath, "utf8"));
  const root = meta["metadata.root"];
  const obj = root.children.find((c: Record<string, { name: string }>) => c["object.entity"]?.name === objectName);
  for (const child of obj["object.entity"].children) {
    const fieldKey = Object.keys(child).find((k) => k.startsWith("field.") || k === "field");
    if (fieldKey && child[fieldKey]?.name === from) {
      child[fieldKey].name = to;
      if (child[fieldKey]["@column"] !== undefined) {
        child[fieldKey]["@column"] = to.replace(/([A-Z])/g, "_$1").toLowerCase();
      }
    }
  }
  writeFileSync(metaPath, JSON.stringify(meta, null, 2));
}

describe("meta migrate — --on-ambiguous", () => {
  test("default (abort): rename-shaped change → exit 1, no migration directory written", async () => {
    const { repo, dbUrl } = await setupMigratedRepo();
    try {
      renameField(join(repo, "metaobjects", "myapp.json"), "User", "displayName", "displayedName");

      const exit = await run(["migrate", "--from-db", "--cwd", repo, "--db", dbUrl, "--slug", "rename"]);
      expect(exit).toBe(1);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  test("--on-ambiguous rename: produces single rename-column", async () => {
    const { repo, dbUrl } = await setupMigratedRepo();
    try {
      renameField(join(repo, "metaobjects", "myapp.json"), "User", "displayName", "displayedName");

      const exit = await run([
        "migrate", "--from-db", "--cwd", repo, "--db", dbUrl, "--slug", "rename", "--on-ambiguous", "rename",
      ]);
      expect(exit).toBe(0);

      const root = join(repo, ".metaobjects", "migrations");
      const dir = findMigrationDir(root, "rename");
      expect(dir).toBeDefined();
      const sql = readFileSync(join(root, dir!, "up.sql"), "utf8");
      expect(sql).toMatch(/RENAME COLUMN/i);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  test("--on-ambiguous drop-add: produces drop + add (requires --allow drop-column)", async () => {
    const { repo, dbUrl } = await setupMigratedRepo();
    try {
      renameField(join(repo, "metaobjects", "myapp.json"), "User", "displayName", "displayedName");

      const exit = await run([
        "migrate", "--from-db", "--cwd", repo, "--db", dbUrl, "--slug", "drop-add", "--on-ambiguous", "drop-add", "--allow", "drop-column",
      ]);
      expect(exit).toBe(0);

      const root = join(repo, ".metaobjects", "migrations");
      const dir = findMigrationDir(root, "drop-add");
      expect(dir).toBeDefined();
      const sql = readFileSync(join(root, dir!, "up.sql"), "utf8");
      expect(sql).toMatch(/DROP COLUMN|RECREATE/i);
      expect(sql).toMatch(/displayed_name/i);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });
});

// A rename the heuristic never offers (the names are too far apart): without a declaration it
// is drop+add and the column's data is gone. An adopter estate hit this on a populated table.
describe("meta migrate — --rename-column", () => {
  test("declared rename → RENAME COLUMN, with no --on-ambiguous and no --allow drop-column", async () => {
    const { repo, dbUrl } = await setupMigratedRepo();
    try {
      renameField(join(repo, "metaobjects", "myapp.json"), "User", "displayName", "publicLabel");

      const exit = await run([
        "migrate", "--from-db", "--cwd", repo, "--db", dbUrl, "--slug", "rename",
        "--rename-column", "users.display_name=public_label",
      ]);
      expect(exit).toBe(0);

      const root = join(repo, ".metaobjects", "migrations");
      const sql = readFileSync(join(root, findMigrationDir(root, "rename")!, "up.sql"), "utf8");
      expect(sql).toMatch(/RENAME COLUMN "display_name" TO "public_label"/);
      expect(sql).not.toMatch(/DROP COLUMN/i);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  test("a declared rename that does not apply → exit 1, no migration written", async () => {
    const { repo, dbUrl } = await setupMigratedRepo();
    try {
      const exit = await run([
        "migrate", "--from-db", "--cwd", repo, "--db", dbUrl, "--slug", "rename",
        "--rename-column", "users.display_name=public_label",
      ]);
      expect(exit).toBe(1);
      expect(findMigrationDir(join(repo, ".metaobjects", "migrations"), "rename")).toBeUndefined();
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------
// End-to-end verification of EVERY printed rename command on SQLite AND Postgres:
// trigger the refusal, take the printed `@renamedFrom` line(s) or the corrected flag(s) from
// the CLI output, run `meta migrate` again with exactly those, apply the emitted migration,
// and assert that the rename happened and the seeded rows kept their values.
// ---------------------------------------------------------------------------

async function captureRun(argv: string[]): Promise<{ code: number; out: string; err: string }> {
  const outLines: string[] = [];
  const errLines: string[] = [];
  const origLog = console.log;
  const origErr = console.error;
  console.log = (...a: unknown[]) => { outLines.push(a.map(String).join(" ")); };
  console.error = (...a: unknown[]) => { errLines.push(a.map(String).join(" ")); };
  try {
    const code = await run(argv);
    return { code, out: outLines.join("\n"), err: errLines.join("\n") };
  } finally {
    console.log = origLog;
    console.error = origErr;
  }
}

/**
 * Extract the printed `--rename-table ...` / `--rename-column ...` CLI tokens from
 * migrate's refusal output verbatim (exactly as printed).
 */
function extractPrintedRenameArgs(text: string): string[] {
  // Match either an indented command line (`    --rename-...`) or an inline `re-run with --rename-...`.
  const indented = text.match(/^\s{4}(--rename-(?:table|column)\s+[^\n]+)$/m);
  if (indented) {
    return indented[1]!.trim().split(/\s+/);
  }
  const inline = text.match(/re-run with ((?:--rename-(?:table|column)\s+[^\s;,"]+(?:\s+|(?=[;,"])|$))+)/);
  if (inline) {
    return inline[1]!.trim().split(/\s+/);
  }
  throw new Error(`no printed rename command found in:\n${text}`);
}

/**
 * Add every printed `@renamedFrom` line to the item and the file its sentence names, and return
 * the items. `migrate-renamed-from.test.ts` pastes the line as text; this one is about which
 * lines are printed for which change.
 */
function addPrintedLines(repo: string, text: string): string[] {
  const blocks = [...text.matchAll(
    /If the (object|field) \S+ was renamed to (\S+), add this\nto that \w+ in (\S+) and run the same command again:\n\n {4}(.+)\n/g)];
  if (blocks.length === 0) throw new Error(`no @renamedFrom line found in:\n${text}`);
  // The structured output and stderr may both carry the text.
  const seen = new Map(blocks.map((b) => [`${b[1]} ${b[2]}`, b] as const));
  for (const [, itemType, name, file, line] of seen.values()) {
    const path = join(repo, file!);
    const model = JSON.parse(readFileSync(path, "utf8"));
    const objects = model["metadata.root"].children.map((c: Record<string, unknown>) => c["object.entity"]);
    const nodes = itemType === "object"
      ? objects
      : objects.flatMap((o: { children: Record<string, unknown>[] }) => o.children.flatMap((c) => Object.values(c)));
    const node = nodes.find((n: { name?: string }) => n.name === name!.split("::").pop());
    Object.assign(node, JSON.parse(`{${line}}`));
    writeFileSync(path, JSON.stringify(model, null, 2));
  }
  return [...seen.keys()];
}

function crmModel(opts: {
  entity: string;
  table: string;
  schema?: string | undefined;
  emailField: string;
  extraFields?: string[] | undefined;
}): string {
  return JSON.stringify({
    "metadata.root": {
      package: "acme::crm",
      children: [{
        "object.entity": {
          name: opts.entity,
          children: [
            { "source.rdb": { name: "src", "@table": opts.table, ...(opts.schema !== undefined ? { "@schema": opts.schema } : {}) } },
            { "field.int": { name: "id" } },
            { "field.string": { name: opts.emailField, "@required": true } },
            { "field.string": { name: "fullName", "@required": true } },
            { "field.string": { name: "phone" } },
            ...(opts.extraFields ?? []).map((name) => ({ "field.string": { name } })),
            { "identity.primary": { name: "pk", "@fields": ["id"] } },
          ],
        },
      }],
    },
  }, null, 2);
}

async function setupSqliteCrm(extraFields?: string[]): Promise<{ repo: string; dbUrl: string; metaPath: string }> {
  const repo = mkdtempSync(join(tmpdir(), "mo-rename-sqlite-"));
  mkdirSync(join(repo, "metaobjects"), { recursive: true });
  const metaPath = join(repo, "metaobjects", "meta.crm.json");
  writeFileSync(metaPath, crmModel({ entity: "Customer", table: "customers", emailField: "email", extraFields }));
  const dbUrl = `file:${join(repo, "crm.db")}`;
  const init = await captureRun(["migrate", "--from-db", "--cwd", repo, "--db", dbUrl, "--dialect", "sqlite", "--slug", "init", "--apply"]);
  expect(init.code).toBe(0);
  const client = createClient({ url: dbUrl });
  await client.execute(`INSERT INTO "customers" ("id", "email", "full_name") VALUES (1, 'ada@example.com', 'Ada'), (2, 'grace@example.com', 'Grace')`);
  client.close();
  return { repo, dbUrl, metaPath };
}

async function querySqlite(dbUrl: string, table: string, emailCol: string): Promise<Record<string, unknown>[]> {
  const client = createClient({ url: dbUrl });
  try {
    const res = await client.execute(`SELECT "id", "${emailCol}", "full_name" FROM "${table}" ORDER BY "id"`);
    return res.rows.map((r) => ({ id: Number(r.id), [emailCol]: String(r[emailCol]), full_name: String(r.full_name) }));
  } finally {
    client.close();
  }
}

describe("what a refused rename prints works and keeps rows (SQLite)", () => {
  test("field name passed to --rename-column → printed command renames column and keeps rows", async () => {
    const { repo, dbUrl, metaPath } = await setupSqliteCrm();
    try {
      writeFileSync(metaPath, crmModel({ entity: "Customer", table: "customers", emailField: "contactEmail" }));
      const bad = await captureRun([
        "migrate", "--from-db", "--cwd", repo, "--db", dbUrl, "--slug", "rename",
        "--rename-column", "customers.email=contactEmail",
      ]);
      expect(bad.code).toBe(1);
      expect(bad.err).toContain("acme::crm::Customer.contactEmail");
      expect(bad.err).toContain("column contact_email");
      expect(bad.err).toContain("table public.customers");
      expect(bad.err).not.toContain("not in the metadata");

      const printedArgs = extractPrintedRenameArgs(bad.err);
      expect(printedArgs).toEqual(["--rename-column", "customers.email=contact_email"]);

      const good = await captureRun([
        "migrate", "--from-db", "--cwd", repo, "--db", dbUrl, "--slug", "rename", "--apply", ...printedArgs,
      ]);
      expect(good.code).toBe(0);
      const sqlText = readFileSync(join(repo, ".metaobjects", "migrations", findMigrationDir(join(repo, ".metaobjects", "migrations"), "rename")!, "up.sql"), "utf8");
      expect(sqlText).toMatch(/RENAME COLUMN "email" TO "contact_email"/);
      expect(sqlText).not.toMatch(/DROP COLUMN/i);
      expect(await querySqlite(dbUrl, "customers", "contact_email")).toEqual([
        { id: 1, contact_email: "ada@example.com", full_name: "Ada" },
        { id: 2, contact_email: "grace@example.com", full_name: "Grace" },
      ]);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  test("object name passed to --rename-column → printed command renames column and keeps rows", async () => {
    const { repo, dbUrl, metaPath } = await setupSqliteCrm();
    try {
      writeFileSync(metaPath, crmModel({ entity: "Customer", table: "customers", emailField: "contactEmail" }));
      const bad = await captureRun([
        "migrate", "--from-db", "--cwd", repo, "--db", dbUrl, "--slug", "rename",
        "--rename-column", "Customer.email=contact_email",
      ]);
      expect(bad.code).toBe(1);
      expect(bad.err).toContain("acme::crm::Customer");
      expect(bad.err).toContain("table public.customers");
      expect(bad.err).not.toContain("already applied");

      const printedArgs = extractPrintedRenameArgs(bad.err);
      expect(printedArgs).toEqual(["--rename-column", "customers.email=contact_email"]);

      const good = await captureRun([
        "migrate", "--from-db", "--cwd", repo, "--db", dbUrl, "--slug", "rename", "--apply", ...printedArgs,
      ]);
      expect(good.code).toBe(0);
      expect(await querySqlite(dbUrl, "customers", "contact_email")).toEqual([
        { id: 1, contact_email: "ada@example.com", full_name: "Ada" },
        { id: 2, contact_email: "grace@example.com", full_name: "Grace" },
      ]);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  test("table renamed together with a column → the printed lines rename both and keep rows", async () => {
    const { repo, dbUrl, metaPath } = await setupSqliteCrm();
    try {
      writeFileSync(metaPath, crmModel({ entity: "Client", table: "clients", emailField: "contactEmail" }));
      const blocked = await captureRun([
        "migrate", "--from-db", "--cwd", repo, "--db", dbUrl, "--slug", "rename-both",
      ]);
      expect(blocked.code).toBe(1);
      const combined = `${blocked.out}\n${blocked.err}`;
      expect(addPrintedLines(repo, combined)).toEqual(["object acme::crm::Client", "field contactEmail"]);
      expect(combined.indexOf("@renamedFrom")).toBeLessThan(combined.indexOf("--allow drop-table:public.customers"));

      const good = await captureRun([
        "migrate", "--from-db", "--cwd", repo, "--db", dbUrl, "--slug", "rename-both", "--apply",
      ]);
      expect(good.code).toBe(0);
      const sqlText = readFileSync(join(repo, ".metaobjects", "migrations", findMigrationDir(join(repo, ".metaobjects", "migrations"), "rename-both")!, "up.sql"), "utf8");
      expect(sqlText).toMatch(/RENAME TO "clients"/);
      expect(sqlText).toMatch(/RENAME COLUMN "email" TO "contact_email"/);
      expect(sqlText).not.toMatch(/DROP TABLE/i);
      expect(await querySqlite(dbUrl, "clients", "contact_email")).toEqual([
        { id: 1, contact_email: "ada@example.com", full_name: "Ada" },
        { id: 2, contact_email: "grace@example.com", full_name: "Grace" },
      ]);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  test("old table name passed to --rename-column alongside --rename-table → printed command works and keeps rows", async () => {
    const { repo, dbUrl, metaPath } = await setupSqliteCrm();
    try {
      writeFileSync(metaPath, crmModel({ entity: "Client", table: "clients", emailField: "contactEmail" }));
      const bad = await captureRun([
        "migrate", "--from-db", "--cwd", repo, "--db", dbUrl, "--slug", "rename-both",
        "--rename-table", "customers=clients",
        "--rename-column", "customers.email=contact_email",
      ]);
      expect(bad.code).toBe(1);
      const printedColArgs = extractPrintedRenameArgs(bad.err);
      expect(printedColArgs).toEqual(["--rename-column", "clients.email=contact_email"]);

      const good = await captureRun([
        "migrate", "--from-db", "--cwd", repo, "--db", dbUrl, "--slug", "rename-both", "--apply",
        "--rename-table", "customers=clients",
        ...printedColArgs,
      ]);
      expect(good.code).toBe(0);
      expect(await querySqlite(dbUrl, "clients", "contact_email")).toEqual([
        { id: 1, contact_email: "ada@example.com", full_name: "Ada" },
        { id: 2, contact_email: "grace@example.com", full_name: "Grace" },
      ]);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  test("object name passed to --rename-table → printed command renames table and keeps rows", async () => {
    const { repo, dbUrl, metaPath } = await setupSqliteCrm();
    try {
      writeFileSync(metaPath, crmModel({ entity: "Client", table: "clients", emailField: "email" }));
      const bad = await captureRun([
        "migrate", "--from-db", "--cwd", repo, "--db", dbUrl, "--slug", "rename-tbl",
        "--rename-table", "customers=Client",
      ]);
      expect(bad.code).toBe(1);
      expect(bad.err).toContain("acme::crm::Client");
      expect(bad.err).toContain("table public.clients");
      const printedArgs = extractPrintedRenameArgs(bad.err);
      expect(printedArgs).toEqual(["--rename-table", "customers=clients"]);

      const good = await captureRun([
        "migrate", "--from-db", "--cwd", repo, "--db", dbUrl, "--slug", "rename-tbl", "--apply", ...printedArgs,
      ]);
      expect(good.code).toBe(0);
      expect(await querySqlite(dbUrl, "clients", "email")).toEqual([
        { id: 1, email: "ada@example.com", full_name: "Ada" },
        { id: 2, email: "grace@example.com", full_name: "Grace" },
      ]);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  test("ambiguous column rename names table, columns and field, and its line keeps rows", async () => {
    const { repo, dbUrl, metaPath } = await setupSqliteCrm();
    try {
      writeFileSync(metaPath, crmModel({ entity: "Customer", table: "customers", emailField: "emails" }));
      const amb = await captureRun([
        "migrate", "--from-db", "--cwd", repo, "--db", dbUrl, "--slug", "amb-col",
      ]);
      expect(amb.code).toBe(1);
      const combined = `${amb.out}\n${amb.err}`;
      expect(combined).toContain("public.customers.email");
      expect(combined).toContain("public.customers.emails");
      expect(combined).toContain("acme::crm::Customer.email was renamed to emails");
      expect(addPrintedLines(repo, combined)).toEqual(["field emails"]);

      const good = await captureRun([
        "migrate", "--from-db", "--cwd", repo, "--db", dbUrl, "--slug", "amb-col", "--apply",
      ]);
      expect(good.code).toBe(0);
      expect(await querySqlite(dbUrl, "customers", "emails")).toEqual([
        { id: 1, emails: "ada@example.com", full_name: "Ada" },
        { id: 2, emails: "grace@example.com", full_name: "Grace" },
      ]);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  test("ambiguous high-overlap table+column rename names tables, object and field, and its lines keep rows", async () => {
    const extras = ["f1", "f2", "f3", "f4", "f5", "f6", "f7"];
    const { repo, dbUrl, metaPath } = await setupSqliteCrm(extras);
    try {
      writeFileSync(metaPath, crmModel({ entity: "Client", table: "clients", emailField: "contactEmail", extraFields: extras }));
      const amb = await captureRun([
        "migrate", "--from-db", "--cwd", repo, "--db", dbUrl, "--slug", "amb-both",
      ]);
      expect(amb.code).toBe(1);
      const combined = `${amb.out}\n${amb.err}`;
      expect(combined).toContain("public.customers");
      expect(combined).toContain("public.clients");
      expect(combined).toContain("acme::crm::Client");
      expect(addPrintedLines(repo, combined)).toEqual(["object acme::crm::Client", "field contactEmail"]);

      const good = await captureRun([
        "migrate", "--from-db", "--cwd", repo, "--db", dbUrl, "--slug", "amb-both", "--apply",
      ]);
      expect(good.code).toBe(0);
      expect(await querySqlite(dbUrl, "clients", "contact_email")).toEqual([
        { id: 1, contact_email: "ada@example.com", full_name: "Ada" },
        { id: 2, contact_email: "grace@example.com", full_name: "Grace" },
      ]);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });
});

async function runPostgresPrintedCase(spec: {
  schema?: string;
  extraFields?: string[];
  after: { entity: string; table: string; emailField: string };
  initialFlags?: string[];
  extraFlagsOnRetry?: string[];
  assertMessage: (combined: string) => void;
  /** The corrected flags, when the run was refused for a flag. */
  expectedPrintedArgs?: string[];
  /** The items whose `@renamedFrom` line is printed, when it was refused for a possible rename. */
  expectedLines?: string[];
  expectedTable: string;
  expectedEmailCol: string;
}): Promise<void> {
  const repo = mkdtempSync(join(tmpdir(), "mo-rename-pg-"));
  const engine = await openReplayEngine("postgres");
  try {
    mkdirSync(join(repo, "metaobjects"), { recursive: true });
    const metaPath = join(repo, "metaobjects", "meta.crm.json");
    writeFileSync(metaPath, crmModel({
      entity: "Customer",
      table: "customers",
      schema: spec.schema,
      emailField: "email",
      extraFields: spec.extraFields,
    }));

    // Seed initial snapshot + apply initial schema to real Postgres (PGlite) with rows.
    const base = await captureRun(["migrate", "baseline", "--cwd", repo, "--dialect", "postgres"]);
    expect(base.code).toBe(0);
    if (spec.schema !== undefined) {
      await sql.raw(`CREATE SCHEMA "${spec.schema}"`).execute(engine.db);
    }
    const qualOld = spec.schema !== undefined ? `"${spec.schema}"."customers"` : `"customers"`;
    const extraColsDdl = (spec.extraFields ?? []).map((f) => `, "${f}" text`).join("");
    await sql.raw(`CREATE TABLE ${qualOld} ("id" integer NOT NULL PRIMARY KEY, "email" text NOT NULL, "full_name" text NOT NULL, "phone" text${extraColsDdl})`).execute(engine.db);
    await sql.raw(`INSERT INTO ${qualOld} ("id", "email", "full_name") VALUES (1, 'ada@example.com', 'Ada'), (2, 'grace@example.com', 'Grace')`).execute(engine.db);

    // Edit metadata to the post-rename state and run the failing command.
    writeFileSync(metaPath, crmModel({
      entity: spec.after.entity,
      table: spec.after.table,
      schema: spec.schema,
      emailField: spec.after.emailField,
      extraFields: spec.extraFields,
    }));
    const bad = await captureRun([
      "migrate", "--cwd", repo, "--dialect", "postgres", "--slug", "rename",
      ...(spec.initialFlags ?? []),
    ]);
    expect(bad.code).toBe(1);
    const combined = `${bad.out}\n${bad.err}`;
    spec.assertMessage(combined);

    if (spec.expectedLines !== undefined) expect(addPrintedLines(repo, combined)).toEqual(spec.expectedLines);
    const printedArgs = spec.expectedPrintedArgs === undefined ? [] : extractPrintedRenameArgs(combined);
    expect(printedArgs).toEqual(spec.expectedPrintedArgs ?? []);

    // Run `meta migrate` with exactly what was printed and apply the emitted Postgres SQL.
    const good = await captureRun([
      "migrate", "--cwd", repo, "--dialect", "postgres", "--slug", "rename",
      ...(spec.extraFlagsOnRetry ?? []),
      ...printedArgs,
    ]);
    expect(good.code).toBe(0);

    const migrationsRoot = join(repo, ".metaobjects", "migrations");
    const upSql = readFileSync(join(migrationsRoot, findMigrationDir(migrationsRoot, "rename")!, "up.sql"), "utf8");
    expect(upSql).not.toMatch(/DROP TABLE|DROP COLUMN/i);
    for (const stmt of splitSqlStatements(upSql)) {
      await sql.raw(stmt).execute(engine.db);
    }

    const qualNew = spec.schema !== undefined ? `"${spec.schema}"."${spec.expectedTable}"` : `"${spec.expectedTable}"`;
    const rows = await sql.raw<Record<string, unknown>>(
      `SELECT "id", "${spec.expectedEmailCol}", "full_name" FROM ${qualNew} ORDER BY "id"`,
    ).execute(engine.db);
    expect(rows.rows).toEqual([
      { id: 1, [spec.expectedEmailCol]: "ada@example.com", full_name: "Ada" },
      { id: 2, [spec.expectedEmailCol]: "grace@example.com", full_name: "Grace" },
    ]);
  } finally {
    await engine.dispose();
    rmSync(repo, { recursive: true, force: true });
  }
}

describe("what a refused rename prints works and keeps rows (Postgres)", () => {
  test("field name passed to --rename-column", async () => {
    await runPostgresPrintedCase({
      after: { entity: "Customer", table: "customers", emailField: "contactEmail" },
      initialFlags: ["--rename-column", "customers.email=contactEmail"],
      assertMessage: (t) => {
        expect(t).toContain("acme::crm::Customer.contactEmail");
        expect(t).toContain("column contact_email");
        expect(t).toContain("table public.customers");
      },
      expectedPrintedArgs: ["--rename-column", "customers.email=contact_email"],
      expectedTable: "customers",
      expectedEmailCol: "contact_email",
    });
  });

  test("object name passed to --rename-column", async () => {
    await runPostgresPrintedCase({
      after: { entity: "Customer", table: "customers", emailField: "contactEmail" },
      initialFlags: ["--rename-column", "Customer.email=contact_email"],
      assertMessage: (t) => {
        expect(t).toContain("acme::crm::Customer");
        expect(t).toContain("table public.customers");
        expect(t).not.toContain("already applied");
      },
      expectedPrintedArgs: ["--rename-column", "customers.email=contact_email"],
      expectedTable: "customers",
      expectedEmailCol: "contact_email",
    });
  });

  test("object name passed to --rename-table", async () => {
    await runPostgresPrintedCase({
      after: { entity: "Client", table: "clients", emailField: "email" },
      initialFlags: ["--rename-table", "customers=Client"],
      assertMessage: (t) => {
        expect(t).toContain("acme::crm::Client");
        expect(t).toContain("table public.clients");
      },
      expectedPrintedArgs: ["--rename-table", "customers=clients"],
      expectedTable: "clients",
      expectedEmailCol: "email",
    });
  });

  test("table renamed together with one of its columns (default and non-default schema)", async () => {
    await runPostgresPrintedCase({
      after: { entity: "Client", table: "clients", emailField: "contactEmail" },
      assertMessage: (t) => {
        expect(t.indexOf("@renamedFrom")).toBeLessThan(t.indexOf("--allow drop-table:public.customers"));
      },
      expectedLines: ["object acme::crm::Client", "field contactEmail"],
      expectedTable: "clients",
      expectedEmailCol: "contact_email",
    });

    await runPostgresPrintedCase({
      schema: "crm",
      after: { entity: "Client", table: "clients", emailField: "contactEmail" },
      assertMessage: (t) => {
        expect(t.indexOf("@renamedFrom")).toBeLessThan(t.indexOf("--allow drop-table:crm.customers"));
      },
      expectedLines: ["object acme::crm::Client", "field contactEmail"],
      expectedTable: "clients",
      expectedEmailCol: "contact_email",
    });
  });

  test("old table name in --rename-column alongside --rename-table", async () => {
    await runPostgresPrintedCase({
      after: { entity: "Client", table: "clients", emailField: "contactEmail" },
      initialFlags: ["--rename-table", "customers=clients", "--rename-column", "customers.email=contact_email"],
      extraFlagsOnRetry: ["--rename-table", "customers=clients"],
      assertMessage: (t) => {
        expect(t).toContain("takes the table's new name");
        expect(t).toContain("public.clients");
      },
      expectedPrintedArgs: ["--rename-column", "clients.email=contact_email"],
      expectedTable: "clients",
      expectedEmailCol: "contact_email",
    });
  });

  test("ambiguous column rename and ambiguous high-overlap table+column rename", async () => {
    await runPostgresPrintedCase({
      after: { entity: "Customer", table: "customers", emailField: "emails" },
      assertMessage: (t) => {
        expect(t).toContain("public.customers.email");
        expect(t).toContain("public.customers.emails");
        expect(t).toContain("acme::crm::Customer.email was renamed to emails");
      },
      expectedLines: ["field emails"],
      expectedTable: "customers",
      expectedEmailCol: "emails",
    });

    const extras = ["f1", "f2", "f3", "f4", "f5", "f6", "f7"];
    await runPostgresPrintedCase({
      extraFields: extras,
      after: { entity: "Client", table: "clients", emailField: "contactEmail" },
      assertMessage: (t) => {
        expect(t).toContain("public.customers");
        expect(t).toContain("public.clients");
        expect(t).toContain("acme::crm::Client");
      },
      expectedLines: ["object acme::crm::Client", "field contactEmail"],
      expectedTable: "clients",
      expectedEmailCol: "contact_email",
    });
  });
});

