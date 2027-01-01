// Form controls: renderFormFile dispatches on each field's view kind.
import { describe, test, expect } from "bun:test";
import {
  MetaDataLoader,
  InMemoryStringSource,
  type MetaObject,
  type MetaRoot,
} from "@metaobjectsdev/metadata";
import { renderFormFile } from "../src/templates/form-file.js";
import { makeRenderContext, buildPkMap, buildRelationMap } from "@metaobjectsdev/codegen-ts";
import { proveCase } from "@metaobjectsdev/conformance/proof";

async function loadModel(): Promise<{ root: MetaRoot; report: MetaObject }> {
  const loader = new MetaDataLoader();
  const { root, errors } = await loader.load([
    new InMemoryStringSource(
      JSON.stringify({
        "metadata.root": {
          package: "demo",
          children: [
            {
              "object.entity": {
                name: "Report",
                children: [
                  { "source.rdb": { "@table": "reports" } },
                  { "field.long": { name: "id" } },
                  { "identity.primary": { name: "id", "@fields": "id", "@generation": "increment" } },
                  { "field.string": { name: "name", "@required": true } },
                  // enum with no explicit view -> dropdown default
                  { "field.enum": { name: "status", "@required": true, "@values": ["draft", "active", "closed"] } },
                  // bare view.textarea -> <textarea rows={4}> (the default)
                  { "field.string": { name: "notes", children: [{ "view.textarea": {} }] } },
                  // view.textarea with an explicit @rows -> <textarea rows={8}>
                  { "field.string": { name: "bio", children: [{ "view.textarea": { "@rows": 8 } }] } },
                  // view.checkbox -> checkbox
                  { "field.boolean": { name: "archived", children: [{ "view.checkbox": {} }] } },
                  // view.radio over enum values -> radio fieldset
                  { "field.enum": { name: "tier", "@values": ["free", "pro"], children: [{ "view.radio": {} }] } },
                  // non-required enum with an explicit dropdown -> empty option IS emitted
                  { "field.enum": { name: "priority", "@values": ["low", "high"], children: [{ "view.dropdown": {} }] } },
                  // currency -> one <CurrencyInput>; a @default limits native `required` to edit
                  { "field.currency": { name: "price", "@currency": "USD", "@required": true } },
                  { "field.currency": { name: "fee", "@currency": "USD", "@required": true, "@default": 0 } },
                  // an array of amounts is not one amount -> no single <CurrencyInput>
                  { "field.currency": { name: "splits", isArray: true, "@currency": "USD" } },
                  // @formExclude -> absent from the form
                  { "field.string": { name: "internalNote", "@formExclude": true } },
                ],
              },
            },
          ],
        },
      }),
      { id: "report.json" },
    ),
  ]);
  if (errors.length > 0) throw new Error(errors.map((e) => e.message).join("; "));
  const report = root.objects().find((o) => o.name === "Report")! as MetaObject;
  return { root, report };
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

describe("form controls — view-kind dispatch", () => {
  test("enum with no view renders a <select>, not a bare bound input", async () => {
    const { root, report } = await loadModel();
    const out = renderFormFile(report, ctxFor(root));
    expect(out).toContain("<select");
    expect(out).toContain('<option value="draft">');
    expect(out).toContain('<option value="active">');
    expect(out).toContain('form.register("status")');
    expect(out).not.toMatch(/form\.input\.status/);
    expect(out).toContain("aria-label={Report.status.label}");
  });

  test("a bare view.textarea renders a <textarea> with the default row count", async () => {
    const { root, report } = await loadModel();
    const out = renderFormFile(report, ctxFor(root));
    expect(out).toContain("<textarea");
    expect(out).toContain("rows={4}");
    expect(out).toContain('form.register("notes")');
    expect(out).toContain("aria-label={Report.notes.label}");
  });

  test("a view.textarea with @rows renders the custom row count", async () => {
    const { root, report } = await loadModel();
    const out = renderFormFile(report, ctxFor(root));
    expect(out).toContain("rows={8}");
    expect(out).toContain('form.register("bio")');
    expect(out).toContain("aria-label={Report.bio.label}");
  });

  test("view.checkbox renders a checkbox input", async () => {
    const { root, report } = await loadModel();
    const out = renderFormFile(report, ctxFor(root));
    expect(out).toContain('type="checkbox"');
    expect(out).toContain('form.register("archived")');
    expect(out).toContain("aria-label={Report.archived.label}");
  });

  test("view.radio renders a radio fieldset over the enum values", async () => {
    const { root, report } = await loadModel();
    const out = renderFormFile(report, ctxFor(root));
    expect(out).toContain('className="metaobjects-field-radios"');
    expect(out).toContain('type="radio"');
    expect(out).toContain('value="free"');
    expect(out).toContain('value="pro"');
    expect(out).toContain("aria-label={Report.tier.label}");
    proveCase("own/web-form-widgets");
  });

  test("a required currency is natively required, but only on edit when a @default fills a create blank", async () => {
    const { root, report } = await loadModel();
    const out = renderFormFile(report, ctxFor(root));
    const control = (name: string) => out.slice(out.indexOf(`name="${name}" control={form.control}`)).split("/>")[0]!;
    expect(control("price")).toContain("<CurrencyInput");
    expect(control("price")).toMatch(/^\s*required$/m);
    expect(control("fee")).toContain("<CurrencyInput");
    expect(control("fee")).toContain("required={props.defaultValues !== undefined}");
  });

  test("an array currency field is not bound to a single <CurrencyInput>", async () => {
    const { root, report } = await loadModel();
    const out = renderFormFile(report, ctxFor(root));
    expect(out).not.toContain(`name="splits" control={form.control}`);
    expect(out).toContain("form.input.splits");
  });

  test("a non-required dropdown emits the empty option", async () => {
    const { root, report } = await loadModel();
    const out = renderFormFile(report, ctxFor(root));
    expect(out).toContain('<option value="">');
    expect(out).toContain("aria-label={Report.priority.label}");
  });

  test("a scalar string with no view keeps the existing bound <input>", async () => {
    const { root, report } = await loadModel();
    const out = renderFormFile(report, ctxFor(root));
    expect(out).toContain("{...form.input.name}");
  });

  test("a @formExclude field is absent from the form", async () => {
    const { root, report } = await loadModel();
    const out = renderFormFile(report, ctxFor(root));
    expect(out).not.toContain("internalNote");
  });

  test("the submit button is wrapped in the styled actions container", async () => {
    const { root, report } = await loadModel();
    const out = renderFormFile(report, ctxFor(root));
    expect(out).toContain('className="metaobjects-form-actions"');
    expect(out).toContain('className="metaobjects-form-submit"');
  });
});

// #227 — the resolver must match the MODE. A generated form takes `defaultValues`
// (edit mode is first-class), but every submit used to resolve against InsertSchema.
// InsertSchema optionals are `.optional()` — absent ok, null REJECTED — while an edit
// is seeded from a real row whose unset optional columns are all `null`. So editing any
// row with a NULL optional was blocked outright: errors appeared on untouched fields,
// handleSubmit never fired, and the save silently did nothing.
describe("form schema is mode-aware (#227)", () => {
  test("selects UpdateSchema when defaultValues is present, InsertSchema otherwise", async () => {
    const { root, report } = await loadModel();
    const out = renderFormFile(report, ctxFor(root));

    // The mode signal is the same `defaultValues` presence used for seeding.
    expect(out).toContain("props.defaultValues !== undefined ? ReportUpdateSchema : ReportInsertSchema");
    // ...and the update schema must actually be imported, or the emitted file won't compile.
    expect(out).toContain("ReportUpdateSchema");
    // Regression guard: an unconditional InsertSchema resolver is the bug.
    expect(out).not.toMatch(/useEntityForm\(\s*Report,\s*ReportInsertSchema\s*,/);
  });
});
