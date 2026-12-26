// Issue #95 — nested value-object sub-forms in formFile.
//
// A `field.object` with an `@objectRef` to a value object is a nested sub-shape
// (commonly stored as jsonb). The form must NOT bind a single flat <input> to
// the nested object — it must recurse into the referenced value-object's fields
// and emit a labeled <fieldset> (a nested sub-form) with one bound control per
// sub-field, using react-hook-form nested field paths. Arrays of value objects
// get a useFieldArray-based repeatable group.

import { describe, test, expect } from "bun:test";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import {
  MetaDataLoader,
  InMemoryStringSource,
  type MetaObject,
  type MetaRoot,
} from "@metaobjectsdev/metadata";
import { renderFormFile } from "../src/templates/form-file.js";
import { makeRenderContext, buildPkMap, buildRelationMap } from "@metaobjectsdev/codegen-ts";

async function loadModel(): Promise<{ root: MetaRoot; agent: MetaObject }> {
  const loader = new MetaDataLoader();
  const { root, errors } = await loader.load([
    new InMemoryStringSource(
      JSON.stringify({
        "metadata.root": {
          package: "demo",
          children: [
            {
              "object.value": {
                name: "LlmConfig",
                children: [
                  { "field.string": { name: "model", "@required": true } },
                  { "field.double": { name: "temperature" } },
                  { "field.decimal": { name: "budget", "@precision": 12, "@scale": 2 } },
                  { "field.int": { name: "retries" } },
                ],
              },
            },
            {
              "object.value": {
                name: "Tool",
                children: [
                  { "field.string": { name: "toolName", "@required": true } },
                  { "field.boolean": { name: "enabled" } },
                ],
              },
            },
            {
              "object.entity": {
                name: "Agent",
                children: [
                  { "source.rdb": { "@table": "agents" } },
                  { "field.long": { name: "id" } },
                  { "identity.primary": { name: "id", "@fields": "id", "@generation": "increment" } },
                  { "field.string": { name: "name", "@required": true } },
                  { "field.object": { name: "llmConfig", "@objectRef": "LlmConfig" } },
                  { "field.object": { name: "tools", isArray: true, "@objectRef": "Tool" } },
                ],
              },
            },
          ],
        },
      }),
      { id: "agent.json" },
    ),
  ]);
  if (errors.length > 0) throw new Error(errors.map((e) => e.message).join("; "));
  const find = (n: string) => root.objects().find((o) => o.name === n)! as MetaObject;
  return { root, agent: find("Agent") };
}

function ctxFor(root: MetaRoot) {
  return makeRenderContext({
    dialect: "postgres",
    loadedRoot: root,
    outDir: "/x",
    dbImport: "../db",
    extStyle: "none",
    apiPrefix: "/api",
    pkMap: buildPkMap(root),
    relationMap: buildRelationMap(root),
  });
}

describe("issue #95 — nested value-object sub-forms", () => {
  test("a field.object @objectRef renders a <fieldset> sub-form, not a flat <input>", async () => {
    const { root, agent } = await loadModel();
    const out = renderFormFile(agent, ctxFor(root));

    // A scalar field is unchanged: still bound via form.input.<field>.
    expect(out).toContain("{...form.input.name}");

    // The nested value object renders as a labeled fieldset, NOT a flat input.
    expect(out).toContain("<fieldset");
    expect(out).toContain("<legend");
    expect(out).not.toContain("{...form.input.llmConfig}");

    // Each VO sub-field is bound via a react-hook-form nested path.
    expect(out).toContain('form.register("llmConfig.model")');
    // A number member converts its input with the runtime's `numberValueAs`; a decimal keeps its string.
    expect(out).toContain('form.register("llmConfig.temperature", { setValueAs: numberValueAs(false) })');
    expect(out).toContain('form.register("llmConfig.budget")');
  });

  test("fractional sub-fields are submittable: double step=any, decimal text/decimal, int unchanged", async () => {
    const { root, agent } = await loadModel();
    const out = renderFormFile(agent, ctxFor(root));
    const line = (name: string) => out.match(new RegExp(`<input[^>]*register\\("llmConfig\\.${name}"[^>]*>`))?.[0].replace(/\s+/g, " ") ?? "";
    expect(line("temperature")).toContain('type="number" step="any"');
    expect(line("budget")).toContain('type="text" inputMode="decimal"');
    expect(line("retries")).toContain('type="number"');
    expect(line("retries")).not.toContain("step");
  });

  test("an array of value objects renders a useFieldArray repeatable group", async () => {
    const { root, agent } = await loadModel();
    const out = renderFormFile(agent, ctxFor(root));

    // No flat input bound to the object array.
    expect(out).not.toContain("{...form.input.tools}");

    // useFieldArray wiring + per-element registration via the indexed path.
    expect(out).toContain("useFieldArray");
    expect(out).toContain("toolName");
    expect(out).toContain("enabled");
    expect(out).toContain("tools.${index}.toolName");
  });

  test("formFile works unchanged for entities referencing @provided value objects (jsonb + flattened)", async () => {
    let repoRoot = import.meta.dir;
    while (!existsSync(join(repoRoot, "fixtures")) || !existsSync(join(repoRoot, "server"))) {
      repoRoot = dirname(repoRoot);
    }
    const fxDir = join(repoRoot, "fixtures", "codegen-conformance", "provided-value-object", "input");
    const sources = readdirSync(fxDir)
      .filter((f) => f.endsWith(".json"))
      .sort()
      .map((f) => new InMemoryStringSource(readFileSync(join(fxDir, f), "utf-8"), { id: f, format: "json" }));
    const { root, errors } = await new MetaDataLoader().load(sources);
    expect(errors).toEqual([]);

    const ctx = makeRenderContext({
      dialect: "postgres",
      loadedRoot: root,
      outDir: "/x",
      dbImport: "../db",
      extStyle: "none",
      apiPrefix: "/api",
      pkMap: buildPkMap(root),
      relationMap: buildRelationMap(root),
      providedEnumModule: { "acme::common": "@acme/money", "acme::geo": "@acme/geo" },
    });

    const order = root.objects().find((o) => o.name === "Order")! as MetaObject;
    const orderForm = renderFormFile(order, ctx);
    expect(orderForm).toContain('form.register("total.amount"');
    expect(orderForm).toContain('form.register("total.currency")');
    expect(orderForm).not.toContain("./Money");

    const shipment = root.objects().find((o) => o.name === "Shipment")! as MetaObject;
    const shipmentForm = renderFormFile(shipment, ctx);
    expect(shipmentForm).toContain("destinationStreet");
    expect(shipmentForm).toContain("destinationCity");
    expect(shipmentForm).not.toContain("./Address");
  });
});
