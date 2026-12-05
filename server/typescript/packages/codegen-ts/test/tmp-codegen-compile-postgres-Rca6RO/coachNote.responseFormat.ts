import {
  FieldKind,
  Format,
  type OutputFormatSpec,
  type PromptOverrides,
  PromptStyle,
  renderOutputFormat,
} from "@metaobjectsdev/render";

const CoachNoteFormatSpec: OutputFormatSpec = { format: Format.JSON, rootName: "ProgramVerdict", style: PromptStyle.GUIDE, fields: [{ name: "verdict", kind: FieldKind.ENUM, required: true, array: false, enumValues: ["GOOD", "OK", "POOR"], enumDoc: null, example: null, instruction: null, nested: null }, { name: "rationale", kind: FieldKind.STRING, required: true, array: false, enumValues: null, enumDoc: null, example: null, instruction: null, nested: null }] } satisfies OutputFormatSpec;

/**
 * The response-format instruction fragment for the coachNote template.prompt
 * ("produce your answer like this"). Comment-free — guidance lives in prose /
 * inline placeholders / a filled skeleton. Pass `overrides` to override the style
 * or per-field example/instruction at render time.
 */
export function renderCoachNoteFormat(overrides?: PromptOverrides): string {
  return renderOutputFormat(CoachNoteFormatSpec, overrides ?? {});
}
