// ADR-0072: what the OpenAPI document and the API docs say about a project with `tenancy`. The owner
// is in no request body, a verb that answers 405 is not offered, and an operation on a tenant's rows
// needs an actor whatever `api.guard` says. Over the shared tenant corpus' model.

import { beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { InMemoryStringSource, MetaDataLoader, type MetaRoot, type TenancySettings } from "@metaobjectsdev/metadata";
import { buildOpenApiDocument } from "../src/contract/build-openapi.js";
import { buildApiModel } from "../src/generators/api-model.js";
import { buildRelationMap } from "../src/relation-resolver.js";

const CORPUS = resolve(import.meta.dir, "../../../../../fixtures/api-contract-conformance/tenant");
const CONFIG = JSON.parse(readFileSync(resolve(CORPUS, ".metaobjects/config.json"), "utf8")) as { tenancy: TenancySettings };

interface Operation {
  responses: Record<string, { description: string }>;
  security?: unknown;
  description?: string;
}
interface Document {
  paths: Record<string, Record<string, Operation>>;
  components: { schemas: Record<string, { properties?: Record<string, unknown> }> };
}

let root: MetaRoot;
beforeEach(async () => {
  const json = readFileSync(resolve(CORPUS, "meta.json"), "utf8");
  const res = await new MetaDataLoader().load([new InMemoryStringSource(json, { id: "meta.json", format: "json" })]);
  expect(res.errors).toEqual([]);
  root = res.root;
  root.tenancy = CONFIG.tenancy;
});

function openApi(values = false): Document {
  const objects = root.objects().filter((o) => !o.isAbstract && (values || o.subType !== "value"));
  return buildOpenApiDocument({
    root,
    objects,
    apiPrefix: "",
    relationMap: buildRelationMap(root),
    reportExport: false,
  }) as unknown as Document;
}

const verbs = (doc: Document, path: string): string[] => Object.keys(doc.paths[path] ?? {}).filter((k) => k !== "parameters").sort();

describe("the OpenAPI document under tenancy", () => {
  test("the owner is in no request body and stays in the row", () => {
    const { schemas } = openApi().components;
    for (const name of ["ProjectCreate", "ProjectUpdate", "RoleCreate", "RoleUpdate", "MemberRoleCreate"]) {
      expect(Object.keys(schemas[name]!.properties!), name).not.toContain("orgId");
    }
    expect(Object.keys(schemas["Project"]!.properties!)).toContain("orgId");
  });

  test("a verb that answers 405 is not offered", () => {
    const doc = openApi();
    expect(verbs(doc, "/regions")).toEqual(["get"]);
    expect(verbs(doc, "/regions/{id}")).toEqual(["get"]);
    expect(doc.paths["/regions"]!["get"]!.description).toContain("405");
    expect(verbs(doc, "/orgs")).toEqual(["get"]);
    expect(verbs(doc, "/orgs/{id}")).toEqual(["delete", "get", "patch", "put"]);
    expect(verbs(doc, "/projects")).toEqual(["get", "post"]);
  });

  test("an operation on a tenant's rows needs an actor under an open guard; a shared read does not", () => {
    const doc = openApi();
    const get = doc.paths["/projects/{id}"]!["get"]!;
    expect(get.responses["401"]).toBeDefined();
    expect(get.responses["403"]!.description).toBe('The actor has no tenant: error "forbidden".');
    expect(get.security).toEqual([{ bearer: [] }]);
    const shared = doc.paths["/regions"]!["get"]!;
    expect(shared.responses["401"]).toBeUndefined();
    expect(shared.security).toBeUndefined();
  });

  test("a write to a shared-defaults row says a built-in one is refused", () => {
    root.apiGuard = "required";
    const doc = openApi();
    expect(doc.paths["/roles/{id}"]!["patch"]!.responses["403"]!.description).toContain("built-in");
    expect(doc.paths["/roles/{id}"]!["get"]!.responses["403"]!.description).not.toContain("built-in");
    expect(doc.paths["/roles/{id}"]!["get"]!.responses["403"]!.description).toContain("Role.get");
  });

  test("a command over a list of keys has the many-rows address and says one key can refuse it", () => {
    const doc = openApi(true);
    expect(Object.keys(doc.paths).filter((p) => p.endsWith("/names"))).toEqual(["/projects/names"]);
    expect(doc.paths["/projects/names"]!["post"]!.responses["404"]).toBeDefined();
  });

  test("with no tenancy the document says nothing of it", () => {
    root.tenancy = undefined;
    const doc = openApi();
    expect(JSON.stringify(doc)).not.toMatch(/tenant/i);
    expect(verbs(doc, "/regions")).toEqual(["get", "post"]);
    expect(Object.keys(doc.components.schemas["ProjectCreate"]!.properties!)).toContain("orgId");
  });
});

test("the API docs list only the verbs a tenant has", () => {
  const rest = (name: string) =>
    buildApiModel(root, { loadedRoot: root }).units.find((u) => u.node === name)!.symbols.filter((s) => s.kind === "rest").map((s) => s.signature).sort();
  expect(rest("Region")).toEqual(["GET /regions", "GET /regions/:id"]);
  expect(rest("Org").some((s) => s.startsWith("POST"))).toBe(false);
});
