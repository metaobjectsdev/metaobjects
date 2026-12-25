// P1: `@secret: true` on `field.*` marks a credential without needing `view.password`
// (and works through `extends`, reports, filters, sorts, routes, and exports).

import { describe, expect, test } from "bun:test";
import { InMemoryStringSource, MetaDataLoader, reportReadModel, type MetaObject, type MetaRoot } from "@metaobjectsdev/metadata";
import { routesFile } from "../src/generators/routes-file.js";
import { routesFileHono } from "../src/generators/routes-file-hono.js";
import { makeRenderContext } from "../src/render-context.js";
import { buildPkMap } from "../src/pk-resolver.js";
import { buildRelationMap } from "../src/relation-resolver.js";
import { isCredentialField } from "../src/api-surface.js";
import { generatableObjects } from "../src/source-detect.js";
import { exportColumns } from "../src/templates/report-export-file.js";
import { isFilterableField, isSortableField } from "../src/templates/filter-shared.js";
import type { EmittedFile, Generator, GenContext } from "../src/generator.js";

const MODEL = {
  "metadata.root": {
    package: "acme::secrets",
    children: [
      { "field.string": { name: "SecretToken", abstract: true, "@secret": true } },
      {
        "object.entity": {
          name: "Account",
          children: [
            { "source.rdb": { "@table": "accounts" } },
            { "field.long": { name: "id", "@filterable": true, "@sortable": true } },
            { "field.string": { name: "name", "@required": true, "@maxLength": 100, "@filterable": true } },
            { "field.string": { name: "apiKey", "@maxLength": 100, "@secret": true, "@filterable": true, "@sortable": true } },
            { "field.string": { name: "recoveryToken", extends: "SecretToken", "@filterable": true, "@sortable": true } },
            { "dimension.attribute": { name: "byName", "@of": "Account.name" } },
            { "dimension.attribute": { name: "byKey", "@of": "Account.apiKey" } },
            { "measure.aggregate": { name: "count", "@agg": "count", "@of": "Account.id" } },
            { "identity.primary": { name: "id", "@fields": ["id"], "@generation": "increment" } },
          ],
        },
      },
      {
        "object.report": {
          name: "AccountAudit",
          "@from": "Account",
          "@dimensions": ["byName", "byKey"],
          "@measures": ["count"],
          children: [{ "source.rdb": { "@table": "v_account_audit", "@kind": "view" } }],
        },
      },
    ],
  },
};

async function generate(gen: Generator, root: MetaRoot): Promise<EmittedFile[]> {
  const renderContext = makeRenderContext({
    outputLayout: "flat",
    dialect: "postgres",
    loadedRoot: root,
    outDir: "/x",
    dbImport: "./db",
    pkMap: buildPkMap(root),
    relationMap: buildRelationMap(root),
    includeNames: true,
  });
  const ctx: GenContext = {
    entities: generatableObjects(root.objects(), root),
    loadedRoot: root,
    matches: (e: MetaObject) => gen.filter?.(e) ?? true,
    projectRoot: "/x",
    config: { outputLayout: "flat", outDir: "/x", extStyle: "none", dbImport: "./db", dialect: "postgres" } as never,
    renderContext,
    warn: () => {},
  };
  return await gen.generate(ctx);
}

describe("@secret: true credential predicate (without view.password)", () => {
  test("recognizes direct and inherited @secret: true and hides/strips them across routes, allowlists, and report exports", async () => {
    const loaded = await new MetaDataLoader({ strict: true }).load([
      new InMemoryStringSource(JSON.stringify(MODEL), { id: "meta.secrets.json" }),
    ]);
    expect(loaded.errors).toEqual([]);
    const root = loaded.root;

    const account = root.objects().find((o) => o.name === "Account")!;
    expect(isCredentialField(account.findField("apiKey")!)).toBe(true);
    expect(isCredentialField(account.findField("recoveryToken")!)).toBe(true);
    expect(isCredentialField(account.findField("name")!)).toBe(false);
    expect(isFilterableField(account.findField("apiKey")!)).toBe(false);
    expect(isFilterableField(account.findField("recoveryToken")!)).toBe(false);
    expect(isFilterableField(account.findField("name")!)).toBe(true);
    expect(isSortableField(account.findField("apiKey")!)).toBe(false);
    expect(isSortableField(account.findField("recoveryToken")!)).toBe(false);
    expect(isSortableField(account.findField("name")!)).toBe(true);

    const fastifyFiles = await generate(routesFile(), root);
    const accountRoute = fastifyFiles.find((f) => f.path.startsWith("Account.routes"))!.content.replace(/\s+/g, " ");
    expect(accountRoute).toContain('hiddenColumns: ["apiKey", "recoveryToken"]');
    expect(accountRoute).toContain('writeDeniedColumns: ["apiKey", "recoveryToken"]');

    const reportRoute = fastifyFiles.find((f) => f.path.startsWith("AccountAudit.routes"))!.content.replace(/\s+/g, " ");
    expect(reportRoute).toContain('hiddenColumns: ["byKey"]');

    const honoFiles = await generate(routesFileHono(), root);
    const honoReportRoute = honoFiles.find((f) => f.path.startsWith("AccountAudit.routes"))!.content.replace(/\s+/g, " ");
    expect(honoReportRoute).toContain('hiddenColumns: ["byKey"]');

    const auditModel = reportReadModel(root.objects().find((o) => o.name === "AccountAudit")!, root);
    expect(isCredentialField(auditModel.fields().find((f) => f.name === "byKey")!)).toBe(true);
    expect(exportColumns(auditModel).map((c) => c.name)).toEqual(["byName", "count"]);
  });
});
