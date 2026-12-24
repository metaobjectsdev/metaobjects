// The schema the `audit` library produces, on the engines `meta migrate` writes for, under both
// column namings. A row is inserted and read back through the view, because a view over a jsonb
// column and the check on `action` are only proven on an engine.
import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { buildProjectionViews } from "@metaobjectsdev/codegen-ts";
import { type MetaData, MetaDataLoader } from "@metaobjectsdev/metadata";
import { librarySources } from "@metaobjectsdev/metadata/library";
import { buildExpectedSchema, diff, emit } from "@metaobjectsdev/migrate-ts";
import { startPostgres, type RunningPg } from "../src/postgres-container.ts";
import { executeSql, queryRows } from "../src/postgres-sql.ts";

setDefaultTimeout(120_000);

type Dialect = "sqlite" | "postgres";
type Naming = "snake_case" | "literal";
interface Db {
  exec(text: string): Promise<void>;
  rows(text: string): Promise<Record<string, unknown>[]>;
  close(): Promise<void>;
}

let pg: RunningPg;
beforeAll(async () => { pg = await startPostgres(); });
afterAll(async () => { await pg?.stop(); });

async function open(dialect: Dialect): Promise<Db> {
  if (dialect === "sqlite") {
    const db = new Database(":memory:");
    return {
      exec: async (text) => { db.exec(text); },
      rows: async (text) => db.query(text).all() as Record<string, unknown>[],
      close: async () => { db.close(); },
    };
  }
  await executeSql(pg.connectionUri, "DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
  return {
    exec: (text) => executeSql(pg.connectionUri, text),
    rows: (text) => queryRows(pg.connectionUri, text),
    close: async () => {},
  };
}

async function schemaOf(layer: string, dialect: Dialect, naming: Naming) {
  const { root, errors } = await new MetaDataLoader({ strict: true }).load(librarySources([layer]));
  expect(errors).toEqual([]);
  // The project's naming, stamped on the root as the config loader does.
  (root as MetaData & { physicalNaming: unknown }).physicalNaming = { columns: naming, tables: "snake_case" };
  const expected = buildExpectedSchema(root, { dialect, views: buildProjectionViews(root, { dialect }) });
  const { changes } = await diff({ expected, actual: { tables: [], views: [] }, dialect });
  return { expected, changes };
}

for (const dialect of ["sqlite", "postgres"] as const) {
  describe(`the audit library on ${dialect}`, () => {
    test("`audit` alone changes no schema", async () => {
      expect((await schemaOf("audit", dialect, "snake_case")).changes).toEqual([]);
    });

    for (const naming of ["snake_case", "literal"] as const satisfies readonly Naming[]) {
      test(`\`audit/db\` adds one table and one view, ${naming} columns`, async () => {
        const { expected, changes } = await schemaOf("audit/db", dialect, naming);
        // Nothing of `iam`: no other table, and no key onto one.
        expect(expected.tables.map((t) => t.name)).toEqual(["audit_entry"]);
        expect(expected.tables[0]!.foreignKeys).toEqual([]);
        expect(expected.tables[0]!.indexes).toHaveLength(4);
        expect((expected.views ?? []).map((v) => v.name)).toEqual(["audit_record"]);

        const column = (field: string): string =>
          naming === "snake_case" ? field.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`) : field;
        const db = await open(dialect);
        const insert = (row: Record<string, string>) =>
          db.exec(`INSERT INTO "audit_entry" (${Object.keys(row).map((f) => `"${column(f)}"`).join(", ")}) VALUES (${
            Object.values(row).map((v) => `'${v}'`).join(", ")})`);
        try {
          await db.exec(emit(changes, { dialect, expectedSchema: expected }).up);
          const entry = {
            id: "00000000-0000-4000-8000-000000000001", occurredAt: "2030-01-01T00:00:00Z", actorKind: "user",
            objectName: "acme::Order", recordKey: "7", action: "update",
            valuesBefore: '{"title":"One"}', valuesAfter: '{"title":"Two"}',
          };
          await insert(entry);
          const [row] = await db.rows(`SELECT * FROM "audit_record"`);
          const read = (field: string) => {
            const v = row![column(field)];
            return typeof v === "string" && v.startsWith("{") ? JSON.parse(v) : v;
          };
          expect([read("actorKind"), read("recordKey"), read("organisationId"), read("reason")]).toEqual(["user", "7", null, null]);
          expect([read("valuesBefore"), read("valuesAfter")]).toEqual([{ title: "One" }, { title: "Two" }]);
          await expect(insert({ ...entry, id: "00000000-0000-4000-8000-000000000002", action: "read" })).rejects.toThrow();
        } finally {
          await db.close();
        }
      });
    }
  });
}
