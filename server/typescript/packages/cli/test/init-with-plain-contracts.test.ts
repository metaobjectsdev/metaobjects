/** `meta init --with-plain-contracts`: the scaffold of a project that ships no added dependency. */
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { genCommand } from "../src/commands/gen.js";
import { init, initCommand } from "../src/commands/init.js";
import { verifyCommand } from "../src/commands/verify.js";

// Inside the package, so the scaffolded config resolves the workspace's own packages (see init.test.ts).
const TMP_ROOT = join(import.meta.dirname, "fixtures", "__tmp__");
const dirs: string[] = [];
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

function projectDir(manifest?: Record<string, unknown>): string {
  mkdirSync(TMP_ROOT, { recursive: true });
  const dir = mkdtempSync(join(TMP_ROOT, "plain-contracts-"));
  dirs.push(dir);
  if (manifest !== undefined) writeFileSync(join(dir, "package.json"), JSON.stringify(manifest, null, 2) + "\n");
  return dir;
}

const MODEL = JSON.stringify({
  "metadata.root": {
    package: "acme::shop",
    children: [
      { "object.entity": { name: "Item", children: [
        { "source.rdb": { "@table": "items" } },
        { "field.long": { name: "id" } },
        { "field.string": { name: "title", "@required": true, "@maxLength": 20 } },
        { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
      ] } },
      { "object.value": { name: "Money", children: [{ "field.int": { name: "cents", "@required": true } }] } },
    ],
  },
});

async function scaffolded(): Promise<string> {
  const dir = projectDir({ name: "probe", type: "module" });
  await init({ cwd: dir, withPlainContracts: true, quiet: true });
  mkdirSync(join(dir, "metaobjects"), { recursive: true });
  writeFileSync(join(dir, "metaobjects", "meta.shop.json"), MODEL);
  expect(await genCommand([], dir)).toBe(0);
  return dir;
}

const generatedIn = (dir: string): string[] =>
  (readdirSync(join(dir, "src", "contracts"), { recursive: true }) as string[]).filter((f) => f.endsWith(".ts"));

async function captured(run: () => Promise<number>): Promise<{ code: number; out: string }> {
  const lines: string[] = [];
  const { log, error, warn } = console;
  const keep = (...a: unknown[]): void => { lines.push(a.map(String).join(" ")); };
  console.log = keep; console.error = keep; console.warn = keep;
  try {
    return { code: await run(), out: lines.join("\n") };
  } finally {
    Object.assign(console, { log, error, warn });
  }
}

const verifyCodegen = (dir: string) => captured(() => verifyCommand(["--codegen"], dir));

describe("meta init --with-plain-contracts", () => {
  test("declares MetaObjects in devDependencies only, and no ORM, zod, runtime or driver", async () => {
    const dir = projectDir({ name: "probe", type: "module", dependencies: { left: "1.0.0" } });
    await init({ cwd: dir, withPlainContracts: true, quiet: true });
    const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    expect(pkg.dependencies).toEqual({ left: "1.0.0" });
    expect(Object.keys(pkg.devDependencies)).toEqual(["@metaobjectsdev/cli", "@metaobjectsdev/codegen-ts"]);
  });

  test("leaves a declared package where it is, and names one that ships", async () => {
    const dir = projectDir({
      name: "probe", type: "module",
      dependencies: { "@metaobjectsdev/cli": "1.0.0" },
      devDependencies: { "@metaobjectsdev/codegen-ts": "1.0.0" },
    });
    const result = await init({ cwd: dir, withPlainContracts: true, quiet: true });
    const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    expect(pkg.dependencies).toEqual({ "@metaobjectsdev/cli": "1.0.0" });
    expect(pkg.devDependencies).toEqual({ "@metaobjectsdev/codegen-ts": "1.0.0" });
    expect(result.warnings.join("\n")).toContain("Move it to devDependencies");
  });

  test("leaves an existing config alone and says what to add", async () => {
    const dir = projectDir({ name: "probe", type: "module" });
    writeFileSync(join(dir, "metaobjects.config.ts"), "export default {};\n");
    const result = await init({ cwd: dir, withPlainContracts: true, quiet: true });
    expect(readFileSync(join(dir, "metaobjects.config.ts"), "utf8")).toBe("export default {};\n");
    expect(result.warnings.join("\n")).toContain("runtime: false");
  });

  test.each(["--with-services", "--docs-only", "--config-only"])("refuses %s beside it, writing nothing", async (flag) => {
    const dir = projectDir();
    const { code, out } = await captured(() => initCommand(["--with-plain-contracts", flag], dir));
    expect(code).toBe(2);
    expect(out).toContain("--with-plain-contracts");
    expect(readdirSync(dir)).toEqual([]);
  });

  test("generates contracts that import no package, and verify passes", async () => {
    const dir = await scaffolded();
    const files = generatedIn(dir);
    expect(files.some((f) => f.endsWith("Item.plain.ts"))).toBe(true);
    expect(files.some((f) => f.endsWith("Money.plain.ts"))).toBe(true);
    expect(existsSync(join(dir, "src", "generated"))).toBe(false);
    // Every import, in any form, is of another generated file.
    for (const file of files) {
      const source = readFileSync(join(dir, "src", "contracts", file), "utf8");
      const imports = new Bun.Transpiler({ loader: "ts" }).scanImports(source).map((i) => i.path);
      expect(imports.filter((path) => !path.startsWith("."))).toEqual([]);
    }
    expect((await verifyCodegen(dir)).code).toBe(0);
  });

  test("--with-docs keeps both targets", async () => {
    const dir = projectDir({ name: "probe", type: "module" });
    await init({ cwd: dir, withPlainContracts: true, withDocs: true, quiet: true });
    const config = readFileSync(join(dir, "metaobjects.config.ts"), "utf8");
    expect(config).toContain('generators: [plainContracts({ target: "contracts" }), docsSiteFile(), apiDocsFile()]');
    expect(config.match(/targets:/g)?.length).toBe(1);
    expect(config).toContain("docs: {");
  });
});
