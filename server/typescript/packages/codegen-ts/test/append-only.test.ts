// ADR-0074: what the generators write for an object the project lists as append-only, where the
// catalog-wide check (cli/test/unit/append-only-inert.test.ts) has no model for it: a type
// hierarchy in one table, the documentation, a declared command, and a name that is no object.

import { describe, expect, test } from "bun:test";
import { InMemoryStringSource, MetaDataLoader } from "@metaobjectsdev/metadata";
import { apiDocsFile, entityFile, queriesFile, routesFile, serviceFile, serviceRoutesFile } from "../src/generators/index.js";
import type { Generator } from "../src/generator.js";
import { defineConfig, runGen } from "../src/index.js";
import { makeScratchDir, removeTree } from "../src/scratch-dir.js";

const pk = { "identity.primary": { name: "pk", "@fields": "id", "@generation": "increment" } };
const ENTRY = {
  "object.entity": {
    name: "Entry",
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
};
const HIERARCHY = [
  {
    "object.entity": {
      name: "Event", "@discriminator": "kind",
      children: [
        { "source.rdb": { "@table": "events" } },
        { "field.long": { name: "id" } },
        { "field.enum": { name: "kind", "@required": true, "@values": ["LOGIN"] } },
        pk,
      ],
    },
  },
  { "object.entity": { name: "Login", extends: "Event", "@discriminatorValue": "LOGIN", children: [{ "field.string": { name: "device" } }] } },
];

async function generate(children: unknown[], appendOnly: string[] | undefined, generators: Generator[]): Promise<string> {
  const { root, errors } = await new MetaDataLoader({ strict: true }).load([
    new InMemoryStringSource(JSON.stringify({ "metadata.root": { package: "acme", children } })),
  ]);
  expect(errors.map((e) => e.message)).toEqual([]);
  root.appendOnly = appendOnly;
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

describe("an append-only object", () => {
  test("listing one type of a shared table takes the writes from every type in it", async () => {
    for (const listed of ["acme::Event", "acme::Login"]) {
      const text = await generate(HIERARCHY, [listed], [entityFile(), queriesFile(), serviceFile(), serviceRoutesFile()]);
      expect(text, listed).toMatch(/function createLogin\b/);
      expect(text, listed).not.toMatch(/function (?:update|delete)(?:Login|Event)/);
    }
    expect(await generate(HIERARCHY, undefined, [entityFile(), queriesFile()])).toMatch(/function updateLoginById/);
  });

  test("the API reference documents no update and no delete", async () => {
    const documented = (appendOnly: string[] | undefined) => generate([ENTRY], appendOnly, [entityFile(), queriesFile(), apiDocsFile()]);
    expect(await documented(undefined)).toMatch(/updateEntry\(db/);
    const text = await documented(["acme::Entry"]);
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
    const run = generate([ENTRY, api], ["acme::Entry"], [entityFile(), serviceFile()]);
    await expect(run).rejects.toThrow(/sendAll[\s\S]*appendOnly|appendOnly[\s\S]*sendAll/);
  });

  test("a flat route generator refuses it and names the two ways out", async () => {
    await expect(generate([ENTRY], ["acme::Entry"], [entityFile(), routesFile()])).rejects.toThrow(/appendOnly.*serviceRoutesFile\(\).*`filter`/);
  });

  test("a name that is no object is refused", async () => {
    await expect(generate([ENTRY], ["acme::Entri"], [entityFile(), serviceFile()])).rejects.toThrow(/appendOnly names 'acme::Entri'/);
  });
});
