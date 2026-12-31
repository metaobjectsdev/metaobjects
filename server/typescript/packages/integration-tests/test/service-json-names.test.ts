// The GENERATED service (ADR-0067 layer 4) on a model whose every field carries a `@jsonName`
// different from its name (ADR-0079): a row outside the query holds the JSON names, the tables and
// views keep the field names, and every operation answers as it does without the attribute. SQLite
// (bun:sqlite); the MySQL key read-back runs the runtime against mysql2's `$returningId` contract.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { runGen, defineConfig } from "@metaobjectsdev/codegen-ts";
import { contractTypes, entityFile, serviceFile } from "@metaobjectsdev/codegen-ts/generators";
import { insertRow } from "@metaobjectsdev/runtime-ts/service";
import { applyNearestNaming, loadMetadataFile } from "../src/load-metadata.ts";

const named = (subType: string, name: string, jsonName: string, extra: Record<string, unknown> = {}) => ({
  [`field.${subType}`]: { name, "@jsonName": jsonName, ...extra },
});
const source = (table: string) => ({ "source.rdb": { "@table": table } });
const idField = named("long", "id", "@id");
const owner = (extra: Record<string, unknown> = {}) => named("long", "orgId", "owner-org", extra);
const primary = { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } };
const reference = (name: string, field: string, target: string) => ({
  "identity.reference": { name, "@fields": [field], "@references": target },
});
const move = (name: string, from: string, to: string, extra: Record<string, unknown> = {}) => ({
  "transition.action": { name, "@from": [from], "@to": to, "@public": true, ...extra },
});
const command = (name: string, input: string, method: string, path: string, extra: Record<string, unknown> = {}) => ({
  "operation.command": {
    name,
    "@inputRef": input,
    "@transitions": ["finish"],
    "@public": true,
    ...extra,
    children: [{ "binding.rest": { "@method": method, "@path": path } }],
  },
});

const MODEL = {
  "metadata.root": {
    package: "acme::jn",
    children: [
      { "object.value": { name: "Place", children: [{ "field.string": { name: "city", "@maxLength": 40 } }] } },
      { "object.entity": { name: "Org", children: [source("orgs"), idField, named("string", "name", "org-name"), primary] } },
      {
        "object.entity": {
          name: "Role",
          children: [source("roles"), idField, owner(), named("string", "name", "role-name", { "@required": true }), primary, reference("fkOrg", "orgId", "Org")],
        },
      },
      {
        "object.entity": {
          name: "Task",
          children: [
            source("tasks"),
            idField,
            owner({ "@required": true }),
            named("long", "roleId", "role-ref", { "@required": true }),
            named("string", "title", "task-title", { "@required": true }),
            {
              "field.enum": {
                name: "status",
                "@jsonName": "task-status",
                "@values": ["ready", "doing", "done"],
                "@default": "ready",
                children: [
                  move("start", "ready", "doing", { "@condition": { op: "isNotNull", arg: { field: "title" } } }),
                  move("finish", "doing", "done"),
                ],
              },
            },
            { "field.object": { name: "home", "@objectRef": "Place", "@storage": "flattened" } },
            primary,
            reference("fkOrg", "orgId", "Org"),
            reference("fkRole", "roleId", "Role"),
          ],
        },
      },
      {
        "object.entity": {
          name: "Document",
          "@discriminator": "kind",
          children: [
            source("documents"),
            idField,
            owner({ "@required": true }),
            named("enum", "kind", "doc-kind", { "@values": ["Email", "Sms"] }),
            named("string", "title", "doc-title", { "@required": true }),
            primary,
            reference("fkOrg", "orgId", "Org"),
          ],
        },
      },
      {
        "object.entity": {
          name: "Email",
          extends: "Document",
          "@discriminatorValue": "Email",
          children: [named("string", "subject", "mail-subject")],
        },
      },
      {
        "object.entity": { name: "Sms", extends: "Document", "@discriminatorValue": "Sms", children: [{ "field.string": { name: "subject" } }] },
      },
      {
        "object.projection": {
          name: "TaskSummary",
          children: [
            { "source.rdb": { "@kind": "view", "@view": "v_task_summary" } },
            { "field.long": { name: "id", extends: "Task.id", "@filterable": true, "@sortable": true } },
            { "field.long": { name: "orgId", extends: "Task.orgId" } },
            { "field.string": { name: "title", extends: "Task.title" } },
            { "identity.primary": { name: "pk", extends: "Task.pk" } },
          ],
        },
      },
      {
        "object.value": {
          name: "FinishInput",
          children: [
            { "field.long": { name: "taskId", extends: "Task.id", "@jsonName": "task-ref" } },
            named("string", "title", "new-title", { "@required": true }),
          ],
        },
      },
      {
        "object.value": {
          name: "FinishManyInput",
          children: [{ "field.long": { name: "taskIds", isArray: true, extends: "Task.id", "@jsonName": "task-ids", "@required": true } }],
        },
      },
      {
        "api.operational": {
          name: "Desk",
          children: [
            command("finishTask", "FinishInput", "PUT", "/tasks/{id}/finish", { "@outputRef": "Task" }),
            command("finishTasks", "FinishManyInput", "POST", "/tasks/finish"),
          ],
        },
      },
    ],
  },
};

const CONFIG = {
  schema_version: 1,
  naming: { columns: "literal" },
  tenancy: { tenant: "acme::jn::Org", sharedDefaults: ["acme::jn::Role"] },
};

const DDL = [
  "CREATE TABLE orgs (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT)",
  "CREATE TABLE roles (id INTEGER PRIMARY KEY AUTOINCREMENT, orgId INTEGER, name TEXT NOT NULL)",
  "CREATE TABLE tasks (id INTEGER PRIMARY KEY AUTOINCREMENT, orgId INTEGER NOT NULL, roleId INTEGER NOT NULL, title TEXT NOT NULL, status TEXT DEFAULT 'ready', home_city TEXT)",
  "CREATE TABLE documents (id INTEGER PRIMARY KEY AUTOINCREMENT, orgId INTEGER NOT NULL, kind TEXT, title TEXT NOT NULL, subject TEXT)",
  "CREATE VIEW v_task_summary AS SELECT id, orgId, title FROM tasks",
  "INSERT INTO orgs (id, name) VALUES (1, 'mine'), (2, 'theirs')",
  "INSERT INTO roles (id, orgId, name) VALUES (1, NULL, 'built-in'), (2, 2, 'theirs')",
];

type Row = Record<string, unknown>;
type Result = { ok: boolean; status?: number; error?: { error: string }; value?: unknown };
type Service = Record<string, (...args: unknown[]) => Promise<Result>>;

const here = dirname(fileURLToPath(import.meta.url));
const events: Row[] = [];
const bodyInputs: Row[] = [];
let tmp: string;
let sqlite: Database;
let service: Service;

const actor = { actor: { org: 1 } };
async function value(run: Promise<Result>): Promise<Row> {
  const r = await run;
  if (!r.ok) throw new Error(JSON.stringify(r));
  return r.value as Row;
}

beforeAll(async () => {
  const genTmpRoot = join(here, "..", ".gen-tmp");
  mkdirSync(genTmpRoot, { recursive: true });
  tmp = mkdtempSync(join(genTmpRoot, "service-json-names-"));
  mkdirSync(join(tmp, ".metaobjects"));
  writeFileSync(join(tmp, ".metaobjects", "config.json"), JSON.stringify(CONFIG), "utf8");
  writeFileSync(join(tmp, "meta.json"), JSON.stringify(MODEL), "utf8");
  const out = join(tmp, "gen");
  await runGen({
    config: defineConfig({ outDir: out, extStyle: "none", dialect: "sqlite", generators: [entityFile(), contractTypes(), serviceFile()] }),
    metadata: applyNearestNaming(await loadMetadataFile(join(tmp, "meta.json")), tmp),
  });
  const mod = (await import(pathToFileURL(join(out, "acme/jn/service/index.ts")).href)) as {
    createJnService: (deps: Record<string, unknown>) => Service;
  };
  sqlite = new Database(":memory:");
  for (const statement of DDL) sqlite.run(statement);
  service = mod.createJnService({
    db: drizzle(sqlite),
    tenantOf: (a: { org: number }) => a.org,
    policy: { allows: () => true },
    events: { onWrite: (e: Row) => void events.push(e) },
    bodies: {
      finishTask: (input: Row) => (bodyInputs.push(input), "finish"),
      finishTasks: () => "finish",
    },
  });
});

afterAll(() => {
  sqlite?.close();
  rmSync(tmp, { recursive: true, force: true });
});

describe("the generated service on a model whose fields are all renamed in JSON", () => {
  test("a tenant changes its own shared-defaults row and no built-in one", async () => {
    const own = await value(service["createRole"]!({ "role-name": "own" }, actor));
    expect(own).toMatchObject({ "owner-org": 1, "role-name": "own" });
    expect(await value(service["updateRole"]!(own["@id"], { "role-name": "renamed" }, actor))).toMatchObject({ "role-name": "renamed" });
    expect(await service["updateRole"]!(1, { "role-name": "mine now" }, actor)).toMatchObject({ ok: false, status: 403 });
  });

  test("a create checks its references and starts its lifecycle", async () => {
    const task = await value(service["createTask"]!({ "role-ref": 1, "task-title": "a", homeCity: "Oslo" }, actor));
    expect(task).toMatchObject({ "@id": 1, "owner-org": 1, "role-ref": 1, "task-status": "ready", homeCity: "Oslo" });
    expect(events.at(-1)).toMatchObject({ kind: "create", key: 1 });
    expect(await service["createTask"]!({ "role-ref": 2, "task-title": "b" }, actor)).toMatchObject({ ok: false, status: 409 });
  });

  test("a transition moves the row once, and its event names the state it left", async () => {
    expect(await value(service["startTask"]!(1, actor))).toMatchObject({ "task-status": "doing" });
    expect(events.at(-1)).toMatchObject({ kind: "transition", key: 1, lifecycle: "task-status", from: "ready", to: "doing" });
    expect(await service["startTask"]!(1, actor)).toMatchObject({ ok: false, status: 409, error: { error: "invalid_transition" } });
    expect(await service["updateTask"]!(1, { "task-status": "ready" }, actor)).toMatchObject({ ok: false, error: { error: "state_managed" } });
    expect(await value(service["updateTask"]!(1, { "task-title": "renamed" }, actor))).toMatchObject({ "task-title": "renamed" });
    expect(events.at(-1)).toMatchObject({ kind: "update", key: 1 });
  });

  test("a declared command takes the key into its input and moves each row it names", async () => {
    expect(await value(service["finishTask"]!(1, { "new-title": "done" }, actor))).toMatchObject({ "@id": 1, "task-status": "done" });
    expect(bodyInputs.at(-1)).toEqual({ "task-ref": 1, "new-title": "done" });
    expect(events.at(-1)).toMatchObject({ kind: "transition", key: 1, from: "doing" });
    await value(service["createTask"]!({ "role-ref": 1, "task-title": "second" }, actor));
    await value(service["startTask"]!(2, actor));
    expect((await service["finishTasks"]!({ "task-ids": [2] }, actor)).ok).toBe(true);
    expect(events.at(-1)).toMatchObject({ kind: "transition", key: 2, from: "doing" });
  });

  test("a projection lists and gets the same keys", async () => {
    const row = { "@id": 1, "owner-org": 1, "task-title": "renamed" };
    expect(await value(service["getTaskSummary"]!(1, actor))).toEqual(row);
    const page = await value(service["listTaskSummaries"]!({ sort: "@id:asc" }, actor));
    expect((page["rows"] as Row[])[0]).toEqual(row);
  });

  test("a delete tells the key", async () => {
    expect((await service["deleteTask"]!(2, actor)).ok).toBe(true);
    expect(events.at(-1)).toMatchObject({ kind: "delete", key: 2 });
  });

  test("subtypes that share a column each keep their value in the base's list", async () => {
    await value(service["createEmail"]!({ "doc-title": "e", "mail-subject": "hi" }, actor));
    await value(service["createSms"]!({ "doc-title": "s", subject: "yo" }, actor));
    const rows = (await value(service["listDocuments"]!({}, actor)))["rows"] as Row[];
    expect(rows).toMatchObject([
      { "doc-kind": "Email", "mail-subject": "hi" },
      { "doc-kind": "Sms", subject: "yo" },
    ]);
  });
});

test("MySQL reads a renamed key back by its column", async () => {
  const notes = sqliteTable("notes", { id: integer("id").primaryKey(), title: text("title") });
  const memory = new Database(":memory:");
  memory.run("CREATE TABLE notes (id INTEGER PRIMARY KEY, title TEXT)");
  const db = drizzle(memory);
  const mysql = {
    insert: () => ({ values: (v: { title: string }) => ({ $returningId: async () => db.insert(notes).values(v).returning({ id: notes.id }) }) }),
    select: () => db.select(),
  };
  const columnMap = { fields: { "@id": "id" } };
  expect(await insertRow(mysql, notes, { title: "generated" }, "mysql", "@id", columnMap)).toEqual({ "@id": 1, title: "generated" });
  expect(await insertRow(mysql, notes, { "@id": 9, title: "assigned" }, "mysql", "@id", columnMap)).toEqual({ "@id": 9, title: "assigned" });
  memory.close();
});
