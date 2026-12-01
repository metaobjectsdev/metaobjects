// An origin.computed expression comparing a stored-encoded field.enum with a literal writes the
// STORED value (the @intValueMap integer / @stringValueMap string), never the member name.

import { expect, test } from "bun:test";
import { MetaDataLoader, InMemoryStringSource } from "@metaobjectsdev/metadata";
import { buildProjectionViews } from "../../src/projection/build-projection-views.js";

async function view(enumAttrs: Record<string, unknown>, expr: unknown): Promise<string> {
  const { root, errors } = await new MetaDataLoader().load([new InMemoryStringSource(JSON.stringify({ "metadata.root": { package: "acme", children: [
    { "object.entity": { name: "Device", children: [
      { "source.rdb": { "@table": "devices" } },
      { "field.long": { name: "id" } },
      { "field.enum": { name: "status", "@values": ["Unknown", "Active"], ...enumAttrs } },
      { "identity.primary": { name: "id", "@fields": "id" } } ] } },
    { "object.projection": { name: "DeviceFlags", children: [
      { "source.rdb": { "@kind": "view", "@view": "v_device_flags" } },
      { "field.long": { name: "id", extends: "Device.id" } },
      { "field.boolean": { name: "flag", children: [{ "origin.computed": { "@expr": expr } }] } },
      { "identity.primary": { name: "id", extends: "Device.id" } } ] } } ] } }))]);
  expect(errors).toEqual([]);
  return buildProjectionViews(root, { dialect: "postgres" })[0]!.sql;
}

const INT = { "@intValueMap": { Unknown: 0, Active: 1 } };
const STR = { "@stringValueMap": { Unknown: "unk", Active: "act" } };
const cmp = (op: string, v: unknown) => ({ op, left: { field: "status" }, right: { value: v } });

test("eq on an int-stored enum writes the mapped integer", async () => {
  const sql = await view(INT, cmp("eq", "Unknown"));
  expect(sql).toMatch(/d\.status = 0\b/);
  expect(sql).not.toContain("'Unknown'");
});

test("ne and a literal on the left are mapped too", async () => {
  expect(await view(INT, cmp("ne", "Active"))).toMatch(/d\.status <> 1\b/);
  const { op: _o, ...rest } = cmp("eq", "Active");
  const flipped = await view(INT, { op: "eq", left: { value: "Active" }, right: rest.left });
  expect(flipped).toMatch(/1 = d\.status/);
  expect(flipped).not.toContain("'Active'");
});

test("a simple CASE on an int-stored enum maps its WHEN literals", async () => {
  const sql = await view(INT, { case: [{ when: { value: "Unknown" }, then: { value: true } }], operand: { field: "status" }, else: { value: false } });
  expect(sql).not.toContain("'Unknown'");
  expect(sql).toMatch(/WHEN 0 THEN/);
});

const STATUS = { field: "status" };
const compound: [string, unknown][] = [
  ["coalesce", { fn: "coalesce", args: [STATUS, STATUS] }],
  ["nullif", { fn: "nullif", args: [STATUS, STATUS] }],
  ["greatest", { fn: "greatest", args: [STATUS, STATUS] }],
  ["least", { fn: "least", args: [STATUS, STATUS] }],
  ["case result", { case: [{ when: { op: "isNull", arg: STATUS }, then: STATUS }], else: STATUS }],
];

test.each(compound)("a literal facing a %s over an int-stored enum is mapped on either side", async (_name, operand) => {
  for (const [left, right] of [[operand, { value: "Unknown" }], [{ value: "Unknown" }, operand]]) {
    const sql = await view(INT, { op: "eq", left, right });
    expect(sql).toMatch(/(= 0\b|\b0 =)/);
    expect(sql).not.toContain("'Unknown'");
  }
});

test("a simple CASE over a coalesce operand maps its WHEN literals", async () => {
  const sql = await view(INT, { case: [{ when: { value: "Unknown" }, then: { value: true } }], operand: compound[0]![1], else: { value: false } });
  expect(sql).not.toContain("'Unknown'");
  expect(sql).toMatch(/WHEN 0 THEN/);
});

test("a literal facing a coalesce over a @stringValueMap enum writes the stored string", async () => {
  const sql = await view(STR, { op: "eq", left: compound[0]![1], right: { value: "Unknown" } });
  expect(sql).toContain("'unk'");
  expect(sql).not.toContain("'Unknown'");
});

test("eq on a @stringValueMap enum writes the stored string", async () => {
  const sql = await view(STR, cmp("eq", "Unknown"));
  expect(sql).toContain("'unk'");
  expect(sql).not.toContain("'Unknown'");
});

test("a plain string enum keeps the member name", async () => {
  expect(await view({}, cmp("eq", "Unknown"))).toContain("'Unknown'");
});
