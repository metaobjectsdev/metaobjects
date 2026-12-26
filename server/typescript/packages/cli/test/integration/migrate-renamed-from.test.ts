// A rename written down in the model keeps its rows, and a forgotten one stops the run with a
// line that works exactly as printed. The line is taken from the command's own output and
// pasted into the file it names, in a JSON and in a YAML model, on SQLite and on Postgres.
import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "kysely";
import { run } from "../../src/index.js";
import { buildKyselyFromUrl } from "../../src/lib/kysely.js";

// Postgres is skipped when MIGRATE_TS_PG_URL is not set. It works in a database of its own.
const ADMIN_URL = process.env.MIGRATE_TS_PG_URL;
const PG_DATABASE = "mo_renamed_from_cli";
const PG_URL = ADMIN_URL ? Object.assign(new URL(ADMIN_URL), { pathname: `/${PG_DATABASE}` }).href : undefined;
const roots: string[] = [];
// Two migrations written in one second need different slugs.
let runs = 0;

async function queryAt(url: string, text: string) {
  const k = await buildKyselyFromUrl(url);
  try { return (await sql.raw(text).execute(k.db)).rows; } finally { await k.close(); }
}
beforeAll(async () => {
  if (ADMIN_URL === undefined) return;
  await queryAt(ADMIN_URL, `DROP DATABASE IF EXISTS ${PG_DATABASE}`);
  await queryAt(ADMIN_URL, `CREATE DATABASE ${PG_DATABASE}`);
});
afterAll(async () => {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
  if (ADMIN_URL !== undefined) await queryAt(ADMIN_URL, `DROP DATABASE IF EXISTS ${PG_DATABASE}`);
});

interface Model { object: string; field: string; table?: string; column?: string; objectLine?: string; fieldLine?: string; sourceLine?: string }

const FORMATS = {
  json: {
    file: "meta.crm.json",
    render: (m: Model) => `{ "metadata.root": { "package": "acme::crm", "children": [
  { "object.entity": {
    "name": "${m.object}",${m.objectLine ? `\n${m.objectLine},` : ""}
    "children": [
      { "source.rdb": {${m.sourceLine ? `\n${m.sourceLine},` : ""} ${m.table ? `"@table": "${m.table}"` : `"@kind": "table"`} } },
      { "field.long": { "name": "id" } },
      { "field.string": {
        "name": "${m.field}",${m.fieldLine ? `\n${m.fieldLine},` : ""}${m.column ? ` "@column": "${m.column}",` : ""}
        "@maxLength": 200 } },
      { "identity.primary": { "name": "pk", "@fields": ["id"] } }
    ] } }
] } }`,
  },
  yaml: {
    file: "meta.crm.yaml",
    render: (m: Model) => `metadata.root:
  package: acme::crm
  children:
    - object.entity:
        name: ${m.object}
    ${m.objectLine ?? ""}
        children:
          - source.rdb:
              ${m.table ? `table: ${m.table}` : "kind: table"}
          ${m.sourceLine ?? ""}
          - field.long:
              name: id
          - field.string:
              name: ${m.field}
              maxLength: 200
              ${m.column ? `column: ${m.column}` : ""}
          ${m.fieldLine ?? ""}
          - identity.primary:
              name: pk
              fields: [id]
`,
  },
} as const;

const DIALECTS = [
  { dialect: "sqlite", url: (root: string) => `file:${join(root, "local.db")}` },
  ...(PG_URL ? [{ dialect: "postgres", url: () => PG_URL }] : []),
] as const;

async function captured(args: string[]): Promise<{ exit: number; out: string; stdout: string }> {
  const lines: string[] = [];
  const stdout: string[] = [];
  const keep = (...a: unknown[]) => { lines.push(a.map(String).join(" ")); };
  const keepStdout = (...a: unknown[]) => { stdout.push(a.map(String).join(" ")); keep(...a); };
  const spies = [spyOn(console, "log").mockImplementation(keepStdout), spyOn(console, "error").mockImplementation(keep),
    spyOn(console, "warn").mockImplementation(keep)];
  try {
    return { exit: await run(args), out: lines.join("\n"), stdout: stdout.join("\n") };
  } finally {
    for (const s of spies) s.mockRestore();
  }
}

for (const { dialect, url } of DIALECTS) {
  for (const format of ["json", "yaml"] as const) {
    describe(`@renamedFrom through meta migrate, ${dialect}, ${format} model`, () => {
      const { file, render } = FORMATS[format];

      async function project(model: Model) {
        const root = mkdtempSync(join(tmpdir(), "mo-renamed-from-"));
        roots.push(root);
        mkdirSync(join(root, "metaobjects"));
        const db = url(root);
        const write = (m: Model) => writeFileSync(join(root, "metaobjects", file), render(m));
        const query = (text: string) => queryAt(db, text);
        if (dialect === "postgres") {
          await query("DROP SCHEMA public CASCADE");
          await query("CREATE SCHEMA public");
        }
        const migrate = (...extra: string[]) =>
          captured(["migrate", "--cwd", root, "--db", db, "--dialect", dialect, "--slug", `s${++runs}`, ...extra]);
        const offline = (...extra: string[]) =>
          captured(["migrate", "--cwd", root, "--dialect", dialect, "--slug", `s${++runs}`, ...extra]);
        write(model);
        const first = await migrate("--from-db", "--apply");
        expect(first.exit, first.out).toBe(0);
        const lastUp = () => {
          const dir = join(root, ".metaobjects", "migrations");
          return readFileSync(join(dir, readdirSync(dir).filter((d) => d.endsWith(`-s${runs}`))[0]!, "up.sql"), "utf8");
        };
        return { root, db, write, query, migrate, offline, lastUp };
      }

      const BEFORE: Model = { object: "Customer", field: "email" };
      const printed = (out: string): string[] => out.split("\n").filter((l) => l.startsWith('    "@renamedFrom"'));

      test("a forgotten field rename is refused, and the printed line keeps the rows", async () => {
        const p = await project(BEFORE);
        await p.query("INSERT INTO customers (id, email) VALUES (1, 'a@x.test')");
        p.write({ ...BEFORE, field: "contactEmail" });
        const refusal = `public.customers.email would be dropped and public.customers.contact_email added.
Nothing was written.

If the field acme::crm::Customer.email was renamed to contactEmail, add this
to that field in metaobjects/${file} and run the same command again:

    "@renamedFrom": { "name": "acme::crm::Customer.email" }

If the column and its data should be deleted:

    --allow drop-column:public.customers.email`;
        for (const go of [p.offline, () => p.migrate("--from-db", "--apply")]) {
          const refused = await go();
          expect(refused.exit).toBe(1);
          expect(refused.out).toContain(refusal);
        }

        const [line] = printed((await p.offline()).out);
        p.write({ ...BEFORE, field: "contactEmail", fieldLine: line! });
        const done = await p.migrate("--from-db", "--apply");
        expect(done.exit, done.out).toBe(0);
        expect(p.lastUp()).toContain("RENAME COLUMN");
        expect(await p.query("SELECT contact_email FROM customers")).toEqual([{ contact_email: "a@x.test" }]);

        // Renamed once more: the printed line replaces the one that is there, with both names.
        p.write({ ...BEFORE, field: "mail", fieldLine: line! });
        const again = await p.offline();
        expect(again.exit, again.out).toBe(1);
        expect(printed(again.out)).toEqual([
          '    "@renamedFrom": { "name": "acme::crm::Customer.contactEmail, acme::crm::Customer.email" }']);
        p.write({ ...BEFORE, field: "mail", fieldLine: printed(again.out)[0]! });
        const second = await p.migrate("--from-db", "--apply");
        expect(second.exit, second.out).toBe(0);
        expect(await p.query("SELECT mail FROM customers")).toEqual([{ mail: "a@x.test" }]);
      });

      test("the printed --allow deletes that column and no other", async () => {
        const p = await project(BEFORE);
        p.write({ ...BEFORE, field: "contactEmail" });
        const done = await p.offline("--allow", "drop-column:public.customers.email");
        expect(done.exit, done.out).toBe(0);
        expect(p.lastUp()).toContain("DROP COLUMN");
        p.write({ ...BEFORE, field: "third" });
        expect((await p.offline("--allow", "drop-column:public.customers.email")).exit).toBe(1);
      });

      test("a renamed object: the printed line keeps the table's rows", async () => {
        const p = await project(BEFORE);
        await p.query("INSERT INTO customers (id, email) VALUES (1, 'a@x.test')");
        p.write({ ...BEFORE, object: "Client" });
        const refused = await p.offline();
        expect(refused.exit).toBe(1);
        expect(refused.out).toContain("public.customers would be dropped and public.clients added.");
        expect(refused.out).toContain("--allow drop-table:public.customers");
        expect(printed(refused.out)).toEqual(['    "@renamedFrom": { "name": "acme::crm::Customer" }']);
        p.write({ ...BEFORE, object: "Client", objectLine: printed(refused.out)[0]! });
        const done = await p.migrate("--from-db", "--apply");
        expect(done.exit, done.out).toBe(0);
        expect(await p.query("SELECT email FROM clients")).toEqual([{ email: "a@x.test" }]);
      });

      test("a renamed column and table of the same field and object need no line", async () => {
        const p = await project(BEFORE);
        await p.query("INSERT INTO customers (id, email) VALUES (1, 'a@x.test')");
        p.write({ ...BEFORE, table: "people", column: "e_mail" });
        const done = await p.migrate("--from-db", "--apply");
        expect(done.exit, done.out).toBe(0);
        expect(await p.query("SELECT e_mail FROM people")).toEqual([{ e_mail: "a@x.test" }]);
      });

      test("without the committed schema file, the column key is printed and works", async () => {
        const p = await project(BEFORE);
        await p.query("INSERT INTO customers (id, email) VALUES (1, 'a@x.test')");
        rmSync(join(p.root, ".metaobjects", "migrations", `.schema.${dialect}.json`));
        p.write({ ...BEFORE, field: "contactEmail" });
        const refused = await p.migrate("--from-db", "--apply");
        expect(refused.exit).toBe(1);
        expect(printed(refused.out)).toEqual(['    "@renamedFrom": { "column": "public.customers.email" }']);
        p.write({ ...BEFORE, field: "contactEmail", fieldLine: printed(refused.out)[0]! });
        const done = await p.migrate("--from-db", "--apply");
        expect(done.exit, done.out).toBe(0);
        expect(await p.query("SELECT contact_email FROM customers")).toEqual([{ contact_email: "a@x.test" }]);
      });

      test("verify --db says whether that database still needs each old name", async () => {
        const p = await project(BEFORE);
        const verify = () => captured(["verify", "--cwd", p.root, "--db", p.db, "--dialect", dialect]);
        p.write({ ...BEFORE, field: "contactEmail", fieldLine: '    "@renamedFrom": { "name": "acme::crm::Customer.email" }' });
        const before = await verify();
        expect(before.exit, before.out).toBe(1);
        expect(before.out).toContain("@renamedFrom of acme::crm::Customer.contactEmail (name: acme::crm::Customer.email)");
        expect(before.out).toContain("still needs it; meta migrate renames it there.");
        expect((await p.migrate("--from-db", "--apply")).exit).toBe(0);
        const after = await verify();
        expect(after.exit, after.out).toBe(0);
        expect(after.out).toContain("does not need it.");
      });

      test("baseline --from-db records the model items, so the next rename needs no database key", async () => {
        const p = await project(BEFORE);
        rmSync(join(p.root, ".metaobjects", "migrations", `.schema.${dialect}.json`));
        const base = await captured(["migrate", "baseline", "--from-db", "--cwd", p.root, "--db", p.db, "--dialect", dialect]);
        expect(base.exit, base.out).toBe(0);
        p.write({ ...BEFORE, field: "contactEmail" });
        expect(printed((await p.offline()).out)).toEqual(['    "@renamedFrom": { "name": "acme::crm::Customer.email" }']);
      });

      test("a renamed name no tool here changes is said by migrate and by verify, and fails neither", async () => {
        const p = await project(BEFORE);
        p.write({ ...BEFORE, objectLine: '    "@collectionName": "clientList",\n    "@renamedFrom": { "collectionName": "customerList" }'
          .replace(format === "yaml" ? /,\n/ : /$^/, "\n    ") });
        const says = 'acme::crm::Customer @collectionName was renamed from "customerList" to "clientList". '
          + "MetaObjects has no tool that renames an object.entity @collectionName. Nothing was changed.";
        const migrated = await captured(["migrate", "--cwd", p.root, "--dialect", dialect]);
        expect(migrated.exit, migrated.out).toBe(0);
        expect(migrated.out).toContain(says);
        const verified = await captured(["verify", "--cwd", p.root]);
        expect(verified.out).toContain(`WARN_RENAMED_FROM_NOT_APPLIED [acme::crm::Customer]: ${says}`);
        expect(verified.exit, verified.out).toBe(0);
        const structured = await captured(["verify", "--cwd", p.root, "--format", "json"]);
expect(JSON.parse(structured.stdout).renames.rows).toEqual([
          { code: "WARN_RENAMED_FROM_NOT_APPLIED", path: "acme::crm::Customer", severity: "warn", source: "lint", message: says },
        ]);
      });

      test("meta schema --as json lists the former database names", async () => {
        const p = await project(BEFORE);
        p.write({ ...BEFORE, object: "Client", field: "mail",
          objectLine: '    "@renamedFrom": { "name": "acme::crm::Customer" }',
          fieldLine: '    "@renamedFrom": { "name": "acme::crm::Customer.email", "column": "public.customers.e_mail" }' });
        const out = await captured(["schema", "--cwd", p.root, "--dialect", dialect, "--as", "json", "--out", join(p.root, "out.json")]);
        expect(out.exit, out.out).toBe(0);
        const table = JSON.parse(readFileSync(join(p.root, "out.json"), "utf8")).snapshot.tables[0];
        expect(table.formerNames).toEqual(["public.customers"]);
        expect(table.columns.find((c: { name: string }) => c.name === "mail").formerNames)
          .toEqual(["public.customers.e_mail", "public.clients.email"]);
        expect(table.columns.find((c: { name: string }) => c.name === "id").formerNames).toBeUndefined();
      });
    });
  }
}
