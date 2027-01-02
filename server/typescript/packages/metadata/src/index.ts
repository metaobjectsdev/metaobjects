// Public API surface for @metaobjectsdev/metadata v0.2.0
//
// Architecture: one typed tree of concrete node classes organized under
// src/{core,persistence,presentation}/<concern>/, plus open type registry
// + JSON parser/serializer + Loader orchestration. Java-pattern aligned.
//
// See docs/strategy/2026-05-09-northstar-v4.md and
// docs/specs/2026-05-09-v0.2-ts-pillar.md for context.

// AnyMeta imports — kept here (not in src/shared/ or concern folders) to avoid circular imports.
// See the AnyMeta comment below for full explanation.
import type { MetaRoot } from "./shared/meta-root.js";
import type { MetaObject } from "./core/object/meta-object.js";
import type { MetaField } from "./core/field/meta-field.js";
import type { MetaIdentity } from "./core/identity/meta-identity.js";
import type { MetaIndex } from "./core/index/meta-index.js";
import type { MetaRelationship } from "./core/relationship/meta-relationship.js";
import type { MetaValidator } from "./core/validator/meta-validator.js";
import type { MetaView } from "./presentation/view/meta-view.js";
import type { MetaAttr } from "./core/attr/meta-attr.js";
import type { MetaLayout } from "./presentation/layout/meta-layout.js";
import type { MetaSource } from "./persistence/source/meta-source.js";
import type { MetaOrigin } from "./persistence/origin/meta-origin.js";

// Constants — type names, subtype names, reserved keys, separators
export * from "./shared/base-types.js";
export * from "./shared/structural.js";
export * from "./core/object/object-constants.js";
export * from "./core/field/field-constants.js";
export {
  explicitJsonNameOf,
  effectiveJsonNameOf,
  type FieldJsonNameSource,
} from "./core/field/json-name.js";
export { documentNamesOf, jsonNamesOf, jsonNamesPlanOf, type FieldsOf } from "./core/object/json-names-of.js";
export type { JsonNamesPlan } from "./json-names-table.js";
export * from "./json-names.js";
export * from "./core/field/enum-storage.js";
export * from "./core/field/duration-wire.js";
// FR-037 R1 — THE mutability accessors. Every consumer deciding "may this be
// written, and when?" must go through these rather than reading the attr, so the
// absent-means-readWrite default lives in exactly one place per port.
export {
  fieldMutability,
  isReadOnlyMutability,
  isWriteOnceMutability,
} from "./core/field/validate-field-mutability.js";
export {
  takesInput,
  type InputMode,
} from "./core/field/takes-input.js";
export * from "./core/attr/attr-constants.js";
export * from "./core/documentation/doc-constants.js";
export * from "./core/renames/renames-constants.js";
export * from "./core/validator/validator-constants.js";
export * from "./core/identity/identity-constants.js";
export * from "./core/index/index-constants.js";
export * from "./core/requirement/requirement-constants.js";
export { MetaRequirement } from "./core/requirement/meta-requirement.js";
export * from "./core/reporting/reporting-constants.js";
export { MetaDimension } from "./core/reporting/meta-dimension.js";
export { MetaMeasure } from "./core/reporting/meta-measure.js";
export { MetaSegment } from "./core/reporting/meta-segment.js";
export * from "./core/api/api-constants.js";
export { MetaApi, MetaOperation, MetaBinding } from "./core/api/meta-api.js";
export * from "./core/transition/transition-constants.js";
export { MetaTransition } from "./core/transition/meta-transition.js";
// ADR-0066 — derived lifecycle and operation-target facts, shared by the loader, verify and
// (later) the generators, so no consumer re-derives them.
export {
  lifecyclesOf,
  entityLineage,
  entityTransitions,
  lifecycleTransitionsOf,
  lifecycleIsLive,
  transitionsOf,
  transitionFrom,
  transitionTo,
  reachableStates,
  terminalStates,
  primaryKeyFields,
  borrowedKeyFieldsOf,
  projectionBaseEntity,
  deriveOperationTarget,
  operationTarget,
  operationIsKeyed,
  type Lifecycle,
  type DerivedTarget,
} from "./core/transition/lifecycle.js";
// ADR-0066 — permission points and derived commands, shared by verify and the rules generators.
export {
  modelEntities,
  modelOperations,
  claimedTransitions,
  claimsOn,
  derivesCommand,
  commandEntities,
  derivedCommandsOf,
  derivedPermissionName,
  isPublicPoint,
  needsPermissionName,
  operationPermission,
  commandPermission,
  crudPermission,
  type TransitionClaim,
} from "./core/transition/commands.js";
export { isDerivedExpr, derivedExprFields, type DerivedExprNode } from "./core/reporting/derived-expr.js";
export {
  reportFrom,
  reportSpine,
  reportDimensionItems,
  reportMeasureNames,
  reportMeasureItemName,
  reportMeasureItemOwner,
  reportDerivedFieldName,
  type ReportDimensionItem,
} from "./core/reporting/report-accessors.js";
export {
  measureDerivedSubType,
  reportShape,
  reportSpineEntity,
  reportSpineHops,
  reportingMemberOwner,
  reportingViaHops,
  resolveReportingFieldRef,
  resolveReportingColumnRef,
  flattenedMemberOf,
  type ReportingColumnRef,
  resolveDimensionOf,
  type ReportField,
  type ReportFieldRole,
  type ReportShape,
} from "./core/reporting/report-shape.js";
export { reportReadModel, reportReadSource } from "./core/reporting/report-read-model.js";
export {
  describeDimension,
  describeDimensionColumn,
  describeFilter,
  describeMeasure,
  describeReportField,
  describeReportRowScope,
  describeReportRows,
  describeRowScope,
  describeSegment,
  reportFieldTypeName,
  reportNotServedReason,
  reportingDescribedAttrs,
} from "./core/reporting/report-describe.js";
// Shared `@implementedBy` resolution — one resolver for the CLI's requirement
// checks and codegen's requirement-test fan-out (FR-038).
export {
  effectiveRequirementPackage,
  resolveClaim,
  resolveClaimTarget,
  resolveMember,
} from "./core/requirement/resolve-claim.js";
export * from "./core/relationship/relationship-constants.js";
export * from "./core/query/query-constants.js";
export {
  EXPR_OP_IS_NOT_NULL, EXPR_OP_NOT, EXPR_FN_COALESCE, EXPR_CAST, EXPR_CAST_AS, EXPR_CAST_DB_COLUMN_TYPE, EXPR_FUNCTIONS, EXPR_CAST_TARGETS,
  castProblem, exprViewOnlyNode, type ExprNode,
} from "./core/attr/meta-attr-expression.js";
export * from "./persistence/source/source-constants.js";
export * from "./persistence/origin/origin-constants.js";
export * from "./template/template-constants.js";
export * from "./persistence/db/db-constants.js";
export {
  DATABASE_DEFAULT_SPELLINGS,
  DEFAULT_IS_EXPRESSION_RULE_ID,
  WARN_DEFAULT_IS_EXPRESSION,
  databaseDefaultExpression,
  databaseDefaultSpelling,
  defaultIsExpressionRule,
  hasStartingValue,
  isCurrentTimestampExpression,
  isParenthesizedSql,
  plainDefault,
} from "./persistence/db/default-expression.js";
export * from "./presentation/view/view-constants.js";
export * from "./presentation/layout/layout-constants.js";

// MetaData node base — abstract class; also exports AttrValue
export { MetaData } from "./shared/meta-data.js";
export type { AttrValue } from "./shared/meta-data.js";

// Shared node classes
export { MetaRoot } from "./shared/meta-root.js";

// Cross-realm node guards — identify a node by metamodel `type`, not `instanceof`.
// Cross-package callers (codegen-ts / migrate-ts / runtime-ts) MUST use these:
// `instanceof` silently fails when two physical copies of this package are
// loaded. See shared/node-guards.ts for the mechanism.
export {
  isMetaRoot,
  isMetaObject,
  isMetaField,
  isMetaSource,
  isRdbSource,
  isWritableSource,
  isReadOnlySource,
} from "./shared/node-guards.js";

// Core node classes
export { MetaObject } from "./core/object/meta-object.js";
export { MetaField } from "./core/field/meta-field.js";
// The one authority for "which type does this enum field have" — the loader's #246
// check and every codegen site share it (ADR-0026 Amendment 1).
export { isSharedEnumDeclaration, resolveSharedEnumDeclaration } from "./core/field/shared-enum.js";
export { MetaAttr } from "./core/attr/meta-attr.js";

// Runtime object model — backing objects + FQN→factory binding (Phase A).
export { ValueObject } from "./core/object/value-object.js";
export { isMetaObjectAware } from "./core/object/meta-object-aware.js";
export type { MetaObjectAware } from "./core/object/meta-object-aware.js";
export {
  ObjectClassRegistry,
  defaultObjectClassRegistry,
} from "./core/object/object-class-registry.js";
export type { ObjectFactory } from "./core/object/object-class-registry.js";
// Identity: base + subtype-specific
export {
  MetaIdentity,
  MetaPrimaryIdentity,
  MetaSecondaryIdentity,
  MetaReferenceIdentity,
} from "./core/identity/meta-identity.js";
// Index
export { MetaIndex } from "./core/index/meta-index.js";
export type { IdentityGeneration, ReferenceKeyPair } from "./core/identity/meta-identity.js";
// FR-024 — projection identity pass-through derivation (computed local key;
// pure tree read, codegen-facing).
export {
  computedIdentityFields,
  identityOwnFields,
  identityEffectiveFields,
  resolveIdentityPassthrough,
} from "./core/identity/validate-identity-passthrough.js";
export type { IdentityPassthroughResolution } from "./core/identity/validate-identity-passthrough.js";
// Relationship
export { MetaRelationship } from "./core/relationship/meta-relationship.js";
// Cross-entity reference lookup
export { hasCredentialMark } from "./core/field/credential.js";
export { resolveFlattenedMember, resolveFieldPathColumn, type FlattenedMember } from "./core/field/flattened-member.js";
export {
  findReferenceBetween, findReferencesBetween, findReverseReferenceHops, reverseHopName, reverseReferenceHopsOnto, reverseHopHint,
  type ReverseReferenceHop,
} from "./core/relationship/find-reference.js";
export type { ReferenceLookup } from "./core/relationship/find-reference.js";
export { resolveFilterPath, type FilterPath } from "./core/relationship/filter-path.js";
export { effectiveProjectionFilter } from "./core/object/effective-projection-filter.js";
export {
  referenceCandidatesFor,
  referencePairingKeys,
  resolveRelationshipReference,
} from "./core/relationship/resolve-relationship-reference.js";
// FR-017 — M:N junction FK derivation (hetero / directed-self-join / symmetric)
export { deriveM2MFields, deriveM2MReferences, M2MDerivationError } from "./core/relationship/derive-m2m-fields.js";
export type { M2MFields, M2MReferences } from "./core/relationship/derive-m2m-fields.js";
// Validator: base + subtype-specific
export {
  MetaValidator,
  MetaRequiredValidator,
  MetaLengthValidator,
  MetaRegexValidator,
  MetaNumericValidator,
  MetaArrayValidator,
} from "./core/validator/meta-validator.js";

// Persistence node classes
export { MetaSource } from "./persistence/source/meta-source.js";
// Origin: base + subtype-specific
export {
  MetaOrigin,
  MetaPassthroughOrigin,
  MetaAggregateOrigin,
  MetaComputedOrigin,
  MetaFirstOrigin,
} from "./persistence/origin/meta-origin.js";
// Template: single class backs both subtypes (FR-004)
export { MetaTemplate } from "./template/meta-template.js";

// Presentation node classes
export { MetaView } from "./presentation/view/meta-view.js";
export { MetaLayout } from "./presentation/layout/meta-layout.js";

// AnyMeta — union of all concrete node types.
// Defined here (not in a shared concern folder) to avoid a circular import:
// each concrete class file imports MetaData from meta-data.ts; a shared
// any-meta.ts would need to import all of them, and they'd need to import it
// — creating a cycle. index.ts is the natural resolution point: it already
// re-exports every class.
export type AnyMeta =
  | MetaRoot
  | MetaObject
  | MetaField
  | MetaIdentity
  | MetaIndex
  | MetaRelationship
  | MetaValidator
  | MetaView
  | MetaAttr
  | MetaLayout
  | MetaSource
  | MetaOrigin;

// Registry
export { TypeId, TypeRegistry, childRuleMatches } from "./registry.js";
export { MODEL_RULE_SEVERITIES, modelRulesOf } from "./model-rules.js";
export type { ModelRule, ModelRuleContext, ModelRuleFinding, ModelRuleSeverity, RegisteredModelRule } from "./model-rules.js";
export {
  WARN_CREDENTIAL_BY_VIEW,
  CREDENTIAL_BY_VIEW_RULE_ID,
  credentialByViewRule,
} from "./core/field/credential-by-view-rule.js";
export {
  WARN_APPEND_ONLY_CASCADE_DELETE,
  APPEND_ONLY_CASCADE_DELETE_RULE_ID,
  appendOnlyCascadeDeleteRule,
} from "./core/object/append-only-cascade-delete-rule.js";
export type { AttrSchema, ChildRule, TypeDefinition } from "./registry.js";
export { registerCoreTypes, coreTypesProvider, coreProviders } from "./core-types.js";
// The vocabulary packs in the default bundle, by id, so an embedder can leave one out:
// `composeRegistry(coreProviders.filter((p) => p.id !== REPORTING_PROVIDER_ID))`.
export { rulesProvider, RULES_PROVIDER_ID } from "./core/rules/rules-provider.js";
export {
  viewExpressionsProvider,
  VIEW_EXPRESSIONS_PROVIDER_ID,
} from "./persistence/view-expressions/view-expressions-provider.js";
export { reportingProvider, REPORTING_PROVIDER_ID } from "./core/reporting/reporting-provider.js";
export { systemsCoreProvider, SYSTEMS_CORE_PROVIDER_ID } from "./core/systems/systems-provider.js";
export { MetaSystemsNode } from "./core/systems/meta-system-node.js";
export * from "./core/systems/systems-constants.js";
export { readCron, type Cron } from "./core/systems/cron.js";
export { ROLE_PASSWORD_OUTPUT, keyVariable, roleLoginName, roleSecretKey } from "./core/systems/role-names.js";
export {
  ERR_API_NOT_CARRIED,
  ERR_API_NO_PROVIDER,
  ERR_API_TWO_PROVIDERS,
  ERR_CLIENT_STORE_GRANT,
  ERR_EXTRACT_NOT_GRANTED,
  ERR_EXTRACT_SHAPE_MISMATCH,
  ERR_SCHEDULE_BREAKS_PROMISE,
  ERR_TRIGGER_NOT_GRANTED,
  WARN_CREDENTIAL_SHARED,
  WARN_GRANT_ALL_OPERATIONS,
  WARN_MATVIEW_NEVER_REFRESHED,
  WARN_SERVICE_RUNS_AS_OWNER,
  SYSTEMS_RULE_APIS,
  SYSTEMS_RULE_EXTRACTS,
  SYSTEMS_RULE_SCHEDULES,
  SYSTEMS_RULE_SECURITY,
  SYSTEMS_RULE_TRIGGERS,
  apisRule,
  extractsRule,
  schedulesRule,
  securityRule,
  triggersRule,
  isOwnTopLevel,
} from "./core/systems/systems-rules.js";
export { requirementsProvider, REQUIREMENTS_PROVIDER_ID } from "./core/requirement/requirements-provider.js";

// FR-033 — the constraint engine: additive merge + the contradiction validator.
export { mergeConstraints } from "./constraint-merge.js";
export type { EffectiveConstraints } from "./constraint-merge.js";
export { validateConstraints } from "./constraint-validate.js";

// Registry conformance manifest (SP-G) — the canonical logical-vocabulary serializer.
export { buildRegistryManifest, emitRegistryManifest, classifyPerTypeAttr, METAMODEL_VERSION } from "./registry-manifest.js";
// #357 — the AUTHORING-facing twin of buildRegistryManifest: every registered
// (type, subType) this port accepts, with the cross-port carve-outs MARKED rather
// than dropped. `meta types` reads this; the five-port byte gate reads the manifest.
export { buildVocabularyCatalog } from "./vocabulary-catalog.js";
export type { VocabularyCatalog, VocabularyType } from "./vocabulary-catalog.js";
export type { AttrClassification } from "./registry-manifest.js";
export { ExclusionReason } from "./registry-manifest-exclusions.js";

// FR-033 S3 — metamodel doc-gen: tiered, LLM-readable docs FOR THE METAMODEL
// (the type/subtype/attr vocabulary): each page's data, built from the registry
// manifest and the provider definitions, for the shared templates/metamodel/ set.
// Distinct from the `docs` generator (which documents a user's entities).
export {
  buildMetamodelDocsPages,
  coreMetamodelDocsPages,
  coreProviderDescriptions,
  ALL_PROVIDER_DEFINITIONS,
  METAMODEL_INDEX_PAGE_REF,
  METAMODEL_PROVIDERS_PAGE_REF,
  METAMODEL_TYPE_PAGE_REF,
} from "./metamodel-docs/index.js";
export type { MetamodelDocsPage } from "./metamodel-docs/index.js";
export type { RegistryManifest, ManifestType, ManifestAttr, ManifestChild, ManifestRef } from "./registry-manifest.js";
// ADR-0071 — the way back from a manifest: a provider for the vocabulary this build lacks.
export { providerFromManifest, MANIFEST_PROVIDER_ID } from "./manifest-provider.js";

// Registry coverage (SP-G Unit 5) — untested-vocabulary report (manifest vs
// fixture corpora). NODE-ONLY: registry-coverage.ts statically imports node:fs
// to scan the fixture corpora, so it must NOT be re-exported from this
// browser-facing barrel (it would drag node:fs into the root entry, breaking
// browser-safety.test.ts). Only this repository's tests read it, by path, so the
// published package leaves it out (`files` in package.json).
export { dbProvider } from "./persistence/db/db-provider.js";
export { docProvider } from "./core/documentation/doc-provider.js";
export { promptProvider } from "./template/prompt-provider.js";
export { uiProvider } from "./presentation/ui/ui-provider.js";
export { uiWebProvider } from "./presentation/ui-web/ui-web-provider.js";
export { FIELD_ATTR_XML_TEXT } from "./template/template-constants.js";

// Type provider model
export { composeRegistry } from "./provider.js";
export type { MetaDataTypeProvider } from "./provider.js";
// FR-033 — register vocabulary from a provider definition file (the spec/metamodel/
// format). The bundled packs use it; so may a provider outside core (ADR-0069 §5:
// the definition file format is part of the covered provider contract).
export { applyProviderDefinition } from "./provider-data.js";
export type { ProviderDefinition, TypeDef, ChildDef, ExtendDef, FactoryMap, ValidatorMap } from "./provider-data.js";
// The validation hook a provider's TypeDefinition may carry (`validate`).
export type {
  NodeValidator,
  ValidationContext,
  SymbolTable,
  LoaderCode,
  NameFacet,
  ReferenceFacet,
  ReferenceDescriptor,
  ReferenceMatch,
} from "./validation-types.js";
export { REF_UNRESOLVED_CODE, REF_WRONG_KIND_CODE, referenceTargetTypes } from "./validation-types.js";

// DataType classification
export {
  DATA_TYPES,
  DATA_TYPE_BOOLEAN, DATA_TYPE_INT, DATA_TYPE_LONG, DATA_TYPE_DOUBLE,
  DATA_TYPE_STRING, DATA_TYPE_DATE, DATA_TYPE_OBJECT,
} from "./data-type.js";
export type { DataType, DataTypeAware } from "./data-type.js";

// Metadata-driven object serializer
export { objectToJson, jsonToObject } from "./object-serializer.js";
export type { ObjectSerializeOptions } from "./object-serializer.js";

// Data converter — convert a value to a known DataType (no inference)
export { convertToDataType, toAttrValue } from "./data-converter.js";

// Parser — shared core builder + per-format front-ends
export { buildTree } from "./parser-core.js";
export type { ParseOptions, ParseResult } from "./parser-core.js";
export { parseJson } from "./parser-json.js";

// Serializer
export { serializeJson, canonicalSerialize, canonicalSerializeEffective, serializeSharedDocument, inferAttrSubType } from "./serializer-json.js";
export type { SerializeOptions } from "./serializer-json.js";

// Formatter (#304) — per-file canonical formatting, built on the serializer above.
export { formatMetadataFile } from "./fmt.js";
export type { FormatFileOptions, FormatFileResult } from "./fmt.js";

// Super resolution helper (most resolution moved into parser; this is the lookup utility)
export { resolveSuperRef } from "./super-resolve.js";

// FR-032 (ADR-0032) — canonical reference expansion + FQN object matching.
export {
  expandRef,
  isRelativeRef,
  refMatchesObject,
  resolveObjectRef,
  resolveRef,
  referrerPackageFor,
  lookupCanonical,
  refTarget,
  spellRef,
  splitChildTail,
  RefOverDropError,
  didYouMeanHint,
  didYouMeanSuperHint,
  REF_BEARING_ATTR_NAMES,
  isRefBearingAttr,
  effectivePackageOf,
  topLevelNodeOf,
} from "./naming-refs.js";
export { resolveReferences } from "./loader/resolve-references.js";
// The reference facet's lookup, for code that reads a loaded model (a pack's rule or generator).
export { lookupReference } from "./loader/symbol-table.js";

// Loader hierarchy
export { MetaDataLoader, declaredTopLevelKeys } from "./loader/meta-data-loader.js";
export type {
  LoadOptions, LoadResult, LoadingState, DirectoryFactoryOptions, DeclaredTopLevelKey,
} from "./loader/meta-data-loader.js";
export { InMemoryStringSource } from "./loader/meta-data-source.js";
export type { MetaDataSource, MetaDataFormat } from "./loader/meta-data-source.js";

// Module-level loader shortcuts — delegate to MetaDataLoader.from* static
// factories. The shortcuts honor the ergonomic per-port pattern (TS and
// Python expose both class statics AND module-level functions); Java/C# stay
// class-only. Browser safety is preserved: the underlying sources are
// loaded via dynamic import inside MetaDataLoader.from*.
export {
  loadDirectory,
  loadUris,
  loadString,
} from "./loader/shortcuts.js";

// Errors
export { ParseError, MetaModelError, ERROR_CODES, WARNING_CODES } from "./errors.js";
export type { ErrorCode, WarningCode } from "./errors.js";

// FR5a — loader error envelope + source-on-node (ADR-0009).
// Re-exported from the package root so consumers that catch + repackage
// ParseErrors (or narrow on `err.source.format === "json"`) can import the
// envelope types alongside the runtime discriminator.
export type {
  ErrorSource,
  LoaderError,
  LoaderWarning,
  NodeContext,
  Contributor,
} from "./source.js";
export { codeSource } from "./source.js";

// FR-023 §4.3 — scope-pattern grammar (moved from sdk; sdk re-exports these
// for compatibility, and codegen-ts's publisher generator depends on this
// package directly rather than on sdk).
export { compileScope, matchesScope } from "./scope.js";
export type { Scope, CompiledScope } from "./scope.js";

// Attribute-schema validation pass (Phase A3)
export { validateAttrSchema } from "./attr-schema-validate.js";
export type { AttrSchemaValidationResult } from "./attr-schema-validate.js";

// rc.21 part B (I2): the widened-extender warning, which `meta gen` prints (the load's own
// warning channel is not printed by the CLI).
export { validateExtenderSubtypeScope } from "./loader/validation-passes.js";

// Guide URLs pinned to the running release's tag (prerelease → main).
export {
  DOCS_REPO_URL, DOCS_DEFAULT_REF, docsRefForVersion, docsBlobUrl, pinDocsRefs,
} from "./docs-ref.js";

// Naming — hoisted from runtime-ts in v0.2.3 so multiple consumers (runtime-ts, migrate-ts, codegen-ts)
// share identical name resolution. See spec §4.1.
export {
  toSnakeCase, toKebabCase, toPascalColumn, pluralize, pluralizeTableNameLegacy,
  applyColumnNamingStrategy, DEFAULT_COLUMN_NAMING_STRATEGY, COLUMN_NAMING_STRATEGIES,
  BUILTIN_COLUMN_NAMING_STRATEGIES, BUILTIN_TABLE_NAMING_RULES,
  registerColumnNamingStrategy, registerTableNamingRule, columnNamingStrategy, tableNamingRule,
  registeredColumnNamingStrategies, registeredTableNamingRules,
  isRegisteredColumnNamingStrategy, isRegisteredTableNamingRule, unknownNamingStrategyMessage,
  resetNamingStrategiesForTesting,
  registerPluralizer, registeredPluralizers, isRegisteredPluralizer, pluralizer,
  BUILTIN_PLURALIZER_NAMES, DEFAULT_PLURALIZER, collectionNameOf, declaredCollectionName,
  collectionSegment, collectionSegmentOf, snakeCollectionName,
  TABLE_NAMING_RULES, DEFAULT_PHYSICAL_NAMING, physicalNamingOf, applyTableNamingRule,
  PHYSICAL_NAMING_MIGRATION_GUIDE, PHYSICAL_NAMING_MIGRATION_GUIDE_PATH, physicalNamingRemovedMessage,
  resolveTableName, resolveColumnName, resolveFlattenedColumnPrefix, resolveFlattenedColumnName,
  resolveTableSchema, resolveIndexName,
  primaryRdbSource, sourceAddressKey,
  buildNameMap,
  stripPackage, packageOfResolutionKey,
} from "./naming.js";
export { sharedTableBase, sharedTableDifferences } from "./persistence/source/shared-table.js";
export { tableLookupIndexesOf, type TableLookupIndex } from "./persistence/db/table-lookup-indexes.js";
export type {
  EntityNameMap, ColumnNamingStrategy, PhysicalNaming, TableNamingRule, NamingFunction,
  BuiltinColumnNamingStrategy, BuiltinTableNamingRule, NamingKind,
} from "./naming.js";
export { resolveEnumMaxLength, enumDefaultsOf, DEFAULT_ENUM_DEFAULTS, ENUMS_KEY_MAX_LENGTH } from "./enum-length.js";
export type { EnumDefaults } from "./enum-length.js";
export {
  apiPaginationOf, API_KEY_PAGINATION, PAGINATION_KEY_DEFAULT_LIMIT, PAGINATION_KEY_MAX_LIMIT,
  DEFAULT_PAGE_LIMIT, DEFAULT_MAX_PAGE_LIMIT, INIT_DEFAULT_LIMIT, INIT_MAX_LIMIT,
  apiUnknownFieldsOf, API_KEY_UNKNOWN_FIELDS, UNKNOWN_FIELDS_REJECT, UNKNOWN_FIELDS_DROP,
  UNKNOWN_FIELDS_MODES, DEFAULT_UNKNOWN_FIELDS, ERROR_UNKNOWN_FIELDS,
  apiGuardOf, API_KEY_GUARD, API_GUARD_REQUIRED, API_GUARD_OPEN,
  API_GUARD_MODES, DEFAULT_API_GUARD,
  apiRowCheckOf, API_KEY_ROW_CHECK, API_ROW_CHECK_ON, API_ROW_CHECK_OFF,
  API_ROW_CHECK_MODES, DEFAULT_API_ROW_CHECK,
} from "./api-pagination.js";
export type { ApiGuardMode, ApiPagination, ApiRowCheckMode, UnknownFieldsMode } from "./api-pagination.js";

// Tenant scoping (ADR-0072): the `tenancy` block of .metaobjects/config.json and the one
// classification every generator that emits data access reads.
export {
  CONFIG_KEY_TENANCY, TENANCY_KEY_TENANT, TENANCY_KEY_SHARED, TENANCY_KEY_OWNED_BY, TENANCY_KEY_SHARED_DEFAULTS,
  TENANT_CLASS_TENANT, TENANT_CLASS_OWNED, TENANT_CLASS_SHARED, TENANT_CLASS_SHARED_DEFAULTS, TENANT_CLASSES,
  TenancyError, tenancyOf, tenantEntityOf, classifyTenancy, reportTenantOwner, tenantOwnerFieldOf,
} from "./tenancy.js";
export type { TenancySettings, TenantClass, TenantClassification, TenantScopedClass } from "./tenancy.js";

// Append-only objects (ADR-0074): `@appendOnly: true` on an `object.entity`.
export { isAppendOnly } from "./append-only.js";

// Wire format (ADR-0019 Amendment 2): the `wire` block of .metaobjects/config.json.
export {
  WIRE_DECIMALS, WIRE_NULL_MEMBERS, WIRE_DURATIONS, WIRE_KEY_DECIMALS, WIRE_KEY_NULL_MEMBERS, WIRE_KEY_DURATIONS,
  WIRE_DECIMALS_NATIVE, WIRE_DECIMALS_STRING,
  WIRE_NULL_MEMBERS_NATIVE, WIRE_NULL_MEMBERS_EMIT, WIRE_NULL_MEMBERS_OMIT,
  WIRE_DURATIONS_NATIVE, WIRE_DURATIONS_ISO,
  DEFAULT_WIRE_FORMAT, wireFormatOf,
} from "./wire.js";
export type { WireFormat, WireDecimals, WireNullMembers, WireDurations } from "./wire.js";

// ADR-0066: the `rules` and `verify` blocks of .metaobjects/config.json.
export {
  RULES_PERMISSION_NAMES, RULES_LIFECYCLE_CREATE, RULES_LIFECYCLE_COMMANDS, VERIFY_LIFECYCLE_UNREACHABLE,
  VERIFY_REQUIREMENTS_MISSING, VERIFY_REQUIREMENTS_VERIFIED, VERIFY_REQUIREMENTS_LEVELS,
  DEFAULT_RULES_SETTINGS, rulesSettingsOf, rulesSettingsOfModel,
} from "./rules-settings.js";
export type {
  RulesSettings, RulesConfigBlocks, RulesPermissionNames, RulesLifecycleCreate, RulesLifecycleCommands,
  VerifyLifecycleUnreachable, VerifyRequirementsMissing, VerifyRequirementsVerified,
  VerifyRequirementsLevels,
} from "./rules-settings.js";

// Retired vocabulary: the map the loader reads to explain a retirement, and the raw-document
// rewriter `meta upgrade` drives from the SAME entries — so the error message and the fix
// cannot drift apart.
export {
  RETIRED_VOCABULARY,
  retiredAttr,
  retiredAttrValue,
  retiredSubType,
  retirementHint,
  retirementSuggestions,
} from "./retired-vocabulary.js";
export type { RetirementNote, RetiredEntry, VocabularyRewrite } from "./retired-vocabulary.js";
// Its sibling: pairs of LIVE attributes that may not sit on one node. Same two consumers,
// same reason — a retirement removes a name, a contradiction refuses a combination.
export {
  ATTR_CONTRADICTIONS,
  contradictionsFor,
  contradictionScopeMatches,
  contradictionHint,
} from "./attr-contradictions.js";
export type { AttrContradiction } from "./attr-contradictions.js";
export { databaseDefaultClashes, jsonDeclaredNodes, rewriteDocument } from "./vocabulary-rewrite.js";
export { valueObjectParts } from "./credential-rewrite.js";
export type { DeclaredNode, RewriteNotice } from "./credential-rewrite.js";
export type { RewriteResult, RewriteChange, RewriteRefusal, RewriteOpts } from "./vocabulary-rewrite.js";

// Screens vocabulary (ADR-0075): view groups (`group.views`), validators under `view.*`,
// places (`place.page`), `@opens`, and the screen map accessor.
export { TYPE_GROUP, TYPE_PLACE } from "./shared/base-types.js";
export {
  SCREENS_PROVIDER_ID,
  GROUP_SUBTYPE_VIEWS,
  GROUP_ATTR_VIEWS,
  PLACE_SUBTYPE_PAGE,
  PLACE_ATTR_OPENS,
  ACTION_ATTR_CONFIRM,
  GROUP_NAME_LIST,
  GROUP_NAME_VIEW,
  GROUP_NAME_CREATE,
  GROUP_NAME_UPDATE,
  GROUP_NAME_CHOICE,
  STANDARD_GROUP_NAMES,
  ENTITY_SCREEN_GROUP_NAMES,
  PROJECTION_SCREEN_GROUP_NAMES,
  BUILT_IN_GROUP_ACTIONS,
  type BuiltInGroupAction,
} from "./presentation/screens/screens-constants.js";
export { MetaGroup } from "./presentation/screens/meta-group.js";
export { MetaPlace } from "./presentation/screens/meta-place.js";
export {
  groupViews,
  groupSettableFields,
  type GroupViewEntry,
  type GroupViewEntryKind,
  type GroupViewActionKind,
} from "./presentation/screens/group-views.js";
export { validateGroups } from "./presentation/screens/validate-groups.js";
export {
  isDrawnObject,
  resolveGroupPlaceEntry,
  validatePlaces,
  screenMap,
  hotlinkPlaceTarget,
  actionPlaceTarget,
  derivedPlaceName,
  groupPlaceName,
  type PlaceTarget,
  type ScreenPlaceKind,
  type ScreenArrowKind,
  type ScreenPlace,
  type ScreenArrow,
  type ScreenMap,
} from "./presentation/screens/places.js";
export {
  WARN_GROUP_REPLACES_BASE,
  WARN_GROUP_EMPTY,
  WARN_PLACE_UNREACHABLE,
  WARN_PLACE_NO_COMPONENT,
  GROUPS_RULE_ID,
  groupsFindings,
  groupsRule,
} from "./presentation/screens/screens-rules.js";
export { screensProvider } from "./presentation/screens/screens-provider.js";

// The rename record (ADR-0076): `@renamedFrom` on any node.
export { renamesProvider } from "./core/renames/renames-provider.js";
export {
  parseOldNames,
  formatOldName,
  renamedFromEntries,
  oldNamesOf,
  presentNamePath,
  presentFullName,
  nameKeys,
  formerNameHints,
} from "./core/renames/renamed-from.js";
export type { OldName, RenamedFromEntry } from "./core/renames/renamed-from.js";

// The docs view: the port-neutral facts every documentation page reads (docs/features/docs-view.md).
export * from "./docs-view/index.js";

// Generated-code timers setting (`timers` in `.metaobjects/config.json`).
export {
  CONFIG_KEY_TIMERS,
  TIMERS_KEY_GENERATE,
  DEFAULT_TIMERS_CONFIG,
  timersGenerateOf,
  type TimersConfig,
} from "./timers-config.js";
