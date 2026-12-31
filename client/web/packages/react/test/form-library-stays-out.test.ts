/**
 * A page that only shows a record must not load the form library. Bundled from `dist/`, which is
 * what an app resolves. The page loads its form on demand, because that is where it went wrong:
 * the main entry put the whole form library (about 21 kB gzipped) in the first load.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const DIST = join(import.meta.dir, "..", "dist");
const FORM_CODE = /node_modules\/(react-hook-form|@hookform)\/|\/dist\/(form-whole-runtime|use-entity-form|meta-form)\.js$/;

let dir = "";
beforeAll(() => { dir = mkdtempSync(join(process.env.DEV_SCRATCH ?? tmpdir(), "form-library-")); });
afterAll(() => rmSync(dir, { recursive: true, force: true }));

interface Metafile {
  outputs: Record<string, {
    entryPoint?: string;
    imports?: { path: string; kind: string }[];
    inputs: Record<string, { bytesInOutput: number }>;
  }>;
}

/** The form files with code in what the page loads first, before anyone opens the form. */
async function formCodeInFirstLoad(page: string, splitting: boolean): Promise<string[]> {
  const entry = join(dir, `page-${Bun.hash(page)}.ts`);
  writeFileSync(entry, page);
  const built = await Bun.build({
    entrypoints: [entry], target: "browser", splitting, metafile: true, minify: true,
  } as Parameters<typeof Bun.build>[0]);
  expect(built.success).toBe(true);
  const { outputs } = (built as unknown as { metafile: Metafile }).metafile;
  const base = (p: string) => p.split("/").pop()!;
  const byName = new Map(Object.entries(outputs).map(([p, o]) => [base(p), o]));
  const first = new Set<string>();
  const walk = (name: string): void => {
    if (first.has(name) || !byName.has(name)) return;
    first.add(name);
    for (const i of byName.get(name)!.imports ?? []) if (i.kind === "import-statement") walk(base(i.path));
  };
  for (const [name, o] of byName) if (o.entryPoint !== undefined && base(o.entryPoint) === base(entry)) walk(name);
  expect(first.size).toBeGreaterThan(0);
  return [...first].flatMap((name) => Object.entries(byName.get(name)!.inputs))
    .filter(([file, i]) => i.bytesInOutput > 0 && FORM_CODE.test(file)).map(([file]) => file);
}

const show = (entry: string) =>
  `import { defaultComponents, useRecordData } from "${join(DIST, entry)}";\nconsole.log(defaultComponents, useRecordData);\n`;
const formOnDemand = `document.onclick = () => import("${join(DIST, "index.js")}").then((m) => console.log(m.MetaForm));\n`;

test("the light entry keeps the form library out, with the form loaded on demand", async () => {
  expect(await formCodeInFirstLoad(show("record.js") + formOnDemand, true)).toEqual([]);
});

test("the main entry keeps it out of a page with no form, because the package declares no side effects", async () => {
  expect(await formCodeInFirstLoad(show("index.js"), false)).toEqual([]);
});

test("the check sees the form library when it is there", async () => {
  expect((await formCodeInFirstLoad(show("record.js") + `import { MetaForm } from "${join(DIST, "index.js")}"; console.log(MetaForm);`, true)).length)
    .toBeGreaterThan(0);
});
