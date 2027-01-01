// `@metaobjectsdev/codegen-ts/engine` — the ENGINE an owned generator keeps importing
// (ADR-0034 Amendment 8).
//
// `meta eject` copies a reference generator and the template modules it calls into the
// project, and points every import of an engine module here. This entry is that surface and
// nothing else: one `export *` per module in `ENGINE_MODULES` (engine-surface.ts), which a
// test holds to that list.
//
// It is a subpath and not the package root on purpose. These are the generator base, the
// model walks and the naming and type-mapping tables, several with short generic names
// (`q`, `ref`, `cond`); they are public so an owned copy can call them, and kept out of the
// adopter-facing root so the root stays the API a project calls.

export * from "./api-surface.js";
export * from "./client-directive.js";
export * from "./light-react-imports.js";
export * from "./column-mapper.js";
export * from "./constants.js";
export * from "./dialect-module.js";
export * from "./docs-paths.js";
export * from "./docs-run.js";
export * from "./enum-import.js";
export * from "./enum-meta.js";
export * from "./enum-shared.js";
export * from "./enum-constant-names.js";
export * from "./errors.js";
export * from "./flattened.js";
export * from "./foreign-key-indexes.js";
export * from "./generator.js";
export * from "./generators/agent-schema-input.js";
export * from "./generators/api-label.js";
export * from "./import-path.js";
export * from "./instance-artifacts.js";
export * from "./metaobjects-config.js";
export * from "./model-walk.js";
export * from "./names.js";
export * from "./names-only.js";
export * from "./naming.js";
export * from "./naming/name-claims.js";
export * from "./owned-runtime.js";
export * from "./pk-resolver.js";
export * from "./projection/build-projection-views.js";
export * from "./projection/extract-view-spec.js";
export * from "./projection/projection-detector.js";
export * from "./projection/report-resolve.js";
export * from "./projection/report-spec.js";
export * from "./projection/report-sql.js";
export * from "./projection/time-sql.js";
export * from "./projection/view-spec.js";
export * from "./relation-resolver.js";
export * from "./render-context.js";
export * from "./render-engine/framework-provider.js";
export * from "./requirement-walk.js";
export * from "./routes-expose.js";
export * from "./rules-walk.js";
export * from "./screen-actions.js";
export * from "./screens-places-walk.js";
export * from "./iam-policy-walk.js";
export * from "./security-tests-walk.js";
export * from "./contract-walk.js";
export * from "./service-tenancy.js";
export * from "./append-only.js";
export * from "./audit-events-walk.js";
export * from "./service-walk.js";
export * from "./source-detect.js";
export * from "./templates/entity-ui-descriptor.js";
export * from "./templates/find-inbound.js";
export * from "./templates/find-templates.js";
export * from "./templates/json-names.js";
export * from "./tph.js";
export * from "./pg-identifier.js";
export * from "./view-context.js";
export * from "./writer/code-writer.js";
export * from "./writer/ts-fragment.js";
export * from "./writer/ts-writer.js";
// The entity-file writer class, by name: an owned entity generator moving onto the writer
// subclasses it. Its module stays a template `meta eject` copies, so it is not an engine module.
export { EntityFileWriter, type EntityFileWriterClass } from "./templates/entity-file.js";
export { AUTHORING_SURFACE, ENGINE_MODULES } from "./engine-surface.js";
