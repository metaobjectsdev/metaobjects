// End-to-end behavioral, rendering, and strict-compile tests for whole generated
// TypeScript forms (build 12):
//   - sections (`group` entries in order)
//   - joined record sections (`relationship.group` in `update`, §5.6 B) + `create` refusal
//   - dependent fields (`validator.presentIff` & `validator.requiredWhen`), never sending hidden old values
//   - related-record picker (`search=<typed>&limit=20`, rows drawn with `choice`, keyboard nav)
//   - defaults cascade (`@default` -> `parent` -> `initialValues` -> `draft`), `form.draft`, `form.warnUnsaved`
//   - operation input forms (`@inputRef` value object inheriting views & validators)
//   - typed `fields` / `sections` hooks, `onDone`, and headless `use<Entity>Form()` data hook
//   - optimistic concurrency lock value sent as `If-Match` + 409 conflict keeping typed edits
//   - server validation issues mapped to fields + refusal sentences & labels from `words`

import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import ts from "typescript";
import { CodegenError, defineConfig, runGen } from "@metaobjectsdev/codegen-ts";
import { entityFile } from "@metaobjectsdev/codegen-ts/generators";
import { InMemoryStringSource, MetaDataLoader } from "@metaobjectsdev/metadata";
import { formFile } from "../src/index.js";

setDefaultTimeout(60_000);

const REPO = resolve(import.meta.dir, "../../../../..");
const PACKAGES = resolve(import.meta.dir, "..", "..");
const CLIENT = resolve(REPO, "client", "web", "packages");
const REACT_PKG = join(CLIENT, "react");
const fromReact = createRequire(join(REACT_PKG, "package.json"));
const fromCodegen = createRequire(join(PACKAGES, "codegen-ts", "package.json"));

await import(join(REACT_PKG, "test/setup.ts"));
const reactRuntime = await import(join(REACT_PKG, "src/index.ts"));
const runtimeWeb = await import(join(CLIENT, "runtime-web", "src", "index.ts"));
const React = fromReact("react");
const { cleanup, fireEvent, render, waitFor } = fromReact("@testing-library/react");

const g = globalThis as Record<string, unknown>;
const win = g.window as Record<string, unknown> | undefined;
for (const name of ["HTMLElement", "Element", "Node", "FileList", "File", "Blob"]) {
  if (g[name] === undefined && win !== undefined) g[name] = win[name];
}

const dirs: string[] = [];
afterEach(() => {
  cleanup();
  while (dirs.length > 0) {
    rmSync(dirs.pop()!, { recursive: true, force: true });
  }
});

function scratchDir(prefix: string): string {
  const base = process.env.DEV_SCRATCH && process.env.DEV_SCRATCH !== "" ? process.env.DEV_SCRATCH : tmpdir();
  const dir = mkdtempSync(join(base, prefix));
  dirs.push(dir);
  return dir;
}

type Json = Record<string, unknown>;

async function loadModel(children: Json[]) {
  const { root, errors } = await new MetaDataLoader({ strict: true }).load([
    new InMemoryStringSource(JSON.stringify({ "metadata.root": { package: "shop", children } })),
  ]);
  expect(errors.map((e) => `${(e as { code?: string }).code ?? ""}: ${e.message}`)).toEqual([]);
  return root;
}

const COMPILER_OPTIONS: ts.CompilerOptions = {
  strict: true,
  exactOptionalPropertyTypes: true,
  noUncheckedIndexedAccess: true,
  verbatimModuleSyntax: true,
  isolatedModules: true,
  jsx: ts.JsxEmit.ReactJSX,
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  lib: ["lib.es2023.d.ts", "lib.dom.d.ts"],
  types: [],
  skipLibCheck: true,
  noEmit: true,
  paths: {
    "@metaobjectsdev/runtime-web": [join(CLIENT, "runtime-web", "src", "index.ts")],
    "@metaobjectsdev/runtime-ts": [join(PACKAGES, "runtime-ts", "src", "index.ts")],
    "@metaobjectsdev/runtime-ts/*": [join(PACKAGES, "runtime-ts", "src", "*")],
    "@metaobjectsdev/react": [join(CLIENT, "react", "src", "index.ts")],
    "@metaobjectsdev/react/*": [join(CLIENT, "react", "src", "*")],
    "react": [join(CLIENT, "react", "node_modules", "@types", "react")],
    "react/*": [join(CLIENT, "react", "node_modules", "@types", "react", "*")],
    "react-hook-form": [join(CLIENT, "react", "node_modules", "react-hook-form")],
    "@hookform/resolvers/*": [join(CLIENT, "react", "node_modules", "@hookform/resolvers", "*")],
    "zod": [join(CLIENT, "react", "node_modules", "zod")],
    "zod/*": [join(CLIENT, "react", "node_modules", "zod", "*")],
    "drizzle-orm": [join(PACKAGES, "codegen-ts", "node_modules", "drizzle-orm")],
    "drizzle-orm/*": [join(PACKAGES, "codegen-ts", "node_modules", "drizzle-orm", "*")],
  },
};

function compile(dir: string, files: string[]): string[] {
  const program = ts.createProgram(files.map((f) => join(dir, f)), COMPILER_OPTIONS);
  return ts.getPreEmitDiagnostics(program).map((d) => {
    const where = d.file !== undefined && d.start !== undefined
      ? `${d.file.fileName.replace(`${dir}/`, "")}:${d.file.getLineAndCharacterOfPosition(d.start).line + 1}`
      : "(global)";
    return `${where} TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, "\n")}`;
  });
}

function makeEvaluator(outDir: string) {
  const cache = new Map<string, Record<string, unknown>>();
  const load = (name: string): Record<string, unknown> => {
    const hit = cache.get(name);
    if (hit !== undefined) return hit;
    const exports: Record<string, unknown> = {};
    cache.set(name, exports);
    const read = (ext: string): string | undefined => {
      try { return readFileSync(join(outDir, name + ext), "utf8"); } catch { return undefined; }
    };
    const src = read(".tsx") ?? read(".ts");
    if (src === undefined) throw new Error(`Module not found in ${outDir}: ${name}`);
    const js = ts.transpileModule(src, {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.ReactJSX,
      },
    }).outputText;
    const req = (spec: string): unknown => {
      if (spec === "../db") return { db: undefined };
      if (spec.startsWith(".")) return load(basename(spec).replace(/\.[jt]sx?$/, ""));
      if (spec === "@metaobjectsdev/runtime-web") return runtimeWeb;
      if (spec === "@metaobjectsdev/react") return reactRuntime;
      if (spec === "zod") return fromCodegen("zod");
      if (spec.startsWith("drizzle-orm")) return fromCodegen(spec);
      return fromReact(spec);
    };
    new Function("exports", "require", js)(exports, req);
    return exports;
  };
  return load;
}

const WHOLE_SHOP_MODEL: Json[] = [
  {
    "object.entity": {
      name: "Customer",
      children: [
        { "source.rdb": { "@table": "customers" } },
        { "field.long": { name: "id" } },
        { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
        { "field.string": { name: "name", "@required": true } },
        {
          "field.string": {
            name: "email",
            children: [
              {
                "view.text": {
                  name: "entry",
                  "@title": "Contact Email",
                  children: [
                    { "validator.regex": { name: "emailFmt", "@pattern": "[^@ ]+@[^@ ]+" } },
                  ],
                },
              },
            ],
          },
        },
        { "field.timestamp": { name: "updatedAt", "@autoSet": "onUpdate" } },
        { "group.views": { name: "choice", "@views": ["name"] } },
        { "group.views": { name: "contact", "@title": "Contact", "@views": ["name", "email.entry"] } },
      ],
    },
  },
  {
    "object.entity": {
      name: "Order",
      children: [
        { "source.rdb": { "@table": "orders" } },
        { "field.long": { name: "id" } },
        { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
        { "field.string": { name: "orderNumber", "@required": true } },
        { "field.long": { name: "customerId" } },
        { "identity.reference": { name: "fkCustomer", "@fields": ["customerId"], "@references": "Customer" } },
        {
          "field.enum": {
            name: "status",
            "@values": ["pending", "shipped", "refunded"],
            "@required": true,
            "@default": "pending",
          },
        },
        { "field.string": { name: "refundReason" } },
        { "field.string": { name: "promoNote" } },
        { "field.string": { name: "notes" } },
        { "field.timestamp": { name: "createdAt", "@autoSet": "onCreate" } },
        { "field.timestamp": { name: "updatedAt", "@autoSet": "onUpdate" } },
        { "validator.presentIff": { name: "refundReasonIff", "@field": "refundReason", "@when": "status", "@equals": "refunded" } },
        { "validator.requiredWhen": { name: "promoReqPending", "@field": "promoNote", "@when": "status", "@equals": "pending" } },
        { "relationship.association": { name: "customer", "@objectRef": "Customer", "@cardinality": "one" } },
        { "group.views": { name: "core", "@title": "Order Details", "@views": ["orderNumber", "customerId", "status", "refundReason", "promoNote"] } },
        { "group.views": { name: "stamps", "@title": "Timestamps", "@views": ["createdAt", "updatedAt"] } },
        { "group.views": { name: "create", "@views": ["core", "notes", "stamps"] } },
        { "group.views": { name: "update", "@views": ["core", "notes", "customer.contact", "stamps"] } },
      ],
    },
  },
  {
    "object.value": {
      name: "RefundOrderInput",
      children: [
        { "field.string": { name: "email", extends: "Customer.email" } },
        {
          "field.string": {
            name: "reason",
            "@required": true,
            children: [{ "view.textarea": { name: "form", "@rows": 3 } }],
          },
        },
      ],
    },
  },
  {
    "api.operational": {
      name: "ShopApi",
      children: [
        {
          "operation.command": {
            name: "refundOrder",
            "@objectRef": "Order",
            "@inputRef": "RefundOrderInput",
          },
        },
      ],
    },
  },
];

async function generateShop(model: Json[] = WHOLE_SHOP_MODEL) {
  const outDir = scratchDir("form-whole-");
  const root = await loadModel(model);
  await runGen({
    config: defineConfig({
      outDir,
      extStyle: "none",
      dbImport: "../db",
      dialect: "postgres",
      outputLayout: "flat",
      generators: [entityFile({ allowlists: false }), formFile()],
    }),
    metadata: root,
  });
  return { outDir, load: makeEvaluator(outDir) };
}

function makeMemoryStorage(): {
  storage: { getItem(k: string): string | null; setItem(k: string, v: string): void; removeItem(k: string): void };
  store: Map<string, string>;
} {
  const store = new Map<string, string>();
  return {
    store,
    storage: {
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => { store.set(k, v); },
      removeItem: (k) => { store.delete(k); },
    },
  };
}

describe("whole generated TypeScript forms (build 12)", () => {
  test("sections render in exact declaration order; non-input sections omit in create and show read-only in update", async () => {
    const { load } = await generateShop();
    const OrderForm = load("Order.form").OrderForm as any;

    // Create: [core, notes, stamps] -> stamps has only autoSet fields so omitted; core then notes.
    const createView = render(React.createElement(OrderForm, { onSubmit: () => {} }));
    const createChildren = [...createView.container.querySelector("form > fieldset")!.children];
    expect(createChildren[0]!.getAttribute("data-section")).toBe("core");
    expect(createChildren[0]!.querySelector("legend")?.textContent).toBe("Order Details");
    expect(createChildren[1]!.getAttribute("data-entry")).toBe("notes");
    expect(createView.container.querySelector('[data-section="stamps"]')).toBeNull();
    cleanup();

    // Update: [core, notes, customer.contact, stamps] in exact order.
    const row = {
      id: 42,
      orderNumber: "ORD-042",
      customerId: 7,
      status: "shipped",
      notes: "hello",
      createdAt: "2026-12-20T00:00:00Z",
      updatedAt: "2026-12-21T00:00:00Z",
    };
    const updateView = render(
      React.createElement(OrderForm, {
        defaultValues: row,
        joinedValues: { "customer.contact": { id: 7, name: "Acme Corp", email: "hi@acme.test", updatedAt: "2026-12-19T00:00:00Z" } },
        onSubmit: () => {},
      }),
    );
    const updateChildren = [...updateView.container.querySelector("form > fieldset")!.children];
    expect(updateChildren[0]!.getAttribute("data-section")).toBe("core");
    expect(updateChildren[1]!.getAttribute("data-entry")).toBe("notes");
    expect(updateChildren[2]!.getAttribute("data-section")).toBe("customer.contact");
    expect(updateChildren[2]!.querySelector("legend")?.textContent).toBe("Acme Corp");
    expect(updateChildren[3]!.getAttribute("data-section")).toBe("stamps");
    expect(updateChildren[3]!.querySelector("legend")?.textContent).toBe("Timestamps");
  });

  test("joined record section (§5.6 B): one PATCH per changed record with own If-Match, unchanged sends nothing, read-only, missing 'none', partial save", async () => {
    const { load } = await generateShop();
    const OrderForm = load("Order.form").OrderForm as any;
    const { ScreensProvider } = reactRuntime;
    const { defineScreens } = runtimeWeb;

    const calls: Array<{ method: string; path: string; headers: Record<string, string>; body: unknown }> = [];
    let failCustomer = false;

    const fetcher = async <T,>(path: string, init?: RequestInit): Promise<T> => {
      const method = (init?.method ?? "GET").toUpperCase();
      const headers = (init?.headers ?? {}) as Record<string, string>;
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ method, path, headers, body });

      if (method === "GET" && path.startsWith("/api/customers/7")) {
        return { id: 7, name: "Acme Corp", email: "ops@acme.test", updatedAt: "cust-v1" } as T;
      }
      if (method === "GET" && path.startsWith("/api/customers?search=")) {
        return [{ id: 7, name: "Acme Corp" }, { id: 8, name: "Initech" }] as T;
      }
      if (method === "PATCH" && path === "/api/orders/42") {
        return {
          id: 42,
          orderNumber: body.orderNumber ?? "ORD-042",
          customerId: 7,
          status: "shipped",
          notes: body.notes ?? "initial",
          updatedAt: "ord-v2",
        } as T;
      }
      if (method === "PATCH" && path === "/api/customers/7") {
        if (failCustomer) {
          throw {
            status: 400,
            body: {
              error: "validation",
              issues: [{ path: ["email"], message: "Domain blocked" }],
            },
          };
        }
        return {
          id: 7,
          name: body.name ?? "Acme Corp",
          email: body.email ?? "ops@acme.test",
          updatedAt: "cust-v2",
        } as T;
      }
      return {} as T;
    };

    const row = {
      id: 42,
      orderNumber: "ORD-042",
      customerId: 7,
      status: "shipped",
      notes: "initial",
      updatedAt: "ord-v1",
    };

    // Case 1: Both parent and joined record changed -> 2 PATCHes, each with its own lock value; then onDone.
    let doneRow: unknown;
    const screens = defineScreens({ fetcher, baseUrl: "/api" });
    const view1 = render(
      React.createElement(
        ScreensProvider,
        { screens },
        React.createElement(OrderForm, {
          defaultValues: row,
          onDone: (saved: unknown) => { doneRow = saved; },
        }),
      ),
    );

    await waitFor(() => {
      expect(view1.container.querySelector('[data-section="customer.contact"] legend')?.textContent).toBe("Acme Corp");
    });

    fireEvent.input(view1.container.querySelector('[name="notes"]')!, { target: { value: "updated note" } });
    fireEvent.input(view1.container.querySelector('[name="customer.contact.email"]')!, { target: { value: "new@acme.test" } });
    fireEvent.click(view1.container.querySelector("button[type=submit]")!);

    await waitFor(() => {
      expect(doneRow).toBeDefined();
    });
    const patches1 = calls.filter((c) => c.method === "PATCH");
    expect(patches1).toEqual([
      {
        method: "PATCH",
        path: "/api/orders/42",
        headers: { "Content-Type": "application/json", "If-Match": "ord-v1" },
        body: { notes: "updated note" },
      },
      {
        method: "PATCH",
        path: "/api/customers/7",
        headers: { "Content-Type": "application/json", "If-Match": "cust-v1" },
        body: { email: "new@acme.test" },
      },
    ]);
    cleanup();

    // Case 2: Only joined record changed -> parent sends NOTHING, only customer PATCH fires!
    calls.length = 0;
    doneRow = undefined;
    const view2 = render(
      React.createElement(
        ScreensProvider,
        { screens },
        React.createElement(OrderForm, {
          defaultValues: row,
          onDone: (saved: unknown) => { doneRow = saved; },
        }),
      ),
    );
    await waitFor(() => {
      expect(view2.container.querySelector('[name="customer.contact.name"]')).not.toBeNull();
    });
    fireEvent.input(view2.container.querySelector('[name="customer.contact.name"]')!, { target: { value: "Acme LLC" } });
    fireEvent.click(view2.container.querySelector("button[type=submit]")!);
    await waitFor(() => {
      expect(doneRow).toBeDefined();
    });
    const patches2 = calls.filter((c) => c.method === "PATCH");
    expect(patches2.length).toBe(1);
    expect(patches2[0]!.path).toBe("/api/customers/7");
    expect(patches2[0]!.headers["If-Match"]).toBe("cust-v1");
    expect(patches2[0]!.body).toEqual({ name: "Acme LLC" });
    cleanup();

    // Case 3: Second write refused -> first saved, partial-save banner shown, field issue on joined field, stays open;
    // fixing joined field and resubmitting sends ONLY the second PATCH (parent now unchanged)!
    calls.length = 0;
    doneRow = undefined;
    failCustomer = true;
    const view3 = render(
      React.createElement(
        ScreensProvider,
        { screens },
        React.createElement(OrderForm, {
          defaultValues: row,
          onDone: (saved: unknown) => { doneRow = saved; },
        }),
      ),
    );
    await waitFor(() => {
      expect(view3.container.querySelector('[name="customer.contact.email"]')).not.toBeNull();
    });
    fireEvent.input(view3.container.querySelector('[name="notes"]')!, { target: { value: "saved first" } });
    fireEvent.input(view3.container.querySelector('[name="customer.contact.email"]')!, { target: { value: "bad@blocked.test" } });
    fireEvent.click(view3.container.querySelector("button[type=submit]")!);

    await waitFor(() => {
      const notice = view3.container.querySelector('[data-notice="partial-save"]');
      expect(notice?.textContent).toContain("Order saved");
      expect(notice?.textContent).toContain("Acme Corp was not saved");
    });
    expect(doneRow).toBeUndefined();
    expect(view3.container.querySelector('[data-entry="customer.contact.email.entry"] [role="alert"]')?.textContent).toBe("Domain blocked");

    // Retry with valid email: parent is now unchanged, so ONLY customer PATCH runs!
    failCustomer = false;
    calls.length = 0;
    fireEvent.input(view3.container.querySelector('[name="customer.contact.email"]')!, { target: { value: "ok@acme.test" } });
    fireEvent.click(view3.container.querySelector("button[type=submit]")!);
    await waitFor(() => {
      expect(doneRow).toBeDefined();
    });
    const retryPatches = calls.filter((c) => c.method === "PATCH");
    expect(retryPatches.length).toBe(1);
    expect(retryPatches[0]!.path).toBe("/api/customers/7");
    cleanup();

    // Case 4: Not allowed to update joined record (`screens.can` returns false) -> read-only!
    const roScreens = defineScreens({
      fetcher,
      baseUrl: "/api",
      can: (perm: string) => perm !== "shop.Customer.update",
    });
    const view4 = render(
      React.createElement(
        ScreensProvider,
        { screens: roScreens },
        React.createElement(OrderForm, { defaultValues: row }),
      ),
    );
    await waitFor(() => {
      expect(view4.container.querySelector('[data-section="customer.contact"]')?.getAttribute("data-readonly")).toBe("true");
    });
    expect(view4.container.querySelector('[name="customer.contact.email"]')).toBeNull();
    expect(view4.container.querySelector('[data-entry="customer.contact.name"] .metaobjects-field-value')?.textContent).toBe("Acme Corp");
    cleanup();

    // Case 5: Missing joined row (`customerId: null`) -> shows "none".
    const view5 = render(
      React.createElement(
        ScreensProvider,
        { screens },
        React.createElement(OrderForm, { defaultValues: { ...row, customerId: null } }),
      ),
    );
    await waitFor(() => {
      expect(view5.container.querySelector('[data-section="customer.contact"] .metaobjects-joined-none')?.textContent).toBe("none");
    });
  });

  test("generator refuses relationship.group in create and to-many relationships in create/update by name", async () => {
    const baseCustomer = WHOLE_SHOP_MODEL[0]!;
    const badCreateJoined = await loadModel([
      baseCustomer,
      {
        "object.entity": {
          name: "Order",
          children: [
            { "source.rdb": { "@table": "orders" } },
            { "field.long": { name: "id" } },
            { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
            { "field.long": { name: "customerId" } },
            { "identity.reference": { name: "fkCustomer", "@fields": ["customerId"], "@references": "Customer" } },
            { "relationship.association": { name: "customer", "@objectRef": "Customer", "@cardinality": "one" } },
            { "group.views": { name: "create", "@views": ["customerId", "customer.contact"] } },
          ],
        },
      },
    ]);
    let caught: unknown;
    try {
      await runGen({
        config: defineConfig({
          outDir: scratchDir("bad-create-joined-"),
          extStyle: "none",
          dbImport: "../db",
          dialect: "postgres",
          outputLayout: "flat",
          generators: [formFile()],
        }),
        metadata: badCreateJoined,
      });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error & { cause?: unknown }).cause).toBeInstanceOf(CodegenError);
    expect((caught as Error).message).toContain("Order");
    expect((caught as Error).message).toContain("create");
    expect((caught as Error).message).toContain("customer.contact");

    const badToMany = await loadModel([
      baseCustomer,
      {
        "object.entity": {
          name: "LineItem",
          children: [
            { "source.rdb": { "@table": "line_items" } },
            { "field.long": { name: "id" } },
            { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
            { "field.long": { name: "orderId" } },
            { "identity.reference": { name: "fkOrder", "@fields": ["orderId"], "@references": "Order" } },
          ],
        },
      },
      {
        "object.entity": {
          name: "Order",
          children: [
            { "source.rdb": { "@table": "orders" } },
            { "field.long": { name: "id" } },
            { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
            { "field.string": { name: "orderNumber" } },
            { "relationship.composition": { name: "items", "@objectRef": "LineItem", "@cardinality": "many" } },
            { "group.views": { name: "update", "@views": ["orderNumber", "items"] } },
          ],
        },
      },
    ]);
    let caughtMany: unknown;
    try {
      await runGen({
        config: defineConfig({
          outDir: scratchDir("bad-to-many-"),
          extStyle: "none",
          dbImport: "../db",
          dialect: "postgres",
          outputLayout: "flat",
          generators: [formFile()],
        }),
        metadata: badToMany,
      });
    } catch (err) {
      caughtMany = err;
    }
    expect(caughtMany).toBeInstanceOf(Error);
    expect((caughtMany as Error & { cause?: unknown }).cause).toBeInstanceOf(CodegenError);
    expect((caughtMany as Error).message).toContain("items");
  });

  test("dependent fields (presentIff and requiredWhen): hide/require dynamically and never send hidden old values", async () => {
    const { load } = await generateShop();
    const OrderForm = load("Order.form").OrderForm as any;

    let submitted: Json | undefined;
    const { container } = render(
      React.createElement(OrderForm, {
        onSubmit: (v: Json) => { submitted = v; },
      }),
    );

    // Default status is "pending": refundReason (presentIff status==refunded) is HIDDEN;
    // promoNote (requiredWhen status==pending) is VISIBLE and REQUIRED.
    expect(container.querySelector('[name="refundReason"]')).toBeNull();
    expect(container.querySelector('[name="promoNote"]')).not.toBeNull();
    expect(container.querySelector('[data-entry="promoNote"]')?.getAttribute("data-required")).toBe("true");

    // Submitting without promoNote while pending fails requiredWhen check!
    fireEvent.input(container.querySelector('[name="orderNumber"]')!, { target: { value: "ORD-1" } });
    fireEvent.click(container.querySelector("button[type=submit]")!);
    await waitFor(() => {
      expect(container.querySelector('[data-entry="promoNote"] [role="alert"]')?.textContent).toContain("required");
    });
    expect(submitted).toBeUndefined();

    // Switch status to "refunded": refundReason appears & becomes required; promoNote is no longer required.
    fireEvent.change(container.querySelector('select[name="status"]')!, { target: { value: "refunded" } });
    await waitFor(() => {
      expect(container.querySelector('[name="refundReason"]')).not.toBeNull();
    });
    // Type a value into refundReason, then switch status to "shipped" so refundReason hides again!
    fireEvent.input(container.querySelector('[name="refundReason"]')!, { target: { value: "stale-typed-reason" } });
    fireEvent.change(container.querySelector('select[name="status"]')!, { target: { value: "shipped" } });
    await waitFor(() => {
      expect(container.querySelector('[name="refundReason"]')).toBeNull();
    });

    // Submit while shipped: refundReason's old typed value MUST NOT be sent!
    fireEvent.click(container.querySelector("button[type=submit]")!);
    await waitFor(() => {
      expect(submitted).toBeDefined();
    });
    expect(submitted!.status).toBe("shipped");
    expect("refundReason" in submitted!).toBe(false);
  });

  test("a lifecycle's state is left out on create and read on update; the rules follow the record's state", async () => {
    const model = structuredClone(WHOLE_SHOP_MODEL) as any[];
    const status = model[1]["object.entity"].children.find((c: any) => c["field.enum"]?.name === "status")["field.enum"];
    status.children = [{ "transition.action": { name: "ship", "@from": ["pending"], "@to": "shipped" } }];
    const { load, outDir } = await generateShop(model);
    // Nobody has to add the state by hand, so the file does not ask for it.
    expect(readFileSync(join(outDir, "Order.form.tsx"), "utf8")).not.toContain("required to create a Order: status");
    const OrderForm = load("Order.form").OrderForm as any;
    let created: Json | undefined;
    const fresh = render(React.createElement(OrderForm, { onSubmit: (v: Json) => { created = v; } })).container;
    expect(fresh.querySelector('[data-entry="status"]')).toBeNull();
    // It starts as pending, so its note is required and its refund reason is not there.
    expect(fresh.querySelector('[data-entry="promoNote"]')?.getAttribute("data-required")).toBe("true");
    expect(fresh.querySelector('[name="refundReason"]')).toBeNull();
    fireEvent.input(fresh.querySelector('[name="orderNumber"]')!, { target: { value: "ORD-1" } });
    fireEvent.input(fresh.querySelector('[name="promoNote"]')!, { target: { value: "hello" } });
    fireEvent.click(fresh.querySelector("button[type=submit]")!);
    await waitFor(() => expect(created).toBeDefined());
    expect("status" in created!).toBe(false);
    cleanup();

    let updated: Json | undefined;
    const record = { id: 5, orderNumber: "ORD-5", status: "refunded", refundReason: "late", updatedAt: "2026-01-01T00:00:00Z" };
    const edit = render(React.createElement(OrderForm, {
      mode: "update", defaultValues: record, onSubmit: (v: Json) => { updated = v; },
    })).container;
    expect(edit.querySelector('[name="status"]')).toBeNull();
    expect(edit.querySelector('[data-entry="status"]')?.textContent).toContain("refunded");
    expect(edit.querySelector('[data-entry="promoNote"]')?.getAttribute("data-required")).not.toBe("true");
    fireEvent.input(edit.querySelector('[name="refundReason"]')!, { target: { value: "too late" } });
    fireEvent.click(edit.querySelector("button[type=submit]")!);
    await waitFor(() => expect(updated).toBeDefined());
    expect(updated).toMatchObject({ refundReason: "too late" });
    expect("status" in updated!).toBe(false);
  });

  test("reference picker queries target list route with search=<typed>&limit=20, draws choice, and selects via keyboard", async () => {
    const { load } = await generateShop();
    const OrderForm = load("Order.form").OrderForm as any;
    const { ScreensProvider } = reactRuntime;
    const { defineScreens } = runtimeWeb;

    const requested: string[] = [];
    const fetcher = async <T,>(path: string): Promise<T> => {
      requested.push(path);
      if (path.includes("search=ini")) {
        return [{ id: 8, name: "Initech" }] as T;
      }
      return [
        { id: 7, name: "Acme Corp" },
        { id: 8, name: "Initech" },
      ] as T;
    };

    let submitted: Json | undefined;
    const screens = defineScreens({ fetcher, baseUrl: "/api" });
    const { container, getByLabelText } = render(
      React.createElement(
        ScreensProvider,
        { screens },
        React.createElement(OrderForm, {
          initialValues: { orderNumber: "ORD-9", status: "shipped" },
          onSubmit: (v: Json) => { submitted = v; },
        }),
      ),
    );

    await waitFor(() => {
      expect(requested.some((p) => p === "/api/customers?search=&limit=20")).toBe(true);
    });

    // Search via keyboard in combobox, ArrowDown + Enter to select Initech (id: 8).
    const searchInput = getByLabelText("Customer search");
    fireEvent.focus(searchInput);
    fireEvent.change(searchInput, { target: { value: "ini" } });
    await waitFor(() => {
      expect(requested.some((p) => p === "/api/customers?search=ini&limit=20")).toBe(true);
    });
    await waitFor(() => {
      expect(container.querySelector('[role="option"]')?.textContent).toContain("Initech");
    });
    fireEvent.keyDown(searchInput, { key: "ArrowDown" });
    fireEvent.keyDown(searchInput, { key: "Enter" });

    fireEvent.click(container.querySelector("button[type=submit]")!);
    await waitFor(() => {
      expect(submitted).toBeDefined();
    });
    expect(submitted!.customerId).toBe(8);
  });

  test("defaults precedence (@default < parent < initialValues < draft), form.draft save/restore/clear, and form.warnUnsaved", async () => {
    const { load } = await generateShop();
    const OrderForm = load("Order.form").OrderForm as any;
    const { ScreensProvider } = reactRuntime;
    const { defineScreens, sessionDraft } = runtimeWeb;

    const { storage, store } = makeMemoryStorage();
    const draft = sessionDraft({ storage });
    const screens = defineScreens({
      fetcher: async <T,>() => ([] as unknown as T),
      baseUrl: "/api",
      form: { draft, warnUnsaved: true },
    });

    // 1. Precedence: @default (status="pending") < parent (customerId=7, notes="from-parent") < initialValues (notes="from-init")
    const view1 = render(
      React.createElement(
        ScreensProvider,
        { screens },
        React.createElement(OrderForm, {
          parent: { customerId: 7, notes: "from-parent" },
          initialValues: { notes: "from-init" },
          onSubmit: () => {},
        }),
      ),
    );
    expect((view1.container.querySelector('select[name="status"]') as { value: string }).value).toBe("pending");
    expect((view1.container.querySelector('[name="notes"]') as { value: string }).value).toBe("from-init");

    // 2. Typing saves draft and attaches beforeunload handler when dirty.
    fireEvent.input(view1.container.querySelector('[name="orderNumber"]')!, { target: { value: "ORD-DRAFT" } });
    await waitFor(() => {
      expect(store.get("metaobjects.draft.Order:create")).toContain("ORD-DRAFT");
    });

    const EventCtor = (g.window as { Event: new (t: string, i?: { cancelable?: boolean }) => { defaultPrevented: boolean } }).Event;
    const unloadEv = new EventCtor("beforeunload", { cancelable: true });
    (g.window as { dispatchEvent: (e: unknown) => void }).dispatchEvent(unloadEv);
    expect(unloadEv.defaultPrevented).toBe(true);
    cleanup();

    // 3. Remounting restores the draft (highest precedence), and submitting clears it!
    let saved: Json | undefined;
    const view2 = render(
      React.createElement(
        ScreensProvider,
        { screens },
        React.createElement(OrderForm, {
          parent: { customerId: 7 },
          initialValues: { orderNumber: "SHOULD-BE-OVERRIDDEN", status: "shipped" },
          onSubmit: (v: Json) => { saved = v; },
        }),
      ),
    );
    expect((view2.container.querySelector('[name="orderNumber"]') as { value: string }).value).toBe("ORD-DRAFT");
    fireEvent.change(view2.container.querySelector('select[name="status"]')!, { target: { value: "shipped" } });
    fireEvent.click(view2.container.querySelector("button[type=submit]")!);
    await waitFor(() => {
      expect(saved).toBeDefined();
    });
    expect(saved!.orderNumber).toBe("ORD-DRAFT");
    expect(store.has("metaobjects.draft.Order:create")).toBe(false);
  });

  test("operation input form draws from @inputRef and enforces extended field views and validators", async () => {
    const { load } = await generateShop();
    const RefundOrderInputForm = load("RefundOrderInput.form").RefundOrderInputForm as any;

    let submitted: Json | undefined;
    const { container } = render(
      React.createElement(RefundOrderInputForm, {
        onSubmit: (v: Json) => { submitted = v; },
      }),
    );
    // `reason` has view.textarea; `email` inherited Customer.email's view.text + regex validator!
    expect(container.querySelector('textarea[name="reason"]')).not.toBeNull();
    expect(container.querySelector('input[name="email"]')).not.toBeNull();

    // Invalid email fails inherited view validator.
    fireEvent.input(container.querySelector('input[name="email"]')!, { target: { value: "not-an-email" } });
    fireEvent.input(container.querySelector('textarea[name="reason"]')!, { target: { value: "Damaged item" } });
    fireEvent.click(container.querySelector("button[type=submit]")!);
    await waitFor(() => {
      expect(container.querySelector('[data-entry="email"] [role="alert"]')?.textContent).toBe("Invalid format");
    });
    expect(submitted).toBeUndefined();

    // Valid email passes.
    fireEvent.input(container.querySelector('input[name="email"]')!, { target: { value: "refund@acme.test" } });
    fireEvent.click(container.querySelector("button[type=submit]")!);
    await waitFor(() => {
      expect(submitted).toEqual({ email: "refund@acme.test", reason: "Damaged item" });
    });
  });

  test("If-Match lock conflict (409 stale_write) keeps typed values, shows words refusal, and reloads keeping edits with overwrites; server field issues map to fields", async () => {
    const { load } = await generateShop();
    const OrderForm = load("Order.form").OrderForm as any;
    const { ScreensProvider } = reactRuntime;
    const { defineScreens } = runtimeWeb;

    let mode: "conflict" | "accept" | "issues" = "conflict";
    const calls: Call[] = [];
    const fetcher = recordingFetcher(calls, (call) => {
      if (call.method === "GET" && call.path === "/api/orders/42") {
        return {
          id: 42,
          orderNumber: "ORD-LATEST",
          customerId: null,
          status: "shipped",
          notes: "from-server",
          updatedAt: "ord-v2",
        };
      }
      if (call.method === "PATCH") {
        if (mode === "conflict") {
          throw { status: 409, body: { error: "stale_write" } };
        }
        if (mode === "accept") {
          return {
            id: 42,
            orderNumber: "ORD-LATEST",
            customerId: null,
            status: "shipped",
            ...call.body,
            updatedAt: "ord-v3",
          };
        }
        throw {
          status: 400,
          body: {
            error: "validation",
            issues: [{ path: ["orderNumber"], message: "Order number already taken" }],
          },
        };
      }
      return [];
    });

    const screens = defineScreens({
      fetcher,
      baseUrl: "/api",
      words: {
        "Order.update.stale_write": "Another teammate edited this order. Review before saving.",
        "Order.status.shipped": "Dispatched",
      },
    });
    const row = {
      id: 42,
      orderNumber: "ORD-042",
      customerId: null,
      status: "shipped",
      notes: "v1",
      updatedAt: "ord-v1",
    };

    let doneCount = 0;
    const { container, getByText } = render(
      React.createElement(
        ScreensProvider,
        { screens },
        React.createElement(OrderForm, { defaultValues: row, onDone: () => { doneCount += 1; } }),
      ),
    );
    // Enum label comes from `words`.
    expect(container.querySelector('option[value="shipped"]')?.textContent).toBe("Dispatched");

    // Trigger 409 stale_write: keeps typed value "my unsaved note" and shows words conflict message!
    fireEvent.input(container.querySelector('[name="notes"]')!, { target: { value: "my unsaved note" } });
    fireEvent.click(container.querySelector("button[type=submit]")!);
    await waitFor(() => {
      expect(container.querySelector('[data-notice="conflict"]')?.textContent).toContain(
        "Another teammate edited this order. Review before saving.",
      );
    });
    expect(valueOf(container, "notes")).toBe("my unsaved note");

    // Clicking Reload re-reads latest from server, keeps typed notes, updates orderNumber, and shows overwrites notice!
    fireEvent.click(getByText("Reload latest"));
    await waitFor(() => {
      expect(valueOf(container, "orderNumber")).toBe("ORD-LATEST");
    });
    expect(valueOf(container, "notes")).toBe("my unsaved note");
    expect(container.querySelector('[data-notice="overwrites"]')?.textContent).toContain("Notes");

    // Second save sends If-Match: ord-v2 with only notes!
    mode = "accept";
    fireEvent.click(container.querySelector("button[type=submit]")!);
    await waitFor(() => expect(doneCount).toBe(1));
    const patches = calls.filter((c) => c.method === "PATCH");
    expect(patches.at(-1)?.headers["If-Match"]).toBe("ord-v2");
    expect(patches.at(-1)?.body).toEqual({ notes: "my unsaved note" });

    // Server 400 field issue shows on its exact field!
    mode = "issues";
    fireEvent.input(container.querySelector('[name="orderNumber"]')!, { target: { value: "DUP-1" } });
    fireEvent.click(container.querySelector("button[type=submit]")!);
    await waitFor(() => {
      expect(container.querySelector('[data-entry="orderNumber"] [role="alert"]')?.textContent).toBe(
        "Order number already taken",
      );
    });
  });

  test("headless data hook useOrderForm() drives a custom UI without drawing any generated markup", async () => {
    const { load } = await generateShop();
    const { useOrderForm } = load("Order.form") as { useOrderForm: any };

    let doneSaved: unknown;
    function CustomOrderEditor() {
      const wf = useOrderForm({
        initialValues: { orderNumber: "CUSTOM-1", status: "shipped" },
        onSubmit: async (vals: Json) => ({ id: 99, ...vals }),
        onDone: (saved: unknown) => { doneSaved = saved; },
      });
      return React.createElement(
        "div",
        { "data-custom-root": "true" },
        React.createElement("input", { "data-custom-input": "true", ...wf.form.input.orderNumber }),
        React.createElement(
          "button",
          { type: "button", onClick: () => { void wf.handleSubmit(); } },
          "Save custom",
        ),
      );
    }

    const { container, getByText } = render(React.createElement(CustomOrderEditor));
    // Zero generated `.metaobjects-form` markup.
    expect(container.querySelector(".metaobjects-form")).toBeNull();
    expect((container.querySelector('[data-custom-input="true"]') as { value: string }).value).toBe("CUSTOM-1");
    fireEvent.click(getByText("Save custom"));
    await waitFor(() => {
      expect(doneSaved).toMatchObject({ id: 99, orderNumber: "CUSTOM-1", status: "shipped" });
    });
  });

  test("strict TypeScript compilation passes and rejects unknown fields/sections hook keys", async () => {
    const { outDir } = await generateShop();
    expect(compile(outDir, [
      "Customer.ts",
      "Customer.form.tsx",
      "Order.ts",
      "Order.form.tsx",
      "RefundOrderInput.ts",
      "RefundOrderInput.form.tsx",
    ])).toEqual([]);

    writeFileSync(
      join(outDir, "check-hooks.tsx"),
      `import { OrderForm, useOrderForm, type OrderFormEntryKey, type OrderFormSectionKey } from "./Order.form";
import { RefundOrderInputForm } from "./RefundOrderInput.form";

export const okField: OrderFormEntryKey = "orderNumber";
export const okJoinedField: OrderFormEntryKey = "customer.contact.email.entry";
export const okSection: OrderFormSectionKey = "core";
export const okJoinedSection: OrderFormSectionKey = "customer.contact";

// @ts-expect-error unknown section key
export const badSection: OrderFormSectionKey = "doesNotExist";

export const OkComp = () => (
  <OrderForm
    mode="update"
    fields={{ orderNumber: (v) => String(v ?? "") }}
    sections={{
      core: ({ defaultContent }) => <div data-wrap="core">{defaultContent}</div>,
      "customer.contact": ({ title, defaultContent }) => <div data-wrap={title}>{defaultContent}</div>,
    }}
    onDone={(saved) => { void saved.id; }}
  />
);

export const BadComp = () => (
  <OrderForm
    // @ts-expect-error unknown field hook key
    fields={{ nonexistent: () => null }}
    // @ts-expect-error unknown section hook key
    sections={{ nonexistentSection: () => null }}
  />
);

export const OpComp = () => <RefundOrderInputForm onSubmit={(v) => v} onDone={(v) => { void v.reason; }} />;
// @ts-expect-error an operation input form has nowhere to send its values without onSubmit
export const NoSubmit = () => <RefundOrderInputForm />;
export const useCheck = () => useOrderForm({ mode: "create" });
`,
    );
    expect(compile(outDir, ["check-hooks.tsx"])).toEqual([]);
  });
});

/** A joined record with a dependent-field pair and the three kinds a joined section only shows. */
const JOINED_RULES_MODEL: Json[] = [
  { "object.value": { name: "Address", children: [{ "field.string": { name: "street" } }] } },
  {
    "object.entity": {
      name: "Customer",
      children: [
        { "source.rdb": { "@table": "customers" } },
        { "field.long": { name: "id" } },
        { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
        { "field.string": { name: "name", "@required": true } },
        { "field.enum": { name: "kind", "@values": ["person", "company"], "@required": true } },
        { "field.string": { name: "vatNumber" } },
        { "field.string": { name: "contactName" } },
        { "field.string": { name: "tags", isArray: true } },
        { "field.object": { name: "address", "@objectRef": "Address", "@storage": "jsonb" } },
        { "field.string": { name: "logo", children: [{ "view.image": { name: "img" } }] } },
        { "validator.presentIff": { name: "vatIff", "@field": "vatNumber", "@when": "kind", "@equals": "company" } },
        { "validator.requiredWhen": { name: "contactReq", "@field": "contactName", "@when": "kind", "@equals": "company" } },
        { "group.views": { name: "choice", "@views": ["name"] } },
        { "group.views": { name: "contact", "@title": "Contact", "@views": ["name", "kind", "vatNumber", "contactName", "tags", "address", "logo.img"] } },
      ],
    },
  },
  {
    "object.entity": {
      name: "Order",
      children: [
        { "source.rdb": { "@table": "orders" } },
        { "field.long": { name: "id" } },
        { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
        { "field.string": { name: "orderNumber", "@required": true } },
        { "field.long": { name: "customerId" } },
        { "identity.reference": { name: "fkCustomer", "@fields": ["customerId"], "@references": "Customer" } },
        { "relationship.association": { name: "customer", "@objectRef": "Customer", "@cardinality": "one" } },
        { "group.views": { name: "update", "@views": ["orderNumber", "customer.contact"] } },
      ],
    },
  },
];

describe("a joined section on an @appendOnly record", () => {
  const model = (on: boolean): Json[] => {
    const customer = JOINED_RULES_MODEL[1]!["object.entity"] as Json;
    return [JOINED_RULES_MODEL[0]!, { "object.entity": { ...customer, ...(on ? { "@appendOnly": true } : {}) } }, JOINED_RULES_MODEL[2]!];
  };

  test("is only shown: no input, no update schema, and it compiles", async () => {
    const off = await generateShop(model(false));
    expect(readFileSync(join(off.outDir, "Order.form.tsx"), "utf8")).toContain("CustomerUpdateSchema");

    const on = await generateShop(model(true));
    const text = readFileSync(join(on.outDir, "Order.form.tsx"), "utf8");
    expect(text).not.toContain("CustomerUpdateSchema");
    expect(text).not.toContain("updateSchema:");
    expect(text).toContain("editableFields: []");
    expect(compile(on.outDir, ["Order.form.tsx"])).toEqual([]);

    const OrderForm = on.load("Order.form").OrderForm as any;
    const view = render(React.createElement(OrderForm, {
      defaultValues: { id: 42, orderNumber: "ORD-042", customerId: 7 },
      joinedValues: { "customer.contact": { id: 7, name: "Acme Corp", kind: "person" } },
      onSubmit: () => {},
    }));
    const section = view.container.querySelector('[data-section="customer.contact"]')!;
    expect(section.textContent).toContain("Acme Corp");
    expect(section.querySelectorAll("input, select, textarea").length).toBe(0);
  });
});

const ORDER_ROW = {
  id: 42,
  orderNumber: "ORD-042",
  customerId: 7,
  status: "shipped",
  notes: "v1",
  updatedAt: "ord-v1",
};
const ACME = { id: 7, name: "Acme Corp", email: "a@acme.test", updatedAt: "cust-v1" };
const JOINED_KEY = "customer.contact";
const DRAFT_KEY = "metaobjects.draft.Order:update:42";

type Call = { method: string; path: string; headers: Record<string, string>; body: Json | undefined };

function recordingFetcher(calls: Call[], answer: (call: Call) => unknown) {
  return async <T,>(path: string, init?: RequestInit): Promise<T> => {
    const call: Call = {
      method: init?.method ?? "GET",
      path,
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: init?.body ? (JSON.parse(String(init.body)) as Json) : undefined,
    };
    calls.push(call);
    return (await answer(call)) as T;
  };
}

function withScreens(screens: unknown, element: unknown) {
  return React.createElement(reactRuntime.ScreensProvider, { screens }, element);
}

type Container = ReturnType<typeof render>["container"];
const valueOf = (container: Container, name: string): string =>
  (container.querySelector(`[name="${name}"]`) as unknown as { value: string }).value;
const type = (container: Container, name: string, value: string): void => {
  fireEvent.input(container.querySelector(`[name="${name}"]`)!, { target: { value } });
};
const submit = (container: Container): void => {
  fireEvent.click(container.querySelector("button[type=submit]")!);
};
const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 50));

describe("whole generated TypeScript forms: saving, drafts and reloading", () => {
  test("an update draft keeps only the edited fields and reports overwrites instead of silently dropping edits", async () => {
    const { load } = await generateShop();
    const OrderForm = load("Order.form").OrderForm as any;
    const { storage, store } = makeMemoryStorage();
    const screens = runtimeWeb.defineScreens({
      fetcher: recordingFetcher([], () => []),
      baseUrl: "/api",
      form: { draft: runtimeWeb.sessionDraft({ storage }) },
    });
    const open = (row: Json) => render(withScreens(screens, React.createElement(OrderForm, { defaultValues: row })));
    const row = { ...ORDER_ROW, customerId: null };

    const first = open(row);
    type(first.container, "notes", "my edit");
    await waitFor(() => expect(store.get(DRAFT_KEY)).toContain("my edit"));
    cleanup();

    const second = open({ ...row, orderNumber: "ORD-NEWER", updatedAt: "ord-v2" });
    expect(valueOf(second.container, "orderNumber")).toBe("ORD-NEWER");
    expect(valueOf(second.container, "notes")).toBe("my edit");
    expect(second.container.querySelector('[data-notice="draft"]')).not.toBeNull();
    expect(second.container.querySelector('[data-notice="overwrites"]')).toBeNull();
    cleanup();

    const third = open({ ...row, notes: "saved by a colleague", updatedAt: "ord-v3" });
    expect(valueOf(third.container, "notes")).toBe("my edit");
    expect(third.container.querySelector('[data-notice="draft"]')).not.toBeNull();
    expect(third.container.querySelector('[data-notice="overwrites"]')?.textContent).toContain("Notes");
  });

  test("after a partial save the draft no longer holds the record that was saved", async () => {
    const { load } = await generateShop();
    const OrderForm = load("Order.form").OrderForm as any;
    const { storage, store } = makeMemoryStorage();
    const screens = runtimeWeb.defineScreens({
      fetcher: recordingFetcher([], (call) => {
        if (call.path === "/api/customers/7" && call.method === "PATCH") throw { status: 500, body: { error: "internal" } };
        if (call.method === "PATCH") return { ...ORDER_ROW, ...call.body, updatedAt: "ord-v2" };
        return [];
      }),
      baseUrl: "/api",
      form: { draft: runtimeWeb.sessionDraft({ storage }) },
    });
    const { container } = render(
      withScreens(screens, React.createElement(OrderForm, { defaultValues: ORDER_ROW, joinedValues: { [JOINED_KEY]: ACME } })),
    );
    type(container, "notes", "parent edit");
    type(container, `${JOINED_KEY}.email`, "typed@acme.test");
    submit(container);
    await waitFor(() => expect(container.querySelector('[data-notice="partial-save"]')).not.toBeNull());
    expect(store.get(DRAFT_KEY)).toContain("typed@acme.test");
    expect(store.get(DRAFT_KEY)).not.toContain("parent edit");
  });

  test("a joined draft is applied only to the related record it was typed for", async () => {
    const { load } = await generateShop();
    const OrderForm = load("Order.form").OrderForm as any;
    const { storage, store } = makeMemoryStorage();
    const screens = runtimeWeb.defineScreens({
      fetcher: recordingFetcher([], () => []),
      baseUrl: "/api",
      form: { draft: runtimeWeb.sessionDraft({ storage }) },
    });
    const open = (customerId: number, joined: Json) => render(withScreens(screens, React.createElement(OrderForm, {
      defaultValues: { ...ORDER_ROW, customerId },
      joinedValues: { [JOINED_KEY]: joined },
    })));

    const first = open(7, ACME);
    type(first.container, `${JOINED_KEY}.email`, "typed@acme.test");
    await waitFor(() => expect(store.get(DRAFT_KEY)).toContain("typed@acme.test"));
    cleanup();

    const second = open(9, { id: 9, name: "Globex", email: "b@globex.test", updatedAt: "cust-v9" });
    expect(valueOf(second.container, `${JOINED_KEY}.email`)).toBe("b@globex.test");
  });

  test("a late answer for the previous related record is ignored", async () => {
    const { load } = await generateShop();
    const { useOrderForm } = load("Order.form") as { useOrderForm: any };
    const { act } = fromReact("@testing-library/react");
    let answerFirst: (() => void) | undefined;
    const screens = runtimeWeb.defineScreens({
      fetcher: recordingFetcher([], (call) => {
        if (call.path === "/api/customers/7") return new Promise((r) => { answerFirst = () => r(ACME); });
        return { id: 8, name: "Initech", email: "i@initech.test", updatedAt: "cust-v8" };
      }),
      baseUrl: "/api",
    });
    let api: any;
    function Probe() {
      api = useOrderForm({ defaultValues: ORDER_ROW });
      return React.createElement("div", { "data-heading": "true" }, api.joined[JOINED_KEY]?.heading);
    }
    const { container } = render(withScreens(screens, React.createElement(Probe)));
    await waitFor(() => expect(answerFirst).toBeDefined());
    act(() => { api.form.setValue("customerId", 8); });
    await waitFor(() => expect(container.textContent).toBe("Initech"));
    await act(async () => { answerFirst!(); await settle(); });
    expect(container.textContent).toBe("Initech");
  });

  test("If-Match lock values come from the record and then from each save answer", async () => {
    const { load } = await generateShop();
    const OrderForm = load("Order.form").OrderForm as any;
    const calls: Call[] = [];
    const screens = runtimeWeb.defineScreens({
      fetcher: recordingFetcher(calls, (call) =>
        call.method === "PATCH" ? { ...ORDER_ROW, customerId: null, ...call.body, updatedAt: "ord-v2" } : []),
      baseUrl: "/api",
    });
    let done = 0;
    const { container } = render(withScreens(screens, React.createElement(OrderForm, {
      defaultValues: { ...ORDER_ROW, customerId: null },
      onDone: () => { done += 1; },
    })));
    type(container, "notes", "one");
    submit(container);
    await waitFor(() => expect(done).toBe(1));
    type(container, "notes", "two");
    submit(container);
    await waitFor(() => expect(done).toBe(2));
    expect(calls.filter((c) => c.method === "PATCH").map((c) => c.headers["If-Match"])).toEqual(["ord-v1", "ord-v2"]);
  });

  test("switching an update form to another record shows that record", async () => {
    const { load } = await generateShop();
    const OrderForm = load("Order.form").OrderForm as any;
    const element = (row: Json) => React.createElement(OrderForm, { defaultValues: row, onSubmit: () => {} });
    const view = render(element({ ...ORDER_ROW, customerId: null }));
    view.rerender(element({ ...ORDER_ROW, id: 43, orderNumber: "ORD-043", customerId: null }));
    expect(valueOf(view.container, "orderNumber")).toBe("ORD-043");
  });

  test("the reference picker does not ask again while another field is typed in", async () => {
    const { load } = await generateShop();
    const OrderForm = load("Order.form").OrderForm as any;
    const calls: Call[] = [];
    const screens = runtimeWeb.defineScreens({
      fetcher: recordingFetcher(calls, () => [{ id: 7, name: "Acme Corp" }]),
      baseUrl: "/api",
    });
    const { container } = render(withScreens(screens, React.createElement(OrderForm, {})));
    const searches = () => calls.filter((c) => c.path.startsWith("/api/customers?search=")).length;
    await waitFor(() => expect(searches()).toBeGreaterThan(0));
    await settle();
    const before = searches();
    for (const text of ["a", "ab", "abc"]) {
      type(container, "notes", text);
      await settle();
    }
    expect(searches()).toBe(before);
  });

  test("a failed reload is shown on the form", async () => {
    const { load } = await generateShop();
    const { useOrderForm } = load("Order.form") as { useOrderForm: any };
    const { act } = fromReact("@testing-library/react");
    const screens = runtimeWeb.defineScreens({
      fetcher: recordingFetcher([], (call) => {
        if (call.path === "/api/orders/42") throw { status: 500, body: { error: "internal" } };
        return ACME;
      }),
      baseUrl: "/api",
    });
    let api: any;
    function Probe() {
      api = useOrderForm({ defaultValues: ORDER_ROW });
      return React.createElement("div", null, api.error?.message);
    }
    const { container } = render(withScreens(screens, React.createElement(Probe)));
    await act(async () => { await api.reload(); });
    expect(container.textContent).not.toBe("");
  });

  test("with nowhere to send the values, submit shows an error and does not call onDone", async () => {
    const { load } = await generateShop();
    const OrderForm = load("Order.form").OrderForm as any;
    let done = 0;
    let sent = 0;
    const onDone = () => { done += 1; };
    const notice = (container: Container) => container.querySelector('[data-notice="refusal"]')?.textContent ?? "";

    const bare = render(React.createElement(OrderForm, { defaultValues: { ...ORDER_ROW, customerId: null }, onDone }));
    type(bare.container, "notes", "changed");
    submit(bare.container);
    await waitFor(() => expect(notice(bare.container)).toContain("nowhere to send"));
    cleanup();

    const joined = render(React.createElement(OrderForm, {
      defaultValues: ORDER_ROW,
      joinedValues: { [JOINED_KEY]: ACME },
      onSubmit: () => { sent += 1; },
      onDone,
    }));
    type(joined.container, `${JOINED_KEY}.email`, "typed@acme.test");
    submit(joined.container);
    await waitFor(() => expect(notice(joined.container)).toContain("no fetcher"));
    expect(done).toBe(0);
    expect(sent).toBe(0);
  });

  test("a joined section follows its record's dependent rules and only shows value objects, arrays and images", async () => {
    const { load } = await generateShop(JOINED_RULES_MODEL);
    const OrderForm = load("Order.form").OrderForm as any;
    const customer = {
      id: 7,
      name: "Acme Corp",
      kind: "person",
      vatNumber: null,
      contactName: "",
      tags: ["priority-buyer"],
      address: { street: "1 Main St" },
      logo: "https://acme.test/logo.png",
    };
    const calls: Call[] = [];
    const screens = runtimeWeb.defineScreens({
      fetcher: recordingFetcher(calls, (call) => (call.method === "PATCH" ? { ...customer, ...call.body } : [])),
      baseUrl: "/api",
    });
    let done = 0;
    const { container } = render(withScreens(screens, React.createElement(OrderForm, {
      defaultValues: { id: 42, orderNumber: "ORD-042", customerId: 7 },
      joinedValues: { [JOINED_KEY]: customer },
      onDone: () => { done += 1; },
    })));
    const section = container.querySelector(`[data-section="${JOINED_KEY}"]`)!;
    for (const field of ["tags", "address", "logo"]) {
      expect(section.querySelector(`[name^="${JOINED_KEY}.${field}"]`)).toBeNull();
    }
    expect(section.textContent).toContain("priority-buyer");
    expect(section.textContent).toContain("1 Main St");
    expect(section.textContent).toContain("https://acme.test/logo.png");
    expect(section.querySelector(`[name="${JOINED_KEY}.vatNumber"]`)).toBeNull();

    fireEvent.change(container.querySelector(`[name="${JOINED_KEY}.kind"]`)!, { target: { value: "company" } });
    await waitFor(() => expect(container.querySelector(`[name="${JOINED_KEY}.vatNumber"]`)).not.toBeNull());
    submit(container);
    await waitFor(() => expect(section.textContent).toContain("required"));
    expect(calls.filter((c) => c.method === "PATCH")).toEqual([]);

    type(container, `${JOINED_KEY}.contactName`, "Sam");
    type(container, `${JOINED_KEY}.vatNumber`, "VAT-1");
    fireEvent.change(container.querySelector(`[name="${JOINED_KEY}.kind"]`)!, { target: { value: "person" } });
    submit(container);
    await waitFor(() => expect(done).toBe(1));
    expect(calls.filter((c) => c.method === "PATCH").map((c) => c.body)).toEqual([{ contactName: "Sam" }]);
  });

  test("(a) headless useOrderForm given another record's defaultValues shows that record and sends its lock", async () => {
    const { load } = await generateShop();
    const { useOrderForm } = load("Order.form") as { useOrderForm: any };
    const calls: Call[] = [];
    const screens = runtimeWeb.defineScreens({
      fetcher: recordingFetcher(calls, (call) =>
        call.method === "PATCH" ? { id: 43, orderNumber: "ORD-043", ...call.body, updatedAt: "ord-43-v2" } : []),
      baseUrl: "/api",
    });
    let done = 0;
    function Headless({ row }: { row: Json }) {
      const wf = useOrderForm({ defaultValues: row, onDone: () => { done += 1; } });
      return React.createElement(
        "div",
        null,
        React.createElement("input", { name: "orderNumber", ...wf.form.input.orderNumber }),
        React.createElement("input", { name: "notes", ...wf.form.input.notes }),
        React.createElement("button", { type: "button", onClick: () => { void wf.handleSubmit(); } }, "Save"),
      );
    }
    const view = render(withScreens(screens, React.createElement(Headless, { row: { ...ORDER_ROW, customerId: null } })));
    expect(valueOf(view.container, "orderNumber")).toBe("ORD-042");

    const row43 = { id: 43, orderNumber: "ORD-043", customerId: null, status: "shipped", notes: "v43", updatedAt: "ord-43-v1" };
    view.rerender(withScreens(screens, React.createElement(Headless, { row: row43 })));
    await waitFor(() => expect(valueOf(view.container, "orderNumber")).toBe("ORD-043"));
    type(view.container, "notes", "edited-43");
    fireEvent.click(view.getByText("Save"));
    await waitFor(() => expect(done).toBe(1));
    const patch = calls.find((c) => c.method === "PATCH")!;
    expect(patch.path).toBe("/api/orders/43");
    expect(patch.headers["If-Match"]).toBe("ord-43-v1");
    expect(patch.body).toEqual({ notes: "edited-43" });
  });

  test("(b) mode='update' with id alone loads the record, renders loading/failed states, and saves only the changed field", async () => {
    const { load } = await generateShop();
    const OrderForm = load("Order.form").OrderForm as any;
    const { act } = fromReact("@testing-library/react");
    const calls: Call[] = [];
    let resolveGet: ((row: Json) => void) | undefined;
    const screens = runtimeWeb.defineScreens({
      fetcher: recordingFetcher(calls, (call) => {
        if (call.method === "GET" && call.path === "/api/orders/42") {
          return new Promise<Json>((r) => { resolveGet = r; });
        }
        if (call.method === "GET" && call.path === "/api/orders/999") {
          throw { status: 500, body: { error: "internal", message: "Order store unavailable" } };
        }
        if (call.method === "PATCH") return { ...ORDER_ROW, customerId: null, ...call.body, updatedAt: "ord-v2" };
        return [];
      }),
      baseUrl: "/api",
    });
    let done = 0;
    const { container } = render(
      withScreens(screens, React.createElement(OrderForm, { mode: "update", id: 42, onDone: () => { done += 1; } })),
    );
    expect(container.querySelector('[data-form-state="loading"]')).not.toBeNull();
    expect((container.querySelector("button[type=submit]") as unknown as { disabled: boolean }).disabled).toBe(true);
    await waitFor(() => expect(resolveGet).toBeDefined());

    await act(async () => {
      resolveGet!({ ...ORDER_ROW, customerId: null });
      await settle();
    });
    await waitFor(() => expect(container.querySelector('[data-form-state="loading"]')).toBeNull());
    expect(valueOf(container, "orderNumber")).toBe("ORD-042");

    type(container, "notes", "changed-after-load");
    submit(container);
    await waitFor(() => expect(done).toBe(1));
    const patch = calls.find((c) => c.method === "PATCH")!;
    expect(patch.headers["If-Match"]).toBe("ord-v1");
    expect(patch.body).toEqual({ notes: "changed-after-load" });
    cleanup();

    // Failed initial load renders the failed state and disables submit.
    const failedView = render(
      withScreens(screens, React.createElement(OrderForm, { mode: "update", id: 999 })),
    );
    await waitFor(() => {
      expect(failedView.container.querySelector('[data-form-state="failed"]')?.textContent).toContain("Order store unavailable");
    });
    expect((failedView.container.querySelector("button[type=submit]") as unknown as { disabled: boolean }).disabled).toBe(true);
  });

  test("(c) a stored joined draft survives typing in a main field while the joined read is still pending", async () => {
    const { load } = await generateShop();
    const OrderForm = load("Order.form").OrderForm as any;
    const { act } = fromReact("@testing-library/react");
    const { storage, store } = makeMemoryStorage();
    const draft = runtimeWeb.sessionDraft({ storage });
    const resolveCustomers: Array<(row: Json) => void> = [];
    const screens = runtimeWeb.defineScreens({
      fetcher: recordingFetcher([], (call) => {
        if (call.path === "/api/customers/7") {
          return new Promise<Json>((r) => { resolveCustomers.push(r); });
        }
        return [];
      }),
      baseUrl: "/api",
      form: { draft },
    });

    // Seed a stored v1 draft with a joined edit for customer 7.
    draft.save("Order:update:42", {
      v: 1,
      joined: {
        [JOINED_KEY]: { id: "7", edits: { email: "pending@acme.test" }, base: { email: "a@acme.test" }, overwrites: [] },
      },
    });

    const { container } = render(withScreens(screens, React.createElement(OrderForm, { defaultValues: ORDER_ROW })));
    await waitFor(() => expect(resolveCustomers.length).toBeGreaterThan(0));

    // Type in a main field AND revert it back while customer 7 is still loading.
    type(container, "notes", "temp");
    type(container, "notes", "v1");
    await settle();
    expect(store.get(DRAFT_KEY)).toContain("pending@acme.test");

    // Once customer 7 finishes loading, the pending joined draft is applied on screen!
    await act(async () => {
      for (const r of resolveCustomers) r(ACME);
      await settle();
    });
    await waitFor(() => expect(valueOf(container, `${JOINED_KEY}.email`)).toBe("pending@acme.test"));
  });

  test("(d) a stored joined draft for a re-pointed reference leaves isDirty false and clears the store", async () => {
    const { load } = await generateShop();
    const { useOrderForm } = load("Order.form") as { useOrderForm: any };
    const { storage, store } = makeMemoryStorage();
    const draft = runtimeWeb.sessionDraft({ storage });
    draft.save("Order:update:42", {
      v: 1,
      joined: {
        [JOINED_KEY]: { id: "7", edits: { email: "stale@acme.test" }, base: { email: "a@acme.test" }, overwrites: [] },
      },
    });
    const screens = runtimeWeb.defineScreens({
      fetcher: recordingFetcher([], (call) => {
        if (call.path === "/api/customers/9") return { id: 9, name: "Globex", email: "b@globex.test", updatedAt: "cust-v9" };
        return [];
      }),
      baseUrl: "/api",
      form: { draft },
    });
    let api: any;
    function Probe() {
      api = useOrderForm({ defaultValues: { ...ORDER_ROW, customerId: 9 } });
      return React.createElement("div", null, String(api.isDirty));
    }
    render(withScreens(screens, React.createElement(Probe)));
    await waitFor(() => expect(api.joined[JOINED_KEY]?.status).toBe("ready"));
    expect(api.isDirty).toBe(false);
    expect(api.hasDraft).toBe(false);
    expect(store.has(DRAFT_KEY)).toBe(false);
  });

  test("(e) two joined sections where the second is refused: retrying does not re-send the first and removes it from the draft", async () => {
    const TWO_JOINED_MODEL: Json[] = [
      {
        "object.entity": {
          name: "Party",
          children: [
            { "source.rdb": { "@table": "parties" } },
            { "field.long": { name: "id" } },
            { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
            { "field.string": { name: "name", "@required": true } },
            { "field.string": { name: "email" } },
            { "field.timestamp": { name: "updatedAt", "@autoSet": "onUpdate" } },
            { "group.views": { name: "choice", "@views": ["name"] } },
            { "group.views": { name: "contact", "@title": "Contact", "@views": ["name", "email"] } },
          ],
        },
      },
      {
        "object.entity": {
          name: "Shipment",
          children: [
            { "source.rdb": { "@table": "shipments" } },
            { "field.long": { name: "id" } },
            { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
            { "field.string": { name: "code", "@required": true } },
            { "field.long": { name: "senderId" } },
            { "field.long": { name: "receiverId" } },
            { "identity.reference": { name: "fkSender", "@fields": ["senderId"], "@references": "Party" } },
            { "identity.reference": { name: "fkReceiver", "@fields": ["receiverId"], "@references": "Party" } },
            { "relationship.association": { name: "sender", "@objectRef": "Party", "@cardinality": "one" } },
            { "relationship.association": { name: "receiver", "@objectRef": "Party", "@cardinality": "one" } },
            { "group.views": { name: "update", "@views": ["code", "sender.contact", "receiver.contact"] } },
          ],
        },
      },
    ];
    const { load } = await generateShop(TWO_JOINED_MODEL);
    const ShipmentForm = load("Shipment.form").ShipmentForm as any;
    const { storage, store } = makeMemoryStorage();
    const calls: Call[] = [];
    let failSecond = true;
    const senderRow = { id: 1, name: "Sender Co", email: "s@co.test", updatedAt: "s-v1" };
    const receiverRow = { id: 2, name: "Receiver Co", email: "r@co.test", updatedAt: "r-v1" };
    const screens = runtimeWeb.defineScreens({
      fetcher: recordingFetcher(calls, (call) => {
        if (call.method === "PATCH" && call.path === "/api/parties/1") {
          return { ...senderRow, ...call.body, updatedAt: "s-v2" };
        }
        if (call.method === "PATCH" && call.path === "/api/parties/2") {
          if (failSecond) throw { status: 400, body: { error: "validation", issues: [{ path: ["email"], message: "Bad receiver email" }] } };
          return { ...receiverRow, ...call.body, updatedAt: "r-v2" };
        }
        return [];
      }),
      baseUrl: "/api",
      form: { draft: runtimeWeb.sessionDraft({ storage }) },
    });
    let done = 0;
    const { container } = render(withScreens(screens, React.createElement(ShipmentForm, {
      defaultValues: { id: 10, code: "SHP-1", senderId: 1, receiverId: 2 },
      joinedValues: { "sender.contact": senderRow, "receiver.contact": receiverRow },
      onDone: () => { done += 1; },
    })));
    type(container, "sender.contact.email", "new-sender@co.test");
    type(container, "receiver.contact.email", "bad-receiver@co.test");
    submit(container);
    await waitFor(() => expect(container.querySelector('[data-notice="partial-save"]')).not.toBeNull());
    const storedAfterPartial = store.get("metaobjects.draft.Shipment:update:10") ?? "";
    expect(storedAfterPartial).toContain("bad-receiver@co.test");
    expect(storedAfterPartial).not.toContain("new-sender@co.test");

    // Fix second and retry: only party 2 is PATCHed; party 1 is NOT sent again!
    failSecond = false;
    type(container, "receiver.contact.email", "good-receiver@co.test");
    submit(container);
    await waitFor(() => expect(done).toBe(1));
    expect(calls.filter((c) => c.method === "PATCH").map((c) => c.path)).toEqual([
      "/api/parties/1",
      "/api/parties/2",
      "/api/parties/2",
    ]);
    expect(store.has("metaobjects.draft.Shipment:update:10")).toBe(false);
  });

  test("(f) initialValues on an update are treated as starting edits and sent with the save", async () => {
    const { load } = await generateShop();
    const OrderForm = load("Order.form").OrderForm as any;
    const calls: Call[] = [];
    const screens = runtimeWeb.defineScreens({
      fetcher: recordingFetcher(calls, (call) =>
        call.method === "PATCH" ? { ...ORDER_ROW, customerId: null, ...call.body, updatedAt: "ord-v2" } : []),
      baseUrl: "/api",
    });
    let done = 0;
    const { container } = render(withScreens(screens, React.createElement(OrderForm, {
      defaultValues: { ...ORDER_ROW, customerId: null },
      initialValues: { notes: "prefilled-edit" },
      onDone: () => { done += 1; },
    })));
    expect(valueOf(container, "notes")).toBe("prefilled-edit");
    submit(container);
    await waitFor(() => expect(done).toBe(1));
    const patch = calls.find((c) => c.method === "PATCH")!;
    expect(patch.body).toEqual({ notes: "prefilled-edit" });
  });

  test("(g) Discard after a restored draft shows the baseline record, hides the draft notice, and empties the store", async () => {
    const { load } = await generateShop();
    const OrderForm = load("Order.form").OrderForm as any;
    const { storage, store } = makeMemoryStorage();
    const draft = runtimeWeb.sessionDraft({ storage });
    draft.save("Order:update:42", {
      v: 1,
      main: { id: "42", edits: { notes: "restored-note" }, base: { notes: "v1" }, overwrites: [] },
    });
    const screens = runtimeWeb.defineScreens({
      fetcher: recordingFetcher([], () => []),
      baseUrl: "/api",
      form: { draft },
    });
    const { container } = render(
      withScreens(screens, React.createElement(OrderForm, { defaultValues: { ...ORDER_ROW, customerId: null } })),
    );
    const draftNotice = container.querySelector('[data-notice="draft"]');
    expect(draftNotice).not.toBeNull();
    expect(valueOf(container, "notes")).toBe("restored-note");

    fireEvent.click(draftNotice!.querySelector("button")!);
    await waitFor(() => expect(valueOf(container, "notes")).toBe("v1"));
    expect(container.querySelector('[data-notice="draft"]')).toBeNull();
    expect(store.has(DRAFT_KEY)).toBe(false);
  });

  test("(h) an update with no record id shows a refusal instead of throwing", async () => {
    const { load } = await generateShop();
    const OrderForm = load("Order.form").OrderForm as any;
    const calls: Call[] = [];
    const screens = runtimeWeb.defineScreens({
      fetcher: recordingFetcher(calls, () => []),
      baseUrl: "/api",
    });
    let done = 0;
    const { container } = render(withScreens(screens, React.createElement(OrderForm, {
      mode: "update",
      defaultValues: { orderNumber: "ORD-NO-ID", customerId: null, status: "shipped", notes: "v1" },
      onDone: () => { done += 1; },
    })));
    type(container, "notes", "edited");
    submit(container);
    await waitFor(() => {
      expect(container.querySelector('[data-notice="refusal"]')?.textContent).toMatch(/id/i);
    });
    expect(calls.filter((c) => c.method === "PATCH")).toEqual([]);
    expect(done).toBe(0);
  });

  test("clearing an amount on an update form loaded by id alone sends null", async () => {
    const { load } = await generateShop([
      {
        "object.entity": {
          name: "Item",
          children: [
            { "source.rdb": { "@table": "items" } },
            { "field.long": { name: "id" } },
            { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
            { "field.string": { name: "name", "@required": true } },
            { "field.currency": { name: "priceCents", "@currency": "USD" } },
            { "group.views": { name: "update", "@views": ["name", "priceCents"] } },
          ],
        },
      },
    ]);
    const ItemForm = load("Item.form").ItemForm as any;
    const calls: Call[] = [];
    const row = { id: 5, name: "Widget", priceCents: 1250 };
    const screens = runtimeWeb.defineScreens({
      fetcher: recordingFetcher(calls, (call) => (call.method === "PATCH" ? { ...row, ...call.body } : row)),
      baseUrl: "/api",
    });
    const { container } = render(withScreens(screens, React.createElement(ItemForm, { mode: "update", id: 5 })));
    await waitFor(() => expect(valueOf(container, "priceCents")).toBe("$12.50"));

    const price = container.querySelector('[name="priceCents"]')!;
    fireEvent.focus(price);
    fireEvent.change(price, { target: { value: "" } });
    fireEvent.blur(price);
    submit(container);
    await waitFor(() => expect(calls.find((c) => c.method === "PATCH")?.body).toEqual({ priceCents: null }));
  });

  test("every control is disabled while a save runs, and a refused linked save gives them back with the edits", async () => {
    const { load } = await generateShop();
    const OrderForm = load("Order.form").OrderForm as any;
    const { act } = fromReact("@testing-library/react");
    const calls: Call[] = [];
    let answerOrder: (() => void) | undefined;
    const screens = runtimeWeb.defineScreens({
      fetcher: recordingFetcher(calls, (call) => {
        if (call.method === "PATCH" && call.path === "/api/orders/42") {
          return new Promise((r) => { answerOrder = () => r({ ...ORDER_ROW, ...call.body, updatedAt: "ord-v2" }); });
        }
        if (call.method === "PATCH") {
          throw { status: 400, body: { error: "validation", issues: [{ path: ["email"], message: "Domain blocked" }] } };
        }
        if (call.path === "/api/customers/7") return ACME;
        return [{ id: 7, name: "Acme Corp" }];
      }),
      baseUrl: "/api",
    });
    const { container } = render(withScreens(screens, React.createElement(OrderForm, {
      defaultValues: ORDER_ROW,
      joinedValues: { [JOINED_KEY]: ACME },
    })));
    const names = ["notes", "customerId", "customer.contact.email"];
    const disabled = () => names.map((n) => container.querySelector(`[name="${n}"]`)!.matches(":disabled"));

    type(container, "notes", "v2");
    type(container, "customer.contact.email", "new@acme.test");
    submit(container);
    await waitFor(() => expect(answerOrder).toBeDefined());
    expect(disabled()).toEqual([true, true, true]);
    expect(container.querySelector("button[type=submit]")!.textContent).toBe("Saving…");

    await act(async () => {
      answerOrder!();
      await settle();
    });
    await waitFor(() => expect(container.querySelector('[data-notice="partial-save"]')).not.toBeNull());
    expect(disabled()).toEqual([false, false, false]);
    expect(valueOf(container, "customer.contact.email")).toBe("new@acme.test");
    expect(calls.filter((c) => c.method === "PATCH").at(-1)?.body).toEqual({ email: "new@acme.test" });
  });

  test("reference picker shows an error message when its selected label cannot be read", async () => {
    const { load } = await generateShop();
    const OrderForm = load("Order.form").OrderForm as any;
    const screens = runtimeWeb.defineScreens({
      fetcher: recordingFetcher([], (call) => {
        if (call.path === "/api/customers/99") throw { status: 403, body: { error: "forbidden", message: "No access to customer" } };
        return [{ id: 7, name: "Acme Corp" }];
      }),
      baseUrl: "/api",
    });
    const { container } = render(withScreens(screens, React.createElement(OrderForm, {
      defaultValues: { ...ORDER_ROW, customerId: 99 },
      joinedValues: { [JOINED_KEY]: null },
    })));
    await waitFor(() => {
      expect(container.querySelector('[data-picker-error="customerId"]')?.textContent).toContain("No access to customer");
    });
  });

  test("after a successful create, a second Save does not post a second record", async () => {
    const { load } = await generateShop();
    const OrderForm = load("Order.form").OrderForm as any;
    const calls: Call[] = [];
    const screens = runtimeWeb.defineScreens({
      fetcher: recordingFetcher(calls, (call) =>
        call.method === "POST" ? { id: 100, ...call.body } : []),
      baseUrl: "/api",
    });
    let done = 0;
    const { container } = render(withScreens(screens, React.createElement(OrderForm, {
      onDone: () => { done += 1; },
    })));
    type(container, "orderNumber", "ORD-ONCE");
    fireEvent.change(container.querySelector('select[name="status"]')!, { target: { value: "shipped" } });
    submit(container);
    await waitFor(() => expect(done).toBe(1));
    expect(calls.filter((c) => c.method === "POST").length).toBe(1);
    await waitFor(() => expect(valueOf(container, "orderNumber")).toBe(""));

    // Pressing Save again without entering a new record must not post a second record.
    submit(container);
    await settle();
    expect(calls.filter((c) => c.method === "POST").length).toBe(1);
    expect(done).toBe(1);
  });

  test("D1 (main): a stored main draft survives a failed first read and applies on reload with draft notice", async () => {
    const { load } = await generateShop();
    const { useOrderForm } = load("Order.form") as { useOrderForm: any };
    const { act } = fromReact("@testing-library/react");
    const { storage, store } = makeMemoryStorage();
    const draft = runtimeWeb.sessionDraft({ storage });
    draft.save("Order:update:42", {
      v: 1,
      main: { id: "42", edits: { notes: "my typed note" }, base: { notes: "v1" }, overwrites: [] },
    });
    let failFirst = true;
    const screens = runtimeWeb.defineScreens({
      fetcher: recordingFetcher([], (call) => {
        if (call.path === "/api/orders/42") {
          if (failFirst) {
            failFirst = false;
            throw { status: 500, body: { error: "internal", message: "Temporary error" } };
          }
          return { ...ORDER_ROW, customerId: null };
        }
        return [];
      }),
      baseUrl: "/api",
      form: { draft },
    });
    let api: any;
    function Probe() {
      api = useOrderForm({ mode: "update", id: 42 });
      return React.createElement(
        "div",
        null,
        api.hasDraft && React.createElement("div", { "data-notice": "draft" }, "Restored unsaved draft."),
        api.status === "ready" && React.createElement("input", { name: "notes", ...api.form.input.notes }),
      );
    }
    const { container } = render(withScreens(screens, React.createElement(Probe)));
    await waitFor(() => expect(api.status).toBe("failed"));

    await act(async () => {
      await api.reload();
      await settle();
    });
    expect(api.status).toBe("ready");
    expect(valueOf(container, "notes")).toBe("my typed note");
    expect(container.querySelector('[data-notice="draft"]')).not.toBeNull();
    expect(store.get(DRAFT_KEY)).toContain("my typed note");
  });

  test("D1 (linked): a stored linked draft survives a failed first linked read and applies on reload with draft notice", async () => {
    const { load } = await generateShop();
    const { useOrderForm } = load("Order.form") as { useOrderForm: any };
    const { act } = fromReact("@testing-library/react");
    const { storage, store } = makeMemoryStorage();
    const draft = runtimeWeb.sessionDraft({ storage });
    draft.save("Order:update:42", {
      v: 1,
      joined: {
        [JOINED_KEY]: { id: "7", edits: { email: "pending@acme.test" }, base: { email: "a@acme.test" }, overwrites: [] },
      },
    });
    let failCustomer = true;
    const screens = runtimeWeb.defineScreens({
      fetcher: recordingFetcher([], (call) => {
        if (call.path === "/api/customers/7") {
          if (failCustomer) {
            failCustomer = false;
            throw { status: 500, body: { error: "internal", message: "Customer service down" } };
          }
          return ACME;
        }
        if (call.path === "/api/orders/42") return ORDER_ROW;
        return [];
      }),
      baseUrl: "/api",
      form: { draft },
    });
    let api: any;
    function Probe() {
      api = useOrderForm({ defaultValues: ORDER_ROW });
      return React.createElement(
        "div",
        null,
        api.hasDraft && React.createElement("div", { "data-notice": "draft" }, "Restored unsaved draft."),
        React.createElement("span", { "data-joined-email": "true" }, String(api.joined[JOINED_KEY]?.values.email ?? "")),
      );
    }
    const { container } = render(withScreens(screens, React.createElement(Probe)));
    await waitFor(() => expect(api.joined[JOINED_KEY]?.status).toBe("failed"));

    await act(async () => {
      await api.reload();
      await settle();
    });
    expect(api.joined[JOINED_KEY]?.status).toBe("ready");
    expect(container.querySelector('[data-joined-email]')?.textContent).toBe("pending@acme.test");
    expect(container.querySelector('[data-notice="draft"]')).not.toBeNull();
    expect(store.get(DRAFT_KEY)).toContain("pending@acme.test");
  });

  test("D3: mode='update' with id returning 404 shows a not-found message, hides fields, disables Save, and sends no PATCH", async () => {
    const { load } = await generateShop();
    const OrderForm = load("Order.form").OrderForm as any;
    const { useOrderForm } = load("Order.form") as { useOrderForm: any };
    const { act } = fromReact("@testing-library/react");
    const calls: Call[] = [];
    const screens = runtimeWeb.defineScreens({
      fetcher: recordingFetcher(calls, (call) => {
        if (call.path === "/api/orders/42") throw { status: 404, body: { error: "not_found" } };
        return [];
      }),
      baseUrl: "/api",
    });

    const { container } = render(
      withScreens(screens, React.createElement(OrderForm, { mode: "update", id: 42 })),
    );
    await waitFor(() => expect(container.querySelector('[data-form-state="none"]')).not.toBeNull());
    expect(container.querySelector('[name="orderNumber"]')).toBeNull();
    expect((container.querySelector("button[type=submit]") as unknown as { disabled: boolean }).disabled).toBe(true);
    cleanup();

    // Headless pipeline also refuses to send when status is `none`.
    let api: any;
    function Probe() {
      api = useOrderForm({ mode: "update", id: 42 });
      return null;
    }
    render(withScreens(screens, React.createElement(Probe)));
    await waitFor(() => expect(api.status).toBe("none"));
    await act(async () => {
      await api.handleSubmit();
    });
    expect(calls.filter((c) => c.method === "PATCH")).toEqual([]);
  });

  test("D2: opening by id with joinedValues applies a stored linked draft and keeps the store entry", async () => {
    const { load } = await generateShop();
    const OrderForm = load("Order.form").OrderForm as any;
    const { act } = fromReact("@testing-library/react");
    const { storage, store } = makeMemoryStorage();
    const draft = runtimeWeb.sessionDraft({ storage });
    draft.save("Order:update:42", {
      v: 1,
      joined: {
        [JOINED_KEY]: { id: "7", edits: { email: "pending@acme.test" }, base: { email: "a@acme.test" }, overwrites: [] },
      },
    });
    let resolveMain: ((row: Json) => void) | undefined;
    const screens = runtimeWeb.defineScreens({
      fetcher: recordingFetcher([], (call) => {
        if (call.path === "/api/orders/42") return new Promise<Json>((r) => { resolveMain = r; });
        return [];
      }),
      baseUrl: "/api",
      form: { draft },
    });

    const { container } = render(
      withScreens(screens, React.createElement(OrderForm, {
        mode: "update",
        id: 42,
        joinedValues: { [JOINED_KEY]: ACME },
      })),
    );
    await waitFor(() => expect(resolveMain).toBeDefined());
    expect(store.get(DRAFT_KEY)).toContain("pending@acme.test");

    await act(async () => {
      resolveMain!(ORDER_ROW);
      await settle();
    });
    await waitFor(() => expect(valueOf(container, `${JOINED_KEY}.email`)).toBe("pending@acme.test"));
    expect(container.querySelector('[data-notice="draft"]')).not.toBeNull();
    expect(store.get(DRAFT_KEY)).toContain("pending@acme.test");
  });

  test("props are seeds: changing defaultValues for the same record id is ignored", async () => {
    const { load } = await generateShop();
    const OrderForm = load("Order.form").OrderForm as any;
    const base = { ...ORDER_ROW, customerId: null, notes: "seed-v1" };
    const view = render(React.createElement(OrderForm, { defaultValues: base, onSubmit: () => {} }));
    expect(valueOf(view.container, "notes")).toBe("seed-v1");

    view.rerender(React.createElement(OrderForm, { defaultValues: { ...base, notes: "later-prop-same-id" }, onSubmit: () => {} }));
    await settle();
    expect(valueOf(view.container, "notes")).toBe("seed-v1");
  });

  test("an old-shape stored draft without v: 1 is ignored on open and cleared from the store", async () => {
    const { load } = await generateShop();
    const OrderForm = load("Order.form").OrderForm as any;
    const { storage, store } = makeMemoryStorage();
    const draft = runtimeWeb.sessionDraft({ storage });
    draft.save("Order:update:42", { notes: "legacy-draft", __base: { notes: "v1" } });
    const screens = runtimeWeb.defineScreens({
      fetcher: recordingFetcher([], () => []),
      baseUrl: "/api",
      form: { draft },
    });
    const { container } = render(
      withScreens(screens, React.createElement(OrderForm, { defaultValues: { ...ORDER_ROW, customerId: null } })),
    );
    expect(valueOf(container, "notes")).toBe("v1");
    expect(container.querySelector('[data-notice="draft"]')).toBeNull();
    await waitFor(() => expect(store.has(DRAFT_KEY)).toBe(false));
  });

  test("changing the reference field drops edits typed for the previous linked record", async () => {
    const { load } = await generateShop();
    const { useOrderForm } = load("Order.form") as { useOrderForm: any };
    const { act } = fromReact("@testing-library/react");
    const { storage, store } = makeMemoryStorage();
    const draft = runtimeWeb.sessionDraft({ storage });
    const initech = { id: 8, name: "Initech", email: "i@initech.test", updatedAt: "cust-v8" };
    const screens = runtimeWeb.defineScreens({
      fetcher: recordingFetcher([], (call) => {
        if (call.path === "/api/customers/8") return initech;
        return [];
      }),
      baseUrl: "/api",
      form: { draft },
    });
    let api: any;
    function Probe() {
      api = useOrderForm({ defaultValues: ORDER_ROW, joinedValues: { [JOINED_KEY]: ACME } });
      return React.createElement("div", null, String(api.joined[JOINED_KEY]?.values.email ?? ""));
    }
    const { container } = render(withScreens(screens, React.createElement(Probe)));
    act(() => { api.joined[JOINED_KEY].setValue("email", "edited@acme.test"); });
    await waitFor(() => expect(store.get(DRAFT_KEY)).toContain("edited@acme.test"));

    act(() => { api.form.setValue("customerId", 8); });
    await waitFor(() => expect(container.textContent).toBe("i@initech.test"));
    expect(api.joined[JOINED_KEY]?.dirty).toBe(false);
    expect(store.get(DRAFT_KEY) ?? "").not.toContain("edited@acme.test");
  });

  test("a failed reload shows the error and changes nothing (keeps edits, baseline, and lock)", async () => {
    const { load } = await generateShop();
    const { useOrderForm } = load("Order.form") as { useOrderForm: any };
    const { act } = fromReact("@testing-library/react");
    const calls: Call[] = [];
    const screens = runtimeWeb.defineScreens({
      fetcher: recordingFetcher(calls, (call) => {
        if (call.method === "GET" && call.path === "/api/orders/42") {
          throw { status: 500, body: { error: "internal", message: "Reload failed" } };
        }
        if (call.method === "PATCH") return { ...ORDER_ROW, customerId: null, ...call.body, updatedAt: "ord-v2" };
        return [];
      }),
      baseUrl: "/api",
    });
    let done = 0;
    let api: any;
    function Probe() {
      api = useOrderForm({ defaultValues: { ...ORDER_ROW, customerId: null }, onDone: () => { done += 1; } });
      return React.createElement("input", { name: "notes", ...api.form.input.notes });
    }
    const { container } = render(withScreens(screens, React.createElement(Probe)));
    type(container, "notes", "kept-after-failed-reload");
    await act(async () => { await api.reload(); });
    expect(api.error?.message).toContain("Reload failed");
    expect(valueOf(container, "notes")).toBe("kept-after-failed-reload");
    expect(api.record?.updatedAt).toBe("ord-v1");

    await act(async () => { await api.handleSubmit(); });
    await waitFor(() => expect(done).toBe(1));
    const patch = calls.find((c) => c.method === "PATCH")!;
    expect(patch.headers["If-Match"]).toBe("ord-v1");
    expect(patch.body).toEqual({ notes: "kept-after-failed-reload" });
  });

  test("linked section overwrites notice renders on reload conflict and reads its text from words", async () => {
    const { load } = await generateShop();
    const OrderForm = load("Order.form").OrderForm as any;
    const calls: Call[] = [];
    let failPatch = true;
    const screens = runtimeWeb.defineScreens({
      fetcher: recordingFetcher(calls, (call) => {
        if (call.method === "PATCH" && call.path === "/api/customers/7") {
          if (failPatch) throw { status: 409, body: { error: "stale_write" } };
          return { ...ACME, ...call.body, updatedAt: "cust-v3" };
        }
        if (call.method === "GET" && call.path === "/api/customers/7") {
          return { ...ACME, email: "colleague@acme.test", updatedAt: "cust-v2" };
        }
        return [];
      }),
      baseUrl: "/api",
      words: {
        "Customer.update.overwrites": "Customer details changed on the server while you edited.",
      },
    });
    let done = 0;
    const { container, getByText } = render(
      withScreens(screens, React.createElement(OrderForm, {
        defaultValues: ORDER_ROW,
        joinedValues: { [JOINED_KEY]: ACME },
        onDone: () => { done += 1; },
      })),
    );
    type(container, `${JOINED_KEY}.email`, "mine@acme.test");
    submit(container);
    await waitFor(() => expect(container.querySelector(`[data-joined-refusal="${JOINED_KEY}"]`)).not.toBeNull());

    fireEvent.click(getByText("Reload"));
    await waitFor(() => {
      expect(container.querySelector(`[data-joined-overwrites="${JOINED_KEY}"]`)?.textContent).toBe(
        "Customer details changed on the server while you edited.",
      );
    });
    expect(valueOf(container, `${JOINED_KEY}.email`)).toBe("mine@acme.test");

    failPatch = false;
    submit(container);
    await waitFor(() => expect(done).toBe(1));
    const patches = calls.filter((c) => c.method === "PATCH" && c.path === "/api/customers/7");
    expect(patches.at(-1)?.headers["If-Match"]).toBe("cust-v2");
    expect(patches.at(-1)?.body).toEqual({ email: "mine@acme.test" });
  });

  test("two racing reloads of the main record keep only the newest answer", async () => {
    const { load } = await generateShop();
    const { useOrderForm } = load("Order.form") as { useOrderForm: any };
    const { act } = fromReact("@testing-library/react");
    let resolveFirst: ((row: Json) => void) | undefined;
    let resolveSecond: ((row: Json) => void) | undefined;
    let getCount = 0;
    const calls: Call[] = [];
    const screens = runtimeWeb.defineScreens({
      fetcher: recordingFetcher(calls, (call) => {
        if (call.method === "GET" && call.path === "/api/orders/42") {
          getCount += 1;
          if (getCount === 1) return new Promise<Json>((r) => { resolveFirst = r; });
          return new Promise<Json>((r) => { resolveSecond = r; });
        }
        if (call.method === "PATCH") return { ...ORDER_ROW, customerId: null, ...call.body, updatedAt: "ord-v4" };
        return [];
      }),
      baseUrl: "/api",
    });
    let api: any;
    function Probe() {
      api = useOrderForm({ defaultValues: { ...ORDER_ROW, customerId: null } });
      return React.createElement(
        "div",
        null,
        React.createElement("input", { name: "orderNumber", ...api.form.input.orderNumber }),
        React.createElement("input", { name: "notes", ...api.form.input.notes }),
      );
    }
    const { container } = render(withScreens(screens, React.createElement(Probe)));

    // Start reload #1 (slow), then reload #2 (fast).
    let p1!: Promise<void>;
    let p2!: Promise<void>;
    act(() => {
      p1 = api.reload();
      p2 = api.reload();
    });
    await waitFor(() => expect(resolveSecond).toBeDefined());

    // Newer reload #2 answers first.
    await act(async () => {
      resolveSecond!({ ...ORDER_ROW, customerId: null, orderNumber: "ORD-NEWEST", updatedAt: "ord-v3" });
      await p2;
      await settle();
    });
    expect(valueOf(container, "orderNumber")).toBe("ORD-NEWEST");
    expect(api.record?.updatedAt).toBe("ord-v3");

    // Older reload #1 arrives later and must be ignored.
    await act(async () => {
      resolveFirst!({ ...ORDER_ROW, customerId: null, orderNumber: "ORD-STALE", updatedAt: "ord-v2" });
      await p1;
      await settle();
    });
    expect(valueOf(container, "orderNumber")).toBe("ORD-NEWEST");
    expect(api.record?.updatedAt).toBe("ord-v3");
  });

  test("record-valued form hint updates live with edits, saved notice uses the saved record, and both switch with a second words table", async () => {
    const { load } = await generateShop();
    const OrderForm = load("Order.form").OrderForm as any;
    const calls: Call[] = [];
    const fetcher = recordingFetcher(calls, (call) => {
      if (call.method === "PATCH") return { ...ORDER_ROW, customerId: null, ...call.body, updatedAt: "ord-v2" };
      return [];
    });
    type OrderLike = { id: number; orderNumber: string; status: string; notes?: string | null };
    const enWords = {
      "Order.notes.hint": (o: OrderLike) => `Order ${o.orderNumber} is ${o.status}.`,
      "Order.update.done": (o: OrderLike) => `Saved order ${o.orderNumber} (${o.status}).`,
    };
    const frWords = {
      "Order.notes.hint": (o: OrderLike) => `La commande ${o.orderNumber} est ${o.status}.`,
      "Order.update.done": (o: OrderLike) => `Commande ${o.orderNumber} enregistrée (${o.status}).`,
    };
    const enScreens = runtimeWeb.defineScreens({ fetcher, baseUrl: "/api", words: enWords as never });
    const frScreens = runtimeWeb.defineScreens({ fetcher, baseUrl: "/api", words: frWords as never });
    const row = { ...ORDER_ROW, customerId: null, status: "draft" };

    const view = render(withScreens(enScreens, React.createElement(OrderForm, { defaultValues: row })));
    expect(view.container.querySelector(".metaobjects-field-hint")?.textContent).toBe("Order ORD-042 is draft.");

    // Live edit updates the record-valued hint immediately.
    fireEvent.change(view.container.querySelector('[name="status"]')!, { target: { value: "shipped" } });
    await waitFor(() => {
      expect(view.container.querySelector(".metaobjects-field-hint")?.textContent).toBe("Order ORD-042 is shipped.");
    });

    // Saving renders `<Entity>.update.done` with the saved record.
    submit(view.container);
    await waitFor(() => {
      expect(view.container.querySelector('[data-notice="saved"]')?.textContent).toContain("Saved order ORD-042 (shipped).");
    });

    // Swapping to the second language table translates both the hint and the saved notice.
    view.rerender(withScreens(frScreens, React.createElement(OrderForm, { defaultValues: row })));
    expect(view.container.querySelector(".metaobjects-field-hint")?.textContent).toBe("La commande ORD-042 est shipped.");
    expect(view.container.querySelector('[data-notice="saved"]')?.textContent).toContain("Commande ORD-042 enregistrée (shipped).");
  });
});
