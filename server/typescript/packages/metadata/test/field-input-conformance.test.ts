import { describe, expect, test } from "bun:test";
import { proveCase } from "@metaobjectsdev/conformance/proof";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { InMemoryStringSource, MetaDataLoader, takesInput } from "../src/index.js";

const CORPUS = resolve(import.meta.dir, "../../../../../fixtures/field-input-conformance");

interface ExpectedCase {
  object: string;
  field: string;
  create: boolean;
  update: boolean;
}

describe("field-input-conformance (takesInput)", () => {
  test("matches expected.json for every object and field", async () => {
    const expected = JSON.parse(readFileSync(join(CORPUS, "expected.json"), "utf8")) as { cases: ExpectedCase[] };
    const { root, errors } = await new MetaDataLoader({ strict: true }).load([
      new InMemoryStringSource(readFileSync(join(CORPUS, "model.json"), "utf8"), { id: "model.json" }),
    ]);
    expect(errors.map((e) => e.message)).toEqual([]);

    for (const c of expected.cases) {
      const obj = root.objects().find((o) => o.name === c.object);
      expect(obj, `object ${c.object}`).toBeDefined();
      const field = obj!.findField(c.field);
      expect(field, `field ${c.object}.${c.field}`).toBeDefined();
      expect(takesInput(field!, "create"), `${c.object}.${c.field} create`).toBe(c.create);
      expect(takesInput(field!, "update"), `${c.object}.${c.field} update`).toBe(c.update);
      expect(takesInput(field!, "create", obj!), `${c.object}.${c.field} create (with owner)`).toBe(c.create);
      expect(takesInput(field!, "update", obj!), `${c.object}.${c.field} update (with owner)`).toBe(c.update);
    }
    proveCase("field-input-conformance/expected");
  });
});
