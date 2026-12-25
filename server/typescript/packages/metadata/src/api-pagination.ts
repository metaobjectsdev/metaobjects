// The page size of a generated list route: `api.pagination` in .metaobjects/config.json,
// carried on the loaded root beside the naming rules and read through `apiPaginationOf`.
// A project without the block still pages: a list with no `limit` answers DEFAULT_PAGE_LIMIT rows,
// and an explicit `limit` above DEFAULT_MAX_PAGE_LIMIT is refused with 400 `limit_too_large`,
// the same defaults in every port.

import type { MetaData } from "./shared/meta-data.js";

/** The `api` block in `.metaobjects/config.json`. */
export const API_KEY_PAGINATION = "pagination";
/** The keys of `api.pagination`. */
export const PAGINATION_KEY_DEFAULT_LIMIT = "defaultLimit";
export const PAGINATION_KEY_MAX_LIMIT = "maxLimit";

/**
 * The rows a list with no `limit` answers when the project sets no `api.pagination`: the same 50
 * in every port.
 */
export const DEFAULT_PAGE_LIMIT = 50;

/**
 * The largest `limit` a list accepts when the project sets no `api.pagination`: the same 1000
 * in every port. A larger `limit` is refused with `400 { "error": "limit_too_large", "maxLimit": 1000 }`.
 */
export const DEFAULT_MAX_PAGE_LIMIT = 1000;

/** What `meta init` writes for a new project. */
export const INIT_DEFAULT_LIMIT = DEFAULT_PAGE_LIMIT;
export const INIT_MAX_LIMIT = DEFAULT_MAX_PAGE_LIMIT;

/**
 * `api.pagination`: a list route with no `limit` returns `defaultLimit` rows, and an explicit
 * `limit` above `maxLimit` is refused with `400 { "error": "limit_too_large", "maxLimit": N }`.
 */
export interface ApiPagination {
  readonly defaultLimit: number;
  readonly maxLimit: number;
}

/** The page-size setting of the tree `node` belongs to: what its root carries, else none. */
export function apiPaginationOf(node: MetaData): ApiPagination | undefined {
  return (node.root() as { apiPagination?: ApiPagination | undefined }).apiPagination;
}

// ── api.unknownFields ────────────────────────────────────────────────────────────────────────
// What a generated create, PUT or PATCH route does with a body key the entity does not declare.

/** The key of `api.unknownFields` in `.metaobjects/config.json`. */
export const API_KEY_UNKNOWN_FIELDS = "unknownFields";
/** Refuse the request: `400 { "error": "unknown_fields", "fields": [...] }`. The default. */
export const UNKNOWN_FIELDS_REJECT = "reject";
/** Drop the undeclared keys silently and write the rest (the behaviour before 1.3). */
export const UNKNOWN_FIELDS_DROP = "drop";
export const UNKNOWN_FIELDS_MODES = [UNKNOWN_FIELDS_REJECT, UNKNOWN_FIELDS_DROP] as const;
export type UnknownFieldsMode = (typeof UNKNOWN_FIELDS_MODES)[number];
/** A project that sets nothing refuses undeclared keys. */
export const DEFAULT_UNKNOWN_FIELDS: UnknownFieldsMode = UNKNOWN_FIELDS_REJECT;
/** The `error` of the 400 a refused body answers with. */
export const ERROR_UNKNOWN_FIELDS = "unknown_fields";

/**
 * The unknown-field rule of the tree `node` belongs to: what its root carries, else the
 * default (`reject`). A key is unknown when no field of the entity declares it (for a
 * single-table hierarchy, no field of the base or any subtype). A declared key the client may
 * not set (the generated key, a `readOnly` or derived field, a frozen field on update) is not
 * unknown: it is dropped under either rule, so a client that echoes back a row it read keeps
 * working.
 */
export function apiUnknownFieldsOf(node: MetaData): UnknownFieldsMode {
  return (node.root() as { apiUnknownFields?: UnknownFieldsMode | undefined }).apiUnknownFields ?? DEFAULT_UNKNOWN_FIELDS;
}

// ── api.guard ────────────────────────────────────────────────────────────────────────────────
// Whether derived CRUD routes require a policy and actor resolver (ADR-0066 Amendment 1).

/** The key of `api.guard` in `.metaobjects/config.json`. */
export const API_KEY_GUARD = "guard";
/** Every derived CRUD verb asks the policy for `<package>.<Entity>.<verb>` and requires a policy + actor resolver. */
export const API_GUARD_REQUIRED = "required";
/** Derived CRUD routes mount unguarded (silent; explicit reviewed choice). */
export const API_GUARD_OPEN = "open";
export const API_GUARD_MODES = [API_GUARD_REQUIRED, API_GUARD_OPEN] as const;
export type ApiGuardMode = (typeof API_GUARD_MODES)[number];
/** Absent keeps `open` behaviour on upgrade (with `WARN_ROUTES_UNGUARDED` from `verify`); `init` writes `required`. */
export const DEFAULT_API_GUARD: ApiGuardMode = API_GUARD_OPEN;

/**
 * The route-guard setting of the tree `node` belongs to: what its root carries, else the
 * absent default (`open`). Pass `loadedRoot ?? entity` for synthetic nodes (such as a report read
 * model) whose `parent` is undefined.
 */
export function apiGuardOf(node: MetaData): ApiGuardMode {
  return (node.root() as { apiGuard?: ApiGuardMode | undefined }).apiGuard ?? DEFAULT_API_GUARD;
}

// ── api.rowCheck ─────────────────────────────────────────────────────────────────────────────
// Whether the policy is asked again with the loaded row (ADR-0073).

/** The key of `api.rowCheck` in `.metaobjects/config.json`. */
export const API_KEY_ROW_CHECK = "rowCheck";
/** An operation on one record asks the policy with no row, reads the row, then asks again with it. */
export const API_ROW_CHECK_ON = "on";
/** The policy is asked as before; no generated output changes. */
export const API_ROW_CHECK_OFF = "off";
export const API_ROW_CHECK_MODES = [API_ROW_CHECK_ON, API_ROW_CHECK_OFF] as const;
export type ApiRowCheckMode = (typeof API_ROW_CHECK_MODES)[number];
/** A project that sets nothing keeps the policy without a row. */
export const DEFAULT_API_ROW_CHECK: ApiRowCheckMode = API_ROW_CHECK_OFF;

/**
 * Whether the tree `node` belongs to asks the policy again with the loaded row: what its root
 * carries, else the default (`off`). The setting means nothing without `api.guard: "required"`,
 * and the config reader refuses it there.
 */
export function apiRowCheckOf(node: MetaData): ApiRowCheckMode {
  return (node.root() as { apiRowCheck?: ApiRowCheckMode | undefined }).apiRowCheck ?? DEFAULT_API_ROW_CHECK;
}
