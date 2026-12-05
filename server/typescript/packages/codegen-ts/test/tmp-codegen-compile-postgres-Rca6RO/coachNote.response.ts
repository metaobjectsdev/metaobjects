import type { MetaRoot } from "@metaobjectsdev/metadata";
import { type ExtractOptions, type ExtractionResult, Format } from "@metaobjectsdev/render";
import { extractObject } from "@metaobjectsdev/runtime-ts";
import { z } from "zod";
import type { ProgramVerdict } from "./ProgramVerdict.js";

const CoachNoteSchema = z.object({
  verdict: z.enum(["GOOD", "OK", "POOR"]),
  rationale: z.string(),
});

export type CoachNoteValidationError = z.ZodError;

/**
 * Parse an LLM response into a typed ProgramVerdict. The reply must BE the JSON document (a
 * structured-output / JSON-mode reply); prose or a code fence around it fails. For a raw
 * model reply use `extractLenientCoachNoteWithLoader`.
 * @throws ZodError on validation failure.
 */
export function parseCoachNote(text: string): ProgramVerdict {
  return CoachNoteSchema.parse(JSON.parse(text));
}

/**
 * Parse an LLM response with explicit error handling (Result-style).
 * Does not throw on validation failure.
 */
export function safeParseCoachNote(
  text: string,
): { success: true; data: ProgramVerdict } | { success: false; error: CoachNoteValidationError } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    return {
      success: false,
      error: new z.ZodError([{ code: "custom", path: [], message: `invalid JSON: ${(err as Error).message}` }]),
    };
  }
  const result = CoachNoteSchema.safeParse(parsed);
  return result.success
    ? { success: true, data: result.data }
    : { success: false, error: result.error };
}

/** Payload value-object name this parser extracts — resolved against a loaded MetaRoot at runtime. */
export const COACHNOTE_PAYLOAD_NAME = "ProgramVerdict";

/** Best-effort extracted twin of `ProgramVerdict` — every field nullable (null where lost/malformed). */
export interface ProgramVerdictExtracted {
  verdict: string | null;
  rationale: string | null;
}

/** Map an assembled ValueObject graph into a typed `ProgramVerdictExtracted` mirror. Generated; null-tolerant. */
function fromProgramVerdictExtracted(o: unknown): ProgramVerdictExtracted | null {
  if (o == null) return null;
  return {
    verdict: dlgString(readProp(o, "verdict")),
    rationale: dlgString(readProp(o, "rationale")),
  };
}

// ---- runtime-delegating extract helpers (generated) ----

/** Read a property from an assembled backing object, mirroring the MetaField getValue SPI. */
function readProp(o: unknown, name: string): unknown {
  if (o == null) return undefined;
  const vo = o as { get?: (n: string) => unknown };
  if (typeof vo.get === "function") return vo.get(name);
  return (o as Record<string, unknown>)[name];
}

function dlgString(v: unknown): string | null {
  return v == null ? null : String(v);
}

/**
 * Runtime-delegating tolerant best-effort extraction for a RAW model reply (prose, code
 * fences, a truncated or mis-typed field): a bad reply never throws — each field is classified
 * in `report` and `data` carries what was recovered (`orThrow` from the render package
 * makes a lost @required field an error). Throws only when `root` does not declare the payload
 * value object — a setup error, not a reply error. FULLY populates
 * nested-object and array-of-object components by delegating to the metadata-driven runtime
 * `extractObject` (which assembles the whole graph reflection-free via the Phase A object
 * model, reading the live metadata directly), then maps the assembled graph into the typed
 * `ProgramVerdictExtracted` mirror.
 *
 * @param root a loaded MetaRoot (e.g. `(await new MetaDataLoader().load(...)).root`) that declares
 *             the `ProgramVerdict` value-object.
 */
export function extractLenientCoachNoteWithLoader(
  root: MetaRoot,
  text: string,
  opts?: Partial<ExtractOptions> | null,
): ExtractionResult<ProgramVerdictExtracted> {
  const mo = root.findObject(COACHNOTE_PAYLOAD_NAME);
  if (mo === undefined) {
    throw new Error(`extractLenientCoachNoteWithLoader: payload "${COACHNOTE_PAYLOAD_NAME}" not found in the supplied MetaRoot`);
  }
  const outcome = extractObject(mo, text, Format.JSON, opts);
  return { data: fromProgramVerdictExtracted(outcome.data), report: outcome.report };
}
