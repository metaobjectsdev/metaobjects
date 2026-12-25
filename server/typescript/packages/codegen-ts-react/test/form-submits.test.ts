// What a generated form SUBMITS. Each case generates the entity module and the form, runs them
// in a DOM, types into the inputs and presses the button, because both defects this file holds
// (a number typed into an input reaching the schema as a string, and a create form refused over
// a field it does not show) read fine in the generated text and only fail in the browser.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import ts from "typescript";
import { defineConfig, runGen } from "@metaobjectsdev/codegen-ts";
import { entityFile } from "@metaobjectsdev/codegen-ts/generators";
import { InMemoryStringSource, MetaDataLoader } from "@metaobjectsdev/metadata";
import { formFile } from "../src/form-file.js";

const REACT_PKG = resolve(import.meta.dir, "../../../../../client/web/packages/react");
const fromReact = createRequire(join(REACT_PKG, "package.json"));
const fromCodegen = createRequire(resolve(import.meta.dir, "../../codegen-ts/package.json"));
// The DOM first: testing-library looks for `document` as it loads.
await import(join(REACT_PKG, "test/setup.ts"));
const reactRuntime = await import(join(REACT_PKG, "src/index.ts"));
const React = fromReact("react");
const { cleanup, fireEvent, render, waitFor } = fromReact("@testing-library/react");

let tmp: string;
beforeEach(() => { tmp = mkdtempSync(join(process.env.DEV_SCRATCH ?? tmpdir(), "form-submits-")); });
afterEach(() => { cleanup(); rmSync(tmp, { recursive: true, force: true }); });

type Json = Record<string, unknown>;
const entity = (name: string, children: Json[], attrs: Json = {}): Json => ({
  "object.entity": { name, ...attrs, children },
});
const PK: Json[] = [
  { "source.rdb": { "@table": "rows" } },
  { "field.long": { name: "id" } },
  { "identity.primary": { name: "pk", "@fields": "id", "@generation": "increment" } },
];

/** Generate the model, then evaluate its modules as CommonJS with `zod` bound to one version. */
async function generated(children: Json[], zod: unknown): Promise<(module: string) => Json> {
  const { root, errors } = await new MetaDataLoader().load([
    new InMemoryStringSource(JSON.stringify({ "metadata.root": { package: "acme", children } })),
  ]);
  expect(errors).toEqual([]);
  await runGen({
    config: defineConfig({
      outDir: tmp, extStyle: "none", dbImport: "../db", dialect: "sqlite", outputLayout: "flat",
      generators: [entityFile(), formFile()],
    }),
    metadata: root,
  });
  const loaded = new Map<string, Json>();
  const load = (name: string): Json => {
    const known = loaded.get(name);
    if (known !== undefined) return known;
    const exports: Json = {};
    loaded.set(name, exports);
    const read = (ext: string) => { try { return readFileSync(join(tmp, name + ext), "utf-8"); } catch { return undefined; } };
    const js = ts.transpileModule(read(".ts") ?? read(".tsx")!, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
    }).outputText;
    const require = (spec: string): unknown => {
      if (spec.startsWith(".")) return load(basename(spec));
      if (spec === "zod") return zod;
      if (spec === "@metaobjectsdev/react") return reactRuntime;
      return spec.startsWith("drizzle-orm") ? fromCodegen(spec) : fromReact(spec);
    };
    new Function("exports", "require", js)(exports, require);
    return exports;
  };
  return load;
}

interface Outcome { submitted: Json | undefined; errors: string[] }

/** Render `<name>Form`, set each named input, submit, and report what `onSubmit` received. */
async function submit(
  load: (module: string) => Json, name: string, typed: Record<string, string>, defaultValues?: Json,
): Promise<Outcome> {
  let submitted: Json | undefined;
  const Form = load(`${name}.form`)[`${name}Form`];
  const { container } = render(React.createElement(Form, {
    onSubmit: (values: Json) => { submitted = values; },
    ...(defaultValues !== undefined && { defaultValues }),
  }));
  for (const [field, value] of Object.entries(typed)) {
    const input = container.querySelector(`[name="${field}"]`)!;
    fireEvent.input(input, { target: { value } });
    // A currency input commits its amount when the user leaves it.
    fireEvent.blur(input);
  }
  fireEvent.click(container.querySelector("button[type=submit]")!);
  const errors = () => [...container.querySelectorAll("[role=alert]")].map((e) => (e as { textContent: string }).textContent);
  // A refusal over a field the form does not render shows no message anywhere, so time out quietly.
  await waitFor(() => { if (submitted === undefined && errors().length === 0) throw new Error("pending"); }, { timeout: 300 })
    .catch(() => {});
  const outcome = { submitted, errors: errors() };
  cleanup();
  return outcome;
}

/**
 * The workspace's @hookform/resolvers 3 rethrows a Zod 4 refusal instead of reporting it, so a
 * case that expects a refusal in the browser runs on Zod 3 only.
 */
const refusal = (v: string) => (v === "zod 3" ? test : test.skip);

const zods = [["zod 3", fromCodegen("zod")], ["zod 4", fromReact("zod")]] as const;

describe.each(zods)("a generated form submits numbers as numbers (%s)", (version, zod) => {
  const PRODUCT = [
    { "object.value": { name: "Size", children: [
      { "field.int": { name: "width" } },
      { "field.double": { name: "depth" } },
      { "field.string": { name: "unit" } },
    ] } },
    entity("Product", [
      ...PK,
      { "field.int": { name: "qty", "@required": true } },
      { "field.long": { name: "views" } },
      { "field.double": { name: "weight" } },
      { "field.currency": { name: "price", "@currency": "USD" } },
      { "field.int": { name: "rank", children: [{ "view.text": { name: "v" } }] } },
      { "field.int": { name: "score", children: [{ "view.textarea": { name: "v" } }] } },
      { "field.decimal": { name: "rate", "@precision": 10, "@scale": 4 } },
      { "field.string": { name: "code" } },
      { "field.object": { name: "size", "@objectRef": "Size", "@storage": "jsonb" } },
    ]),
  ];

  test("typed values reach onSubmit as numbers, in every kind of control", async () => {
    const load = await generated(PRODUCT, zod);
    const { submitted, errors } = await submit(load, "Product", {
      qty: "3", views: "12", weight: "1.5", price: "19.99", rank: "7", score: "40", rate: "0.1250", code: "007",
      "size.width": "20", "size.depth": "2.5", "size.unit": "5",
    });
    expect(errors).toEqual([]);
    expect(submitted).toEqual({
      // A currency is typed in major units and submitted in minor ones.
      qty: 3, views: 12, weight: 1.5, price: 1999, rank: 7, score: 40,
      // A decimal and a string stay text (the schema drops a decimal's trailing zeros).
      rate: "0.125", code: "007",
      size: { width: 20, depth: 2.5, unit: "5" },
    });
  });

  test("CREATE: a blank optional number is left out, never 0 or NaN", async () => {
    const load = await generated(PRODUCT, zod);
    const { submitted, errors } = await submit(load, "Product", { qty: "0", weight: "", "size.unit": "cm" });
    expect(errors).toEqual([]);
    expect(submitted!.qty).toBe(0);
    for (const name of ["views", "weight", "price", "rank", "score"]) expect(name in submitted!).toBe(false);
    expect(JSON.parse(JSON.stringify(submitted!.size))).toEqual({ unit: "cm" });
  });

  test("EDIT: an emptied optional number is sent as null, and an untouched one is kept", async () => {
    const load = await generated(PRODUCT, zod);
    const row = { qty: 3, views: 12, weight: 1.5, price: 1999, rank: 7, score: null, size: { width: 20, depth: 1, unit: "cm" } };
    const { submitted, errors } = await submit(load, "Product", { weight: "", price: "", rank: "", "size.width": "" }, row);
    expect(errors).toEqual([]);
    expect(submitted).toMatchObject({ qty: 3, views: 12, weight: null, price: null, rank: null, score: null });
    expect(JSON.parse(JSON.stringify(submitted!.size))).toEqual({ depth: 1, unit: "cm" });
  });

  refusal(version)("a blank required number is refused, not submitted as 0", async () => {
    const load = await generated(PRODUCT, zod);
    const { submitted, errors } = await submit(load, "Product", { qty: "" });
    expect(submitted).toBeUndefined();
    expect(errors).toHaveLength(1);
  });

  refusal(version)("text that is not a number is refused, not submitted as NaN", async () => {
    const load = await generated(PRODUCT, zod);
    const { submitted, errors } = await submit(load, "Product", { qty: "1", rank: "seven" });
    expect(submitted).toBeUndefined();
    expect(errors).toHaveLength(1);
  });
});

/** Type errors in one generated form, with `zod` resolved from one package. */
function typeErrors(zodFrom: NodeRequire, module: string, options: ts.CompilerOptions = {}): string[] {
  const packageDir = (from: NodeRequire, name: string) => dirname(from.resolve(`${name}/package.json`));
  const program = ts.createProgram([join(tmp, `${module}.form.tsx`)], {
    strict: true, exactOptionalPropertyTypes: true, noEmit: true, skipLibCheck: true, types: [],
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler, jsx: ts.JsxEmit.ReactJSX, baseUrl: tmp,
    paths: {
      zod: [packageDir(zodFrom, "zod")],
      react: [packageDir(fromReact, "@types/react")],
      "react/jsx-runtime": [join(packageDir(fromReact, "@types/react"), "jsx-runtime")],
      "react-hook-form": [packageDir(fromReact, "react-hook-form")],
      "drizzle-orm": [packageDir(fromCodegen, "drizzle-orm")],
      "drizzle-orm/*": [join(packageDir(fromCodegen, "drizzle-orm"), "*")],
      "@metaobjectsdev/react": [join(REACT_PKG, "src/index.ts")],
    },
    ...options,
  });
  return ts.getPreEmitDiagnostics(program)
    .filter((d) => d.file === undefined || d.file.fileName.endsWith(".form.tsx"))
    .map((d) => `${basename(d.file?.fileName ?? "")}: ${ts.flattenDiagnosticMessageText(d.messageText, " ")}`);
}

test("numeric fields bound without a number setter compile with noUnusedLocals", async () => {
  await generated([entity("Item", [
    ...PK,
    { "field.int": { name: "qty" } },
    { "field.currency": { name: "price", "@currency": "USD" } },
    { "field.currency": { name: "fee", "@currency": "USD", children: [{ "view.text": { name: "v" } }] } },
  ])], fromCodegen("zod"));
  expect(typeErrors(fromCodegen, "Item", { noUnusedLocals: true })).toEqual([]);
}, 60_000);

describe.each(zods)("a create form is checked against the fields it shows (%s)", (version, zod) => {
  const HIDDEN: Json = { "field.string": { name: "tenantId", "@required": true, "@formExclude": true } };
  const TITLE: Json = { "field.string": { name: "title", "@required": true, "@maxLength": 5 } };
  const RANGE: Json[] = [{ "field.int": { name: "low" } }, { "field.int": { name: "high" } }];
  const lte = (name: string, left: string, right: string): Json => ({
    "validator.comparison": { name, "@left": left, "@op": "lte", "@right": right },
  });

  test("a required field the form leaves out does not block it, and the server still asks for it", async () => {
    const load = await generated([entity("Note", [...PK, TITLE, HIDDEN])], zod);
    expect(await submit(load, "Note", { title: "Hi" })).toEqual({ submitted: { title: "Hi" }, errors: [] });
    const server = load("Note").NoteInsertSchema as { safeParse(v: unknown): { success: boolean } };
    expect(server.safeParse({ title: "Hi" }).success).toBe(false);
    expect(server.safeParse({ title: "Hi", tenantId: "t1" }).success).toBe(true);
  });

  test("a refined entity's create passes with only the shown fields", async () => {
    const load = await generated([entity("Band", [
      ...PK, TITLE, HIDDEN, ...RANGE,
      { "field.int": { name: "cap", "@required": true, "@formExclude": true } },
      lte("order", "low", "high"),
      // Reads a field the form does not show, so only the server can check it.
      lte("capped", "high", "cap"),
    ])], zod);
    expect(await submit(load, "Band", { title: "Hi", low: "1", high: "2" }))
      .toEqual({ submitted: { title: "Hi", low: 1, high: 2 }, errors: [] });
  });

  refusal(version)("the fields it does show, and the rules over them, are still checked", async () => {
    const load = await generated([entity("Band", [...PK, TITLE, HIDDEN, ...RANGE, lte("order", "low", "high")])], zod);
    for (const typed of [{ title: "Hi", low: "3", high: "2" }, { title: "Too long" }]) {
      const { submitted, errors } = await submit(load, "Band", typed);
      expect(submitted).toBeUndefined();
      expect(errors).toHaveLength(1);
    }
  });

  test("a form with its own create schema and number inputs compiles", async () => {
    await generated([entity("Band", [
      ...PK, TITLE, HIDDEN, ...RANGE, lte("order", "low", "high"),
      { "field.int": { name: "note", children: [{ "view.textarea": { name: "v" } }] } },
    ])], zod);
    expect(typeErrors(version === "zod 3" ? fromCodegen : fromReact, "Band")).toEqual([]);
  }, 60_000);

  test("a rule that needs a field the form does not show is left to the server", async () => {
    const load = await generated([entity("Flag", [
      ...PK, TITLE,
      { "field.boolean": { name: "locked", "@formExclude": true } },
      { "field.string": { name: "reason" } },
      { "field.string": { name: "ticket", "@formExclude": true } },
      { "validator.requiredWhen": { name: "why", "@field": "ticket", "@when": "reason", "@equals": "x" } },
    ])], zod);
    expect(await submit(load, "Flag", { title: "Hi", reason: "x" }))
      .toEqual({ submitted: { title: "Hi", reason: "x" }, errors: [] });
  });

  test("a rule over a read-only field stays out of the create check, shown or not", async () => {
    const load = await generated([entity("Flag", [
      ...PK, TITLE,
      { "field.string": { name: "lockedBy", "@mutability": "readOnly" } },
      { "field.string": { name: "reason" } },
      { "field.string": { name: "ticket", "@formExclude": true } },
      { "validator.requiredWhen": { name: "locked", "@field": "lockedBy", "@when": "reason", "@equals": "x" } },
      { "validator.requiredWhen": { name: "why", "@field": "ticket", "@when": "reason", "@equals": "x" } },
    ])], zod);
    expect(await submit(load, "Flag", { title: "Hi", reason: "x" }))
      .toEqual({ submitted: { title: "Hi", reason: "x" }, errors: [] });
  });

  test("a TPH subtype's form follows the same rule, with and without cross-field rules", async () => {
    for (const rules of [[], [lte("order", "low", "high")]]) {
      const load = await generated([
        entity("Auth", [
          { "field.enum": { name: "kind", "@values": ["Bridge"] } }, ...PK, HIDDEN,
        ], { "@discriminator": "kind" }),
        entity("BridgeAuth", [...RANGE, ...rules], { extends: "Auth", "@discriminatorValue": "Bridge" }),
      ], zod);
      expect(await submit(load, "BridgeAuth", { low: "1", high: "2" }))
        .toEqual({ submitted: { low: 1, high: 2 }, errors: [] });
    }
  });
});
