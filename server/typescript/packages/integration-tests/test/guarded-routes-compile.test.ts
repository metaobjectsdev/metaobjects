// Guarded routes & service compile gate (ADR-0066 Amendment 1).
//
// Proves both sides under `api.guard: required`:
// 1. Positive: generated flat Fastify routes, flat Hono routes, routes index, service and service
//    transports compile with zero diagnostics in both `defaults` and `tsc --init` profiles when
//    valid `{ policy, getActor }` are supplied.
// 2. Negative: omitting `policy` or `getActor` on flat Fastify (`itemRoutes` and
//    `fastify.register(itemRoutes, ...)`), flat Hono (`registerItemRoutes`), `registerAllRoutes`,
//    `createAcmeCatalogService`, or the service transports MUST fail to compile.

import { describe, test, expect, setDefaultTimeout } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import {
  contractTypes,
  entityFile,
  routesFile,
  routesFileHono,
  serviceFile,
  serviceRoutesFile,
  serviceRoutesHonoFile,
} from "@metaobjectsdev/codegen-ts/generators";
import { defineConfig, runGen, type OutputLayout } from "@metaobjectsdev/codegen-ts";
import { applyNearestNaming, loadMetadataFile } from "../src/load-metadata.ts";

setDefaultTimeout(120_000);

const GEN_TMP = join(dirname(fileURLToPath(import.meta.url)), "..", ".gen-tmp");
mkdirSync(GEN_TMP, { recursive: true });

const GUARDED_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..", "..", "fixtures", "api-contract-conformance", "guarded");
const GUARDED_META = join(GUARDED_DIR, "meta.json");

const PROFILES: ReadonlyArray<readonly [string, ts.CompilerOptions]> = [
  ["defaults", { strict: true, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, skipLibCheck: true }],
  [
    "tsc --init",
    {
      module: ts.ModuleKind.NodeNext,
      moduleResolution: ts.ModuleResolutionKind.NodeNext,
      target: ts.ScriptTarget.ESNext,
      types: [],
      noUncheckedIndexedAccess: true,
      exactOptionalPropertyTypes: true,
      strict: true,
      verbatimModuleSyntax: true,
      isolatedModules: true,
      noUncheckedSideEffectImports: true,
      moduleDetection: ts.ModuleDetectionKind.Force,
      skipLibCheck: true,
    },
  ],
];

function emittedTs(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string): void => {
    for (const n of readdirSync(d)) {
      const f = join(d, n);
      if (statSync(f).isDirectory()) {
        if (n !== ".metaobjects") walk(f);
      } else if (/\.tsx?$/.test(n)) out.push(f);
    }
  };
  walk(dir);
  return out.sort();
}

function compileTree(dir: string, files: readonly string[], options: ts.CompilerOptions): string[] {
  const program = ts.createProgram([...files], { ...options, noEmit: true });
  return ts.getPreEmitDiagnostics(program).map((d) => {
    const where =
      d.file && d.start !== undefined
        ? `${d.file.fileName.slice(dir.length + 1)}:${d.file.getLineAndCharacterOfPosition(d.start).line + 1} `
        : "";
    return `${where}${ts.flattenDiagnosticMessageText(d.messageText, "\n")}`;
  });
}

async function generateGuardedTree(layout: OutputLayout): Promise<string> {
  const root = applyNearestNaming(await loadMetadataFile(GUARDED_META), GUARDED_DIR);
  const dir = mkdtempSync(join(GEN_TMP, `guarded-compile-${layout}-`));
  await runGen({
    config: defineConfig({
      outDir: dir,
      extStyle: "js",
      dbImport: "./db",
      dialect: "postgres",
      apiPrefix: "/api",
      outputLayout: layout,
      generators: [
        entityFile(),
        routesFile({ registerAll: true }),
        routesFileHono({ registerAll: true }),
        contractTypes(),
        serviceFile(),
        serviceRoutesFile(),
        serviceRoutesHonoFile(),
      ],
    }),
    metadata: root,
    projectRoot: dir,
  });
  writeFileSync(join(dir, "package.json"), JSON.stringify({ type: "module" }));
  writeFileSync(join(dir, "db.ts"), `export const db: any = {};\n`);
  return dir;
}

describe("guarded compile gate — positive (with policy and getActor)", () => {
  for (const layout of ["flat", "package"] as const satisfies readonly OutputLayout[]) {
    for (const [profile, options] of PROFILES) {
      test(`${layout} [${profile}]: flat Fastify, flat Hono, routes index, service and transports compile cleanly`, async () => {
        const dir = await generateGuardedTree(layout);
        try {
          const itemFastifySpec = layout === "flat" ? "./Item.routes.js" : "./acme/catalog/Item.routes.js";
          const itemHonoSpec = layout === "flat" ? "./Item.routes.hono.js" : "./acme/catalog/Item.routes.hono.js";
          writeFileSync(
            join(dir, "harness.ts"),
            `import Fastify from "fastify";
import { Hono } from "hono";
import { db } from "./db.js";
import { itemRoutes } from ${JSON.stringify(itemFastifySpec)};
import { registerItemRoutes } from ${JSON.stringify(itemHonoSpec)};
import { registerAllRoutes as registerAllFastify } from "./routes.index.js";
import { registerAllRoutes as registerAllHono } from "./routes.index.hono.js";
import { createCatalogService } from "./acme/catalog/service/index.js";
import { catalogServiceRoutes } from "./acme/catalog/transport/fastify.js";
import { catalogServiceHonoRoutes } from "./acme/catalog/transport/hono.js";

interface Actor { grants: string[]; }
const policy = { allows: (p: string, actor: Actor | undefined) => actor?.grants.includes(p) ?? false };

export async function mountAll() {
  const fastify = Fastify();
  const getFastifyActor = (): Actor | undefined => undefined;
  await fastify.register(itemRoutes, { policy, getActor: getFastifyActor });
  await itemRoutes(fastify, { policy, getActor: getFastifyActor });
  await registerAllFastify(fastify, { policy, getActor: getFastifyActor });

  const hono = new Hono();
  const getHonoActor = (): Actor | undefined => undefined;
  registerItemRoutes(hono, { db, policy, getActor: getHonoActor });
  registerAllHono(hono, { db, policy, getActor: getHonoActor });

  const service = createCatalogService({ db, policy });
  await fastify.register(catalogServiceRoutes, { service, getActor: getFastifyActor });
  catalogServiceHonoRoutes(hono, { service, getActor: getHonoActor });
}
`,
          );
          const diagnostics = compileTree(dir, emittedTs(dir), options);
          expect(diagnostics).toEqual([]);
        } finally {
          rmSync(dir, { recursive: true, force: true });
        }
      });
    }
  }
});

describe("guarded compile gate — negative (missing policy or getActor must fail to compile)", () => {
  const NEGATIVE_CASES: readonly { label: string; code: string; expectedText: RegExp }[] = [
    {
      label: "Fastify flat itemRoutes direct call without policy",
      code: `import Fastify from "fastify";
import { itemRoutes } from "./Item.routes.js";
const app = Fastify();
void itemRoutes(app, { getActor: () => undefined });
`,
      expectedText: /policy/,
    },
    {
      label: "Fastify app.register(itemRoutes, { getActor }) without policy",
      code: `import Fastify from "fastify";
import { itemRoutes } from "./Item.routes.js";
const app = Fastify();
void app.register(itemRoutes, { getActor: () => undefined });
`,
      expectedText: /policy|No overload matches/,
    },
    {
      label: "Fastify app.register(itemRoutes) with no options at all",
      code: `import Fastify from "fastify";
import { itemRoutes } from "./Item.routes.js";
const app = Fastify();
void app.register(itemRoutes);
`,
      expectedText: /not assignable|No overload matches/,
    },
    {
      label: "Fastify flat itemRoutes without getActor",
      code: `import Fastify from "fastify";
import { itemRoutes } from "./Item.routes.js";
const app = Fastify();
void itemRoutes(app, { policy: { allows: () => false } });
`,
      expectedText: /getActor/,
    },
    {
      label: "Hono flat registerItemRoutes without policy",
      code: `import { Hono } from "hono";
import { db } from "./db.js";
import { registerItemRoutes } from "./Item.routes.hono.js";
const app = new Hono();
registerItemRoutes(app, { db, getActor: () => undefined });
`,
      expectedText: /policy/,
    },
    {
      label: "Fastify registerAllRoutes without policy",
      code: `import Fastify from "fastify";
import { registerAllRoutes } from "./routes.index.js";
const app = Fastify();
void registerAllRoutes(app, { getActor: () => undefined });
`,
      expectedText: /policy/,
    },
    {
      label: "Service createCatalogService without policy",
      code: `import { db } from "./db.js";
import { createCatalogService } from "./acme/catalog/service/index.js";
createCatalogService({ db });
`,
      expectedText: /policy/,
    },
    {
      label: "Service Fastify transport without getActor",
      code: `import Fastify from "fastify";
import { db } from "./db.js";
import { createCatalogService } from "./acme/catalog/service/index.js";
import { catalogServiceRoutes } from "./acme/catalog/transport/fastify.js";
const app = Fastify();
const service = createCatalogService({ db, policy: { allows: () => false } });
void catalogServiceRoutes(app, { service });
`,
      expectedText: /getActor/,
    },
    {
      label: "Service Hono transport without getActor",
      code: `import { Hono } from "hono";
import { db } from "./db.js";
import { createCatalogService } from "./acme/catalog/service/index.js";
import { catalogServiceHonoRoutes } from "./acme/catalog/transport/hono.js";
const app = new Hono();
const service = createCatalogService({ db, policy: { allows: () => false } });
catalogServiceHonoRoutes(app, { service });
`,
      expectedText: /getActor/,
    },
  ];

  test("every missing-guard call fails TypeScript compilation with a readable diagnostic", async () => {
    const dir = await generateGuardedTree("flat");
    try {
      const baseFiles = emittedTs(dir);
      const options = PROFILES[0]![1];
      for (const c of NEGATIVE_CASES) {
        const probe = join(dir, "probe.ts");
        writeFileSync(probe, c.code);
        const diags = compileTree(dir, [...baseFiles, probe], options).filter((d) => d.startsWith("probe.ts:"));
        expect(diags.length, `${c.label} should fail to compile`).toBeGreaterThan(0);
        expect(diags.join("\n"), c.label).toMatch(c.expectedText);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
