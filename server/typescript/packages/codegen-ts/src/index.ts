// Public API surface for @metaobjectsdev/codegen-ts.
//
// Architecture: Vite-style plugin model.
// See docs/superpowers/specs/2026-05-12-pluggable-generators-design.md.

export { runGen, declaredGeneratorNames, offGeneratorNames, stableGeneratorName, undeclaredGeneratorsMessage } from "./runner.js";
export { partitionGeneratorsOff, generatorsOffNote, generatorsOffUnmatchedWarning } from "./generators-off.js";
export type { GeneratorsOffPartition } from "./generators-off.js";
export type { RunGenOpts, RunGenResult } from "./runner.js";

export type { Generator, GeneratorSettingsKeys, GenContext, EmittedFile, GeneratorFactory, RunOutputFile, RunOutputCheck } from "./generator.js";
export { perEntity, perPackage, perModel, oncePerRun, selectedEntities } from "./generator.js";
// The one aggregation of the UI-tier markers, Hono routes and the routes' `expose` option:
// the run's own answers to "does this run emit a UI tier?" and "which verbs are mounted?".
export { runEmitsUiTier, runEmitsHonoRoutes, runRoutesExpose } from "./ui-tier-gate.js";

// SP-1 declarative Mustache template-codegen — scope walks, neutral data dict,
// output-pattern, and the JSON template-spec the CLI ports reuse.
export { expandOutputPattern } from "./template-codegen/output-pattern.js";
export {
  buildEntityTemplateData,
  buildPackageTemplateData,
  buildModelTemplateData,
} from "./template-codegen/template-data.js";
export type {
  FieldTemplateData,
  EntityTemplateData,
  IdentityTemplateData,
  RelationshipTemplateData,
  PackageTemplateData,
  ModelTemplateData,
} from "./template-codegen/template-data.js";
export { parseTemplateSpec, templateSpecToGenerators } from "./template-codegen/template-spec.js";
export type { TemplateSpecEntry, TemplateSpecFile } from "./template-codegen/template-spec.js";
export type { TemplateScope } from "./generators/template-generator.js";

// ADR-0021 D3 — stable-name generator registry + discoverability surface.
export {
  generatorRegistry,
  listGenerators,
  getGenerator,
  GENERATOR_LAYERS,
} from "./generator-registry.js";
export type {
  GeneratorRegistryEntry,
  GeneratorTier,
  GeneratorFramework,
  Layer,
} from "./generator-registry.js";

// The post-selection audits `meta gen` runs over a wired suite, and the impl-name →
// stable-name resolver both of them go through. Public so the CLI can gate it.
export {
  warnUnsatisfiedRequires,
  warnMixedApiFrameworks,
  stableNameIndex,
} from "./catalog-gates.js";

export type { MetaobjectsGenConfig, NormalizedMetaobjectsGenConfig, ResolvedGenConfig, ProvidedModuleConfig, Dialect, ExtStyle, ColumnNamingStrategy, MetaDataTypeProvider, NamingStrategies, GeneratorSpec, VerifyConfig, AdvisoryIgnoreEntry, Orm } from "./metaobjects-config.js";
export { defineConfig, normalizeConfig, resolveGenerators, removedGeneratorMessage, otherLanguagesGeneratorMessage, resolveOrm, ORMS, ORM_DRIZZLE, ORM_PRISMA, DRIZZLE_BOUND_GENERATORS } from "./metaobjects-config.js";
// The dialect every generator falls back to when a config declares none, and where a
// project's documentation goes when it has not chosen (`targets.docs`).
export { DEFAULT_DIALECT, DEFAULT_DOCS_DIR } from "./metaobjects-config.js";
// The facts the documentation generators of one target agree on (ADR-0034 Amendment 9).
export { DOCS_TARGET_NAME } from "./docs-run.js";
export type { DocsRunFacts } from "./docs-run.js";
// The runner's own "does this model need a dialect?" guard. The agent schema page asks it
// rather than defaulting, because DEFAULT_DIALECT is inert and a DB project with no dialect is
// one `meta gen` REFUSES — documenting it as sqlite states an answer the toolchain never gave.
export { dbEmittingObjects, missingDialectMessage } from "./db-emitting.js";
export { apiLabel } from "./generators/api-label.js";

export type { ColumnSpec, DefaultExpr } from "./column-mapper.js";
export { mapColumnType, PG_IDENTITY_CAPABLE_FNS } from "./column-mapper.js";

export type { PkInfo } from "./pk-resolver.js";
export { buildPkMap } from "./pk-resolver.js";

export type { RelationEntry, RelationMap } from "./relation-resolver.js";
export { buildRelationMap } from "./relation-resolver.js";

export type { RenderContext } from "./render-context.js";
export { makeRenderContext } from "./render-context.js";

export type {
  WriteStatus,
  WriteResult,
  MergeStrategy,
  BaselineMode,
  DecideAndWriteOpts,
  HandEdits,
} from "./overwrite-policy.js";
export { decideAndWrite, GitMissingError, WRITE_STATUSES } from "./overwrite-policy.js";
// The committed half of `.gen-state`. Exported for `verify --codegen`, which needs
// the same "is this still exactly what the generator wrote?" evidence the write path
// uses — without it the gate cannot tell a preserved hand edit from stale output.
// `listGeneratedPaths` answers the sibling question — WHICH paths we have ever
// written — which is how the gate scopes itself to its own output instead of
// convicting every stranger's file that happens to sit in the same directory.
export { contentHash, readGeneratedHash, readGeneratedHashes, listGeneratedPaths, listGeneratedProvenance, recordGeneratedProvenance } from "./overwrite-policy.js";
export {
  HASHES_DIR,
  LEGACY_HASHES_FILE,
  ROOT_MANIFEST,
  manifestExists,
  manifestFileName,
  readManifestState,
  type PlacementObject,
} from "./hash-manifest-store.js";
export type { GeneratedProvenance } from "./overwrite-policy.js";
export { modelHashTree, MODEL_HASH_FORMAT, type ModelHashTree, type ModelHashNode } from "./model-hash.js";

export { CodegenError, CODEGEN_ERROR_CODES, ERR_DRIZZLE_UNSUPPORTED_INDEX, isModelRefusal, type CodegenErrorCode } from "./errors.js";
export { withCurrentEditNote, withRetiredEditNotes } from "./edit-note.js";
export { GENERATED_HEADER, GENERATED_EDIT_NOTE, NAMES_FILE_SUFFIX, DEFAULT_OUT_DIR, RETIRED_CODEGEN_ATTRS, sidecarLine, type RetiredCodegenAttr } from "./constants.js";
export { warnRetiredCodegenAttrs } from "./retired-codegen-attrs.js";

export { pluralize, columnNameFromField, tableNameFromEntity, viewNameFromProjection, routesHandlerName, hookListNameSegment, fieldNamesOf, jsonNameOf, memberAccess, type ResolvedFieldNames } from "./naming.js";
// ADR-0034 Amendment 4 — what a generator written FROM SCRATCH needs beyond the node
// accessors: the engine's own case helpers, the enum members, the package-aware target of an
// `@objectRef`, and the served REST address. Each answer here is a rule the engine already
// owns; without the export an author re-derives it, and a re-derivation is where it drifts.
// Gated by test/model-walk-exports.test.ts.
export { toCamelCase, toPascalCase, toSnakeCase } from "./naming.js";
export { enumValues } from "./enum-meta.js";
export { enumConstantNames } from "./enum-constant-names.js";
export { objectRefTarget } from "./model-walk.js";
export { servedPath } from "./api-surface.js";
export { entityTypeNames, type EntityTypeNames, type EntityTypeNamesOpts } from "./entity-type-names.js";
// routesHandlerName is public for the same reason the routes-expose members below are: the
// routes reference template tells an adopter retargeting to another HTTP framework to copy
// `renderRoutesFile`'s body out of the package source, and that body names this. See the
// owned-composition-imports gate in test/ — it derives the required set from that body rather
// than trusting this list to stay complete.

export { DEFAULT_OUTPUT_LAYOUT, packageToPath, entityOutputPath, crossEntitySpecifier, barrelEntrySpecifier, relativeModuleSpecifier, entityModuleSpecifier, siblingSpecifier, barrelModuleSpecifier } from "./import-path.js";
export type { OutputLayout, ResolvedTarget } from "./import-path.js";
export {
  docPageOutputPath,
  docPageHref,
  docPageNode,
  effectivePackage,
  assertNoDuplicateDocPaths,
  DOCS_PAGE_LAYOUT,
  docIndexLabel,
} from "./docs-paths.js";
export type { DocPageNode, DocPagePlacement } from "./docs-paths.js";

// The documentation generators' shared path math. `apiDocsFile()` is served from
// `/generators`; an owned (ejected) copy holds its page builders and renderers too.
export { apiSurfaceHref, surfaceCrossHref } from "./docs-paths.js";
export { renderDocPage } from "./render-engine/doc-page.js";
export { buildApiModel, buildApiModelForRun } from "./generators/api-model.js";
export type { ApiModel, ApiModelContext, ApiUnitDoc } from "./generators/api-model.js";
export { renderAgentApi, renderApiIndex, renderEntityApiPage } from "./generators/api-doc-render.js";

export { isProjection, isWriteThrough } from "./projection/projection-detector.js";
export { isAbstract, emitsInstanceArtifacts, emitsWriteArtifacts } from "./instance-artifacts.js";
// The UI tier asks THESE — "is there an endpoint?" — never the storage predicates.
export { hasGeneratedForm, hasItemRoute, decimalColumnsMembers, refuseSecretOutput, refuseSentSecrets, paginationMembers, knownFieldsMembers, knownFieldNames, readOnlyMountMembers, idColumnMembers, writeDeniedColumnsMembers, writeDeniedFieldNames, tphHierarchy, decimalColumnsLine, paginationLine, knownFieldsLine, writeDeniedColumnsLine, isCredentialField, decimalFieldNames, itemRouteField, restPath, servesClientHooks, servesClientTier, servesReadApi, servesWriteApi } from "./api-surface.js";
export { flatSurfaceFields } from "./flattened.js";
export { insertSchemaFields, updateSchemaFields } from "./templates/zod-validators.js";
// #356 — every emitter selects a field's view by the SURFACE it renders, never by
// declaration position. An owned generator (FR-040) composing the render layer must
// use this too, or it reinstates the order-dependence in its own copy.
export {
  viewForContext,
  VIEW_CONTEXT_FORM,
  VIEW_CONTEXT_GRID,
  VIEW_CONTEXT_RECORD,
  isAppOwnedView,
  entityAppOwnedViews,
  modelAppOwnedViews,
  warnMissingAppOwnedViewDrawings,
  assertNoProjectionWriteGroup,
  assertNoProjectionWriteGroups,
  type ScreenSurface,
} from "./view-context.js";
// The shared per-field UI derivation. `valueObjectFor` is the predicate the React form
// generator and the `agent/ui.md` docs page must both ask — it decides whether a field is
// rendered as an input at all — and `humanize` is the one body behind every generated
// label. Both are exported so the react tier reads them rather than keeping a copy.
export {
  humanize,
  inferViewKind,
  defaultViewForSubType,
  viewKindForEntry,
  labelFor,
  labelForEntry,
  currencyMetaFor,
  currencyMetaForEntry,
  valueObjectFor,
  numericInputControl,
} from "./templates/field-meta.js";
// The DB-free descriptor module the UI tier imports from (see entity-meta-file.ts).
export { renderEntityMetaFile, entityMetaFileName, entityMetaSpecifier } from "./templates/entity-meta-file.js";
// FR-017 TPH helpers — used by the per-framework codegen packages (tanstack,
// react) to dispatch polymorphic/per-subtype emission and skip subtype files.
export { isTphDiscriminatorBase, tphConcreteSubtypes, collectTphSubtypeFields, tphPlan, tphRouteSegment } from "./templates/tph-discriminator.js";
export type { TphPlan, TphSubtypePlan } from "./templates/tph-discriminator.js";
export { isTphSubtype, tphDiscriminatorBase, tphDiscriminatorPin, tphStorageName, tphStorageObject } from "./tph.js";

// The ONE sortability rule. It builds the server-side `<Entity>SortAllowlist` and the
// client-side sort union, and it is public so a UI-tier generator (a data-grid column
// emitter, say) marks a column sortable by ASKING the server's rule rather than
// reimplementing its three branches out of tree. A hand-copied predicate is how the
// grid came to offer headers the allowlist rejects (#352/#354).
export {
  isSortableField,
  sortableFields,
  declaredSortDefaultOrder,
  sortDefaultOrder,
  resolveGridDefaultSort,
  credentialFieldNames,
} from "./templates/filter-shared.js";
export type { SortOrder, GridDefaultSort } from "./templates/filter-shared.js";

// ADR-0034 reference-template composition helpers. Promoted to the public engine
// surface so a COPIED reference generator (src/reference/*.ts → consumer's
// codegen/generators/*.ts) imports only `@metaobjectsdev/codegen-ts`, never a
// package-internal relative path. These are the assembly pieces the built-in
// entity/queries composers use; the reference templates relocate that assembly.
export { renderTphDiscriminatorUnion } from "./templates/tph-discriminator.js";
export { generatableObjects, hasWritableRdbSource, hasAnyRdbSource, isReport, isSourcelessEntity, servedReport } from "./source-detect.js";
export { dialectModule, dbTypeBlock, writeDbType, supportsReturning, normalizeTimestampMode, type DialectModule } from "./dialect-module.js";
export { renderSharedEnumsFile, SHARED_ENUMS_BASENAME } from "./templates/enums-file.js";

// ADR-0034 scaffold-and-own — reader for the copyable reference generators in
// `src/reference/*.ts`. `meta init` uses this to copy them into the consumer's repo.
export { resolveReferenceRoot, readReferenceTemplate, REFERENCE_GENERATOR_NAMES, makeReferenceReader } from "./reference-templates.js";
export type { ReferenceGeneratorName } from "./reference-templates.js";

// The code writer (ADR-0063): generators say what a line contains, the writer decides where
// it sits. No formatter runs over its output. `TsWriter` accepts fragments (`frag`,
// `importName`, `importType`), collecting the imports they carry.
export {
  CodeWriter,
  flat,
  Group,
  list,
  WRITER_ERRORS,
  WriterError,
  type CodeWriterOptions,
  type Piece,
  type WriterErrorCode,
} from "./writer/code-writer.js";
export {
  arr,
  call,
  json,
  key,
  type ModuleImports,
  type NamedImport,
  Props,
  props,
  str,
  TsWriter,
  type TsWriterOptions,
} from "./writer/ts-writer.js";
export { Frag, frag, importName, importType, joinFrags, Needs, TsImport } from "./writer/ts-fragment.js";
export { YamlWriter, type YamlWriterOptions } from "./writer/yaml-writer.js";

export {
  writeFindByIdFn,
  writeListFn,
  writeCreateFn,
  // #203 — the `insertPreserving<Entity>` escape hatch, emitted only for an entity with an
  // `@autoSet` timestamp. Public because an OWNED queries generator must be able to emit it:
  // without this primitive (and `hasAutoSetFields` below) an ejected copy silently drops the
  // escape hatch on exactly the entities that have one, and the caller loses the only
  // generated way to insert a row preserving its own `@autoSet` values.
  writeInsertPreservingFn,
  writeUpdateFn,
  writeDeleteByIdFn,
  writeReverseFinderFns,
  reverseFksFor,
  useSchemaInputType,
} from "./templates/queries.js";
export {
  getPkInfo,
  // The by-id field of an object that declares no primary identity. Public because an
  // owned routes generator compares `itemRouteField` against it to decide whether the
  // read-only mount needs an `idColumn`.
  DEFAULT_ID_FIELD,
} from "./pk-resolver.js";
export { hasAutoSetFields } from "./templates/zod-validators.js";

// Built-in template render functions — the composition seam for adopters who
// want to call a built-in template, then post-process / append to its output
// from their own Generator (added to `generators: [...]`) WITHOUT forking the
// template. Mirrors the `renderZodValidators` export. Each is also reachable via
// a dedicated subpath (e.g. `@metaobjectsdev/codegen-ts/templates/entity-file`).
export { renderEntityFile } from "./templates/entity-file.js";
export type { RenderEntityFileOpts } from "./templates/entity-file.js";
export { renderZodValidators } from "./templates/zod-validators.js";
export { renderDrizzleSchema } from "./templates/drizzle-schema.js";
export {
  renderInferredTypes,
  renderEnumTypeAliases,
  renderValueObjectInterface,
  enumUnionAliasName,
  enumUnionString,
} from "./templates/inferred-types.js";
export { renderBarrel } from "./templates/barrel.js";
export type { BarrelEntry } from "./templates/barrel.js";
export { renderFilterType } from "./templates/filter-type.js";
export {
  filterAllowlistRules, renderFilterAllowlist, renderSortAllowlist, sortAllowlistRules,
  type FilterAllowlistRule, type SortAllowlistRule,
} from "./templates/filter-allowlist.js";
export { renderEntityConstants, renderValueObjectConstants, resourcePath } from "./templates/entity-constants.js";
export { renderQueriesFile } from "./templates/queries-file.js";
// #348 — which CRUD verbs a generated routes file mounts. Public because an OWNED
// routes generator (ADR-0034) composes the same render call and needs the same option.
export { CRUD_VERBS, TPH_POLYMORPHIC_VERBS, resolveExpose, intersectExpose, exposeMembers, authSeamDoc, exposeLine, authSeamJsDoc } from "./routes-expose.js";
export type { CrudVerb, ExposeOption } from "./routes-expose.js";
export { renderRoutesFile } from "./templates/routes-file.js";
export { renderRoutesFileHono } from "./templates/routes-file-hono.js";
export { renderRoutesIndex, routesIndexFileName, type RoutesIndexFlavor } from "./templates/routes-index.js";
// ADR-0034 Amendment 3 (2026-09-24) — where generated code imports the HTTP-adapter tier
// from: the package, or the copy `meta eject` places in the repo. Public because the
// owned routes/entity generators compute the same specifier the engine does.
export {
  HTTP_RUNTIME_PACKAGE, OWNED_RUNTIME_DIR, HTTP_RUNTIME_MODULES, httpRuntimeSpecifier, ownedRuntimeImport,
} from "./owned-runtime.js";
export type { HttpRuntimeModule, HttpRuntimeSpecifierCtx } from "./owned-runtime.js";
export { renderValueObjectFile } from "./templates/value-object-file.js";
export { renderNamesDecl } from "./templates/names-decl.js";
export type { NamesDeclOpts } from "./templates/names-decl.js";
export {
  resolveObjectNames,
  resolveSuperFragmentNames,
  namesArtifactSuperOf,
  namesRef,
  namesConstArg,
  physicalNameExpr,
  columnExpr,
  fullNameExpr,
  type ObjectNames,
  type FieldNames,
  type SuperNames,
} from "./names.js";
export { namesOnlyObjects, type NamesOnlyObject } from "./names-only.js";
export { renderProjectionDecl } from "./templates/projection-decl.js";
export type { ProjectionDeclOpts } from "./templates/projection-decl.js";
export { extractViewSpec } from "./projection/extract-view-spec.js";
export type { ExtractContext } from "./projection/extract-view-spec.js";
export { emitViewDdl } from "./projection/view-ddl-emit.js";
export type { EmitOptions as ViewDdlEmitOptions } from "./projection/view-ddl-emit.js";
export { emitReportViewDdl } from "./projection/report-ddl-emit.js";
export type { ReportEmitOptions } from "./projection/report-ddl-emit.js";
export { extractReportSpec } from "./projection/extract-report-spec.js";
export type { ReportViewSpec } from "./projection/report-spec.js";
export { buildProjectionViews, buildReportViews } from "./projection/build-projection-views.js";
export type { ExpectedView, BuildProjectionViewsOptions, BuildReportViewsOptions } from "./projection/build-projection-views.js";
export type { JoinNode, JoinTree, SelectColumn, SelectSpec, ViewSpec } from "./projection/view-spec.js";
// Prompt construction (FR-004): ADR-0056 — a template's payload is its value object's own
// interface (entityFile()), so there is no template-tier payload emitter to export. The one
// way a template-tier generator imports that interface:
export { valueObjectImport, valueObjectImportLines } from "./templates/value-object-import.js";
export type { ValueObjectImport } from "./templates/value-object-import.js";
// ADR-0034 Amendment 3 — the prompt-tier composition helpers, public so the prompt-tier
// reference generators (src/reference/prompt-render.ts, output-parser.ts, extractor.ts,
// output-prompt.ts, render-helper.ts) import only this package once an adopter ejects them.
export { findTemplates } from "./templates/find-templates.js";
export { inboundTemplates, responseShape } from "./templates/find-inbound.js";
export { templateSymbolBase } from "./naming.js";
export { renderOutputParser } from "./templates/output-parser.js";
export { renderExtractor } from "./templates/extractor.js";
export { renderOutputPrompt } from "./templates/output-prompt.js";
export { renderRenderHelper } from "./templates/render-helper.js";
// The same split for the two capability generators that gained reference templates in
// 1.1: an owned copy of `callable` (src/reference/callable.ts) or `trace-helper`
// (src/reference/trace-helper.ts) chooses which files to emit and where; the module body
// stays in these composers.
export { renderCallableFile, isCallableEntity } from "./templates/callable-file.js";
export {
  renderTraceHelper,
  traceAnchorNodes,
  extendsTraceAnchor,
  traceHelperCallsLlm,
  renderLlmCallSupport,
  LLM_CALL_SUPPORT_FILE,
} from "./templates/trace-helper.js";

// Template-driven codegen (rc.12). Factory + framework Provider for adopters
// who want to wire their own templateGenerator instances.
export {
  templateGenerator,
  type TemplateGeneratorOpts,
  type TemplateWalkResult,
  type TemplateFormat,
} from "./generators/template-generator.js";
export {
  FileSystemProvider,
  ProviderChain,
  frameworkTemplatesProvider,
  projectProvider,
} from "./render-engine/framework-provider.js";

// FR-038 — requirement-derived test stubs.
//
// Both the factory AND its primitives are exported deliberately. Scaffold-and-own
// means the application owns its generator file, but that is only a real escape
// hatch if it can compose one from parts — otherwise an app needing one different
// behaviour must reimplement the requirement walk, and reimplementing it badly is
// worse than the bug report this is meant to avoid.
export { requirementTests } from "./generators/requirement-tests.js";
export { iamPolicyFile, type IamPolicyFileOpts } from "./generators/iam-policy-file.js";
export { securityTests, type SecurityTestsOpts } from "./generators/security-tests.js";
export { auditEvents, type AuditEventsFileOpts } from "./generators/audit-events-file.js";
export {
  securityTestPlan,
  toSecurityTestConformancePlan,
  assertSecurityTestSurface,
  samplePayloadForInput,
  SECURITY_TEST_SURFACES,
  type SecurityHttpMethod,
  type SecurityTestCaseKind,
  type SecurityTestSurface,
  type SecurityTestRouteEntry,
  type SecurityTestCase,
  type SecurityTestPlan,
  type SecurityTestConformancePlan,
  type SecurityTestPlanOpts,
} from "./security-tests-walk.js";
export {
  renderSecurityTests,
  defaultHarnessImport,
  DEFAULT_SECURITY_TESTS_PATH,
  type RenderSecurityTestsOpts,
} from "./templates/security-tests.js";
export { requirementsFile } from "./generators/requirements-file.js";
// The pages written for a coding agent. `AgentSchemaInput` is exported because the CLI SUPPLIES it —
// codegen-ts deliberately does not compute the physical schema (see agent-schema-input.ts).
export { agentDocsFile } from "./generators/agent-docs-file.js";
export type { AgentDocsFileOpts } from "./generators/agent-docs-file.js";
export { metamodelDocsFile, type MetamodelDocsFileOpts } from "./generators/metamodel-docs-file.js";
export { docsSiteFile, OWNED_DOCS_SITE_DIR, type DocsSiteFileOpts } from "./generators/docs-site-file.js";
export type {
  AgentSchemaInput,
  SchemaColumnLike,
  SchemaTableLike,
  SchemaViewLike,
} from "./generators/agent-schema-input.js";
export type { RequirementRow } from "./generators/requirements-view.js";
// The projection itself, not just its type: it is the authority on WHICH doc slots a
// requirement surface actually renders, and `meta verify`'s authoring lint tells an
// author that `summary` is invisible while `title` is the entry's label. Both halves of
// that claim need to be checkable against the projection rather than asserted in prose.
export { requirementRows } from "./generators/requirements-view.js";
// The four pages' builders and renderers. Each page is a shared Mustache template fed the
// data its builder returns (`fixtures/docs-page-conformance/` pins both, for every port), so
// an owned generator can change the data, the template, or both.
export {
  REQUIREMENTS_PAGE_REF,
  requirementsLedgerData,
  renderRequirementsMarkdown,
  type RequirementsLedgerData,
  type RequirementsLedgerEntry,
  type RequirementsMarkdownOpts,
} from "./generators/requirements-markdown.js";
export {
  REQUIREMENTS_TOON_REF,
  requirementsToonData,
  renderRequirementsToon,
  type RequirementsToonData,
} from "./generators/requirements-toon.js";
export {
  AGENT_REQUIREMENTS_PAGE_REF,
  agentRequirementsPageData,
  renderAgentRequirementsPage,
  type AgentRequirementsPageData,
} from "./generators/agent-requirements-page.js";
export {
  AGENT_SCHEMA_PAGE_REF,
  agentSchemaPageData,
  renderAgentSchemaPage,
  type AgentSchemaPageData,
  type AgentSchemaPageOptions,
} from "./generators/agent-schema-page.js";
// The agent pages' rows, read off the docs view: what every port's builders are ports of.
export {
  AGENT_PAGE_MARKER,
  agentSchemaPageDataFromView,
  renderAgentSchemaPageFromView,
  withPhysicalStorage,
  nodeIndexFromView,
  requirementRowsFromView,
  schemaRowsFromView,
  type AgentSchemaViewPageData,
  type NodeIndexClaim,
  type NodeIndexEntry,
  type SchemaRowsLayer,
  type SchemaRowsTable,
} from "./generators/docs-view-pages.js";
// The rows layer beneath the model-only schema page (1.3.0 D0a): a subset of the
// `meta schema --as json` shape, pinned by the docs-page corpus and shared with the docs site.
export {
  schemaRows,
  schemaInputFromRows,
  schemaRowKey,
  type SchemaRows,
  type SchemaRowTable,
  type SchemaRowColumn,
  type SchemaRowForeignKey,
  type SchemaRowView,
} from "./generators/agent-schema-rows.js";
export type {
  RequirementTestsOpts,
  RequirementTestRenderer,
} from "./generators/requirement-tests.js";
export {
  walkRequirements,
  groupByConcern,
  concernOf,
  NO_CONCERN,
  // The test identity, the digest and the grain: what every language port's
  // requirement-test generator agrees on, and what an owned (ejected) generator
  // keeps importing from here.
  defaultRequirementTestFilter,
  assertRequirementTestGrain,
  assertRequirementTestFramework,
  detectRequirementTestFramework,
  REQUIREMENT_TEST_FRAMEWORKS,
  requirementDigest,
  witnessKeyOf,
  requirementTestUnits,
  requirementTestIdentity,
  requirementTestIdentities,
  requirementLedgerKey,
  witnessKeyCollisions,
} from "./requirement-walk.js";
export type {
  RequirementView,
  ResolvedClaim,
  WalkedRequirement,
  RequirementTestGrain,
  RequirementTestIdentity,
  RequirementTestFramework,
} from "./requirement-walk.js";
export { renderRequirementTest } from "./templates/requirement-test.js";
export type { RequirementTestArgs } from "./templates/requirement-test.js";

// FR-038 §8 — deletion integrity. Pure decision logic: which no-longer-generated
// files may be removed, and which were hand-edited and must be refused instead.
// `OrphanPolicy` is the Generator field an app sets to opt in; `sweepOrphans` is
// the filesystem binding, exported so an app composing its own generator can
// reconcile the same way the runner does instead of hand-rolling the walk.
export { reconcileOrphans, refusedOrphanMessage } from "./reconcile-orphans.js";
export type {
  OrphanDecision,
  ReconcileOrphansArgs,
  OrphanPolicy,
} from "./reconcile-orphans.js";
export { sweepOrphans, orphanVerdict } from "./orphan-sweep.js";
export type {
  OrphanJob,
  SweepOrphansArgs,
  SweepOrphansResult,
} from "./orphan-sweep.js";

// FR-040 §6.4 — the client-component directive for generated CLIENT artifacts.
// Public so an OWNED generator applies it the same way the built-ins do.
export { withClientDirective, CLIENT_DIRECTIVE } from "./client-directive.js";

// FR-023 §4.3 — the shared-model contract. `sharedModelFile()` (served from `/generators`) is
// the reference generator; the two stages it wires are public so an owned (ejected) copy
// imports only this package and keeps only the parts it owns: which source files may
// contribute and which version is published. Everything a consumer's `meta deps sync`
// verifies (the selection, the closure, the bytes, the hash, the manifest) stays here.
export { buildSharedModel, renderSharedModelFiles } from "./shared-model/build-shared-model.js";
export type { SharedModel, SharedModelFiles, SharedModelInput } from "./shared-model/build-shared-model.js";

// FR-044 Plan 4 — the Cube exporter. `cubeModel()` is the reference generator; the two pure
// stages it wires are public so an owned (ejected) copy imports only this package and keeps
// only the parts it owns: which entities get a cube, the file layout and the YAML text.
export { cubeModel } from "./generators/cube-model.js";
export type { CubeModelGeneratorOptions } from "./generators/cube-model.js";
export { buildCubeModel, hasReportingVocabulary } from "./cube/build-cube-model.js";
export type { CubeModelOptions } from "./cube/build-cube-model.js";
export { renderCubeViewYaml, renderCubeYaml } from "./cube/cube-yaml.js";
export { JOIN_PATH_SEPARATOR } from "./cube/cube-model-spec.js";
export {
  CubeModelError,
  CUBE_ERROR_CODES,
  ERR_CUBE_AMBIGUOUS_PATH,
  ERR_CUBE_INVALID_NAME,
  ERR_CUBE_MEMBER_COLLISION,
  ERR_CUBE_NAME_COLLISION,
  ERR_CUBE_NO_PRIMARY_KEY,
  ERR_CUBE_UNESCAPABLE_LITERAL,
  ERR_CUBE_UNMAPPABLE_DIMENSION,
  ERR_CUBE_UNMAPPABLE_JOIN,
  ERR_CUBE_UNMAPPABLE_REPORT,
  ERR_CUBE_UNSUPPORTED_DIALECT,
} from "./cube/cube-errors.js";
export type { CubeErrorCode } from "./cube/cube-errors.js";

// #479 — the Prisma schema. `prismaSchemaFile()` is the reference generator; the two pure stages
// it wires are public so an owned (ejected) copy imports only this package and keeps only the
// parts it owns: which objects get a model, the file layout and the blocks above the models.
export {
  prismaSchemaFile,
  prismaChecksFileName,
  DEFAULT_PRISMA_SCHEMA_FILE,
  PRISMA_SCHEMA_GENERATOR_NAME,
} from "./generators/prisma-schema-file.js";
export type { PrismaSchemaFileOptions } from "./generators/prisma-schema-file.js";
export { nodeSqliteQueriesFile, type NodeSqliteQueriesFileOpts } from "./generators/node-sqlite-queries-file.js";
export { schemaModuleFile, type SchemaModuleFileOptions } from "./generators/schema-module-file.js";
export { buildPrismaSchema, prismaString, PRISMA_PROVIDERS } from "./prisma/build-prisma-schema.js";
export type {
  BuildPrismaSchemaOptions,
  PrismaCheckSpec,
  PrismaFieldSpec,
  PrismaModelSpec,
  PrismaProvider,
  PrismaSchemaSpec,
} from "./prisma/build-prisma-schema.js";
export {
  DEFAULT_PRISMA_CLIENT_GENERATOR,
  renderChecksSql,
  renderDatasource,
  renderModels,
  renderPrismaSchema,
} from "./prisma/render-prisma-schema.js";
export type { RenderPrismaSchemaOptions } from "./prisma/render-prisma-schema.js";
export {
  PrismaSchemaError,
  PRISMA_ERROR_CODES,
  ERR_PRISMA_NAME_COLLISION,
  ERR_PRISMA_NO_PRIMARY_KEY,
  ERR_PRISMA_READ_ONLY_SOURCE,
  ERR_PRISMA_UNMAPPABLE_RELATION,
  ERR_PRISMA_UNSUPPORTED_CHECK,
  ERR_PRISMA_UNSUPPORTED_INDEX,
  ERR_PRISMA_UNSUPPORTED_PROVIDER,
  ERR_PRISMA_UNSUPPORTED_SCHEMA,
} from "./prisma/prisma-errors.js";
export type { PrismaErrorCode } from "./prisma/prisma-errors.js";
export type {
  CubeDialect,
  CubeDimensionMeta,
  CubeDimensionSpec,
  CubeDimensionType,
  CubeFilterSpec,
  CubeJoinRelationship,
  CubeJoinSpec,
  CubeMeasureSpec,
  CubeMeasureType,
  CubeModel,
  CubeRollupNoTime,
  CubeRollupOneTime,
  CubeRollupSpec,
  CubeRollupTimeDimension,
  CubeRollupTimeList,
  CubeSegmentSpec,
  CubeSource,
  CubeSpec,
  CubeSpecBase,
  CubeSqlSource,
  CubeTableSource,
  CubeViewCubeSpec,
  CubeViewIncludeSpec,
  CubeViewSpec,
} from "./cube/cube-model-spec.js";
