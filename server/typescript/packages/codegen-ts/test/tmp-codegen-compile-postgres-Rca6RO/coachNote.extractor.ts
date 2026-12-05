// GENERATED — extractor for "coachNote".
//
// Turns dirty LLM text into a fully-typed `ProgramVerdict` graph (nested objects +
// arrays-of-objects populated) in one call, by delegating to the nested-capable extract and
// mapping the all-nullable mirror onto the strict payload. No registry / binding / factory.

import type { MetaRoot } from "@metaobjectsdev/metadata";
import type { ExtractionResult } from "@metaobjectsdev/render";
import type { ProgramVerdict, ProgramVerdictVerdict } from "./ProgramVerdict.js";
import { type ProgramVerdictExtracted, extractLenientCoachNoteWithLoader } from "./coachNote.response.js";

/**
 * Extract a fully-typed `ProgramVerdict` from dirty `text` using the loaded `root` (which must
 * declare the "ProgramVerdict" payload value-object). Runs the tolerant extract, then maps the
 * extracted mirror onto the strict payload.
 *
 * @throws Error iff a `@required` field was lost, or was present but unusable (MALFORMED —
 *         an undeclared enum member, text where a number belongs): the strict opt-in gate.
 */
export function extractCoachNote(root: MetaRoot, text: string): ProgramVerdict {
  const r = extractLenientCoachNoteWithLoader(root, text);
  if (r.report.hasLostRequired() || r.report.hasMalformedRequired()) {
    const unusable: string[] = [];
    if (r.report.hasLostRequired()) unusable.push("lost required field(s): " + r.report.lostRequired().join(", "));
    if (r.report.hasMalformedRequired()) unusable.push("malformed required field(s): " + r.report.malformedRequired().join(", "));
    throw new Error("extractCoachNote: " + unusable.join("; "));
  }
  return toStrictProgramVerdict(r.data!);
}

/**
 * Extract a `ProgramVerdict` from dirty `text` using the loaded `root`, never throwing.
 * Re-exposes the nested-capable extract; inspect `report` for lost/malformed/defaulted fields.
 */
export function extractLenientCoachNote(root: MetaRoot, text: string): ExtractionResult<ProgramVerdictExtracted> {
  return extractLenientCoachNoteWithLoader(root, text);
}

/** Map the all-nullable `ProgramVerdictExtracted` mirror onto the strict `ProgramVerdict` payload. Generated. */
function toStrictProgramVerdict(m: ProgramVerdictExtracted): ProgramVerdict {
  return {
    verdict: m.verdict! as ProgramVerdictVerdict,
    rationale: m.rationale!,
  };
}
