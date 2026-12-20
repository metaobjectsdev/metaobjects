// `api.guard: required` emit checks across flat routes (Fastify & Hono), routes index,
// service operations, service transports, and OpenAPI security overrides (ADR-0066 Amendment 1).
import { describe, test, expect } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { loadUris, type ApiGuardMode } from "@metaobjectsdev/metadata";
import { defineConfig, runGen } from "../src/index.js";
import {
  contractTypes,
  entityFile,
  openApiFile,
  routesFile,
  routesFileHono,
  serviceFile,
  serviceRoutesFile,
  serviceRoutesHonoFile,
} from "../src/generators/index.js";

const REPO_ROOT = resolve(import.meta.dir, "..", "..", "..", "..", "..");
const GUARDED_META = join(REPO_ROOT, "fixtures", "api-contract-conformance", "guarded", "meta.json");

async function generate(guard: ApiGuardMode | undefined) {
  const loaded = await loadUris([pathToFileURL(GUARDED_META).href]);
  if (loaded.errors.length > 0) throw new Error(loaded.errors.map((e) => e.message).join("\n"));
  if (guard !== undefined) loaded.root.apiGuard = guard;
  const dir = mkdtempSync(join(tmpdir(), "routes-guard-"));
  try {
    await runGen({
      config: defineConfig({
        outDir: dir,
        dialect: "postgres",
        apiPrefix: "/api",
        dbImport: "./db",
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
      metadata: loaded.root,
      genStateDir: join(dir, ".gen-state"),
    });
    const read = (rel: string) => readFileSync(join(dir, rel), "utf8");
    return {
      itemRoutes: read("Item.routes.ts"),
      itemSummaryRoutes: read("ItemSummary.routes.ts"),
      categoryTotalsRoutes: read("CategoryTotals.routes.ts"),
      assetRoutes: read("Asset.routes.ts"),
      routesIndex: read("routes.index.ts"),
      itemRoutesHono: read("Item.routes.hono.ts"),
      routesIndexHono: read("routes.index.hono.ts"),
      serviceIndex: read("acme/catalog/service/index.ts"),
      listItems: read("acme/catalog/service/listItems.ts"),
      tagsOfItem: read("acme/catalog/service/tagsOfItem.ts"),
      serviceFastify: read("acme/catalog/transport/fastify.ts"),
      serviceHono: read("acme/catalog/transport/hono.ts"),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("api.guard: required codegen emit", () => {
  test("flat routes, routes index, service and transports emit required policy and getActor under required", async () => {
    const out = await generate("required");

    // Fastify flat entity + M:N
    expect(out.itemRoutes).toContain("export type ItemPermission =");
    expect(out.itemRoutes).toContain('"acme::catalog.Item.list"');
    expect(out.itemRoutes).toContain('"acme::catalog.Tag.list"');
    expect(out.itemRoutes).toContain("export interface ItemRoutesOptions<A = unknown>");
    expect(out.itemRoutes).toContain("readonly policy: RoutePolicy<ItemPermission, A>;");
    expect(out.itemRoutes).toContain("readonly getActor: (request: FastifyRequest)");
    expect(out.itemRoutes).toContain("export async function itemRoutes<A = unknown>(fastify: FastifyInstance, opts: ItemRoutesOptions<A>)");
    expect(out.itemRoutes).toContain('permission: "acme::catalog.Tag.list"');
    expect(out.itemRoutes).toContain("Auth: guarded (`api.guard: required`)");

    // Projection and report
    expect(out.itemSummaryRoutes).toContain('export type ItemSummaryPermission = "acme::catalog.ItemSummary.list" | "acme::catalog.ItemSummary.get";');
    expect(out.categoryTotalsRoutes).toContain('export type CategoryTotalsPermission = "acme::catalog.CategoryTotals.list";');

    // TPH base + subtypes
    expect(out.assetRoutes).toContain('"acme::catalog.Asset.list"');
    expect(out.assetRoutes).toContain('"acme::catalog.BookAsset.create"');
    expect(out.assetRoutes).toContain('"acme::catalog.VideoAsset.delete"');

    // Routes index (Fastify & Hono)
    expect(out.routesIndex).toContain("export interface AllRoutesOptions<A = unknown>");
    expect(out.routesIndex).toContain("await itemRoutes(fastify, opts);");
    expect(out.routesIndexHono).toContain("export interface AllHonoRoutesDeps<A = unknown>");
    expect(out.routesIndexHono).toContain("registerItemRoutes(app, deps);");

    // Hono flat entity
    expect(out.itemRoutesHono).toContain("export type ItemPermission =");
    expect(out.itemRoutesHono).toContain("export interface ItemHonoRoutesDeps<A = unknown>");
    expect(out.itemRoutesHono).toContain("readonly policy: RoutePolicy<ItemPermission, A>;");
    expect(out.itemRoutesHono).toContain("readonly getActor: (c: Context)");

    // Service index + operations + M:N + transports
    expect(out.serviceIndex).toContain("export type CatalogPermission =");
    expect(out.serviceIndex).toContain('"acme::catalog.Item.list"');
    expect(out.serviceIndex).toContain('"acme::catalog.BookAsset.update"');
    expect(out.serviceIndex).toContain("readonly policy: CatalogPolicy<A>;");
    expect(out.listItems).toContain('await checkPermission(deps.policy, "acme::catalog.Item.list", opts.actor, undefined, undefined, db);');
    expect(out.tagsOfItem).toContain('await checkPermission(deps.policy, "acme::catalog.Tag.list", opts.actor, undefined, undefined, db);');
    expect(out.serviceFastify).toContain("readonly getActor: (request: FastifyRequest)");
    expect(out.serviceHono).toContain("readonly getActor: (c: Context)");
  });

  test("api.guard: open and absent emit no guard options or checkPermission on derived CRUD", async () => {
    for (const mode of [undefined, "open"] as const) {
      const out = await generate(mode);
      expect(out.itemRoutes).not.toContain("ItemRoutesOptions");
      expect(out.itemRoutes).not.toContain("guard:");
      expect(out.itemRoutesHono).not.toContain("ItemHonoRoutesDeps");
      expect(out.serviceIndex).not.toContain("CatalogPermission");
      expect(out.listItems).not.toContain("checkPermission");
      expect(out.tagsOfItem).not.toContain("checkPermission");
      expect(out.serviceFastify).toContain("readonly getActor?:");
      expect(out.serviceHono).toContain("readonly getActor?:");
    }
  });

  test("openApiFile security and securitySchemes options override the default bearer under api.guard: required", async () => {
    const loaded = await loadUris([pathToFileURL(GUARDED_META).href]);
    if (loaded.errors.length > 0) throw new Error(loaded.errors.map((e) => e.message).join("\n"));
    loaded.root.apiGuard = "required";
    const dir = mkdtempSync(join(tmpdir(), "openapi-guard-override-"));
    try {
      await runGen({
        config: defineConfig({
          outDir: dir,
          dialect: "postgres",
          apiPrefix: "/api",
          generators: [
            openApiFile({
              title: "custom-auth",
              version: "1.0.0",
              securitySchemes: { apiKey: { type: "apiKey", in: "header", name: "X-API-Key" } },
              security: [{ apiKey: [] }],
            }),
          ],
        }),
        metadata: loaded.root,
        genStateDir: join(dir, ".gen-state"),
      });
      const doc = JSON.parse(readFileSync(join(dir, "openapi.json"), "utf8")) as {
        security?: unknown;
        components?: { securitySchemes?: Record<string, unknown> };
        paths?: Record<string, Record<string, { security?: unknown; responses?: Record<string, unknown> }>>;
      };
      expect(doc.security).toEqual([{ apiKey: [] }]);
      expect(Object.keys(doc.components?.securitySchemes ?? {})).toEqual(["apiKey"]);
      const listOp = doc.paths?.["/api/items"]?.["get"];
      expect(listOp?.security).toBeUndefined();
      expect(listOp?.responses?.["401"]).toBeDefined();
      expect(listOp?.responses?.["403"]).toBeDefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
