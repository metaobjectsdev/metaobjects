// owner.ts — migrations run as the role granted `owner` on the database (round 2 design slice 6,
// part 2; ADR-0070).
//
// Which role that is comes from the model: the `grant.rdb @access: owner` on the `resource.rdb`
// the migrated objects' `source.rdb @resource` names. How to log in as it does not: the login is
// the role's derived name (`<system>_<role>`, the name the provisioning step creates), and its
// password comes from the address the run was given or from the environment variable its key
// derives to (`<SYSTEM>_<ROLE>_<RESOURCE>_PASSWORD`). Nothing secret is ever read from the model.
//
// A model that names no resource on its sources keeps today's behaviour exactly: no owner, and
// the run connects with the address and login it was given.

import type { Kysely } from "kysely";
import { sql } from "kysely";
import {
  GRANT_ACCESS_OWNER,
  GRANT_ATTR_ACCESS,
  GRANT_ATTR_RESOURCE,
  GRANT_ATTR_SCHEMA,
  GRANT_SUBTYPE_RDB,
  RESOURCE_SUBTYPE_RDB,
  ROLE_PASSWORD_OUTPUT,
  SOURCE_ATTR_RESOURCE,
  SOURCE_ATTR_SCHEMA,
  SOURCE_SUBTYPE_RDB,
  TYPE_GRANT,
  TYPE_OBJECT,
  TYPE_RESOURCE,
  TYPE_ROLE,
  TYPE_SOURCE,
  isOwnTopLevel,
  keyVariable,
  lookupReference,
  roleLoginName,
  roleSecretKey,
  type MetaData,
  type MetaRoot,
} from "@metaobjectsdev/metadata";

/** The run's login is not the role granted `owner` on the database it migrates. */
export const ERR_MIGRATE_NOT_OWNER = "ERR_MIGRATE_NOT_OWNER";
/** More than one role owns what the run migrates, so no one login can run it. */
export const ERR_MIGRATE_OWNER_AMBIGUOUS = "ERR_MIGRATE_OWNER_AMBIGUOUS";
/** The migrated objects are in more than one database, and one run connects to one. */
export const ERR_MIGRATE_RESOURCES_MIXED = "ERR_MIGRATE_RESOURCES_MIXED";
/** The address names no login, and the owner's password variable is not set. */
export const ERR_MIGRATE_OWNER_PASSWORD_UNSET = "ERR_MIGRATE_OWNER_PASSWORD_UNSET";

export type MigrationOwnerErrorCode =
  | typeof ERR_MIGRATE_NOT_OWNER
  | typeof ERR_MIGRATE_OWNER_AMBIGUOUS
  | typeof ERR_MIGRATE_RESOURCES_MIXED
  | typeof ERR_MIGRATE_OWNER_PASSWORD_UNSET;

/** A refusal to run a migration as anyone but the owner. `code` is one of the four above. */
export class MigrationOwnerError extends Error {
  override readonly name = "MigrationOwnerError";
  constructor(readonly code: MigrationOwnerErrorCode, message: string, readonly hint: string) {
    super(`${code}: ${message}`);
  }
}

export function isMigrationOwnerError(err: unknown): err is MigrationOwnerError {
  return err instanceof Error && err.name === "MigrationOwnerError" && "code" in err;
}

/** The role a run migrates as, and how it logs in. */
export interface MigrationOwner {
  /** The `resource.rdb` the migrated objects are in. */
  readonly resource: MetaData;
  /** The role granted `owner` on it. */
  readonly role: MetaData;
  /** The role's login: `<system>_<role>`. */
  readonly login: string;
  /** The environment variable its password is read from when the address names no login. */
  readonly passwordVariable: string;
}

export interface MigrationOwnerOptions {
  /**
   * Which objects this run migrates, by resolution key: `migrate.scope` and the dependency
   * partition. Absent, every object the repository declares itself (not a dependency's).
   */
  readonly governs?: (fqn: string) => boolean;
}

export function stringAttr(node: MetaData, attr: string): string | undefined {
  // ADR-0039: resolving, so an inherited value counts.
  const raw = node.attr(attr);
  return typeof raw === "string" && raw !== "" ? raw : undefined;
}

export function resolveRef(from: MetaData, attr: string, type: string): MetaData | undefined {
  const ref = stringAttr(from, attr);
  if (ref === undefined) return undefined;
  const found = lookupReference(from, attr, ref, { targetType: type });
  if (found.ambiguous !== undefined) return undefined;
  const node = found.path?.[found.path.length - 1];
  return node?.type === type ? node : undefined;
}

/** How a system member is named in a message: `pkg::System.child`. */
export function address(node: MetaData): string {
  return node.parent !== undefined && node.parent.parent !== undefined ? `${node.parent.resolutionKey()}.${node.name}` : node.resolutionKey();
}

/** A source with no `@schema` is in PostgreSQL's default schema. */
export const DEFAULT_SCHEMA = "public";

/**
 * Each `resource.rdb` the migrated objects' sources name, with the schemas those sources are in.
 * The objects are the ones `governs` admits, or, without it, every object the repository declares
 * itself. `meta migrate` reads it to find the owner it runs as, and `meta verify --db` to find the
 * database whose roles and grants it compares.
 */
export function migratedResources(root: MetaRoot, opts: MigrationOwnerOptions = {}): Map<MetaData, Set<string>> {
  const governs = opts.governs ?? ((_fqn: string) => true);
  const schemasByResource = new Map<MetaData, Set<string>>();
  // ADR-0039: own — the metadata root has no super chain, so its own children are its nodes.
  for (const object of root.ownChildren()) {
    if (object.type !== TYPE_OBJECT || object.isAbstract) continue;
    if (opts.governs === undefined ? !isOwnTopLevel(root, object) : !governs(object.resolutionKey())) continue;
    // ADR-0039: resolving, the object's effective sources.
    for (const source of object.children()) {
      if (source.type !== TYPE_SOURCE || source.subType !== SOURCE_SUBTYPE_RDB) continue;
      const resource = resolveRef(source, SOURCE_ATTR_RESOURCE, TYPE_RESOURCE);
      if (resource === undefined || resource.subType !== RESOURCE_SUBTYPE_RDB) continue;
      const schemas = schemasByResource.get(resource) ?? new Set<string>();
      schemas.add(stringAttr(source, SOURCE_ATTR_SCHEMA) ?? DEFAULT_SCHEMA);
      schemasByResource.set(resource, schemas);
    }
  }
  return schemasByResource;
}

/**
 * The role this run migrates as, or undefined when the migrated objects' sources name no
 * `resource.rdb` (today's behaviour), or when the resource they name grants `owner` to nobody.
 * Throws `MigrationOwnerError` when no one role can run it: the objects are in two databases
 * (`ERR_MIGRATE_RESOURCES_MIXED`) or two roles own what they hold (`ERR_MIGRATE_OWNER_AMBIGUOUS`).
 */
export function migrationOwner(root: MetaRoot, opts: MigrationOwnerOptions = {}): MigrationOwner | undefined {
  const schemasByResource = migratedResources(root, opts);
  const ownersByResource = new Map<MetaData, MetaData[]>();
  for (const [resource, schemas] of schemasByResource) {
    const owners: MetaData[] = [];
    // ADR-0039: resolving, the roles and grants the resource's system effectively holds.
    for (const role of resource.parent?.children() ?? []) {
      if (role.type !== TYPE_ROLE) continue;
      const owns = role.children().some((g: MetaData) => {
        if (g.type !== TYPE_GRANT || g.subType !== GRANT_SUBTYPE_RDB) return false;
        if (g.attr(GRANT_ATTR_ACCESS) !== GRANT_ACCESS_OWNER) return false;
        if (resolveRef(g, GRANT_ATTR_RESOURCE, TYPE_RESOURCE) !== resource) return false;
        const schema = stringAttr(g, GRANT_ATTR_SCHEMA);
        return schema === undefined || schemas.has(schema);
      });
      if (owns) owners.push(role);
    }
    if (owners.length > 0) ownersByResource.set(resource, owners);
  }
  if (ownersByResource.size === 0) return undefined;
  if (schemasByResource.size > 1) {
    const names = [...schemasByResource.keys()].map(address);
    throw new MigrationOwnerError(
      ERR_MIGRATE_RESOURCES_MIXED,
      `the objects this run migrates are in ${names.length} databases (${names.join(", ")}); one run connects to one.`,
      "set migrate.scope in .metaobjects/config.json so each run migrates the objects of one database",
    );
  }
  const [resource, owners] = [...ownersByResource][0]!;
  if (owners.length > 1) {
    throw new MigrationOwnerError(
      ERR_MIGRATE_OWNER_AMBIGUOUS,
      `${owners.length} roles own what this run migrates in resource "${address(resource)}" (${owners.map(address).join(", ")}); one login runs a migration.`,
      "set migrate.scope in .metaobjects/config.json so each run migrates the schemas one role owns",
    );
  }
  const role = owners[0]!;
  return {
    resource,
    role,
    login: roleLoginName(role),
    passwordVariable: keyVariable(roleSecretKey(role, resource, ROLE_PASSWORD_OUTPUT)),
  };
}

function notOwner(owner: MigrationOwner, login: string): MigrationOwnerError {
  return new MigrationOwnerError(
    ERR_MIGRATE_NOT_OWNER,
    `this run logs in as "${login}", and migrations of resource "${address(owner.resource)}" run as "${owner.login}", the role "${address(owner.role)}" granted owner on it.`,
    `log in as "${owner.login}": leave the login out of --db and set ${owner.passwordVariable}, or put "${owner.login}" and its password in --db`,
  );
}

/**
 * The address to connect to as the owner. An address that names the owner's login is used as
 * given; one that names no login gets the owner's, with the password from the address or from
 * `owner.passwordVariable`; one that names another login is refused (`ERR_MIGRATE_NOT_OWNER`).
 * An address that is not a URL is returned as given: `assertConnectedAsOwner` still checks it.
 */
export function ownerConnectionUrl(url: string, owner: MigrationOwner, env: Readonly<Record<string, string | undefined>> = process.env): string {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return url;
  }
  const given = decodeURIComponent(u.username);
  if (given !== "") {
    if (given !== owner.login) throw notOwner(owner, given);
    return url;
  }
  if (u.password === "") {
    const password = env[owner.passwordVariable];
    if (password === undefined || password === "") {
      throw new MigrationOwnerError(
        ERR_MIGRATE_OWNER_PASSWORD_UNSET,
        `migrations of resource "${address(owner.resource)}" run as "${owner.login}", and ${owner.passwordVariable}, its password, is not set.`,
        `set ${owner.passwordVariable} (keys-axi run -- meta migrate ..., or the deploy script), or put "${owner.login}" and its password in --db`,
      );
    }
    u.password = encodeURIComponent(password);
  }
  u.username = encodeURIComponent(owner.login);
  return u.toString();
}

/** Refuse (`ERR_MIGRATE_NOT_OWNER`) unless the connection's session login is the owner's. */
export async function assertConnectedAsOwner<DB>(db: Kysely<DB>, owner: MigrationOwner): Promise<void> {
  const r = await sql<{ login: string }>`SELECT session_user AS login`.execute(db);
  const login = r.rows[0]?.login;
  if (login !== owner.login) throw notOwner(owner, login ?? "");
}
