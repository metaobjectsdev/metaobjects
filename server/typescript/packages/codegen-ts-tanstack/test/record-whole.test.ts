// End-to-end behavioural, rendering, request-counting, and strict-compile tests for
// build 11 (whole TypeScript record screens):
//   - view-group sections drawn in order, headed by their title (and overridable via `words`)
//   - related lists (1:N, M:N, and `relationship.group`): target's list/named group without
//     back-reference field, 20 rows, See all link filtered by parent, New button setting parent
//   - references by name (`choice` group) in both record and list, batched via
//     `filter[id][in]` up to 100 at a time, never one request per row, falling back to id on 403
//   - `sections` hook on record, `filter` + `group` + `cells` hooks on generated list part,
//     pure data hooks (`use<Entity>Record`, `use<Entity><Rel>RelatedList`, `use<Entity>List`,
//     and TanStack `use<Source><Rel>List` for M:N)
//   - refused related list (403) renders refusal in its own section while the rest stays intact
//   - shared file (`parts`, `words`, `draw`, `open`, `can`) applies across record and lists
//   - strict TypeScript compilation + negative type-checks for `sections`, `group`, `cells`

import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import ts from "typescript";
import { defineConfig, runGen, type Generator } from "@metaobjectsdev/codegen-ts";
import { entityFile } from "@metaobjectsdev/codegen-ts/generators";
import { InMemoryStringSource, MetaDataLoader } from "@metaobjectsdev/metadata";
import { tanstackGrid, tanstackGridHook, tanstackQuery } from "../src/index.js";

setDefaultTimeout(60_000);

const REPO = resolve(import.meta.dir, "../../../../..");
const PACKAGES = resolve(import.meta.dir, "..", "..");
const CLIENT = resolve(REPO, "client", "web", "packages");

const { recordFile } = (await import(join(PACKAGES, "codegen-ts-react", "src", "index.ts"))) as {
  recordFile: (opts?: { filter?: (e: any) => boolean; componentMap?: string; screens?: string }) => Generator;
};

const REACT_PKG = join(CLIENT, "react");
const TANSTACK_PKG = join(CLIENT, "tanstack");
const fromReact = createRequire(join(REACT_PKG, "package.json"));
const fromTanstack = createRequire(join(TANSTACK_PKG, "package.json"));
const fromCodegen = createRequire(join(PACKAGES, "codegen-ts", "package.json"));

await import(join(REACT_PKG, "test/setup.ts"));
const reactRuntime = await import(join(REACT_PKG, "src/index.ts"));
const tanstackRuntime = await import(join(TANSTACK_PKG, "src/index.ts"));
const runtimeWeb = await import(join(CLIENT, "runtime-web", "src", "index.ts"));
const React = fromReact("react");
const { act, cleanup, fireEvent, render, waitFor } = fromReact("@testing-library/react");
const { QueryClient, QueryClientProvider } = fromTanstack("@tanstack/react-query");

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
    "@metaobjectsdev/tanstack": [join(CLIENT, "tanstack", "src", "index.ts")],
    "react": [join(CLIENT, "react", "node_modules", "@types", "react")],
    "react/*": [join(CLIENT, "react", "node_modules", "@types", "react", "*")],
    "react-hook-form": [join(CLIENT, "react", "node_modules", "react-hook-form")],
    "@hookform/resolvers/*": [join(CLIENT, "react", "node_modules", "@hookform/resolvers", "*")],
    "zod": [join(CLIENT, "react", "node_modules", "zod")],
    "zod/*": [join(CLIENT, "react", "node_modules", "zod", "*")],
    "@tanstack/react-query": [join(CLIENT, "tanstack", "node_modules", "@tanstack/react-query")],
    "@tanstack/react-table": [join(CLIENT, "tanstack", "node_modules", "@tanstack/react-table")],
    "drizzle-orm": [join(PACKAGES, "codegen-ts", "node_modules", "drizzle-orm")],
    "drizzle-orm/*": [join(PACKAGES, "codegen-ts", "node_modules", "drizzle-orm", "*")],
  },
};

function compile(dir: string, files: string[]): string[] {
  const program = ts.createProgram(files.map((f) => join(dir, f)), COMPILER_OPTIONS);
  return ts.getPreEmitDiagnostics(program).map((d) => {
    const where =
      d.file !== undefined && d.start !== undefined
        ? `${d.file.fileName.replace(`${dir}/`, "")}:${d.file.getLineAndCharacterOfPosition(d.start).line + 1}`
        : "(global)";
    return `${where} TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, "\n")}`;
  });
}

function makeModuleEvaluator(outDir: string) {
  const cache = new Map<string, Record<string, unknown>>();
  const load = (name: string): Record<string, unknown> => {
    const hit = cache.get(name);
    if (hit !== undefined) return hit;
    const exports: Record<string, unknown> = {};
    cache.set(name, exports);
    const read = (ext: string): string | undefined => {
      try {
        return readFileSync(join(outDir, name + ext), "utf8");
      } catch {
        return undefined;
      }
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
      if (spec === "@metaobjectsdev/tanstack") return tanstackRuntime;
      if (spec === "zod") return fromCodegen("zod");
      if (spec.startsWith("drizzle-orm")) return fromCodegen(spec);
      if (spec === "@tanstack/react-query") return fromTanstack("@tanstack/react-query");
      if (spec === "@tanstack/react-table") return fromTanstack("@tanstack/react-table");
      return fromReact(spec);
    };
    const fn = new Function("require", "exports", "module", js);
    fn(req, exports, { exports });
    return exports;
  };
  return load;
}

const LEARN_MODEL = [
  {
    "object.entity": {
      name: "Author",
      children: [
        { "source.rdb": { "@table": "authors" } },
        { "field.long": { name: "id", "@filterable": true } },
        { "field.string": { name: "name", "@required": true } },
        { "field.string": { name: "email" } },
        { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
        { "group.views": { name: "choice", "@views": ["name"] } },
        { "group.views": { name: "contact", "@title": "Author Contact", "@views": ["name", "email"] } },
      ],
    },
  },
  {
    "object.entity": {
      name: "Tag",
      children: [
        { "source.rdb": { "@table": "tags" } },
        { "field.long": { name: "id" } },
        { "field.string": { name: "slug", "@required": true } },
        { "field.string": { name: "label", "@required": true } },
        { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
        { "group.views": { name: "choice", "@views": ["label"] } },
        { "group.views": { name: "list", "@views": ["label", "slug"] } },
      ],
    },
  },
  {
    "object.entity": {
      name: "ProgramTag",
      children: [
        { "source.rdb": { "@table": "program_tags" } },
        { "field.long": { name: "id" } },
        { "field.long": { name: "programId", "@required": true } },
        { "field.long": { name: "tagId", "@required": true } },
        { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
        { "identity.reference": { name: "refProgram", "@fields": ["programId"], "@references": "Program" } },
        { "identity.reference": { name: "refTag", "@fields": ["tagId"], "@references": "Tag" } },
      ],
    },
  },
  {
    "object.entity": {
      name: "Lesson",
      children: [
        { "source.rdb": { "@table": "lessons" } },
        { "field.long": { name: "id" } },
        { "field.long": { name: "programId", "@required": true, "@filterable": true } },
        { "field.string": { name: "title", "@required": true } },
        { "field.int": { name: "position", "@required": true } },
        { "field.long": { name: "reviewerId" } },
        { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
        { "identity.reference": { name: "refProgram", "@fields": ["programId"], "@references": "Program" } },
        { "identity.reference": { name: "refReviewer", "@fields": ["reviewerId"], "@references": "Author" } },
        { "group.views": { name: "list", "@views": ["programId", "position", "title", "reviewerId"] } },
        { "group.views": { name: "brief", "@title": "Lesson Outline", "@views": ["programId", "title"] } },
      ],
    },
  },
  {
    "object.entity": {
      name: "SecretNote",
      children: [
        { "source.rdb": { "@table": "secret_notes" } },
        { "field.long": { name: "id" } },
        { "field.long": { name: "programId", "@required": true, "@filterable": true } },
        { "field.string": { name: "body", "@required": true } },
        { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
        { "identity.reference": { name: "refProgram", "@fields": ["programId"], "@references": "Program" } },
        { "group.views": { name: "list", "@views": ["programId", "body"] } },
      ],
    },
  },
  {
    "object.entity": {
      name: "Program",
      children: [
        { "source.rdb": { "@table": "programs" } },
        { "field.long": { name: "id" } },
        { "field.string": { name: "title", "@required": true } },
        { "field.enum": { name: "status", "@values": ["draft", "published"] } },
        { "field.currency": { name: "priceCents", "@currency": "USD" } },
        { "field.long": { name: "authorId", "@required": true, "@filterable": true } },
        { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
        { "identity.reference": { name: "refAuthor", "@fields": ["authorId"], "@references": "Author" } },
        { "relationship.association": { name: "author", "@objectRef": "Author", "@cardinality": "one" } },
        { "relationship.composition": { name: "lessons", "@objectRef": "Lesson", "@cardinality": "many" } },
        { "relationship.association": { name: "tags", "@objectRef": "Tag", "@cardinality": "many", "@through": "ProgramTag" } },
        { "relationship.association": { name: "secretNotes", "@objectRef": "SecretNote", "@cardinality": "many" } },
        { "group.views": { name: "overview", "@title": "Overview", "@views": ["title", "authorId"] } },
        { "group.views": { name: "publishing", "@title": "Publishing", "@views": ["status", "priceCents"] } },
        {
          "group.views": {
            name: "view",
            "@views": ["overview", "publishing", "lessons", "lessons.brief", "tags", "secretNotes"],
          },
        },
        { "group.views": { name: "list", "@views": ["title", "authorId", "status"] } },
        { "group.views": { name: "compact", "@views": ["title", "status"] } },
      ],
    },
  },
];

async function generateLearn(outDir: string, gridOpts?: { screens: string }, model: readonly unknown[] = LEARN_MODEL) {
  const loader = new MetaDataLoader();
  const { root, errors } = await loader.load([
    new InMemoryStringSource(
      JSON.stringify({ "metadata.root": { package: "learn", children: model } }),
      { id: "learn.json" },
    ),
  ]);
  expect(errors).toEqual([]);
  await runGen({
    config: defineConfig({
      outDir,
      extStyle: "none",
      dbImport: "../db",
      dialect: "postgres",
      outputLayout: "flat",
      generators: [
        entityFile(),
        recordFile(),
        tanstackQuery(),
        tanstackGrid(gridOpts),
        tanstackGridHook(),
      ],
    }),
    metadata: root,
  });
  return root;
}

describe("build 11 — whole TypeScript record screens", () => {
  test("draws sections in order, 1:N & M:N & relationship.group related lists, batched references, and isolates a 403 related list", async () => {
    const outDir = scratchDir("rec-whole-");
    await generateLearn(outDir);
    const load = makeModuleEvaluator(outDir);
    const { ProgramRecord } = load("Program.record") as { ProgramRecord: any };
    const { ScreensProvider } = reactRuntime;
    const { defineScreens, memoryAddress, webOpen } = runtimeWeb;

    const requests: string[] = [];
    const opened: Array<{ place: string; key: unknown; values: unknown }> = [];
    const addr = memoryAddress("/programs/1");
    const open = webOpen({ address: addr });
    const spyOpen = Object.assign(
      (place: string, key?: any, values?: any, opts?: any) => {
        opened.push({ place, key, values });
        return open(place, key, values, opts);
      },
      { href: open.href },
    );

    const fetcher = async <T,>(path: string): Promise<T> => {
      requests.push(path);
      const decoded = decodeURIComponent(path);
      if (decoded === "/api/programs/1") {
        return { id: 1, title: "TypeScript Deep Dive", status: "published", priceCents: 4900, authorId: 10 } as T;
      }
      if (decoded.startsWith("/api/authors?")) {
        return [
          { id: 10, name: "Ada Lovelace", email: "ada@example.com" },
          { id: 11, name: "Grace Hopper", email: "grace@example.com" },
        ] as T;
      }
      if (decoded.startsWith("/api/lessons?")) {
        return {
          rows: [
            { id: 101, programId: 1, title: "Generics", position: 1, reviewerId: 11 },
            { id: 102, programId: 1, title: "Variance", position: 2, reviewerId: 11 },
          ],
          total: 2,
        } as T;
      }
      if (decoded.startsWith("/api/programs/1/tags")) {
        return [
          { id: 201, slug: "ts", label: "TypeScript" },
          { id: 202, slug: "types", label: "Type Systems" },
        ] as T;
      }
      if (decoded.startsWith("/api/secret_notes?")) {
        throw Object.assign(new Error("Forbidden"), { status: 403, body: { error: "forbidden" } });
      }
      throw new Error(`Unexpected request: ${path}`);
    };

    const screens = defineScreens({
      fetcher,
      baseUrl: "/api",
      open: spyOpen as any,
      words: {
        "Program.publishing.title": "Commercial Terms",
      },
    });

    const { container } = render(
      React.createElement(
        ScreensProvider,
        { screens },
        React.createElement(ProgramRecord, { id: 1 }),
      ),
    );

    // Wait for record, references, and related lists to settle.
    await waitFor(() => {
      expect(container.textContent).toContain("Ada Lovelace");
      expect(container.textContent).toContain("Grace Hopper");
      expect(container.textContent).toContain("TypeScript");
      expect(container.textContent).toContain("You do not have permission to view this.");
    });

    // Sections appear in exact group order: overview, publishing, lessons, lessons.brief, tags, secretNotes.
    const sections = [...container.querySelectorAll("section[data-section]")];
    expect(sections.map((s: any) => s.getAttribute("data-section"))).toEqual([
      "overview",
      "publishing",
      "lessons",
      "lessons.brief",
      "tags",
      "secretNotes",
    ]);

    // Section titles (including `words` override on `publishing`).
    expect(sections[0]!.querySelector("h3")?.textContent).toBe("Overview");
    expect(sections[1]!.querySelector("h3")?.textContent).toBe("Commercial Terms");

    // Reference field on record shows Author's choice name (and label "Author", not "Author Id").
    expect([...sections[0]!.querySelectorAll("dt")].map((n: any) => n.textContent)).toEqual(["Title", "Author"]);
    expect([...sections[0]!.querySelectorAll("dd")].map((n: any) => n.textContent)).toEqual([
      "TypeScript Deep Dive",
      "Ada Lovelace",
    ]);

    // 1:N related list (`lessons`) omits `programId` back-ref column, shows reviewer by name (batched!).
    const lessonsHeaders = [...sections[2]!.querySelectorAll("thead th")].map((n: any) => n.textContent);
    expect(lessonsHeaders).toEqual(["Position", "Title", "Reviewer"]);
    expect(lessonsHeaders).not.toContain("Program");
    expect(lessonsHeaders).not.toContain("Program Id");
    expect(sections[2]!.textContent).toContain("Generics");
    expect(sections[2]!.textContent).toContain("Grace Hopper");

    // `lessons` See all link is filtered by programId=1, and New button sets parent programId=1.
    const seeAll = sections[2]!.querySelector("a.metaobjects-related-list-see-all") as any;
    expect(decodeURIComponent(seeAll.getAttribute("href"))).toBe("/lessons?filter[programId]=1");
    const newBtn = sections[2]!.querySelector("button.metaobjects-related-list-create") as any;
    expect(newBtn).not.toBeNull();
    fireEvent.click(newBtn);
    expect(opened[opened.length - 1]).toEqual({ place: "Lesson.create", key: undefined, values: { programId: 1 } });

    // `relationship.group` (`lessons.brief`) draws ONLY Lesson's `brief` group without `programId`.
    const briefHeaders = [...sections[3]!.querySelectorAll("thead th")].map((n: any) => n.textContent);
    expect(briefHeaders).toEqual(["Title"]);

    // M:N related list (`tags`) renders Tag's `list` group (`Label`, `Slug`), omits "See all"
    // (cannot filter the target list by this record through a junction), and New opens junction create.
    const tagHeaders = [...sections[4]!.querySelectorAll("thead th")].map((n: any) => n.textContent);
    expect(tagHeaders).toEqual(["Label", "Slug"]);
    expect(sections[4]!.textContent).toContain("Type Systems");
    expect(sections[4]!.querySelector("a.metaobjects-related-list-see-all")).toBeNull();
    const tagNewBtn = sections[4]!.querySelector("button.metaobjects-related-list-create") as any;
    fireEvent.click(tagNewBtn);
    expect(opened[opened.length - 1]).toEqual({ place: "ProgramTag.create", key: undefined, values: { programId: 1 } });

    // Refused related list (`secretNotes`) shows refusal notice inside its own section and hides New / See all.
    expect(sections[5]!.querySelector('[data-state="refused"]')?.textContent).toContain("permission");
    expect(sections[5]!.querySelector("button.metaobjects-related-list-create")).toBeNull();
    expect(sections[5]!.querySelector("a.metaobjects-related-list-see-all")).toBeNull();

    // Request verification: limit=20 on 1:N related lists, M:N traversal on tags, batched filter[id][in] on authors.
    const decodedReqs = requests.map(decodeURIComponent);
    expect(decodedReqs.some((r) => r.startsWith("/api/lessons?") && r.includes("filter[programId]=1") && r.includes("limit=20"))).toBe(true);
    expect(decodedReqs.some((r) => r === "/api/programs/1/tags?limit=21")).toBe(true);
    const authorReqs = decodedReqs.filter((r) => r.startsWith("/api/authors?"));
    expect(authorReqs.every((r) => r.includes("filter[id][in]="))).toBe(true);
  });

  test("many-to-many related list with more than 20 rows omits 'See all', renders 20 rows, and shows '20+' beside the title", async () => {
    const outDir = scratchDir("rec-m2m-over20-");
    await generateLearn(outDir);
    const load = makeModuleEvaluator(outDir);
    const { ProgramRecord } = load("Program.record") as { ProgramRecord: any };
    const { ScreensProvider } = reactRuntime;
    const { defineScreens, memoryAddress, webOpen } = runtimeWeb;

    const manyTags = Array.from({ length: 25 }, (_, i) => ({
      id: 300 + i,
      slug: `tag-${i + 1}`,
      label: `Tag ${i + 1}`,
    }));

    const fetcher = async <T,>(path: string): Promise<T> => {
      const decoded = decodeURIComponent(path);
      if (decoded.startsWith("/api/programs/1/tags")) return manyTags.slice(0, 21) as T;
      if (decoded.startsWith("/api/authors?")) return [{ id: 10, name: "Ada Lovelace" }] as T;
      if (decoded.startsWith("/api/lessons?")) return { rows: [], total: 0 } as T;
      if (decoded.startsWith("/api/secret_notes?")) return { rows: [], total: 0 } as T;
      throw new Error(`Unexpected: ${path}`);
    };

    const screens = defineScreens({
      fetcher,
      baseUrl: "/api",
      open: webOpen({ address: memoryAddress("/programs/1") }) as any,
    });

    const { container } = render(
      React.createElement(
        ScreensProvider,
        { screens },
        React.createElement(ProgramRecord, {
          record: { id: 1, title: "Tagged Course", status: "published", priceCents: 1000, authorId: 10 },
        }),
      ),
    );

    await waitFor(() => {
      const tagSection = container.querySelector('section[data-section="tags"]');
      expect(tagSection?.querySelectorAll("tbody tr").length).toBe(20);
      expect(tagSection?.querySelector("h3")?.textContent).toContain("20+");
    });

    const tagSection = container.querySelector('section[data-section="tags"]')!;
    expect(tagSection.querySelector("a.metaobjects-related-list-see-all")).toBeNull();
    expect(tagSection.textContent).toContain("Tag 20");
    expect(tagSection.textContent).not.toContain("Tag 21");
  });

  test("a section draws every block it names: two related lists, a trailing field and a nested section", async () => {
    type Node = Record<string, { name: string; "@views"?: string[]; children: Node[] }>;
    const model = JSON.parse(JSON.stringify(LEARN_MODEL)) as Node[];
    const program = model.map((n) => n["object.entity"]!).find((o) => o.name === "Program")!;
    program.children.find((c) => c["group.views"]?.name === "view")!["group.views"]!["@views"] = ["activity", "outer"];
    const group = (name: string, title: string, views: string[]) =>
      ({ "group.views": { name, "@title": title, "@views": views } }) as unknown as Node;
    program.children.push(
      group("activity", "Activity", ["lessons", "tags", "priceCents"]),
      group("outer", "Outer", ["title", "inner"]),
      group("inner", "Inner", ["status"]),
    );

    const outDir = scratchDir("rec-nested-");
    await generateLearn(outDir, undefined, model);
    expect(compile(outDir, ["Program.record.tsx"])).toEqual([]);

    const { ProgramRecord } = makeModuleEvaluator(outDir)("Program.record") as { ProgramRecord: any };
    const fetcher = async <T,>(path: string): Promise<T> => {
      if (path.startsWith("/api/lessons?")) return { rows: [], total: 0 } as T;
      return [] as T;
    };
    const { container } = render(
      React.createElement(
        reactRuntime.ScreensProvider,
        { screens: runtimeWeb.defineScreens({ fetcher, baseUrl: "/api" }) },
        React.createElement(ProgramRecord, {
          record: { id: 1, title: "Nested Course", status: "published", priceCents: 4200, authorId: 10 },
        }),
      ),
    );

    const activity = container.querySelector('section[data-section="activity"]')!;
    expect([...activity.querySelectorAll("section[data-section]")].map((s) => s.getAttribute("data-section")))
      .toEqual(expect.arrayContaining(["lessons", "tags"]));
    expect(activity.textContent).toContain("$42.00");
    const inner = container.querySelector('section[data-section="outer"] section[data-section="inner"]')!;
    expect(inner.textContent).toContain("published");
    expect(container.querySelector('section[data-section="outer"]')!.textContent).toContain("Nested Course");
  });

  test("list batches 115 unique reference ids into 2 filter[id][in] requests (100 + 15) and falls back to id on 403", async () => {
    const outDir = scratchDir("rec-ref-batch-");
    await generateLearn(outDir);
    const load = makeModuleEvaluator(outDir);
    const { ProgramList } = load("Program.columns") as { ProgramList: any };
    const { ScreensProvider } = reactRuntime;
    const { defineScreens } = runtimeWeb;

    // 120 rows referencing 115 unique authors (some duplicated).
    const programRows = Array.from({ length: 120 }, (_, i) => ({
      id: i + 1,
      title: `Course ${i + 1}`,
      status: "published",
      priceCents: 1000,
      authorId: (i % 115) + 1,
    }));

    const authorCalls: string[] = [];
    const okFetcher = async <T,>(path: string): Promise<T> => {
      const decoded = decodeURIComponent(path);
      if (decoded.startsWith("/api/programs?")) {
        return { rows: programRows, total: 120 } as T;
      }
      if (decoded.startsWith("/api/authors?")) {
        authorCalls.push(decoded);
        const raw = new URLSearchParams(path.split("?")[1] ?? "").get("filter[id][in]") ?? "";
        return raw.split(",").map((id) => ({ id: Number(id), name: `Author #${id}` })) as T;
      }
      throw new Error(`Unexpected: ${path}`);
    };

    const { container } = render(
      React.createElement(
        ScreensProvider,
        { screens: defineScreens({ fetcher: okFetcher, baseUrl: "/api" }) },
        React.createElement(ProgramList, { pageSize: 120 }),
      ),
    );

    await waitFor(() => {
      expect(container.textContent).toContain("Author #1");
      expect(container.textContent).toContain("Author #115");
    });

    // Exactly 2 batched requests (100 + 15), never 120!
    expect(authorCalls.length).toBe(2);
    const batchSizes = authorCalls
      .map((u) => new URLSearchParams(u.split("?")[1] ?? "").get("filter[id][in]")!.split(",").length)
      .sort((a, b) => b - a);
    expect(batchSizes).toEqual([100, 15]);
    cleanup();

    // When reader may not read Author (403), list renders raw authorId instead of crashing.
    const forbiddenFetcher = async <T,>(path: string): Promise<T> => {
      const decoded = decodeURIComponent(path);
      if (decoded.startsWith("/api/programs?")) {
        return { rows: [{ id: 1, title: "Restricted Author Course", status: "draft", priceCents: 0, authorId: 77 }], total: 1 } as T;
      }
      if (decoded.startsWith("/api/authors?")) {
        throw Object.assign(new Error("Forbidden"), { status: 403, body: { error: "forbidden" } });
      }
      throw new Error(`Unexpected: ${path}`);
    };

    const view2 = render(
      React.createElement(
        ScreensProvider,
        { screens: defineScreens({ fetcher: forbiddenFetcher, baseUrl: "/api" }) },
        React.createElement(ProgramList, {}),
      ),
    );

    await waitFor(() => {
      expect(view2.container.textContent).toContain("Restricted Author Course");
      expect(view2.container.textContent).toContain("77");
    });
  });

  test("hooks: `sections` on record, `filter` & `group` on generated list, and TanStack M:N list hook", async () => {
    const outDir = scratchDir("rec-hooks-");
    await generateLearn(outDir);
    const load = makeModuleEvaluator(outDir);
    const { ProgramRecord } = load("Program.record") as { ProgramRecord: any };
    const { LessonList } = load("Lesson.columns") as { LessonList: any };
    const { useProgramTagsList } = load("Program.grid") as { useProgramTagsList: any };
    const { ScreensProvider } = reactRuntime;
    const { EntityFetcherProvider } = tanstackRuntime;
    const { defineScreens } = runtimeWeb;

    const urls: string[] = [];
    const fetcher = async <T,>(path: string): Promise<T> => {
      urls.push(decodeURIComponent(path));
      if (path.startsWith("/api/lessons?")) {
        return { rows: [{ id: 50, programId: 7, title: "Filtered Lesson", position: 1, reviewerId: null }], total: 1 } as T;
      }
      if (path.startsWith("/api/programs/7/tags")) {
        return [{ id: 300, slug: "m2m", label: "ManyToMany" }] as T;
      }
      if (path.startsWith("/api/authors?")) {
        return [{ id: 10, name: "Ada Lovelace" }] as T;
      }
      return [] as T;
    };

    const screens = defineScreens({ fetcher, baseUrl: "/api" });
    const record = { id: 7, title: "Hooked Course", status: "published", priceCents: 2500, authorId: 10 };

    const { container } = render(
      React.createElement(
        ScreensProvider,
        { screens },
        React.createElement(ProgramRecord, {
          record,
          sections: {
            publishing: (rec: any) => React.createElement("div", { "data-custom-section": "publishing" }, `Price: ${rec.priceCents}`),
            lessons: (rec: any) =>
              React.createElement(LessonList, {
                filter: { programId: rec.id },
                group: "brief",
              }),
            "lessons.brief": () => null,
            tags: () => null,
            secretNotes: () => null,
          },
        }),
      ),
    );

    await waitFor(() => {
      expect(container.querySelector('[data-custom-section="publishing"]')?.textContent).toBe("Price: 2500");
      expect(container.textContent).toContain("Filtered Lesson");
    });

    // `<LessonList group="brief" filter={{ programId: 7 }} />` sent the filter and drew `brief` columns.
    expect(urls.some((u) => u.startsWith("/api/lessons?") && u.includes("filter[programId]=7"))).toBe(true);
    const lessonSection = container.querySelector('section[data-section="lessons"]')!;
    expect([...lessonSection.querySelectorAll("thead th")].map((n: any) => n.textContent)).toEqual([
      "Program",
      "Title",
    ]);
    cleanup();

    // TanStack M:N list hook (`useProgramTagsList`) fetches GET /api/programs/7/tags.
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    function M2mProbe() {
      const list = useProgramTagsList(7);
      return React.createElement(
        "div",
        { "data-m2m-probe": list.partState.status },
        list.data.map((r: any) => r.label).join(","),
      );
    }
    const m2mView = render(
      React.createElement(
        QueryClientProvider,
        { client: qc },
        React.createElement(
          EntityFetcherProvider,
          { fetcher, baseUrl: "/api" },
          React.createElement(M2mProbe, null),
        ),
      ),
    );
    await waitFor(() => {
      expect(m2mView.container.querySelector('[data-m2m-probe="ready"]')?.textContent).toBe("ManyToMany");
    });
    expect(urls).toContain("/api/programs/7/tags?limit=21&offset=0");
  });

  test("strict TypeScript compile and negative type-checks for `sections`, `group`, `filter`, and `cells`", async () => {
    const outDir = scratchDir("rec-compile-");
    await generateLearn(outDir);

    const diagnostics = compile(outDir, [
      "Author.ts",
      "Tag.ts",
      "ProgramTag.ts",
      "Lesson.ts",
      "SecretNote.ts",
      "Program.ts",
      "Program.meta.ts",
      "Program.record.tsx",
      "Program.columns.tsx",
      "Program.grid.ts",
      "Program.hooks.ts",
      "Lesson.columns.tsx",
      "Lesson.grid.ts",
      "Tag.columns.tsx",
      "Tag.grid.ts",
    ]);
    expect(diagnostics).toEqual([]);

    writeFileSync(
      join(outDir, "check-hooks.tsx"),
      `import { ProgramRecord, useProgramRecord, useProgramLessonsRelatedList, useProgramTagsRelatedList } from "./Program.record";
import { LessonList, useLessonList } from "./Lesson.columns";
import { useProgramTagsList } from "./Program.grid";

export const okRecord = () => (
  <ProgramRecord
    id={1}
    sections={{
      overview: (p) => <div>{p.title}</div>,
      lessons: (p) => <LessonList filter={{ programId: p.id }} group="brief" cells={{ title: (r) => r.title }} />,
      "lessons.brief": () => null,
      tags: () => null,
      secretNotes: () => null,
    }}
  />
);

export const badSection = () => (
  // @ts-expect-error unknown section key
  <ProgramRecord id={1} sections={{ nonexistent: () => null }} />
);

export const badListGroup = () => (
  // @ts-expect-error unknown list group name
  <LessonList group="nonexistent" />
);

export const badListCellForGroup = () => (
  // @ts-expect-error position is not in Lesson's brief group
  <LessonList group="brief" cells={{ position: () => null }} />
);

export const badListFilter = () => (
  // @ts-expect-error unknown filter field
  <LessonList filter={{ nonexistentField: 1 }} />
);

export function useListGroup() {
  // @ts-expect-error the data hook draws nothing, so it takes no group
  return useLessonList({ group: "brief" });
}

export function useDataHooks(id: number) {
  const rec = useProgramRecord(id);
  const rel1 = useProgramLessonsRelatedList(id);
  const relM2m = useProgramTagsRelatedList(id);
  const tsM2m = useProgramTagsList(id);
  const list = useLessonList({ filter: { programId: id } });
  return { rec, rel1, relM2m, tsM2m, list };
}
`,
    );
    expect(compile(outDir, ["check-hooks.tsx"])).toEqual([]);
  });

  function inQueryClient(fetcher: unknown, element: unknown) {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return React.createElement(
      QueryClientProvider,
      { client: qc },
      React.createElement(tanstackRuntime.EntityFetcherProvider, { fetcher, baseUrl: "/api" }, element),
    );
  }

  test("the M:N list hook pages on the server with limit/offset, reaches page 2 with 45 rows, gives exact rowCount on the last page, and never sends an unbounded request", async () => {
    const outDir = scratchDir("rec-m2m-pages-");
    await generateLearn(outDir);
    const { useProgramTagsList } = makeModuleEvaluator(outDir)("Program.grid") as { useProgramTagsList: any };
    const tags = Array.from({ length: 45 }, (_, i) => ({ id: i + 1, label: `Tag ${i + 1}` }));
    const requests: string[] = [];
    const fetcher = async <T,>(path: string): Promise<T> => {
      requests.push(path);
      const query = new URLSearchParams(path.split("?")[1] ?? "");
      const limitParam = query.get("limit");
      if (limitParam === null) {
        throw Object.assign(new Error("limit_too_large"), { status: 400, body: { error: "limit_too_large" } });
      }
      const offset = Number(query.get("offset") ?? 0);
      return tags.slice(offset, offset + Number(limitParam)) as T;
    };
    let api: any;
    function Probe() {
      api = useProgramTagsList(7);
      return React.createElement("div", null, api.data.map((r: any) => r.label).join(","));
    }
    const { container } = render(inQueryClient(fetcher, React.createElement(Probe)));

    // Page 0 (rows 1..20): requests limit=21&offset=0, hasMore=true, rowCount=21 (> 20 so page 2 is reachable).
    await waitFor(() => expect(api.data.length).toBe(20));
    expect(api.hasMore).toBe(true);
    expect(api.rowCount).toBe(21);
    expect(requests.at(-1)).toBe("/api/programs/7/tags?limit=21&offset=0");

    // Page 1 (rows 21..40): requests limit=21&offset=20, hasMore=true, rowCount=41.
    act(() => api.onPaginationChange({ pageIndex: 1, pageSize: 20 }));
    await waitFor(() => expect(container.textContent).toContain("Tag 21"));
    expect(api.data.length).toBe(20);
    expect(api.hasMore).toBe(true);
    expect(api.rowCount).toBe(41);
    expect(requests.at(-1)).toBe("/api/programs/7/tags?limit=21&offset=20");

    // Page 2 (last page, rows 41..45): requests limit=21&offset=40, hasMore=false, rowCount=45 (exact).
    act(() => api.onPaginationChange({ pageIndex: 2, pageSize: 20 }));
    await waitFor(() => expect(container.textContent).toBe("Tag 41,Tag 42,Tag 43,Tag 44,Tag 45"));
    expect(api.hasMore).toBe(false);
    expect(api.rowCount).toBe(45);
    expect(requests.at(-1)).toBe("/api/programs/7/tags?limit=21&offset=40");

    // No request without `limit` was ever made, and unsupported sorting/columnFilters stay empty.
    expect(requests.every((r) => r.includes("limit=") && r.includes("offset="))).toBe(true);
    await act(async () => {
      api.onSortingChange([{ id: "label", desc: true }]);
      api.onColumnFiltersChange([{ id: "label", value: "x" }]);
    });
    expect(api.state.sorting).toEqual([]);
    expect(api.state.columnFilters).toEqual([]);
  });

  test("a generated grid hook restarts at page 1 and applies both the caller's filter and a column filter", async () => {
    const outDir = scratchDir("rec-grid-page-");
    await generateLearn(outDir);
    const { useLessonListGrid } = makeModuleEvaluator(outDir)("Lesson.grid") as { useLessonListGrid: any };
    const paths: string[] = [];
    const fetcher = async <T,>(path: string): Promise<T> => {
      paths.push(decodeURIComponent(path));
      return { rows: [], total: 100 } as T;
    };
    let api: any;
    function Probe() {
      api = useLessonListGrid({ filter: { programId: 7 } });
      return null;
    }
    render(inQueryClient(fetcher, React.createElement(Probe)));
    await waitFor(() => expect(paths.length).toBe(1));
    act(() => api.onPaginationChange({ pageIndex: 2, pageSize: 25 }));
    await waitFor(() => expect(paths.at(-1)).toContain("offset=50"));
    act(() => {
      api.onColumnFiltersChange([{ id: "programId", value: 9 }]);
      api.onSearchChange("intro");
    });
    await waitFor(() => expect(paths.at(-1)).toContain("search=intro"));
    expect(paths.at(-1)).toContain("offset=0");
    expect(paths.at(-1)).toContain("filter[and][0][programId]=7");
    expect(paths.at(-1)).toContain("filter[and][1][programId]=9");
    expect(paths.filter((u) => u.includes("search=intro") && !u.includes("offset=0"))).toEqual([]);
  });

  test("a list and a data grid with no provider read references through the app's screens module", async () => {
    const outDir = scratchDir("rec-app-screens-");
    await generateLearn(outDir, { screens: "./screens" });
    writeFileSync(
      join(outDir, "screens.ts"),
      `import { defineScreens } from "@metaobjectsdev/runtime-web";

export const screens = defineScreens({
  baseUrl: "/api",
  fetcher: async <T,>(path: string): Promise<T> =>
    (path.startsWith("/api/authors?")
      ? [{ id: 10, name: "Ada Lovelace" }]
      : { rows: [{ id: 1, title: "Listed Course", status: "draft", authorId: 10 }], total: 1 }) as T,
});
`,
    );
    const columns = makeModuleEvaluator(outDir)("Program.columns") as Record<string, any>;

    const list = render(React.createElement(columns.ProgramList, {}));
    await waitFor(() => expect(list.container.textContent).toContain("Ada Lovelace"));
    cleanup();

    const gridName = Object.keys(columns).find((name) => name.endsWith("DataGrid"))!;
    const grid = render(React.createElement(columns[gridName], {
      data: [{ id: 1, title: "Listed Course", status: "draft", authorId: 10 }],
      rowCount: 1,
      state: { sorting: [], pagination: { pageIndex: 0, pageSize: 25 }, columnFilters: [] },
      onSortingChange: () => {},
      onPaginationChange: () => {},
      onColumnFiltersChange: () => {},
      columns: columns.programListColumns,
      grid: columns.programListGrid,
    }));
    await waitFor(() => expect(grid.container.textContent).toContain("Ada Lovelace"));
    cleanup();

    // The same grid with columns of the application's own.
    const own = render(React.createElement(columns[gridName], {
      data: [{ id: 1, title: "Listed Course", status: "draft", authorId: 10 }],
      rowCount: 1,
      state: { sorting: [], pagination: { pageIndex: 0, pageSize: 25 }, columnFilters: [] },
      onSortingChange: () => {},
      onPaginationChange: () => {},
      onColumnFiltersChange: () => {},
      columns: [{ id: "mine", header: "Mine", cell: () => "own cell" }],
    }));
    expect([...own.container.querySelectorAll("thead th")].map((h) => h.textContent)).toEqual(["Mine"]);
    expect(own.container.textContent).toContain("own cell");
  });
});
