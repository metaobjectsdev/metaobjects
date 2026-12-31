// `plainContracts()`: interfaces and parsers with no run-time dependency.
//
// The oracle for the rules is the Zod contract of the same object: for every shape both
// generators write, each input below must get the same verdict, the same problem paths and, when
// it is accepted, the same value. The inputs are found from the schemas and the model: a valid
// document, then every member in turn left out, sent as null, and set to each of a pool of values
// that holds the edges of its declared bounds.

import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import { DEFAULT_WIRE_FORMAT, isMetaObject, loadUris, type MetaObject, type MetaRoot, type WireFormat, wireFormatOf } from "@metaobjectsdev/metadata";
import { collectContractEntries, contractObjects } from "../src/contract/object-schema.js";
import { contractTypes, plainContracts } from "../src/generators/index.js";
import { entityFile } from "../src/generators/entity-file.js";
import { defineConfig, type Dialect } from "../src/metaobjects-config.js";
import type { Generator } from "../src/generator.js";
import type { OutputLayout } from "../src/import-path.js";
import { runGen } from "../src/runner.js";
import { makeScratchDir, removeTree } from "../src/scratch-dir.js";
import { fieldBounds } from "../src/templates/zod-validators.js";
import { COMPILE_TEST_TIMEOUT_MS } from "./compile-timeout.js";
import { ajvOver } from "./contract/contract-validators.js";
import { proveCase } from "@metaobjectsdev/conformance/proof";

setDefaultTimeout(COMPILE_TEST_TIMEOUT_MS);

const FIXTURES = join(import.meta.dir, "..", "..", "..", "..", "..", "fixtures");
const SHOP_MODEL = join(import.meta.dir, "fixtures", "plain-contracts.json");
const FITNESS_MODEL = join(FIXTURES, "persistence-conformance", "canonical", "meta.fitness.json");
const RULES_MODEL = join(FIXTURES, "codegen-noop", "rules", "with", "meta.purchasing.json");

const scratch: string[] = [];
afterAll(() => {
  for (const d of scratch) removeTree(d);
});

async function load(file: string): Promise<MetaRoot> {
  const r = await loadUris([pathToFileURL(file).href]);
  expect(r.errors.map((e) => e.message)).toEqual([]);
  return r.root;
}

type NullMembers = WireFormat["nullMembers"];
/** The model as a project with this `wire.nullMembers` loads it. */
async function loadWith(file: string, nullMembers: NullMembers): Promise<MetaRoot> {
  const root = await load(file);
  root.wireFormat = { ...DEFAULT_WIRE_FORMAT, nullMembers };
  return root;
}

interface Generated {
  readonly out: string;
  readonly files: Record<string, string>;
}

/** Generate into a scratch project; it resolves `zod` only when asked to. */
async function generate(
  root: MetaRoot,
  generators: Generator[],
  opts: { layout?: OutputLayout; dialect?: Dialect; zod?: boolean; timestampMode?: "date" | "string" } = {},
): Promise<Generated> {
  const dir = makeScratchDir("plain-contracts-");
  scratch.push(dir);
  writeFileSync(join(dir, "package.json"), JSON.stringify({ type: "module" }));
  if (opts.zod === true) {
    const zod = dirname(createRequire(import.meta.url).resolve("zod/package.json"));
    mkdirSync(join(dir, "node_modules"));
    symlinkSync(zod, join(dir, "node_modules", "zod"), "dir");
  }
  await runGen({
    config: defineConfig({
      outDir: "gen",
      extStyle: "js",
      dbImport: "~/db",
      dialect: opts.dialect ?? "postgres",
      outputLayout: opts.layout ?? "package",
      ...(opts.timestampMode !== undefined ? { timestampMode: opts.timestampMode } : {}),
      targets: { contracts: { outDir: "gen", runtime: false, outputLayout: opts.layout ?? "package" } },
      generators,
    }),
    metadata: root,
    projectRoot: dir,
  });
  const out = join(dir, "gen");
  const files: Record<string, string> = {};
  const walk = (d: string): void => {
    for (const f of readdirSync(d)) {
      const p = join(d, f);
      if (statSync(p).isDirectory()) walk(p);
      else if (p.endsWith(".ts")) files[p.slice(out.length + 1)] = readFileSync(p, "utf8");
    }
  };
  if (existsSync(out)) walk(out);
  return { out, files };
}

/** Compile `files` plus `extra`, strictest settings, with no ambient types. */
function compile(out: string, files: string[], extra: Record<string, string> = {}): string[] {
  for (const [name, text] of Object.entries(extra)) writeFileSync(join(out, name), text);
  const program = ts.createProgram([...files, ...Object.keys(extra)].map((f) => join(out, f)), {
    strict: true,
    noEmit: true,
    target: ts.ScriptTarget.ES2022,
    lib: ["lib.es2022.d.ts"],
    types: [],
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    verbatimModuleSyntax: true,
    exactOptionalPropertyTypes: true,
    noUncheckedIndexedAccess: true,
    noUnusedLocals: true,
  });
  return ts.getPreEmitDiagnostics(program).map((d) => {
    const where = d.file && d.start !== undefined
      ? `${d.file.fileName.slice(out.length + 1)}:${d.file.getLineAndCharacterOfPosition(d.start).line + 1}` : "";
    return `${where} ${ts.flattenDiagnosticMessageText(d.messageText, " ")}`;
  });
}

type Json = unknown;
type Path = readonly (string | number)[];
interface Verdict { ok: boolean; value?: Json; paths: string[] }
type Check = (input: Json) => Verdict;

const pathText = (p: Path): string => JSON.stringify(p);
const unique = (paths: string[]): string[] => [...new Set(paths)].sort();

interface ZodLike {
  safeParse(v: Json): { success: boolean; data?: Json; error?: { issues: { path: Path; code: string; unionErrors?: unknown }[] } };
  shape?: Record<string, unknown>;
  _def?: { schema?: ZodLike; options?: ZodLike[] };
}
const zodCheck = (schema: ZodLike): Check => (input) => {
  const r = schema.safeParse(input);
  return r.success ? { ok: true, value: r.data, paths: [] } : { ok: false, paths: unique(r.error!.issues.map((i) => pathText(i.path))) };
};
type Parser = (v: Json) => { ok: true; value: Json } | { ok: false; problems: { path: Path; message: string }[] };
const plainCheck = (parse: Parser): Check => (input) => {
  const r = parse(input);
  return r.ok ? { ok: true, value: r.value, paths: [] } : { ok: false, paths: unique(r.problems.map((p) => pathText(p.path))) };
};

function memberNames(schema: ZodLike): string[] {
  const own = schema.shape;
  if (own !== undefined) return Object.keys(own);
  return schema._def?.schema === undefined ? [] : memberNames(schema._def.schema);
}

const TEXTS = [
  "", " ", "a", "ab", "abcd", "abcde", "abcdef", "A", "12345", "123456", "AB", "ab1", "x".repeat(300),
  "a@b.co", "a@b", ".a@b.co", "a..b@c.org", "a b@c.org", "A+b@Sub.Example.COM",
  "example.com", "-bad.example", "http://example.com/x?y=1", "example", "mailto:a@b.co", "http://",
  "10.0.0.1", "256.0.0.1", "::1", "2001:db8::8a2e:370:7334", "1::2::3",
  "2026-01-31", "2026-1-31", "2026-13-01", "10:30:00", "10:30", "10:30:00.123", "10:30:00Z", "10:30:00+02:00", "25:00:00",
  "2026-01-31T10:30:00Z", "2026-01-31T10:30:00+02:00", "2026-01-31T10:30:00.250", "2026-01-31 10:30:00", "2026-01-31T10:30", "nope",
  "PT1H30M", "PT90M", "P1D", "P1W", "-PT5S", "P", "PT", "P1DT", "P1M", "PT0.5S",
  "0", "1.50", "1e2", "-0.0", "9999.99", "10000", "1.234", "01", "+1", "1e2000",
  "123e4567-e89b-12d3-a456-426614174000", "123E4567-E89B-12D3-A456-426614174000", "123e4567e89b12d3a456426614174000",
  "S", "M", "s", "web", "store", "open", "closed", "constructor", "__proto__",
];
const NUMBERS = [0, -0, 1, -1, 2, 9, 10, 0.5, 1.5, 1.001, 100, 9999.99, 12345.678, 2 ** 31, 2 ** 53, 1e21, 0.1 + 0.2, 1e-7];
const OTHERS: Json[] = [
  undefined, null, true, false, [], {}, [[]], [null], ["a"], ["a", "b"], ["a", "b", "c"], [1], [1.5], ["S"], ["S", "x"], [{}], [{}, null],
  { a: "x" }, { a: 1 }, { a: 1.5 }, { a: null }, { a: {} }, { a: "PT1H" },
  { street: "Main" }, { street: "Main", postcode: "123" }, { street: "Main", postcode: "12345", extra: 1 }, { street: 5, postcode: 5 },
  [{ street: "Main" }], [{ street: "Main" }, { street: "" }], { a: { street: "Main" }, b: { street: "x".repeat(13) } },
];

/** The edges of every bound the model declares, beside the fixed pool. */
function poolFor(objects: readonly MetaObject[]): Json[] {
  const edges: Json[] = [];
  const near = (n: number | undefined): number[] => (n === undefined ? [] : [n - 1, n, n + 1]);
  for (const f of objects.flatMap((o) => o.fields())) {
    const b = fieldBounds(f);
    for (const n of [...near(b.minLen), ...near(b.maxLen)]) if (n >= 0) edges.push("x".repeat(n));
    edges.push(...near(b.numMin), ...near(b.numMax));
    const values = f.attr("values");
    if (Array.isArray(values)) edges.push(...values, [values[0]]);
  }
  const all = [...TEXTS, ...NUMBERS, ...OTHERS, ...edges];
  return [...new Map(all.map((v) => [v === undefined ? "undefined" : Object.is(v, -0) ? "-0" : JSON.stringify(v), v])).values()];
}

function setAt(doc: Json, path: Path, value: Json): Json {
  if (path.length === 0) return value;
  const [head, ...rest] = path;
  const copy = (Array.isArray(doc) ? [...doc] : { ...(doc as object) }) as Record<string | number, Json>;
  const next = setAt(copy[head!], rest, value);
  if (next === undefined && !Array.isArray(copy)) delete copy[head!];
  else copy[head!] = next;
  return copy;
}

/** Fill in `doc` until `check` accepts it, one reported path at a time. */
function completed(doc: Json, check: Check, pool: Json[]): Json {
  let current = doc;
  for (let step = 0; step < 100; step++) {
    const now = check(current);
    if (now.ok) return current;
    const target = now.paths[0]!;
    const path = JSON.parse(target) as Path;
    const fix = pool.map((v) => setAt(current, path, v)).find((d) => !check(d).paths.includes(target));
    if (fix === undefined) throw new Error(`no value in the pool satisfies ${target}`);
    current = fix;
  }
  throw new Error("no valid document found");
}

/** Hold the parser to the schema; returns how many inputs each accepted and refused. */
function compare(label: string, schema: ZodLike, parse: Parser, pool: Json[], stamped: readonly string[]): { accepted: number; refused: number } {
  const zod = zodCheck(schema);
  const plain = plainCheck(parse);
  const tally = { accepted: 0, refused: 0 };
  const hold = (input: Json): void => {
    const expected = zod(input);
    const actual = plain(input);
    // The Zod write schemas stamp `@autoSet` members; these parsers leave that to the store.
    const shown = (v: Verdict): Verdict => {
      if (!v.ok) return schema._def?.options === undefined ? v : { ok: false, paths: [] };
      const value = { ...(v.value as Record<string, Json>) };
      for (const [k, member] of Object.entries(value)) if (stamped.includes(k) || member === undefined) delete value[k];
      return { ...v, value };
    };
    expect({ label, input, ...shown(actual) }).toEqual({ label, input, ...shown(expected) });
    if (expected.ok) tally.accepted++;
    else tally.refused++;
  };
  // A union reports one problem at its own path, so its members are what a document is found from.
  const options = schema._def?.options;
  if (options !== undefined) {
    for (const option of options) {
      const doc = completed({}, zodCheck(option), pool);
      hold(doc);
      for (const name of memberNames(option)) for (const v of pool) hold(setAt(doc, [name], v));
    }
    return tally;
  }
  const base = completed({}, zod, pool);
  let full = base;
  for (const name of memberNames(schema)) {
    const present = pool.filter((v) => v !== undefined && v !== null).map((v) => setAt(full, [name], v)).find((d) => zod(d).ok);
    if (present !== undefined) full = present;
  }
  for (const doc of [base, full, { ...(full as object), undeclared: 1 }, null, undefined, [], "text", 7]) hold(doc);
  for (const name of memberNames(schema)) {
    for (const doc of [base, full]) for (const v of pool) hold(setAt(doc, [name], v));
  }
  // Two faults at once are both reported.
  const wrong = memberNames(schema).slice(0, 2).reduce<Json>((d, name) => setAt(d, [name], { not: "right" }), full);
  hold(wrong);
  return tally;
}

/** Every pair of a Zod schema and a plain parser for one object of the model. */
async function pairs(root: MetaRoot, dialect?: Dialect, timestampMode?: "date" | "string"): Promise<{ label: string; schema: ZodLike; parse: Parser; stamped: string[] }[]> {
  const opts = { layout: "flat" as const, zod: true, ...(dialect ? { dialect } : {}), ...(timestampMode ? { timestampMode } : {}) };
  // The entity generator alone writes a sourceless entity and a value nothing reaches.
  const zodEntity = await generate(root, [entityFile({ target: "contracts" })], opts);
  const zodContract = await generate(root, [contractTypes()], opts);
  const plain = await generate(root, [plainContracts()], { ...opts, zod: false });
  const module = async (g: Generated, file: string): Promise<Record<string, unknown>> =>
    g.files[file] === undefined ? {} : await import(pathToFileURL(join(g.out, file)).href) as Record<string, unknown>;
  const out: { label: string; schema: ZodLike; parse: Parser; stamped: string[] }[] = [];
  for (const obj of root.children().filter(isMetaObject)) {
    const { name } = obj;
    const parsers = await module(plain, `${name}.plain.ts`);
    if (Object.keys(parsers).length === 0) continue;
    const contract = await module(zodContract, `${name}.contract.ts`);
    const zod = Object.keys(contract).length > 0 ? contract : await module(zodEntity, `${name}.ts`);
    const stamped = obj.fields().filter((f) => f.attr("autoSet") !== undefined).map((f) => f.name);
    const add = (schemaName: string, parserName: string, stamps: string[]): void => {
      const schema = zod[schemaName] as ZodLike | undefined;
      const parse = parsers[parserName] as Parser | undefined;
      if (schema?.safeParse !== undefined && parse !== undefined) out.push({ label: `${schemaName} / ${parserName}`, schema, parse, stamped: stamps });
    };
    const isValue = obj.subType === "value";
    add(`${name}Schema`, `parse${name}`, []);
    // A discriminator base's Zod create schema has no discriminator and drops the one it is sent, so
    // it cannot say which subtype to make. The plain one is the union of the subtypes' instead.
    if (obj.attr("discriminator") !== undefined && obj.attr("discriminatorValue") === undefined) continue;
    add(`${name}InsertSchema`, `parse${name}Create`, stamped);
    // A subtype's base one, because its other schema with nulls leaves the discriminator to the URL.
    const withNulls = [`${name}InsertWithNullsBaseSchema`, `${name}InsertWithNullsSchema`].find((n) => zod[n] !== undefined);
    if (withNulls !== undefined) add(withNulls, `parse${name}CreateWithNulls`, stamped);
    // As it is read, a value object with no member sent as null is held to the same schema.
    if (isValue && wireFormatOf(root).nullMembers === "omit") add(`${name}InsertSchema`, `parse${name}`, stamped);
    add(`${name}UpdateSchema`, `parse${name}Patch`, stamped);
  }
  return out;
}

describe("the same verdict as the Zod contracts", () => {
  const sent = [
    "AddressInsertSchema / parseAddressCreate", "WindowInsertSchema / parseWindowCreate",
    "EverythingInsertSchema / parseEverythingCreate", "TicketInsertSchema / parseTicketCreate", "TicketUpdateSchema / parseTicketPatch",
    "OrderInsertSchema / parseOrderCreate", "OrderInsertWithNullsSchema / parseOrderCreateWithNulls", "OrderUpdateSchema / parseOrderPatch",
  ];
  const read = ["AddressInsertSchema / parseAddress", "WindowInsertSchema / parseWindow", "EverythingInsertSchema / parseEverything"];
  interface Case { title: string; file: string; expected: string[]; dialect?: Dialect; mode?: "date" | "string"; nullMembers?: NullMembers }
  const cases: Case[] = [
    // A row with a value object in it follows the setting there too, which its Zod schema does not:
    // the last describe block holds that to the JSON Schema instead.
    { title: "the shop model, null members native", file: SHOP_MODEL, nullMembers: "native", expected: sent },
    { title: "the shop model, null members emitted", file: SHOP_MODEL, nullMembers: "emit", expected: sent },
    { title: "the shop model, null members omitted", file: SHOP_MODEL, nullMembers: "omit", expected: [...sent, ...read, "OrderSchema / parseOrder"] },
    { title: "the rules model", file: RULES_MODEL, expected: ["DecisionInputInsertSchema / parseDecisionInputCreate"] },
    { title: "the fitness model", file: FITNESS_MODEL, nullMembers: "omit", expected: [
      "AllTypesInsertSchema / parseAllTypesCreate", "AllTypesInsertWithNullsSchema / parseAllTypesCreateWithNulls",
      "CouponAuthInsertWithNullsBaseSchema / parseCouponAuthCreateWithNulls", "BridgeAuthSchema / parseBridgeAuth", "ProgramViewSchema / parseProgramView",
    ] },
    { title: "the fitness model on MySQL, timestamps as Date", file: FITNESS_MODEL, nullMembers: "omit", dialect: "mysql", mode: "date", expected: ["AllTypesInsertWithNullsSchema / parseAllTypesCreateWithNulls"] },
  ];
  for (const { title, file, dialect, mode, nullMembers, expected } of cases) {
    test(title, async () => {
      const root = nullMembers === undefined ? await load(file) : await loadWith(file, nullMembers);
      const pool = poolFor(root.children().filter(isMetaObject));
      const all = await pairs(root, dialect, mode);
      const found = nullMembers === "native" || nullMembers === "emit" ? all.filter((p) => !p.label.startsWith("OrderSchema")) : all;
      expect(found.map((p) => p.label)).toEqual(expect.arrayContaining(expected));
      for (const p of found) {
        const tally = compare(p.label, p.schema, p.parse, pool, p.stamped);
        expect({ label: p.label, both: tally.accepted > 0 && tally.refused > 0 }).toEqual({ label: p.label, both: true });
      }
    });
  }

  test("a value object that refers to itself", async () => {
    // Apart from the Zod contracts: a schema that names itself fails when its module is loaded.
    const dir = makeScratchDir("plain-contracts-");
    scratch.push(dir);
    const file = join(dir, "meta.tree.json");
    writeFileSync(file, JSON.stringify({ "metadata.root": { package: "acme", children: [{ "object.value": { name: "Category", children: [
      { "field.string": { name: "label", "@required": true } },
      { "field.object": { name: "parent", "@objectRef": "Category" } },
      { "field.object": { name: "children", isArray: true, "@objectRef": "Category" } },
    ] } }] } }));
    const g = await generate(await load(file), [plainContracts()], { layout: "flat" });
    expect(compile(g.out, Object.keys(g.files))).toEqual([]);
    const { parseCategory } = await import(pathToFileURL(join(g.out, "Category.plain.ts")).href) as { parseCategory: Parser };
    const tree = { label: "a", parent: { label: "b" }, children: [{ label: "c", children: [{ label: "d" }] }] };
    expect(parseCategory(tree)).toEqual({ ok: true, value: tree });
    expect(parseCategory({ label: "a", children: [{ label: "c", children: [{}] }] })).toEqual({
      ok: false,
      problems: [{ path: ["children", 0, "children", 0, "label"], message: "is required (a string)" }],
    });
  });

  test("a discriminator base takes any of its subtypes and refuses an unknown one", async () => {
    const plain = await generate(await load(FITNESS_MODEL), [plainContracts()], { layout: "flat" });
    const { parseAuth } = await import(pathToFileURL(join(plain.out, "Auth.plain.ts")).href) as { parseAuth: Parser };
    const refused = parseAuth({ type: "Nope" });
    expect(refused).toEqual({ ok: false, problems: [{ path: ["type"], message: "must be one of Bridge, Coupon, Permit, Referral" }] });
    expect((parseAuth({ type: "constructor" }) as { ok: boolean }).ok).toBe(false);
  });
});

describe("what is written", () => {
  let gen: Generated;
  beforeAll(async () => {
    gen = await generate(await load(SHOP_MODEL), [plainContracts()]);
  });

  test("a module per object, the readers and the shared enums", () => {
    expect(Object.keys(gen.files).sort()).toEqual([
      ...["Address", "Everything", "Order", "Ticket", "Window"].map((n) => `acme/shop/${n}.plain.ts`),
      "enums.plain.ts",
      "plain-contracts.ts",
    ]);
  });

  test("compiles with no package installed and no ambient types", async () => {
    expect(compile(gen.out, Object.keys(gen.files))).toEqual([]);
    for (const [model, layout] of [[FITNESS_MODEL, "flat"], [RULES_MODEL, "package"]] as const) {
      const g = await generate(await load(model), [plainContracts()], { layout });
      expect(compile(g.out, Object.keys(g.files))).toEqual([]);
      const date = await generate(await load(model), [plainContracts()], { layout, timestampMode: "date" });
      expect(compile(date.out, Object.keys(date.files))).toEqual([]);
    }
    proveCase("own/plain-contracts");
  });

  test("every import is of a generated file", () => {
    for (const [file, text] of Object.entries(gen.files)) {
      const packages = ts.preProcessFile(text).importedFiles.map((i) => i.fileName).filter((s) => !s.startsWith("."));
      expect({ file, packages }).toEqual({ file, packages: [] });
    }
  });

  test("every problem is listed, and its path leads into nested objects and arrays", async () => {
    const { parseEverything } = await import(pathToFileURL(join(gen.out, "acme/shop/Everything.plain.ts")).href) as { parseEverything: Parser };
    const r = parseEverything({ code: "ab", maybeEmpty: "", count: 0, home: { street: "Main" }, others: [{ street: "A" }, { street: "" }] });
    expect(r).toEqual({
      ok: false,
      problems: [
        { path: ["count"], message: "must be at least 1" },
        { path: ["others", 1, "street"], message: "must be at least 1 characters long" },
      ],
    });
  });

  test("a filter keeps what a kept object refers to", async () => {
    const g = await generate(await load(SHOP_MODEL), [plainContracts({ filter: (o) => o.name === "Ticket" })]);
    expect(Object.keys(g.files).sort()).toEqual([
      "acme/shop/Address.plain.ts", "acme/shop/Ticket.plain.ts", "enums.plain.ts", "plain-contracts.ts",
    ]);
  });
});

/** The Zod value schema leaves a member with no value out, whatever the project says; the JSON Schema
 *  of the same shape follows `wire.nullMembers`, so it is the oracle here. */
describe("a value object as it is read follows wire.nullMembers", () => {
  const SETTINGS: [NullMembers, { absent: boolean; sentNull: boolean }][] = [
    ["native", { absent: true, sentNull: true }],
    ["emit", { absent: false, sentNull: true }],
    ["omit", { absent: true, sentNull: false }],
  ];
  for (const [nullMembers, expected] of SETTINGS) {
    test(nullMembers, async () => {
      const root = await loadWith(SHOP_MODEL, nullMembers);
      const g = await generate(root, [plainContracts()], { layout: "flat" });
      expect(compile(g.out, Object.keys(g.files))).toEqual([]);
      const parser = async (name: string, shape = name): Promise<Parser> =>
        (await import(pathToFileURL(join(g.out, `${name}.plain.ts`)).href) as Record<string, Parser>)[`parse${shape}`]!;

      const entries = collectContractEntries(contractObjects(root.children().filter(isMetaObject), root), root, (_from, target, shape) => `${target.name}.${shape}`);
      const ajv = ajvOver(entries.map((e) => ({ ...e.schema, $id: `${e.obj.name}.${e.shape}` })));
      // Every member has a value in these, so they are valid under each setting.
      const address = { street: "Main", postcode: "12345" };
      const window = { low: 1, high: 2, mode: "closed", reason: "r", shortest: "PT1H", longest: "PT2H", phone: "1", mail: "a" };
      const everything = {
        code: "ab", maybeEmpty: "", email: "a@b.co", host: "example.com", count: 1, big: 1, ratio: 0.5, score: 1, active: true,
        day: "2026-01-31", at: "10:30:00", instant: "2026-01-31T10:30:00Z", wallClock: "2026-01-31T10:30:00", takes: "PT1H",
        price: "1.5", anyDecimal: "1", cents: 1, ref: "123e4567-e89b-12d3-a456-426614174000", link: "http://example.com/",
        ip: "10.0.0.1", size: "S", channel: "web", tags: ["a"], counts: [1], sizes: ["S"], home: address, others: [address],
        window, bag: {}, labels: { a: "x" }, totals: { a: 1 }, places: { a: address },
      };
      for (const [name, doc] of Object.entries({ Address: address, Everything: everything })) {
        const parse = await parser(name);
        const obj = root.children().filter(isMetaObject).find((o) => o.name === name)!;
        const valid = ajv.getSchema(`${name}.read`)!;
        expect({ name, r: parse(doc) }).toEqual({ name, r: { ok: true, value: doc } });
        expect({ name, valid: valid(doc) }).toEqual({ name, valid: true });
        for (const f of obj.fields()) {
          // A raw jsonb member takes any value, null included, so neither side says anything of it.
          if (f.name === "bag") continue;
          const absent = setAt(doc, [f.name], undefined);
          const sentNull = setAt(doc, [f.name], null);
          const required = f.attr("required") === true;
          const verdicts = { member: f.name, absent: parse(absent).ok, sentNull: parse(sentNull).ok };
          expect(verdicts).toEqual({ member: f.name, absent: valid(absent) as boolean, sentNull: valid(sentNull) as boolean });
          expect(verdicts).toEqual({ member: f.name, ...(required ? { absent: false, sentNull: false } : expected) });
        }
      }

      // The setting reaches a value object inside another one, and inside an entity that is read.
      const inside = { ...everything, home: { street: "Main" } };
      expect((await parser("Everything"))(inside).ok).toBe(expected.absent);
      const ticket = { id: "1", title: "t", address: { street: "Main" } };
      expect((await parser("Ticket"))(ticket).ok).toBe(expected.absent);
      // What is sent leaves the member out, under every setting.
      expect((await parser("Everything", "EverythingCreate"))(inside).ok).toBe(true);
      expect((await parser("Ticket", "TicketCreate"))(ticket).ok).toBe(true);
      expect((await parser("Address", "AddressCreate"))({ street: "Main", postcode: null }).ok).toBe(false);
    });
  }
});
