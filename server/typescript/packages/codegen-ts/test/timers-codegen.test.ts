// Generated-code timers (`timers: { generate: true }` in `.metaobjects/config.json`):
//   1. Off (absent or false) produces byte-identical output across routes, services, queries,
//      AND across the committed example projects.
//   2. On emits timer hooks at the shared place in Fastify routes, Hono routes, services, and queries.

import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { drizzle } from "drizzle-orm/bun-sqlite";
import Fastify from "fastify";
import { InMemoryStringSource, MetaDataLoader, type MetaRoot } from "@metaobjectsdev/metadata";
import { librarySources } from "@metaobjectsdev/metadata/library";
import { mountTimersPageRoute, mountTimersRoute } from "@metaobjectsdev/runtime-ts/fastify";
import {
  contractTypes,
  entityFile,
  queriesFile,
  routesFile,
  routesFileHono,
  serviceFile,
  serviceRoutesFile,
  serviceRoutesHonoFile,
} from "../src/generators/index.js";
import { serviceFile as refServiceFile } from "../src/reference/service.js";
import { serviceRoutesFile as refServiceRoutesFile } from "../src/reference/service-routes.js";
import { serviceRoutesHonoFile as refServiceRoutesHonoFile } from "../src/reference/service-routes-hono.js";
import { defineConfig, runGen } from "../src/index.js";
import { screenActionsOf } from "../src/screen-actions.js";
import { screensPlacesModelOf, screenWordRecordRulesOf } from "../src/screens-places-walk.js";
import { makeScratchDir, removeTree } from "../src/scratch-dir.js";
import { proveCase } from "@metaobjectsdev/conformance/proof";

const MODEL_JSON = JSON.stringify({
  "metadata.root": {
    package: "acme::shipping",
    children: [
      {
        "object.entity": {
          name: "Shipment",
          children: [
            { "source.rdb": { "@table": "shipments" } },
            { "field.long": { name: "id" } },
            { "field.string": { name: "trackingCode", "@required": true } },
            {
              "field.enum": {
                name: "status",
                "@required": true,
                "@default": "draft",
                "@values": ["draft", "dispatched"],
                children: [
                  { "transition.action": { name: "dispatch", "@from": ["draft"], "@to": "dispatched", "@public": true } },
                ],
              },
            },
            { "identity.primary": { name: "pk", "@fields": ["id"] } },
          ],
        },
      },
      {
        "object.projection": {
          name: "ShipmentSummary",
          children: [
            { "source.rdb": { "@kind": "view", "@view": "shipment_summary" } },
            { "field.long": { name: "id", extends: "Shipment.id" } },
            { "identity.primary": { name: "pk", extends: "Shipment.pk" } },
            { "field.string": { name: "trackingCode", children: [{ "origin.passthrough": { "@from": "Shipment.trackingCode" } }] } },
          ],
        },
      },
      {
        "object.value": {
          name: "RateQuote",
          children: [
            { "field.double": { name: "amount" } },
          ],
        },
      },
      {
        "api.operational": {
          name: "Rates",
          children: [
            { "operation.query": { name: "rateLookup", "@outputRef": "RateQuote", "@public": true } },
          ],
        },
      },
    ],
  },
});

async function loadModel(timers?: { generate: boolean }): Promise<MetaRoot> {
  const loader = new MetaDataLoader({ strict: true });
  const res = await loader.load([new InMemoryStringSource(MODEL_JSON, { id: "timers-model.json" })]);
  expect(res.errors.map((e) => e.message)).toEqual([]);
  if (timers !== undefined) res.root.timers = timers;
  return res.root;
}

async function emitAll(timers?: { generate: boolean }): Promise<Map<string, string>> {
  const root = await loadModel(timers);
  const dir = makeScratchDir("mo-timers-gen-");
  try {
    const r = await runGen({
      config: defineConfig({
        outDir: "gen",
        outputLayout: "package",
        extStyle: "js",
        dialect: "sqlite",
        dbImport: "./db",
        generators: [
          entityFile(),
          contractTypes(),
          queriesFile(),
          routesFile(),
          routesFileHono(),
          serviceFile(),
        ],
      }),
      metadata: root,
      projectRoot: dir,
      dryRun: true,
    });
    const out = join(dir, "gen");
    return new Map(
      [...(r.rendered ?? new Map<string, string>())].map(([path, content]) => [
        path.slice(out.length + 1),
        content,
      ]),
    );
  } finally {
    removeTree(dir);
  }
}

describe("timers.generate in codegen-ts", () => {
  test("absent and generate:false emit byte-identical code with no timer references", async () => {
    const absent = await emitAll(undefined);
    const explicitOff = await emitAll({ generate: false });
    expect([...absent.keys()].sort()).toEqual([...explicitOff.keys()].sort());
    for (const [path, content] of absent) {
      expect(explicitOff.get(path)).toBe(content);
      expect(content).not.toContain("timerName");
      expect(content).not.toContain("@metaobjectsdev/runtime-ts/timers");
    }
  });

  test("generate:true wires timers into Fastify routes, Hono routes, services, and queries", async () => {
    const on = await emitAll({ generate: true });

    const fastifyRoute = on.get("acme/shipping/Shipment.routes.ts")!;
    expect(fastifyRoute).toContain('timerName: "acme::shipping::Shipment",');

    const fastifyProjRoute = on.get("acme/shipping/ShipmentSummary.routes.ts")!;
    expect(fastifyProjRoute).toContain('timerName: "acme::shipping::ShipmentSummary",');

    const honoRoute = on.get("acme/shipping/Shipment.routes.hono.ts")!;
    expect(honoRoute).toContain('timerName: "acme::shipping::Shipment",');

    const honoProjRoute = on.get("acme/shipping/ShipmentSummary.routes.hono.ts")!;
    expect(honoProjRoute).toContain('timerName: "acme::shipping::ShipmentSummary",');

    const svcList = on.get("acme/shipping/service/listShipments.ts")!;
    expect(svcList).toContain('{ name: "acme::shipping::Shipment", op: "list" }');

    const svcCreate = on.get("acme/shipping/service/createShipment.ts")!;
    expect(svcCreate).toContain('{ name: "acme::shipping::Shipment", op: "create" }');

    const svcTransition = on.get("acme/shipping/service/dispatchShipment.ts")!;
    expect(svcTransition).toContain('{ name: "acme::shipping::Shipment", op: "dispatch" }');

    const svcDeclared = on.get("acme/shipping/service/rateLookup.ts")!;
    expect(svcDeclared).toContain('{ name: "acme::shipping::Rates", op: "rateLookup" }');

    const queries = on.get("acme/shipping/Shipment.queries.ts")!;
    expect(queries).toContain('import { timed } from "@metaobjectsdev/runtime-ts/timers";');
    expect(queries).toContain('return timed("acme::shipping::Shipment", "findById", async () => {');
    expect(queries).toContain('return timed("acme::shipping::Shipment", "list", async () => {');
    expect(queries).toContain('return timed("acme::shipping::Shipment", "create", async () => {');
    expect(queries).toContain('return timed("acme::shipping::Shipment", "update", async () => {');
    expect(queries).toContain('return timed("acme::shipping::Shipment", "delete", async () => {');

    const projQueries = on.get("acme/shipping/ShipmentSummary.queries.ts")!;
    expect(projQueries).toContain('return timed("acme::shipping::ShipmentSummary", "findById", async () => {');
    expect(projQueries).toContain('return timed("acme::shipping::ShipmentSummary", "list", async () => {');
    proveCase("own/timers-data-access");
  });

  test("existing examples regenerate byte-identically when timers setting is absent", () => {
    const repoRoot = resolve(import.meta.dir, "../../../../..");
    const metaCli = resolve(repoRoot, "server/typescript/packages/cli/bin/meta.ts");

    const listFiles = (dir: string, base = dir): string[] => {
      if (!existsSync(dir)) return [];
      const out: string[] = [];
      for (const entry of readdirSync(dir)) {
        const full = join(dir, entry);
        if (statSync(full).isDirectory()) out.push(...listFiles(full, base));
        else out.push(relative(base, full));
      }
      return out.sort();
    };

    const cases = [
      {
        name: "showcase",
        src: resolve(repoRoot, "examples/showcase"),
        inputs: ["metaobjects", "templates", "codegen", "metaobjects.config.ts"],
        outRel: "generated/ts",
      },
      {
        name: "advanced-modeling",
        src: resolve(repoRoot, "examples/advanced-modeling"),
        inputs: ["metaobjects", "templates", "codegen", "metaobjects.config.ts", "src/views-provider.ts", "src/screens.tsx"],
        outRel: "src/generated",
      },
    ];

    for (const c of cases) {
      const tmp = mkdtempSync(join(tmpdir(), `mo-timers-byteid-${c.name}-`));
      try {
        for (const item of c.inputs) {
          const from = join(c.src, item);
          const to = join(tmp, item);
          mkdirSync(resolve(to, ".."), { recursive: true });
          cpSync(from, to, { recursive: true });
        }
        cpSync(join(c.src, ".metaobjects", "config.json"), join(tmp, ".metaobjects", "config.json"), { recursive: true });
        mkdirSync(join(tmp, "node_modules"), { recursive: true });

        const r = spawnSync("bun", [metaCli, "gen", "--cwd", tmp], {
          cwd: repoRoot,
          encoding: "utf8",
        });
        expect(r.status, `${c.name} gen failed: ${r.stderr}`).toBe(0);

        const freshDir = join(tmp, c.outRel);
        const committedDir = join(c.src, c.outRel);
        const freshFiles = listFiles(freshDir);
        const committedFiles = listFiles(committedDir);
        expect(freshFiles).toEqual(committedFiles);
        for (const rel of freshFiles) {
          expect(readFileSync(join(freshDir, rel), "utf8"), `${c.name}:${rel}`).toBe(
            readFileSync(join(committedDir, rel), "utf8"),
          );
        }
      } finally {
        rmSync(tmp, { recursive: true, force: true });
      }
    }
  }, 60_000);
});

describe("timers library runtime-served operations in service and transport generators", () => {
  test("skips unused service and transport files for libraries with runtime.typescript while keeping ai/db, audit/db, and ejected libraries", async () => {
    const loader = new MetaDataLoader({ strict: true });
    const withTimers = await loader.load([
      ...librarySources(["timers"]),
      new InMemoryStringSource(MODEL_JSON, { id: "app.json" }),
    ]);
    expect(withTimers.errors.map((e) => e.message)).toEqual([]);
    withTimers.root.timers = { generate: true };

    const dir = makeScratchDir("mo-timers-lib-");
    const refDir = makeScratchDir("mo-timers-lib-ref-");
    try {
      const makeCfg = (outDir: string, generators: ReturnType<typeof serviceFile>[]) =>
        defineConfig({ outDir, outputLayout: "package", extStyle: "js", dialect: "sqlite", apiPrefix: "/api", generators });

      const builtIn = await runGen({
        config: makeCfg("gen", [entityFile(), contractTypes(), serviceFile(), serviceRoutesFile(), serviceRoutesHonoFile()]),
        metadata: withTimers.root,
        projectRoot: dir,
        libraries: ["timers"],
        dryRun: true,
      });
      const reference = await runGen({
        config: makeCfg("gen", [
          entityFile(),
          contractTypes(),
          refServiceFile({ runtimeImport: "@metaobjectsdev/runtime-ts" }),
          refServiceRoutesFile({ runtimeImport: "@metaobjectsdev/runtime-ts" }),
          refServiceRoutesHonoFile({ runtimeImport: "@metaobjectsdev/runtime-ts" }),
        ]),
        metadata: withTimers.root,
        projectRoot: refDir,
        libraries: ["timers"],
        dryRun: true,
      });

      const relPaths = (rendered: ReadonlyMap<string, string> | undefined, rootDir: string) => {
        const out = join(rootDir, "gen");
        return [...(rendered ?? new Map<string, string>()).keys()].map((p) => p.slice(out.length + 1)).sort();
      };
      const builtInPaths = relPaths(builtIn.rendered, dir);
      const refPaths = relPaths(reference.rendered, refDir);
      expect(refPaths).toEqual(builtInPaths);

      // No generated service or transport files for metaobjects::timers.
      expect(builtInPaths.filter((p) => p.startsWith("metaobjects/timers/service/"))).toEqual([]);
      expect(builtInPaths.filter((p) => p.startsWith("metaobjects/timers/transport/"))).toEqual([]);
      // The project's own service and transport files are still emitted.
      expect(builtInPaths).toContain("acme/shipping/service/index.ts");
      expect(builtInPaths).toContain("acme/shipping/transport/fastify.ts");
      expect(builtInPaths).toContain("acme/shipping/transport/hono.ts");

      // Ejected timers (`libraries: []`) is adopter-owned and still generates its service and transport files.
      const ejected = await runGen({
        config: makeCfg("gen", [entityFile(), contractTypes(), serviceFile(), serviceRoutesFile(), serviceRoutesHonoFile()]),
        metadata: withTimers.root,
        projectRoot: dir,
        libraries: [],
        dryRun: true,
      });
      const ejectedPaths = relPaths(ejected.rendered, dir);
      expect(ejectedPaths).toContain("metaobjects/timers/service/timers.ts");
      expect(ejectedPaths).toContain("metaobjects/timers/service/index.ts");
      expect(ejectedPaths).toContain("metaobjects/timers/transport/fastify.ts");
      expect(ejectedPaths).toContain("metaobjects/timers/transport/hono.ts");

      // Libraries whose runtime.typescript does not replace DB entity CRUD (`ai/db`, `audit/db`) keep their service/transport files.
      for (const [token, pkgPath] of [["ai/db", "metaobjects/ai"], ["audit/db", "metaobjects/audit"]] as const) {
        const res = await new MetaDataLoader({ strict: true }).load([
          ...librarySources([token]),
          new InMemoryStringSource(MODEL_JSON, { id: "app.json" }),
        ]);
        expect(res.errors.map((e) => e.message)).toEqual([]);
        const out = await runGen({
          config: makeCfg("gen", [entityFile(), contractTypes(), serviceFile(), serviceRoutesFile(), serviceRoutesHonoFile()]),
          metadata: res.root,
          projectRoot: dir,
          libraries: [token],
          dryRun: true,
        });
        const paths = relPaths(out.rendered, dir);
        expect(paths, token).toContain(`${pkgPath}/service/index.ts`);
        expect(paths, token).toContain(`${pkgPath}/transport/fastify.ts`);
        expect(paths, token).toContain(`${pkgPath}/transport/hono.ts`);
      }
    } finally {
      removeTree(dir);
      removeTree(refDir);
    }
  });

  test("GET /timers and GET /timers/page keep working with generated service routes and timers library enabled", async () => {
    const loader = new MetaDataLoader({ strict: true });
    const res = await loader.load([
      ...librarySources(["timers"]),
      new InMemoryStringSource(MODEL_JSON, { id: "app.json" }),
    ]);
    expect(res.errors.map((e) => e.message)).toEqual([]);
    res.root.timers = { generate: true };

    // Beside the tests so dynamic imports of generated modules resolve this package's workspace deps.
    const dir = mkdtempSync(join(import.meta.dir, ".timers-e2e-"));
    const sqlite = new Database(":memory:");
    const app = Fastify();
    try {
      await runGen({
        config: defineConfig({
          outDir: "gen",
          outputLayout: "package",
          extStyle: "js",
          dialect: "sqlite",
          apiPrefix: "/api",
          generators: [entityFile(), contractTypes(), serviceFile(), serviceRoutesFile()],
        }),
        metadata: res.root,
        projectRoot: dir,
        libraries: ["timers"],
      });

      const genDir = join(dir, "gen");
      expect(existsSync(join(genDir, "metaobjects/timers/service"))).toBe(false);
      expect(existsSync(join(genDir, "metaobjects/timers/transport"))).toBe(false);

      sqlite.run("CREATE TABLE shipments (id INTEGER PRIMARY KEY AUTOINCREMENT, tracking_code TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'draft')");
      sqlite.run("CREATE VIEW shipment_summary AS SELECT id, tracking_code FROM shipments");
      const db = drizzle(sqlite);

      const serviceMod = await import(pathToFileURL(join(genDir, "acme/shipping/service/index.ts")).href);
      const transportMod = await import(pathToFileURL(join(genDir, "acme/shipping/transport/fastify.ts")).href);
      const service = serviceMod.createShippingService({
        db,
        dialect: "sqlite",
        operations: { rateLookup: async () => ({ ok: true, value: { amount: 42 } }) },
      });
      await app.register(transportMod.shippingServiceRoutes, { service });

      const env = { TIMERS_KEY: "e2e-timers-secret" };
      mountTimersRoute({ fastify: app, keyEnv: "TIMERS_KEY", env });
      mountTimersPageRoute({ fastify: app, keyEnv: "TIMERS_KEY", env });
      await app.ready();

      const listRes = await app.inject({ method: "GET", url: "/api/shipments" });
      expect(listRes.statusCode).toBe(200);

      const timersRes = await app.inject({
        method: "GET",
        url: "/timers",
        headers: { authorization: "Bearer e2e-timers-secret", accept: "application/json" },
      });
      expect(timersRes.statusCode).toBe(200);
      const rows = timersRes.json() as Array<{ name: string; kind: string; calls: number }>;
      expect(rows.some((r) => r.name === "acme::shipping::Shipment" && r.kind === "list" && r.calls >= 1)).toBe(true);

      const pageRes = await app.inject({ method: "GET", url: "/timers/page" });
      expect(pageRes.statusCode).toBe(200);
      expect(pageRes.headers["content-type"]).toContain("text/html");
      expect(pageRes.body).toContain("<html");
    } finally {
      await app.close();
      sqlite.close();
      removeTree(dir);
    }
  });
});

const EJECTED_AUDIT_MODEL_JSON = JSON.stringify({
  "metadata.root": {
    package: "metaobjects::audit",
    children: [
      {
        "object.entity": {
          name: "Entry",
          children: [
            { "source.rdb": { "@table": "audit_entries" } },
            { "field.long": { name: "id" } },
            { "field.string": { name: "message", "@required": true } },
            { "identity.primary": { name: "pk", "@fields": ["id"] } },
            { "group.views": { name: "list", "@views": ["id", "message"] } },
            { "group.views": { name: "view", "@views": ["message"] } },
          ],
        },
      },
      {
        "object.value": {
          name: "FlagEntryInput",
          children: [
            { "field.long": { name: "entryId", extends: "Entry.id" } },
            { "field.string": { name: "reason", "@required": true } },
          ],
        },
      },
      {
        "api.operational": {
          name: "AuditApi",
          children: [
            {
              "operation.command": {
                name: "flagEntry",
                "@inputRef": "FlagEntryInput",
                "@outputRef": "Entry",
                "@public": true,
              },
            },
          ],
        },
      },
    ],
  },
});

describe("ejected runtime library preserves screen actions and places", () => {
  test("ejected metaobjects::audit entity Entry keeps command flagEntry as a screen action", async () => {
    const res = await new MetaDataLoader({ strict: true }).load([
      new InMemoryStringSource(EJECTED_AUDIT_MODEL_JSON, { id: "meta.audit.json" }),
    ]);
    expect(res.errors.map((e) => e.message)).toEqual([]);
    const entry = res.root.objects().find((o) => o.name === "Entry")!;
    const warnings: string[] = [];
    const actions = screenActionsOf(entry, res.root, () => true, warnings);
    const flag = actions.find((a) => a.name === "flagEntry");
    expect(flag).toBeDefined();
    expect(flag).toMatchObject({ on: "row", method: "POST", keyField: "entryId" });
  });

  test("ejected metaobjects::audit entity Entry keeps keyed command flagEntry in screens places", async () => {
    const res = await new MetaDataLoader({ strict: true }).load([
      new InMemoryStringSource(EJECTED_AUDIT_MODEL_JSON, { id: "meta.audit.json" }),
    ]);
    expect(res.errors.map((e) => e.message)).toEqual([]);
    const model = screensPlacesModelOf(res.root);
    const entryInfo = model.objects.find((o) => o.name === "Entry")!;
    const flagAction = entryInfo.actions.find((a) => a.name === "flagEntry");
    expect(flagAction).toBeDefined();
    expect(flagAction?.keyed).toBe(true);
    const rules = screenWordRecordRulesOf(model.objects);
    expect(rules.keyedLabels.some((l) => l.key === `${entryInfo.qualifier}.flagEntry.label`)).toBe(true);
  });
});
