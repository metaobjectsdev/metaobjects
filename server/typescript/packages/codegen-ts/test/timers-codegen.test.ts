// Generated-code timers (`timers: { generate: true }` in `.metaobjects/config.json`):
//   1. Off (absent or false) produces byte-identical output across routes, services, queries,
//      AND across the committed example projects.
//   2. On emits timer hooks at the shared place in Fastify routes, Hono routes, services, and queries.

import { describe, expect, test } from "bun:test";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { InMemoryStringSource, MetaDataLoader, type MetaRoot } from "@metaobjectsdev/metadata";
import {
  contractTypes,
  entityFile,
  queriesFile,
  routesFile,
  routesFileHono,
  serviceFile,
} from "../src/generators/index.js";
import { defineConfig, runGen } from "../src/index.js";
import { makeScratchDir, removeTree } from "../src/scratch-dir.js";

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
