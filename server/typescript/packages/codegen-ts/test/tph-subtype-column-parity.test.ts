// Two TPH subtypes sharing one table with different @column values for the same
// logical field: the generated Drizzle table must hold every physical column
// `meta migrate` creates, with camelCase column-derived keys (and fallback when
// taken), while non-colliding shared columns stay byte-for-byte identical.

import { describe, expect, test } from "bun:test";
import { getTableConfig } from "drizzle-orm/pg-core";
import ts from "typescript";
import { InMemoryStringSource, MetaDataLoader, type MetaObject, type MetaRoot } from "@metaobjectsdev/metadata";
import { buildExpectedSchema } from "@metaobjectsdev/migrate-ts";
import { renderDrizzleSchema } from "../src/templates/drizzle-schema.js";
import { renderEntityFile } from "../src/templates/entity-file.js";
import { renderQueriesFile } from "../src/templates/queries-file.js";
import { renderRoutesFile } from "../src/templates/routes-file.js";
import { makeRenderContext } from "../src/render-context.js";
import { buildPkMap } from "../src/pk-resolver.js";
import { buildRelationMap } from "../src/relation-resolver.js";
import { runGen } from "../src/runner.js";
import { contractTypes, entityFile, namesFile, queriesFile, routesFile, serviceFile, serviceRoutesFile } from "../src/generators/index.js";
import { defineConfig } from "../src/metaobjects-config.js";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";

async function loadModel(children: unknown[]): Promise<MetaRoot> {
  const { root, errors } = await new MetaDataLoader().load([
    new InMemoryStringSource(JSON.stringify({ "metadata.root": { package: "demo", children } }), { id: "tph.json" }),
  ]);
  if (errors.length > 0) throw new Error(errors.map((e) => e.message).join("; "));
  return root;
}

function ctxFor(root: MetaRoot, includeNames = false) {
  return makeRenderContext({
    dialect: "postgres",
    loadedRoot: root,
    outDir: "/x",
    dbImport: "~/db",
    pkMap: buildPkMap(root),
    relationMap: buildRelationMap(root),
    includeNames,
  });
}

function authBase(extraFields: unknown[] = []) {
  return {
    "object.entity": {
      name: "Auth",
      "@discriminator": "type",
      children: [
        { "source.rdb": { "@table": "auths" } },
        { "field.long": { name: "id" } },
        { "field.enum": { name: "type", "@values": ["Bridge", "Coupon", "Permit"] } },
        ...extraFields,
        { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
      ],
    },
  };
}

describe("TPH subtypes with different @column values for the same field", () => {
  test("generated Drizzle table columns, FKs, checks, and indexes match meta migrate expected schema", async () => {
    const root = await loadModel([
      {
        "object.entity": {
          name: "Account",
          children: [
            { "source.rdb": { "@table": "accounts" } },
            { "field.long": { name: "id" } },
            { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
          ],
        },
      },
      authBase(),
      {
        "object.entity": {
          name: "BridgeAuth",
          extends: "Auth",
          "@discriminatorValue": "Bridge",
          children: [
            { "field.string": { name: "code", "@column": "bridge_code", "@filterable": true } },
            { "field.enum": { name: "tier", "@column": "bridge_tier", "@values": ["Basic", "Pro"] } },
            { "field.long": { name: "accountId", "@column": "bridge_account_id" } },
            { "identity.reference": { name: "fkBridgeAccount", "@fields": ["accountId"], "@references": "Account" } },
            { "index.lookup": { name: "idx_bridge_code", "@fields": ["code"] } },
          ],
        },
      },
      {
        "object.entity": {
          name: "CouponAuth",
          extends: "Auth",
          "@discriminatorValue": "Coupon",
          children: [
            { "field.string": { name: "code", "@column": "coupon_code", "@filterable": true } },
            { "field.enum": { name: "tier", "@column": "coupon_tier", "@values": ["Silver", "Gold"] } },
            { "field.long": { name: "accountId", "@column": "coupon_account_id" } },
            { "identity.reference": { name: "fkCouponAccount", "@fields": ["accountId"], "@references": "Account" } },
            { "index.lookup": { name: "idx_coupon_code", "@fields": ["code"] } },
          ],
        },
      },
    ]);

    const expected = buildExpectedSchema(root, { dialect: "postgres" });
    const migrateTable = expected.tables.find((t) => t.name === "auths")!;
    const migrateCols = migrateTable.columns.map((c) => c.name).sort();
    expect(migrateCols).toEqual([
      "bridge_account_id",
      "bridge_code",
      "bridge_tier",
      "coupon_account_id",
      "coupon_code",
      "coupon_tier",
      "id",
      "type",
    ]);

    // Emit inside package tree so drizzle-orm resolves, then inspect via getTableConfig and tsc.
    const genTmpRoot = join(dirname(fileURLToPath(import.meta.url)), "..", ".gen-tmp");
    mkdirSync(genTmpRoot, { recursive: true });
    const tmp = mkdtempSync(join(genTmpRoot, "tph-col-parity-"));
    try {
      const res = await runGen({
        config: defineConfig({
          outDir: tmp,
          dialect: "postgres",
          extStyle: "none",
          dbImport: "./db",
          generators: [namesFile(), entityFile(), queriesFile(), routesFile(), contractTypes(), serviceFile(), serviceRoutesFile()],
        }),
        metadata: root,
      });
      writeFileSync(join(tmp, "db.ts"), "export const db = {} as any;\n", "utf8");

      const mod = (await import(pathToFileURL(join(tmp, "Auth.ts")).href)) as Record<string, unknown>;
      const cfg = getTableConfig(mod.auths as Parameters<typeof getTableConfig>[0]);
      const drizzleCols = cfg.columns.map((c) => c.name).sort();
      expect(drizzleCols).toEqual(migrateCols);

      // Property keys are camelCase of physical column names.
      const tableObj = mod.auths as Record<string, unknown>;
      expect(tableObj.bridgeCode).toBeDefined();
      expect(tableObj.couponCode).toBeDefined();
      expect(tableObj.code).toBeUndefined();
      expect(tableObj.bridgeAccountId).toBeDefined();
      expect(tableObj.couponAccountId).toBeDefined();

      // Lookup indexes point at each subtype's own column.
      const idxCols = Object.fromEntries(
        cfg.indexes.map((idx) => [idx.config.name, idx.config.columns.map((c) => (c as { name: string }).name)]),
      );
      expect(idxCols["idx_bridge_code"]).toEqual(["bridge_code"]);
      expect(idxCols["idx_coupon_code"]).toEqual(["coupon_code"]);

      // Both subtype FK columns carry their own FK reference.
      const fkCols = cfg.foreignKeys.map((fk) => fk.reference().columns.map((c) => c.name)).flat().sort();
      expect(fkCols).toEqual(["bridge_account_id", "coupon_account_id"]);

      // CHECK constraint names match migrate with zero duplicates.
      const drizzleChecks = cfg.checks.map((c) => c.name).sort();
      const migrateChecks = (migrateTable.checks ?? []).map((c) => c.name).sort();
      expect(drizzleChecks).toEqual(migrateChecks);

      // Typecheck all emitted entity, names, and queries files with real tsc (service/routes import
      // runtime-ts, which pins Zod 4 in devDeps vs codegen-ts's Zod 3, and are proven live on PG).
      const files = res.files
        .map((f) => f.path)
        .filter((p) => p.endsWith(".ts") && !p.endsWith(".routes.ts") && !p.includes("/service/") && !p.includes("/transport/"));
      const prog = ts.createProgram(files, {
        strict: true,
        noEmit: true,
        skipLibCheck: true,
        module: ts.ModuleKind.ESNext,
        moduleResolution: ts.ModuleResolutionKind.Bundler,
        target: ts.ScriptTarget.ES2022,
      });
      const diags = ts.getPreEmitDiagnostics(prog);
      expect(diags.map((d) => `${d.file?.fileName}:${d.start} ${ts.flattenDiagnosticMessageText(d.messageText, "\n")}`)).toEqual([]);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("falls back to <subCamel><FieldPascal> when camelCase(column) is already taken", async () => {
    const root = await loadModel([
      authBase([{ "field.string": { name: "bridgeCode", "@column": "base_bridge_code" } }]),
      {
        "object.entity": {
          name: "BridgeAuth",
          extends: "Auth",
          "@discriminatorValue": "Bridge",
          children: [{ "field.string": { name: "code", "@column": "bridge_code" } }],
        },
      },
      {
        "object.entity": {
          name: "CouponAuth",
          extends: "Auth",
          "@discriminatorValue": "Coupon",
          children: [{ "field.string": { name: "code", "@column": "coupon_code" } }],
        },
      },
    ]);

    const base = root.objects().find((o) => o.name === "Auth")! as MetaObject;
    const out = renderDrizzleSchema(base, ctxFor(root, true)).toString();
    expect(out).toContain("bridgeCode: text(AuthNames.fields.bridgeCode.column)");
    expect(out).toContain("bridgeAuthCode: text(BridgeAuthNames.fields.code.column)");
    expect(out).toContain("couponCode: text(CouponAuthNames.fields.code.column)");
  });

  test("mixed default + overridden @column keeps bare key for bare column and drops disambiguated sibling key", async () => {
    const root = await loadModel([
      authBase(),
      {
        "object.entity": {
          name: "BridgeAuth",
          extends: "Auth",
          "@discriminatorValue": "Bridge",
          children: [{ "field.string": { name: "code", "@filterable": true } }],
        },
      },
      {
        "object.entity": {
          name: "CouponAuth",
          extends: "Auth",
          "@discriminatorValue": "Coupon",
          children: [{ "field.string": { name: "code", "@column": "coupon_code", "@filterable": true } }],
        },
      },
      {
        "object.entity": {
          name: "PermitAuth",
          extends: "Auth",
          "@discriminatorValue": "Permit",
          children: [{ "field.string": { name: "approver" } }],
        },
      },
    ]);

    const base = root.objects().find((o) => o.name === "Auth")! as MetaObject;
    const ctx = ctxFor(root);
    const schema = renderDrizzleSchema(base, ctx).toString();
    expect(schema).toContain('code: text("code")');
    expect(schema).toContain('couponCode: text("coupon_code")');

    const routes = renderRoutesFile(base, ctx);
    expect(routes).toContain('columnMap: { discriminator: "type", byValue: { "Coupon": { code: "couponCode" } } }');
    expect(routes).toContain('columnMap: { drop: ["couponCode"] }');
    expect(routes).toContain('columnMap: { fields: { code: "couponCode" } }');
  });

  test("three subtypes where two share a column and a third uses another emit two columns", async () => {
    const root = await loadModel([
      authBase(),
      {
        "object.entity": {
          name: "BridgeAuth",
          extends: "Auth",
          "@discriminatorValue": "Bridge",
          children: [{ "field.string": { name: "code", "@column": "shared_code" } }],
        },
      },
      {
        "object.entity": {
          name: "CouponAuth",
          extends: "Auth",
          "@discriminatorValue": "Coupon",
          children: [{ "field.string": { name: "code", "@column": "shared_code" } }],
        },
      },
      {
        "object.entity": {
          name: "PermitAuth",
          extends: "Auth",
          "@discriminatorValue": "Permit",
          children: [{ "field.string": { name: "code", "@column": "permit_code" } }],
        },
      },
    ]);

    const expected = buildExpectedSchema(root, { dialect: "postgres" });
    expect(expected.tables[0]!.columns.map((c) => c.name).sort()).toEqual(["id", "permit_code", "shared_code", "type"]);

    const base = root.objects().find((o) => o.name === "Auth")! as MetaObject;
    const schema = renderDrizzleSchema(base, ctxFor(root)).toString();
    expect(schema).toContain('sharedCode: text("shared_code")');
    expect(schema).toContain('permitCode: text("permit_code")');
  });

  test("same column name across subtypes produces no columnMap across all generators and keeps bare key", async () => {
    const root = await loadModel([
      authBase(),
      {
        "object.entity": {
          name: "BridgeAuth",
          extends: "Auth",
          "@discriminatorValue": "Bridge",
          children: [
            { "field.string": { name: "code", "@column": "shared_code", "@filterable": true } },
            {
              "field.enum": {
                name: "status",
                "@column": "shared_status",
                "@values": ["draft", "done"],
                "@default": "draft",
                children: [{ "transition.action": { name: "finish", "@from": ["draft"], "@to": "done", "@public": true } }],
              },
            },
          ],
        },
      },
      {
        "object.entity": {
          name: "CouponAuth",
          extends: "Auth",
          "@discriminatorValue": "Coupon",
          children: [
            { "field.string": { name: "code", "@column": "shared_code", "@filterable": true } },
            {
              "field.enum": {
                name: "status",
                "@column": "shared_status",
                "@values": ["draft", "done"],
                "@default": "draft",
                children: [{ "transition.action": { name: "finish", "@from": ["draft"], "@to": "done", "@public": true } }],
              },
            },
          ],
        },
      },
      {
        "object.value": {
          name: "FinishOneInput",
          children: [{ "field.long": { name: "couponId", extends: "CouponAuth.id" } }],
        },
      },
      {
        "object.value": {
          name: "FinishAllInput",
          children: [{ "field.long": { name: "couponIds", extends: "CouponAuth.id", isArray: true } }],
        },
      },
      {
        "api.operational": {
          name: "Ops",
          children: [
            { "operation.command": { name: "finishOne", "@objectRef": "CouponAuth", "@inputRef": "FinishOneInput", "@outputRef": "CouponAuth", "@transitions": ["finish"], "@public": true } },
            { "operation.command": { name: "finishAll", "@objectRef": "CouponAuth", "@inputRef": "FinishAllInput", "@transitions": ["finish"], "@public": true } },
          ],
        },
      },
    ]);

    const base = root.objects().find((o) => o.name === "Auth")! as MetaObject;
    const ctx = ctxFor(root);
    const entity = renderEntityFile(base, ctx);
    const queries = renderQueriesFile(base, ctx);
    const routes = renderRoutesFile(base, ctx);

    expect(entity).toContain('code: text("shared_code")');
    expect(entity).not.toContain("sharedCode");
    expect(entity).not.toContain("columnMap");
    expect(queries).not.toContain("sharedCode");
    expect(routes).not.toContain("columnMap");

    const genTmpRoot = join(dirname(fileURLToPath(import.meta.url)), "..", ".gen-tmp");
    mkdirSync(genTmpRoot, { recursive: true });
    const tmp = mkdtempSync(join(genTmpRoot, "tph-col-same-"));
    try {
      const res = await runGen({
        config: defineConfig({
          outDir: tmp,
          dialect: "postgres",
          extStyle: "none",
          dbImport: "./db",
          generators: [namesFile(), entityFile(), queriesFile(), routesFile(), contractTypes(), serviceFile(), serviceRoutesFile()],
        }),
        metadata: root,
      });
      for (const f of res.files) {
        const text = await Bun.file(f.path).text();
        expect(text).not.toContain("columnMap");
        expect(text).not.toContain("timestampWireMapped");
        expect(text).not.toContain("sharedCode");
        expect(text).not.toContain("sharedStatus");
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("flat M:N routes onto a colliding TPH target pass its columnMap, and a field named disc still compiles", async () => {
    const reference = (name: string, field: string, target: string) => ({
      "identity.reference": { name, "@fields": [field], "@references": target },
    });
    const subtype = (name: string, value: string, column: string) => ({
      "object.entity": {
        name,
        extends: "Auth",
        "@discriminatorValue": value,
        children: [{ "field.string": { name: "disc", "@column": column } }],
      },
    });
    const root = await loadModel([
      authBase(),
      subtype("BridgeAuth", "Bridge", "bridge_disc"),
      subtype("CouponAuth", "Coupon", "coupon_disc"),
      {
        "object.entity": {
          name: "User",
          children: [
            { "source.rdb": { "@table": "users" } },
            { "field.long": { name: "id" } },
            { "identity.primary": { name: "pk", "@fields": ["id"] } },
            { "relationship.association": { name: "auths", "@cardinality": "many", "@objectRef": "Auth", "@through": "UserAuth" } },
            { "relationship.association": { name: "coupons", "@cardinality": "many", "@objectRef": "CouponAuth", "@through": "UserCoupon" } },
          ],
        },
      },
      ...[["UserAuth", "Auth"], ["UserCoupon", "CouponAuth"]].map(([name, target]) => ({
        "object.entity": {
          name,
          children: [
            { "source.rdb": { "@table": name!.toLowerCase() } },
            { "field.long": { name: "userId" } },
            { "field.long": { name: "authId" } },
            { "identity.primary": { name: "pk", "@fields": ["userId", "authId"] } },
            reference("user", "userId", "User"),
            reference("auth", "authId", target!),
          ],
        },
      })),
    ]);
    const ctx = ctxFor(root);
    const object = (name: string) => root.objects().find((o) => o.name === name)! as MetaObject;

    const routes = renderRoutesFile(object("User"), ctx);
    expect(routes).toContain('columnMap: { discriminator: "type", byValue: { "Bridge": { disc: "bridgeDisc" }, "Coupon": { disc: "couponDisc" } } },');
    expect(routes).toContain('columnMap: { fields: { disc: "couponDisc" }, drop: ["bridgeDisc"] },');

    const queries = renderQueriesFile(object("Auth"), ctx);
    expect(() => new Bun.Transpiler({ loader: "ts" }).transformSync(queries)).not.toThrow();
  });
});
