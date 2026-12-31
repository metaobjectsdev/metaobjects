// server/typescript/packages/codegen-ts/src/templates/render-helper.ts
//
// Per-template.output render helper: emits a typed `render<Name>(payload, provider)`
// that wraps the EXISTING render() engine, AND enforces the mustache↔payload-VO
// drift check (the EXISTING verify() engine) at BUILD time.
//
// Two shapes, keyed off @kind:
//   • document (default) → renders @textRef in @format → one string.
//   • email              → renders @subjectRef + @htmlBodyRef (+ optional
//                           @textBodyRef) → a structured EmailDocument.
//
// The headline is the BUILD-TIME drift gate: BEFORE emitting, every referenced
// mustache is resolved via the codegen-time provider and verify()'d against the
// payload field tree. If a referenced text is unresolvable OR carries any
// NON-warning verify error (e.g. `{{field}}` not on the payload VO), this THROWS
// and FAILS codegen — naming the template, the ref, the error code, and the
// offending field. This is what makes the build fail when a mustache references
// a field the payload VO doesn't declare.
//
// Reuse, not reimplementation:
//   • render()  — the runtime helper delegates to it (emitted call).
//   • verify()  — run here at build time for the drift gate.
//   • derivePayloadFieldTree (replicated minimally below — codegen-ts must NOT
//     depend on the cli package; the walk is the same as cli's payload-field-tree).
//   • PayloadField — the verify() field-tree shape; serialized into the emitted
//     `verify:` literal so render()'s runtime drift check runs too.

import { CodegenError } from "../errors.js";
import {
  type MetaData,
  TYPE_TEMPLATE,
  FIELD_SUBTYPE_OBJECT,
  FIELD_ATTR_OBJECT_REF,
  TEMPLATE_SUBTYPE_OUTPUT,
  TEMPLATE_ATTR_PAYLOAD_REF,
  TEMPLATE_ATTR_TEXT_REF,
  TEMPLATE_ATTR_FORMAT,
  TEMPLATE_ATTR_MAX_CHARS,
  TEMPLATE_ATTR_KIND,
  TEMPLATE_KIND_EMAIL,
  TEMPLATE_KIND_DEFAULT,
  TEMPLATE_ATTR_SUBJECT_REF,
  TEMPLATE_ATTR_HTML_BODY_REF,
  TEMPLATE_ATTR_TEXT_BODY_REF,
  isMetaField,
  refTarget,
} from "@metaobjectsdev/metadata";
import {
  verify,
  templateEngineOf,
  TEMPLATE_ENGINE_JINJA,
  ERR_REQUIRED_SLOT_UNUSED,
  ERR_VAR_NOT_ON_PAYLOAD,
  type Provider,
  type PayloadField,
  type VerifyError,
} from "@metaobjectsdev/render";
import { templateSymbolBase } from "../naming.js";
import { GENERATED_HEADER, GENERATED_EDIT_NOTE } from "../constants.js";
import type { ExtStyle } from "../metaobjects-config.js";
import type { RenderContext } from "../render-context.js";
import { useValueObjectType, valueObjectImport } from "./value-object-import.js";
import { TsWriter } from "../writer/ts-writer.js";

// ADR-0039: resolving — root has no super (children()==ownChildren()); a top-level object/template may itself extend, so resolve rather than work-by-accident.
function findTemplate(root: MetaData, name: string): MetaData | undefined {
  return root.children().find((c) => c.type === TYPE_TEMPLATE && c.name === name);
}

const RENDER_MODULE = "@metaobjectsdev/render";

/**
 * A render-helper module's opening, shared by the email and document kinds: the
 * generated-file marker and the `render()` and `Provider` imports. Returns the names to write.
 */
function startRenderHelper(w: TsWriter): { render: string; provider: string } {
  w.header(`// ${GENERATED_HEADER} — ${GENERATED_EDIT_NOTE}`);
  return { render: w.use("render", RENDER_MODULE), provider: w.useType("Provider", RENDER_MODULE) };
}

/**
 * Walk an `object.value` view-object into a render `PayloadField[]`. Object-ref
 * fields recurse into the view-object the loader bound for their `@objectRef`
 * (ADR-0059 R7); a `seen` set guards a (pathological) reference cycle. Replicates cli's `derivePayloadFieldTree` —
 * codegen-ts must not depend on the cli package (wrong layer / would cycle), so
 * the same small walk lives here against the metadata constants codegen-ts
 * already imports.
 */
export function derivePayloadFieldTree(
  vo: MetaData | undefined,
  seen: ReadonlySet<MetaData> = new Set(),
): PayloadField[] {
  if (vo === undefined || seen.has(vo)) return [];
  const nextSeen = new Set(seen).add(vo);
  const fields: PayloadField[] = [];
  for (const f of vo.children().filter(isMetaField)) {
    // ADR-0039: effective array-ness — `isArray` may be inherited via extends. Carried only
    // when true, so a helper for a payload with no list field is byte-identical.
    const arrayness = f.resolvedIsArray() ? { isArray: true } : {};
    if (f.subType === FIELD_SUBTYPE_OBJECT && typeof f.attr(FIELD_ATTR_OBJECT_REF) === "string") {
      fields.push({ name: f.name, fields: derivePayloadFieldTree(refTarget(f, FIELD_ATTR_OBJECT_REF), nextSeen), ...arrayness });
      continue;
    }
    fields.push({ name: f.name, ...arrayness });
  }
  return fields;
}

/** Map wire JSON keys back to logical model names for template rendering (only when `@jsonName` is used). */
interface PayloadRemapNode {
  readonly keys: Readonly<Record<string, string>>;
  readonly nested: Readonly<Record<string, PayloadRemapNode>>;
}

export function payloadTemplateRemap(
  vo: MetaData | undefined,
  seen: ReadonlySet<MetaData> = new Set(),
): PayloadRemapNode | undefined {
  if (vo === undefined || seen.has(vo)) return undefined;
  const nextSeen = new Set(seen).add(vo);
  const keys: Record<string, string> = {};
  const nested: Record<string, PayloadRemapNode> = {};
  let any = false;
  for (const f of vo.children().filter(isMetaField)) {
    const wire = f.effectiveJsonName;
    if (wire !== f.name) {
      keys[wire] = f.name;
      any = true;
    }
    if (f.subType === FIELD_SUBTYPE_OBJECT && typeof f.attr(FIELD_ATTR_OBJECT_REF) === "string") {
      const child = payloadTemplateRemap(refTarget(f, FIELD_ATTR_OBJECT_REF), nextSeen);
      if (child !== undefined) {
        nested[f.name] = child;
        any = true;
      }
    }
  }
  return any ? { keys, nested } : undefined;
}

export function writePayloadTemplateRemapHelper(w: TsWriter): void {
  w.blank();
  w.block("function remapTemplatePayload(value: unknown, spec: { readonly keys: Readonly<Record<string, string>>; readonly nested: Readonly<Record<string, unknown>> }): unknown {", () => {
    w.line("if (Array.isArray(value)) return value.map((item) => remapTemplatePayload(item, spec));");
    w.line("if (value === null || typeof value !== \"object\") return value;");
    w.line("const out: Record<string, unknown> = {};");
    w.block("for (const [k, v] of Object.entries(value as Record<string, unknown>)) {", () => {
      w.line("const modelKey = spec.keys[k] ?? k;");
      w.line("const childSpec = spec.nested[modelKey] as { readonly keys: Readonly<Record<string, string>>; readonly nested: Readonly<Record<string, unknown>> } | undefined;");
      w.line("out[modelKey] = childSpec === undefined ? v : remapTemplatePayload(v, childSpec);");
    });
    w.line("return out;");
  });
}

/** Serialize a PayloadField[] as a stable, deterministic TS array literal so the
 *  emitted render() call runs the same runtime drift check the build gate ran. */
export function fieldTreeLiteral(fields: PayloadField[]): string {
  // JSON.stringify is deterministic for this shape (no functions/cycles by
  // construction) and produces valid TS object/array literal syntax.
  return JSON.stringify(fields);
}

/** Run the build-time drift gate for one referenced mustache. Throws (fails
 *  codegen) when the ref is unresolvable OR verify() reports a non-warning error.
 *  Warnings (ERR_REQUIRED_SLOT_UNUSED) are tolerated. */
function gateRef(
  templateName: string,
  ref: string,
  provider: Provider,
  fields: PayloadField[],
): string {
  const text = provider.resolve(ref);
  if (text === undefined) {
    throw new CodegenError(
      `render-helper drift: template "${templateName}" ref "${ref}" — unresolved (provider returned no text)`,
    );
  }
  const engine = templateEngineOf(provider, ref);
  const errors: VerifyError[] = verify(text, fields, { provider, engine }).filter(
    (e) => e.code !== ERR_REQUIRED_SLOT_UNUSED,
  );
  if (errors.length > 0) {
    const e = errors[0]!;
    throw new CodegenError(
      `render-helper drift: template "${templateName}" ref "${ref}" — ${e.code}: ` +
        (e.code === ERR_VAR_NOT_ON_PAYLOAD ? `{{${e.path}}} not on payload VO` : e.path),
    );
  }
  // The emitted render() call names a Jinja body's engine (ADR-0061), so a runtime
  // provider that cannot tell — an in-memory one — still renders it as Jinja. A
  // Mustache body adds nothing, so a Mustache helper is byte-identical to before.
  return engine === TEMPLATE_ENGINE_JINJA ? `, engine: ${JSON.stringify(TEMPLATE_ENGINE_JINJA)}` : "";
}

/**
 * Render the per-template render-helper source for one `template.output`, AND
 * run the build-time drift gate first. Throws if: the template isn't found /
 * isn't a template.output; @payloadRef is missing or doesn't resolve to an
 * object.value; a required ref for the kind is missing; or ANY referenced
 * mustache drifts from the payload VO (the headline build gate).
 *
 * @param provider the codegen-time provider (e.g. projectProvider(projectRoot))
 *                 used to resolve + verify each referenced mustache at build time.
 */
export function renderRenderHelper(
  root: MetaData,
  templateName: string,
  provider: Provider,
  /**
   * The project's import-extension style, as every other emitter honours it.
   * Defaults to "js" — the engine default — so an existing caller is unchanged.
   *
   * This file used to hardcode `.js` regardless. Both spellings happen to resolve
   * under nodenext AND bundler, so nothing broke; it was simply the one emitter
   * that did not read the setting, which is how a project with `extStyle: "none"`
   * ended up with one file spelling its imports differently from every other.
   */
  extStyle: ExtStyle = "js",
  /**
   * ADR-0056 — the run's render context, and where THIS helper is written (relative to its
   * target root). Together they locate the payload value object's own module. Omitted (a bare
   * unit-test call) → the value object's bare name, imported as a flat sibling.
   */
  ctx?: RenderContext,
  outPath = `${templateName}.render.ts`,
): string {
  const tmpl = findTemplate(root, templateName);
  if (!tmpl) {
    throw new CodegenError(`template "${templateName}" not found in metadata root`);
  }
  if (tmpl.subType !== TEMPLATE_SUBTYPE_OUTPUT) {
    throw new CodegenError(
      `template "${templateName}" is not a template.output (got subtype "${tmpl.subType}")`,
    );
  }
  // ADR-0039: resolving — a template may inherit its @* refs/format/kind via extends.
  const payloadRef = tmpl.attr(TEMPLATE_ATTR_PAYLOAD_REF);
  if (typeof payloadRef !== "string") {
    throw new CodegenError(`template "${templateName}" missing @payloadRef`);
  }
  // ADR-0059 R7: the value object the loader bound for @payloadRef.
  const vo = refTarget(tmpl, TEMPLATE_ATTR_PAYLOAD_REF);
  if (!vo) {
    throw new CodegenError(
      `template "${templateName}" @payloadRef "${payloadRef}" not found in metadata root`,
    );
  }

  const fields = derivePayloadFieldTree(vo);
  const ft = fieldTreeLiteral(fields);
  const remap = payloadTemplateRemap(vo);
  // Same base as promptRender()'s handle and outputParser()'s symbols (naming.ts).
  const fnName = `render${templateSymbolBase(templateName)}`;
  // ADR-0056 — the payload is the value object's own interface: its emitted name and module
  // come from the one helper every template-tier file uses.
  // ADR-0056: the payload type is the @payloadRef value object's OWN interface, imported from
  // the module entityFile() declares it in.
  const w = new TsWriter();
  const { render, provider: providerType } = startRenderHelper(w);
  const payloadTypeName = useValueObjectType(w, valueObjectImport(ctx, vo, outPath, extStyle));
  if (remap !== undefined) writePayloadTemplateRemapHelper(w);
  const payloadArg = remap === undefined
    ? "payload"
    : `payload: remapTemplatePayload(payload, ${JSON.stringify(remap)})`;

  // ADR-0039: resolving — a template may inherit its @* refs/format/kind via extends.
  const kind = ((tmpl.attr(TEMPLATE_ATTR_KIND) as string | undefined) ?? TEMPLATE_KIND_DEFAULT)
    .toLowerCase();

  if (kind === TEMPLATE_KIND_EMAIL) {
    // ADR-0039: resolving — a template may inherit its @* refs/format/kind via extends.
    const subjectRef = tmpl.attr(TEMPLATE_ATTR_SUBJECT_REF);
    const htmlBodyRef = tmpl.attr(TEMPLATE_ATTR_HTML_BODY_REF);
    const textBodyRef = tmpl.attr(TEMPLATE_ATTR_TEXT_BODY_REF);
    if (typeof subjectRef !== "string") {
      throw new CodegenError(`template "${templateName}" (email) missing @subjectRef`);
    }
    if (typeof htmlBodyRef !== "string") {
      throw new CodegenError(`template "${templateName}" (email) missing @htmlBodyRef`);
    }

    // BUILD-TIME drift gate — every email part-ref is resolved + verified.
    const subjectEngine = gateRef(templateName, subjectRef, provider, fields);
    const htmlEngine = gateRef(templateName, htmlBodyRef, provider, fields);
    const textEngine =
      typeof textBodyRef === "string" ? gateRef(templateName, textBodyRef, provider, fields) : "";

    const emailDocument = w.useType("EmailDocument", RENDER_MODULE);
    const part = (key: string, ref: string, format: string, engine: string): string =>
      `${key}: ${render}({ ref: ${JSON.stringify(ref)}, ${payloadArg}, format: "${format}", provider, verify: ${ft}${engine} }),`;
    w.doc(
      `Render the ${templateName} email (subject + html body${typeof textBodyRef === "string" ? " + text body" : ""}) from a`,
      `typed ${payloadTypeName} payload. Wraps the render() engine; the payload field tree is`,
      "baked in so render()'s runtime drift check matches the build-time gate.",
    );
    w.block(`export function ${fnName}(payload: ${payloadTypeName}, provider: ${providerType}): ${emailDocument} {`, () => {
      w.block("return {", () => {
        w.line(part("subject", subjectRef, "text", subjectEngine));
        w.line(part("htmlBody", htmlBodyRef, "html", htmlEngine));
        if (typeof textBodyRef === "string") w.line(part("textBody", textBodyRef, "text", textEngine));
      }, "};");
    });
    return w.toString();
  }

  // --- document kind ---
  // ADR-0039: resolving — a template may inherit its @* refs/format/kind via extends.
  const textRef = tmpl.attr(TEMPLATE_ATTR_TEXT_REF);
  if (typeof textRef !== "string") {
    throw new CodegenError(`template "${templateName}" (document) missing @textRef`);
  }
  // ADR-0039: resolving — a template may inherit its @* refs/format/kind via extends.
  const format = ((tmpl.attr(TEMPLATE_ATTR_FORMAT) as string | undefined) ?? "text").toLowerCase();
  const maxCharsAttr = tmpl.attr(TEMPLATE_ATTR_MAX_CHARS);
  const maxChars =
    typeof maxCharsAttr === "number"
      ? maxCharsAttr
      : typeof maxCharsAttr === "string" && maxCharsAttr.trim() !== ""
        ? Number(maxCharsAttr)
        : undefined;

  // BUILD-TIME drift gate.
  const engineArg = gateRef(templateName, textRef, provider, fields);

  const maxCharsArg =
    maxChars !== undefined && Number.isFinite(maxChars) ? `, maxChars: ${maxChars}` : "";

  w.doc(
    `Render the ${templateName} document from a typed ${payloadTypeName} payload. Wraps the`,
    "render() engine; the payload field tree is baked in so render()'s runtime drift",
    "check matches the build-time gate enforced when this file was generated.",
  );
  w.block(`export function ${fnName}(payload: ${payloadTypeName}, provider: ${providerType}): string {`, () => {
    w.line(`return ${render}({ ref: ${JSON.stringify(textRef)}, ${payloadArg}, format: ${JSON.stringify(format)}, provider, verify: ${ft}${maxCharsArg}${engineArg} });`);
  });
  return w.toString();
}
