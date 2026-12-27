// Public API surface for @metaobjectsdev/codegen-ts-tanstack.
export { tanstackQuery, type TanstackQueryOpts } from "./tanstack-query.js";
export { tanstackGrid, type TanstackGridOpts } from "./tanstack-grid.js";
export { tanstackGridHook, type TanstackGridHookOpts } from "./tanstack-grid-hook.js";
export { recordAdmin, type RecordAdminOpts } from "./record-admin.js";
export { screensRoutes, type ScreensRoutesOpts } from "./screens-routes.js";

// ADR-0021 D3 — this package's slice of the stable-name generator registry. The CLI
// unions the three slices into the catalog behind `meta gen --list`.
export { tanstackGeneratorRegistry } from "./generator-registry.js";

// FR-040 §4.2(b) — public so an owned generator composes the engine rather than
// forking it. Signatures are stable API: (entity, ctx) => string.
export { renderHooksFile } from "./templates/hooks-file.js";
export { renderColumnsFile, type ColumnsFileRenderOpts } from "./templates/columns-file.js";
export { renderGridHookFile } from "./templates/grid-hook-file.js";
export { renderAdminScreenFile, writeAdminScreenFile, adminGridLayout, type AdminScreenFileRenderOpts } from "./templates/admin-screen-file.js";
export { renderScreensPlacesFile, writeScreensPlacesFile } from "./templates/screens-places-file.js";
export { renderScreensRoutesFile, writeScreensRoutesFile, type ScreensRoutesRenderOpts } from "./templates/screens-routes-file.js";

// FR-040 §4.2(b) — the grid/grid-hook data-grid opt-in gate is a STEP in the pipeline
// those two owned templates compose, not an internal detail either may fork. Public so
// `grid.ts` and `grid-hook.ts` import one shared implementation instead of each
// carrying its own copy.
export { hasDataGridLayout, hasListGroup, hasGridSurface, warnMissingDataGridLayout } from "./data-grid-gate.js";
// The record-admin screen's eligibility rule, shared by the shipped and the reference generator.
export { hasRecordAdminScreen } from "./record-admin-gate.js";

// FR-040 §4.1 — the copyable reference generators this package ships in
// `src/reference/`, and the reader `meta init`/`meta eject` use to read them.
export { resolveReferenceRoot, readReferenceTemplate, REFERENCE_GENERATOR_NAMES } from "./reference-templates.js";
// The name union travels with the names array — codegen-ts exports both, and a
// consumer keying anything by ejectable name needs the type as much as the values.
export type { ReferenceGeneratorName } from "./reference-templates.js";
