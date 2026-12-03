// Systems vocabulary constants (ADR-0070) — subtypes and attribute keys for
// `organization.*`, `system.*`, `app.*`, `build.*`, `resource.*` and `role.*`.
//
// The type-name constants live in shared/base-types.ts beside every other base type
// and are re-exported here so a consumer has one import site.

import {
  TYPE_APP,
  TYPE_BUILD,
  TYPE_ORGANIZATION,
  TYPE_RESOURCE,
  TYPE_ROLE,
  TYPE_SYSTEM,
} from "../../shared/base-types.js";

export { TYPE_APP, TYPE_BUILD, TYPE_ORGANIZATION, TYPE_RESOURCE, TYPE_ROLE, TYPE_SYSTEM };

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

// ---------------------------------------------------------------------------
// Attributes
// ---------------------------------------------------------------------------

/** `system @owner` — an organization, by name. */
export const SYSTEM_ATTR_OWNER = "owner";
/** `app @runsAs` — a `role.service`, by name. */
export const APP_ATTR_RUNS_AS = "runsAs";
/** `app.service @public`. */
export const APP_ATTR_PUBLIC = "public";
/** `app.client @shell`. */
export const APP_ATTR_SHELL = "shell";
/** `app.job @schedule` — a five-field cron expression in UTC. */
export const APP_ATTR_SCHEDULE = "schedule";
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
/** `role @memberOf` — `role.group` nodes, by name. */
export const ROLE_ATTR_MEMBER_OF = "memberOf";
/** `role @credential` — the name of an adopted key, never a value. */
export const ROLE_ATTR_CREDENTIAL = "credential";
/** `role.token @heldBy` — an organization, by name. */
export const ROLE_ATTR_HELD_BY = "heldBy";
