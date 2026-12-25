// Form rendering driven by `takesInput(field, mode)` (Fault 3):
//   - On create: fields that take no input (origin.*, @autoSet, @mutability: readOnly) are not drawn;
//     write-once and assigned-key fields render inputs.
//   - On edit: fields that take no input on update (origin.*, @autoSet, @mutability: readOnly,
//     @mutability: writeOnce, assigned primary keys) render as read-only values without an input.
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
await import(join(REACT_PKG, "test/setup.ts"));
const reactRuntime = await import(join(REACT_PKG, "src/index.ts"));
const React = fromReact("react");
const { cleanup, fireEvent, render, waitFor } = fromReact("@testing-library/react");

let tmp: string;
beforeEach(() => { tmp = mkdtempSync(join(process.env.DEV_SCRATCH ?? tmpdir(), "form-takes-input-")); });
afterEach(() => { cleanup(); rmSync(tmp, { recursive: true, force: true }); });

type Json = Record<string, unknown>;

const EXTENDED_MODEL: Json[] = [
  {
    "object.entity": {
      name: "Customer",
      children: [
        { "source.rdb": { "@table": "customers" } },
        { "field.long": { name: "id" } },
        { "field.string": { name: "name", "@required": true, "@maxLength": 80 } },
        { "identity.primary": { name: "id", "@fields": "id", "@generation": "increment" } },
      ],
    },
  },
  {
    "object.entity": {
      name: "OrderBase",
      abstract: true,
      children: [
        { "field.long": { name: "id" } },
        { "field.long": { name: "customerId", "@required": true } },
        { "field.string": { name: "orderNumber", "@required": true, "@mutability": "writeOnce" } },
        { "field.string": { name: "memo" } },
        { "field.string": { name: "externalRef", "@mutability": "readOnly" } },
        { "field.timestamp": { name: "createdAt", "@autoSet": "onCreate" } },
        { "field.timestamp": { name: "updatedAt", "@autoSet": "onUpdate" } },
        { "relationship.association": { name: "customer", "@objectRef": "Customer", "@cardinality": "one" } },
        { "identity.primary": { name: "id", "@fields": "id", "@generation": "increment" } },
        { "identity.reference": { name: "fkCustomer", "@fields": "customerId", "@references": "Customer" } },
      ],
    },
  },
  {
    "object.entity": {
      name: "OrderExtended",
      extends: "OrderBase",
      children: [
        { "source.rdb": { "@role": "primary", "@table": "orders" } },
        { "source.rdb": { "@role": "replica", "@kind": "view", "@view": "v_order_extended" } },
        {
          "field.string": {
            name: "customerName",
            children: [
              { "origin.passthrough": { "@from": "Customer.name", "@via": "OrderExtended.customer" } },
            ],
          },
        },
      ],
    },
  },
  {
    "object.entity": {
      name: "Plan",
      children: [
        { "source.rdb": { "@table": "plans" } },
        { "field.string": { name: "code" } },
        { "field.string": { name: "title", "@required": true } },
        { "identity.primary": { name: "pk", "@fields": "code" } },
      ],
    },
  },
];

async function generateAndLoad(children: Json[], opts: { appendOnly?: string[]; componentMap?: string } = {}): Promise<{
  load: (module: string) => Json;
  readText: (file: string) => string;
}> {
  const { root, errors } = await new MetaDataLoader({ strict: true }).load([
    new InMemoryStringSource(JSON.stringify({ "metadata.root": { package: "acme", children } })),
  ]);
  expect(errors.map((e) => e.message)).toEqual([]);
  if (opts.appendOnly !== undefined) root.appendOnly = opts.appendOnly;
  await runGen({
    config: defineConfig({
      outDir: tmp, extStyle: "none", dbImport: "../db", dialect: "postgres", outputLayout: "flat",
      generators: [entityFile(), formFile(opts.componentMap ? { componentMap: opts.componentMap } : undefined)],
    }),
    metadata: root,
  });
  const zod = fromCodegen("zod");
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
  return { load, readText: (f: string) => readFileSync(join(tmp, f), "utf-8") };
}

function typeErrors(module: string): string[] {
  const packageDir = (from: NodeRequire, name: string) => dirname(from.resolve(`${name}/package.json`));
  const program = ts.createProgram([join(tmp, `${module}.form.tsx`)], {
    strict: true, exactOptionalPropertyTypes: true, noUncheckedIndexedAccess: true, noUnusedLocals: true,
    noEmit: true, skipLibCheck: true, types: [],
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler, jsx: ts.JsxEmit.ReactJSX, baseUrl: tmp,
    paths: {
      zod: [packageDir(fromCodegen, "zod")],
      react: [packageDir(fromReact, "@types/react")],
      "react/jsx-runtime": [join(packageDir(fromReact, "@types/react"), "jsx-runtime")],
      "react-hook-form": [packageDir(fromReact, "react-hook-form")],
      "drizzle-orm": [packageDir(fromCodegen, "drizzle-orm")],
      "drizzle-orm/*": [join(packageDir(fromCodegen, "drizzle-orm"), "*")],
      "@metaobjectsdev/react": [join(REACT_PKG, "src/index.ts")],
    },
  });
  return ts.getPreEmitDiagnostics(program)
    .filter((d) => d.file === undefined || d.file.fileName.endsWith(".form.tsx"))
    .map((d) => `${basename(d.file?.fileName ?? "")}: ${ts.flattenDiagnosticMessageText(d.messageText, " ")}`);
}

describe("generated form — takesInput(field, mode)", () => {
  test("CREATE draws only fields that take input; joined, @autoSet and @mutability:readOnly are absent", async () => {
    const { load } = await generateAndLoad(EXTENDED_MODEL);
    const Form = load("OrderExtended.form").OrderExtendedForm;
    const { container } = render(React.createElement(Form, { onSubmit: () => {} }));

    // Writable + writeOnce fields have inputs on create.
    expect(container.querySelector('[name="customerId"]')).not.toBeNull();
    expect(container.querySelector('[name="orderNumber"]')).not.toBeNull();
    expect(container.querySelector('[name="memo"]')).not.toBeNull();

    // Joined, readOnly, and @autoSet fields have no inputs and are not drawn on create.
    for (const name of ["customerName", "externalRef", "createdAt", "updatedAt"]) {
      expect(container.querySelector(`[name="${name}"]`), name).toBeNull();
    }
    expect(container.querySelectorAll(".metaobjects-field-value").length).toBe(0);
    expect(container.textContent).not.toContain("Customer Name");
    expect(container.textContent).not.toContain("External Ref");
    expect(container.textContent).not.toContain("Created At");
    expect(container.textContent).not.toContain("Updated At");
  });

  test("EDIT draws joined, @autoSet, @mutability:readOnly and writeOnce fields as read-only values without inputs", async () => {
    const { load } = await generateAndLoad(EXTENDED_MODEL);
    const Form = load("OrderExtended.form").OrderExtendedForm;
    let submitted: Json | undefined;
    const row = {
      id: 11,
      customerId: 2,
      orderNumber: "ORD-011",
      memo: "Original",
      externalRef: "EXT-99",
      createdAt: "2026-12-20T10:00:00Z",
      updatedAt: "2026-12-24T12:00:00Z",
      customerName: "Globex",
    };
    const { container } = render(React.createElement(Form, {
      defaultValues: row,
      onSubmit: (values: Json) => { submitted = values; },
    }));

    // Writable fields still have inputs on edit.
    expect(container.querySelector('[name="customerId"]')).not.toBeNull();
    expect(container.querySelector('[name="memo"]')).not.toBeNull();

    // Joined, readOnly, @autoSet, and writeOnce fields have NO inputs on edit...
    for (const name of ["customerName", "externalRef", "createdAt", "updatedAt", "orderNumber"]) {
      expect(container.querySelector(`[name="${name}"]`), name).toBeNull();
    }
    // ...and their values are displayed read-only.
    const values = [...container.querySelectorAll(".metaobjects-field-value")].map((el) => (el as { textContent: string }).textContent);
    expect(values).toContain("Globex");
    expect(values).toContain("EXT-99");
    expect(values).toContain("2026-12-20T10:00:00Z");
    expect(values).toContain("2026-12-24T12:00:00Z");
    expect(values).toContain("ORD-011");

    // Submitting an edited memo succeeds and sends only update-accepted fields.
    fireEvent.input(container.querySelector('[name="memo"]')!, { target: { value: "Updated" } });
    fireEvent.click(container.querySelector("button[type=submit]")!);
    await waitFor(() => { if (submitted === undefined) throw new Error("pending"); }, { timeout: 500 });
    expect(submitted!.memo).toBe("Updated");
    expect(submitted!.customerId).toBe(2);
    expect("customerName" in submitted!).toBe(false);
    expect("externalRef" in submitted!).toBe(false);
    expect("orderNumber" in submitted!).toBe(false);
    expect("createdAt" in submitted!).toBe(false);
  });

  test("assigned primary key renders an input on create and a read-only value on edit", async () => {
    const { load } = await generateAndLoad(EXTENDED_MODEL);
    const Form = load("Plan.form").PlanForm;

    const createView = render(React.createElement(Form, { onSubmit: () => {} }));
    expect(createView.container.querySelector('[name="code"]')).not.toBeNull();
    expect(createView.container.querySelectorAll(".metaobjects-field-value").length).toBe(0);
    cleanup();

    const editView = render(React.createElement(Form, {
      defaultValues: { code: "pro", title: "Pro" },
      onSubmit: () => {},
    }));
    expect(editView.container.querySelector('[name="code"]')).toBeNull();
    expect(editView.container.querySelector('[name="title"]')).not.toBeNull();
    const values = [...editView.container.querySelectorAll(".metaobjects-field-value")].map((el) => (el as { textContent: string }).textContent);
    expect(values).toEqual(["pro"]);
  });

  test("append-only (create-only) form omits non-input fields altogether and keeps writeOnce inputs", async () => {
    const { readText } = await generateAndLoad([
      {
        "object.entity": {
          name: "AuditLog",
          children: [
            { "source.rdb": { "@table": "audit_logs" } },
            { "field.long": { name: "id" } },
            { "field.string": { name: "event", "@required": true, "@mutability": "writeOnce" } },
            { "field.string": { name: "source", "@mutability": "readOnly" } },
            { "field.timestamp": { name: "createdAt", "@autoSet": "onCreate" } },
            { "identity.primary": { name: "id", "@fields": "id", "@generation": "increment" } },
          ],
        },
      },
    ], { appendOnly: ["acme::AuditLog"] });
    const src = readText("AuditLog.form.tsx");
    expect(src).toContain("form.input.event");
    expect(src).not.toContain("source");
    expect(src).not.toContain("createdAt");
    expect(src).not.toContain("metaobjects-field-value");
  });

  test("generated extended-object form compiles cleanly under strict TypeScript", async () => {
    await generateAndLoad(EXTENDED_MODEL);
    expect(typeErrors("OrderExtended")).toEqual([]);
    expect(typeErrors("Plan")).toEqual([]);
  }, 60_000);
});
