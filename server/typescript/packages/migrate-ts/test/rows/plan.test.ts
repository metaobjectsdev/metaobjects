// What `meta migrate` says about a rows file it cannot use, and what it remembers between runs.
// The scripts themselves run on real databases in integration-tests/test/fixed-rows.test.ts.
import { beforeAll, describe, expect, test } from "bun:test";
import { InMemoryStringSource, MetaDataLoader, type MetaData } from "@metaobjectsdev/metadata";
import { buildExpectedSchema, planRowsMigration, readRows, verifyRows, type RowsRecords } from "../../src/index.js";
import { isRowsFileError } from "../../src/rows/types.js";

type Node = Record<string, unknown>;
const field = (type: string, name: string, more: Node = {}): Node => ({ [`field.${type}`]: { name, ...more } });
const required = (type: string, name: string, more: Node = {}): Node => field(type, name, { "@required": true, ...more });
const id: Node[] = [field("long", "id"), { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } }];
const unique = (name: string, ...fields: string[]): Node => ({ "identity.secondary": { name, "@fields": fields } });
const reference = (name: string, column: string, target: string): Node =>
  ({ "identity.reference": { name, "@fields": [column], "@references": target } });
const entity = (name: string, ...children: Node[]): Node => ({ "object.entity": { name, children: [{ "source.rdb": {} }, ...children] } });

const MODEL = JSON.stringify({ "metadata.root": { package: "shop", children: [
  { "object.value": { name: "Size", children: [required("int", "width"), field("int", "height"), field("string", "unit", { "@maxLength": 2 }),
    field("long", "grams"), field("currency", "cost"), field("long", "marks", { isArray: true })] } },
  entity("Barcode", ...id, required("long", "number"), unique("barcodeByNumber", "number")),
  entity("OrderStatus", ...id, required("string", "code", { "@maxLength": 5 }), field("string", "label"), unique("orderStatusByCode", "code")),
  entity("ShippingRule", ...id, required("string", "name"), required("long", "statusId"), field("int", "days"),
    unique("shippingRuleByName", "name"), reference("status", "statusId", "OrderStatus")),
  entity("PaymentMethod", ...id, required("string", "code"), required("string", "name"), unique("paymentMethodByCode", "code"), unique("paymentMethodByName", "name")),
  entity("Note", ...id, field("string", "text")),
  entity("Category", ...id, required("string", "code"), field("long", "parentId"),
    unique("categoryByCode", "code"), reference("parent", "parentId", "Category")),
  entity("Lamp", ...id, required("string", "code"), field("long", "plugId"), unique("lampByCode", "code"), reference("plug", "plugId", "Plug")),
  entity("Plug", ...id, required("string", "code"), field("long", "lampId"), unique("plugByCode", "code"), reference("lamp", "lampId", "Lamp")),
  entity("Parcel", ...id, required("string", "code"), unique("parcelByCode", "code"),
    field("int", "count"), field("long", "grams"), field("decimal", "price", { "@precision": 6, "@scale": 2 }), field("double", "ratio"),
    field("boolean", "fragile"), field("date", "day"), field("time", "at"), field("timestamp", "sent"),
    field("timestamp", "local", { "@localTime": true }), field("uuid", "ref"), field("enum", "speed", { "@values": ["standard", "express"] }),
    field("string", "tags", { isArray: true }), field("object", "size", { "@objectRef": "Size", "@storage": "jsonb" }),
    field("map", "totals", { "@valueType": "long" }),
    field("string", "pin", { "@secret": true })),
] } });

let root: MetaData;
beforeAll(async () => {
  const loaded = await new MetaDataLoader().load([new InMemoryStringSource(MODEL)]);
  expect(loaded.errors).toEqual([]);
  root = loaded.root;
});

type Data = Record<string, unknown>;
const file = (data: unknown, name = "rows/shop.yaml") => ({ file: name, format: "yaml" as const, data });
const read = (...files: ReturnType<typeof file>[]) =>
  readRows({ files, root, dialect: "postgres", expected: buildExpectedSchema(root, { dialect: "postgres" }) });

function problems(run: () => unknown): string {
  try { run(); } catch (err) {
    if (isRowsFileError(err)) return err.problems.join("\n");
    throw err;
  }
  return "(accepted)";
}
/** What is said about each document, one after the other. */
const refused = (...documents: unknown[]): string =>
  `\n${documents.map((d) => problems(() => read(file(d)))).join("\n\n")}\n`;
const status = (...rows: unknown[]): Data => ({ "shop::OrderStatus": { rows } });

describe("a rows file the model does not fit", () => {
  test("the document", () => {
    expect(refused(
      ["open"], { "OrderStatus": {} }, { "shop::Size": { rows: [{ width: 1 }] } }, { "shop::OrderStatus": [] },
      { "shop::OrderStatus": { row: [] } }, { "shop::OrderStatus": { rows: {} } }, status("open"),
      { "shop::OrderStatus": { once: "yes", key: 3 } },
      { "shop::OrderStatus": { delete: [{ code: "x", "@renamedFrom": "y" }] } },
    )).toMatchInlineSnapshot(`
      "
      A rows file is a map from an entity's full name to its rows.
      (rows/shop.yaml)

      OrderStatus is not in the model. Did you mean shop::OrderStatus?
      (rows/shop.yaml)

      Size: no rows can be loaded for it, because only an entity has rows to load.
      (rows/shop.yaml)

      OrderStatus: give a map with rows: and delete:.
      (rows/shop.yaml)

      OrderStatus: row is not a word of a rows file. The words are key, once, rows, delete.
      (rows/shop.yaml)

      OrderStatus: rows: takes a list.
      (rows/shop.yaml)

      OrderStatus: item 1 under rows is not a map of fields.
      (rows/shop.yaml)

      OrderStatus: key: takes the name of a unique key.
      (rows/shop.yaml)
      OrderStatus: once: is true or false.
      (rows/shop.yaml)

      OrderStatus: @renamedFrom belongs on a row, not under delete.
      (rows/shop.yaml)
      "
    `);
  });

  test("the matching key", () => {
    expect(refused(
      { "shop::PaymentMethod": { rows: [{ code: "card", name: "Card" }] } },
      { "shop::PaymentMethod": { key: "paymentMethodByCode", rows: [{ code: "card", name: "Card" }] } },
      { "shop::PaymentMethod": { key: "byNumber", rows: [{ code: "card", name: "Card" }] } },
      { "shop::PaymentMethod": { rows: [{ code: "card" }, { name: "Cash" }] } },
      { "shop::Note": { rows: [{ text: "x" }] } },
      status({ code: null }), { "shop::OrderStatus": { delete: [{ code: null }] } },
    )).toMatchInlineSnapshot(`
      "
      PaymentMethod: the rows give two unique keys, paymentMethodByCode and paymentMethodByName.
      Add one of these lines:
        key: paymentMethodByCode
        key: paymentMethodByName
      (rows/shop.yaml)

      (accepted)

      PaymentMethod: byNumber is not one of its unique keys. They are:
        key: paymentMethodByCode
        key: paymentMethodByName
      (rows/shop.yaml)

      PaymentMethod: the rows do not give every field of any unique key. Its keys are:
        paymentMethodByCode (code)
        paymentMethodByName (name)
      (rows/shop.yaml)

      Note: the model gives it no unique key that a rows file can use. A generated primary key does not count. Add an identity.secondary on the fields that name a row.
      (rows/shop.yaml)

      OrderStatus: item 1 under rows: code is required, and the file empties it.
      (rows/shop.yaml)

      OrderStatus: item 1 under delete: code is empty, and it names the row.
      (rows/shop.yaml)
      "
    `);
  });

  test("fields and references", () => {
    expect(refused(
      status({ code: "open", lable: "Open" }),
      status({ code: "open", colour: "red" }),
      { "shop::ShippingRule": { rows: [{ name: "slow" }] } },
      { "shop::ShippingRule": { rows: [{ name: "slow", statusId: 3 }] } },
      { ...status({ code: "open" }), "shop::ShippingRule": { rows: [{ name: "slow", status: "gone" }] } },
      { "shop::OrderStatus": { rows: [{ code: "open" }], delete: [{ code: "lost" }] }, "shop::ShippingRule": { rows: [{ name: "slow", status: "lost" }] } },
      { ...status({ code: "open" }), "shop::ShippingRule": { rows: [{ name: "slow", status: { kode: "open" } }] } },
      { "shop::Parcel": { rows: [{ code: "p", pin: "1234" }] } },
    )).toMatchInlineSnapshot(`
      "
      OrderStatus open: OrderStatus has no field lable. Its fields are id, code, label.
      (rows/shop.yaml)

      OrderStatus open: OrderStatus has no field colour. Its fields are id, code, label.
      (rows/shop.yaml)

      ShippingRule slow: status is required, and the file does not give it.
      (rows/shop.yaml)

      ShippingRule slow: statusId is filled from a reference. Write status instead, with the key of the row it points at.
      (rows/shop.yaml)

      ShippingRule slow: status points at OrderStatus gone, and no rows file has that row.
      (rows/shop.yaml)

      ShippingRule slow: status points at OrderStatus lost, which is under delete.
      (rows/shop.yaml)

      ShippingRule slow: status is a text, and the file gives a list or a map.
      (rows/shop.yaml)

      Parcel p: pin is a secret, and a rows file is committed. Leave it out.
      (rows/shop.yaml)
      "
    `);
  });

  test("values", () => {
    const values: Data[] = [
      { count: "5" }, { count: 3_000_000_000 }, { count: 1.5 }, { price: 12.345 }, { price: "12345.00" }, { ratio: "x" }, { fragile: "yes" },
      { day: "2027-02-30" }, { at: "9:30" }, { sent: "2027-01-31T09:00:00" }, { local: "2027-01-31T09:00:00Z" }, { ref: "12" },
      { speed: "overnight" }, { tags: "red" }, { tags: ["red", 1] }, { size: { height: 2 } }, { size: { width: 1, depth: 2 } }, { size: { width: "1" } },
    ];
    expect(refused(
      status({ code: "opened" }), { "shop::OrderStatus": { delete: [{ code: 5 }] } },
      ...values.map((v) => ({ "shop::Parcel": { rows: [{ code: "p", ...v }] } })),
    )).toMatchInlineSnapshot(`
      "
      OrderStatus opened: code holds 5 characters, and opened has 6.
      (rows/shop.yaml)

      OrderStatus 5: code is a text; write 5 in quotes.
      (rows/shop.yaml)

      Parcel p: count is a whole number, and 5 is not one (leave out the quotes).
      (rows/shop.yaml)

      Parcel p: count does not hold a number as large as 3000000000.
      (rows/shop.yaml)

      Parcel p: count is a whole number, and 1.5 is not one.
      (rows/shop.yaml)

      Parcel p: price holds 2 digits after the point, and 12.345 has more.
      (rows/shop.yaml)

      Parcel p: price holds 4 digits before the point, and 12345.00 has more.
      (rows/shop.yaml)

      Parcel p: ratio is a number, and x is not one.
      (rows/shop.yaml)

      Parcel p: fragile is true or false, and the file gives yes.
      (rows/shop.yaml)

      Parcel p: day is a date (2027-01-31), and 2027-02-30 is not one.
      (rows/shop.yaml)

      Parcel p: at is a time (09:30:00), and 9:30 is not one.
      (rows/shop.yaml)

      Parcel p: sent is a moment in time; end 2027-01-31T09:00:00 in Z or an offset such as +02:00.
      (rows/shop.yaml)

      Parcel p: local is a local time, so 2027-01-31T09:00:00Z must not end in Z.
      (rows/shop.yaml)

      Parcel p: ref is a UUID, and 12 is not one.
      (rows/shop.yaml)

      Parcel p: speed is one of standard, express, and overnight is not in that list.
      (rows/shop.yaml)

      Parcel p: tags is a list, and the file gives red.
      (rows/shop.yaml)

      Parcel p: tags is a text; write 1 in quotes.
      (rows/shop.yaml)

      Parcel p: size width is required, and the file does not give it.
      (rows/shop.yaml)

      Parcel p: size depth is not a field of Size.
      (rows/shop.yaml)

      Parcel p: size width is a whole number, and 1 is not one (leave out the quotes).
      (rows/shop.yaml)
      "
    `);
    expect(refused({ "shop::Parcel": { rows: [{
      code: "p", count: 5n, grams: 9007199254740993n, price: "12.50", ratio: 0.5, fragile: true, day: "2028-02-29", at: "09:30:00",
      sent: "2027-01-31T09:00:00+02:00", local: "2027-01-31T09:00:00", ref: "0b9f1a52-7c1e-4a55-9d53-0a4c5b7e1f20", speed: "express",
      tags: ["red"], size: { width: 1 },
    }] } })).toBe("\n(accepted)\n");
  });

  test("rows that contradict each other", () => {
    expect(refused(
      status({ code: "open" }, { code: "open", label: "Open" }),
      { "shop::OrderStatus": { delete: [{ code: "lost" }, { code: "lost" }] } },
      { "shop::OrderStatus": { rows: [{ code: "open" }], delete: [{ code: "open" }] } },
      { "shop::OrderStatus": { rows: [{ code: "open" }], delete: [{ code: "lost", label: "Lost" }] } },
      status({ code: "new", "@renamedFrom": "new" }),
      status({ code: "new", "@renamedFrom": "old" }, { code: "old" }),
      status({ code: "a", "@renamedFrom": "old" }, { code: "b", "@renamedFrom": "old" }),
      { "shop::OrderStatus": { rows: [{ code: "new", "@renamedFrom": "old" }], delete: [{ code: "old" }] } },
    )).toMatchInlineSnapshot(`
      "
      OrderStatus: the row open is given twice. Keep one.
      (rows/shop.yaml)

      OrderStatus: the row lost is under delete twice. Keep one.
      (rows/shop.yaml)

      OrderStatus: the row open is under both rows and delete. Keep one.
      (rows/shop.yaml)

      OrderStatus lost: a delete gives only the key (code), not label.
      (rows/shop.yaml)

      OrderStatus new: @renamedFrom gives new, the key the row has now.
      (rows/shop.yaml)

      OrderStatus new: it was called old, and old is also a row. Keep one.
      (rows/shop.yaml)

      OrderStatus: a and b were both called old. Keep one.
      (rows/shop.yaml)

      OrderStatus new: it was called old, and old is also under delete. Keep one.
      (rows/shop.yaml)
      "
    `);
  });

  test("a circle names its path, between tables and inside one", () => {
    expect(refused(
      { "shop::Lamp": { rows: [{ code: "l", plug: "p" }] }, "shop::Plug": { rows: [{ code: "p", lamp: "l" }] } },
      { "shop::Category": { rows: [{ code: "a", parent: "b" }, { code: "b", parent: "a" }] } },
    )).toMatchInlineSnapshot(`
      "
      The rows of Lamp need the rows of Plug need the rows of Lamp. No order can load them. Leave out one of the references.
      (rows/shop.yaml)

      Category: a needs b needs a. No order can load them.
      (rows/shop.yaml)
      "
    `);
  });

  test("two files give rows for one entity, and every problem is told in one run", () => {
    const second = "rows/more.json";
    expect(problems(() => read(file(status({ code: "open" })), file(status({ code: "lost" }), second)))).toBe("(accepted)");
    expect(problems(() => read(file(status({ code: "open", x: 1 })), file({ "shop::Nothing": {} }, second)))).toMatchInlineSnapshot(`
      "shop::Nothing is not in the model.
      (rows/more.json)
      OrderStatus open: OrderStatus has no field x. Its fields are id, code, label.
      (rows/shop.yaml)"
    `);
    expect(problems(() => read(file(status({ code: "open" })), file(status({ code: "open" }), second)))).toMatchInlineSnapshot(`
      "OrderStatus: the row open is given twice. Keep one.
      (rows/shop.yaml, rows/more.json)"
    `);
  });
});

describe("a value inside a JSON column", () => {
  test("is held to its member's length", () => {
    expect(problems(() => read(file({ "shop::Parcel": { rows: [{ code: "p", size: { width: 1n, unit: "inch" } }] } }))))
      .toContain("size unit holds 2 characters, and inch has 4");
  });

  test("is refused when it is a whole number past 2^53", () => {
    const parcel = (value: Record<string, unknown>): Data => ({ "shop::Parcel": { rows: [{ code: "p", ...value }] } });
    const values = (n: bigint): [string, Record<string, unknown>][] => [
      ["totals year", { totals: { year: n } }],
      ["size grams", { size: { width: 1n, grams: n } }],
      ["size cost", { size: { width: 1n, cost: n } }],
      ["size marks[1]", { size: { width: 1n, marks: [1n, n] } }],
    ];
    for (const n of [9007199254740992n, -9007199254740992n]) {
      for (const [path, value] of values(n)) {
        expect(problems(() => read(file(parcel(value))))).toContain(`Parcel p: ${path} holds JSON, where ${n} is too large to keep every digit.`);
      }
    }
    for (const [, value] of values(9007199254740991n)) expect(problems(() => read(file(parcel(value))))).toBe("(accepted)");
  });
});

describe("what the last migration loaded", () => {
  const plan = (data: Data, previous?: RowsRecords) => planRowsMigration({ plan: read(file(data)), previous });

  test("the same file writes nothing, a changed one writes its table", () => {
    const first = plan(status({ code: "open" }));
    expect(first.entities).toHaveLength(1);
    const again = plan(status({ code: "open" }), first.records);
    expect([again.statements, again.recordChanged]).toEqual([[], false]);
    // The record goes through the committed JSON file.
    const reread = JSON.parse(JSON.stringify(first.records)) as RowsRecords;
    expect(plan(status({ code: "open" }), reread).recordChanged).toBe(false);
    expect(plan(status({ code: "open", label: "Open" }), first.records).statements).not.toEqual([]);
  });

  test("a key past 2^53 is suggested as a whole number the file takes back", () => {
    const barcode = (rows: unknown[], removed: unknown[] = []): Data => ({ "shop::Barcode": { rows, delete: removed } });
    const { records } = plan(barcode([{ number: 9007199254740993n }]));
    expect(problems(() => plan(barcode([{ number: 1n }]), records))).toContain("- { number: 9007199254740993 }");
    expect(problems(() => plan(barcode([{ number: 1n }], [{ number: 9007199254740993n }]), records))).toBe("(accepted)");
  });

  test("a row that left the file needs a delete line or its new name", () => {
    const { records } = plan(status({ code: "open" }, { code: "lost" }));
    expect(problems(() => plan(status({ code: "open" }), records))).toMatchInlineSnapshot(`
      "OrderStatus: the row lost was in this file before and is now in neither list.
      To delete it everywhere, add under delete:
          - { code: lost }
      (rows/shop.yaml)"
    `);
    expect(problems(() => plan({}, records))).toMatchInlineSnapshot(`
      "OrderStatus: the row lost was in this file before and is now in neither list.
      To delete it everywhere, add under delete:
          - { code: lost }
      OrderStatus: the row open was in this file before and is now in neither list.
      To delete it everywhere, add under delete:
          - { code: open }"
    `);
    expect(problems(() => plan({ "shop::OrderStatus": { rows: [{ code: "open" }], delete: [{ code: "lost" }] } }, records))).toBe("(accepted)");
    expect(problems(() => plan(status({ code: "open" }, { code: "gone", "@renamedFrom": "lost" }), records))).toBe("(accepted)");
  });
});

describe("the rows of an append-only table", () => {
  const appendOnly = (name: string, ...children: Node[]): Node =>
    ({ "object.entity": { name, "@appendOnly": true, children: [{ "source.rdb": {} }, ...children] } });
  const code = [required("string", "code"), field("string", "label")];
  const MODEL_WITH_LOG = JSON.stringify({ "metadata.root": { package: "log", children: [
    appendOnly("Reason", ...id, ...code, unique("reasonByCode", "code")),
    entity("Actor", ...code, { "identity.primary": { name: "pk", "@fields": ["code"] } }),
    appendOnly("Entry", ...id, required("string", "actorCode"),
      { "identity.reference": { name: "actor", "@fields": ["actorCode"], "@references": "Actor", "@onUpdate": "cascade" } }),
    entity("Draft", ...id, required("string", "actorCode"),
      { "identity.reference": { name: "actor", "@fields": ["actorCode"], "@references": "Actor", "@onUpdate": "cascade" } }),
  ] } });

  let log: MetaData;
  beforeAll(async () => {
    const loaded = await new MetaDataLoader().load([new InMemoryStringSource(MODEL_WITH_LOG)]);
    expect(loaded.errors).toEqual([]);
    log = loaded.root;
  });
  const plan = (data: Data, previous?: RowsRecords) => planRowsMigration({
    plan: readRows({ files: [file(data, "rows/log.yaml")], root: log, dialect: "postgres", expected: buildExpectedSchema(log, { dialect: "postgres" }) }),
    previous,
  });
  const reasons = (more: Data): Data => ({ "log::Reason": { once: true, ...more } });

  test("are only added", () => {
    const { statements } = plan(reasons({ rows: [{ code: "login", label: "Signed in" }] }));
    expect(statements.join("\n")).toContain('ON CONFLICT ("code") DO NOTHING');
    expect(statements.join("\n")).not.toMatch(/UPDATE|DELETE/);
  });

  test("are never changed, renamed or deleted", () => {
    expect(problems(() => plan({ "log::Reason": { rows: [{ code: "login", "@renamedFrom": "signin" }], delete: [{ code: "lost" }] } }))).toMatchInlineSnapshot(`
      "Reason: its table is append-only, so a rows file may add rows and never change one. Add once: true.
      (rows/log.yaml)
      Reason: its table is append-only, so no row can get a new key. Take out @renamedFrom.
      (rows/log.yaml)
      Reason: its table is append-only, so no row can be deleted. Take out delete:.
      (rows/log.yaml)"
    `);
    expect(problems(() => plan({ "log::Reason": { once: false, rows: [{ code: "login" }] } }))).toContain("Add once: true");
  });

  test("stay in the file, and no delete line is suggested", () => {
    const { records } = plan(reasons({ rows: [{ code: "login" }, { code: "lost" }] }));
    expect(problems(() => plan(reasons({ rows: [{ code: "login" }] }), records))).toMatchInlineSnapshot(`
      "Reason: the row lost was in this file before and is now in neither list.
      Its table is append-only, so the row stays there. Put it back in the file.
      (rows/log.yaml)"
    `);
    expect(problems(() => plan({}, records))).not.toContain("delete:");
  });

  test("that are in no file get no delete line from verify", async () => {
    const rows = readRows({ files: [file(reasons({ rows: [{ code: "login" }] }), "rows/log.yaml")], root: log, dialect: "postgres", expected: buildExpectedSchema(log, { dialect: "postgres" }) });
    const query = async (sql: string) => (sql.includes("COUNT(*)") ? [{ k0: "lost", total: 1 }] : [{ r0: "1" }]);
    const { failures, lines } = await verifyRows({ plan: rows, query, maxStatementBytes: 1_000_000 });
    expect(failures).toEqual([]);
    expect(lines).toContain("Reason: the row lost is in the database and in no file.\nIts table is append-only, so the row stays there.");
    expect(lines.join("\n")).not.toContain("Put it back in the file.");
    expect(lines.join("\n")).not.toContain("delete:");
  });

  test("stop a rename that the database would carry into them", () => {
    const { statements } = plan({ "log::Actor": { rows: [{ code: "robot", "@renamedFrom": "bot" }] } });
    const at = (text: string): number => statements.findIndex((s) => s.includes(text));
    const update = at('UPDATE "actors"');
    expect(at("entries still uses actors bot")).toBeGreaterThanOrEqual(0);
    expect(at("entries still uses actors bot")).toBeLessThan(update);
    // An ordinary table follows the rename, and is checked after it.
    expect(at("drafts still uses actors bot")).toBeGreaterThan(update);
  });
});

describe("a bare composite reference in fixed rows", () => {
  const COMPOSITE_MODEL = JSON.stringify({ "metadata.root": { package: "geo", children: [
    entity("Region",
      required("string", "countryCode"), required("string", "code"), field("string", "label"),
      { "identity.primary": { name: "pk", "@fields": ["countryCode", "code"] } }),
    entity("Warehouse",
      ...id, required("string", "code"), required("string", "countryCode"), required("string", "regionCode"),
      unique("warehouseByCode", "code"),
      { "identity.reference": { name: "region", "@fields": ["countryCode", "regionCode"], "@references": "Region" } }),
  ] } });

  test("pairs every column of the referenced primary key on insert, delete and verify", async () => {
    const loaded = await new MetaDataLoader().load([new InMemoryStringSource(COMPOSITE_MODEL)]);
    expect(loaded.errors).toEqual([]);
    const compositeRoot = loaded.root;
    const expected = buildExpectedSchema(compositeRoot, { dialect: "postgres" });
    const planned = readRows({
      files: [file({
        "geo::Region": {
          rows: [{ countryCode: "US", code: "WA", label: "Washington" }],
          delete: [{ countryCode: "US", code: "OR" }],
        },
        "geo::Warehouse": {
          rows: [{ code: "sea", region: { countryCode: "US", code: "WA" } }],
        },
      }, "rows/geo.yaml")],
      root: compositeRoot,
      dialect: "postgres",
      expected,
    });
    const regionRef = planned.model.entity(compositeRoot.objects().find((o) => o.name === "Warehouse")!)?.references[0];
    expect(regionRef?.columns).toEqual(["country_code", "region_code"]);
    expect(regionRef?.targetColumns).toEqual(["country_code", "code"]);

    const { statements } = planRowsMigration({ plan: planned, previous: undefined });
    const sql = statements.join("\n");
    expect(sql).toContain('INSERT INTO "warehouses" ("code", "country_code", "region_code")\nVALUES (\'sea\', \'US\', \'WA\')');
    expect(sql).toContain('WHERE ("country_code", "region_code") IN\n      (SELECT "country_code", "code" FROM "regions"');

    const queries: string[] = [];
    const { failures } = await verifyRows({
      plan: planned,
      query: async (q) => {
        queries.push(q);
        if (q.includes("COUNT(*)")) return [];
        return q.includes('"warehouses"') ? [{ r0: "111" }] : [{ r0: "11", r1: null }];
      },
      maxStatementBytes: 1_000_000,
    });
    expect(failures).toEqual([]);
    expect(queries.some((q) => q.includes('"country_code" = \'US\'') && q.includes('"region_code" = \'WA\''))).toBe(true);
  });
});
