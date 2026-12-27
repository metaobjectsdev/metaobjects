/**
 * Fixed rows on real databases: the 18 samples of the approved design, on Postgres, SQLite and
 * D1's local runtime. Every script runs twice, and the second run changes nothing.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { InMemoryStringSource, MetaDataLoader, type MetaData } from "@metaobjectsdev/metadata";
import {
  buildExpectedSchema, isRowsFileError, planRowsMigration, readRows, verifyRows,
  type Dialect, type RowsFile, type RowsPlan, type RowsRecords, type SchemaSnapshot,
} from "@metaobjectsdev/migrate-ts";
import { parseRowsText } from "@metaobjectsdev/sdk";
import { createTables, d1Engine, postgresEngine, sqliteEngine, type Database, type Engine } from "../src/fixed-rows/engines.ts";
import { SAMPLES, type Sample } from "../src/fixed-rows/samples.ts";
import { shopModel, type OrderReference } from "../src/fixed-rows/shop-model.ts";

type Files = Record<string, string>;
interface Shop { root: MetaData; expected: SchemaSnapshot; dialect: Dialect }

const TIMEOUT = 120_000;

async function shop(dialect: Dialect, orders?: OrderReference): Promise<Shop> {
  const loaded = await new MetaDataLoader().load([new InMemoryStringSource(shopModel(orders))]);
  expect(loaded.errors).toEqual([]);
  return { root: loaded.root, expected: buildExpectedSchema(loaded.root, { dialect }), dialect };
}

const read = ({ root, expected, dialect }: Shop, files: Files): RowsPlan => readRows({
  root, expected, dialect,
  files: Object.entries(files).map(([file, text]): RowsFile => {
    const format = file.endsWith(".json") ? "json" : "yaml";
    return { file, format, data: parseRowsText(text, format) };
  }),
});

const migration = (model: Shop, files: Files, previous?: RowsRecords): { script: string; records: RowsRecords } => {
  const { statements, records } = planRowsMigration({ plan: read(model, files), previous });
  return { script: statements.join("\n"), records };
};

function refusal(run: () => unknown): string {
  try {
    run();
  } catch (err) {
    if (isRowsFileError(err)) return err.message;
    throw err;
  }
  throw new Error("nothing was refused");
}

const verify = (model: Shop, db: Database, files: Files) =>
  verifyRows({ plan: read(model, files), query: (q) => db.query(q), maxStatementBytes: 90_000 });

const lines = async (db: Database, query: string): Promise<string[]> =>
  (await db.query(query)).map((r) => Object.values(r).map(String).join("|"));

/** Every row of every table, to see that a run changed nothing. */
async function everything(model: Shop, db: Database): Promise<string> {
  const out: string[] = [];
  for (const t of model.expected.tables) {
    out.push(t.name, ...(await db.query(`SELECT * FROM "${t.name}"`)).map((r) => JSON.stringify(r)).sort());
  }
  return out.join("\n");
}

/** The database a sample starts from, and the files and the record that are there with it. */
async function before(model: Shop, db: Database | undefined, sample: Sample): Promise<{ files: Files; records?: RowsRecords }> {
  if (db !== undefined) await db.migrate(await createTables(model.expected, model.dialect));
  let files: Files = {};
  let records: RowsRecords | undefined;
  for (const number of sample.loaded) {
    files = { ...files, ...SAMPLES.find((s) => s.number === number)!.files };
    const next = migration(model, files, records);
    if (db !== undefined) await db.migrate(next.script);
    records = next.records;
  }
  if (db !== undefined) for (const statement of sample.seed) await db.migrate(`${statement};`);
  return { files, ...(records !== undefined ? { records } : {}) };
}

/** Blank lines apart, which the page leaves out. */
const packed = (text: string): string => text.split("\n").filter((l) => l.trim() !== "").join("\n");

describe("fixed rows: what meta migrate writes for the samples", () => {
  let model: Shop;
  beforeAll(async () => { model = await shop("postgres"); });

  for (const sample of SAMPLES) {
    test(`${sample.number}. ${sample.title}`, async () => {
      const { files, records } = await before(model, undefined, sample);
      const run = () => migration(model, { ...files, ...sample.files }, records);
      if (sample.refused !== undefined) expect(refusal(run)).toContain(sample.refused);
      else expect(packed(run().script)).toBe(packed(sample.script!));
    });
  }

  test("9. without its key: line it stops with the lines to choose from", () => {
    const files = { "rows/PaymentMethod.yaml": SAMPLES[8]!.files["rows/PaymentMethod.yaml"]!.replace("  key: paymentByCode\n", "") };
    expect(refusal(() => migration(model, files))).toContain([
      "PaymentMethod: the rows give two unique keys, paymentByCode and paymentByName.",
      "Add one of these lines:",
      "  key: paymentByCode",
      "  key: paymentByName",
    ].join("\n"));
  });
});

for (const [name, start] of [["SQLite", sqliteEngine], ["Postgres", postgresEngine], ["D1", d1Engine]] as const) {
  describe(`fixed rows on ${name}`, () => {
    let engine: Engine;
    beforeAll(async () => { engine = await start(); }, TIMEOUT);
    afterAll(async () => { await engine?.stop(); });

    const withShop = async (run: (model: Shop, db: Database) => Promise<void>, orders?: OrderReference): Promise<void> => {
      const db = await engine.open();
      try {
        await run(await shop(engine.dialect, orders), db);
      } finally {
        await db.close();
      }
    };

    for (const sample of SAMPLES.filter((s) => s.refused === undefined)) {
      test(`${sample.number}. ${sample.title}`, () => withShop(async (model, db) => {
        const start = await before(model, db, sample);
        const files = { ...start.files, ...sample.files };
        const { script } = migration(model, files, start.records);
        const atStart = await everything(model, db);
        if (sample.stops !== undefined) {
          await expect(db.migrate(script)).rejects.toThrow(sample.stops);
          expect(await everything(model, db)).toBe(atStart);
        } else {
          await db.migrate(script);
          const afterOnce = await everything(model, db);
          await db.migrate(script);
          expect(await everything(model, db)).toBe(afterOnce);
        }
        for (const { query, rows } of sample.after) expect(await lines(db, query)).toEqual(rows);
        const said = await verify(model, db, files);
        expect(said.failures).toEqual(sample.verify.failures);
        expect(said.lines).toEqual(expect.arrayContaining(sample.verify.lines));
      }), TIMEOUT);
    }

    describe("one script on databases that started differently", () => {
      const cards = (rows: string): Files => ({ "rows/PaymentMethod.yaml": `shop::PaymentMethod:\n  key: paymentByCode\n${rows}` });
      const first: Files = {
        ...SAMPLES[0]!.files,
        "rows/MessageTemplate.yaml": SAMPLES[12]!.files["rows/MessageTemplate.yaml"]!,
        ...cards("  rows:\n    - { code: card, name: Card }\n    - { code: cheque, name: Cheque }\n"),
      };
      const second: Files = {
        ...SAMPLES[3]!.files,
        "rows/MessageTemplate.yaml": SAMPLES[12]!.files["rows/MessageTemplate.yaml"]!,
        ...cards("  rows:\n    - { code: card, name: Credit or debit card }\n  delete:\n    - { code: cheque }\n"),
      };
      const RESULT = {
        "SELECT code, label FROM order_status ORDER BY code": ["delivered|Delivered", "open|Open", "shipped|On its way"],
        "SELECT code, name FROM payment_method ORDER BY code": ["card|Credit or debit card"],
        "SELECT code, subject FROM message_template ORDER BY code": ["shipped|Your order is on its way", "welcome|Welcome to the shop"],
      };
      const ORDER = "SELECT s.code FROM customer_order o JOIN order_status s ON s.id = o.status_id";
      const order = (code: string) => `INSERT INTO customer_order (status_id) SELECT id FROM order_status WHERE code = '${code}'`;
      const status = (code: string) => `INSERT INTO order_status (code, label) VALUES ('${code}', 'By hand')`;

      const STATES: { name: string; old?: true; seed?: string[]; more?: Record<string, string[]>; listed?: string; stops?: string }[] = [
        { name: "empty, a new environment" },
        { name: "one version behind", old: true },
        { name: "older rows that are on the delete list", seed: [status("lost"), status("backordered")] },
        { name: "a customer order uses a row that was renamed", old: true, seed: [order("new")], more: { [ORDER]: ["open"] } },
        {
          name: "values changed by hand", old: true,
          seed: ["UPDATE order_status SET label = 'x'", "UPDATE payment_method SET name = code", "UPDATE message_template SET subject = 'By hand' WHERE code = 'welcome'"],
          more: { "SELECT code, subject FROM message_template ORDER BY code": ["shipped|Your order is on its way", "welcome|By hand"] },
        },
        {
          name: "a row that no file mentions", old: true, seed: [status("paused")],
          more: { "SELECT code, label FROM order_status ORDER BY code": ["delivered|Delivered", "open|Open", "paused|By hand", "shipped|On its way"] },
          listed: "    - { code: paused }",
        },
        { name: "a customer order uses a row on the delete list", old: true, seed: [order("backordered")], stops: "customer_order still uses order_status backordered" },
      ];

      for (const state of STATES) {
        test(state.name, () => withShop(async (model, db) => {
          await db.migrate(await createTables(model.expected, model.dialect));
          if (state.old === true) await db.migrate(migration(model, first).script);
          for (const statement of state.seed ?? []) await db.migrate(`${statement};`);
          const { script } = migration(model, second); // with no record, every file is written
          if (state.stops !== undefined) {
            const start = await everything(model, db);
            await expect(db.migrate(script)).rejects.toThrow(state.stops);
            expect(await everything(model, db)).toBe(start);
            return;
          }
          await db.migrate(script);
          for (const [query, rows] of Object.entries({ ...RESULT, ...state.more })) expect(await lines(db, query)).toEqual(rows);
          const once = await everything(model, db);
          await db.migrate(script);
          expect(await everything(model, db)).toBe(once);
          const said = await verify(model, db, second);
          expect(said.failures).toEqual([]);
          if (state.listed !== undefined) expect(said.lines.join("\n")).toContain(state.listed);
        }), TIMEOUT);
      }
    });

    for (const orders of ["cascade", "set-null"] as const) {
      test(`a customer order never goes with a fixed row, also where its reference is ${orders}`, () => withShop(async (model, db) => {
        const sample = SAMPLES.find((s) => s.number === 17)!;
        const { files, records } = await before(model, db, sample);
        // The database would let the delete through: the reference does not hold it.
        const { script } = migration(model, { ...files, ...sample.files }, records);
        const start = await everything(model, db);
        await expect(db.migrate(script)).rejects.toThrow("customer_order still uses order_status open");
        expect(await everything(model, db)).toBe(start);
        await db.migrate("DELETE FROM order_status WHERE code = 'open';");
        expect(await lines(db, "SELECT status_id FROM customer_order")).toEqual(orders === "cascade" ? [] : ["null"]);
      }, orders), TIMEOUT);
    }

    test("text is stored as it was written, whatever is in it", () => withShop(async (model, db) => {
      const texts = [
        "it's", "'; DROP TABLE order_status; --", "two\nlines", "win\r\nline", "back\\slash \\' \\n", "$$ $1 ${name} ? :x @y",
        "-- not a comment", "/* nor this */", "COMMIT;", "BEGIN;\nROLLBACK;", "tab\there", "\"quoted\"", "naïve 日本 🛒", " spaces ", "null",
      ];
      const files = { "rows/MessageTemplate.json": JSON.stringify({ "shop::MessageTemplate": { rows: texts.map((subject, i) => ({ code: `t${i}'x`, subject })) } }, null, "\t") };
      await db.migrate(await createTables(model.expected, model.dialect));
      const { script } = migration(model, files);
      await db.migrate(script);
      await db.migrate(script);
      expect((await db.query("SELECT subject FROM message_template ORDER BY id")).map((r) => r["subject"])).toEqual(texts);
      expect((await verify(model, db, files)).failures).toEqual([]);
      const gone = { "rows/MessageTemplate.yaml": "shop::MessageTemplate:\n  delete:\n    - { code: \"t0'x\" }\n" };
      await db.migrate(migration(model, gone).script);
      expect(await lines(db, "SELECT count(*) FROM message_template")).toEqual([String(texts.length - 1)]);
    }), TIMEOUT);

    test("verify fails on a missing row, a changed value and a deleted row that is still there, and lists the rest", () => withShop(async (model, db) => {
      await db.migrate(await createTables(model.expected, model.dialect));
      const files = SAMPLES[2]!.files;
      await db.migrate(migration(model, files).script);
      expect((await verify(model, db, files)).failures).toEqual([]);
      await db.migrate([
        "DELETE FROM order_status WHERE code = 'delivered';",
        "UPDATE order_status SET label = 'Sent' WHERE code = 'shipped';",
        "INSERT INTO order_status (code, label) VALUES ('lost', 'Lost'), ('paused', 'Paused');",
      ].join("\n"));
      const said = await verify(model, db, files);
      expect(said.failures.join("\n")).toMatchInlineSnapshot(`
        "OrderStatus shipped: label is not "On its way"
        OrderStatus delivered: the row is missing
        OrderStatus lost: must be deleted, but is still there"
      `);
      expect(said.lines.join("\n")).toMatchInlineSnapshot(`
        "OrderStatus: the row paused is in the database and in no file.
        To delete it everywhere, add under delete:
            - { code: paused }"
      `);
    }), TIMEOUT);
  });
}
