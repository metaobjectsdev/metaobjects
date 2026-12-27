/**
 * `meta verify` self-cleanup advisories: a generator category nothing uses, a literal that
 * retypes a generated name, the reasoned decline, and the `--new-only` baseline.
 *
 * Advisory only: every case exits 0. The unit is the category, never the file — a category
 * with one imported file and many unimported ones is in use and is not reported.
 */
import { describe, test, expect, afterAll } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { genCommand } from "../src/commands/gen.js";
import { verifyCommand } from "../src/commands/verify.js";
import { ejectCommand } from "../src/commands/eject.js";
import { exportedNameStrings } from "../src/lib/cleanup-advisory.js";
import { renderBaseline, rowsBeyondBaseline, baselineOf, parseAdvisoryIgnore, applyDeclines } from "../src/lib/advisory-baseline.js";

const SCRATCH = process.env.DEV_SCRATCH ?? tmpdir();
const dirs: string[] = [];
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

const MODEL = JSON.stringify({
  "metadata.root": {
    package: "acme::shop",
    children: [
      { "object.entity": { name: "WorkOrder", children: [
        { "source.rdb": { "@table": "work_orders" } },
        { "field.long": { name: "id" } },
        { "field.string": { name: "customerRef", "@column": "customer_ref" } },
        { "identity.primary": { name: "pk", "@fields": ["id"] } },
      ] } },
      { "object.entity": { name: "Customer", children: [
        { "source.rdb": { "@table": "customers" } },
        { "field.long": { name: "id" } },
        { "identity.primary": { name: "pk", "@fields": ["id"] } },
      ] } },
    ],
  },
});

/** A project with the entity and names generators and one of its own ("extra"). */
function project(extraConfig = "", at?: string): string {
  const root = at ?? mkdtempSync(join(SCRATCH, "verify-cleanup-"));
  if (at === undefined) dirs.push(root);
  mkdirSync(join(root, "metaobjects"), { recursive: true });
  mkdirSync(join(root, "src"), { recursive: true });
  writeFileSync(join(root, "metaobjects", "meta.shop.json"), MODEL, "utf8");
  writeConfig(root, extraConfig);
  return root;
}

function writeConfig(root: string, extraConfig: string): void {
  writeFileSync(
    join(root, "metaobjects.config.ts"),
    `import { defineConfig, perEntity } from "@metaobjectsdev/codegen-ts";
import { entityFile, namesFile } from "@metaobjectsdev/codegen-ts/generators";
const extra = { name: "extra", generate: perEntity((e) => ({ path: e.name + ".extra.ts", content: "export const x = 1;\\n" })) };
export default defineConfig({
  outDir: "src/generated",
  dialect: "sqlite",
  extStyle: "none",
  generators: [entityFile(), namesFile(), extra],
  ${extraConfig}
});
`,
  );
}

async function capture(fn: () => Promise<number>): Promise<{ code: number; out: string }> {
  const lines: string[] = [];
  const log = console.log;
  const err = console.error;
  console.log = (...a: unknown[]) => { lines.push(a.map(String).join(" ")); };
  console.error = (...a: unknown[]) => { lines.push(a.map(String).join(" ")); };
  try {
    return { code: await fn(), out: lines.join("\n") };
  } finally {
    console.log = log;
    console.error = err;
  }
}

async function json(root: string, args: string[]): Promise<{ rule: string; construct: string; file: string }[]> {
  const lines: string[] = [];
  const log = console.log;
  const err = console.error;
  console.log = (...a: unknown[]) => { lines.push(a.map(String).join(" ")); };
  console.error = () => {};
  try {
    expect(await verifyCommand(args, root, undefined, "json")).toBe(0);
  } finally {
    console.log = log;
    console.error = err;
  }
  return (JSON.parse(lines.join("\n")) as { antiPatterns: { rows: { rule: string; construct: string; file: string }[] } }).antiPatterns.rows;
}

/** The codegen gate renders afresh (--full skips the local no-change shortcut), so every file has its generator. */
const RENDER = ["--codegen", "--full"];
const cleanupRules = new Set(["unconsumed-generator", "retyped-generated-name", "stock-generator-copy"]);
const cleanup = (rows: { rule: string; construct: string; file: string }[]) => rows.filter((r) => cleanupRules.has(r.rule));

describe("unconsumed generator categories", () => {
  test("a category nothing imports is named with the generatorsOff line; one imported file keeps a category in use", async () => {
    const root = project();
    expect((await capture(() => genCommand([], root))).code).toBe(0);
    // One entity module imported, the other not: the entity category is in use.
    writeFileSync(join(root, "src", "app.ts"), `import { WorkOrder } from "./generated/WorkOrder";\nexport const w: WorkOrder | undefined = undefined;\n`);
    const { code, out } = await capture(() => verifyCommand(RENDER, root));
    expect(code).toBe(0);
    expect(out).toContain(`generator "extra" wrote 2 file(s)`);
    expect(out).toContain(`generatorsOff: ["extra"]`);
    expect(out).not.toContain(`generator "entity"`);
    // The entity module imports its names module, so a used entity category uses names too.
    expect(out).not.toContain(`generator "names"`);
    const rows = cleanup(await json(root, RENDER)).filter((r) => r.rule === "unconsumed-generator");
    expect(rows.map((r) => r.construct)).toEqual(["extra"]);
    expect(rows[0]!.file).toBe("metaobjects.config.ts");
  });

  test("a test file importing a category does not count; generated code importing it does", async () => {
    const root = project();
    await capture(() => genCommand([], root));
    mkdirSync(join(root, "test"), { recursive: true });
    writeFileSync(join(root, "test", "x.test.ts"), `import { x } from "../src/generated/Customer.extra";\n`);
    writeFileSync(join(root, "src", "app.ts"), `import type { WorkOrder } from "./generated/WorkOrder";\nexport type W = WorkOrder;\n`);
    const rows = cleanup(await json(root, RENDER)).filter((r) => r.rule === "unconsumed-generator");
    expect(rows.map((r) => r.construct)).toContain("extra");
  });

  test("a component file, a glob, and another MetaObjects project's code are consumers", async () => {
    for (const [file, text] of [
      ["src/App.vue", `<script setup>\nimport { x } from "./generated/Customer.extra";\n</script>\n`],
      ["drizzle.config.ts", `export default { schema: "./src/generated/*.extra.ts" };\n`],
      ["apps/web/src/a.ts", `import { x } from "../../../src/generated/Customer.extra";\n`],
    ] as const) {
      const root = project();
      await capture(() => genCommand([], root));
      mkdirSync(join(root, "apps", "web", ".metaobjects"), { recursive: true });
      mkdirSync(join(root, "apps", "web", "src"), { recursive: true });
      writeFileSync(join(root, file), text);
      const rows = cleanup(await json(root, RENDER)).filter((r) => r.rule === "unconsumed-generator");
      expect(rows.map((r) => r.construct)).not.toContain("extra");
    }
  });

  // The outer project is a MetaObjects project too and declares no workspace, so only the
  // repository root says that its code may use the nested output.
  describe("a project nested in another one", () => {
    async function nested(files: Record<string, string>, extraConfig = ""): Promise<{ outer: string; root: string }> {
      const outer = mkdtempSync(join(SCRATCH, "verify-cleanup-outer-"));
      dirs.push(outer);
      for (const d of [".git", ".metaobjects", "src"]) mkdirSync(join(outer, d));
      writeFileSync(join(outer, "metaobjects.config.ts"), "export default {};\n");
      writeFileSync(join(outer, "package.json"), `{ "name": "outer" }\n`);
      const root = project(extraConfig, join(outer, "model", "shop"));
      for (const [file, text] of Object.entries(files)) writeFileSync(join(outer, file), text);
      expect((await capture(() => genCommand([], root))).code).toBe(0);
      return { outer, root };
    }
    const unused = async (root: string): Promise<string[]> =>
      cleanup(await json(root, RENDER)).filter((r) => r.rule === "unconsumed-generator").map((r) => r.construct);
    const USE = `import { x } from "../model/shop/src/generated/Customer.extra";\nexport const y = x;\n`;

    for (const [name, pkg] of [
      ["with no package.json", {}],
      ["with a package.json", { "model/shop/package.json": `{ "name": "shop" }\n` }],
    ] as const) {
      test(`${name}: the outer project's import is a use, and with none the advice stays`, async () => {
        const { outer, root } = await nested({ ...pkg, "src/app.ts": USE });
        expect(await unused(root)).not.toContain("extra");
        writeFileSync(join(outer, "src", "app.ts"), "export const y = 1;\n");
        expect(await unused(root)).toContain("extra");
      });
    }

    test("code beyond the repository root is not read", async () => {
      const { outer, root } = await nested({ "src/app.ts": USE });
      mkdirSync(join(root, ".git"));
      expect(await unused(root)).toContain("extra");
      rmSync(join(root, ".git"), { recursive: true });
      rmSync(join(outer, ".git"), { recursive: true });
      expect(await unused(root)).toContain("extra");
    });

    test("a computed import in the outer project advises nothing off until its printed entry is ignored", async () => {
      const load = { "src/load.ts": `export const load = (name: string) => import(name);\n` };
      const { root } = await nested(load);
      const blocked = await capture(() => verifyCommand(RENDER, root));
      expect(blocked.out).toContain(`{ path: "../../src/load.ts", reason:`);
      expect(blocked.out).not.toContain(`generatorsOff: ["extra"]`);
      writeConfig(root, `verify: { antiPatternIgnore: [{ path: "../../src/load.ts", reason: "loads fixtures only" }] },`);
      expect(await unused(root)).toContain("extra");
    });

    test("a retyped name in the outer project is not reported", async () => {
      const { root } = await nested({ "src/sql.ts": `export const t = "work_orders";\n` });
      expect(cleanup(await json(root, RENDER)).filter((r) => r.rule === "retyped-generated-name")).toEqual([]);
    });
  });

  // Output nested by package (src/generated/acme/shop/...): a consumer naming the files through a
  // recursive glob uses every file the glob can reach, so the category must not be advised off.
  test("a recursive or brace glob reaching nested output is a consumer; a glob that cannot reach it is not", async () => {
    for (const [glob, used] of [
      ["./src/generated/**/*.extra.ts", true],
      ["./src/generated/**/*.js", true],
      ["./src/generated/{acme,other}/**/*.extra.ts", true],
      ["./src/generated/**/*.routes.ts", false],
    ] as const) {
      const root = project();
      // "extra" writes into a package directory, as the shipped generators do under outputLayout "package".
      writeFileSync(
        join(root, "metaobjects.config.ts"),
        readFileSync(join(root, "metaobjects.config.ts"), "utf8").replace(`path: e.name + ".extra.ts"`, `path: "acme/shop/" + e.name + ".extra.ts"`),
      );
      await capture(() => genCommand([], root));
      expect(existsSync(join(root, "src", "generated", "acme", "shop", "Customer.extra.ts"))).toBe(true);
      writeFileSync(join(root, "src", "load.ts"), `export const modules = "${glob}";\n`);
      const rows = cleanup(await json(root, RENDER)).filter((r) => r.rule === "unconsumed-generator");
      if (used) expect(rows.map((r) => r.construct)).not.toContain("extra");
      else expect(rows.map((r) => r.construct)).toContain("extra");
    }
  });

  test("a computed dynamic import advises nothing off and says what it could not check", async () => {
    const root = project();
    await capture(() => genCommand([], root));
    writeFileSync(join(root, "src", "plugins.ts"), `export async function load(name: string) {\n  return import(name);\n}\n`);
    const rows = cleanup(await json(root, RENDER)).filter((r) => r.rule === "unconsumed-generator");
    expect(rows).toEqual([]);
    const { code, out } = await capture(() => verifyCommand(RENDER, root));
    expect(code).toBe(0);
    expect(out).not.toContain("generatorsOff: [");
    expect(out).toContain(`could not check whether anything uses generator categor(ies) "entity", "extra", "names"`);
    expect(out).toContain("src/plugins.ts:2 imports a computed path");
  });

  test("a dynamic import whose fixed part names the output directory is a consumer, not a blocker", async () => {
    const root = project();
    await capture(() => genCommand([], root));
    writeFileSync(join(root, "src", "lazy.ts"), "export const load = (n: string) => import(`./generated/${n}.extra`);\n");
    const { out } = await capture(() => verifyCommand(RENDER, root));
    expect(out).not.toContain(`generator "extra"`);
    expect(out).not.toContain("could not check");
  });

  test("a plain source root, a bare package subpath, or a non-glob string does not keep an unused category in use", async () => {
    const root = project();
    await capture(() => genCommand([], root));
    writeFileSync(
      join(root, "src", "app.ts"),
      `import s from "next/src";\nexport const alias = { "@": "./src" };\nexport const files = ["src"];\nexport const route = "./src/[id]/page.tsx";\nexport const bold = "**";\nexport const jsdoc = ["/**", "/*"];\n`,
    );
    const rows = cleanup(await json(root, RENDER)).filter((r) => r.rule === "unconsumed-generator");
    expect(rows.map((r) => r.construct)).toContain("extra");
  });

  test("a computed import whose fixed part is above the output advises nothing off", async () => {
    for (const specifier of ["../${name}", "./${name}", "../../src/${name}"]) {
      const root = project();
      await capture(() => genCommand([], root));
      mkdirSync(join(root, "src", "plugins"), { recursive: true });
      writeFileSync(join(root, "src", "plugins", "load.ts"), `export const load = (name: string) => import(\`${specifier}\`);\n`);
      const { out } = await capture(() => verifyCommand(RENDER, root));
      expect(out).toContain("src/plugins/load.ts:1 imports a computed path");
      expect(out).not.toContain("generatorsOff: [");
    }
  });

  test("the printed antiPatternIgnore entry clears a computed import", async () => {
    const root = project();
    await capture(() => genCommand([], root));
    mkdirSync(join(root, "scripts"), { recursive: true });
    writeFileSync(join(root, "scripts", "load.ts"), `export const load = (name: string) => import(name);\n`);
    const blocked = await capture(() => verifyCommand(RENDER, root));
    expect(blocked.out).toContain(`{ path: "scripts/load.ts", reason: "<why it cannot reach generated code>" }`);
    writeConfig(root, `verify: { antiPatternIgnore: [{ path: "scripts/load.ts", reason: "loads fixtures only" }] },`);
    const rows = cleanup(await json(root, RENDER)).filter((r) => r.rule === "unconsumed-generator");
    expect(rows.map((r) => r.construct)).toContain("extra");
  });

  test("an ignore entry scoped to another rule or construct does not clear a computed import or require", async () => {
    for (const [stmt, ignoreEntry] of [
      [`export const load = (name: string) => import(name);`, `{ path: "src/**", rule: "money-float", reason: "legacy" }`],
      [`export const load = (name: string) => require(name);`, `{ path: "src/**", rule: "hand-rolled-aggregate", reason: "legacy" }`],
      [`export const load = (name: string) => import(name);`, `{ path: "src/plugins/load.ts", construct: "work_orders", reason: "literal" }`],
    ] as const) {
      const root = project(`verify: { antiPatternIgnore: [${ignoreEntry}] },`);
      await capture(() => genCommand([], root));
      mkdirSync(join(root, "src", "plugins"), { recursive: true });
      writeFileSync(join(root, "src", "plugins", "load.ts"), `${stmt}\n`);
      const rows = cleanup(await json(root, RENDER)).filter((r) => r.rule === "unconsumed-generator");
      expect(rows).toEqual([]);
      const { out } = await capture(() => verifyCommand(RENDER, root));
      expect(out).toContain("could not check");
      expect(out).toContain("src/plugins/load.ts:1");
      expect(out).not.toContain("generatorsOff: [");
    }

    // An entry scoped to unconsumed-generator (with no construct) does clear the blocker.
    const root = project(`verify: { antiPatternIgnore: [{ path: "src/plugins/load.ts", rule: "unconsumed-generator", reason: "loads fixtures only" }] },`);
    await capture(() => genCommand([], root));
    mkdirSync(join(root, "src", "plugins"), { recursive: true });
    writeFileSync(join(root, "src", "plugins", "load.ts"), `export const load = (name: string) => import(name);\n`);
    const rows = cleanup(await json(root, RENDER)).filter((r) => r.rule === "unconsumed-generator");
    expect(rows.map((r) => r.construct)).toContain("extra");
  });

  test("a root-level ** glob credits nested generated files; an unreadable glob reports could not check", async () => {
    for (const [file, code, usedExtra, usedEntity] of [
      ["src/main.ts", `export const mods = import.meta.glob("./**/*.extra.ts");\n`, true, false],
      ["src/sub/loader.ts", `export const mods = import.meta.glob("../**/*.extra.ts");\n`, true, false],
      ["drizzle.config.ts", `export default { schema: "./src/**/*.ts" };\n`, true, true],
      ["drizzle.config.ts", `export default { schema: "**/*.extra.ts" };\n`, true, false],
      ["drizzle.config.ts", `export default { schema: "src/**" };\n`, true, true],
      ["src/main.ts", `export const mods = import.meta.glob("./**/*.routes.ts");\n`, false, false],
    ] as const) {
      const root = project();
      writeFileSync(
        join(root, "metaobjects.config.ts"),
        readFileSync(join(root, "metaobjects.config.ts"), "utf8").replace(`path: e.name + ".extra.ts"`, `path: "acme/shop/" + e.name + ".extra.ts"`),
      );
      await capture(() => genCommand([], root));
      mkdirSync(join(root, file.split("/").slice(0, -1).join("/") || "."), { recursive: true });
      writeFileSync(join(root, file), code);
      const unconsumed = cleanup(await json(root, RENDER)).filter((r) => r.rule === "unconsumed-generator").map((r) => r.construct);
      if (usedExtra) expect(unconsumed).not.toContain("extra");
      else expect(unconsumed).toContain("extra");
      if (usedEntity) expect(unconsumed).not.toContain("entity");
      else expect(unconsumed).toContain("entity");
    }

    // A glob whose reach cannot be decided reports "could not check", never "turn off" —
    // including when whitespace sits inside braces or an extglob.
    for (const pattern of [
      "./src/**/!(*.test).ts",
      "./src/{a,{b,c}}/**/*.ts",
      "./src/**/*.(ts|tsx)",
      "./src/{a, {b,c}}/**/*.ts",
      "./src/**/@(WorkOrder | Customer).extra.ts",
    ]) {
      const root = project();
      await capture(() => genCommand([], root));
      writeFileSync(join(root, "src", "load.ts"), `export const glob = "${pattern}";\n`);
      const rows = cleanup(await json(root, RENDER)).filter((r) => r.rule === "unconsumed-generator");
      expect(rows).toEqual([]);
      const { out } = await capture(() => verifyCommand(RENDER, root));
      expect(out).toContain("could not check");
      expect(out).toContain("src/load.ts:1");
      expect(out).not.toContain("generatorsOff: [");
    }

    // A space in the fixed folder prefix of an unreadable glob still reports "could not check".
    for (const pattern of ["./src/Admin Panel/**/[A-Z]*.ts", "./src/Admin Panel/generated/!(*.test).ts"]) {
      const root = project();
      writeFileSync(
        join(root, "metaobjects.config.ts"),
        readFileSync(join(root, "metaobjects.config.ts"), "utf8").replace(`outDir: "src/generated"`, `outDir: "src/Admin Panel/generated"`),
      );
      await capture(() => genCommand([], root));
      writeFileSync(join(root, "src", "load.ts"), `export const glob = "${pattern}";\n`);
      const rows = cleanup(await json(root, RENDER)).filter((r) => r.rule === "unconsumed-generator");
      expect(rows).toEqual([]);
      const { out } = await capture(() => verifyCommand(RENDER, root));
      expect(out).toContain("could not check");
      expect(out).toContain("src/load.ts:1");
      expect(out).not.toContain("generatorsOff: [");
    }
  });

  test("literal glob characters and prose strings do not report could not check", async () => {
    const root = project();
    await capture(() => genCommand([], root));
    const strings = [
      "./src/**/+page.svelte",
      "./src/**/(marketing)/*.tsx",
      "./src/**/@types/*.ts",
      "Usage: foo [options] <file/dir> --flag=*",
      "Are you sure? / yes (y)",
      "/^[0-9a-f]{8}-[0-9a-f]{4}$/",
    ];
    writeFileSync(join(root, "src", "app.ts"), `export const strings = ${JSON.stringify(strings)};\n`);
    writeFileSync(join(root, "src", "quote.ts"), "export const quote = (raw: string) => `'${raw.replace(/'/g, \"''\")}'`;\n");
    const rows = cleanup(await json(root, RENDER)).filter((r) => r.rule === "unconsumed-generator");
    expect(rows.map((r) => r.construct)).toContain("extra");
    const { out } = await capture(() => verifyCommand(RENDER, root));
    expect(out).not.toContain("could not check");
  });

  test("turning the category off stops the finding and the next gen removes its files", async () => {
    const root = project();
    await capture(() => genCommand([], root));
    writeFileSync(join(root, "src", "app.ts"), `import { WorkOrderNames } from "./generated/WorkOrder.names";\nexport const t = WorkOrderNames;\n`);
    writeConfig(root, `generatorsOff: ["extra"],`);
    const { out } = await capture(() => genCommand([], root));
    expect(out).toContain("generatorsOff: extra is off");
    expect(existsSync(join(root, "src", "generated", "WorkOrder.extra.ts"))).toBe(false);
    expect(cleanup(await json(root, RENDER)).filter((r) => r.rule === "unconsumed-generator")).toEqual([]);
    // And back on: every file is written again.
    writeConfig(root, "");
    await capture(() => genCommand([], root));
    expect(existsSync(join(root, "src", "generated", "WorkOrder.extra.ts"))).toBe(true);
  });

  test("meta gen --list marks an off category OFF and not WIRED", async () => {
    const root = project(`generatorsOff: ["names"],`);
    const { out } = await capture(() => genCommand(["--list"], root));
    const namesLine = out.split("\n").find((l) => /^\s+names\b/.test(l)) ?? "";
    expect(namesLine).toContain("OFF (generatorsOff)");
    expect(namesLine).not.toContain("WIRED");
  });
});

describe("owned copies identical to the shipped generator", () => {
  test("each one is named with the package import that replaces it", async () => {
    const root = project();
    await capture(() => genCommand([], root));
    await capture(() => ejectCommand(["entity"], root, "text"));
    const rows = cleanup(await json(root, RENDER)).filter((r) => r.rule === "stock-generator-copy");
    expect(rows.map((r) => [r.construct, r.file])).toEqual([["entity", "codegen/generators/entity.ts"]]);
    const { out } = await capture(() => verifyCommand(RENDER, root));
    expect(out).toContain(`import { entityFile } from "@metaobjectsdev/codegen-ts/generators";`);
    expect(out).toContain("meta eject --undo");
  });
});

describe("retyped generated names", () => {
  test("a literal equal to a generated physical name, in a file that does not import it, is named with the constant", async () => {
    const root = project();
    await capture(() => genCommand([], root));
    writeFileSync(join(root, "src", "repo.ts"), `export const q = db.from("work_orders").select("customer_ref");\n// "customers" in a comment is not a literal finding\nexport const n = "id";\n`);
    const rows = cleanup(await json(root, RENDER)).filter((r) => r.rule === "retyped-generated-name");
    expect(rows.map((r) => r.construct).sort()).toEqual(["customer_ref", "work_orders"]);
    expect(rows[0]!.file).toBe("src/repo.ts");
    const { out } = await capture(() => verifyCommand(RENDER, root));
    expect(out).toContain("WorkOrderNames.fields.customerRef.column");
    expect(out).toContain("WorkOrderNames.sources.primary.table");
  });

  test("a column an entity declares on top of an extended base is still known", async () => {
    const root = project();
    writeFileSync(join(root, "metaobjects", "meta.base.json"), JSON.stringify({ "metadata.root": {
      package: "acme::shop",
      children: [
        { "object.entity": { name: "Tenanted", abstract: true, children: [
          { "field.string": { name: "tenantRef", "@column": "tenant_ref" } },
        ] } },
        { "object.entity": { name: "Invoice", extends: "Tenanted", children: [
          { "source.rdb": { "@table": "shop_invoices" } },
          { "field.long": { name: "id" } },
          { "field.string": { name: "dueOn", "@column": "due_on" } },
          { "identity.primary": { name: "pk", "@fields": ["id"] } },
        ] } },
      ],
    } }), "utf8");
    expect((await capture(() => genCommand([], root))).code).toBe(0);
    writeFileSync(join(root, "src", "repo.ts"), `export const q = ["due_on", "tenant_ref"];\n`);
    const rows = cleanup(await json(root, RENDER)).filter((r) => r.rule === "retyped-generated-name");
    expect(rows.map((r) => r.construct).sort()).toEqual(["due_on", "tenant_ref"]);
  });

  test("ignore globs and migrations are not scanned", async () => {
    const root = project(`verify: { antiPatternIgnore: ["vendor"] },`);
    await capture(() => genCommand([], root));
    for (const dir of ["vendor", "db/migrations"]) {
      mkdirSync(join(root, dir), { recursive: true });
      writeFileSync(join(root, dir, "a.ts"), `export const t = "work_orders";\n`);
    }
    expect(cleanup(await json(root, RENDER)).filter((r) => r.rule === "retyped-generated-name")).toEqual([]);
  });

  test("a file that imports the names module is not flagged", async () => {
    const root = project();
    await capture(() => genCommand([], root));
    writeFileSync(join(root, "src", "repo.ts"), `import { WorkOrderNames } from "./generated/WorkOrder.names";\nexport const q = ["work_orders", WorkOrderNames];\n`);
    expect(cleanup(await json(root, RENDER)).filter((r) => r.rule === "retyped-generated-name")).toEqual([]);
  });

  test("string literals in type positions are not flagged", async () => {
    const root = project();
    await capture(() => genCommand([], root));
    writeFileSync(
      join(root, "src", "types.ts"),
      [
        `export interface WorkOrderRow { work_orders: string; customer_ref: string; other: number }`,
        `export type Summary = Pick<WorkOrderRow, "customer_ref" | "work_orders">;`,
        `export type Narrow = Omit<WorkOrderRow, "customer_ref">;`,
        `export type Mapped = Record<"customer_ref" | "work_orders", string>;`,
        `export type Direct = WorkOrderRow["customer_ref"];`,
        `export function format(row: Pick<WorkOrderRow, "customer_ref">): Pick<WorkOrderRow, "customer_ref"> {`,
        `  const subset = row as Pick<WorkOrderRow, "customer_ref">;`,
        `  return subset;`,
        `}`,
        `export const set = new Set<"customer_ref" | "other">();`,
      ].join("\n") + "\n",
    );
    expect(cleanup(await json(root, RENDER)).filter((r) => r.rule === "retyped-generated-name")).toEqual([]);
  });

  test("members of an unrelated union and comparisons/assignments of that union are not flagged, while a query literal in the same file still is", async () => {
    const root = project();
    await capture(() => genCommand([], root));
    writeFileSync(
      join(root, "src", "proofs.ts"),
      [
        `export type ProofKind = "cleanup_log" | "customer_ref";`,
        `export interface Proof { kind: ProofKind; detail: string }`,
        `export type TaggedProof =`,
        `  | { tag: "cleanup_log"; path: string }`,
        `  | { tag: "work_orders"; count: number };`,
        `export function describeKind(kind: ProofKind): string {`,
        `  if (kind === "customer_ref") return "ref";`,
        `  switch (kind) {`,
        `    case "customer_ref": return "ref";`,
        `    default: return "log";`,
        `  }`,
        `}`,
        `export function defaultKind(flag: boolean): ProofKind {`,
        `  const chosen: ProofKind = flag ? "customer_ref" : "cleanup_log";`,
        `  return flag ? "customer_ref" : chosen;`,
        `}`,
        `export function makeProof(proof: Proof): Proof {`,
        `  let k: ProofKind = "cleanup_log";`,
        `  k = "customer_ref";`,
        `  if (proof.kind !== "customer_ref") return { kind: "customer_ref", detail: k };`,
        `  return proof;`,
        `}`,
        `export const list: ProofKind[] = ["cleanup_log", "customer_ref"];`,
        `export const tagged: TaggedProof = { tag: "work_orders", count: 1 };`,
        `// A really retyped column name in a query value position must still be caught:`,
        `export const query = (db: { select: (c: string) => unknown }) => db.select("customer_ref");`,
      ].join("\n") + "\n",
    );
    const rows = cleanup(await json(root, RENDER)).filter((r) => r.rule === "retyped-generated-name");
    expect(rows).toHaveLength(1);
    expect(rows[0]!.construct).toBe("customer_ref");
    expect(rows[0]!.file).toBe("src/proofs.ts");
  });

  test("the names reader collects physical names, and skips lowercase single words", () => {
    const text = `export const WorkOrderNames = {
  type: "object",
  name: "WorkOrder",
  sources: { primary: { type: "source", subType: "rdb", kind: "table", table: "work_orders" } },
  fields: { id: { name: "id", column: "id" }, dueOn: { name: "dueOn", column: "due_on" }, notes: { name: "notes", column: "notes" } },
  indexes: {},
} as const;`;
    expect(exportedNameStrings(text, false)).toEqual([
      { value: "work_orders", path: "WorkOrderNames.sources.primary.table" },
      { value: "due_on", path: "WorkOrderNames.fields.dueOn.column" },
    ]);
    const rules = `export const Permissions = ["acme::purchasing.decide"] as const;
export const OrderCommands = { submit: { lifecycle: "status", permission: "acme::shop.Order.submit" } } as const;`;
    expect(exportedNameStrings(rules, true)).toEqual([
      { value: "acme::purchasing.decide", path: "Permissions[0]" },
      { value: "acme::shop.Order.submit", path: "OrderCommands.submit.permission" },
    ]);
  });
});

describe("declines and the baseline", () => {
  test("an object entry with a reason declines; one without is refused by name and declines nothing", async () => {
    const root = project(`verify: { antiPatternIgnore: [
    { rule: "unconsumed-generator", construct: "extra", reason: "a consumer lands in the next change" },
    { rule: "unconsumed-generator", construct: "names" },
  ] },`);
    await capture(() => genCommand([], root));
    const { out } = await capture(() => verifyCommand(RENDER, root));
    expect(out).toContain("has no reason, so it declines nothing");
    expect(out).toContain("1 advisory finding(s) declined with a reason");
    const rows = cleanup(await json(root, RENDER)).filter((r) => r.rule === "unconsumed-generator");
    // "extra" is declined with its reason; "names" (no reason) and "entity" (nothing imports it) remain.
    expect(rows.map((r) => r.construct)).toEqual(["entity", "names"]);
  });

  test("--new-only reports only findings beyond the committed baseline; the baseline is written once", async () => {
    const root = project();
    await capture(() => genCommand([], root));
    writeFileSync(join(root, "src", "repo.ts"), `export const t = "work_orders";\n`);
    const first = await capture(() => verifyCommand([...RENDER, "--write-advisory-baseline"], root));
    expect(first.out).toContain("written to");
    const path = join(root, ".metaobjects", "advisory-baseline.json");
    const mtime = statSync(path).mtimeMs;
    const again = await capture(() => verifyCommand([...RENDER, "--write-advisory-baseline"], root));
    expect(again.out).toContain("already in");
    expect(statSync(path).mtimeMs).toBe(mtime);

    expect(cleanup(await json(root, [...RENDER, "--new-only"]))).toEqual([]);
    // A new literal is new; the old one, moved to another line, is not.
    writeFileSync(join(root, "src", "repo.ts"), `\n\nexport const t = "work_orders";\nexport const c = "customer_ref";\n`);
    const fresh = cleanup(await json(root, [...RENDER, "--new-only"]));
    expect(fresh.map((r) => r.construct)).toEqual(["customer_ref"]);
    const text = await capture(() => verifyCommand([...RENDER, "--new-only"], root));
    expect(text.out).toContain("already in .metaobjects/advisory-baseline.json, not listed (--new-only)");
  });

  test("--new-only with no baseline says every finding is new", async () => {
    const root = project();
    const { out } = await capture(() => verifyCommand([...RENDER, "--new-only"], root));
    expect(out).toContain("so every advisory finding is new");
  });

  test("the baseline is stable, line-free and counts repeats", () => {
    const rows = [
      { file: "b.ts", line: 9, rule: "r", construct: "X", message: "" },
      { file: "a.ts", line: 3, rule: "r", construct: "X", message: "" },
      { file: "a.ts", line: 5, rule: "r", construct: "X", message: "" },
    ];
    expect(renderBaseline(rows)).toBe(renderBaseline([...rows].reverse()));
    expect(baselineOf(rows)).toEqual([
      { rule: "r", file: "a.ts", construct: "X", count: 2 },
      { rule: "r", file: "b.ts", construct: "X", count: 1 },
    ]);
    const more = [...rows, { file: "a.ts", line: 7, rule: "r", construct: "X", message: "" }];
    expect(rowsBeyondBaseline(more, baselineOf(rows))).toEqual({ fresh: [more[3]!], known: 3 });
  });

  test("a path-only decline matches by glob", () => {
    const parsed = parseAdvisoryIgnore(["vendor/**", { path: "src/legacy/**", reason: "frozen" }]);
    expect(parsed.globs).toEqual(["vendor/**"]);
    const rows = [
      { file: "src/legacy/a.ts", line: 1, rule: "r", construct: "X", message: "" },
      { file: "src/b.ts", line: 1, rule: "r", construct: "X", message: "" },
    ];
    expect(applyDeclines(rows, parsed)).toEqual({ kept: [rows[1]!], declined: 1 });
  });
});
