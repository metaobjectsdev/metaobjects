// The browser door of fixtures/json-name-conformance/doors: the generated React screens and hooks,
// and the ones drawn from metadata, against a server that speaks only the JSON names (ADR-0079).
// `meta.json` alone gives the plain screens; with `screens-groups.json` the same objects have
// declared view groups, and so the forms, lists and pages that read and save by themselves.

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { defineConfig, runGen, type Generator } from "@metaobjectsdev/codegen-ts";
import { entityFile, outputParser, promptRender } from "@metaobjectsdev/codegen-ts/generators";
import { proveCase } from "@metaobjectsdev/conformance/proof";
import { canonicalSerializeEffective, InMemoryStringSource, MetaDataLoader, type MetaRoot } from "@metaobjectsdev/metadata";
import { screensPages, screensRoutes, tanstackGrid, tanstackGridHook, tanstackQuery } from "../src/index.js";
import {
  act, cleanup, compile, fireEvent, formFile, keptDir, makeModuleEvaluator, QueryClient, QueryClientProvider, React,
  reactRuntime, recordFile, render, runtimeWeb, tanstackRuntime, waitFor,
} from "./support/generated-app.js";

setDefaultTimeout(60_000);

type Row = Record<string, unknown>;
interface ScreenCase {
  readonly name: string;
  readonly fill?: Row;
  readonly sent?: Row;
  readonly field?: string;
  readonly sentKey?: string;
  readonly reply?: Row & readonly Row[];
  readonly row?: Row;
  readonly shows?: Readonly<Record<string, string>>;
  readonly issues?: readonly Row[];
  readonly fields?: Readonly<Record<string, string>>;
  readonly columns?: Readonly<Record<string, readonly string[]>>;
  readonly rows?: readonly Readonly<Record<string, string>>[];
  readonly sort?: { readonly field: string; readonly order: string };
  readonly filter?: Row;
  readonly query?: string;
  readonly header?: readonly string[];
}

const DOORS = resolve(import.meta.dir, "../../../../../fixtures/json-name-conformance/doors");
const read = (name: string): string => readFileSync(join(DOORS, name), "utf8");
const { cases } = JSON.parse(read("screens.json")) as { cases: readonly ScreenCase[] };
const caseOf = (name: string): Required<ScreenCase> => {
  const found = cases.find((c) => c.name === name);
  if (found === undefined) throw new Error(`screens.json has no case ${name}`);
  return found as Required<ScreenCase>;
};
const prove = (name: string): void => proveCase(`json-name-conformance/doors/screens#${name}`);

const PLAIN_MODEL = ["meta.json"];
const GROUPED_MODEL = [...PLAIN_MODEL, "screens-groups.json"];
const withoutJsonNames = (json: string): string =>
  JSON.stringify(JSON.parse(json), (key, value: unknown) => (key === "@jsonName" ? undefined : value));

async function load(files: readonly string[], edit: (json: string) => string): Promise<MetaRoot> {
  const { root, errors } = await new MetaDataLoader().load(files.map((id) => new InMemoryStringSource(edit(read(id)), { id })));
  expect(errors).toEqual([]);
  return root;
}

interface App {
  readonly dir: string;
  readonly root: MetaRoot;
  readonly module: (name: string) => any;
}

async function generate(files: readonly string[], edit: (json: string) => string = (json) => json): Promise<App> {
  const dir = keptDir("json-name-screens-");
  const root = await load(files, edit);
  const generators: Generator[] = [
    entityFile(), promptRender(), outputParser(), formFile(), recordFile(),
    tanstackQuery(), tanstackGrid(), tanstackGridHook(), screensPages(), screensRoutes(),
  ];
  await runGen({
    config: defineConfig({ outDir: dir, extStyle: "none", dbImport: "../db", dialect: "postgres", outputLayout: "flat", generators }),
    metadata: root,
    projectRoot: dir,
  });
  return { dir, root, module: makeModuleEvaluator(dir) };
}

let plain: App;
let grouped: App;
beforeAll(async () => {
  plain = await generate(PLAIN_MODEL);
  grouped = await generate(GROUPED_MODEL);
});
afterAll(() => {
  for (const app of [plain, grouped]) rmSync(app.dir, { recursive: true, force: true });
});
afterEach(() => { cleanup(); });

interface Call { readonly method: string; readonly path: string; readonly body?: Row }

/** A server that knows the JSON names only, and what it was asked. */
function server(answer: (call: Call) => unknown) {
  const calls: Call[] = [];
  const fetcher = async <T,>(path: string, init?: RequestInit): Promise<T> => {
    const call: Call = {
      method: init?.method ?? "GET",
      path: decodeURIComponent(path),
      ...(init?.body == null ? {} : { body: JSON.parse(String(init.body)) as Row }),
    };
    calls.push(call);
    const reply = answer(call);
    if (reply instanceof Refused) throw reply;
    return structuredClone(reply) as T;
  };
  return { calls, fetcher };
}

class Refused {
  constructor(readonly status: number, readonly body: unknown) {}
}

/** `child` inside everything a generated screen may read its fetcher from. */
function show(fetcher: unknown, child: unknown) {
  const screens = runtimeWeb.defineScreens({ fetcher });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    React.createElement(QueryClientProvider, { client },
      React.createElement(tanstackRuntime.EntityFetcherProvider, { fetcher },
        React.createElement(reactRuntime.ScreensProvider, { screens }, child))),
  );
}

const input = (container: any, field: string): any => {
  const found = container.querySelector(`[name="${field}"]`);
  if (found === null) throw new Error(`the form has no input ${field}`);
  return found;
};
const fill = (container: any, values: Row): void => {
  for (const [field, value] of Object.entries(values)) {
    fireEvent.input(input(container, field), { target: { value: String(value) } });
  }
};
const submit = (container: any): void => { fireEvent.click(container.querySelector("button[type=submit]")); };
const cellsOf = (container: any): string[][] =>
  [...container.querySelectorAll("tbody tr")].map((tr: any) => [...tr.querySelectorAll("td")].map((td: any) => td.textContent.trim()));
const headingsOf = (container: any): string[] =>
  [...container.querySelectorAll("thead tr:first-child th")].map((th: any) => th.textContent.replace(/[^\w ]/g, "").trim());

/** The values under the heading of each named field. */
async function expectColumns(container: any, headings: Readonly<Record<string, string>>, columns: Readonly<Record<string, readonly string[]>>) {
  const count = Object.values(columns)[0]!.length;
  await waitFor(() => expect(container.querySelectorAll("tbody tr").length).toBe(count));
  const at = headingsOf(container);
  const cells = cellsOf(container);
  for (const [field, values] of Object.entries(columns)) {
    const index = at.indexOf(headings[field]!);
    expect([field, index >= 0]).toEqual([field, true]);
    expect([field, cells.map((row) => row[index])]).toEqual([field, [...values]]);
  }
}

const ITEM_HEADINGS = { a: "A", b: "B", num: "Num", txt: "Txt", contentType: "Content Type" };

/** The value beside the label of each named field. */
function expectFacts(container: any, shows: Readonly<Record<string, string>>): void {
  const facts = new Map([...container.querySelectorAll("dt")].map((dt: any) => [dt.textContent.trim(), dt.nextElementSibling?.textContent.trim()]));
  for (const [field, value] of Object.entries(shows)) expect([field, facts.get((ITEM_HEADINGS as Row)[field])]).toEqual([field, value]);
}

/** The plain form and the generated hook that sends what it answers. */
function PlainItemForm({ app, id }: { app: App; id?: number }) {
  const { useCreateItem, useUpdateItem, useItem } = app.module("Item.hooks");
  const { ItemForm } = app.module("Item.form");
  const create = useCreateItem();
  const update = useUpdateItem();
  const item = useItem(id, { enabled: id !== undefined });
  if (id !== undefined && item.data === undefined) return null;
  const onSubmit = (values: Row): void => {
    if (id === undefined) create.mutate(values);
    else update.mutate({ id, patch: values });
  };
  return React.createElement(ItemForm, { onSubmit, ...(id === undefined ? {} : { defaultValues: item.data }) });
}

/**
 * Both create forms. The plain one draws the nested value objects as well, whose `plain` a person
 * must fill, and so sends them beside what the case names.
 */
const createForms = () => [
  {
    kind: "plain",
    form: () => React.createElement(PlainItemForm, { app: plain }),
    nested: { "one.plain": "pl" },
    nestedSent: { many: { q: "", p: "", "plain-x": "pl" }, one: [] },
  },
  { kind: "grouped", nested: {}, nestedSent: {}, form: () => React.createElement(grouped.module("Item.form").ItemForm, {}) },
];
const editForms = () => [
  { kind: "plain", form: () => React.createElement(PlainItemForm, { app: plain, id: 1 }) },
  { kind: "grouped", form: () => React.createElement(grouped.module("Item.form").ItemForm, { mode: "update", id: 1 }) },
];

describe("the generated screens speak model names, and the server JSON names", () => {
  test("the generated files compile as well as those of the same model without a JSON name", async () => {
    const problems = ({ dir }: App): string[] => {
      const files = (readdirSync(dir) as string[]).filter((f) => /\.tsx?$/.test(f));
      expect(files.length).toBeGreaterThan(40);
      return compile(dir, files).map((p) => p.replace(/:\d+ /, " ")).sort();
    };
    for (const [app, files] of [[plain, PLAIN_MODEL], [grouped, GROUPED_MODEL]] as const) {
      const same = await generate(files, withoutJsonNames);
      try {
        expect(problems(app)).toEqual(problems(same));
      } finally {
        rmSync(same.dir, { recursive: true, force: true });
      }
    }
  });

  test("a filled form sends the JSON names, a dotted one as one key", async () => {
    const { fill: values, sent } = caseOf("screen-form-submits");
    const dotted = caseOf("screen-form-dotted-json-name");
    for (const { kind, form, nested, nestedSent } of createForms()) {
      const { calls, fetcher } = server(() => ({ item_id: 7 }));
      const { container } = show(fetcher, form());
      fill(container, { ...values, ...nested });
      submit(container);
      await waitFor(() => expect(calls.filter((c) => c.method === "POST")).toHaveLength(1));
      const post = calls.find((c) => c.method === "POST")!;
      expect([kind, post.path, post.body]).toEqual([kind, "/items", { ...sent, ...nestedSent }]);
      expect(post.body![dotted.sentKey]).toBe(String(values[dotted.field]));
      cleanup();
    }
    prove("screen-form-submits");
    prove("screen-form-dotted-json-name");
  });

  test("an edit form opens with the values of the record, each under its own field", async () => {
    const { reply, shows } = caseOf("screen-form-starting-values");
    for (const { kind, form } of editForms()) {
      const { fetcher } = server(() => reply);
      const { container } = show(fetcher, form());
      await waitFor(() => expect(container.querySelector('[name="a"]')?.value).toBe(shows["a"]!));
      for (const [field, value] of Object.entries(shows)) expect([kind, field, input(container, field).value]).toEqual([kind, field, value]);
      cleanup();
    }
    prove("screen-form-starting-values");
  });

  test("a refusal of the server names the field, and stands on its input", async () => {
    const { fill: values } = caseOf("screen-form-submits");
    const { issues, fields } = caseOf("screen-form-server-error");
    const refusing = () => server((call) =>
      call.method === "POST" ? new Refused(400, { error: "validation", issues }) : []);

    const form = show(refusing().fetcher, React.createElement(grouped.module("Item.form").ItemForm, {}));
    fill(form.container, values);
    submit(form.container);
    for (const [field, message] of Object.entries(fields)) {
      await waitFor(() => expect(form.container.querySelector(`[data-entry="${field}"] [role="alert"]`)?.textContent).toBe(message));
    }
    cleanup();

    let failure: any;
    const Sender = () => {
      const create = plain.module("Item.hooks").useCreateItem();
      failure = create.error;
      return React.createElement("button", { onClick: () => create.mutate(values) }, "send");
    };
    const { container } = show(refusing().fetcher, React.createElement(Sender));
    fireEvent.click(container.querySelector("button"));
    await waitFor(() => expect(failure).toBeTruthy());
    expect(failure.body.issues.map((i: any) => [i.path.join("."), i.message])).toEqual(Object.entries(fields));
    prove("screen-form-server-error");
  });

  test("after a conflict the form reads the row again, each value under its own input", async () => {
    const before = caseOf("screen-form-starting-values");
    const after = caseOf("screen-form-conflict-reload");
    let row = before.reply as Row;
    const { calls, fetcher } = server((call) => {
      if (call.method === "GET") return row;
      row = after.reply;
      return new Refused(409, { error: "stale_write" });
    });
    const { container } = show(fetcher, React.createElement(grouped.module("Item.form").ItemForm, { mode: "update", id: 1 }));
    await waitFor(() => expect(input(container, "b").value).toBe(before.shows["b"]!));
    fill(container, { num: 11 });
    submit(container);
    await waitFor(() => expect(container.textContent).toContain("Reload latest"));
    expect(calls.find((c) => c.method === "PATCH")!.body).toEqual({ txt: 11 });
    fireEvent.click([...container.querySelectorAll("button")].find((b: any) => b.textContent === "Reload latest"));
    await waitFor(() => expect(input(container, "b").value).toBe(after.shows["b"]!));
    expect(input(container, "a").value).toBe(after.shows["a"]!);
    prove("screen-form-conflict-reload");
  });

  const PlainItemList = ({ options }: { options: Row | undefined }) => {
    const grid = plain.module("Item.grid").useItemDefaultGrid(options);
    return React.createElement(tanstackRuntime.EntityGrid, { ...grid, columns: plain.module("Item.columns").itemDefaultColumns });
  };
  /** The two lists of Item: a grid the page lays out itself, and the whole one of a view group. */
  const itemLists = (options?: Row) => [
    React.createElement(PlainItemList, { options }),
    React.createElement(grouped.module("Item.columns").ItemList, options ?? {}),
  ];

  test("a list shows each value under the heading of its own field", async () => {
    const { reply, columns } = caseOf("screen-list-columns");
    for (const list of itemLists()) {
      const { calls, fetcher } = server(() => ({ rows: reply, total: reply.length }));
      const { container } = show(fetcher, list);
      await expectColumns(container, ITEM_HEADINGS, columns);
      expect(calls[0]!.path).toStartWith("/items?");
      cleanup();
    }
    prove("screen-list-columns");
  });

  test("a list of the whole table reads each row by its own subtype", async () => {
    const { reply, rows } = caseOf("screen-list-subtype-columns");
    const { fetcher } = server(() => ({ rows: reply, total: reply.length }));
    let read: readonly Row[] = [];
    const Reader = () => {
      read = grouped.module("Asset.grid").useAssetDefaultGrid().data;
      return null;
    };
    show(fetcher, React.createElement(Reader));
    await waitFor(() => expect(read.length).toBe(rows.length));
    for (const [i, row] of rows.entries()) {
      for (const [field, value] of Object.entries(row)) expect([field, String(read[i]![field])]).toEqual([field, value]);
    }
    cleanup();
    const { container } = show(fetcher, React.createElement(grouped.module("Asset.columns").AssetList, {}));
    await waitFor(() => expect(cellsOf(container)).toHaveLength(rows.length));
    const at = headingsOf(container).indexOf("Tag");
    expect(cellsOf(container).map((row) => row[at])).toEqual(["t1", "t2", "t3"]);
    prove("screen-list-subtype-columns");
  });

  /** The words of a list request that are no page and no count. */
  const wordsOf = (path: string): string =>
    path.slice(path.indexOf("?") + 1).split("&").filter((w) => !/^(limit|offset|withCount|format)=/.test(w)).sort().join("&");
  const heading = (container: any, label: string): any =>
    [...container.querySelectorAll("thead th button, thead th")].find((el: any) => el.textContent.replace(/[^\w ]/g, "").trim() === label);

  test("a list asks for a field by its JSON name", async () => {
    const { reply } = caseOf("screen-list-columns");
    const { sort, filter, query } = caseOf("screen-list-words");
    for (const list of itemLists({ filter })) {
      const { calls, fetcher } = server(() => ({ rows: reply, total: reply.length }));
      const { container } = show(fetcher, list);
      await waitFor(() => expect(cellsOf(container)).toHaveLength(reply.length));
      const asked = (): string => wordsOf(calls.at(-1)!.path);
      for (let i = 0; i < 3 && asked() !== query; i++) {
        const before = calls.length;
        fireEvent.click(heading(container, (ITEM_HEADINGS as Row)[sort.field] as string));
        await waitFor(() => expect(calls.length).toBeGreaterThan(before));
      }
      expect(asked()).toBe(query);
      cleanup();
    }
    prove("screen-list-words");
  });

  describe("the CSV button", () => {
    let saved: Promise<string>[] = [];
    const urls = { create: URL.createObjectURL, revoke: URL.revokeObjectURL };
    beforeEach(() => {
      saved = [];
      URL.createObjectURL = (blob) => { saved.push((blob as Blob).text()); return "blob:saved"; };
      URL.revokeObjectURL = () => {};
      (globalThis as any).document.onclick = (e: any) => { if (e.target.tagName === "A") e.preventDefault(); };
    });
    afterEach(() => {
      URL.createObjectURL = urls.create;
      URL.revokeObjectURL = urls.revoke;
      (globalThis as any).document.onclick = null;
    });

    test("saves the file as the server wrote it, asked for with the JSON names", async () => {
      const { reply } = caseOf("screen-list-columns");
      const { filter } = caseOf("screen-list-words");
      const { header } = caseOf("screen-list-csv");
      const file = `${header.join(",")}\r\none,first label,10,ten,text/plain\r\n`;
      const { calls, fetcher } = server((call) =>
        call.path.includes("format=csv") ? file : { rows: reply, total: reply.length });
      const { container } = show(fetcher, React.createElement(grouped.module("Item.columns").ItemList, { filter, exports: ["csv"] }));
      await waitFor(() => expect(cellsOf(container)).toHaveLength(reply.length));
      fireEvent.click([...container.querySelectorAll("button")].find((b: any) => b.textContent === "Download CSV"));
      await waitFor(() => expect(saved).toHaveLength(1));
      expect((await saved[0]!).split("\r\n")[0]!.split(",")).toEqual([...header]);
      expect(wordsOf(calls.find((c) => c.path.includes("format=csv"))!.path)).toContain("filter[txt][eq]=5");
      prove("screen-list-csv");
    });
  });

  test("a record shows each value beside the label of its own field", async () => {
    const { reply, shows } = caseOf("screen-record");
    const { fetcher } = server(() => reply);
    const PlainRecord = () => {
      const { data } = plain.module("Item.hooks").useItem(1);
      return data === undefined ? null : React.createElement(plain.module("Item.record").ItemRecord, { record: data });
    };
    for (const record of [
      React.createElement(PlainRecord),
      React.createElement(grouped.module("Item.pages").ItemRecordPage, { recordKey: 1 }),
    ]) {
      const { container } = show(fetcher, record);
      await waitFor(() => expect(container.querySelector("dt")).not.toBeNull());
      expectFacts(container, shows);
      cleanup();
    }
    prove("screen-record");
  });

  test("the rows a hook answers have the model names of their type", async () => {
    const { reply, row } = caseOf("screen-hooks-row-type");
    for (const app of [plain, grouped]) {
      let one: unknown;
      let many: unknown;
      const Reader = () => {
        const { useItem, useItems } = app.module("Item.hooks");
        one = useItem(1).data;
        many = useItems().data;
        return null;
      };
      const { fetcher } = server((call) => (call.path === "/items/1" ? reply : [reply]));
      show(fetcher, React.createElement(Reader));
      await waitFor(() => expect([one, many]).toEqual([row, [row]]));
      cleanup();
    }
    prove("screen-hooks-row-type");
  });

  test("the screens drawn from metadata send and show the same", async () => {
    const { MetaForm, MetaModelProvider, MetaRecord } = reactRuntime;
    const model = runtimeWeb.loadMetaModel(JSON.parse(canonicalSerializeEffective(grouped.root)));
    const drawn = (fetcher: unknown, child: unknown) => show(fetcher, React.createElement(MetaModelProvider, { model }, child));
    const created = caseOf("screen-form-submits");
    const listed = caseOf("screen-list-columns");
    const record = caseOf("screen-record");

    const form = server(() => ({ item_id: 7 }));
    const { container } = drawn(form.fetcher, React.createElement(MetaForm, { entity: "Item" }));
    fill(container, created.fill);
    submit(container);
    await waitFor(() => expect(form.calls.filter((c) => c.method === "POST")).toHaveLength(1));
    expect(form.calls.find((c) => c.method === "POST")!.body).toEqual(created.sent);
    cleanup();

    const list = server(() => ({ rows: listed.reply, total: listed.reply.length }));
    await expectColumns(
      drawn(list.fetcher, React.createElement((tanstackRuntime as any).MetaList, { entity: "Item" })).container,
      ITEM_HEADINGS, listed.columns);
    cleanup();

    const one = server(() => record.reply);
    const shown = drawn(one.fetcher, React.createElement(MetaRecord, { entity: "Item", id: 1 }));
    await waitFor(() => expect(shown.container.querySelector("dt")).not.toBeNull());
    expectFacts(shown.container, record.shows);
    prove("screen-form-from-metadata");
  });
});
