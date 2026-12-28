// Built-in generator factories — the public home of every stock generator.
//
// Importing a factory from here runs the generator AS SHIPPED: nothing to copy, and an
// upgrade of the package is how its fixes arrive. `meta eject <name>` is the other path —
// it copies the reference template into `codegen/generators/` so the adopter can change
// what it emits (ADR-0034, Amendment 5). Both are supported; neither is deprecated.
//
// `entityFile`, `queriesFile`, `routesFile` and `barrel` were exported here, deprecated,
// and REMOVED at 1.0 so that an owned copy was the only path. 1.1 restored them: an
// adopter who changes nothing about a generator should not have to carry a copy of it
// that falls behind the reference. The byte-identity gate
// (`test/reference-byte-identical.test.ts`) holds each reference template to the factory
// of the same name exported here, so the two paths start from the same output.
//
// Which entries have a reference copy is declared once, in `REFERENCE_GENERATOR_NAMES`
// (reference-templates.ts); `meta gen --list` marks every other entry `package-only` —
// today `template`, the Mustache primitive, which has no emit logic of its own, and
// `docs-site`, whose builder stays packaged while `meta eject docs-site` copies the site's
// templates and assets. The documentation generators are exported here like the rest and
// listed like the rest: `meta gen` writes the pages the project's `generators` declare, into
// the `docs` target unless a factory says otherwise, and nothing else (Amendment 9).
// See spec/decisions/ADR-0034-codegen-scaffold-and-own.md.

export { entityFile, type EntityFileOpts } from "./entity-file.js";
export { queriesFile, type QueriesFileOpts } from "./queries-file.js";
export { routesFile, type RoutesFileOpts } from "./routes-file.js";
export { barrel, type BarrelOpts } from "./barrel.js";

export { callableFile, type CallableFileOpts } from "./callable-file.js";
export { routesFileHono, type RoutesFileHonoOpts } from "./routes-file-hono.js";
export { namesFile } from "./names-file.js";
export { rulesNamesFile, type RulesNamesFileOpts } from "./rules-names-file.js";
export { contractTypes, type ContractTypesFileOpts } from "./contract-types-file.js";
export { plainContracts, type PlainContractsFileOpts } from "./plain-contracts-file.js";
export { serviceFile, type ServiceFileOpts } from "./service-file.js";
export { serviceRoutesFile, type ServiceRoutesFileOpts } from "./service-routes-file.js";
export { serviceRoutesHonoFile, type ServiceRoutesHonoFileOpts } from "./service-routes-hono-file.js";
export { apiClientFile, type ApiClientFileOpts } from "./api-client-file.js";
export { reportExport, type ReportExportOpts } from "./report-export-file.js";
export { promptRender, type PromptRenderOpts } from "./prompt-render-file.js";
export { outputParser, type OutputParserOpts } from "./output-parser-file.js";
export { extractor, type ExtractorOpts } from "./extractor-file.js";
export { outputPrompt, type OutputPromptOpts } from "./output-prompt-file.js";
export { renderHelper, type RenderHelperOpts } from "./render-helper-file.js";
export { apiDocsFile, type ApiDocsFileOpts } from "./api-docs-file.js";
export { metamodelDocsFile, type MetamodelDocsFileOpts } from "./metamodel-docs-file.js";
export { docsSiteFile, type DocsSiteFileOpts } from "./docs-site-file.js";
export { screenMapFile, type ScreenMapFileOpts } from "./screen-map-file.js";
export {
  templateGenerator,
  type TemplateGeneratorOpts,
  type TemplateWalkResult,
  type TemplateFormat,
} from "./template-generator.js";
export { traceHelperFile, type TraceHelperOpts } from "./trace-helper-file.js";
// FR-023 §4.3 — the publisher's flattened shared-model artifact + manifest generator.
// The three tool-file constants are re-exported alongside it purely so a `cli`
// test can assert they stay byte-equal to sdk's canonical copies (see that
// module's own comment for why codegen-ts can't just import sdk directly).
export {
  sharedModelFile,
  type SharedModelFileOpts,
  MANIFEST_FILE as SHARED_MODEL_MANIFEST_FILE,
  ARTIFACT_SUFFIX as SHARED_MODEL_ARTIFACT_SUFFIX,
  INTEGRITY_PREFIX as SHARED_MODEL_INTEGRITY_PREFIX,
} from "./shared-model-file.js";

// FR-038 — requirement-derived test stubs. The factory is a convenience; the
// primitives beside it are the real escape hatch, so an app needing different
// behaviour composes its own generator instead of filing an issue here.
export { requirementTests } from "./requirement-tests.js";
export { iamPolicyFile, type IamPolicyFileOpts } from "./iam-policy-file.js";
export { securityTests, type SecurityTestsOpts } from "./security-tests.js";
export { auditEvents, type AuditEventsFileOpts } from "./audit-events-file.js";
export { requirementsFile } from "./requirements-file.js";
// The pages written for a coding agent working in the project: the schema, the UI surface and
// the requirements.
export { agentDocsFile, type AgentDocsFileOpts } from "./agent-docs-file.js";
export type {
  AgentSchemaInput,
  SchemaColumnLike,
  SchemaTableLike,
  SchemaViewLike,
} from "./agent-schema-input.js";
export type { RequirementRow } from "./requirements-view.js";
export type {
  RequirementTestsOpts,
  RequirementTestRenderer,
} from "./requirement-tests.js";

// FR-044 Plan 4 — the Cube exporter: Cube data-model files (model/cubes/*.yml and, for a served
// @spine report, model/views/*.yml) for the reporting vocabulary. A reference helper; its pure stages are exported from the package root.
export { cubeModel, type CubeModelGeneratorOptions } from "./cube-model.js";

// #479 — the Prisma schema: the model's tables as `schema.prisma`, for a project that keeps Prisma
// as its ORM. A reference helper; its pure stages are exported from the package root.
export { prismaSchemaFile, type PrismaSchemaFileOptions } from "./prisma-schema-file.js";
export { nodeSqliteQueriesFile, type NodeSqliteQueriesFileOpts } from "./node-sqlite-queries-file.js";
export { schemaModuleFile, type SchemaModuleFileOptions } from "./schema-module-file.js";

// FR-022 — the contract emitters: the model's wire shapes as JSON Schema 2020-12 and the generated
// REST surface as one OpenAPI 3.1 document. Reference helpers; the pure stages are in src/contract/.
export { jsonSchemaFile, type JsonSchemaFileOptions } from "./contract-schema-file.js";
export { openApiFile, type OpenApiFileOptions } from "./openapi-file.js";
