// Behavioral tests for whole-form save ownership, concurrency, and timestamp echo:
//   A–C, G, H, K, M: save ownership across record switches, unmounts, and away-and-back
//   D–F: single active save at a time; in-flight reload cancelled by save; reload/discard ignored during save
//   I, J: headless edits and linked-record switches during a save
//   L: TimestampInput emptying and retyping the same minute preserves stored seconds/fraction
//   P: parent prop updates during a save (same-id defaultValues ignored; latest onDone called; captured fetcher/onSubmit used)
//   Q–U: the save is planned at the press (record switch, unmount, second press and refusal during validation)
//   V–X: throwing validators/words release the form, also while a refusal is reported; a create form typed back to its default during a save is clean; full-record replace clears omitted entity fields while preserving non-field defaultValues; typed-back edits during a save survive

import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import ts from "typescript";
import { defineConfig, runGen } from "@metaobjectsdev/codegen-ts";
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
const { act, cleanup, fireEvent, render, waitFor } = fromReact("@testing-library/react");

const g = globalThis as Record<string, unknown>;
const win = g.window as Record<string, unknown> | undefined;
for (const name of ["HTMLElement", "Element", "Node", "FileList", "File", "Blob"]) {
  if (g[name] === undefined && win !== undefined) g[name] = win[name];
}

const throwInValidator = { main: false };
const wrappedSchemas = new WeakMap<object, unknown>();
function wrapSchema(schema: any): any {
  if (schema === undefined) return undefined;
  let wrapped = wrappedSchemas.get(schema);
  if (wrapped === undefined) {
    wrapped = {
      safeParse: (v: unknown) => {
        if (throwInValidator.main) throw new Error("validator threw");
        return schema.safeParse(v);
      },
    };
    wrappedSchemas.set(schema, wrapped);
  }
  return wrapped;
}
const testableReactRuntime = {
  ...reactRuntime,
  useWholeEntityForm: (entity: any, createSchema: any, updateSchema: any, cfg: any, props: any, scr: any) =>
    reactRuntime.useWholeEntityForm(entity, wrapSchema(createSchema), wrapSchema(updateSchema), cfg, props, scr),
};

const dirs: string[] = [];
afterEach(() => {
  throwInValidator.main = false;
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
      if (spec === "@metaobjectsdev/react") return testableReactRuntime;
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
];

async function generateShop(model: Json[] = WHOLE_SHOP_MODEL) {
  const outDir = scratchDir("save-race-");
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

const ORDER_ROW = {
  id: 42,
  orderNumber: "ORD-042",
  customerId: 7,
  status: "shipped",
  notes: "v1",
  updatedAt: "ord-v1",
};
const ACME = { id: 7, name: "Acme Corp", email: "a@acme.test", updatedAt: "cust-v1" };
const BETA = { id: 8, name: "Beta Ltd", email: "b@beta.test", updatedAt: "beta-v1" };
const JOINED_KEY = "customer.contact";
const DRAFT_KEY = "metaobjects.draft.Order:update:42";
const KEY_43 = "metaobjects.draft.Order:update:43";
const KEY_CREATE = "metaobjects.draft.Order:create";
const ROW_42 = { ...ORDER_ROW, customerId: null };
const ROW_43 = { id: 43, orderNumber: "ORD-043", customerId: null, status: "shipped", notes: "v43", updatedAt: "ord-43-v1" };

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

function deferred<T = void>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function makeHeadless(useOrderForm: any) {
  const api: { current: any } = { current: undefined };
  function Headless(props: Json) {
    const wf = useOrderForm(props);
    api.current = wf;
    return React.createElement(
      "div",
      null,
      React.createElement("input", { name: "orderNumber", ...wf.form.input.orderNumber }),
      React.createElement("input", { name: "notes", ...wf.form.input.notes }),
      React.createElement("input", { name: "customerId", ...wf.form.input.customerId }),
    );
  }
  return { Headless, api };
}

const patches = (calls: Call[]) => calls.filter((c) => c.method === "PATCH");
const tick = async (fn?: () => void) => { await act(async () => { fn?.(); await settle(); }); };

async function setup(answer: (call: Call) => unknown) {
  const { load } = await generateShop();
  const mod = load("Order.form") as { useOrderForm: any; OrderForm: any };
  const { storage, store } = makeMemoryStorage();
  const calls: Call[] = [];
  const screens = runtimeWeb.defineScreens({
    fetcher: recordingFetcher(calls, answer),
    baseUrl: "/api",
    form: { draft: runtimeWeb.sessionDraft({ storage }) },
  });
  return { ...mod, storage, store, calls, screens, ...makeHeadless(mod.useOrderForm) };
}

describe("whole-form save ownership and concurrency", () => {
  test("A. record change during a save: record 1's answer does not reach record 2; no onDone; record 1's draft is cleared", async () => {
    const gate = deferred();
    const s = await setup((call) => {
      if (call.method === "PATCH" && call.path === "/api/orders/42") return gate.promise.then(() => ({ ...ROW_42, ...call.body, updatedAt: "ord-v2" }));
      if (call.method === "PATCH") return { ...ROW_43, ...call.body, updatedAt: "ord-43-v2" };
      return [];
    });
    const done: unknown[] = [];
    const el = (row: Json) => withScreens(s.screens, React.createElement(s.Headless, { defaultValues: row, onDone: (r: unknown) => done.push(r) }));
    const view = render(el(ROW_42));
    type(view.container, "notes", "typed-42");
    await tick(() => { void s.api.current.handleSubmit(); });
    expect(patches(s.calls).length).toBe(1);
    expect(s.store.get(DRAFT_KEY)).toContain("typed-42");

    view.rerender(el(ROW_43));
    await waitFor(() => expect(valueOf(view.container, "orderNumber")).toBe("ORD-043"));
    await tick(() => gate.resolve());

    expect(valueOf(view.container, "notes")).toBe("v43");
    expect(s.api.current.record).toEqual(ROW_43);
    expect(s.api.current.isSaving).toBe(false);
    expect(done).toEqual([]);
    expect(s.store.get(DRAFT_KEY)).toBeUndefined();
    expect(s.store.get(KEY_43)).toBeUndefined();

    type(view.container, "notes", "typed-43");
    await tick(() => { void s.api.current.handleSubmit(); });
    const last = patches(s.calls).at(-1)!;
    expect([last.path, last.headers["If-Match"], last.body]).toEqual(["/api/orders/43", "ord-43-v1", { notes: "typed-43" }]);
    expect(done.length).toBe(1);
  });

  test("B. record change during a save that then fails: nothing shown on record 2, record 1's draft stays", async () => {
    const gate = deferred();
    const s = await setup((call) => {
      if (call.method === "PATCH") return gate.promise.then(() => { throw { status: 500, body: { error: "internal" } }; });
      return [];
    });
    const done: unknown[] = [];
    const el = (row: Json) => withScreens(s.screens, React.createElement(s.Headless, { defaultValues: row, onDone: (r: unknown) => done.push(r) }));
    const view = render(el(ROW_42));
    type(view.container, "notes", "typed-42");
    await tick(() => { void s.api.current.handleSubmit(); });
    view.rerender(el(ROW_43));
    await tick(() => gate.resolve());
    expect(s.api.current.error).toBeUndefined();
    expect(s.api.current.isSaving).toBe(false);
    expect(done).toEqual([]);
    expect(s.store.get(DRAFT_KEY)).toContain("typed-42");
    expect(s.store.get(KEY_43)).toBeUndefined();
  });

  test("C. unmount during a save: no onDone; draft cleared on success and kept on failure", async () => {
    for (const ok of [true, false]) {
      const gate = deferred();
      const s = await setup((call) => {
        if (call.method === "PATCH") return gate.promise.then(() => { if (!ok) throw { status: 500, body: { error: "internal" } }; return { ...ROW_42, ...call.body, updatedAt: "ord-v2" }; });
        return [];
      });
      let done = 0;
      const view = render(withScreens(s.screens, React.createElement(s.OrderForm, { defaultValues: ROW_42, onDone: () => { done += 1; } })));
      type(view.container, "notes", "typed-42");
      submit(view.container);
      await waitFor(() => expect(patches(s.calls).length).toBe(1));
      view.unmount();
      await tick(() => gate.resolve());
      expect(done).toBe(0);
      if (ok) expect(s.store.get(DRAFT_KEY)).toBeUndefined();
      else expect(s.store.get(DRAFT_KEY)).toContain("typed-42");
    }
  });

  test("D. a second Save while one runs sends nothing", async () => {
    const gate = deferred();
    const s = await setup((call) => (call.method === "POST" ? gate.promise.then(() => ({ id: 100, ...call.body })) : []));
    let done = 0;
    const view = render(withScreens(s.screens, React.createElement(s.Headless, { initialValues: { status: "shipped" }, onDone: () => { done += 1; } })));
    type(view.container, "orderNumber", "ORD-ONCE");
    await tick(() => { void s.api.current.handleSubmit(); void s.api.current.handleSubmit(); });
    await tick(() => { void s.api.current.handleSubmit(); });
    await tick(() => gate.resolve());
    expect(s.calls.filter((c) => c.method === "POST").length).toBe(1);
    expect(done).toBe(1);
  });

  test("E. a reload still in flight when Save is pressed is cancelled, whichever answer comes first", async () => {
    for (const order of ["reload-first", "save-first"]) {
      const read = deferred();
      const write = deferred();
      const s = await setup((call) => {
        if (call.method === "PATCH") return write.promise.then(() => ({ ...ROW_42, ...call.body, updatedAt: "ord-v2" }));
        if (call.path === "/api/orders/42") return read.promise.then(() => ({ ...ROW_42, orderNumber: "ORD-OLD-READ", updatedAt: "ord-v1" }));
        return [];
      });
      const view = render(withScreens(s.screens, React.createElement(s.Headless, { defaultValues: ROW_42 })));
      type(view.container, "notes", "typed-42");
      await tick(() => { void s.api.current.reload(); });
      await tick(() => { void s.api.current.handleSubmit(); });
      expect(patches(s.calls).length).toBe(1);
      if (order === "reload-first") {
        await tick(() => read.resolve());
        expect(s.api.current.isSaving).toBe(true);
        await tick(() => write.resolve());
      } else {
        await tick(() => write.resolve());
        await tick(() => read.resolve());
      }
      expect(s.api.current.isSaving).toBe(false);
      expect(s.api.current.record.updatedAt).toBe("ord-v2");
      expect(valueOf(view.container, "orderNumber")).toBe("ORD-042");
      expect(valueOf(view.container, "notes")).toBe("typed-42");
      cleanup();
    }
  });

  test("F. reload() and discardDraft() called during a save do nothing", async () => {
    const gate = deferred();
    const s = await setup((call) => {
      if (call.method === "PATCH") return gate.promise.then(() => ({ ...ROW_42, ...call.body, updatedAt: "ord-v2" }));
      return [];
    });
    s.store.set(DRAFT_KEY, JSON.stringify({ v: 1, main: { id: "42", edits: { notes: "from-draft" }, base: { notes: "v1" }, overwrites: [] } }));
    const view = render(withScreens(s.screens, React.createElement(s.OrderForm, { defaultValues: ROW_42 })));
    expect(valueOf(view.container, "notes")).toBe("from-draft");
    submit(view.container);
    await waitFor(() => expect(patches(s.calls).length).toBe(1));
    const gets = s.calls.filter((c) => c.method === "GET" && c.path === "/api/orders/42").length;
    const discard = [...view.container.querySelectorAll('[data-notice="draft"] button')][0]!;
    await tick(() => { fireEvent.click(discard); });
    expect(view.container.querySelector('[name="notes"]')!.matches(":disabled")).toBe(true);
    expect(valueOf(view.container, "notes")).toBe("from-draft");
    expect(s.calls.filter((c) => c.method === "GET" && c.path === "/api/orders/42").length).toBe(gets);
    await tick(() => gate.resolve());
    expect(valueOf(view.container, "notes")).toBe("from-draft");
    expect(s.store.get(DRAFT_KEY)).toBeUndefined();
  });

  test("G. record change during a save with a linked record: the linked request still goes out as planned; a failed one leaves only its edits in the draft", async () => {
    for (const ok of [true, false]) {
      const gate = deferred();
      const s = await setup((call) => {
        if (call.method === "PATCH" && call.path === "/api/orders/42") return gate.promise.then(() => ({ ...ORDER_ROW, ...call.body, updatedAt: "ord-v2" }));
        if (call.method === "PATCH") { if (!ok) throw { status: 500, body: { error: "internal" } }; return { ...ACME, ...call.body, updatedAt: "cust-v2" }; }
        return [];
      });
      const done: unknown[] = [];
      const el = (props: Json) => withScreens(s.screens, React.createElement(s.Headless, { ...props, onDone: (r: unknown) => done.push(r) }));
      const view = render(el({ defaultValues: ORDER_ROW, joinedValues: { [JOINED_KEY]: ACME } }));
      type(view.container, "notes", "typed-42");
      await tick(() => { s.api.current.joined[JOINED_KEY].setValue("email", "new@acme.test"); });
      await tick(() => { void s.api.current.handleSubmit(); });
      view.rerender(el({ defaultValues: ROW_43 }));
      await tick(() => gate.resolve());
      const last = patches(s.calls).at(-1)!;
      expect([last.path, last.headers["If-Match"], last.body]).toEqual(["/api/customers/7", "cust-v1", { email: "new@acme.test" }]);
      expect(done).toEqual([]);
      expect(s.api.current.record).toEqual(ROW_43);
      expect(s.api.current.partialSave).toBeUndefined();
      if (ok) {
        expect(s.store.get(DRAFT_KEY)).toBeUndefined();
      } else {
        expect(s.store.get(DRAFT_KEY)).toContain("new@acme.test");
        expect(s.store.get(DRAFT_KEY)).not.toContain("typed-42");
      }
      cleanup();
    }
  });

  test("H. an onSubmit that closes the form: the linked request still goes out and the draft is cleared", async () => {
    const s = await setup((call) => (call.method === "PATCH" ? { ...ACME, ...call.body, updatedAt: "cust-v2" } : []));
    let done = 0;
    let view: ReturnType<typeof render>;
    const onSubmit = async (values: Json) => { await settle(); view.unmount(); return { ...ORDER_ROW, ...values, updatedAt: "ord-v2" }; };
    view = render(withScreens(s.screens, React.createElement(s.OrderForm, { defaultValues: ORDER_ROW, joinedValues: { [JOINED_KEY]: ACME }, onSubmit, onDone: () => { done += 1; } })));
    type(view.container, "notes", "typed-42");
    type(view.container, `${JOINED_KEY}.email`, "new@acme.test");
    submit(view.container);
    await tick();
    await tick();
    expect(patches(s.calls).map((c) => c.path)).toEqual(["/api/customers/7"]);
    expect(done).toBe(0);
    expect(s.store.get(DRAFT_KEY)).toBeUndefined();
  });

  test("I. headless, no locked controls: what is typed during a save is kept on screen and in the draft", async () => {
    const gate = deferred();
    const s = await setup((call) => (call.method === "PATCH" ? gate.promise.then(() => ({ ...ROW_42, ...call.body, updatedAt: "ord-v2" })) : []));
    let done = 0;
    const view = render(withScreens(s.screens, React.createElement(s.Headless, { defaultValues: ROW_42, onDone: () => { done += 1; } })));
    type(view.container, "notes", "typed-42");
    await tick(() => { void s.api.current.handleSubmit(); });
    type(view.container, "orderNumber", "ORD-LATER");
    await tick(() => gate.resolve());
    expect(patches(s.calls)[0]!.body).toEqual({ notes: "typed-42" });
    expect(done).toBe(1);
    expect(valueOf(view.container, "orderNumber")).toBe("ORD-LATER");
    expect(valueOf(view.container, "notes")).toBe("typed-42");
    expect(s.api.current.isDirty).toBe(true);
    expect(s.store.get(DRAFT_KEY)).toContain("ORD-LATER");
    expect(s.store.get(DRAFT_KEY)).not.toContain("typed-42");
    await tick(() => { void s.api.current.handleSubmit(); });
    const last = patches(s.calls).at(-1)!;
    expect([last.headers["If-Match"], last.body]).toEqual(["ord-v2", { orderNumber: "ORD-LATER" }]);
  });

  test("J. headless: another linked record picked during a save does not receive the first one's answer", async () => {
    const gate = deferred();
    const s = await setup((call) => {
      if (call.method === "PATCH") return gate.promise.then(() => ({ ...ACME, ...call.body, updatedAt: "cust-v2" }));
      if (call.path === "/api/customers/8") return BETA;
      return [];
    });
    const view = render(withScreens(s.screens, React.createElement(s.Headless, { defaultValues: ORDER_ROW, joinedValues: { [JOINED_KEY]: ACME } })));
    await tick(() => { s.api.current.joined[JOINED_KEY].setValue("email", "new@acme.test"); });
    await tick(() => { void s.api.current.handleSubmit(); });
    expect(patches(s.calls).map((c) => c.path)).toEqual(["/api/customers/7"]);
    type(view.container, "customerId", "8");
    await waitFor(() => expect(s.api.current.joined[JOINED_KEY].record?.id).toBe(8));
    await tick(() => gate.resolve());
    expect(s.api.current.joined[JOINED_KEY].record).toEqual(BETA);
    expect(s.api.current.isSaving).toBe(false);
  });

  test("K. away and back during a save: the answer does not wipe what the returned form shows", async () => {
    const gate = deferred();
    const s = await setup((call) => (call.method === "PATCH" ? gate.promise.then(() => ({ ...ROW_42, ...call.body, updatedAt: "ord-v2" })) : []));
    const done: unknown[] = [];
    const el = (row: Json) => withScreens(s.screens, React.createElement(s.Headless, { defaultValues: row, onDone: (r: unknown) => done.push(r) }));
    const view = render(el(ROW_42));
    type(view.container, "notes", "typed-42");
    await tick(() => { void s.api.current.handleSubmit(); });
    view.rerender(el(ROW_43));
    await tick();
    view.rerender(el(ROW_42));
    await waitFor(() => expect(valueOf(view.container, "notes")).toBe("typed-42"));
    type(view.container, "orderNumber", "ORD-MORE");
    await tick(() => gate.resolve());
    expect(valueOf(view.container, "orderNumber")).toBe("ORD-MORE");
    expect(s.api.current.record.updatedAt).toBe("ord-v1");
    expect(done).toEqual([]);
    expect(s.store.get(DRAFT_KEY)).toContain("ORD-MORE");
  });

  test("L. timestamp box emptied and retyped to the same minute gives back the stored value", async () => {
    const original = "2026-03-04T10:15:30.123Z";
    const seen: unknown[] = [];
    function Box() {
      const [value, setValue] = React.useState(original as unknown);
      seen.push(value);
      return React.createElement(reactRuntime.TimestampInput, { name: "at", value, onChange: (next: string) => setValue(next === "" ? null : next) });
    }
    const view = render(React.createElement(Box));
    const shown = valueOf(view.container, "at");
    expect(shown).toBe(runtimeWeb.timestampInputValue(original, false));
    fireEvent.change(view.container.querySelector('[name="at"]')!, { target: { value: "" } });
    expect(seen.at(-1)).toBe(null);
    fireEvent.change(view.container.querySelector('[name="at"]')!, { target: { value: shown } });
    expect(seen.at(-1)).toBe(original);
  });

  test("M. a create form closed during its save and opened again after it succeeded is empty", async () => {
    const gate = deferred();
    const s = await setup((call) => (call.method === "POST" ? gate.promise.then(() => ({ id: 100, ...call.body })) : []));
    let done = 0;
    const el = () => withScreens(s.screens, React.createElement(s.OrderForm, { onDone: () => { done += 1; } }));
    const view = render(el());
    type(view.container, "orderNumber", "ORD-NEW");
    fireEvent.change(view.container.querySelector('select[name="status"]')!, { target: { value: "shipped" } });
    submit(view.container);
    await waitFor(() => expect(s.calls.filter((c) => c.method === "POST").length).toBe(1));
    expect(s.store.get(KEY_CREATE)).toContain("ORD-NEW");
    view.unmount();
    await tick(() => gate.resolve());
    expect(done).toBe(0);
    expect(s.store.get(KEY_CREATE)).toBeUndefined();
    const again = render(el());
    expect(valueOf(again.container, "orderNumber")).toBe("");
    expect(again.container.querySelector('[data-notice="draft"]')).toBeNull();
  });

  test("P. parent passes new props during a save: same-id defaultValues ignored, latest onDone called, captured fetcher/onSubmit used", async () => {
    const gate = deferred();
    const secondFetcherCalls: Call[] = [];
    const s = await setup((call) => {
      if (call.method === "PATCH" && call.path === "/api/orders/42") return gate.promise.then(() => ({ ...ORDER_ROW, ...call.body, updatedAt: "ord-v2" }));
      if (call.method === "PATCH" && call.path === "/api/customers/7") return { ...ACME, ...call.body, updatedAt: "cust-v2" };
      return [];
    });
    const secondScreens = runtimeWeb.defineScreens({
      fetcher: recordingFetcher(secondFetcherCalls, () => { throw new Error("second fetcher must not be called by an in-flight save"); }),
      baseUrl: "/api",
      form: { draft: runtimeWeb.sessionDraft({ storage: s.storage }) },
    });
    const done1: unknown[] = [];
    const done2: unknown[] = [];
    const el = (screens: unknown, row: Json, onDone: (r: unknown) => void) =>
      withScreens(screens, React.createElement(s.Headless, { defaultValues: row, joinedValues: { [JOINED_KEY]: ACME }, onDone }));

    const view = render(el(s.screens, ORDER_ROW, (r) => done1.push(r)));
    type(view.container, "notes", "typed-42");
    await tick(() => { s.api.current.joined[JOINED_KEY].setValue("email", "new@acme.test"); });
    await tick(() => { void s.api.current.handleSubmit(); });
    expect(patches(s.calls).length).toBe(1);

    // Parent re-renders during save with different defaultValues (same id=42), new screens/fetcher, and new onDone
    view.rerender(el(secondScreens, { ...ORDER_ROW, notes: "stale-prop", updatedAt: "ord-prop" }, (r) => done2.push(r)));
    await tick(() => gate.resolve());

    expect(patches(s.calls).map((c) => c.path)).toEqual(["/api/orders/42", "/api/customers/7"]);
    expect(secondFetcherCalls).toEqual([]);
    expect(done1).toEqual([]);
    expect(done2.length).toBe(1);
    expect(s.api.current.record.notes).toBe("typed-42");
    expect(s.api.current.record.updatedAt).toBe("ord-v2");
  });

  for (const [title, next] of [
    ["Q. record switched during validation", { defaultValues: ROW_43 }],
    ["R. record switched during validation while record 2 is still loading", { id: 43 }],
  ] as const) {
    test(`${title}: the pressed save goes to record 1 with record 1's lock`, async () => {
      const never = deferred();
      const s = await setup((call) => {
        if (call.method === "PATCH") return { ...ROW_42, ...call.body, updatedAt: "ord-v2" };
        return call.path === "/api/orders/43" ? never.promise : [];
      });
      const done: unknown[] = [];
      const el = (props: Json) => withScreens(s.screens, React.createElement(s.Headless, { ...props, onDone: (r: unknown) => done.push(r) }));
      const view = render(el({ defaultValues: ROW_42 }));
      type(view.container, "notes", "typed-42");
      void s.api.current.handleSubmit();
      view.rerender(el(next));
      await tick();

      expect(patches(s.calls).map((c) => [c.path, c.headers["If-Match"], c.body])).toEqual([["/api/orders/42", "ord-v1", { notes: "typed-42" }]]);
      expect(done).toEqual([]);
      expect(s.api.current.isSaving).toBe(false);
      expect(s.store.get(DRAFT_KEY)).toBeUndefined();
      expect(s.store.get(KEY_43)).toBeUndefined();
    });
  }

  test("S. unmount during validation: the save is sent once and onDone is not called", async () => {
    const s = await setup((call) => (call.method === "PATCH" ? { ...ROW_42, ...call.body, updatedAt: "ord-v2" } : []));
    let done = 0;
    const view = render(withScreens(s.screens, React.createElement(s.Headless, { defaultValues: ROW_42, onDone: () => { done += 1; } })));
    type(view.container, "notes", "typed-42");
    void s.api.current.handleSubmit();
    view.unmount();
    await tick();
    expect(patches(s.calls).map((c) => [c.path, c.headers["If-Match"], c.body])).toEqual([["/api/orders/42", "ord-v1", { notes: "typed-42" }]]);
    expect(done).toBe(0);
    expect(s.store.get(DRAFT_KEY)).toBeUndefined();
  });

  test("T. a second Save pressed during validation does nothing", async () => {
    const s = await setup((call) => (call.method === "PATCH" ? { ...ROW_42, ...call.body, updatedAt: "ord-v2" } : []));
    let done = 0;
    const view = render(withScreens(s.screens, React.createElement(s.Headless, { defaultValues: ROW_42, onDone: () => { done += 1; } })));
    type(view.container, "notes", "typed-42");
    await tick(() => { void s.api.current.handleSubmit(); void s.api.current.handleSubmit(); });
    expect(patches(s.calls).length).toBe(1);
    expect(done).toBe(1);
  });

  test("U. a save refused by validation releases the form for the next Save", async () => {
    const s = await setup((call) => (call.method === "PATCH" ? { ...ROW_42, ...call.body, updatedAt: "ord-v2" } : []));
    const view = render(withScreens(s.screens, React.createElement(s.OrderForm, { defaultValues: ROW_42 })));
    fireEvent.change(view.container.querySelector('select[name="status"]')!, { target: { value: "pending" } });
    await tick(() => submit(view.container));
    expect(patches(s.calls)).toEqual([]);
    expect(view.container.textContent).toContain("is required");

    type(view.container, "promoNote", "spring");
    await tick(() => submit(view.container));
    expect(patches(s.calls).map((c) => c.body)).toEqual([{ status: "pending", promoNote: "spring" }]);
  });

  test("V1. main validator throws: releases the form so reload and the next Save work", async () => {
    const s = await setup((call) => {
      if (call.method === "PATCH") return { ...ROW_42, ...call.body, updatedAt: "ord-v2" };
      if (call.path === "/api/orders/42") return { ...ROW_42, updatedAt: "ord-reloaded" };
      return [];
    });
    const view = render(withScreens(s.screens, React.createElement(s.Headless, { defaultValues: ROW_42 })));
    type(view.container, "notes", "typed-42");
    throwInValidator.main = true;
    let caught: unknown;
    await tick(() => { s.api.current.handleSubmit().catch((e: unknown) => { caught = e; }); });
    throwInValidator.main = false;
    expect(caught).toBeInstanceOf(Error);
    expect(s.api.current.isSubmitting).toBe(false);
    expect(s.api.current.isSaving).toBe(false);

    // Reload works in between, then the next Save sends its request with the reloaded lock.
    await tick(() => { void s.api.current.reload(); });
    expect(s.api.current.record.updatedAt).toBe("ord-reloaded");

    await tick(() => { void s.api.current.handleSubmit(); });
    expect(patches(s.calls).map((c) => [c.headers["If-Match"], c.body])).toEqual([["ord-reloaded", { notes: "typed-42" }]]);
    expect(s.api.current.isSubmitting).toBe(false);
  });

  test("V2. a words function throws on the saved record: isSaving clears and the next Save sends", async () => {
    const s = await setup((call) => (call.method === "PATCH" ? { ...ROW_42, ...call.body, updatedAt: "ord-v2" } : []));
    let bad = true;
    const words = { "Order.view.title": () => { if (bad) throw new Error("words threw"); return "Order"; } };
    const view = render(withScreens(s.screens, React.createElement(s.Headless, { defaultValues: ROW_42, words })));
    type(view.container, "notes", "typed-42");
    let caught: unknown;
    await tick(() => { s.api.current.handleSubmit().catch((e: unknown) => { caught = e; }); });
    bad = false;
    expect(caught).toBeInstanceOf(Error);
    expect(s.api.current.isSaving).toBe(false);

    type(view.container, "notes", "again");
    await tick(() => { void s.api.current.handleSubmit(); });
    expect(patches(s.calls).length).toBe(2);
  });

  test("V3. a words function throws while a refusal is reported: the form stays usable and keeps the edits", async () => {
    const s = await setup((call) => {
      if (call.method === "PATCH") throw { status: 409, body: { error: "stale_write" } };
      return [];
    });
    const words = { "Order.update.stale_write": () => { throw new Error("words threw"); } };
    const view = render(withScreens(s.screens, React.createElement(s.Headless, { defaultValues: ROW_42, words })));
    type(view.container, "notes", "typed-42");
    let caught: unknown;
    await tick(() => { s.api.current.handleSubmit().catch((e: unknown) => { caught = e; }); });
    expect(caught).toBeInstanceOf(Error);
    expect(s.api.current.isSaving).toBe(false);
    expect(valueOf(view.container, "notes")).toBe("typed-42");
    expect(s.store.get(DRAFT_KEY)).toContain("typed-42");

    await tick(() => { s.api.current.handleSubmit().catch(() => undefined); });
    expect(patches(s.calls).length).toBe(2);
  });

  test("V4. a words function throws while a joined refusal is reported: the form stays usable and keeps the edits", async () => {
    const s = await setup((call) => {
      if (call.method === "PATCH") throw { status: 409, body: { error: "stale_write" } };
      return [];
    });
    const words = { "Customer.update.stale_write": () => { throw new Error("words threw"); } };
    render(withScreens(s.screens, React.createElement(s.Headless, { defaultValues: ORDER_ROW, joinedValues: { [JOINED_KEY]: ACME }, words })));
    await tick(() => { s.api.current.joined[JOINED_KEY].setValue("email", "new@acme.test"); });
    let caught: unknown;
    await tick(() => { s.api.current.handleSubmit().catch((e: unknown) => { caught = e; }); });
    expect(caught).toBeInstanceOf(Error);
    expect(s.api.current.isSaving).toBe(false);
    expect(s.api.current.joined[JOINED_KEY].values.email).toBe("new@acme.test");

    await tick(() => { s.api.current.handleSubmit().catch(() => undefined); });
    expect(patches(s.calls).length).toBe(2);
  });

  test("V5. create form: a field typed back to its default during a save leaves the reopened form clean", async () => {
    const gate = deferred();
    const s = await setup((call) => (call.method === "POST" ? gate.promise.then(() => ({ id: 100, ...call.body })) : []));
    const view = render(withScreens(s.screens, React.createElement(s.Headless, { initialValues: { orderNumber: "ORD-DEF", status: "shipped", notes: "preset" } })));
    type(view.container, "notes", "typed");
    void s.api.current.handleSubmit();
    await waitFor(() => expect(s.calls.filter((c) => c.method === "POST").length).toBe(1));
    type(view.container, "notes", "preset");
    gate.resolve();
    await waitFor(() => expect(s.api.current.isSaving).toBe(false));

    expect(valueOf(view.container, "notes")).toBe("preset");
    expect(s.store.get(KEY_CREATE)).toBeUndefined();
    await tick(() => { void s.api.current.handleSubmit(); });
    expect(s.calls.filter((c) => c.method === "POST").length).toBe(1);
  });

  test("W1. built-in fetcher answer that omits a null entity member clears it to null on the main record", async () => {
    const start = { ...ROW_42, promoNote: "old-promo" };
    const s = await setup((call) => (call.method === "PATCH" ? { id: 42, orderNumber: "ORD-042", status: "shipped", ...call.body, updatedAt: "ord-v2" } : []));
    const view = render(withScreens(s.screens, React.createElement(s.Headless, { defaultValues: start })));
    type(view.container, "notes", "typed-42");
    await tick(() => { void s.api.current.handleSubmit(); });
    expect(s.api.current.record.promoNote).toBe(null);
    expect(s.api.current.record.customerId).toBe(null);
  });

  test("W1b. built-in fetcher answer preserves non-entity keys in defaultValues while clearing omitted entity fields", async () => {
    const start = { ...ROW_42, promoNote: "old-promo", clientTag: "keep-me" };
    const s = await setup((call) => (call.method === "PATCH" ? { id: 42, orderNumber: "ORD-042", status: "shipped", ...call.body, updatedAt: "ord-v2" } : []));
    const view = render(withScreens(s.screens, React.createElement(s.Headless, { defaultValues: start })));
    type(view.container, "notes", "typed-42");
    await tick(() => { void s.api.current.handleSubmit(); });
    expect(s.api.current.record.promoNote).toBe(null);
    expect(s.api.current.record.clientTag).toBe("keep-me");
  });

  test("W2. built-in fetcher answer that omits a null member clears it to null on the joined record", async () => {
    const s = await setup((call) => (call.method === "PATCH" ? { id: 7, name: "Acme Corp", updatedAt: "cust-v2" } : []));
    render(withScreens(s.screens, React.createElement(s.Headless, { defaultValues: ORDER_ROW, joinedValues: { [JOINED_KEY]: ACME } })));
    await tick(() => { s.api.current.joined[JOINED_KEY].setValue("name", "Acme 2"); });
    await tick(() => { void s.api.current.handleSubmit(); });
    expect(s.api.current.joined[JOINED_KEY].record.name).toBe("Acme Corp");
    expect(s.api.current.joined[JOINED_KEY].record.email).toBe(null);
  });

  test("W3. custom onSubmit answering { updatedAt } merges and keeps the other members", async () => {
    const s = await setup((call) => (call.method === "PATCH" ? { ...ROW_42, ...call.body, updatedAt: "ord-v2" } : []));
    const view = render(withScreens(s.screens, React.createElement(s.Headless, { defaultValues: ROW_42, onSubmit: async () => ({ updatedAt: "ord-v2" }) })));
    type(view.container, "notes", "typed-42");
    await tick(() => { void s.api.current.handleSubmit(); });
    expect(s.api.current.record).toEqual({ ...ROW_42, notes: "typed-42", updatedAt: "ord-v2" });
  });

  test("X1. headless: a field typed back to its old value during a held save stays, is dirty, and sends with the new lock", async () => {
    const gate = deferred();
    const s = await setup((call) => (call.method === "PATCH" ? gate.promise.then(() => ({ ...ROW_42, ...call.body, updatedAt: "ord-v2" })) : []));
    const view = render(withScreens(s.screens, React.createElement(s.Headless, { defaultValues: ROW_42 })));
    type(view.container, "notes", "typed-42");
    await tick(() => { void s.api.current.handleSubmit(); });
    type(view.container, "notes", "v1");
    await tick(() => gate.resolve());
    expect(valueOf(view.container, "notes")).toBe("v1");
    expect(s.api.current.isDirty).toBe(true);
    await tick(() => { void s.api.current.handleSubmit(); });
    const last = patches(s.calls).at(-1)!;
    expect([last.headers["If-Match"], last.body]).toEqual(["ord-v2", { notes: "v1" }]);
  });

  test("X2. headless: a joined field typed back to its old value during a held save stays and is dirty", async () => {
    const gate = deferred();
    const s = await setup((call) => (call.method === "PATCH" ? gate.promise.then(() => ({ ...ACME, ...call.body, updatedAt: "cust-v2" })) : []));
    render(withScreens(s.screens, React.createElement(s.Headless, { defaultValues: ORDER_ROW, joinedValues: { [JOINED_KEY]: ACME } })));
    await tick(() => { s.api.current.joined[JOINED_KEY].setValue("email", "new@acme.test"); });
    await tick(() => { void s.api.current.handleSubmit(); });
    await tick(() => { s.api.current.joined[JOINED_KEY].setValue("email", "a@acme.test"); });
    await tick(() => gate.resolve());
    expect(s.api.current.joined[JOINED_KEY].values.email).toBe("a@acme.test");
    expect(s.api.current.joined[JOINED_KEY].dirty).toBe(true);
  });
});
