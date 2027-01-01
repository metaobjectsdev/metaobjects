// ADR-0074: what the generators write for an object marked `@appendOnly: true`, where the
// catalog-wide check (cli/test/unit/append-only-inert.test.ts) has no model for it: a type
// hierarchy in one table, two entities sharing one table, inheritance via extends, the API
// documentation, a declared command, and a flat route generator refusal.

import { describe, expect, test } from "bun:test";
import { InMemoryStringSource, MetaDataLoader } from "@metaobjectsdev/metadata";
import { apiDocsFile, entityFile, queriesFile, routesFile, routesFileHono, serviceFile, serviceRoutesFile } from "../src/generators/index.js";
import type { Generator } from "../src/generator.js";
import { defineConfig, runGen } from "../src/index.js";
import { makeScratchDir, removeTree } from "../src/scratch-dir.js";

const pk = { "identity.primary": { name: "pk", "@fields": "id", "@generation": "increment" } };
const entry = (appendOnly = false) => ({
  "object.entity": {
    name: "Entry",
    ...(appendOnly ? { "@appendOnly": true } : {}),
    children: [
      { "source.rdb": { "@table": "entries" } },
      { "field.long": { name: "id" } },
      { "field.string": { name: "memo", "@maxLength": 80 } },
      {
        "field.enum": {
          name: "status", "@required": true, "@default": "DRAFT", "@values": ["DRAFT", "SENT"],
          children: [{ "transition.action": { name: "send", "@from": ["DRAFT"], "@to": "SENT" } }],
        },
      },
      pk,
    ],
  },
});

const hierarchy = (markOn: "none" | "base" | "subtype") => [
  {
    "object.entity": {
      name: "Event", "@discriminator": "kind",
      ...(markOn === "base" ? { "@appendOnly": true } : {}),
      children: [
        { "source.rdb": { "@table": "events" } },
        { "field.long": { name: "id" } },
        { "field.enum": { name: "kind", "@required": true, "@values": ["LOGIN"] } },
        pk,
      ],
    },
  },
  {
    "object.entity": {
      name: "Login", extends: "Event", "@discriminatorValue": "LOGIN",
      ...(markOn === "subtype" ? { "@appendOnly": true } : {}),
      children: [{ "field.string": { name: "device" } }],
    },
  },
];

async function generate(children: unknown[], generators: Generator[]): Promise<string> {
  const { root, errors } = await new MetaDataLoader({ strict: true }).load([
    new InMemoryStringSource(JSON.stringify({ "metadata.root": { package: "acme", children } })),
  ]);
  expect(errors.map((e) => e.message)).toEqual([]);
  const dir = makeScratchDir("append-only-");
  try {
    const run = await runGen({
      config: defineConfig({ outDir: "gen", extStyle: "none", dialect: "postgres", dbImport: "../db", targets: { docs: { outDir: "docs" } }, generators }),
      metadata: root,
      projectRoot: dir,
      dryRun: true,
    });
    return [...(run.rendered ?? new Map<string, string>())].map(([path, text]) => `// ${path}\n${text}`).join("\n");
  } finally {
    removeTree(dir);
  }
}

describe("an @appendOnly object", () => {
  test("marking one type of a shared table takes the writes from every type in it", async () => {
    for (const markOn of ["base", "subtype"] as const) {
      const text = await generate(hierarchy(markOn), [entityFile(), queriesFile(), serviceFile(), serviceRoutesFile()]);
      expect(text, markOn).toMatch(/function createLogin\b/);
      expect(text, markOn).not.toMatch(/function (?:update|delete)(?:Login|Event)/);
    }
    expect(await generate(hierarchy("none"), [entityFile(), queriesFile()])).toMatch(/function updateLoginById/);
  });

  test("inherited @appendOnly from an abstract base takes the writes from its concrete child", async () => {
    const model = [
      {
        "object.entity": {
          name: "BaseLog", abstract: true, "@appendOnly": true,
          children: [{ "field.long": { name: "id" } }, pk],
        },
      },
      {
        "object.entity": {
          name: "AuditLog", extends: "BaseLog",
          children: [{ "source.rdb": { "@table": "audit_logs" } }, { "field.string": { name: "msg", "@required": true } }],
        },
      },
    ];
    const text = await generate(model, [entityFile(), queriesFile()]);
    expect(text).toMatch(/function createAuditLog\b/);
    expect(text).not.toMatch(/function (?:update|delete)AuditLog/);
  });

  test("the API reference documents no update and no delete", async () => {
    expect(await generate([entry(false)], [entityFile(), queriesFile(), apiDocsFile()])).toMatch(/updateEntry\(db/);
    const text = await generate([entry(true)], [entityFile(), queriesFile(), apiDocsFile()]);
    expect(text).toMatch(/createEntry\(db/);
    expect(text).not.toMatch(/(?:updateEntry|deleteEntry\w*)\(db/);
  });

  test("a declared command that would move its state is refused, naming both", async () => {
    const api = {
      "api.operational": {
        name: "Ledger",
        children: [{ "operation.command": { name: "sendAll", "@objectRef": "Entry", "@transitions": ["send"] } }],
      },
    };
    const run = generate([entry(true), api], [entityFile(), serviceFile()]);
    await expect(run).rejects.toThrow(/sendAll[\s\S]*@appendOnly|@appendOnly[\s\S]*sendAll/);
  });

  test("a flat route generator refuses it and names the ways out", async () => {
    await expect(generate([entry(true)], [entityFile(), routesFile()])).rejects.toThrow(/@appendOnly.*serviceRoutesFile\(\).*`filter`/);
  });

  // An @appendOnly entity CAN have flat routes when the generator's `expose` leaves out
  // update and delete: the mount emits an `expose` member, so no mounted verb changes or
  // deletes a row. It is still refused when one of those verbs is exposed, or when no
  // `expose` is set (then all five verbs mount).
  const flatGenerators = [
    ["routesFile", (expose?: readonly ("list" | "get" | "create" | "update" | "delete")[]) => routesFile(expose === undefined ? undefined : { expose })],
    ["routesFileHono", (expose?: readonly ("list" | "get" | "create" | "update" | "delete")[]) => routesFileHono(expose === undefined ? undefined : { expose })],
  ] as const;
  for (const [name, makeGen] of flatGenerators) {
    test(`${name} makes the file when expose leaves out update and delete, with no PATCH/PUT/DELETE route in it`, async () => {
      for (const expose of [["list", "get"], ["list", "get", "create"]] as const) {
        const text = await generate([entry(true)], [makeGen(expose)]);
        expect(text).toContain(`expose: [${expose.map((v) => JSON.stringify(v)).join(", ")}],`);
        expect(text).not.toMatch(/"(?:update|delete)"/);
      }
    });
    test(`${name} refuses when expose carries update, or delete, or no expose is set`, async () => {
      await expect(generate([entry(true)], [makeGen(["list", "get", "update"])]))
        .rejects.toThrow(/@appendOnly[\s\S]*expose/);
      await expect(generate([entry(true)], [makeGen(["list", "delete"])]))
        .rejects.toThrow(/@appendOnly[\s\S]*expose/);
      await expect(generate([entry(true)], [makeGen()]))
        .rejects.toThrow(/@appendOnly/);
    });
  }

  test("an extension that only adds a replica view shares its base's table, so either mark covers both", async () => {
    const orders = (markOn: "base" | "extension" | "none", table: Record<string, unknown>) => [
      {
        "object.entity": {
          name: "Order", ...(markOn === "base" ? { "@appendOnly": true } : {}),
          children: [
            { "source.rdb": { name: "store", ...table } }, { "field.long": { name: "id" } }, pk,
            { "field.string": { name: "code", "@required": true } },
          ],
        },
      },
      {
        "object.entity": {
          name: "OrderListing", extends: "Order", ...(markOn === "extension" ? { "@appendOnly": true } : {}),
          children: [{ "source.rdb": { name: "listing", "@role": "replica", "@kind": "view", "@view": "v_order_listing" } }],
        },
      },
    ];
    for (const table of [{ "@table": "orders" }, {}]) {
      expect(await generate(orders("none", table), [entityFile(), queriesFile()])).toMatch(/function updateOrder\b/);
      for (const markOn of ["base", "extension"] as const) {
        const text = await generate(orders(markOn, table), [entityFile(), queriesFile()]);
        expect(text, markOn).toMatch(/function createOrder\b/);
        expect(text, markOn).not.toMatch(/function (?:update|delete)Order/);
      }
    }
  });

  test("the API reference says an update view group accepts nothing", async () => {
    const withGroup = (on: boolean) => {
      const e = entry(on) as { "object.entity": { children: unknown[] } };
      const field = { "field.string": { name: "caption" } };
      const groups = ["create", "update"].map((name) => ({ "group.views": { name, "@views": ["caption"] } }));
      return { "object.entity": { ...e["object.entity"], children: [...e["object.entity"].children, field, ...groups] } };
    };
    const off = await generate([withGroup(false)], [entityFile(), apiDocsFile()]);
    const text = await generate([withGroup(true)], [entityFile(), apiDocsFile()]);
    expect(off).toMatch(/`update`.*accepts: `caption`/);
    expect(text).toMatch(/`create`.*accepts: `caption`/);
    expect(text).toMatch(/`update`.*accepts: none/);
  });
});
