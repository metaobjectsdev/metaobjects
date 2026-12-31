// The `iam` policy generator: which permissions the list holds, what it writes and where, what it
// refuses, and that a run without it is untouched. What the policy answers is proven on real
// databases in integration-tests/test/iam-policy-e2e.test.ts.

import { describe, expect, test } from "bun:test";
import { join, relative } from "node:path";
import { InMemoryStringSource, MetaDataLoader, type MetaRoot, type TenancySettings } from "@metaobjectsdev/metadata";
import { librarySources } from "@metaobjectsdev/metadata/library";
import { entityFile, iamPolicyFile, securityTests } from "../src/generators/index.js";
import { defineConfig, runGen, securityTestPlan, type Generator } from "../src/index.js";
import type { MetaobjectsGenConfig } from "../src/metaobjects-config.js";
import { iamPolicyFile as refIamPolicy } from "../src/reference/iam-policy.js";
import { securityTests as refSecurityTests } from "../src/reference/security-tests.js";
import { makeScratchDir, removeTree } from "../src/scratch-dir.js";
import { modelPermissionsOf, serviceModelOf } from "../src/service-walk.js";

const pk = { "identity.primary": { name: "pk", "@fields": "id", "@generation": "increment" } };
const entity = (name: string, children: unknown[] = []) => ({
  "object.entity": { name, children: [{ "source.rdb": { "@table": `${name.toLowerCase()}s` } }, { "field.long": { name: "id" } }, pk, ...children] },
});
const reference = (name: string, field: string, target: string) => ({ "identity.reference": { name, "@fields": field, "@references": target } });
const SHOP: unknown[] = [
  entity("Order", [
    {
      "field.enum": {
        name: "status", "@values": ["open", "paid", "void"], "@default": "open",
        children: [
          { "transition.action": { name: "pay", "@from": ["open"], "@to": "paid", "@permission": "orders.pay" } },
          { "transition.action": { name: "cancel", "@from": ["open"], "@to": "void" } },
          { "transition.action": { name: "peek", "@from": ["void"], "@to": "open", "@public": true } },
        ],
      },
    },
    { "relationship.association": { name: "tags", "@objectRef": "Tag", "@cardinality": "many", "@through": "OrderTag" } },
  ]),
  entity("Tag"),
  {
    "object.entity": {
      name: "OrderTag",
      children: [
        { "source.rdb": { "@table": "order_tags" } },
        { "field.long": { name: "orderId" } },
        { "field.long": { name: "tagId" } },
        { "identity.primary": { name: "pk", "@fields": ["orderId", "tagId"] } },
        reference("order", "orderId", "Order"),
        reference("tag", "tagId", "Tag"),
      ],
    },
  },
  { "object.value": { name: "Totals", children: [{ "field.long": { name: "count" } }] } },
  {
    "api.operational": {
      name: "Orders",
      children: [
        { "operation.query": { name: "totals", "@outputRef": "Totals", "@permission": "orders.totals" } },
        { "operation.query": { name: "open", "@outputRef": "Totals", "@public": true } },
      ],
    },
  },
];

async function load(opts: { children?: unknown[]; guard?: boolean; library?: string | null; tenancy?: TenancySettings } = {}): Promise<MetaRoot> {
  const { root, errors } = await new MetaDataLoader({ strict: true }).load([
    ...(opts.library === null ? [] : librarySources([opts.library ?? "iam/db"])),
    new InMemoryStringSource(JSON.stringify({ "metadata.root": { package: "acme::shop", children: opts.children ?? SHOP } })),
  ]);
  expect(errors.map((e) => e.message)).toEqual([]);
  if (opts.guard !== false) root.apiGuard = "required";
  if (opts.tenancy !== undefined) root.tenancy = opts.tenancy;
  return root;
}

async function generate(root: MetaRoot, generators: Generator[], config: Partial<MetaobjectsGenConfig> = {}) {
  const dir = makeScratchDir("iam-policy-");
  try {
    const run = await runGen({
      config: defineConfig({ outDir: "gen", extStyle: "none", dialect: "postgres", ...config, generators }),
      metadata: root,
      projectRoot: dir,
      dryRun: true,
    });
    const files = new Map([...(run.rendered ?? new Map<string, string>())].map(([path, text]) => [path.startsWith("/") ? relative(dir, path) : path, text]));
    return { files, warnings: run.warnings };
  } finally {
    removeTree(dir);
  }
}

describe("the permission list", () => {
  test("holds each declared permission, each derived one, and the guarded routes' own, sorted", async () => {
    const shop = modelPermissionsOf(await load({ library: null }));
    expect(shop).toEqual([...shop].sort());
    expect(new Set(shop).size).toBe(shop.length);
    for (const p of ["orders.pay", "orders.totals", "acme::shop.Order.create", "acme::shop.Tag.list"]) expect(shop).toContain(p);
    // The transition that declares no permission is asked about under its derived name; a public one never is.
    expect(shop.some((p) => p.toLowerCase().includes("cancel"))).toBe(true);
    expect(shop.some((p) => p.toLowerCase().includes("peek") || p.endsWith(".open"))).toBe(false);
  });

  test("without the guard, holds only what the model's own points ask", async () => {
    const shop = modelPermissionsOf(await load({ library: null, guard: false }));
    expect(shop).toContain("orders.pay");
    expect(shop.filter((p) => p.startsWith("acme::shop.Tag."))).toEqual([]);
  });

  for (const library of [null, "iam/db"]) {
    test(`is what the services and the routes ask about, no less and no more (${library ?? "no library"})`, async () => {
      const root = await load({ library });
      const asked = new Set<string>();
      for (const pkg of serviceModelOf(root)) for (const p of pkg.permissions) asked.add(p);
      for (const r of securityTestPlan(root, { apiPrefix: "", surface: "all" }).routes) if (r.permission !== null) asked.add(r.permission);
      expect(modelPermissionsOf(root)).toEqual([...asked].sort());
    });
  }

  test("holds no update or delete for an append-only entity", async () => {
    const children = [{ "object.entity": { ...entity("Entry")["object.entity"], "@appendOnly": true } }];
    const ledger = modelPermissionsOf(await load({ library: null, children }));
    expect(ledger).toEqual(["create", "get", "list"].map((v) => `acme::shop.Entry.${v}`));
  });

  test("reads a model whose tenancy does not classify every object", async () => {
    const tenancy: TenancySettings = { tenant: "metaobjects::iam::Group", shared: [], sharedDefaults: [], ownedBy: {} };
    expect(modelPermissionsOf(await load({ tenancy }))).toEqual(modelPermissionsOf(await load()));
  });
});

describe("the generator", () => {
  test("writes the list and the policy beside the entity modules, and the copy writes the same", async () => {
    for (const outputLayout of ["flat", "package"] as const) {
      const root = await load();
      const { files, warnings } = await generate(root, [entityFile(), iamPolicyFile(), securityTests({ framework: "bun" })], { outputLayout });
      expect(warnings).toEqual([]);
      const security = [...files.keys()].filter((p) => p.includes("security/")).sort();
      expect(security).toEqual(["permissions.ts", "policy.test.ts", "policy.ts", "security.test.ts"].map((f) => join("gen", "security", f)));
      const copy = await generate(root, [entityFile(), refIamPolicy(), refSecurityTests({ framework: "bun" })], { outputLayout });
      expect(copy.files).toEqual(files);
      const listed = [...files.get(join("gen", "security", "permissions.ts"))!.matchAll(/^ {2}"(.+)",$/gm)].map((m) => m[1]!);
      expect(listed).toEqual(modelPermissionsOf(root));
      expect(files.get(join("gen", "security", "policy.ts"))).not.toContain('from "@metaobjectsdev/');
    }
  });

  test("a run without it is byte-identical, the security tests included", async () => {
    const root = await load();
    const base = [entityFile(), securityTests({ framework: "bun" })];
    const { files } = await generate(root, [...base, iamPolicyFile()]);
    const without = (await generate(root, base)).files;
    for (const [path, text] of without) expect(files.get(path)).toBe(text);
    expect([...files.keys()].filter((p) => !without.has(p)).map((p) => p.replace("gen/security/", "")).sort()).toEqual(["permissions.ts", "policy.test.ts", "policy.ts"]);
  });

  test("both forms of the policy answer through one body, so a rule cannot differ between them", async () => {
    const policy = (await generate(await load(), [entityFile(), iamPolicyFile()])).files.get(join("gen", "security", "policy.ts"))!;
    expect(policy).toContain("export function iamPolicy<A>(deps: IamPolicyDeps<A>): IamSharedPolicy<A> {");
    expect(policy).toContain("export interface IamSharedPolicy<A> extends IamPolicy<A> {");
    expect(policy).toContain("forRequest(): IamPolicy<A>;");
    expect(policy.match(/async allows\(/g)).toHaveLength(1);
    // Each question of the shared form is at most two reads, and so is a whole request.
    expect(policy.match(/\.from\((userRoles|groupMemberRoles|groupMembers)\)/g)).toEqual([".from(userRoles)", ".from(groupMemberRoles)"]);
  });

  test("tests in another target import the policy from where it is", async () => {
    const { files } = await generate(await load(), [entityFile(), iamPolicyFile(), securityTests({ framework: "vitest", target: "tests" })], {
      importBase: "@acme/db",
      targets: { tests: { outDir: "tests" } },
    } as Partial<MetaobjectsGenConfig>);
    const text = files.get(join("tests", "security", "policy.test.ts"))!;
    expect(text).toContain('from "@acme/db/security/policy";');
    expect(text).toContain('from "@acme/db/User";');
    expect(text).toContain('from "./security.harness";');
    expect(text).toContain('from "vitest";');
  });

  test("writes nothing, and says so, for a model that asks about no permission", async () => {
    const { files, warnings } = await generate(await load({ children: [entity("Tag")], guard: false }), [entityFile(), iamPolicyFile(), securityTests({ framework: "bun" })]);
    expect([...files.keys()].filter((p) => p.includes("policy") || p.includes("permissions"))).toEqual([]);
    expect(warnings.join()).toContain("asks about no permission");
  });

  const refusals: ReadonlyArray<readonly [string, () => Promise<unknown>, string]> = [
    ["without the library", async () => generate(await load({ library: null }), [entityFile(), iamPolicyFile()]), "is not in the model. Add \"iam/db\""],
    ["with the library's design alone", async () => generate(await load({ library: "iam" }), [entityFile(), iamPolicyFile()]), "has no table. Add \"iam/db\""],
    ["when the run leaves an entity module out", async () => generate(await load(), [entityFile({ filter: (e) => e.name !== "Role" }), iamPolicyFile()]), "no generator in this run emits the entity module of 'metaobjects::iam::Role'"],
    ["in another target than the tables", async () => generate(await load(), [entityFile(), iamPolicyFile({ target: "web" })], { importBase: "@acme/db", targets: { web: { outDir: "web" } } } as Partial<MetaobjectsGenConfig>), "goes to their target"],
    [
      "for a permission the key column cannot hold",
      async () => generate(await load({ children: [entity("Order", [{ "field.enum": { name: "s", "@values": ["a", "b"], "@default": "a", children: [{ "transition.action": { name: "go", "@from": ["a"], "@to": "b", "@permission": `x.${"y".repeat(130)}` } }] } }])] }), [entityFile(), iamPolicyFile()]),
      "is longer than the 128 characters",
    ],
  ];
  for (const [name, run, message] of refusals) {
    test(`refuses ${name}`, async () => {
      await expect(run()).rejects.toThrow(message);
    });
  }

  test("timers.generate off is byte-identical; on wraps allows() once under metaobjects::iam::Permission and kind allows", async () => {
    for (const rowCheck of [false, true] as const) {
      const absent = await load();
      const explicitOff = await load();
      explicitOff.timers = { generate: false };
      const on = await load();
      on.timers = { generate: true };
      if (rowCheck) {
        absent.apiRowCheck = "on";
        explicitOff.apiRowCheck = "on";
        on.apiRowCheck = "on";
      }

      const gens = [entityFile(), iamPolicyFile()];
      const outAbsent = (await generate(absent, gens)).files.get(join("gen", "security", "policy.ts"))!;
      const outOff = (await generate(explicitOff, gens)).files.get(join("gen", "security", "policy.ts"))!;
      expect(outOff).toBe(outAbsent);
      expect(outAbsent).not.toContain("@metaobjectsdev/runtime-ts/timers");
      expect(outAbsent).not.toContain("timed(");

      const outOn = (await generate(on, gens)).files.get(join("gen", "security", "policy.ts"))!;
      const outRefOn = (await generate(on, [entityFile(), refIamPolicy()])).files.get(join("gen", "security", "policy.ts"))!;
      expect(outRefOn).toBe(outOn);
      expect(outOn).toContain('import { timed } from "@metaobjectsdev/runtime-ts/timers";');
      expect(outOn).toContain('return timed("metaobjects::iam::Permission", "allows", async () => {');
      expect(outOn.match(/\btimed\(/g)).toHaveLength(1);
    }
  });
});
