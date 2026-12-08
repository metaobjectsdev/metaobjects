// A required `@formExclude` field (a scope column the server stamps, such as a tenant id) is
// never rendered, so the create form must not validate against a schema that requires it:
// handleSubmit would never fire. The create resolver omits it; the edit resolver (the PATCH
// schema, where nothing is required) is unchanged.
import { describe, test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { MetaDataLoader, InMemoryStringSource, type MetaObject, type MetaRoot } from "@metaobjectsdev/metadata";
import { renderFormFile } from "../src/templates/form-file.js";
import { makeRenderContext, buildPkMap, buildRelationMap } from "@metaobjectsdev/codegen-ts";

const FIXTURE = readFileSync(join(import.meta.dir, "fixtures", "form-exclude-scope.json"), "utf8");

async function render(name: string): Promise<string> {
  const { root, errors } = await new MetaDataLoader().load([new InMemoryStringSource(FIXTURE, { id: "scope.json" })]);
  if (errors.length > 0) throw new Error(errors.map((e) => e.message).join("; "));
  const entity = (root as MetaRoot).objects().find((o) => o.name === name)! as MetaObject;
  return renderFormFile(
    entity,
    makeRenderContext({
      dialect: "postgres",
      loadedRoot: root,
      outDir: "/x",
      dbImport: "../db",
      extStyle: "none",
      apiPrefix: "/api",
      pkMap: buildPkMap(root),
      relationMap: buildRelationMap(root),
    }),
  );
}

describe("generated form — a required @formExclude scope column", () => {
  test("the create resolver omits it, and only it", async () => {
    const out = await render("Person");
    expect(out).toContain("PersonInsertSchema.omit({ unitId: true })");
    // An optional @formExclude field is not required, so it needs no omission.
    expect(out).not.toContain("note: true");
    // The edit path validates against the PATCH schema, as before.
    expect(out).toContain("? PersonUpdateSchema :");
    expect(out).not.toContain("PersonUpdateSchema.omit");
    // Never rendered.
    expect(out).not.toMatch(/name=["{]?unitId/);
  });

  test("a required credential (view.password, no @formExclude) is omitted from the create schema too", async () => {
    const out = await render("Account");
    expect(out).toContain("AccountInsertSchema.omit({ passwordHash: true })");
    expect(out).not.toContain("email: true");
    expect(out).not.toContain("AccountUpdateSchema.omit");
    expect(out).not.toMatch(/name=["{]?passwordHash/);
  });

  test("a refined schema cannot be .omit()ed, so it is left as it was", async () => {
    const out = await render("Booking");
    expect(out).not.toContain("BookingInsertSchema.omit");
  });
});
