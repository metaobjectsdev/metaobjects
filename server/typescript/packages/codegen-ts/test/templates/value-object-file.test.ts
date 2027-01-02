import { describe, test, expect } from "bun:test";
import {
  FIELD_SUBTYPE_STRING,
  FIELD_SUBTYPE_FLOAT,
  FIELD_SUBTYPE_ENUM,
  FIELD_SUBTYPE_OBJECT,
  OBJECT_SUBTYPE_VALUE,
  MetaDataLoader,
  InMemoryStringSource,
} from "@metaobjectsdev/metadata";
import { metaObject, metaField } from "../_meta-build.js";
import { renderValueObjectFile, writeValueObjectFile } from "../../src/templates/value-object-file.js";
import { TsWriter } from "../../src/writer/ts-writer.js";
import { makeRenderContext } from "../../src/render-context.js";
import { buildPkMap } from "../../src/pk-resolver.js";
import { buildRelationMap } from "../../src/relation-resolver.js";

describe("renderValueObjectFile", () => {
  test("emits interface + InsertSchema and NOTHING drizzle/filter-related", () => {
    const wo = metaObject(OBJECT_SUBTYPE_VALUE, "SampleOutput");

    const stance = metaField(FIELD_SUBTYPE_ENUM, "stance");
    stance.setAttr("values", ["supports", "opposes", "abstains"]);
    stance.setAttr("required", true);
    wo.addChild(stance);

    const take = metaField(FIELD_SUBTYPE_STRING, "takeMarkdown");
    take.setAttr("required", true);
    wo.addChild(take);

    const confidence = metaField(FIELD_SUBTYPE_FLOAT, "confidence");
    confidence.setAttr("required", true);
    wo.addChild(confidence);

    const keyClaims = metaField(FIELD_SUBTYPE_STRING, "keyClaims");
    keyClaims.isArray = true;
    keyClaims.setAttr("required", true);
    wo.addChild(keyClaims);

    const citations = metaField(FIELD_SUBTYPE_OBJECT, "citations");
    citations.setAttr("objectRef", "SourceLens");
    citations.isArray = true;
    // required: false (omitted)
    wo.addChild(citations);

    const out = renderValueObjectFile(wo);

    // What IS emitted
    expect(out).toContain("export interface SampleOutput");
    expect(out).toContain("export const SampleOutputInsertSchema");
    expect(out).toContain('export type SampleOutputStance = "supports" | "opposes" | "abstains";');

    // Required field: `name: T` (no ?)
    expect(out).toMatch(/stance:\s*SampleOutputStance;/);
    expect(out).toMatch(/takeMarkdown:\s*string;/);
    expect(out).toMatch(/confidence:\s*number;/);
    expect(out).toMatch(/keyClaims:\s*string\[\];/);

    // Optional field MUST be `name?: T` — not `name?: T | null`. The Zod
    // .optional() inference is `T | undefined`; matching that in the interface
    // lets the residual null-bridge cast in consumer orchestrators collapse.
    expect(out).toMatch(/citations\?:\s*SourceLens\[\] \| undefined;/);
    expect(out).not.toMatch(/citations\?:\s*SourceLens\[\] \| null/);

    // What is NOT emitted (the whole point of the value-only path)
    expect(out).not.toContain("sqliteTable(");
    expect(out).not.toContain("InferSelectModel");
    expect(out).not.toContain("InferInsertModel");
    expect(out).not.toContain("FilterAllowlist");
    expect(out).not.toContain("SortAllowlist");
    expect(out).not.toContain("$table:");
    expect(out).not.toContain("$path:");
    expect(out).not.toContain("UpdateSchema");

    // A value object DOES get a field-rules constant (no $table/$path — it has no source or route),
    // so a caller reads `SampleOutput.<field>.rules` instead of the Zod schema's getters.
    expect(out).toContain("export const SampleOutput = {");
    expect(out).toContain('$entity: "SampleOutput"');
    expect(out).toMatch(/takeMarkdown: \{[^}]*rules: \{ required: "Take Markdown is required" \}/s);
  });

  test("field.object with a FULLY-QUALIFIED @objectRef strips to the bare type + sibling module", () => {
    // Regression: a cross-package @objectRef (acme::ai::SourceLens) must resolve to
    // the BARE short name in BOTH the emitted interface field type and the
    // <Ref>InsertSchema reference — the raw FQN produces an invalid TS identifier
    // (`acme::ai::SourceLens`) and a colon-laden import path.
    const wo = metaObject(OBJECT_SUBTYPE_VALUE, "Brief");
    const citations = metaField(FIELD_SUBTYPE_OBJECT, "citations");
    citations.setAttr("objectRef", "acme::ai::SourceLens");
    citations.isArray = true;
    wo.addChild(citations);

    const out = renderValueObjectFile(wo);
    expect(out).toMatch(/citations\?:\s*SourceLens\[\] \| undefined;/);
    expect(out).toContain("SourceLensInsertSchema");
    expect(out).not.toContain("acme::ai::");
  });

  test("required-field-only value object emits no question marks", () => {
    const sl = metaObject(OBJECT_SUBTYPE_VALUE, "SourceLens");
    for (const name of ["title", "url", "snippet"]) {
      const f = metaField(FIELD_SUBTYPE_STRING, name);
      f.setAttr("required", true);
      sl.addChild(f);
    }
    const out = renderValueObjectFile(sl);
    expect(out).toContain("export interface SourceLens");
    expect(out).not.toMatch(/title\?:/);
    expect(out).not.toMatch(/url\?:/);
    expect(out).not.toMatch(/snippet\?:/);
  });

  test("a value object's constant carries a field's @maxLength as rules.maxLength.value", () => {
    const vo = metaObject(OBJECT_SUBTYPE_VALUE, "Address");
    const line1 = metaField(FIELD_SUBTYPE_STRING, "line1");
    line1.setAttr("maxLength", 80);
    vo.addChild(line1);
    const out = renderValueObjectFile(vo);
    expect(out).toContain("export const Address = {");
    expect(out).toContain('maxLength: { value: 80, message: "Must be 80 characters or fewer" }');
  });

  test("writeValueObjectFile optional allowlists arg: omitting keeps allowlists, false omits them and runtime-ts while keeping Filter", async () => {
    const model = JSON.stringify({
      "metadata.root": {
        package: "acme",
        children: [
          {
            "object.entity": {
              name: "Animal",
              "@discriminator": "kind",
              children: [
                { "source.rdb": { "@table": "animals" } },
                { "field.long": { name: "id" } },
                { "identity.primary": { name: "pk", "@fields": ["id"] } },
                { "field.enum": { name: "kind", "@values": ["Dog"], "@filterable": true } },
              ],
            },
          },
          {
            "object.entity": {
              name: "Dog",
              extends: "Animal",
              "@discriminatorValue": "Dog",
              children: [{ "field.string": { name: "breed", "@filterable": true, "@sortable": true } }],
            },
          },
          {
            "object.entity": {
              name: "AuditNote",
              children: [
                { "field.long": { name: "id" } },
                { "identity.primary": { name: "pk", "@fields": ["id"] } },
                { "field.string": { name: "body", "@filterable": true, "@sortable": true } },
              ],
            },
          },
        ],
      },
    });
    const { root, errors } = await new MetaDataLoader().load([new InMemoryStringSource(model)]);
    expect(errors).toEqual([]);
    const ctx = makeRenderContext({
      outputLayout: "flat",
      dialect: "postgres",
      loadedRoot: root,
      outDir: "/tmp",
      dbImport: "~/db",
      pkMap: buildPkMap(root),
      relationMap: buildRelationMap(root),
    });

    for (const name of ["Dog", "AuditNote"]) {
      const obj = root.objects().find((o) => o.name === name)!;

      // Calling with 3 args (owned template copy back-compat) keeps allowlists on a runtime target.
      const wDefault = new TsWriter();
      writeValueObjectFile(wDefault, obj, ctx);
      const outDefault = wDefault.toString();
      expect(outDefault).toContain(`export const ${name}FilterAllowlist`);
      expect(outDefault).toContain(`export const ${name}SortAllowlist`);
      expect(outDefault).toContain("@metaobjectsdev/runtime-ts/drizzle-fastify");
      expect(outDefault).toContain(`export type ${name}Filter =`);

      // Explicit { allowlists: false } omits allowlists and runtime-ts, keeping Filter.
      const wOff = new TsWriter();
      writeValueObjectFile(wOff, obj, ctx, { allowlists: false });
      const outOff = wOff.toString();
      expect(outOff).not.toContain("FilterAllowlist");
      expect(outOff).not.toContain("SortAllowlist");
      expect(outOff).not.toContain("@metaobjectsdev/runtime-ts");
      expect(outOff).toContain(`export type ${name}Filter =`);
    }
  });
});
