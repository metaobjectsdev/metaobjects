// role-drift.ts — `meta verify --db` compares the database's roles, grants, schema owners and
// MAINTAIN with the model (round 2 design slice 12; round 1's slice 7b; ADR-0070).
//
// Which database: the `resource.rdb` the verified objects' `source.rdb @resource` names, found
// exactly as `meta migrate` finds the one it migrates (owner.ts, `migratedResources`). A resource
// that no `grant.rdb` names is not judged (the same opt-in as migrating as the owner: optional,
// authoritative once declared), and neither is a model whose sources name no resource.
//
// What the model says, read as the provisioning step writes it (packs/delivery provisioning.ts):
//
//   roles        each role holding a grant.rdb on the resource, and each role that is a member of
//                one (@memberOf, at any depth), named `<system>_<role>` (roleLoginName). A group
//                cannot log in; a service, user or token role can. Each may connect.
//   memberships  each @memberOf between two of those roles.
//   schemas      the resource's @schemas, else the schemas its grants name, else `public`.
//   owners       access: owner with no @schema owns the database and every schema; with a
//                @schema, that schema.
//   grants       readWrite: USAGE on the schema; SELECT, INSERT, UPDATE, DELETE on its tables;
//                USAGE, SELECT on its sequences. read: USAGE; SELECT. maintain: true adds
//                MAINTAIN on its tables (PostgreSQL 17 and later). Held on the tables that exist
//                and, as the schema owner's default privileges, on the tables it creates later.
//
// What it reports: anything the model grants that the database does not (a missing role, a group
// that can log in, a missing membership, a missing or wrongly owned schema or database, a missing
// privilege now or by default), and anything the database grants that the model does not (a
// privilege on the database, a schema or a table held by PUBLIC, by a role the model does not
// name, or beyond a named role's grants). Extra roles are reported, never dropped: this reads the
// catalogs and changes nothing. The administrator that ran the provisioning step, superusers and
// each object's owner are not judged by the ACLs, since PostgreSQL gives them what they hold.

import type { Kysely, RawBuilder } from "kysely";
import { sql } from "kysely";
import {
  GRANT_ACCESS_OWNER,
  GRANT_ACCESS_READ,
  GRANT_ACCESS_READ_WRITE,
  GRANT_ATTR_ACCESS,
  GRANT_ATTR_MAINTAIN,
  GRANT_ATTR_RESOURCE,
  GRANT_ATTR_SCHEMA,
  GRANT_SUBTYPE_RDB,
  OBJECT_SUBTYPE_ENTITY,
  RESOURCE_ATTR_SCHEMAS,
  ROLE_ATTR_MEMBER_OF,
  ROLE_SUBTYPE_GROUP,
  SOURCE_ATTR_KIND,
  SOURCE_ATTR_RESOURCE,
  SOURCE_ATTR_ROLE,
  SOURCE_ATTR_SCHEMA,
  SOURCE_KIND_TABLE,
  SOURCE_ROLE_PRIMARY,
  SOURCE_SUBTYPE_RDB,
  TYPE_GRANT,
  TYPE_OBJECT,
  TYPE_RESOURCE,
  TYPE_ROLE,
  TYPE_SOURCE,
  isAppendOnly,
  isMetaObject,
  isMetaRoot,
  lookupReference,
  resolveTableName,
  roleLoginName,
  type MetaData,
  type MetaObject,
  type MetaRoot,
} from "@metaobjectsdev/metadata";
import { DEFAULT_SCHEMA, address, migratedResources, resolveRef, stringAttr, type MigrationOwnerOptions } from "./owner.js";

/** PostgreSQL's MAINTAIN privilege exists from this major version. */
export const POSTGRES_MAINTAIN_SINCE = 17;

const TABLE_PRIVILEGES: Readonly<Record<string, readonly string[]>> = {
  [GRANT_ACCESS_READ_WRITE]: ["SELECT", "INSERT", "UPDATE", "DELETE"],
  [GRANT_ACCESS_READ]: ["SELECT"],
};
const SEQUENCE_PRIVILEGES: Readonly<Record<string, readonly string[]>> = {
  [GRANT_ACCESS_READ_WRITE]: ["USAGE", "SELECT"],
};
const MAINTAIN = "MAINTAIN";
const USAGE = "USAGE";
const CONNECT = "CONNECT";
/** The relkinds `GRANT ... ON ALL TABLES` covers: tables, partitioned tables, views, materialized and foreign tables. */
const TABLE_KINDS = ["r", "p", "v", "m", "f"];
const SEQUENCE_KIND = "S";
/** Table privileges never granted to any non-owner role on an append-only table (ADR-0074). */
const APPEND_ONLY_FORBIDDEN = new Set(["UPDATE", "DELETE", "TRUNCATE"]);

/** What one role may hold on one schema's tables and sequences, from its own grants. */
interface SchemaPrivileges {
  readonly table: Set<string>;
  readonly sequence: Set<string>;
  /** The grant behind it, for the message. */
  readonly why: string[];
}

/** One role the model names on the resource. */
export interface ExpectedRole {
  readonly role: MetaData;
  /** Its name in the database: `<system>_<role>`. */
  readonly name: string;
  readonly login: boolean;
  /** The names of the groups it is a member of, among the roles on this resource. */
  readonly memberOf: readonly string[];
}

/** The model's roles, grants and owners on one `resource.rdb`. */
export interface ExpectedRoleEstate {
  readonly resource: MetaData;
  readonly roles: readonly ExpectedRole[];
  readonly schemas: readonly string[];
  /** The role owning the whole database: the owner grant that names no schema. */
  readonly databaseOwner?: string;
  /** Each schema's owner, when the model names one. */
  readonly schemaOwners: ReadonlyMap<string, string>;
  /** By role name, then schema: what its own non-owner grants give it there. */
  readonly privileges: ReadonlyMap<string, ReadonlyMap<string, SchemaPrivileges>>;
  /** Whether any grant asks for MAINTAIN, which needs PostgreSQL 17. */
  readonly maintain: boolean;
  /** Append-only tables in this resource, keyed `${schema}\0${table}` (ADR-0074). */
  readonly appendOnlyTables: ReadonlySet<string>;
  /** What the model itself gets wrong for this comparison (two owners of one schema). */
  readonly problems: readonly string[];
}

function listAttr(node: MetaData, attr: string): string[] {
  // ADR-0039: resolving, so an inherited value counts.
  const raw = node.attr(attr);
  if (typeof raw === "string") return raw === "" ? [] : [raw];
  return Array.isArray(raw) ? raw.filter((v): v is string => typeof v === "string" && v !== "") : [];
}

function groupsOf(role: MetaData): MetaData[] {
  const out: MetaData[] = [];
  for (const ref of listAttr(role, ROLE_ATTR_MEMBER_OF)) {
    const found = lookupReference(role, ROLE_ATTR_MEMBER_OF, ref, { targetType: TYPE_ROLE });
    const node = found.ambiguous === undefined ? found.path?.[found.path.length - 1] : undefined;
    if (node?.type === TYPE_ROLE) out.push(node);
  }
  return out;
}

interface RdbGrant {
  readonly role: MetaData;
  readonly schema?: string;
  readonly access: string;
  readonly maintain: boolean;
}

function rdbGrants(resource: MetaData): RdbGrant[] {
  const out: RdbGrant[] = [];
  // ADR-0039: resolving, the roles and grants the resource's system effectively holds.
  for (const role of resource.parent?.children() ?? []) {
    if (role.type !== TYPE_ROLE) continue;
    for (const g of role.children()) {
      if (g.type !== TYPE_GRANT || g.subType !== GRANT_SUBTYPE_RDB) continue;
      if (resolveRef(g, GRANT_ATTR_RESOURCE, TYPE_RESOURCE) !== resource) continue;
      const schema = stringAttr(g, GRANT_ATTR_SCHEMA);
      out.push({
        role,
        ...(schema !== undefined ? { schema } : {}),
        access: stringAttr(g, GRANT_ATTR_ACCESS) ?? GRANT_ACCESS_READ,
        maintain: g.attr(GRANT_ATTR_MAINTAIN) === true,
      });
    }
  }
  return out;
}

/** Every append-only table in `root` (or in `resource`, when given), keyed `${schema}\0${table}`. */
export function appendOnlyTablesOf(root: MetaRoot, resource?: MetaData): ReadonlySet<string> {
  const out = new Set<string>();
  for (const obj of root.objects()) {
    if (obj.subType !== OBJECT_SUBTYPE_ENTITY || obj.isAbstract) continue;
    if (!isAppendOnly(obj, root)) continue;
    // ADR-0039: resolving — sources() walks extends.
    for (const source of obj.children()) {
      if (source.type !== TYPE_SOURCE || source.subType !== SOURCE_SUBTYPE_RDB) continue;
      const role = source.attr(SOURCE_ATTR_ROLE);
      if (role !== undefined && role !== SOURCE_ROLE_PRIMARY) continue;
      const kind = source.attr(SOURCE_ATTR_KIND);
      if (kind !== undefined && kind !== SOURCE_KIND_TABLE) continue;
      if (resource !== undefined && resolveRef(source, SOURCE_ATTR_RESOURCE, TYPE_RESOURCE) !== resource) continue;
      const schema = stringAttr(source, SOURCE_ATTR_SCHEMA) ?? DEFAULT_SCHEMA;
      const table = resolveTableName(obj);
      out.add(`${schema}\u0000${table}`);
    }
  }
  return out;
}

/** The model's side of the comparison for one resource, or undefined when no grant.rdb names it. */
export function expectedRoleEstate(resource: MetaData): ExpectedRoleEstate | undefined {
  const grants = rdbGrants(resource);
  if (grants.length === 0) return undefined;
  const problems: string[] = [];

  // The holders, then every role that is a member of one of them, at any depth.
  const inScope = new Set(grants.map((g) => g.role));
  // ADR-0039: resolving, the system's effective roles.
  const all = (resource.parent?.children() ?? []).filter((c) => c.type === TYPE_ROLE);
  for (let grew = true; grew; ) {
    grew = false;
    for (const r of all) {
      if (!inScope.has(r) && groupsOf(r).some((g) => inScope.has(g))) {
        inScope.add(r);
        grew = true;
      }
    }
  }
  const roles: ExpectedRole[] = [...inScope]
    .map((role) => ({
      role,
      name: roleLoginName(role),
      login: role.subType !== ROLE_SUBTYPE_GROUP,
      memberOf: groupsOf(role).filter((g) => inScope.has(g)).map(roleLoginName),
    }))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

  const declared = listAttr(resource, RESOURCE_ATTR_SCHEMAS);
  const named = grants.flatMap((g) => (g.schema !== undefined ? [g.schema] : []));
  const schemas = [...new Set([...declared, ...named])];
  if (schemas.length === 0) schemas.push(DEFAULT_SCHEMA);

  const owners = grants.filter((g) => g.access === GRANT_ACCESS_OWNER);
  const wholeOwners = [...new Set(owners.filter((g) => g.schema === undefined).map((g) => roleLoginName(g.role)))];
  if (wholeOwners.length > 1) {
    problems.push(`the model names ${wholeOwners.length} owners of the whole database (${wholeOwners.join(", ")}); one role owns it.`);
  }
  const schemaOwners = new Map<string, string>();
  for (const s of schemas) {
    const own = [...new Set(owners.filter((g) => g.schema === s).map((g) => roleLoginName(g.role)))];
    if (own.length > 1) problems.push(`the model names ${own.length} owners of schema ${s} (${own.join(", ")}); a schema has one owner.`);
    const owner = own[0] ?? wholeOwners[0];
    if (owner !== undefined) schemaOwners.set(s, owner);
  }

  const privileges = new Map<string, Map<string, SchemaPrivileges>>();
  for (const g of grants) {
    if (g.access === GRANT_ACCESS_OWNER) continue;
    const name = roleLoginName(g.role);
    const bySchema = privileges.get(name) ?? new Map<string, SchemaPrivileges>();
    for (const s of g.schema !== undefined ? [g.schema] : schemas) {
      const p = bySchema.get(s) ?? { table: new Set<string>(), sequence: new Set<string>(), why: [] };
      for (const priv of TABLE_PRIVILEGES[g.access] ?? []) p.table.add(priv);
      if (g.maintain) p.table.add(MAINTAIN);
      for (const priv of SEQUENCE_PRIVILEGES[g.access] ?? []) p.sequence.add(priv);
      p.why.push(`access ${g.access}${g.maintain ? ", maintain" : ""}`);
      bySchema.set(s, p);
    }
    privileges.set(name, bySchema);
  }

  const root = resource.root();
  const appendOnlyTables = isMetaRoot(root) ? appendOnlyTablesOf(root, resource) : new Set<string>();

  return {
    resource,
    roles,
    schemas,
    ...(wholeOwners[0] !== undefined ? { databaseOwner: wholeOwners[0] } : {}),
    schemaOwners,
    privileges,
    maintain: grants.some((g) => g.maintain && g.access !== GRANT_ACCESS_OWNER),
    appendOnlyTables,
    problems,
  };
}

/** Raised when the model does not say which database `--db` is: its sources name two that grant something. */
export const ERR_VERIFY_ROLES_RESOURCES_MIXED = "ERR_VERIFY_ROLES_RESOURCES_MIXED";

/**
 * The resource whose roles `meta verify --db` compares, or undefined when the verified objects'
 * sources name none that a grant.rdb names. Throws when they name more than one: a run connects
 * to one database, and the model then does not say which.
 */
export function roleDriftEstate(root: MetaRoot, opts: MigrationOwnerOptions = {}): ExpectedRoleEstate | undefined {
  const estates = [...migratedResources(root, opts).keys()]
    .map(expectedRoleEstate)
    .filter((e): e is ExpectedRoleEstate => e !== undefined);
  if (estates.length === 0) return undefined;
  if (estates.length > 1) {
    const names = estates.map((e) => address(e.resource));
    const err = new Error(
      `${ERR_VERIFY_ROLES_RESOURCES_MIXED}: the objects this run verifies are in ${names.length} databases whose roles the model declares (${names.join(", ")}); one run connects to one. ` +
        "Set migrate.scope in .metaobjects/config.json so each run verifies the objects of one database.",
    );
    (err as Error & { code: string }).code = ERR_VERIFY_ROLES_RESOURCES_MIXED;
    throw err;
  }
  return estates[0];
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- a catalog read is typed per query, not by the app's schema
type Db = Kysely<any>;

async function rows<T>(db: Db, q: RawBuilder<T>): Promise<T[]> {
  return (await q.execute(db)).rows;
}

const sortStrings = (xs: Iterable<string>): string[] => [...xs].sort();

/**
 * The database's roles, grants, schema owners and MAINTAIN compared with the model's, as one line
 * per difference (empty when they agree). Read-only. `estate` is {@link roleDriftEstate}'s.
 */
export async function checkRoleDrift(db: Db, estate: ExpectedRoleEstate): Promise<string[]> {
  const out: string[] = estate.problems.map((p) => `roles: ${p}`);
  const resource = address(estate.resource);
  const modelNames = new Set(estate.roles.map((r) => r.name));

  const [server] = await rows<{ version: number; database: string; owner: string }>(
    db,
    sql`SELECT current_setting('server_version_num')::int AS version, current_database() AS database,
               pg_get_userbyid(d.datdba) AS owner
          FROM pg_database d WHERE d.datname = current_database()`,
  );
  const version = Number(server!.version);
  const database = server!.database;
  const maintainKnown = version >= POSTGRES_MAINTAIN_SINCE * 10000;
  if (estate.maintain && !maintainKnown) {
    out.push(
      `roles: a grant.rdb on ${resource} has maintain: true, and this server (version ${version}) has no MAINTAIN privilege; it needs PostgreSQL ${POSTGRES_MAINTAIN_SINCE} or later.`,
    );
  }

  // Roles, and whether each can log in.
  const present = new Map<string, { login: boolean; superuser: boolean }>();
  for (const r of await rows<{ name: string; login: boolean; superuser: boolean }>(
    db,
    sql`SELECT rolname AS name, rolcanlogin AS login, rolsuper AS superuser FROM pg_roles WHERE rolname = ANY(${[...modelNames]})`,
  )) {
    present.set(r.name, { login: r.login, superuser: r.superuser });
  }
  for (const r of estate.roles) {
    const found = present.get(r.name);
    if (found === undefined) {
      out.push(`roles: role ${r.name} (role.${r.role.subType} ${address(r.role)}) does not exist.`);
      continue;
    }
    if (found.login !== r.login) {
      out.push(
        r.login
          ? `roles: role ${r.name} (role.${r.role.subType} ${address(r.role)}) cannot log in; the model's ${r.role.subType} role can.`
          : `roles: role ${r.name} (role.group ${address(r.role)}) can log in; a group cannot.`,
      );
    }
  }
  const exists = (name: string): boolean => present.has(name);

  // Memberships.
  const members = new Set(
    (
      await rows<{ member: string; grp: string }>(
        db,
        sql`SELECT m.rolname AS member, g.rolname AS grp FROM pg_auth_members a
              JOIN pg_roles m ON m.oid = a.member JOIN pg_roles g ON g.oid = a.roleid
             WHERE m.rolname = ANY(${[...modelNames]})`,
      )
    ).map((r) => `${r.member}\u0000${r.grp}`),
  );
  for (const r of estate.roles) {
    if (!exists(r.name)) continue;
    for (const g of r.memberOf) {
      if (exists(g) && !members.has(`${r.name}\u0000${g}`)) out.push(`roles: role ${r.name} is not a member of ${g} (@memberOf).`);
    }
  }

  // The database: its owner, and who may connect.
  if (estate.databaseOwner !== undefined && server!.owner !== estate.databaseOwner) {
    out.push(`roles: database ${database} is owned by ${server!.owner}; the model's owner is ${estate.databaseOwner} (access: owner, no schema).`);
  }
  for (const r of estate.roles) {
    if (!exists(r.name)) continue;
    const [c] = await rows<{ ok: boolean }>(db, sql`SELECT has_database_privilege(${r.name}, current_database(), ${CONNECT}) AS ok`);
    if (c?.ok !== true) out.push(`roles: role ${r.name} may not connect to database ${database}.`);
  }
  const allowedOnDatabase = (grantee: string, privilege: string): boolean => privilege === CONNECT && modelNames.has(grantee);
  for (const a of await rows<{ grantee: string | null; privilege: string }>(
    db,
    sql`SELECT CASE WHEN a.grantee = 0 THEN NULL ELSE pg_get_userbyid(a.grantee) END AS grantee, a.privilege_type AS privilege
          FROM pg_database d, aclexplode(coalesce(d.datacl, acldefault('d', d.datdba))) a
         WHERE d.datname = current_database() AND a.grantee <> d.datdba
           AND (a.grantee = 0 OR NOT (SELECT rolsuper FROM pg_roles WHERE oid = a.grantee))`,
  )) {
    if (a.grantee !== null && allowedOnDatabase(a.grantee, a.privilege)) continue;
    out.push(`roles: ${who(a.grantee, modelNames)} holds ${a.privilege} on database ${database}, which the model does not grant.`);
  }

  // Schemas and their owners.
  const schemaRows = await rows<{ name: string; owner: string }>(
    db,
    sql`SELECT nspname AS name, pg_get_userbyid(nspowner) AS owner FROM pg_namespace WHERE nspname = ANY(${[...estate.schemas]})`,
  );
  const schemaOwner = new Map(schemaRows.map((s) => [s.name, s.owner]));
  for (const s of estate.schemas) {
    const actual = schemaOwner.get(s);
    const expected = estate.schemaOwners.get(s);
    if (actual === undefined) out.push(`roles: schema ${s} of ${resource} does not exist in database ${database}.`);
    else if (expected !== undefined && actual !== expected) out.push(`roles: schema ${s} is owned by ${actual}; the model's owner is ${expected}.`);
  }
  const liveSchemas = estate.schemas.filter((s) => schemaOwner.has(s));

  // What each role is granted: held now, on every table and sequence there is, and by default.
  for (const [name, bySchema] of estate.privileges) {
    if (!exists(name)) continue;
    for (const [s, p] of bySchema) {
      if (!schemaOwner.has(s)) continue;
      const [u] = await rows<{ ok: boolean }>(db, sql`SELECT has_schema_privilege(${name}, ${s}, ${USAGE}) AS ok`);
      if (u?.ok !== true) out.push(`roles: role ${name} has no USAGE on schema ${s} (grant.rdb ${p.why.join("; ")}).`);
      const tablePrivs = sortStrings(p.table).filter((x) => x !== MAINTAIN || maintainKnown);
      for (const m of await rows<{ rel: string; privilege: string }>(
        db,
        sql`SELECT c.relname AS rel, x.privilege FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
              CROSS JOIN unnest(${tablePrivs}::text[]) AS x(privilege)
             WHERE n.nspname = ${s} AND c.relkind = ANY(${TABLE_KINDS}::"char"[])
               AND NOT has_table_privilege(${name}, c.oid, x.privilege)
             ORDER BY 1, 2`,
      )) {
        if (estate.appendOnlyTables.has(`${s}\u0000${m.rel}`) && APPEND_ONLY_FORBIDDEN.has(m.privilege)) continue;
        out.push(`roles: role ${name} lacks ${m.privilege} on ${s}.${m.rel} (grant.rdb ${p.why.join("; ")}).`);
      }
      const seqPrivs = sortStrings(p.sequence);
      if (seqPrivs.length > 0) {
        for (const m of await rows<{ rel: string; privilege: string }>(
          db,
          sql`SELECT c.relname AS rel, x.privilege FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                CROSS JOIN unnest(${seqPrivs}::text[]) AS x(privilege)
               WHERE n.nspname = ${s} AND c.relkind = ${SEQUENCE_KIND}
                 AND NOT has_sequence_privilege(${name}, c.oid, x.privilege)
               ORDER BY 1, 2`,
        )) {
          out.push(`roles: role ${name} lacks ${m.privilege} on sequence ${s}.${m.rel} (grant.rdb ${p.why.join("; ")}).`);
        }
      }
    }
  }

  // Default privileges: what the schema owner's later tables will grant. A schema with no owner in
  // the model is the administrator's, whose name the model does not know, so it is not checked.
  const defaults = new Map<string, Set<string>>(); // `${schema}\0${objtype}\0${grantee}` -> privileges
  const defaultRows = await rows<{ schema: string; forRole: string; objtype: string; grantee: string | null; privilege: string }>(
    db,
    sql`SELECT n.nspname AS schema, pg_get_userbyid(d.defaclrole) AS "forRole", d.defaclobjtype AS objtype,
               CASE WHEN a.grantee = 0 THEN NULL ELSE pg_get_userbyid(a.grantee) END AS grantee, a.privilege_type AS privilege
          FROM pg_default_acl d JOIN pg_namespace n ON n.oid = d.defaclnamespace, aclexplode(d.defaclacl) a
         WHERE n.nspname = ANY(${liveSchemas})`,
  );
  for (const d of defaultRows) {
    if (estate.schemaOwners.get(d.schema) !== d.forRole) continue;
    const key = `${d.schema}\u0000${d.objtype}\u0000${d.grantee ?? ""}`;
    defaults.set(key, (defaults.get(key) ?? new Set()).add(d.privilege));
  }
  for (const [name, bySchema] of estate.privileges) {
    for (const [s, p] of bySchema) {
      const owner = estate.schemaOwners.get(s);
      if (owner === undefined || !schemaOwner.has(s)) continue;
      const tableDefaults = defaults.get(`${s}\u0000r\u0000${name}`) ?? new Set<string>();
      const missingTables = sortStrings(p.table).filter((x) => (x !== MAINTAIN || maintainKnown) && !tableDefaults.has(x));
      if (missingTables.length > 0) {
        out.push(`roles: role ${name} lacks default ${missingTables.join(", ")} on tables ${owner} creates in schema ${s} (grant.rdb ${p.why.join("; ")}).`);
      }
      const seqDefaults = defaults.get(`${s}\u0000S\u0000${name}`) ?? new Set<string>();
      const missingSeqs = sortStrings(p.sequence).filter((x) => !seqDefaults.has(x));
      if (missingSeqs.length > 0) {
        out.push(`roles: role ${name} lacks default ${missingSeqs.join(", ")} on sequences ${owner} creates in schema ${s} (grant.rdb ${p.why.join("; ")}).`);
      }
    }
  }
  for (const d of defaultRows) {
    const allowed = d.grantee === null ? undefined : estate.privileges.get(d.grantee)?.get(d.schema);
    const set = d.objtype === SEQUENCE_KIND ? allowed?.sequence : d.objtype === "r" ? allowed?.table : undefined;
    if (set?.has(d.privilege) === true) continue;
    const kind = d.objtype === SEQUENCE_KIND ? "sequences" : d.objtype === "r" ? "tables" : `objects of kind ${d.objtype}`;
    out.push(`roles: ${who(d.grantee, modelNames)} holds default ${d.privilege} on ${kind} ${d.forRole} creates in schema ${d.schema}, which the model does not grant.`);
  }

  // Privileges held beyond the model: on each schema and each table or sequence in it, by PUBLIC,
  // by a role the model does not name, or by a named role beyond its grants.
  for (const a of await rows<{ schema: string; grantee: string | null; privilege: string }>(
    db,
    sql`SELECT n.nspname AS schema, CASE WHEN a.grantee = 0 THEN NULL ELSE pg_get_userbyid(a.grantee) END AS grantee,
               a.privilege_type AS privilege
          FROM pg_namespace n, aclexplode(n.nspacl) a
         WHERE n.nspname = ANY(${liveSchemas}) AND a.grantee <> n.nspowner
           AND (a.grantee = 0 OR NOT (SELECT rolsuper FROM pg_roles WHERE oid = a.grantee))
         ORDER BY 1, 2, 3`,
  )) {
    if (a.grantee !== null && a.privilege === USAGE && estate.privileges.get(a.grantee)?.has(a.schema) === true) continue;
    out.push(`roles: ${who(a.grantee, modelNames)} holds ${a.privilege} on schema ${a.schema}, which the model does not grant.`);
  }
  for (const a of await rows<{ schema: string; rel: string; kind: string; grantee: string | null; privilege: string }>(
    db,
    sql`SELECT n.nspname AS schema, c.relname AS rel, c.relkind AS kind,
               CASE WHEN a.grantee = 0 THEN NULL ELSE pg_get_userbyid(a.grantee) END AS grantee, a.privilege_type AS privilege
          FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace, aclexplode(c.relacl) a
         WHERE n.nspname = ANY(${liveSchemas}) AND c.relkind = ANY(${[...TABLE_KINDS, SEQUENCE_KIND]}::"char"[])
           AND a.grantee <> c.relowner
           AND (a.grantee = 0 OR NOT (SELECT rolsuper FROM pg_roles WHERE oid = a.grantee))
         ORDER BY 1, 2, 4, 5`,
  )) {
    const allowed = a.grantee === null ? undefined : estate.privileges.get(a.grantee)?.get(a.schema);
    const sequence = a.kind === SEQUENCE_KIND;
    if (!sequence && estate.appendOnlyTables.has(`${a.schema}\u0000${a.rel}`) && APPEND_ONLY_FORBIDDEN.has(a.privilege)) {
      out.push(`roles: ${who(a.grantee, modelNames)} holds ${a.privilege} on ${a.schema}.${a.rel}, which is append-only.`);
      continue;
    }
    if ((sequence ? allowed?.sequence : allowed?.table)?.has(a.privilege) === true) continue;
    out.push(`roles: ${who(a.grantee, modelNames)} holds ${a.privilege} on ${sequence ? "sequence " : ""}${a.schema}.${a.rel}, which the model does not grant.`);
  }
  return out;
}

/** How a grantee is named in a finding: PUBLIC, a role the model names, or one it does not. */
function who(grantee: string | null, modelNames: ReadonlySet<string>): string {
  if (grantee === null) return "PUBLIC";
  return modelNames.has(grantee) ? `role ${grantee}` : `role ${grantee}, which the model does not name,`;
}
