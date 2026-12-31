// server/typescript/packages/codegen-ts/src/templates/output-format-spec-emitter.ts
//
// Turns a payload value-object + its template.output node into a TS source literal for an
// OutputFormatSpec — the artifact-1 prompt descriptor used by the FR-010 output-prompt codegen.
//
// Emits an `{ format, rootName, style, fields: [ … ] } satisfies OutputFormatSpec` literal.
// Mirrors the C# OutputFormatSpecEmitter (adapted to TS syntax). Field-kind mapping is shared
// via fr010-field-mapping. Bounded scope: scalar / enum. Nested object → FieldKind.OBJECT placeholder.

import {
  type MetaData,
  FIELD_SUBTYPE_ENUM,
  FIELD_SUBTYPE_OBJECT,
  FIELD_ATTR_EXAMPLE,
  FIELD_ATTR_INSTRUCTION,
  FIELD_ATTR_ENUM_DOC,
  TEMPLATE_ATTR_PROMPT_STYLE,
  PROMPT_STYLE_INLINE,
  PROMPT_STYLE_EXAMPLE_ONLY,
  RESPONSE_FORMAT_XML,
} from "@metaobjectsdev/metadata";
import { responseFormatOf } from "./find-inbound.js";
import { jsonNameOf } from "../naming.js";
import {
  fields,
  isRequired,
  isArray,
  scalarKind,
  enumValues,
  jsonStringLiteral,
  stringArrayLiteral,
  propertiesMapLiteral,
} from "./fr010-field-mapping.js";

/** Emit `{ format, rootName, style, fields: [ … ] } satisfies OutputFormatSpec`. */
export function specLiteral(vo: MetaData, template: MetaData, rootName: string): string {
  const formatEnum = resolveFormat(template);
  const styleEnum = resolvePromptStyle(template);
  const isJson = responseFormatOf(template) !== RESPONSE_FORMAT_XML;
  const fieldLits = fields(vo).map((f) => promptFieldLiteral(f, isJson));
  return (
    `{ format: ${formatEnum}, rootName: ${jsonStringLiteral(rootName)}, ` +
    `style: ${styleEnum}, fields: [${fieldLits.join(", ")}] } satisfies OutputFormatSpec`
  );
}

function resolveFormat(template: MetaData): string {
  // ADR-0053: the fragment describes the REPLY, so its syntax is @responseFormat —
  // NOT @format, which is the syntax of the rendered prompt BODY. Reading @format
  // here typed the instruction "produce your answer like this" off the format of
  // the question.
  return responseFormatOf(template) === RESPONSE_FORMAT_XML ? "Format.XML" : "Format.JSON";
}

function resolvePromptStyle(template: MetaData): string {
  // ADR-0039: resolving — a template may inherit @promptStyle via extends.
  switch (template.attr(TEMPLATE_ATTR_PROMPT_STYLE)) {
    case PROMPT_STYLE_INLINE:
      return "PromptStyle.INLINE";
    case PROMPT_STYLE_EXAMPLE_ONLY:
      return "PromptStyle.EXAMPLE_ONLY";
    default:
      return "PromptStyle.GUIDE";
  }
}

/** A PromptField object literal. Field order matches the PromptField interface. */
function promptFieldLiteral(field: MetaData, isJson: boolean): string {
  const name = jsonStringLiteral(isJson ? jsonNameOf(field) : field.name);
  const required = isRequired(field);
  const array = isArray(field);

  if (field.subType === FIELD_SUBTYPE_OBJECT) {
    return (
      `{ name: ${name}, kind: FieldKind.OBJECT, required: ${required}, array: ${array}, ` +
      `enumValues: null, enumDoc: null, example: null, instruction: null, nested: null }` +
      ` /* FR-010: nested prompt deferred */`
    );
  }

  const example = optStringAttr(field, FIELD_ATTR_EXAMPLE);
  const instruction = optStringAttr(field, FIELD_ATTR_INSTRUCTION);

  if (field.subType === FIELD_SUBTYPE_ENUM) {
    const valuesLit = stringArrayLiteral(enumValues(field));
    const enumDocLit = propertiesMapLiteral(field.attr(FIELD_ATTR_ENUM_DOC));
    return (
      `{ name: ${name}, kind: FieldKind.ENUM, required: ${required}, array: ${array}, ` +
      `enumValues: ${valuesLit}, enumDoc: ${enumDocLit}, example: ${example}, ` +
      `instruction: ${instruction}, nested: null }`
    );
  }

  const kind = scalarKind(field.subType) ?? "STRING";
  return (
    `{ name: ${name}, kind: FieldKind.${kind}, required: ${required}, array: ${array}, ` +
    `enumValues: null, enumDoc: null, example: ${example}, instruction: ${instruction}, nested: null }`
  );
}

function optStringAttr(field: MetaData, attrName: string): string {
  // ADR-0039: resolving — a field may inherit @example/@instruction via extends
  // (mirrors the Java OutputFormatSpecEmitter own→resolving flip).
  const v = field.attr(attrName);
  return typeof v === "string" ? jsonStringLiteral(v) : "null";
}
