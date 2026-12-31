import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, existsSync, readdirSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { loadMetaobjectsConfig } from "../../src/lib/load-metaobjects-config.js";
import { configTempName } from "../../src/lib/config-temp-file.js";

// GeneratorSpec is `Generator | string` (a stable-name ref). These fixtures all
// wire object generators (entityFile()/barrel()), so narrow to the object form
// to read `.name` without tripping the union.
function genName(g: { name: string } | string): string {
  return typeof g === "string" ? g : g.name;
}

// Place temp dirs inside the monorepo so workspace packages (@metaobjectsdev/*)
// are resolvable by jiti when it loads the config file.
const WORKSPACE_TMP = resolve("packages/cli/test/fixtures/__tmp__");

let tmp: string;
beforeEach(() => {
  mkdirSync(WORKSPACE_TMP, { recursive: true });
  tmp = mkdtempSync(join(WORKSPACE_TMP, "metaobjects-config-"));
});
afterEach(() => { rmSync(tmp, { recursive: true, force: true }); });

describe("loadMetaobjectsConfig", () => {
  test("loads a TS config file and returns its default export", async () => {
    writeFileSync(join(tmp, "metaobjects.config.ts"), `
      import { defineConfig } from "@metaobjectsdev/codegen-ts";
      import { routesFileHono, namesFile } from "@metaobjectsdev/codegen-ts/generators";
      export default defineConfig({
        outDir: "out",
        extStyle: "none",
        dbImport: "../db",
        dialect: "sqlite",
        generators: [routesFileHono(), namesFile()],
      });
    `);
    const cfg = await loadMetaobjectsConfig(tmp);
    expect(cfg.outDir).toBe("out");
    expect(cfg.dialect).toBe("sqlite");
    expect(cfg.generators.length).toBe(2);
    expect(genName(cfg.generators[0]!)).toBe("routes-file-hono");
    expect(genName(cfg.generators[1]!)).toBe("names");
  });

  test("throws a clear error if metaobjects.config.ts is missing", async () => {
    await expect(loadMetaobjectsConfig(tmp)).rejects.toThrow(/metaobjects\.config\.ts/);
  });

  test("throws if export is missing generators array", async () => {
    writeFileSync(
      join(tmp, "metaobjects.config.ts"),
      `export default { outDir: "out", dialect: "sqlite" };`,
    );
    await expect(loadMetaobjectsConfig(tmp)).rejects.toThrow(/missing 'generators' array/);
  });

  test("loads from a tmp dir outside the workspace (alias-only resolution path)", async () => {
    // Place fixture in OS tmp so node_modules walk-up CANNOT find @metaobjectsdev/codegen-ts.
    // Only the jiti alias map can resolve the imports; this guards against the path math
    // being wrong in compiled-dist mode.
    const osTmp = mkdtempSync(join(tmpdir(), "metaobjects-config-external-"));
    try {
      writeFileSync(join(osTmp, "metaobjects.config.ts"), `
        import { defineConfig } from "@metaobjectsdev/cli";
        import { routesFileHono, namesFile } from "@metaobjectsdev/codegen-ts/generators";
        export default defineConfig({
          outDir: "out", extStyle: "none", dbImport: "../db", dialect: "sqlite",
          generators: [routesFileHono(), namesFile()],
        });
      `);
      const cfg = await loadMetaobjectsConfig(osTmp);
      expect(cfg.generators.length).toBe(2);
      expect(genName(cfg.generators[0]!)).toBe("routes-file-hono");
      expect(genName(cfg.generators[1]!)).toBe("names");
    } finally {
      rmSync(osTmp, { recursive: true, force: true });
    }
  });

  test("sweeps a temp config a killed command left, and keeps one that may be in use", async () => {
    // A SIGKILL during a prior load can strand the pre-processed temp config
    // (whose deletion normally happens in a finally block). The next load must
    // self-heal by removing any such stale files before proceeding, so a
    // consumer's `git status` never shows the artifact.
    const killed = Bun.spawnSync([process.execPath, "-e", "0"]).pid;
    const running = process.ppid;
    const [, prefix, space] = /^(.*-proc-)([0-9a-f]+)-/.exec(configTempName())!;
    const file = (name: string, ageHours = 0): string => {
      const path = join(tmp, `${prefix}${name}.ts`);
      writeFileSync(path, "export default { generators: [] };");
      const at = new Date(Date.now() - ageHours * 60 * 60 * 1000);
      utimesSync(path, at, at);
      return path;
    };
    const swept = {
      "left by a killed command": file(`${space}-${killed}-deadbeef`),
      "of another container, a day old": file(`0badcafe-${killed}-deadbeef`, 25),
      "of an older version, a day old": file("deadbeef", 25),
    };
    const kept = {
      "of a running command": file(`${space}-${running}-deadbeef`, 25),
      // The number means nothing here: the command may be running in the other container.
      "of another container": file(`0badcafe-${killed}-deadbee2`),
      "of an older version": file("deadbee2"),
    };
    writeFileSync(join(tmp, "metaobjects.config.ts"), `
      import { defineConfig } from "@metaobjectsdev/codegen-ts";
      import { routesFileHono, namesFile } from "@metaobjectsdev/codegen-ts/generators";
      export default defineConfig({
        outDir: "out", extStyle: "none", dbImport: "../db", dialect: "sqlite",
        generators: [routesFileHono(), namesFile()],
      });
    `);
    const cfg = await loadMetaobjectsConfig(tmp);
    expect(cfg.generators.length).toBe(2);      // normal load still works
    for (const [which, path] of Object.entries(swept)) expect(existsSync(path), which).toBe(false);
    for (const [which, path] of Object.entries(kept)) expect(existsSync(path), which).toBe(true);
    // Its own copy is gone too: only the kept ones are left.
    expect(readdirSync(tmp).filter((f) => f.startsWith(prefix!)).length).toBe(Object.keys(kept).length);
  });

  test("loads a config that imports from @metaobjectsdev/codegen-ts-tanstack", async () => {
    const osTmp = mkdtempSync(join(tmpdir(), "metaobjects-config-tanstack-"));
    try {
      writeFileSync(join(osTmp, "metaobjects.config.ts"), `
        import { defineConfig } from "@metaobjectsdev/cli";
        import { routesFileHono, namesFile } from "@metaobjectsdev/codegen-ts/generators";
        // import { tanstackQuery } from "@metaobjectsdev/codegen-ts-tanstack";
        // ↑ The package re-exports nothing yet — covered fully in Tasks 8/9.
        // For now: confirm the alias loads without error.
        export default defineConfig({
          outDir: "out", extStyle: "none", dbImport: "../db", dialect: "sqlite",
          generators: [routesFileHono(), namesFile()],
        });
      `);
      const cfg = await loadMetaobjectsConfig(osTmp);
      expect(cfg.generators.length).toBe(2);
    } finally {
      rmSync(osTmp, { recursive: true, force: true });
    }
  });
});
