// Public API surface for @metaobjectsdev/codegen-ts-react.
export { formFile, type FormFileOpts } from "./form-file.js";
export { recordFile, type RecordFileOpts } from "./record-file.js";
export { screensModelFile, type ScreensModelFileOpts } from "./screens-model-file.js";

// ADR-0021 D3 — this package's slice of the stable-name generator registry. The CLI
// unions the three slices into the catalog behind `meta gen --list`.
export { reactGeneratorRegistry } from "./generator-registry.js";

// FR-040 §4.2(b) — public so an owned generator composes the engine rather than
// forking it. Signature is stable API: (entity, ctx, opts?) => string. `writeFormFile(w, entity, ctx, opts?)`
// writes the same file into a code writer (ADR-0063) the caller holds.
export { renderFormFile, writeFormFile, type FormFileRenderOpts } from "./templates/form-file.js";
export { renderRecordFile, writeRecordFile, type RecordFileRenderOpts } from "./templates/record-file.js";
export { renderScreensModelFile, writeScreensModelFile } from "./templates/screens-model-file.js";

// FR-040 §4.1 — the copyable reference generator(s) this package ships in
// `src/reference/`, and the reader `meta init`/`meta eject` use to read them.
export { resolveReferenceRoot, readReferenceTemplate, REFERENCE_GENERATOR_NAMES } from "./reference-templates.js";
// The name union travels with the names array — codegen-ts exports both, and a
// consumer keying anything by ejectable name needs the type as much as the values.
export type { ReferenceGeneratorName } from "./reference-templates.js";
