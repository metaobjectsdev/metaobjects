/**
 * `meta init --server <port>` for a stack with no TypeScript server: the full scaffold writes a
 * TypeScript project (metaobjects.config.ts, codegen/generators/) that a Python, Java, Kotlin,
 * C# or Rust project never reads, so the Node CLI refuses it and names that port's own init.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { initCommand } from "../src/commands/init.js";

const dirs: string[] = [];
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

function emptyDir(): string {
  const root = process.env.DEV_SCRATCH ?? tmpdir();
  mkdirSync(root, { recursive: true });
  const dir = mkdtempSync(join(root, "init-non-ts-"));
  dirs.push(dir);
  return dir;
}

async function captured(fn: () => Promise<number>): Promise<{ code: number; err: string }> {
  const lines: string[] = [];
  const orig = console.error;
  console.error = (...a: unknown[]) => { lines.push(a.map(String).join(" ")); };
  try {
    return { code: await fn(), err: lines.join("\n") };
  } finally {
    console.error = orig;
  }
}

describe("meta init --server <non-TypeScript port>", () => {
  const cases: [string, string][] = [
    ["python", "metaobjects init"],
    ["java", "mvn metaobjects:init"],
    ["kotlin", "mvn metaobjects:init"],
    ["csharp", "dotnet meta init"],
    ["rust", "cargo meta init"],
  ];
  for (const [lang, native] of cases) {
    test(`--server ${lang} exits 2, writes nothing, and names '${native}' and --docs-only`, async () => {
      const dir = emptyDir();
      const { code, err } = await captured(() => initCommand(["--server", lang, "--quiet"], dir));
      expect(code).toBe(2);
      expect(err).toContain(native);
      expect(err).toContain(`meta init --docs-only --server ${lang}`);
      expect(readdirSync(dir)).toEqual([]);
    });
  }

  test("an alias resolves before the check (--server py names the Python init)", async () => {
    const dir = emptyDir();
    const { code, err } = await captured(() => initCommand(["--server", "py", "--quiet"], dir));
    expect(code).toBe(2);
    expect(err).toContain("metaobjects init");
    expect(existsSync(join(dir, "metaobjects.config.ts"))).toBe(false);
  });

  test("--docs-only stays open to a non-TypeScript stack", async () => {
    const dir = emptyDir();
    expect(await initCommand(["--docs-only", "--server", "python", "--quiet"], dir)).toBe(0);
    expect(existsSync(join(dir, "metaobjects.config.ts"))).toBe(false);
  });

  test("--config-only stays open to a non-TypeScript stack", async () => {
    const dir = emptyDir();
    expect(await initCommand(["--config-only", "--server", "java", "--quiet"], dir)).toBe(0);
    expect(existsSync(join(dir, ".metaobjects", "config.json"))).toBe(true);
    expect(existsSync(join(dir, "metaobjects.config.ts"))).toBe(false);
  });

  test("a stack that includes TypeScript still gets the full scaffold (--print-only)", async () => {
    const dir = emptyDir();
    expect(await initCommand(["--server", "typescript", "--server", "python", "--print-only", "--quiet"], dir)).toBe(0);
  });
});
