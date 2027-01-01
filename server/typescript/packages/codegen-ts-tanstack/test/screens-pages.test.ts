// The generated pages, end to end: a run writes them, they compile strictly, and they work
// against a fake server with nothing but a fetch call and an address from the application.

import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { defineConfig, runGen, type Generator } from "@metaobjectsdev/codegen-ts";
import { entityFile } from "@metaobjectsdev/codegen-ts/generators";
import { InMemoryStringSource, MetaDataLoader } from "@metaobjectsdev/metadata";
import { screensPages, tanstackGrid, tanstackGridHook, tanstackQuery } from "../src/index.js";
import {
  cleanup, compile, fireEvent, formFile, makeModuleEvaluator, QueryClient, QueryClientProvider, React,
  reactRuntime, recordFile, render, runtimeWeb, scratchDir, waitFor,
} from "./support/generated-app.js";
import { proveCase } from "@metaobjectsdev/conformance/proof";

setDefaultTimeout(60_000);
afterEach(() => { cleanup(); });

const id = { "field.long": { name: "id" } };
const pk = { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } };
const group = (name: string, views: string[]) => ({ "group.views": { name, "@views": views } });
const entity = (name: string, table: string, children: readonly unknown[]) =>
  ({ "object.entity": { name, children: [{ "source.rdb": { "@table": table } }, id, ...children, pk] } });

const COURSE = [
  { "field.string": { name: "title", "@required": true } },
  { "field.enum": { name: "status", "@values": ["draft", "published"], "@filterable": true } },
  { "relationship.composition": { name: "lessons", "@objectRef": "Lesson", "@cardinality": "many" } },
  { "relationship.association": { name: "tags", "@objectRef": "Tag", "@cardinality": "many", "@through": "CourseTag" } },
  group("choice", ["title"]),
  group("list", ["title", "status"]),
  group("view", ["title", "status", "lessons", "tags"]),
];
const REST = [
  entity("Lesson", "lessons", [
    { "field.long": { name: "courseId", "@required": true, "@filterable": true } },
    { "field.string": { name: "name", "@required": true } },
    { "identity.reference": { name: "refCourse", "@fields": ["courseId"], "@references": "Course" } },
    group("list", ["courseId", "name"]),
  ]),
  entity("Tag", "tags", [{ "field.string": { name: "label", "@required": true } }, group("list", ["label"])]),
  entity("CourseTag", "course_tags", [
    { "field.long": { name: "courseId", "@required": true } },
    { "field.long": { name: "tagId", "@required": true } },
    { "identity.reference": { name: "refCourse", "@fields": ["courseId"], "@references": "Course" } },
    { "identity.reference": { name: "refTag", "@fields": ["tagId"], "@references": "Tag" } },
  ]),
];
const MODEL = [entity("Course", "courses", COURSE), ...REST];

async function generate(
  generators: Generator[],
  model: readonly unknown[] = MODEL,
  layout: "flat" | "package" = "flat",
): Promise<string> {
  const outDir = scratchDir("pages-");
  const { root, errors } = await new MetaDataLoader().load([
    new InMemoryStringSource(JSON.stringify({ "metadata.root": { package: "learn", children: model } }), { id: "learn.json" }),
  ]);
  expect(errors).toEqual([]);
  await runGen({
    config: defineConfig({ outDir, extStyle: "none", dbImport: "../db", dialect: "postgres", outputLayout: layout, generators }),
    metadata: root,
  });
  return outDir;
}

const base = (): Generator[] => [entityFile(), recordFile(), tanstackQuery(), tanstackGrid(), tanstackGridHook()];
const filesOf = (dir: string): string[] =>
  (readdirSync(dir, { recursive: true }) as string[]).filter((f) => /\.tsx?$/.test(f)).sort();

const courses = Array.from({ length: 3 }, (_, i) => ({ id: i + 1, title: `Course ${i + 1}`, status: "draft" }));

/** The generated application at `at`, with a server that holds `courses`. */
function start(outDir: string, at: string, props: object = {}, record: "page" | "panel" = "page") {
  const load = makeModuleEvaluator(outDir);
  const { AppPages } = load("screens.pages") as { AppPages: any };
  const { openScreens } = load("screens.table") as { openScreens: any };
  const requests: string[] = [];
  const fetcher = async <T,>(path: string): Promise<T> => {
    const url = decodeURIComponent(path);
    requests.push(url);
    const one = /^\/courses\/(\d+)$/.exec(url);
    if (one !== null) return courses[Number(one[1]) - 1] as T;
    if (/^\/courses\/\d+\/tags/.test(url)) return [{ id: 7, label: "Basics" }] as T;
    if (url.startsWith("/courses")) return { rows: courses, total: 65 } as T;
    if (url.startsWith("/lessons")) return { rows: [{ id: 9, courseId: 2, name: "Loops" }], total: 12 } as T;
    throw new Error(`Unexpected request: ${url}`);
  };
  const address = runtimeWeb.memoryAddress(at);
  const screens = runtimeWeb.defineScreens({ fetcher, open: openScreens({ address, record }) });
  const view = render(
    React.createElement(QueryClientProvider, { client: new QueryClient({ defaultOptions: { queries: { retry: false } } }) },
      React.createElement(reactRuntime.ScreensProvider, { screens }, React.createElement(AppPages, props))),
  );
  return { ...view, address, requests, text: () => view.container.ownerDocument.body.textContent as string };
}

describe("screensPages()", () => {
  test("a run without it writes what it wrote before; with it, only new files", async () => {
    const before = await generate(base());
    const after = await generate([...base(), screensPages()]);
    const old = filesOf(before);
    for (const f of old) expect(readFileSync(join(after, f), "utf8")).toBe(readFileSync(join(before, f), "utf8"));
    expect(filesOf(after).filter((f) => !old.includes(f))).toEqual([
      "Course.pages.tsx", "CourseTag.pages.tsx", "Lesson.pages.tsx", "Tag.pages.tsx", "screens.pages.tsx", "screens.table.ts",
    ]);
  });

  test("everything compiles strictly, flat and by package", async () => {
    for (const layout of ["flat", "package"] as const) {
      const dir = await generate([...base(), screensPages()], MODEL, layout);
      expect(compile(dir, filesOf(dir))).toEqual([]);
    }
    proveCase("own/screens-pages");
  });

  test("the slots are typed: a wrong tab column or an unknown list is refused", async () => {
    const dir = await generate([...base(), screensPages()]);
    writeFileSync(join(dir, "use.tsx"), [
      'import { CourseListPage, CourseRecordPage } from "./Course.pages";',
      "export const good = <CourseListPage list={{ pageSize: 10 }} record={{ facts: ['status'], lists: { lessons: { pageSize: 5 } } }} />;",
      "export const own = <CourseRecordPage recordKey={1} actions={(c) => <b>{c.title}</b>} />;",
      "// @ts-expect-error there is no such related list",
      "export const bad = <CourseRecordPage recordKey={1} lists={{ nothing: {} }} />;",
      "// @ts-expect-error the record has no such field",
      "export const wrong = <CourseRecordPage recordKey={1} actions={(c) => <b>{c.nothing}</b>} />;",
    ].join("\n"));
    expect(compile(dir, ["use.tsx"])).toEqual([]);
  });

  test("the list page opens a row beside the list, and the record's own page has its related lists as tabs", async () => {
    const dir = await generate([...base(), screensPages()]);
    const app = start(dir, "/courses");
    await waitFor(() => expect(app.text().includes("Course 2")).toBe(true));
    fireEvent.click(app.getByText("Course 2"));
    await waitFor(() => expect(app.getByRole("dialog").textContent.includes("Loops")).toBe(true));
    expect(app.address.current()).toBe("/courses?open=2");
    expect(app.requests.filter((r: string) => r.startsWith("/courses?"))).toHaveLength(1);

    app.unmount();
    const page = start(dir, "/courses/2");
    await waitFor(() => expect(page.queryAllByRole("tab").map((t: { textContent: string }) => t.textContent)).toEqual(["Lessons 12", "Tags"]));
    expect(page.getByRole("heading", { level: 1 }).textContent).toBe("Course 2");
    const lessons = page.requests.find((r: string) => r.startsWith("/lessons"))!;
    expect(lessons).toContain("filter[courseId]=2");
    // The parent is on the page already; its column is not repeated.
    expect(page.queryAllByRole("columnheader").map((h: { textContent: string }) => h.textContent.trim())).toEqual(["Name"]);
    fireEvent.click(page.getByRole("tab", { name: /Tags/ }));
    await waitFor(() => expect(page.text().includes("Basics")).toBe(true));
    expect(page.address.current()).toBe("/courses/2?tab=tags");
  });

  test("nothing links to a page the application has not, and the address's conditions reach the list", async () => {
    const dir = await generate([...base(), screensPages()]);
    expect(readFileSync(join(dir, "screens.table.ts"), "utf8")).toContain("    onlyPlaces: true,\n    ...options,\n");
    expect(readFileSync(join(dir, "Course.pages.tsx"), "utf8"))
      .toContain("linkFilter: filter && { values: filter, onRemove: onRemoveFilter }");
    const app = start(dir, "/courses?filter[status]=draft");
    await waitFor(() => expect(app.text().includes("Course 2")).toBe(true));
    expect(app.requests.find((r: string) => r.startsWith("/courses"))).toContain("filter[status]");
    // The run writes no forms, so the list offers no New.
    expect(app.queryAllByRole("button", { name: /New/ })).toEqual([]);
  });

  test("a page of the application stands over a generated one", async () => {
    const dir = await generate([...base(), screensPages()]);
    const app = start(dir, "/courses/2", { pages: { "Course.view": ({ recordKey }: any) => `Mine ${recordKey}` } });
    expect(app.text()).toBe("Mine 2");
  });

  test("a part that the run does not write has no page", async () => {
    const dir = await generate([entityFile(), tanstackQuery(), tanstackGrid(), screensPages({ filter: (e) => e.name !== "Tag" })]);
    const table = readFileSync(join(dir, "screens.table.ts"), "utf8");
    expect([...table.matchAll(/^ {2}"([\w.]+)": \{/gm)].map((m) => m[1])).toEqual(["Course.list", "Lesson.list"]);
    expect(compile(dir, filesOf(dir))).toEqual([]);
  });

  test("with self-saving forms there are pages to add and to edit", async () => {
    const forms = [entity("Course", "courses", [...COURSE, group("create", ["title"]), group("update", ["title", "status"])]), ...REST];
    const dir = await generate([...base(), formFile(), screensPages()], forms);
    expect(compile(dir, ["screens.pages.tsx", "Course.pages.tsx"])).toEqual([]);
    const app = start(dir, "/courses/new");
    await waitFor(() => expect(app.getByRole("button", { name: "Create" })).toBeTruthy());
    expect(app.getByRole("link").getAttribute("href")).toBe("/courses");
  });
});
