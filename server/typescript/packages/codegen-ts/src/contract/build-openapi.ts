// FR-022 — the OpenAPI 3.1 document of the generated REST surface: the contract in
// docs/features/api-contract.md, which every port's routes answer, narrowed to the verbs a project
// mounts. `components.schemas` is the canonical JSON Schema (an OpenAPI 3.1 schema IS JSON Schema
// 2020-12), so the two artifacts cannot disagree.
//
// It states the list parameters of the REST contract: one per filterable field and operator,
// `?search` when the row has text fields it matches, and the `filter[or]` / `filter[and]`
// combinators (ADR-0068). It does not state the `405` refusals on a read-only surface, which are
// not operations a caller can use (the api docs omit them for the same reason): a read-only
// resource says so in the description of its operations instead.
//
// It also states what the 1.3 routes do beyond the happy path: the project's page size
// (`api.pagination`), the refusal of an undeclared body key (`api.unknownFields`) and the list of
// validation issues.
//
// The declared operations of an `api.operational` (ADR-0066) are in it too, at the method and path
// the service routes mount them on: the input, the output, the codes each answers (its `@errors`
// among them) and, when a `grant.api` gives a role the API, the bearer token the caller presents.

import { flatSurfaceFields } from "../flattened.js";
import { compareCodeUnits } from "../code-unit-order.js";
import {
  API_GUARD_REQUIRED,
  type ApiPagination,
  DEFAULT_MAX_PAGE_LIMIT,
  DEFAULT_PAGE_LIMIT,
  apiGuardOf,
  apiPaginationOf,
  apiUnknownFieldsOf,
  crudPermission,
  tenancyOf,
  type TenantScopedClass,
  type MetaData,
  type MetaField,
  type MetaObject,
  type MetaRoot,
  opsForField,
  UNKNOWN_FIELDS_REJECT,
} from "@metaobjectsdev/metadata";
import { DOC_ATTR_DESCRIPTION, FIELD_SUBTYPE_ENUM, FIELD_SUBTYPE_TIMESTAMP, FILTER_OP_IN, FILTER_OP_IS_NULL, FILTER_OP_LIKE } from "@metaobjectsdev/metadata/constants";
import { hasByIdQuery, hasCompositeKey, hasItemRoute, itemRouteField, servedPath, servesReadApi } from "../api-surface.js";
import { toPascalCase } from "../naming.js";
import { refusedVerb } from "../append-only.js";
import { isSharedObject, readsBuiltIns, tenantScopedClassOf } from "../service-tenancy.js";
import { grantedApis, operationDeclarations, operationNeedsTenant, serviceModelOf, serviceOperationKey, type ServiceOperation } from "../service-walk.js";
import { isProjection } from "../projection/projection-detector.js";
import type { RelationMap } from "../relation-resolver.js";
import { CRUD_VERBS, type CrudVerb, type ExposeOption, intersectExpose, resolveExpose, TPH_POLYMORPHIC_VERBS } from "../routes-expose.js";
import { isReport } from "../source-detect.js";
import { credentialFieldNames, isFilterableField, sortableFields } from "../templates/filter-shared.js";
import {
  filterAllowlistRules,
  isSearchField,
  type FilterAllowlistRule,
} from "../templates/filter-allowlist.js";
import { tphPlan } from "../templates/tph-discriminator.js";
import { isTphSubtype } from "../tph.js";
import { ContractEmitError, ERR_CONTRACT_NAME_COLLISION } from "./contract-errors.js";
import { type ContractShape, enumSchema, type JsonSchema, scalarSchema, timestampInputSchema } from "./field-schema.js";
import { collectContractEntries, type ContractTarget, objectSchema } from "./object-schema.js";

export const OPENAPI_VERSION = "3.1.0";

/** The error envelope's component. A collision with a real object is refused like any other. */
const ERROR_COMPONENT = "ApiError";

const SHAPE_SUFFIX: Record<ContractShape, string> = { read: "", create: "Create", update: "Update" };

export interface OpenApiDocumentOptions {
  /** `info.title`. */
  readonly title?: string;
  /** `info.version`: the version of YOUR API, not of MetaObjects. */
  readonly version?: string;
  /** `info.description`. */
  readonly description?: string;
  /** `servers`, as OpenAPI spells it. A deployment fact: metadata does not hold it. */
  readonly servers?: readonly Record<string, unknown>[];
  /** `components.securitySchemes`, as OpenAPI spells it. Authentication is the application's. */
  readonly securitySchemes?: Record<string, unknown>;
  /** The top-level `security` requirement, as OpenAPI spells it. */
  readonly security?: readonly Record<string, readonly string[]>[];
}

export interface OpenApiBuildInput extends OpenApiDocumentOptions {
  readonly root: MetaRoot;
  /** The objects the document covers. */
  readonly objects: readonly MetaObject[];
  readonly apiPrefix: string;
  readonly relationMap: RelationMap;
  /** The verbs the routes generators mount. Undefined mounts every verb. */
  readonly expose?: ExposeOption;
  /** Whether an object has routes at all, when a routes generator's `filter` narrows them. */
  readonly mounted?: (obj: MetaObject) => boolean;
  /** Whether `report-export` is wired, which adds `?format=` to a served report. */
  readonly reportExport: boolean;
  /** Which lists `report-export` covers. Absent, it covers reports only. */
  readonly exportsList?: (obj: MetaObject) => boolean;
}

function byName(a: MetaObject, b: MetaObject): number {
  return compareCodeUnits(a.name, b.name);
}

function componentName(obj: MetaObject, shape: ContractShape): string {
  return `${obj.name}${SHAPE_SUFFIX[shape]}`;
}

function componentRef(name: string): string {
  return `#/components/schemas/${name}`;
}

function shapeRef(obj: MetaObject, shape: ContractShape): JsonSchema {
  return { $ref: componentRef(componentName(obj, shape)) };
}

/**
 * What the paths point at, gathered as they are built. A path can name a shape nothing else in the
 * document reaches, such as the target of a traversal when the generator's `filter` leaves it out.
 */
interface PathRefs {
  readonly shapes: ContractTarget[];
  /** The objects a list route answers, for their list components. */
  readonly listed: Set<MetaObject>;
  /** Components a path builds itself (`<Operation>Request`: an input less the key its path carries), by name. */
  readonly built: Map<string, { readonly holder: string; readonly schema: JsonSchema }>;
}

function pathRef(refs: PathRefs, obj: MetaObject, shape: ContractShape): JsonSchema {
  refs.shapes.push({ obj, shape });
  return shapeRef(obj, shape);
}

function jsonContent(schema: JsonSchema): JsonSchema {
  return { "application/json": { schema } };
}

function errorResponse(description: string): JsonSchema {
  return { description, content: jsonContent({ $ref: componentRef(ERROR_COMPONENT) }) };
}

const READ_ONLY_NOTE = 'Read-only: a write to this resource answers 405 {"error": "method_not_allowed"}.';

const BAD_REQUEST = errorResponse("The request was refused.");
const VALIDATION_REFUSED = errorResponse(
  'The request was refused. A body that fails validation answers error "validation" with an issue for every problem, not the first.',
);
const UNKNOWN_FIELDS_REFUSED = errorResponse(
  'The request was refused. A body key the model does not declare answers error "unknown_fields" with the keys in fields, and nothing is written. Any other problem answers error "validation" with an issue for every problem.',
);
const NOT_FOUND = errorResponse("No such row.");
const INVALID_ID = errorResponse('The id is not one the key column can hold: error "invalid_id".');
const CONFLICT = errorResponse("A constraint refused the write.");
const UNAUTHENTICATED = errorResponse('No actor was supplied: error "unauthenticated".');

function forbiddenResponse(permission: string): JsonSchema {
  return errorResponse(`The policy refused the permission ${permission}: error "forbidden".`);
}

/** Who a route answers: `scoped` when its rows belong to a tenant (ADR-0072), so it needs an actor that has one. */
interface RouteAccess {
  readonly guarded: boolean;
  readonly scoped: boolean;
}

function guardResponses({ guarded, scoped }: RouteAccess, permission: string, builtIns = false): Record<string, JsonSchema> {
  if (!scoped) return guarded ? { "401": UNAUTHENTICATED, "403": forbiddenResponse(permission) } : {};
  const why = [
    ...(guarded ? [`the policy refused the permission ${permission}`] : []),
    "the actor has no tenant",
    ...(builtIns ? ["the row is a built-in one, which no tenant writes"] : []),
  ].join(", or ");
  return { "401": UNAUTHENTICATED, "403": errorResponse(`${why.charAt(0).toUpperCase()}${why.slice(1)}: error "forbidden".`) };
}

function guardSecurity(defaultSecurity: boolean): Record<string, unknown> {
  return defaultSecurity ? { security: [{ [BEARER_SCHEME]: [] }] } : {};
}

/** The value of one filter operator, in the query string. */
function filterValueSchema(field: MetaField, op: string): JsonSchema {
  if (op === FILTER_OP_IS_NULL) return { type: "boolean" };
  if (op === FILTER_OP_IN) return { type: "string", description: "Comma-separated values." };
  if (op === FILTER_OP_LIKE) return { type: "string" };
  if (field.subType === FIELD_SUBTYPE_TIMESTAMP) return timestampInputSchema(field);
  if (field.subType === FIELD_SUBTYPE_ENUM) return enumSchema(field);
  return scalarSchema(field.subType);
}

type FilterableEntry = readonly [field: MetaField, rule: FilterAllowlistRule];

/** The fields and operators on the server's filter allowlist, in declaration order. */
function filterableFields(obj: MetaObject, excludeField: string | undefined, root: MetaRoot): FilterableEntry[] {
  const byName = new Map(flatSurfaceFields(obj).map((f) => [f.effectiveJsonName, f]));
  const out: FilterableEntry[] = [];
  for (const [name, rule] of filterAllowlistRules(obj, excludeField, { loadedRoot: root })) {
    const field = byName.get(name);
    if (field !== undefined) out.push([field, rule]);
  }
  return out;
}

/**
 * The cap on `or` / `and` nesting every port serves (the list-query contract, ADR-0068): the
 * sixth level answers 400 `filter.nesting_too_deep`.
 */
const FILTER_MAX_NESTING = 5;

/**
 * `?search`, when the allowlist has a field it matches (with none, the server ignores the
 * parameter, so the document does not offer it), and the boolean combinators, when there is a
 * filter at all. A combinator nests, which a query parameter's schema cannot spell, so each is one
 * `deepObject` parameter whose description gives the grammar.
 */
function listQueryParameters(filterable: readonly FilterableEntry[]): JsonSchema[] {
  if (!filterable.some(([, rule]) => rule.ops.length > 0)) return [];
  const searched = filterable
    .filter(([field]) => isFilterableField(field) && isSearchField(field))
    .map(([field]) => field.effectiveJsonName);
  const search: JsonSchema[] = searched.length === 0 ? [] : [{
    name: "search",
    in: "query",
    description: `A case-insensitive substring match across ${searched.join(", ")}, ORed together. Empty, it is no search.`,
    schema: { type: "string" },
  }];
  const combinator = (op: "or" | "and", joined: string): JsonSchema => ({
    name: `filter[${op}]`,
    in: "query",
    style: "deepObject",
    explode: true,
    description:
      `Branches ${joined} together: filter[${op}][N][<field>][<op>]=<value>, each branch a filter of its own that may nest ` +
      `filter[or] and filter[and]. Branches are taken in index order. ${FILTER_MAX_NESTING} levels are served; ` +
      `the next answers 400 filter.nesting_too_deep.`,
    schema: { type: "object", additionalProperties: { type: "object" } },
  });
  return [...search, combinator("or", "ORed"), combinator("and", "ANDed")];
}

/** One parameter per filterable field and operator, so removing either is a visible change. */
function filterParameters(filterable: readonly FilterableEntry[]): JsonSchema[] {
  const params: JsonSchema[] = [];
  for (const [field, rule] of filterable) {
    const ops = rule.ops;
    if (ops.length === 0) continue;
    params.push({ name: `filter[${field.effectiveJsonName}]`, in: "query", description: "Sugar for the eq operator.", schema: filterValueSchema(field, ops[0] ?? "") });
    for (const op of ops) {
      params.push({ name: `filter[${field.effectiveJsonName}][${op}]`, in: "query", schema: filterValueSchema(field, op) });
    }
  }
  return params;
}

function sortParameter(obj: MetaObject, excludeField: string | undefined, root: MetaRoot): JsonSchema[] {
  const fields = sortableFields(obj, root).filter((f) => f.name !== excludeField);
  if (fields.length === 0) return [];
  const allowed = fields.map((f) => f.effectiveJsonName).join(", ");
  return [{
    name: "sort",
    in: "query",
    description: `Comma-separated sort keys (<field> or <field>:asc|desc), up to 3 keys, no repeated field. Allowed fields: ${allowed}.`,
    schema: { type: "string" },
  }];
}

/**
 * The page parameters. A project that sets `api.pagination` serves `defaultLimit` rows when `limit`
 * is absent and refuses a `limit` above `maxLimit`; one that sets none serves `DEFAULT_PAGE_LIMIT`
 * (50) and refuses a `limit` above `DEFAULT_MAX_PAGE_LIMIT` (1000). The document always writes both
 * `default` and `maximum` on a list's `limit` parameter. A report keeps its own row cap (a
 * generator option the model does not hold), so it states neither.
 */
function pageParameters(minLimit: number, page: ApiPagination | undefined, report: boolean, keyed: boolean): JsonSchema[] {
  const defaultLimit = page?.defaultLimit ?? DEFAULT_PAGE_LIMIT;
  const maxLimit = page?.maxLimit ?? DEFAULT_MAX_PAGE_LIMIT;
  const limit: JsonSchema = {
    type: "integer",
    minimum: minLimit,
    ...(!report && { maximum: maxLimit }),
    ...(!report && { default: defaultLimit }),
  };
  const description = report
    ? undefined
    : `Rows per page. Absent, the server answers ${defaultLimit}; above ${maxLimit} it answers 400 limit_too_large.`;
  return [
    {
      name: "limit",
      in: "query",
      ...(description !== undefined && { description }),
      schema: limit,
    },
    { name: "offset", in: "query", schema: { type: "integer", minimum: 0 } },
    { name: "withCount", in: "query", description: "Answer { rows, total } instead of the array; may combine with withMore and withNext.", schema: { type: "integer", enum: [1] } },
    { name: "withMore", in: "query", description: "Answer { rows, more } instead of the array; may combine with withCount and withNext.", schema: { type: "integer", enum: [1] } },
    ...(keyed ? [
      { name: "withNext", in: "query", description: "Answer { rows, next } with an opaque marker for the next page (null on the last page).", schema: { type: "integer", enum: [1] } },
      { name: "after", in: "query", description: "Opaque marker from a previous response's next; cannot combine with offset or a different sort.", schema: { type: "string" } },
    ] : []),
  ];
}

function listComponent(row: MetaObject): string {
  return `${row.name}List`;
}

function pageComponent(row: MetaObject): string {
  return `${row.name}Page`;
}

/**
 * A list answers an array, or `{ rows, total }` under `withCount=1`. Each is a named component
 * because a diff tool pairs a `oneOf` by name: inline, adding a field to the row reads as two
 * subschemas replaced, and oasdiff reports a compatible change as a breaking one.
 */
function listSchema(row: MetaObject): JsonSchema {
  return { oneOf: [{ $ref: componentRef(listComponent(row)) }, { $ref: componentRef(pageComponent(row)) }] };
}

function listComponents(row: MetaObject): Record<string, JsonSchema> {
  const rows = { type: "array", items: shapeRef(row, "read") };
  return {
    [listComponent(row)]: { title: listComponent(row), ...rows },
    [pageComponent(row)]: {
      title: pageComponent(row),
      type: "object",
      required: ["rows"],
      minProperties: 2,
      additionalProperties: false,
      properties: {
        rows,
        total: { type: "integer" },
        more: { type: "boolean" },
        next: { type: ["string", "null"] },
      },
    },
  };
}

function idParameter(obj: MetaObject): JsonSchema {
  const name = itemRouteField(obj);
  const field = obj.fields().find((f) => f.name === name);
  return { name: "id", in: "path", required: true, schema: field === undefined ? { type: "string" } : scalarSchema(field.subType) };
}

/** The operations of one resource: its collection path and, when it has rows by key, its item path. */
interface ResourceOps {
  /** Writes are not served here (a projection or a report), and the operations say so. */
  readonly readOnly?: boolean;
  /** The object whose rows the routes answer, and whose name the operations carry. */
  readonly row: MetaObject;
  readonly path: string;
  readonly verbs: ReadonlySet<CrudVerb>;
  /** Filtering and sorting on this field is refused: a per-subtype mount pins the discriminator. */
  readonly excludeField?: string;
  readonly report: boolean;
  readonly reportExport: boolean;
  readonly item: boolean;
  /** The list pages by the row's key (`withNext`/`after`), whether or not the key has an item path. */
  readonly pagedByKey: boolean;
  readonly refs: PathRefs;
  /** The loaded model: a credential column is read across the single-table hierarchy it sits in. */
  readonly root: MetaRoot;
  /** True under `api.guard: required` (ADR-0066 Amendment 1). */
  readonly guarded: boolean;
  /** True when an actor is needed and the caller supplied no top-level `security` override: write bearer per operation. */
  readonly defaultSecurity: boolean;
  /** The row's tenant class under `tenancy` (ADR-0072). */
  readonly tenant?: TenantScopedClass | undefined;
}

function accessOf(r: ResourceOps): RouteAccess {
  return { guarded: r.guarded, scoped: r.tenant !== undefined };
}

/** The refusals of a write to one row, which may be a built-in one. */
function writeRowResponses(r: ResourceOps, verb: "update" | "delete"): Record<string, JsonSchema> {
  return guardResponses(accessOf(r), crudPermission(r.row, verb), r.tenant !== undefined && readsBuiltIns(r.tenant));
}

/** Whether `?format=` on `obj`'s list answers a file. */
function exported(input: OpenApiBuildInput, obj: MetaObject): boolean {
  return input.reportExport && (input.exportsList?.(obj) ?? isReport(obj));
}

function listOperation(r: ResourceOps): JsonSchema {
  const { row } = r;
  const filterable = filterableFields(row, r.excludeField, r.root);
  const exportFormats = !r.reportExport ? undefined : r.report ? ["csv", "json", "xml"] : ["csv", "json"];
  const parameters = [
    ...filterParameters(filterable),
    ...listQueryParameters(filterable),
    ...sortParameter(row, r.excludeField, r.root),
    ...pageParameters(r.report ? 1 : 0, r.report ? undefined : apiPaginationOf(r.root), r.report, r.pagedByKey),
    ...(exportFormats !== undefined ? [{ name: "format", in: "query", schema: { type: "string", enum: exportFormats } }] : []),
  ];
  r.refs.listed.add(row);
  r.refs.shapes.push({ obj: row, shape: "read" });
  const content = jsonContent(listSchema(row));
  const exports = !r.reportExport
    ? {}
    : r.report
      ? { "text/csv": { schema: { type: "string" } }, "application/xml": { schema: { type: "string" } } }
      : { "text/csv": { schema: { type: "string" } } };
  return {
    operationId: `list${row.name}`,
    tags: [row.name],
    ...(r.readOnly === true && { description: READ_ONLY_NOTE }),
    ...guardSecurity(r.defaultSecurity),
    parameters,
    responses: {
      "200": { description: "The rows.", content: { ...content, ...exports } },
      "400": BAD_REQUEST,
      ...guardResponses(accessOf(r), crudPermission(row, "list")),
    },
  };
}

function writeBody(r: ResourceOps, shape: ContractShape): JsonSchema {
  const rejects = apiUnknownFieldsOf(r.root) === UNKNOWN_FIELDS_REJECT;
  const description = rejects
    ? "A top-level key the model does not declare is refused with 400 unknown_fields. A declared key the client may not set, such as the generated key, is dropped."
    : "A top-level key the model does not declare is dropped, and the rest of the body is written.";
  return { required: true, description, content: jsonContent(pathRef(r.refs, r.row, shape)) };
}

const INVALID_ID_NOTE = ' An id the key column cannot hold answers error "invalid_id".';

function writeRefused(r: ResourceOps, byId = false): JsonSchema {
  const refused = apiUnknownFieldsOf(r.root) === UNKNOWN_FIELDS_REJECT ? UNKNOWN_FIELDS_REFUSED : VALIDATION_REFUSED;
  return byId ? { ...refused, description: `${String(refused["description"])}${INVALID_ID_NOTE}` } : refused;
}

function updateOperation(r: ResourceOps, operationId: string): JsonSchema {
  return {
    operationId,
    tags: [r.row.name],
    ...guardSecurity(r.defaultSecurity),
    requestBody: writeBody(r, "update"),
    responses: {
      "200": { description: "The row.", content: jsonContent(pathRef(r.refs, r.row, "read")) },
      "400": writeRefused(r, true),
      ...writeRowResponses(r, "update"),
      "404": NOT_FOUND,
      "409": CONFLICT,
    },
  };
}

function itemOperations(r: ResourceOps): JsonSchema {
  const { row, verbs } = r;
  const tags = [row.name];
  return {
    ...(verbs.has("get") && {
      get: {
        operationId: `get${row.name}`,
        tags,
        ...(r.readOnly === true && { description: READ_ONLY_NOTE }),
        ...guardSecurity(r.defaultSecurity),
        responses: {
          "200": { description: "The row.", content: jsonContent(pathRef(r.refs, row, "read")) },
          "400": INVALID_ID,
          ...guardResponses(accessOf(r), crudPermission(row, "get")),
          "404": NOT_FOUND,
        },
      },
    }),
    ...(verbs.has("update") && {
      patch: updateOperation(r, `update${row.name}`),
      // The contract's PUT is an alias of PATCH: a partial update, not a replacement.
      put: updateOperation(r, `put${row.name}`),
    }),
    ...(verbs.has("delete") && {
      delete: {
        operationId: `delete${row.name}`,
        tags,
        ...guardSecurity(r.defaultSecurity),
        responses: {
          "204": { description: "Deleted." },
          "400": INVALID_ID,
          ...writeRowResponses(r, "delete"),
          "404": NOT_FOUND,
          "409": CONFLICT,
        },
      },
    }),
  };
}

function collectionOperations(r: ResourceOps): JsonSchema {
  const { row, verbs } = r;
  return {
    ...(verbs.has("list") && { get: listOperation(r) }),
    ...(verbs.has("create") && {
      post: {
        operationId: `create${row.name}`,
        tags: [row.name],
        ...guardSecurity(r.defaultSecurity),
        requestBody: writeBody(r, "create"),
        responses: {
          "201": { description: "The new row.", content: jsonContent(pathRef(r.refs, row, "read")) },
          "400": writeRefused(r),
          ...guardResponses(accessOf(r), crudPermission(row, "create")),
          "409": CONFLICT,
        },
      },
    }),
  };
}

function resourcePaths(r: ResourceOps): Record<string, JsonSchema> {
  const paths: Record<string, JsonSchema> = {};
  const collection = collectionOperations(r);
  if (Object.keys(collection).length > 0) paths[r.path] = collection;
  const item = r.item ? itemOperations(r) : {};
  if (Object.keys(item).length > 0) paths[`${r.path}/{id}`] = { parameters: [idParameter(r.row)], ...item };
  return paths;
}

/** `GET <source>/{id}/<relation>`: the M:N traversal, an array of the target's rows. */
function m2mPaths(
  source: MetaObject,
  path: string,
  relationMap: RelationMap,
  refs: PathRefs,
  root: MetaRoot,
  guarded: boolean,
  defaultSecurity: boolean,
): Record<string, JsonSchema> {
  const paths: Record<string, JsonSchema> = {};
  if (hasCompositeKey(source)) return paths;
  const maxLimit = apiPaginationOf(root)?.maxLimit ?? DEFAULT_MAX_PAGE_LIMIT;
  const pageParams: JsonSchema[] = [
    {
      name: "limit",
      in: "query",
      description: `Rows per page. Absent, answers the whole related set up to ${maxLimit} rows and refuses above it with 400 limit_too_large; above ${maxLimit} it answers 400 limit_too_large.`,
      schema: { type: "integer", minimum: 0, maximum: maxLimit },
    },
    { name: "offset", in: "query", schema: { type: "integer", minimum: 0 } },
  ];
  for (const entry of relationMap.get(source.name) ?? []) {
    if (entry.junctionEntity === undefined || entry.junction === undefined) continue;
    const scoped = [source, entry.junction, entry.target].some((o) => tenantScopedClassOf(o, root) !== undefined);
    paths[`${path}/{id}/${entry.name}`] = {
      parameters: [idParameter(source)],
      get: {
        operationId: `list${source.name}${entry.name.charAt(0).toUpperCase()}${entry.name.slice(1)}`,
        tags: [source.name],
        ...guardSecurity(defaultSecurity && (guarded || scoped)),
        parameters: pageParams,
        responses: {
          "200": { description: "The related rows.", content: jsonContent({ type: "array", items: pathRef(refs, entry.target, "read") }) },
          "400": errorResponse("Invalid id or page bound, or more related rows than maxLimit allows."),
          ...guardResponses({ guarded, scoped }, crudPermission(entry.target, "list")),
        },
      },
    };
  }
  return paths;
}

function verbsOf(fixed: readonly CrudVerb[], obj: MetaObject, expose: ExposeOption | undefined): ReadonlySet<CrudVerb> {
  return new Set<CrudVerb>(intersectExpose([...fixed], resolveExpose(obj, expose)));
}

function pathsOf(obj: MetaObject, input: OpenApiBuildInput, refs: PathRefs, guarded: boolean, defaultSecurity: boolean): Record<string, JsonSchema> {
  const { root, apiPrefix, expose, relationMap } = input;
  const path = servedPath(obj, apiPrefix);
  const report = isReport(obj);
  // The verbs a project setting takes away answer 405, which the document leaves out like a read-only surface's.
  const verbs = (fixed: readonly CrudVerb[], row: MetaObject): ReadonlySet<CrudVerb> =>
    new Set([...verbsOf(fixed, obj, expose)].filter((v) => !refusedVerb(row, root, v)));
  const access = (row: MetaObject) => {
    const tenant = tenantScopedClassOf(row, root);
    return { tenant, guarded, defaultSecurity: defaultSecurity && (guarded || tenant !== undefined) };
  };
  const shared = isSharedObject(obj, root);
  if (isProjection(obj)) {
    return resourcePaths({
      row: obj, path, report, reportExport: exported(input, obj), item: hasItemRoute(obj), pagedByKey: hasByIdQuery(obj), refs, root: input.root,
      readOnly: true, verbs: new Set<CrudVerb>(["list", "get"]), ...access(obj),
    });
  }
  const plan = tphPlan(obj, root);
  const item = !hasCompositeKey(obj);
  const paths: Record<string, JsonSchema> = {
    ...resourcePaths({ row: obj, path, report: false, reportExport: exported(input, obj), item, pagedByKey: true, refs, root: input.root, readOnly: shared, verbs: verbs(plan === null ? CRUD_VERBS : TPH_POLYMORPHIC_VERBS, obj), ...access(obj) }),
    ...m2mPaths(obj, path, relationMap, refs, root, guarded, defaultSecurity),
  };
  if (plan === null) return paths;
  for (const { entity, routeSegment } of plan.subtypes) {
    const subPath = `${path}/${routeSegment}`;
    Object.assign(paths, resourcePaths({
      row: entity, path: subPath, report: false, reportExport: exported(input, entity), item, pagedByKey: true, refs, root: input.root,
      readOnly: shared, verbs: verbs(CRUD_VERBS, entity), excludeField: plan.discriminatorField, ...access(entity),
    }), m2mPaths(entity, subPath, relationMap, refs, root, guarded, defaultSecurity));
  }
  return paths;
}

// ---------------------------------------------------------------------------
// Declared operations (ADR-0066): an api.operational's commands and queries
// ---------------------------------------------------------------------------

/** The security scheme a granted API's operations name: the caller's credential as a bearer token. */
export const BEARER_SCHEME = "bearer";

/** The list query a `@many` query's body is handed (the REST contract's grammar); the body decides what it honours. */
const MANY_QUERY_PARAMETERS: readonly JsonSchema[] = [
  {
    name: "filter",
    in: "query",
    style: "deepObject",
    explode: true,
    description: "filter[<field>][<op>]=<value>, as the list routes take it. The operation's body decides which fields it honours.",
    schema: { type: "object", additionalProperties: true },
  },
  { name: "sort", in: "query", description: "<field> or <field>:asc|desc.", schema: { type: "string" } },
  { name: "limit", in: "query", schema: { type: "integer", minimum: 0 } },
  { name: "offset", in: "query", schema: { type: "integer", minimum: 0 } },
];

/** One declared operation as the document states it: the service walk's record, its node and its API. */
interface DeclaredOperation {
  readonly op: ServiceOperation;
  readonly node: MetaData;
  readonly api: MetaData;
  /** A `grant.api` gives a role this operation's API (or another API declaring it), so a caller presents a bearer token. */
  readonly bearer: boolean;
}

/**
 * The declared operations the service routes mount, for the objects the document covers: each one
 * whose target is among them, or that has none. Taken from the service walk, so the method, the
 * path and the key are the routes' own.
 */
function declaredOperations(input: OpenApiBuildInput, granted: ReadonlyMap<MetaData, unknown>): DeclaredOperation[] {
  const covered = new Set<MetaObject>(input.objects);
  const nodes = operationDeclarations(input.root);
  const declared: DeclaredOperation[] = [];
  for (const pkg of serviceModelOf(input.root, { matches: (o) => covered.has(o) })) {
    for (const op of pkg.operations) {
      // One operation declared identically by two APIs is one route: the first declaration names it.
      const all = nodes.get(serviceOperationKey(pkg.package, op.name)) ?? [];
      const node = all[0];
      if (node === undefined || node.parent === undefined) continue;
      declared.push({ op, node, api: node.parent, bearer: all.some((n) => n.parent !== undefined && granted.has(n.parent)) });
    }
  }
  return declared;
}

/** The route's path in OpenAPI's form, under the API prefix: `/api/purchase-requests/{id}/decision`. */
function operationPath(op: ServiceOperation, apiPrefix: string): string {
  return `${apiPrefix}${op.path.replace(/:([A-Za-z_][A-Za-z0-9_]*)/g, "{$1}")}`;
}

function keyParameters(op: ServiceOperation, path: string): JsonSchema[] {
  const target = op.target?.obj;
  return [...path.matchAll(/\{([^}]+)\}/g)].map(([, name]) => {
    const field = target?.fields().find((f) => f.name === name);
    return { name, in: "path", required: true, schema: field === undefined ? { type: "string" } : scalarSchema(field.subType) };
  });
}

/** Whether a property's schema is an object, which a query string can only carry as a deep object. */
function isObjectSchema(schema: JsonSchema): boolean {
  return schema["$ref"] !== undefined || schema["type"] === "object";
}

/** The input's create shape, less the key the path carries. */
function inputSchema(d: DeclaredOperation, root: MetaRoot, refs: PathRefs): JsonSchema {
  const input = d.op.input!;
  const refFor = (target: MetaObject, shape: ContractShape): string => {
    refs.shapes.push({ obj: target, shape });
    return componentRef(componentName(target, shape));
  };
  const schema = objectSchema(input, "create", { root, refFor, openApiDiscriminator: true });
  const key = d.op.inputKeyField;
  if (key === undefined) return schema;
  const wireKey = input.findField(key)?.effectiveJsonName ?? key;
  const properties = { ...(schema["properties"] as Record<string, JsonSchema> | undefined) };
  delete properties[wireKey];
  const required = ((schema["required"] as string[] | undefined) ?? []).filter((n) => n !== wireKey);
  const { required: _dropped, ...rest } = schema;
  return { ...rest, properties, ...(required.length > 0 && { required }) };
}

/** The input as query parameters, for a GET or DELETE: the routes read it from the query string. */
function inputParameters(schema: JsonSchema): JsonSchema[] {
  const properties = (schema["properties"] as Record<string, JsonSchema> | undefined) ?? {};
  const required = new Set((schema["required"] as string[] | undefined) ?? []);
  return Object.entries(properties).map(([name, property]) => ({
    name,
    in: "query",
    ...(required.has(name) && { required: true }),
    ...(isObjectSchema(property) && { style: "deepObject", explode: true }),
    schema: property,
  }));
}

/** The input as the request body: the value object's create shape, or that shape less the key the path carries. */
function inputBody(d: DeclaredOperation, schema: JsonSchema, refs: PathRefs): JsonSchema {
  const input = d.op.input!;
  let ref: JsonSchema;
  if (d.op.inputKeyField === undefined) {
    ref = pathRef(refs, input, "create");
  } else {
    const name = `${toPascalCase(d.op.name)}Request`;
    refs.built.set(name, { holder: `the input of operation '${d.op.name}'`, schema: { title: name, ...schema } });
    ref = { $ref: componentRef(name) };
  }
  const required = ((schema["required"] as string[] | undefined) ?? []).length > 0;
  const keyNote = d.op.inputKeyField === undefined ? "" : ` Its ${d.op.inputKeyField} is the key in the path.`;
  return {
    ...(required && { required: true }),
    description: `A top-level key the input does not declare is refused with 400 unknown_fields.${keyNote}`,
    content: jsonContent(ref),
  };
}

function successResponse(d: DeclaredOperation, refs: PathRefs): [string, JsonSchema] {
  const { op } = d;
  if (op.output === undefined) {
    return op.kind === "command" ? ["204", { description: "Done." }] : ["200", { description: "What the operation's body answers.", content: jsonContent({}) }];
  }
  const ref = pathRef(refs, op.output, "read");
  const answer = op.kind === "command" && op.output === op.target?.obj ? "The row, as the command left it." : "What the operation answers.";
  return ["200", { description: answer, content: jsonContent(op.many ? { type: "array", items: ref } : ref) }];
}

/** 409: a refusal, after which nothing is written. Each code the model declares is an example. */
function refusalResponse(op: ServiceOperation): JsonSchema {
  const shell = op.transitions.length > 0 ? ["invalid_transition", "transition_condition_failed"] : [];
  const codes = [...shell, ...op.errors];
  const named = codes.length === 0 ? "" : ` The codes the model declares: ${codes.join(", ")}.`;
  return {
    description:
      `Refused, and nothing is written. Error "constraint_violation" when the database refuses a write, ` +
      `or the code a hook refuses with.${named}`,
    content: {
      "application/json": {
        schema: { $ref: componentRef(ERROR_COMPONENT) },
        ...(codes.length > 0 && { examples: Object.fromEntries(codes.map((code) => [code, { value: { error: code } }])) }),
      },
    },
  };
}

function badRequestResponse(op: ServiceOperation): JsonSchema {
  const why = [
    ...(op.keyed || op.inputKeyListField !== undefined ? ['an id the key column cannot hold answers error "invalid_id"'] : []),
    ...(op.input !== undefined ? ['an input key the input does not declare answers error "unknown_fields", and an input that fails validation error "validation" with an issue for every problem'] : []),
    ...(op.kind === "query" && op.many ? ["a list query the body refuses answers the list routes' codes"] : []),
  ];
  return errorResponse(`The request was refused: ${why.join("; ")}.`);
}

function operationObject(d: DeclaredOperation, path: string, input: OpenApiBuildInput, refs: PathRefs, defaultSecurity: boolean): JsonSchema {
  const { op, node, api } = d;
  const fromQuery = op.method === "GET" || op.method === "DELETE";
  const schema = op.input === undefined ? undefined : inputSchema(d, input.root, refs);
  const parameters = [...keyParameters(op, path), ...(schema !== undefined && fromQuery ? inputParameters(schema) : [])];
  if (op.kind === "query" && op.many) {
    const taken = new Set(parameters.map((p) => p["name"]));
    parameters.push(...MANY_QUERY_PARAMETERS.filter((p) => !taken.has(p["name"])));
  }
  const description = node.attr(DOC_ATTR_DESCRIPTION);
  const [status, success] = successResponse(d, refs);
  const responses: Record<string, JsonSchema> = { [status]: success };
  if (op.keyed || op.input !== undefined || (op.kind === "query" && op.many)) responses["400"] = badRequestResponse(op);
  const scoped = operationNeedsTenant(op);
  // The shell loads the row the path names, or every one the input's key list does.
  const loads = op.keyed || op.inputKeyListField !== undefined;
  if (op.permission !== undefined || scoped) {
    const builtIns = op.kind === "command" && op.target?.tenant !== undefined && readsBuiltIns(op.target.tenant);
    Object.assign(responses, guardResponses({ guarded: op.permission !== undefined, scoped }, op.permission ?? "", loads && builtIns));
  }
  if (loads) responses["404"] = NOT_FOUND;
  if (op.kind === "command") responses["409"] = refusalResponse(op);
  const needsBearer = d.bearer || (defaultSecurity && (op.permission !== undefined || scoped));
  return {
    operationId: op.name,
    tags: [api.name],
    ...(typeof description === "string" && { description }),
    ...(needsBearer && { security: [{ [BEARER_SCHEME]: [] }] }),
    ...(parameters.length > 0 && { parameters }),
    ...(schema !== undefined && !fromQuery && { requestBody: inputBody(d, schema, refs) }),
    responses,
  };
}

/** Add each declared operation to `paths`; a method and path the document already holds is refused. */
function addOperationPaths(
  paths: Record<string, JsonSchema>,
  declared: readonly DeclaredOperation[],
  input: OpenApiBuildInput,
  refs: PathRefs,
  defaultSecurity: boolean,
): void {
  for (const d of declared) {
    const path = operationPath(d.op, input.apiPrefix);
    const method = d.op.method.toLowerCase();
    const item = paths[path] ?? {};
    if (item[method] !== undefined) {
      throw new ContractEmitError(
        ERR_CONTRACT_NAME_COLLISION,
        `the route ${d.op.method} ${path} is both operation '${d.op.name}' and '${String((item[method] as JsonSchema).operationId)}'. Bind one to another path with binding.rest.`,
      );
    }
    item[method] = operationObject(d, path, input, refs, defaultSecurity);
    paths[path] = item;
  }
}

/** The bearer scheme, when an operation names it (via `grant.api` or default `api.guard: required`). */
function bearerScheme(
  granted: ReadonlyMap<MetaData, ReadonlySet<string>>,
  declared: readonly DeclaredOperation[],
  paths: Record<string, JsonSchema>,
): Record<string, JsonSchema> {
  const apis = new Set(declared.filter((d) => d.bearer).map((d) => d.api));
  if (apis.size > 0) {
    const credentials = [...new Set([...granted.entries()].filter(([api]) => apis.has(api)).flatMap(([, c]) => [...c]))].sort(compareCodeUnits);
    const keys = credentials.length === 0 ? "" : ` The credentials the model declares for it: ${credentials.join(", ")}.`;
    return {
      [BEARER_SCHEME]: {
        type: "http",
        scheme: "bearer",
        description: `The calling role's credential for the API (grant.api), sent as Authorization: Bearer <key>.${keys}`,
      },
    };
  }
  const usesBearer = Object.values(paths).some((item) =>
    Object.values(item).some((op) => {
      const sec = (op as { security?: unknown }).security;
      return Array.isArray(sec) && sec.some((req) => typeof req === "object" && req !== null && BEARER_SCHEME in req);
    }),
  );
  if (!usesBearer) return {};
  return {
    [BEARER_SCHEME]: {
      type: "http",
      scheme: "bearer",
      description: "Caller authentication, sent as Authorization: Bearer <token>. Override with openApiFile({ securitySchemes, security }).",
    },
  };
}

/** An `operationId` is unique in a document, and a client generator names a method after it. */
function refuseDuplicateOperationIds(paths: Record<string, JsonSchema>): void {
  const seen = new Map<string, string>();
  for (const [path, item] of Object.entries(paths)) {
    for (const [method, operation] of Object.entries(item)) {
      const id = (operation as JsonSchema).operationId;
      if (typeof id !== "string") continue;
      const here = `${method.toUpperCase()} ${path}`;
      const other = seen.get(id);
      if (other !== undefined) {
        throw new ContractEmitError(
          ERR_CONTRACT_NAME_COLLISION,
          `the OpenAPI operationId '${id}' is both ${other} and ${here}. Rename one, or leave one out with the generator's filter option.`,
        );
      }
      seen.set(id, here);
    }
  }
}

function collectSchemas(input: OpenApiBuildInput, refs: PathRefs): Record<string, JsonSchema> {
  const taken = new Map<string, string>([[ERROR_COMPONENT, "the error envelope"]]);
  const schemas: Record<string, JsonSchema> = {};
  function claim(name: string, holder: string): void {
    const other = taken.get(name);
    if (other !== undefined) {
      throw new ContractEmitError(
        ERR_CONTRACT_NAME_COLLISION,
        `the OpenAPI component '${name}' is both ${other} and ${holder}. Rename one, or leave one out with the generator's filter option.`,
      );
    }
    taken.set(name, holder);
  }
  const entries = collectContractEntries(
    input.objects,
    input.root,
    (_from, target, shape) => componentRef(componentName(target, shape)),
    { openApiDiscriminator: true, referenced: refs.shapes },
  );
  for (const { obj, shape, schema } of entries) {
    const name = componentName(obj, shape);
    claim(name, `'${obj.resolutionKey()}' (${shape} shape)`);
    schemas[name] = { title: name, ...schema };
  }
  for (const row of refs.listed) {
    for (const [name, schema] of Object.entries(listComponents(row))) {
      claim(name, `the list response of '${row.resolutionKey()}'`);
      schemas[name] = schema;
    }
  }
  for (const [name, { holder, schema }] of refs.built) {
    claim(name, holder);
    schemas[name] = schema;
  }
  schemas[ERROR_COMPONENT] = {
    title: ERROR_COMPONENT,
    description: "The error envelope. `error` is the stable code; `message` is free prose.",
    type: "object",
    required: ["error"],
    properties: {
      error: { type: "string" },
      message: { type: "string" },
      field: { type: "string", description: "The rejected filter or sort field, on the four codes that name one." },
      fields: { type: "array", items: { type: "string" }, description: "The undeclared body keys, sorted, on unknown_fields." },
      issues: {
        type: "array",
        description: "Every problem with the body, on validation.",
        items: {
          type: "object",
          required: ["code", "path", "message"],
          properties: {
            code: { type: "string", description: "A Zod issue name. A client that does not know one treats it as custom." },
            path: { type: "array", items: { oneOf: [{ type: "string" }, { type: "integer" }] }, description: "The location of the field in the body." },
            message: { type: "string" },
          },
        },
      },
      maxLimit: { type: "integer", description: "The largest page the server serves, on limit_too_large." },
    },
  };
  return Object.fromEntries(Object.entries(schemas).sort(([a], [b]) => compareCodeUnits(a, b)));
}

/** The whole document, in the key order it is written. */
export function buildOpenApiDocument(input: OpenApiBuildInput): JsonSchema {
  const objects = [...input.objects].sort(byName);
  const guarded = apiGuardOf(input.root) === API_GUARD_REQUIRED;
  const defaultSecurity = (guarded || tenancyOf(input.root) !== undefined) && input.security === undefined;
  const served = objects.filter((o) => servesReadApi(o) && !isTphSubtype(o) && (input.mounted?.(o) ?? true));
  const paths: Record<string, JsonSchema> = {};
  const refs: PathRefs = { shapes: [], listed: new Set(), built: new Map() };
  for (const obj of served) Object.assign(paths, pathsOf(obj, input, refs, guarded, defaultSecurity));
  const granted = grantedApis(input.root);
  const declared = declaredOperations(input, granted);
  addOperationPaths(paths, declared, input, refs, defaultSecurity);
  refuseDuplicateOperationIds(paths);
  // A scheme of the project's own under the same name wins: authentication is the application's.
  const securitySchemes = { ...bearerScheme(granted, declared, paths), ...input.securitySchemes };
  return {
    openapi: OPENAPI_VERSION,
    info: {
      title: input.title ?? "API",
      version: input.version ?? "0.0.0",
      ...(input.description !== undefined && { description: input.description }),
    },
    ...(input.servers !== undefined && { servers: input.servers }),
    ...(input.security !== undefined && { security: input.security }),
    paths,
    components: {
      schemas: collectSchemas({ ...input, objects }, refs),
      ...(Object.keys(securitySchemes).length > 0 && { securitySchemes }),
    },
  };
}

