/**
 * `meta verify` — `WARN_ROUTES_UNGUARDED` when routes or service-routes are wired and `api.guard`
 * is absent from `.metaobjects/config.json` (ADR-0066 Amendment 1 §1).
 */
import { describe, test, expect, afterAll } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { verifyCommand } from "../src/commands/verify.js";
import { scanForUnguardedRoutes, WARN_ROUTES_UNGUARDED } from "../src/lib/routes-unguarded-advisory.js";
import {
  routesFile,
  routesFileHono,
  serviceRoutesFile,
  serviceRoutesHonoFile,
} from "@metaobjectsdev/codegen-ts/generators";

const SCRATCH = process.env.DEV_SCRATCH ?? tmpdir();
const dirs: string[] = [];
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

const MODEL = JSON.stringify({
  "metadata.root": {
    package: "acme::shop",
    children: [
      {
        "object.entity": {
          name: "Item",
          children: [
            { "source.rdb": { "@table": "items" } },
            { "field.long": { name: "id" } },
            { "field.string": { name: "name" } },
            { "identity.primary": { name: "pk", "@fields": ["id"] } },
          ],
        },
      },
    ],
  },
});

function project(
  generators: string,
  apiBlock?: Record<string, unknown>,
  extraConfig = "",
  extraImports = "",
): string {
  const root = mkdtempSync(join(SCRATCH, "verify-routes-unguarded-"));
  dirs.push(root);
  mkdirSync(join(root, "metaobjects"), { recursive: true });
  mkdirSync(join(root, ".metaobjects"), { recursive: true });
  writeFileSync(join(root, "metaobjects", "meta.shop.json"), MODEL, "utf8");
  writeFileSync(
    join(root, ".metaobjects", "config.json"),
    JSON.stringify({ schema_version: 1, ...(apiBlock !== undefined ? { api: apiBlock } : {}) }, null, 2) + "\n",
    "utf8",
  );
  writeFileSync(
    join(root, "metaobjects.config.ts"),
    `import { defineConfig } from "@metaobjectsdev/codegen-ts";
${extraImports ? `${extraImports}\n` : ""}export default defineConfig({
  outDir: ${JSON.stringify(join(root, "generated"))},
  dialect: "sqlite",
  extStyle: "none",
  generators: ${generators},
  ${extraConfig}
});
`,
  );
  return root;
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

describe("WARN_ROUTES_UNGUARDED (advisory)", () => {
  test("unit: fires for every routes or service-routes generator when api.guard is absent", () => {
    for (const gen of ["routes", "routes-hono", "service-routes", "service-routes-hono"]) {
      const findings = scanForUnguardedRoutes(undefined, ["entity", gen]);
      expect(findings).toHaveLength(1);
      expect(findings[0]!.construct).toBe("api.guard");
      expect(findings[0]!.message).toContain(WARN_ROUTES_UNGUARDED);
      expect(findings[0]!.message).toContain(gen);
    }
    for (const gen of [routesFile(), routesFileHono(), serviceRoutesFile(), serviceRoutesHonoFile()]) {
      const findings = scanForUnguardedRoutes(undefined, ["entity", gen.name]);
      expect(findings).toHaveLength(1);
      expect(findings[0]!.construct).toBe("api.guard");
      expect(findings[0]!.message).toContain(WARN_ROUTES_UNGUARDED);
      expect(findings[0]!.message).toContain(gen.name);
    }
  });

  test("unit: silent when api.guard is required or explicitly open, or when no route generator is wired", () => {
    expect(scanForUnguardedRoutes("required", ["routes", "service-routes"])).toEqual([]);
    expect(scanForUnguardedRoutes("open", ["routes", "service-routes"])).toEqual([]);
    expect(scanForUnguardedRoutes("required", [routesFile().name, routesFileHono().name])).toEqual([]);
    expect(scanForUnguardedRoutes("open", [routesFile().name, routesFileHono().name])).toEqual([]);
    expect(scanForUnguardedRoutes(undefined, ["entity", "queries", "service"])).toEqual([]);
  });

  test("verify emits WARN_ROUTES_UNGUARDED when routes is wired and api.guard is absent, and exits 0", async () => {
    const root = project(`["entity", "routes"]`);
    const { code, out } = await capture(() => verifyCommand(["--templates"], root));
    expect(code).toBe(0);
    expect(out).toContain(WARN_ROUTES_UNGUARDED);
    expect(out).toContain("routes");
  });

  test("verify emits WARN_ROUTES_UNGUARDED when routesFile() or routesFileHono() is wired and api.guard is absent, and exits 0", async () => {
    const imports = `import { entityFile, routesFile, routesFileHono } from "@metaobjectsdev/codegen-ts/generators";`;
    // verify scans the catalog's STABLE names (declaredGeneratorNames maps the packaged
    // factories onto "routes"/"routes-hono"), so the advisory names those; the unit test
    // above pins the implementation names ("routes-file"/"routes-file-hono") in the set.
    for (const [expr, expectedName] of [
      ["[entityFile(), routesFile()]", "routes"],
      ["[entityFile(), routesFileHono()]", "routes-hono"],
    ] as const) {
      const root = project(expr, undefined, "", imports);
      const { code, out } = await capture(() => verifyCommand(["--templates"], root));
      expect(code).toBe(0);
      expect(out).toContain(WARN_ROUTES_UNGUARDED);
      expect(out).toContain(`${expectedName} is wired`);
    }
  });

  test("verify is silent when routesFile() or routesFileHono() is wired and api.guard is required or open", async () => {
    const imports = `import { entityFile, routesFile, routesFileHono } from "@metaobjectsdev/codegen-ts/generators";`;
    for (const expr of ["[entityFile(), routesFile()]", "[entityFile(), routesFileHono()]"]) {
      for (const guard of ["required", "open"] as const) {
        const root = project(expr, { guard }, "", imports);
        const { code, out } = await capture(() => verifyCommand(["--templates"], root));
        expect(code).toBe(0);
        expect(out).not.toContain(WARN_ROUTES_UNGUARDED);
      }
    }
  });

  test("verify emits WARN_ROUTES_UNGUARDED in structured json payload when service-routes is wired", async () => {
    const root = project(`["entity", "contract-types", "service", "service-routes"]`);
    const lines: string[] = [];
    const log = console.log;
    const err = console.error;
    console.log = (...a: unknown[]) => { lines.push(a.map(String).join(" ")); };
    console.error = () => {};
    try {
      expect(await verifyCommand(["--templates"], root, undefined, "json")).toBe(0);
    } finally {
      console.log = log;
      console.error = err;
    }
    const payload = JSON.parse(lines.join("\n")) as { antiPatterns: { rows: { rule: string; construct: string }[] } };
    const rows = payload.antiPatterns.rows.filter((r) => r.rule === WARN_ROUTES_UNGUARDED);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.construct).toBe("api.guard");
  });

  test("verify is silent when api.guard is required or explicitly open", async () => {
    for (const guard of ["required", "open"] as const) {
      const root = project(`["entity", "routes"]`, { guard });
      const { code, out } = await capture(() => verifyCommand(["--templates"], root));
      expect(code).toBe(0);
      expect(out).not.toContain(WARN_ROUTES_UNGUARDED);
    }
  });

  test("verify is silent when no routes or service-routes generator is wired, or when turned off via generatorsOff", async () => {
    const entityOnly = project(`["entity"]`);
    const r1 = await capture(() => verifyCommand(["--templates"], entityOnly));
    expect(r1.code).toBe(0);
    expect(r1.out).not.toContain(WARN_ROUTES_UNGUARDED);

    const turnedOff = project(`["entity", "routes"]`, undefined, `generatorsOff: ["routes"],`);
    const r2 = await capture(() => verifyCommand(["--templates"], turnedOff));
    expect(r2.code).toBe(0);
    expect(r2.out).not.toContain(WARN_ROUTES_UNGUARDED);
  });
});
