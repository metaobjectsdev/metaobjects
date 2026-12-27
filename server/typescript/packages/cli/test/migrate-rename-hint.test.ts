/**
 * A name the model CHANGED (title → summary) reaches `meta migrate` as a drop beside an add.
 * Dropping deletes the data, so the refusal leads with the one line of metadata that keeps it,
 * a `@renamedFrom` on the renamed item, and names the drop as what deletes it. Nothing is ever
 * asserted to be a rename: each possible pair is a question, and an item the project cannot
 * edit gets the rename flags instead.
 */
import { describe, test, expect, afterAll } from "bun:test";
import { mkdtemp, rm, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runBaseline, runOfflineGenerate, MIGRATE_HELP_TEXT } from "../src/commands/migrate.js";
import { formatMigrateResult, migrateResultToData, type MigrateResultShape } from "../src/lib/output.js";
import { blockedEntriesFor } from "../src/lib/allow.js";
import type { Change, TableDescriptor } from "@metaobjectsdev/migrate-ts";

const dirs: string[] = [];
afterAll(async () => { for (const d of dirs) await rm(d, { recursive: true, force: true }); });

const ENTITY = (col: string) => ({
  "metadata.root": {
    children: [{
      "object.entity": {
        name: "Issue",
        children: [
          { "field.long": { name: "id" } },
          { "field.string": { name: col, "@required": true, "@maxLength": 200 } },
          { "source.rdb": { name: "src", "@table": "issues" } },
          { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
        ],
      },
    }],
  },
});

async function write(root: string, col: string): Promise<void> {
  await writeFile(join(root, "metaobjects", "meta.issues.json"), JSON.stringify(ENTITY(col)), "utf8");
}

async function captureStderr(fn: () => Promise<number>): Promise<{ code: number; err: string }> {
  const lines: string[] = [];
  const orig = console.error;
  console.error = (...a: unknown[]) => { lines.push(a.map(String).join(" ")); };
  try {
    const code = await fn();
    return { code, err: lines.join("\n") };
  } finally {
    console.error = orig;
  }
}

const cfg = { dialect: "sqlite", outDir: "./.metaobjects/migrations", onAmbiguous: "abort", allow: [], renames: [], slug: "rename", dryRun: true } as const;

describe("meta migrate — a pairable drop+add recommends the declared rename first", () => {
  test("offline path prints the @renamedFrom line before --allow drop-column", async () => {
    const root = await mkdtemp(join(tmpdir(), "mts-rename-hint-"));
    dirs.push(root);
    await mkdir(join(root, "metaobjects"), { recursive: true });
    await write(root, "title");
    expect(await runBaseline({ ...cfg, dryRun: false, fromDb: false } as never, root)).toBe(0);
    await write(root, "summary");

    const { code, err } = await captureStderr(() => runOfflineGenerate(cfg as never, root));
    expect(code).toBe(1);
    expect(err).toBe([
      "public.issues.title would be dropped and public.issues.summary added.",
      "Nothing was written.",
      "",
      "If the field Issue.title was renamed to summary, add this",
      "to that field in metaobjects/meta.issues.json and run the same command again:",
      "",
      `    "@renamedFrom": { "name": "Issue.title" }`,
      "",
      "If the column and its data should be deleted:",
      "",
      "    --allow drop-column:public.issues.title",
    ].join("\n"));
  });

  const drop: Change = {
    kind: "drop-column", table: "issues", column: "title",
    restore: { name: "title", sqlType: { kind: "text" }, nullable: false },
    status: { state: "blocked", blockedReason: "destructive" },
  };
  const add: Change = {
    kind: "add-column", table: "issues",
    column: { name: "summary", sqlType: { kind: "text" }, nullable: false },
    status: { state: "allowed" },
  };
  const unrelated: Change = {
    kind: "drop-table", table: "legacy", status: { state: "blocked", blockedReason: "destructive" },
  };

  const result = (): MigrateResultShape => ({
    dialect: "sqlite", displayUrl: "file:x.db", changeCounts: { "drop-column": 1, "add-column": 1 },
    blocked: blockedEntriesFor([drop, unrelated], [drop, add, unrelated]),
    writtenPaths: [], dryRun: false,
  });

  test("text output (the --from-db / --db path) puts the rename ahead of the data-losing flag", () => {
    const out = formatMigrateResult(result(), { isTTY: false });
    expect(out).toContain("--rename-column issues.title=summary");
    expect(out.indexOf("--rename-column issues.title=summary")).toBeLessThan(out.indexOf("--allow drop-column"));
    expect(out).toMatch(/--allow drop-column[^\n]*(DELETES|deletes)/);
    // An unpaired blocked change keeps its plain allow hint.
    expect(out).toContain("--allow drop-table");
  });

  test("toon/json help lists the rename first", () => {
    const { help } = migrateResultToData(result());
    expect(help[0]).toContain("--rename-column issues.title=summary");
    expect(help[0]).toMatch(/--allow drop-column[^;]*(DELETES|deletes)/);
  });

  test("a non-default schema is spelled into the flag", () => {
    const d = { ...drop, schema: "app" } as Change;
    const a = { ...add, schema: "app" } as Change;
    const [e] = blockedEntriesFor([d], [d, a]);
    expect(e!.renameFlag).toBe("--rename-column app.issues.title=summary");
  });

  test("--help says drop-column deletes data and points at @renamedFrom", () => {
    expect(MIGRATE_HELP_TEXT).toMatch(/drop-column[\s\S]{0,200}@renamedFrom/);
  });

  test("--help uses database names for --rename-table and --rename-column", async () => {
    expect(MIGRATE_HELP_TEXT).toContain("database table names");
    expect(MIGRATE_HELP_TEXT).toContain("database table and column names");
    expect(MIGRATE_HELP_TEXT).not.toContain("name in the metadata");
  });
});

const MODEL = (entity: string, table: string, col: string, extraCols: string[] = []) => ({
  "metadata.root": {
    package: "acme::crm",
    children: [{
      "object.entity": {
        name: entity,
        children: [
          { "field.long": { name: "id" } },
          { "field.string": { name: col, "@required": true, "@maxLength": 200 } },
          ...extraCols.map((name) => ({ "field.string": { name, "@required": true, "@maxLength": 200 } })),
          { "source.rdb": { name: "src", "@table": table } },
          { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
        ],
      },
    }],
  },
});

async function writeModel(root: string, entity: string, table: string, col: string, extraCols: string[] = []): Promise<void> {
  await writeFile(join(root, "metaobjects", "meta.crm.json"), JSON.stringify(MODEL(entity, table, col, extraCols)), "utf8");
}

describe("meta migrate — table+column rename, field/object name refusal, and ambiguous output", () => {
  test("table renamed together with a column prints a line for each before --allow drop-table", async () => {
    const root = await mkdtemp(join(tmpdir(), "mts-table-col-rename-"));
    dirs.push(root);
    await mkdir(join(root, "metaobjects"), { recursive: true });
    await writeModel(root, "Customer", "customers", "email", ["fullName", "phone"]);
    expect(await runBaseline({ ...cfg, dryRun: false, fromDb: false } as never, root)).toBe(0);
    await writeModel(root, "Client", "clients", "contactEmail", ["fullName", "phone"]);

    const { code, err } = await captureStderr(() => runOfflineGenerate(cfg as never, root));
    expect(code).toBe(1);
    const objectAt = err.indexOf(`"@renamedFrom": { "name": "acme::crm::Customer" }`);
    const fieldAt = err.indexOf(`"@renamedFrom": { "name": "acme::crm::Customer.email" }`);
    expect(objectAt).toBeGreaterThan(0);
    expect(fieldAt).toBeGreaterThan(objectAt);
    expect(err.indexOf("--allow drop-table:public.customers")).toBeGreaterThan(fieldAt);
  });

  test("text and structured outputs put table+column rename ahead of --allow drop-table and carry non-default schema", () => {
    const oldT: TableDescriptor = {
      name: "customers",
      schema: "crm",
      columns: [
        { name: "id", sqlType: { kind: "integer", bits: 64 }, nullable: false },
        { name: "email", sqlType: { kind: "text" }, nullable: false },
        { name: "full_name", sqlType: { kind: "text" }, nullable: false },
        { name: "phone", sqlType: { kind: "text" }, nullable: false },
      ],
      indexes: [], foreignKeys: [], primaryKey: ["id"], checks: [],
    };
    const newT: TableDescriptor = {
      ...oldT,
      name: "clients",
      columns: [
        { name: "id", sqlType: { kind: "integer", bits: 64 }, nullable: false },
        { name: "contact_email", sqlType: { kind: "text" }, nullable: false },
        { name: "full_name", sqlType: { kind: "text" }, nullable: false },
        { name: "phone", sqlType: { kind: "text" }, nullable: false },
      ],
    };
    const changes: Change[] = [
      { kind: "create-table", table: newT, schema: "crm", status: { state: "allowed" } },
      { kind: "drop-table", table: "customers", schema: "crm", restore: oldT, status: { state: "blocked", blockedReason: "destructive" } },
    ];
    const blocked = blockedEntriesFor([changes[1]!], changes);
    expect(blocked[0]!.renameFlag).toBe("--rename-table crm.customers=clients --rename-column crm.clients.email=contact_email");

    const res: MigrateResultShape = {
      dialect: "postgres", displayUrl: "postgres://x", changeCounts: { "create-table": 1, "drop-table": 1 },
      blocked, writtenPaths: [], dryRun: false,
    };
    const out = formatMigrateResult(res, { isTTY: false });
    expect(out).toContain("If customers became clients and email became contact_email");
    expect(out).not.toContain("keep its data");
    expect(out.indexOf(blocked[0]!.renameFlag!)).toBeLessThan(out.indexOf("--allow drop-table"));
    const { help } = migrateResultToData(res);
    expect(help[0]).toContain("If customers became clients and email became contact_email");
    expect(help[0]).not.toContain("keep its data");
    expect(help[0]).toContain(blocked[0]!.renameFlag!);
    expect(help[0]).toMatch(/--allow drop-table[^;]*(DELETES|deletes) table customers/);
  });

  test("offline ambiguous column rename names table, columns, the full model field and its line", async () => {
    const root = await mkdtemp(join(tmpdir(), "mts-amb-col-"));
    dirs.push(root);
    await mkdir(join(root, "metaobjects"), { recursive: true });
    await writeModel(root, "Customer", "customers", "email");
    expect(await runBaseline({ ...cfg, dryRun: false, fromDb: false } as never, root)).toBe(0);
    await writeModel(root, "Customer", "customers", "emails");

    const { code, err } = await captureStderr(() => runOfflineGenerate(cfg as never, root));
    expect(code).toBe(1);
    expect(err).toContain("public.customers.email");
    expect(err).toContain("public.customers.emails");
    expect(err).toContain("If the field acme::crm::Customer.email was renamed to emails, add this");
    expect(err).toContain(`"@renamedFrom": { "name": "acme::crm::Customer.email" }`);
  });

  test("offline ambiguous table rename names both tables, the full model object and its line", async () => {
    const root = await mkdtemp(join(tmpdir(), "mts-amb-tbl-"));
    dirs.push(root);
    await mkdir(join(root, "metaobjects"), { recursive: true });
    await writeModel(root, "Customer", "customers", "email");
    expect(await runBaseline({ ...cfg, dryRun: false, fromDb: false } as never, root)).toBe(0);
    await writeModel(root, "Client", "clients", "email");

    const { code, err } = await captureStderr(() => runOfflineGenerate(cfg as never, root));
    expect(code).toBe(1);
    expect(err).toContain("public.customers");
    expect(err).toContain("public.clients");
    expect(err).toContain("If the object acme::crm::Customer was renamed to acme::crm::Client, add this");
    expect(err).toContain(`"@renamedFrom": { "name": "acme::crm::Customer" }`);
  });

  test("offline field name passed to --rename-column prints the full model field, column, table, and working flag", async () => {
    const root = await mkdtemp(join(tmpdir(), "mts-field-flag-"));
    dirs.push(root);
    await mkdir(join(root, "metaobjects"), { recursive: true });
    await writeModel(root, "Customer", "customers", "email");
    expect(await runBaseline({ ...cfg, dryRun: false, fromDb: false } as never, root)).toBe(0);
    await writeModel(root, "Customer", "customers", "contactEmail");

    const { code, err } = await captureStderr(() =>
      runOfflineGenerate({
        ...cfg,
        renames: [{ kind: "column", table: "customers", from: "email", to: "contactEmail" }],
      } as never, root),
    );
    expect(code).toBe(1);
    expect(err).toContain(`"contactEmail" is the field acme::crm::Customer.contactEmail`);
    expect(err).toContain("column contact_email");
    expect(err).toContain("table public.customers");
    expect(err).toContain("--rename-column customers.email=contact_email");
  });

  test("multiple rename flags refusal tells the caller to keep other rename flags", async () => {
    const root = await mkdtemp(join(tmpdir(), "mts-multi-flag-"));
    dirs.push(root);
    await mkdir(join(root, "metaobjects"), { recursive: true });
    await writeModel(root, "Customer", "customers", "email", ["fullName", "phone"]);
    expect(await runBaseline({ ...cfg, dryRun: false, fromDb: false } as never, root)).toBe(0);
    await writeModel(root, "Client", "clients", "contactEmail", ["fullName", "phone"]);

    const { code, err } = await captureStderr(() =>
      runOfflineGenerate({
        ...cfg,
        renames: [
          { kind: "table", from: "customers", to: "clients" },
          { kind: "column", table: "customers", from: "email", to: "contact_email" },
        ],
      } as never, root),
    );
    expect(code).toBe(1);
    expect(err).toContain("--rename-column clients.email=contact_email");
    expect(err).toContain("Replace the failing rename flag with --rename-column clients.email=contact_email and keep your other rename flags");
  });
});

type Field = { name: string; required?: boolean };
const SHARED: Field[] = ["a", "b", "c", "d", "e", "f", "g", "h"].map((name) => ({ name }));

const entityOf = (name: string, table: string, fields: Field[]) => ({
  "object.entity": {
    name,
    children: [
      { "field.long": { name: "id" } },
      ...fields.map((f) => ({
        "field.string": { name: f.name, "@maxLength": 200, ...(f.required ? { "@required": true } : {}) },
      })),
      { "source.rdb": { name: "src", "@table": table } },
      { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
    ],
  },
});

async function offlineRefusal(before: unknown[], after: unknown[]): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "mts-no-guess-"));
  dirs.push(root);
  await mkdir(join(root, "metaobjects"), { recursive: true });
  const save = (children: unknown[]) => writeFile(join(root, "metaobjects", "meta.crm.json"),
    JSON.stringify({ "metadata.root": { package: "acme::crm", children } }), "utf8");
  await save(before);
  expect(await runBaseline({ ...cfg, dryRun: false, fromDb: false } as never, root)).toBe(0);
  await save(after);
  const { code, err } = await captureStderr(() => runOfflineGenerate(cfg as never, root));
  expect(code).toBe(1);
  return err;
}

describe("meta migrate — no rename is asserted", () => {
  test("fax and website: only the table pair is asked about", async () => {
    const err = await offlineRefusal(
      [entityOf("Customer", "customers", [...SHARED, { name: "email", required: true }, { name: "fax" }])],
      [entityOf("Client", "clients", [...SHARED, { name: "website" }, { name: "contactEmail", required: true }])],
    );
    expect(err).toContain("If the object acme::crm::Customer was renamed to acme::crm::Client, add this");
    expect(err).not.toContain("Customer.fax");
    expect(err).not.toContain("Customer.email");
  });

  test("swapped first_nm and last_nm: every pair is a question", async () => {
    const err = await offlineRefusal(
      [entityOf("Person", "people", [{ name: "first_nm" }, { name: "last_nm" }])],
      [entityOf("Person", "people", [{ name: "last_name" }, { name: "first_name" }])],
    );
    for (const was of ["first_nm", "last_nm"]) {
      for (const now of ["first_name", "last_name"]) {
        expect(err).toContain(`If the field acme::crm::Person.${was} was renamed to ${now}, add this`);
      }
      expect(err).toContain(`--allow drop-column:public.people.${was}`);
    }
  });

  test("audit_log listed before customers does not claim clients", async () => {
    const err = await offlineRefusal(
      [entityOf("Customer", "customers", [...SHARED, { name: "email" }])],
      [entityOf("AuditLog", "audit_log", [{ name: "message" }]), entityOf("Client", "clients", [...SHARED, { name: "email" }])],
    );
    expect(err).toContain("If the object acme::crm::Customer was renamed to acme::crm::Client, add this");
    expect(err).not.toContain("AuditLog");
  });

  test("unrelated tables: a question about the table, none about the columns", async () => {
    const err = await offlineRefusal(
      [entityOf("AuditLog", "audit_log", [{ name: "message" }])],
      [entityOf("Invoice", "invoices", [{ name: "total" }])],
    );
    expect(err).toContain("If the object acme::crm::AuditLog was renamed to acme::crm::Invoice, add this");
    expect(err).not.toContain("AuditLog.message");
  });

  test("unrelated tables the project cannot edit: no rename command, the author chooses", () => {
    const column = (name: string) => ({ name, sqlType: { kind: "text" as const }, nullable: false });
    const table = (name: string, columns: ReturnType<typeof column>[]): TableDescriptor =>
      ({ name, columns, indexes: [], foreignKeys: [], primaryKey: ["id"], checks: [] });
    const changes: Change[] = [
      { kind: "create-table", table: table("invoices", [column("id"), column("total")]), status: { state: "allowed" } },
      {
        kind: "drop-table", table: "audit_log",
        restore: table("audit_log", [column("id"), column("message")]),
        status: { state: "blocked", blockedReason: "destructive" },
      },
    ];
    const blocked = blockedEntriesFor([changes[1]!], changes);
    expect(blocked[0]!.renameFlag).toBeUndefined();
    expect(blocked[0]!.renameChoices).toContain("Dropped tables: audit_log. Added tables: invoices.");
    expect(blocked[0]!.renameChoices).toContain("--rename-table <old>=<new>");

    const res: MigrateResultShape = {
      dialect: "sqlite", displayUrl: "file:x.db", changeCounts: { "create-table": 1, "drop-table": 1 },
      blocked, writtenPaths: [], dryRun: false,
    };
    const out = formatMigrateResult(res, { isTTY: false });
    expect(out).not.toContain("--rename-table audit_log=invoices");
    expect(out).toContain("--rename-table <old>=<new>");
    const { help } = migrateResultToData(res);
    expect(help[0]).not.toContain("--rename-table audit_log=invoices");
    expect(help[0]).toContain("--rename-table <old>=<new>");
  });

  test("blocked drop-table hint pairs no columns of mixed nullability", () => {
    const column = (name: string, nullable: boolean) => ({ name, sqlType: { kind: "text" as const }, nullable });
    const table = (name: string, columns: ReturnType<typeof column>[]): TableDescriptor =>
      ({ name, columns, indexes: [], foreignKeys: [], primaryKey: ["id"], checks: [] });
    const changes: Change[] = [
      {
        kind: "create-table",
        table: table("clients", [
          column("id", false), column("a", false), column("b", false), column("c", false),
          column("website", true), column("contact_email", false),
        ]),
        status: { state: "allowed" },
      },
      {
        kind: "drop-table", table: "customers",
        restore: table("customers", [
          column("id", false), column("a", false), column("b", false), column("c", false),
          column("email", false), column("fax", true),
        ]),
        status: { state: "blocked", blockedReason: "destructive" },
      },
    ];
    const [entry] = blockedEntriesFor([changes[1]!], changes);
    expect(entry!.renameFlag).toBe("--rename-table customers=clients");
    expect(entry!.renameCondition).toBe("if customers became clients");
    expect(entry!.renameNote).toContain("Dropped columns: email, fax. Added columns: website, contact_email.");
  });
});
