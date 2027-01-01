// Shared conformance runner for `fixtures/call-only-api-conformance/cases.json`:
// `service`, `service-routes` and `service-routes-hono` skip an `api.operational` ONLY when all
// three hold: (1) it comes from an imported or library package, (2) no own app names it in
// `@provides`, and (3) an own app declares it calls it via `grant.api`. When skipped, one warning
// line names the API and why. Every other API (shared contract packages imported by a server, own
// APIs in models with `system.software`) keeps its routes unchanged. `api-client` keeps all APIs.
import { describe, expect, test } from "bun:test";
import { proveTogether } from "@metaobjectsdev/conformance/proof";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { InMemoryStringSource, loadUris, MetaDataLoader } from "@metaobjectsdev/metadata";
import type { LibraryManifest } from "@metaobjectsdev/metadata/library";
import {
  apiClientFile,
  contractTypes,
  entityFile,
  serviceFile,
  serviceRoutesFile,
  serviceRoutesHonoFile,
} from "../src/generators/index.js";
import { serviceFile as refServiceFile } from "../src/reference/service.js";
import { serviceRoutesFile as refServiceRoutesFile } from "../src/reference/service-routes.js";
import { serviceRoutesHonoFile as refServiceRoutesHonoFile } from "../src/reference/service-routes-hono.js";
import { defineConfig, runGen } from "../src/index.js";
import { securityTestPlan } from "../src/security-tests-walk.js";
import { serviceModelOf } from "../src/service-walk.js";
import { makeScratchDir, removeTree } from "../src/scratch-dir.js";

const FIXTURE_DIR = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
  "..",
  "..",
  "fixtures",
  "call-only-api-conformance",
);

interface CaseSpec {
  readonly name: string;
  readonly description: string;
  readonly files: readonly string[];
  readonly importedPackages: readonly string[];
  readonly expectedOperations: readonly string[];
  readonly expectedSkippedApis: readonly string[];
}

const CORPUS = JSON.parse(readFileSync(join(FIXTURE_DIR, "cases.json"), "utf8")) as {
  readonly cases: readonly CaseSpec[];
};

async function loadCase(c: CaseSpec) {
  const uris = c.files.map((f) => pathToFileURL(join(FIXTURE_DIR, f)).href);
  const res = await loadUris(uris);
  expect(res.errors.map((e) => e.message)).toEqual([]);
  res.root.importedPackages = new Set(c.importedPackages);
  return res.root;
}

describe("call-only-api-conformance (shared corpus)", () => {
  const proved = proveTogether("call-only-api-conformance", CORPUS.cases.length);
  for (const c of CORPUS.cases) {
    test(`${c.name}: ${c.description}`, async () => {
      const root = await loadCase(c);
      const walkWarnings: string[] = [];
      const pkgs = serviceModelOf(root, {
        skipRuntimeLibraryOperations: true,
        skipCallOnlyApis: true,
        warn: (msg) => walkWarnings.push(msg),
      });
      const ops = pkgs.flatMap((p) => p.operations.map((o) => o.name)).sort();
      expect(ops).toEqual([...c.expectedOperations].sort());
      if (c.expectedOperations.length === 0) {
        expect(securityTestPlan(root, { surface: "all" }).routes).toEqual([]);
        expect(securityTestPlan(root, { surface: "service" }).routes).toEqual([]);
      }

      const dir = makeScratchDir(`call-only-${c.name}-`);
      try {
        const res = await runGen({
          config: defineConfig({
            outDir: "gen",
            extStyle: "js",
            dialect: "postgres",
            outputLayout: "package",
            apiPrefix: "/api",
            generators: [
              entityFile(),
              contractTypes(),
              serviceFile(),
              serviceRoutesFile(),
              serviceRoutesHonoFile(),
              apiClientFile(),
            ],
          }),
          metadata: root,
          projectRoot: dir,
          dryRun: true,
        });
        const out = join(dir, "gen");
        const emitted = [...(res.rendered?.keys() ?? [])].map((p) => p.slice(out.length + 1)).sort();
        const refRes = await runGen({
          config: defineConfig({
            outDir: "gen",
            extStyle: "js",
            dialect: "postgres",
            outputLayout: "package",
            apiPrefix: "/api",
            generators: [
              entityFile(),
              contractTypes(),
              refServiceFile(),
              refServiceRoutesFile(),
              refServiceRoutesHonoFile(),
              apiClientFile(),
            ],
          }),
          metadata: root,
          projectRoot: dir,
          dryRun: true,
        });
        expect([...(refRes.rendered?.keys() ?? [])].map((p) => p.slice(out.length + 1)).sort()).toEqual(emitted);

        if (c.expectedOperations.length === 0) {
          expect(emitted.filter((p) => p.includes("/service/") || p.includes("/transport/"))).toEqual([]);
        } else {
          for (const op of c.expectedOperations) {
            expect(emitted.some((p) => p.endsWith(`/service/${op}.ts`))).toBe(true);
          }
          expect(emitted.some((p) => p.endsWith("/transport/fastify.ts"))).toBe(true);
          expect(emitted.some((p) => p.endsWith("/transport/hono.ts"))).toBe(true);
        }

        // api-client is never suppressed by call-only filtering.
        expect(emitted.some((p) => p.includes("/client/"))).toBe(true);

        for (const apiKey of c.expectedSkippedApis) {
          expect(walkWarnings.some((w) => w.includes(apiKey))).toBe(true);
          expect(res.warnings.some((w) => w.includes(apiKey) && /grant\.api|call/i.test(w))).toBe(true);
        }
        if (c.expectedSkippedApis.length === 0) {
          expect(walkWarnings).toEqual([]);
        }
        proved();
      } finally {
        removeTree(dir);
      }
    });
  }

  test("library package API called via grant.api and not provided is skipped with one warning line", async () => {
    const libDoc = {
      "metadata.root": {
        package: "vendor::mail",
        children: [
          { "object.value": { name: "SendReq", children: [{ "field.string": { name: "to", "@required": true } }] } },
          {
            "api.operational": {
              name: "MailApi",
              children: [
                {
                  "operation.command": {
                    name: "sendMail",
                    "@inputRef": "SendReq",
                    "@public": true,
                    children: [{ "binding.rest": { name: "http", "@method": "POST", "@path": "/emails" } }],
                  },
                },
              ],
            },
          },
        ],
      },
    };
    const appDoc = {
      "metadata.root": {
        package: "acme::app",
        children: [
          {
            "system.software": {
              name: "MyApp",
              children: [
                {
                  "role.service": {
                    name: "workerRole",
                    children: [{ "grant.api": { name: "callMail", "@api": "vendor::mail::MailApi" } }],
                  },
                },
                { "app.service": { name: "worker", "@runsAs": "workerRole" } },
              ],
            },
          },
        ],
      },
    };
    const loaded = await new MetaDataLoader({ strict: true }).load([
      new InMemoryStringSource(JSON.stringify(libDoc), { id: "lib.json" }),
      new InMemoryStringSource(JSON.stringify(appDoc), { id: "app.json" }),
    ]);
    expect(loaded.errors.map((e) => e.message)).toEqual([]);
    const fakeLibrary: LibraryManifest = {
      name: "mail",
      kind: "feature",
      stability: "preview",
      since: "1.4.0",
      description: "mail vendor api",
      packages: ["vendor::mail"],
      layers: { "": { refs: [], description: "core" } },
      generators: [],
    };
    const warnings: string[] = [];
    const pkgs = serviceModelOf(loaded.root, {
      libraries: [fakeLibrary],
      skipRuntimeLibraryOperations: true,
      skipCallOnlyApis: true,
      warn: (m) => warnings.push(m),
    });
    expect(pkgs).toEqual([]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("vendor::mail::MailApi");
  });
});
