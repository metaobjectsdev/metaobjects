// Systems vocabulary constants (ADR-0070) — subtypes and attribute keys for
// `organization.*`, `system.*`, `app.*`, `build.*`, `resource.*`, `role.*` and `grant.*`.
//
// The type-name constants live in shared/base-types.ts beside every other base type
// and are re-exported here so a consumer has one import site.

import {
  TYPE_APP,
  TYPE_BUILD,
  TYPE_GRANT,
  TYPE_ORGANIZATION,
  TYPE_RESOURCE,
  TYPE_ROLE,
  TYPE_SYSTEM,
} from "../../shared/base-types.js";

export { TYPE_APP, TYPE_BUILD, TYPE_GRANT, TYPE_ORGANIZATION, TYPE_RESOURCE, TYPE_ROLE, TYPE_SYSTEM };

// ---------------------------------------------------------------------------
// Subtypes
// ---------------------------------------------------------------------------

export const ORGANIZATION_SUBTYPE_COMPANY = "company";
export const ORGANIZATION_SUBTYPE_UNIT = "unit";
export const ORGANIZATION_SUBTYPES = [ORGANIZATION_SUBTYPE_COMPANY, ORGANIZATION_SUBTYPE_UNIT] as const;
export type OrganizationSubType = (typeof ORGANIZATION_SUBTYPES)[number];

/** The one kind of system (ADR-0070, call 1). */
export const SYSTEM_SUBTYPE_SOFTWARE = "software";
export const SYSTEM_SUBTYPES = [SYSTEM_SUBTYPE_SOFTWARE] as const;
export type SystemSubType = (typeof SYSTEM_SUBTYPES)[number];

export const APP_SUBTYPE_SERVICE = "service";
export const APP_SUBTYPE_CLIENT = "client";
export const APP_SUBTYPE_JOB = "job";
export const APP_SUBTYPES = [APP_SUBTYPE_SERVICE, APP_SUBTYPE_CLIENT, APP_SUBTYPE_JOB] as const;
export type AppSubType = (typeof APP_SUBTYPES)[number];

export const BUILD_SUBTYPE_IMAGE = "image";
export const BUILD_SUBTYPES = [BUILD_SUBTYPE_IMAGE] as const;
export type BuildSubType = (typeof BUILD_SUBTYPES)[number];

export const RESOURCE_SUBTYPE_RDB = "rdb";
export const RESOURCE_SUBTYPE_KEY_VALUE = "keyValue";
export const RESOURCE_SUBTYPE_OBJECT_STORE = "objectStore";
export const RESOURCE_SUBTYPE_DOCUMENT = "document";
export const RESOURCE_SUBTYPE_SEARCH = "search";
export const RESOURCE_SUBTYPE_QUEUE = "queue";
export const RESOURCE_SUBTYPE_STREAM = "stream";
export const RESOURCE_SUBTYPE_VOLUME = "volume";
export const RESOURCE_SUBTYPES = [
  RESOURCE_SUBTYPE_RDB,
  RESOURCE_SUBTYPE_KEY_VALUE,
  RESOURCE_SUBTYPE_OBJECT_STORE,
  RESOURCE_SUBTYPE_DOCUMENT,
  RESOURCE_SUBTYPE_SEARCH,
  RESOURCE_SUBTYPE_QUEUE,
  RESOURCE_SUBTYPE_STREAM,
  RESOURCE_SUBTYPE_VOLUME,
] as const;
export type ResourceSubType = (typeof RESOURCE_SUBTYPES)[number];

export const ROLE_SUBTYPE_SERVICE = "service";
export const ROLE_SUBTYPE_USER = "user";
export const ROLE_SUBTYPE_GROUP = "group";
export const ROLE_SUBTYPE_TOKEN = "token";
export const ROLE_SUBTYPES = [ROLE_SUBTYPE_SERVICE, ROLE_SUBTYPE_USER, ROLE_SUBTYPE_GROUP, ROLE_SUBTYPE_TOKEN] as const;
export type RoleSubType = (typeof ROLE_SUBTYPES)[number];

/** A grant's kind is the kind of thing it is on (ADR-0070, call 7): one per resource kind
 *  that has access levels, and `api` for another system's API. */
export const GRANT_SUBTYPE_RDB = "rdb";
export const GRANT_SUBTYPE_KEY_VALUE = "keyValue";
export const GRANT_SUBTYPE_OBJECT_STORE = "objectStore";
export const GRANT_SUBTYPE_VOLUME = "volume";
export const GRANT_SUBTYPE_DOCUMENT = "document";
export const GRANT_SUBTYPE_SEARCH = "search";
export const GRANT_SUBTYPE_QUEUE = "queue";
export const GRANT_SUBTYPE_STREAM = "stream";
export const GRANT_SUBTYPE_API = "api";
export const GRANT_SUBTYPES = [
  GRANT_SUBTYPE_RDB,
  GRANT_SUBTYPE_KEY_VALUE,
  GRANT_SUBTYPE_OBJECT_STORE,
  GRANT_SUBTYPE_VOLUME,
  GRANT_SUBTYPE_DOCUMENT,
  GRANT_SUBTYPE_SEARCH,
  GRANT_SUBTYPE_QUEUE,
  GRANT_SUBTYPE_STREAM,
  GRANT_SUBTYPE_API,
] as const;
export type GrantSubType = (typeof GRANT_SUBTYPES)[number];

// ---------------------------------------------------------------------------
// Attributes
// ---------------------------------------------------------------------------

/** `system @owner` — an organization, by name. */
export const SYSTEM_ATTR_OWNER = "owner";
/** `app @runsAs` — a `role.service`, by name. */
export const APP_ATTR_RUNS_AS = "runsAs";
/** `app @provides` — the APIs the app provides (hosts), by name. */
export const APP_ATTR_PROVIDES = "provides";
/** `app.service @public`. */
export const APP_ATTR_PUBLIC = "public";
/** `app.client @shell`. */
export const APP_ATTR_SHELL = "shell";
/** `app.job @schedule` — a five-field cron expression in the zone of `@timeZone` (UTC when absent). */
export const APP_ATTR_SCHEDULE = "schedule";
/** `app.job @timeZone` — the IANA time zone `@schedule` is read in; absent means UTC. */
export const APP_ATTR_TIME_ZONE = "timeZone";
/** `app.job @onMessages` — `resource.queue` nodes of the job's own system whose messages start it. */
export const APP_ATTR_ON_MESSAGES = "onMessages";
/** `app.job @onEvents` — `operation.event` nodes of any system whose arrival starts it. */
export const APP_ATTR_ON_EVENTS = "onEvents";
/** `app.job @onFiles` — `resource.objectStore` nodes of the job's own system whose new files start it. */
export const APP_ATTR_ON_FILES = "onFiles";
/** `app.job @extracts` — the entity or projection the job reads its rows from, by name. */
export const APP_ATTR_EXTRACTS = "extracts";
/** `build.image @repository`. */
export const BUILD_ATTR_REPOSITORY = "repository";
/** `resource @residency` — `free` (default) or `confined`. */
export const RESOURCE_ATTR_RESIDENCY = "residency";
export const RESIDENCY_FREE = "free";
export const RESIDENCY_CONFINED = "confined";
export const RESIDENCY_VALUES = [RESIDENCY_FREE, RESIDENCY_CONFINED] as const;
export type Residency = (typeof RESIDENCY_VALUES)[number];
/** `resource.rdb @schemas`. */
export const RESOURCE_ATTR_SCHEMAS = "schemas";
/** `resource.keyValue @volatile`. */
export const RESOURCE_ATTR_VOLATILE = "volatile";
/** `resource.objectStore @publicRead`. */
export const RESOURCE_ATTR_PUBLIC_READ = "publicRead";
/** `resource.queue @ordered`. */
export const RESOURCE_ATTR_ORDERED = "ordered";
/** `resource.queue @deadLetter`. */
export const RESOURCE_ATTR_DEAD_LETTER = "deadLetter";
/** `resource.stream|queue|objectStore @carries` — the APIs that travel on the resource, by name
 *  (an eventing API on a stream or queue, a batch API on an object store). */
export const RESOURCE_ATTR_CARRIES = "carries";
/** `role @memberOf` — `role.group` nodes, by name. */
export const ROLE_ATTR_MEMBER_OF = "memberOf";
/** `role @credential` — a `credential` node of the role's own system, by name. Never a value. */
export const ROLE_ATTR_CREDENTIAL = "credential";
/** `role.token @heldBy` — an organization or system, by name. */
export const ROLE_ATTR_HELD_BY = "heldBy";
/** `role.service @holds` — `role.token` nodes of other systems this role presents, by name. */
export const ROLE_ATTR_HOLDS = "holds";
/** `grant @resource` (every grant but `grant.api`) — a resource of the role's own system, by name. */
export const GRANT_ATTR_RESOURCE = "resource";
/** `grant @access` — the access level; each grant kind has its own closed list. */
export const GRANT_ATTR_ACCESS = "access";
/** The `@access` of a grant that creates and changes a schema's tables (the role migrations run as). */
export const GRANT_ACCESS_OWNER = "owner";
/** The `grant.rdb @access` of a role that reads and writes rows. */
export const GRANT_ACCESS_READ_WRITE = "readWrite";
/** The `grant.rdb @access` of a role that reads rows (also `grant.objectStore` read access). */
export const GRANT_ACCESS_READ = "read";
/** The `grant.objectStore @access` of a role that also deletes objects and changes store settings. */
export const GRANT_ACCESS_MANAGE = "manage";
/** The `grant.queue` / `grant.stream @access` of a role that receives messages. */
export const GRANT_ACCESS_CONSUME = "consume";
/** The `grant.queue` / `grant.stream @access` of a role that sends messages. */
export const GRANT_ACCESS_PUBLISH = "publish";
/** `grant.rdb @schema` — the one schema the grant covers. */
export const GRANT_ATTR_SCHEMA = "schema";
/** `grant.rdb @maintain` — PostgreSQL's MAINTAIN privilege (refresh materialized views). */
export const GRANT_ATTR_MAINTAIN = "maintain";
/** `grant.keyValue @keyPrefix`. */
export const GRANT_ATTR_KEY_PREFIX = "keyPrefix";
/** `grant.objectStore @prefix`. */
export const GRANT_ATTR_PREFIX = "prefix";
/** `grant.document @collection`. */
export const GRANT_ATTR_COLLECTION = "collection";
/** `grant.search @index`. */
export const GRANT_ATTR_INDEX = "index";
/** `grant.api @api` — an API, by name. */
export const GRANT_ATTR_API = "api";
/** `grant.api @operations` — operations of the API in `@api` the role may call (the facet's `within`); absent means all. */
export const GRANT_ATTR_OPERATIONS = "operations";
/** `grant.api @credential` — a `credential` node of the role's own system, by name. Never a value. */
export const GRANT_ATTR_CREDENTIAL = "credential";

/** `credential.secret` — one shared secret (an API key, a password, a client secret). The names
 *  `keyPair` and `certificate` are reserved, not registered. */
export const CREDENTIAL_SUBTYPE_SECRET = "secret";
export const CREDENTIAL_SUBTYPES = [CREDENTIAL_SUBTYPE_SECRET] as const;
export type CredentialSubType = (typeof CREDENTIAL_SUBTYPES)[number];
/** `credential @issuerSystem` — the system that issued it; with `@issuerOrganization` absent too, the system's owner. */
export const CREDENTIAL_ATTR_ISSUER_SYSTEM = "issuerSystem";
/** `credential @issuerOrganization` — the organization that issued it; at most one of the two issuers is set. */
export const CREDENTIAL_ATTR_ISSUER_ORGANIZATION = "issuerOrganization";
/** `credential @maxAge` — an ISO 8601 duration: the longest the credential may live. */
export const CREDENTIAL_ATTR_MAX_AGE = "maxAge";
