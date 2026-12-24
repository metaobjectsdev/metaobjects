// ADR-0072: the server stamps the owner of a tenant's row, so a generated form neither renders it nor
// asks for it. Without `tenancy` the same field is an ordinary input.
import { describe, test, expect } from "bun:test";
import { MetaDataLoader, InMemoryStringSource, type TenancySettings } from "@metaobjectsdev/metadata";
import { renderFormFile } from "../src/templates/form-file.js";
import { makeRenderContext, buildPkMap, buildRelationMap } from "@metaobjectsdev/codegen-ts";

const pk = { "identity.primary": { name: "id", "@fields": "id", "@generation": "increment" } };

async function form(tenancy: TenancySettings | undefined): Promise<string> {
  const { root, errors } = await new MetaDataLoader().load([
    new InMemoryStringSource(
      JSON.stringify({
        "metadata.root": {
          package: "demo",
          children: [
            { "object.entity": { name: "Org", children: [{ "source.rdb": { "@table": "orgs" } }, { "field.long": { name: "id" } }, pk] } },
            {
              "object.entity": {
                name: "Note",
                children: [
                  { "source.rdb": { "@table": "notes" } },
                  { "field.long": { name: "id" } },
                  { "field.long": { name: "orgId", "@required": true } },
                  { "field.string": { name: "title", "@required": true } },
                  pk,
                  { "identity.reference": { name: "fkOrg", "@fields": "orgId", "@references": "Org" } },
                ],
              },
            },
          ],
        },
      }),
      { id: "notes.json" },
    ),
  ]);
  expect(errors).toEqual([]);
  root.tenancy = tenancy;
  const pkMap = buildPkMap(root);
  const note = root.objects().find((o) => o.name === "Note")!;
  return renderFormFile(note, makeRenderContext({ dialect: "postgres", loadedRoot: root, pkMap, relationMap: buildRelationMap(root) } as Parameters<typeof makeRenderContext>[0]));
}

describe("generated form — the owner of a tenant's row", () => {
  test("is neither rendered nor omitted by name", async () => {
    const out = await form({ tenant: "demo::Org", shared: [], sharedDefaults: [], ownedBy: {} });
    expect(out).toContain("title");
    expect(out).not.toContain("orgId");
  });

  test("is an ordinary field without tenancy", async () => {
    expect(await form(undefined)).toContain("orgId");
  });
});
