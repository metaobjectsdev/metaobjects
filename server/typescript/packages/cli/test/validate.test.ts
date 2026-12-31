/** `meta validate <Object>`: a JSON document against the rules the model declares. */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { validateCommand } from "../src/commands/validate.js";
import { parseValidateArgs } from "../src/lib/args.js";
import { JsonPositions } from "../src/lib/json-positions.js";
import { proveCase } from "@metaobjectsdev/conformance/proof";

// Inside the package, so a project's config resolves the workspace's own packages (see init.test.ts).
const TMP_ROOT = join(import.meta.dirname, "fixtures", "__tmp__");
const META = resolve(import.meta.dirname, "..", "bin", "meta.ts");
let dir: string;

const ref = (name: string, target: string, more = {}): unknown => ({ "field.object": { name, "@objectRef": target, "@storage": "jsonb", ...more } });
const MODEL = {
  "metadata.root": {
    package: "acme::shop",
    children: [
      { "object.value": { name: "Line", children: [
        { "field.string": { name: "sku", "@required": true, "@maxLength": 5 } },
        { "field.int": { name: "count", "@required": true } },
        { "field.string": { name: "note" } },
      ] } },
      { "object.entity": { name: "Order", children: [
        { "source.rdb": { "@table": "orders" } },
        { "field.long": { name: "id" } },
        { "field.string": { name: "title", "@required": true, "@maxLength": 10 } },
        { "field.enum": { name: "state", "@values": ["open", "paid"] } },
        { "field.string": { name: "note" } },
        ref("lines", "Line", { isArray: true }),
        { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
      ] } },
    ],
  },
};
const OTHER = { "metadata.root": { package: "acme::audit", children: [
  { "object.value": { name: "Line", children: [{ "field.string": { name: "text", "@required": true } }] } },
] } };

beforeAll(() => {
  mkdirSync(TMP_ROOT, { recursive: true });
  dir = mkdtempSync(join(TMP_ROOT, "validate-"));
  mkdirSync(join(dir, "metaobjects"));
  writeFileSync(join(dir, "metaobjects", "meta.shop.json"), JSON.stringify(MODEL));
  writeFileSync(join(dir, "metaobjects", "meta.audit.json"), JSON.stringify(OTHER));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

async function check(object: string, text: string, ...flags: string[]): Promise<{ code: number; out: string; err: string }> {
  writeFileSync(join(dir, "in.json"), text);
  const out: string[] = [];
  const err: string[] = [];
  const { log, error } = console;
  console.log = (...a: unknown[]) => { out.push(a.map(String).join(" ")); };
  console.error = (...a: unknown[]) => { err.push(a.map(String).join(" ")); };
  try {
    const code = await validateCommand([object, "in.json", ...flags], dir);
    return { code, out: out.join("\n"), err: err.join("\n") };
  } finally {
    Object.assign(console, { log, error });
  }
}

describe("one document", () => {
  test("a valid one exits 0 and prints no problem", async () => {
    const r = await check("Order", '{"title":"a","state":"open","lines":[{"sku":"x","count":1}],"unknown":1}');
    expect(r).toEqual({ code: 0, out: "meta validate — in.json: 1 document valid as Order", err: "" });
  });

  test("an invalid one exits 1 and names the line, path and reason of every problem", async () => {
    const r = await check("acme::shop::Order", '{\n  "title": "far too long a title",\n  "state": "lost",\n  "lines": [\n    { "sku": "x", "count": 1 },\n    { "sku": "x" }\n  ]\n}\n');
    expect(r.code).toBe(1);
    expect(r.out).toBe("");
    const lines = r.err.split("\n");
    expect(lines).toHaveLength(3);
    expect(lines[0]).toMatch(/^in\.json:2: title: .+/);
    expect(lines[1]).toMatch(/^in\.json:3: state: .+/);
    expect(lines[2]).toMatch(/^in\.json:6: lines\[1\]\.count: .+/);
    proveCase("own/validate-document");
  });

  test("text that is not JSON exits 1 with the line it stops at", async () => {
    expect((await check("Order", '{\n  "title": "a",\n  oops\n}')).err).toMatch(/^in\.json:3: not JSON: /);
    expect((await check("Order", "")).err).toBe("in.json:1: not JSON: the input is empty");
    expect((await check("Order", "")).code).toBe(1);
  });
});

describe("--jsonl", () => {
  test("checks each line, skips blank ones, and reports the line in the file", async () => {
    const r = await check("Order", '{"title":"a"}\n\n{"title":1}\r\n{"title"\n{"title":"b"}\n', "--jsonl");
    expect(r.code).toBe(1);
    const lines = r.err.split("\n");
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/^in\.json:3: title: /);
    expect(lines[1]).toMatch(/^in\.json:4: not JSON: /);
    expect((await check("Order", '{"title":"a"}\n{"title":"b"}\n', "--jsonl")).out).toContain("2 documents valid");
  });
});

describe("nothing to check against exits 2", () => {
  test("an unknown object is named, with the ones there are", async () => {
    const r = await check("Ordr", "{}");
    expect(r.code).toBe(2);
    expect(r.err).toContain('named "Ordr"; it has Line, Line, Order');
  });

  test("a short name two packages use asks for the full one, which then picks the right object", async () => {
    const r = await check("Line", "{}");
    expect(r.code).toBe(2);
    expect(r.err).toContain("acme::shop::Line");
    expect(r.err).toContain("acme::audit::Line");
    expect((await check("acme::audit::Line", '{"text":"a"}')).code).toBe(0);
    expect((await check("acme::shop::Line", '{"text":"a"}')).code).toBe(1);
  });

  test("a file that is not there", async () => {
    expect(await validateCommand(["Order", "missing.json"], dir)).toBe(2);
  });

  test("a model that does not load, which says nothing about the document", async () => {
    const broken = join(dir, "metaobjects", "meta.broken.json");
    writeFileSync(broken, JSON.stringify({ "metadata.root": { package: "acme::broken", children: [
      { "object.value": { name: "Bad", children: [{ "field.string": { name: "a", "@noSuchAttr": 1 } }] } },
    ] } }));
    try {
      const r = await check("Order", '{"title":"a"}');
      expect(r.code).toBe(2);
      expect(r.err).toContain("noSuchAttr");
      expect((await check("Order", '{"title":"a"}', "--lax")).code).toBe(0);
    } finally {
      rmSync(broken);
    }
  });
});

test("a null member of a value object follows the project's wire.nullMembers", async () => {
  const line = '{"sku":"x","count":1,"note":null}';
  const settings = join(dir, ".metaobjects", "config.json");
  mkdirSync(join(dir, ".metaobjects"));
  try {
    const codes: Record<string, number> = {};
    for (const nullMembers of ["native", "emit", "omit"]) {
      writeFileSync(settings, JSON.stringify({ schema_version: 1, sources: [], wire: { nullMembers } }));
      codes[nullMembers] = (await check("acme::shop::Line", line)).code;
    }
    expect(codes).toEqual({ native: 0, emit: 0, omit: 1 });
  } finally {
    rmSync(join(dir, ".metaobjects"), { recursive: true });
  }
});

test("usage: one object, at most one file, and - for stdin", () => {
  expect(() => parseValidateArgs([])).toThrow("name the object");
  expect(() => parseValidateArgs(["Order", "a.json", "b.json"])).toThrow("one file");
  expect(parseValidateArgs(["Order", "-", "--jsonl"])).toEqual({ object: "Order", file: undefined, jsonl: true, lax: false });
});

test("in a shell pipe: exit code, one JSON document on stdout, and nothing left behind", () => {
  const scratch = join(dir, "scratch");
  mkdirSync(scratch);
  const pipe = (json: string) => {
    const p = Bun.spawnSync(["bash", "-c", 'set -o pipefail; printf "%s" "$1" | bun "$2" validate Order --format json', "_", json, META], {
      cwd: dir,
      env: { ...process.env, DEV_SCRATCH: scratch },
    });
    return { code: p.exitCode ?? -1, out: JSON.parse(p.stdout.toString()) as unknown, err: p.stderr.toString() };
  };
  expect(pipe('{"title":"a"}')).toEqual({ code: 0, out: { valid: true, object: "Order", source: "stdin", documents: 1, problems: [] }, err: "" });
  const bad = pipe('{"title":\n1}');
  expect(bad.code).toBe(1);
  expect(bad.out).toMatchObject({ valid: false, problems: [{ line: 2, path: "title" }] });
  expect(bad.err).toMatch(/^stdin:2: title: /);
  expect(readdirSync(scratch).filter((f) => f.startsWith("meta-validate-"))).toEqual([]);
}, 30_000);

test("JsonPositions finds values behind escapes, nesting and repeated names", () => {
  const p = new JsonPositions('{"a\\"b":\n[1,\n{"c":\n"}]"}],\n"d":1,\n"d":2}');
  expect(p.lineOf(['a"b', 0])).toBe(2);
  expect(p.lineOf(['a"b', 1, "c"])).toBe(4);
  expect(p.lineOf(["d"])).toBe(6); // JSON.parse keeps the last one
  expect(p.lineOf(['a"b', 1, "missing"])).toBe(3);
});
