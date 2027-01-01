// P1: a `@secret` never leaves through a generated answer. A route strips the credential fields of
// the row it sends, a declared operation's entity answer included. A `@secret` inside a value object
// is sent whole, so the generators that would send it refuse; nothing else does.

import { describe, expect, test } from "bun:test";
import { InMemoryStringSource, MetaDataLoader, type MetaRoot } from "@metaobjectsdev/metadata";
import {
  contractTypes, entityFile, queriesFile, routesFile, routesFileHono, serviceFile, serviceRoutesFile, serviceRoutesHonoFile,
} from "../src/generators/index.js";
import { defineConfig, runGen } from "../src/index.js";
import { makeScratchDir, removeTree } from "../src/scratch-dir.js";
import type { Generator } from "../src/generator.js";

const value = (name: string, ...fields: unknown[]) => ({ "object.value": { name, children: fields } });
const text = (name: string, extra: Record<string, unknown> = {}) => ({ "field.string": { name, "@maxLength": 80, ...extra } });
const secret = (name: string) => text(name, { "@secret": true });
const held = (name: string, ref: string, extra: Record<string, unknown> = {}, type = "field.object") => ({ [type]: { name, "@objectRef": ref, ...extra } });
const entity = (name: string, ...fields: unknown[]) => ({
  "object.entity": {
    name,
    children: [
      { "source.rdb": { "@table": `${name.toLowerCase()}s` } },
      { "field.long": { name: "id" } },
      { "identity.primary": { name: "pk", "@fields": ["id"] } },
      ...fields,
    ],
  },
});
const query = (name: string, outputRef: string, many = false) => ({
  "api.operational": { name: "Accounts", children: [{ "operation.query": { name, "@outputRef": outputRef, "@permission": "accounts.read", ...(many && { "@many": true }) } }] },
});

async function load(...children: unknown[]): Promise<MetaRoot> {
  const result = await new MetaDataLoader({ strict: true }).load([
    new InMemoryStringSource(JSON.stringify({ "metadata.root": { package: "acme::vault", children } }), { id: "secrets.json" }),
  ]);
  expect(result.errors.map((e) => e.message)).toEqual([]);
  return result.root;
}

async function gen(root: MetaRoot, ...generators: Generator[]): Promise<Record<string, string>> {
  const dir = makeScratchDir("secret-answers-");
  try {
    const r = await runGen({
      config: defineConfig({ outDir: "gen", extStyle: "js", dialect: "postgres", outputLayout: "flat", dbImport: "./db.js", generators }),
      metadata: root,
      projectRoot: dir,
      dryRun: true,
    });
    return Object.fromEntries([...(r.rendered ?? new Map<string, string>())].map(([p, c]) => [p.slice(dir.length + 5), c]));
  } finally {
    removeTree(dir);
  }
}

const SENDERS: ReadonlyArray<readonly [string, () => Generator[]]> = [
  ["routes", () => [entityFile(), queriesFile(), routesFile()]],
  ["routes-hono", () => [entityFile(), routesFileHono()]],
  ["service-routes", () => [entityFile(), contractTypes(), serviceFile(), serviceRoutesFile()]],
  ["service-routes-hono", () => [entityFile(), contractTypes(), serviceFile(), serviceRoutesHonoFile()]],
];
const SERVICE_SENDERS = SENDERS.slice(2);

describe("a @secret inside a value object is refused where it would be sent", () => {
  const models: ReadonlyArray<readonly [string, string, unknown[]]> = [
    ["nested", "Account.contact.pin", [value("Contact", text("email"), secret("pin")), entity("Account", held("contact", "Contact"))]],
    ["in an array", "Account.contacts.pin", [value("Contact", secret("pin")), entity("Account", held("contacts", "Contact", { isArray: true }))]],
    ["in a map", "Account.contacts.pin", [value("Contact", secret("pin")), entity("Account", held("contacts", "Contact", {}, "field.map"))]],
    ["two deep", "Account.box.contact.pin", [value("Contact", secret("pin")), value("Box", held("contact", "Contact")), entity("Account", held("box", "Box"))]],
    ["in a value object that contains itself", "Account.node.pin", [value("Node", held("next", "Node"), secret("pin")), entity("Account", held("node", "Node"))]],
    ["in the same entity held inside its row", "Account.parent.pin", [entity("Account", secret("pin"), held("parent", "Account"))]],
  ];
  for (const [generator, wired] of SENDERS) {
    for (const [where, path, model] of models) {
      test(`${generator}: ${where}`, async () => {
        const root = await load(...model);
        const message = await gen(root, ...wired()).then(() => "generated", (e: Error) => e.message);
        expect(message).toContain(`the @secret member "pin"`);
        expect(message).toContain(`(${path})`);
        expect(message).toContain("Move the secret to the entity");
      });
    }
  }

  test("generating what sends nothing stays allowed", async () => {
    const root = await load(...models[0]![2]);
    const files = await gen(root, entityFile(), queriesFile(), contractTypes(), serviceFile());
    expect(Object.keys(files).length).toBeGreaterThan(0);
  });

  test("a value-object field that is itself @secret is left out whole, so nothing is refused", async () => {
    const root = await load(value("Contact", secret("pin")), entity("Account", held("contact", "Contact", { "@secret": true })));
    expect((await gen(root, entityFile(), routesFile()))["Account.routes.ts"]).toContain('hiddenColumns: ["contact"]');
  });

  test("a @secret field stored flattened hides every column it becomes", async () => {
    const root = await load(value("Contact", text("email")), entity("Account", held("contact", "Contact", { "@secret": true, "@storage": "flattened" })));
    expect((await gen(root, entityFile(), routesFile()))["Account.routes.ts"]).toContain('hiddenColumns: ["contactEmail"]');
  });
});

test("a declared operation answering a subtype is judged on that subtype's own row", async () => {
  const source = { "source.rdb": { "@table": "people" } };
  const root = await load(
    value("Contact", secret("pin")),
    {
      "object.entity": {
        name: "Person",
        "@discriminator": "kind",
        children: [
          source,
          { "field.long": { name: "id" } },
          { "field.enum": { name: "kind", "@values": ["A", "B"] } },
          { "identity.primary": { name: "pk", "@fields": ["id"] } },
        ],
      },
    },
    { "object.entity": { name: "A", extends: "Person", "@discriminatorValue": "A", children: [] } },
    { "object.entity": { name: "B", extends: "Person", "@discriminatorValue": "B", children: [held("contact", "Contact")] } },
    query("findA", "A"),
  );
  const filter = (o: { name: string }) => o.name === "A";
  const files = await gen(root, entityFile(), contractTypes(), serviceFile({ filter }), serviceRoutesFile({ filter }));
  expect(Object.keys(files).length).toBeGreaterThan(0);
});

describe("a declared operation's answer", () => {
  const account = entity("Account", text("name"), secret("apiKey"));
  for (const [generator, wired] of SERVICE_SENDERS) {
    test(`${generator}: refuses a value-object @outputRef with a @secret member`, async () => {
      const root = await load(account, value("Grant", text("name"), secret("token")), query("getGrant", "Grant"));
      await expect(gen(root, ...wired())).rejects.toThrow('operation "getGrant" would send the @secret member "token" of "Grant" (Grant.token)');
    });

    test(`${generator}: an entity @outputRef leaves the credential out, per row when many`, async () => {
      const file = generator === "service-routes" ? "fastify" : "hono";
      const one = await gen(await load(account, query("findAccount", "Account")), ...wired());
      expect(one[`acme/vault/transport/${file}.ts`]).toContain('(value) => omitCredentials(value, ["apiKey"])');
      const many = await gen(await load(account, query("findAccounts", "Account", true)), ...wired());
      expect(many[`acme/vault/transport/${file}.ts`]).toContain('(rows) => rows.map((row) => omitCredentials(row, ["apiKey"]))');
    });
  }
});
