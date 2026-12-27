// server/typescript/packages/codegen-ts/src/templates/output-prompt.ts
//
// Per-template renderer for the FR-010 artifact-1 response-format fragment
// ("produce your answer like this"). For each `template.prompt` whose @responseRef
// resolves to a value-object, emits a `<PromptName>.responseFormat.ts` file
// exporting `render<PromptName>Format(overrides?)` backed by the render engine's
// renderOutputFormat(). The baked OutputFormatSpec's rootName is the RESPONSE VO's
// name, so the fragment and the extract() codegen agree on the root name.
//
// Mirrors the C# OutputPromptGenerator + OutputFormatSpecEmitter (split into a
// generator factory + this pure renderer, matching the TS output-parser shape).

import { CodegenError } from "../errors.js";
import {
  type MetaData,
  TYPE_TEMPLATE,
  TEMPLATE_SUBTYPE_PROMPT,
  TEMPLATE_ATTR_RESPONSE_REF,
} from "@metaobjectsdev/metadata";
import { specLiteral } from "./output-format-spec-emitter.js";
import { responseShape } from "./find-inbound.js";
import { templateSymbolBase } from "../naming.js";
import { TsWriter } from "../writer/ts-writer.js";

// ADR-0039: resolving — root has no super (children()==ownChildren()); a top-level object/template may itself extend, so resolve rather than work-by-accident.
function findTemplate(root: MetaData, name: string): MetaData | undefined {
  return root.children().find((c) => c.type === TYPE_TEMPLATE && c.name === name);
}

/**
 * Render the full response-format fragment file for one responding
 * `template.prompt`. Throws if the template isn't found, isn't a template.prompt,
 * or its @responseRef is missing / doesn't resolve to an object.value.
 *
 * ADR-0052: the fragment describes the shape named by `@responseRef` — the reply —
 * not `@payloadRef`, which is the request this prompt renders outbound.
 */
export function renderOutputPrompt(root: MetaData, templateName: string): string {
  const tmpl = findTemplate(root, templateName);
  if (!tmpl) {
    throw new CodegenError(`template "${templateName}" not found in metadata root`);
  }
  if (tmpl.subType !== TEMPLATE_SUBTYPE_PROMPT) {
    throw new CodegenError(`template "${templateName}" is not a template.prompt (got subtype "${tmpl.subType}")`);
  }
  const shape = responseShape(root, tmpl);
  if (!shape) {
    // ADR-0039: resolving — @responseRef may be inherited via extends.
    const declared = tmpl.attr(TEMPLATE_ATTR_RESPONSE_REF);
    throw new CodegenError(
      typeof declared === "string"
        ? `template "${templateName}" @responseRef "${declared}" not found in metadata root`
        : `template "${templateName}" missing @responseRef`,
    );
  }
  const { vo } = shape;

  // rootName == response VO's short name, as extractObject() uses it, so the fragment and
  // extract() agree. Never the reference value: that is canonical (`pkg::Name`, ADR-0059)
  // and not a valid XML element name.
  const spec = specLiteral(vo, tmpl, vo.name);
  // templateSymbolBase, as render-helper.ts and output-parser.ts do: a lowercase-initial
  // template name emitted `rendershipmentRiskFormat` beside `renderShipmentRisk` from
  // prompt-render, so one model produced two conventions for two sibling functions.
  const symbolBase = templateSymbolBase(templateName);
  const specName = `${symbolBase}FormatSpec`;
  const fnName = `render${symbolBase}Format`;

  const w = new TsWriter();
  const from = "@metaobjectsdev/render";
  const render = w.use("renderOutputFormat", from);
  // The spec literal names these three without importing them.
  w.use("Format", from);
  w.use("FieldKind", from);
  w.use("PromptStyle", from);
  const specType = w.useType("OutputFormatSpec", from);
  const overridesType = w.useType("PromptOverrides", from);
  w.line(`const ${specName}: ${specType} = ${spec};`);
  w.blank().doc(
    `The response-format instruction fragment for the ${templateName} template.prompt`,
    `("produce your answer like this"). Comment-free — guidance lives in prose /`,
    "inline placeholders / a filled skeleton. Pass `overrides` to override the style",
    "or per-field example/instruction at render time.",
  );
  w.block(`export function ${fnName}(overrides?: ${overridesType}): string {`, () => {
    w.line(`return ${render}(${specName}, overrides ?? {});`);
  });
  return w.toString();
}
