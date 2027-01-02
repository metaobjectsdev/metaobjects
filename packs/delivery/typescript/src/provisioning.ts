// Provisioning SQL (round 2 design slice 6, part 1): each relational database's roles and
// grants, written from the model as a PostgreSQL script that converges and can be run again.
//
//   provisioningSql(root)             one script per `resource.rdb` of every system the estate
//                                     deploys: the roles that hold a `grant.rdb` on it (and the
//                                     roles that are members of a group that does), their
//                                     memberships, the database, its schemas and their owners,
//                                     and each grant's privileges, now and on tables created later.
//
// The provisioning step runs a script as the administrator, before migrations, with
// `psql -v ON_ERROR_STOP=1 -f <file>`. Running it again changes nothing: every role is created
// only when missing, every GRANT is a no-op when held, and the database is created through
// psql's `\gexec` only when absent. The script only adds: a privilege the model no longer
// grants is left in place (comparing the database with the model is `meta verify --db`'s, P2).
// No password is written: the step sets each login's password from the secret store.
//
// The administrator need not be a superuser: a role with CREATEROLE and CREATEDB (the master user
// of managed PostgreSQL) runs it. From PostgreSQL 16 such a role holds only ADMIN on the roles it
// creates, so the script grants it each owner WITH INHERIT TRUE, SET TRUE: it may then make that
// role the owner of the database and schemas, and grant on what the role owns.
//
// Every name comes from the names contract (names.ts): a role's `<system>_<role>`, the
// database, and the schemas (the resource's @schemas, or the ones its grants name). A database
// that names none has `public`.
//
// What each grant becomes, on the schemas it covers (its @schema, or every schema):
//
//   access: owner       owns the schemas, and the database when the grant names no schema.
//                       Migrations run as this role, so it owns the tables they create.
//   access: readWrite   USAGE; SELECT, INSERT, UPDATE, DELETE on tables; USAGE, SELECT on sequences
//   access: read        USAGE; SELECT on tables
//   maintain: true      MAINTAIN on tables (refresh a materialized view; PostgreSQL 17 and later)
//
// The table privileges are granted on the tables that exist and, through ALTER DEFAULT
// PRIVILEGES for the schema's owner, on every table the owner creates later. Each role in the
// script may connect to the database; nobody else may (PUBLIC's CONNECT and TEMP are revoked).
// PUBLIC holds nothing on any schema either: its USAGE on `public` (and CREATE, before PostgreSQL 15) is revoked.
// A service, user or token role can log in; a group cannot. The script needs PostgreSQL 16 or
// later (GRANT ... WITH INHERIT, SET), and 17 or later when a grant has `maintain: true`.

import {
  GRANT_ATTR_ACCESS,
  GRANT_ATTR_MAINTAIN,
  GRANT_ATTR_SCHEMA,
  GRANT_SUBTYPE_RDB,
  OBJECT_SUBTYPE_ENTITY,
  RESOURCE_SUBTYPE_RDB,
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
  TYPE_RESOURCE,
  TYPE_ROLE,
  TYPE_SOURCE,
  isAppendOnly,
  resolveTableName,
  type MetaData,
  type MetaRoot,
} from "@metaobjectsdev/metadata";
import {
  ERR_PRODUCT_CANNOT,
  ERR_PROVISION_NAME_TOO_LONG,
  ERR_PROVISION_OWNER_AMBIGUOUS,
  POSTGRES_MAINTAIN_SINCE,
  POSTGRES_NAME_MAX_BYTES,
  RDB_ACCESS_OWNER,
  RDB_ACCESS_READ,
  RDB_ACCESS_READ_WRITE,
} from "./constants.js";
import { PASSWORD_OUTPUT, namesContract, roleSecretKey, type KeySource, type NameResource, type NamesContract } from "./names.js";
import { grantResource, nodeAddress, stringAttr } from "./placement.js";
import { refList, resolveIn } from "./refs.js";

/** One relational database's provisioning script. */
export interface ProvisioningScript {
  /** The system, by resolution key. */
  readonly system: string;
  /** The `resource.rdb`, by its address. */
  readonly resource: string;
  /** The database's name, from the names contract. */
  readonly database: string;
  /** The script, ending in a newline. */
  readonly sql: string;
  /** Each role the script lets log in, in script order, and the key its password is kept under. */
  readonly logins: readonly ProvisioningLogin[];
}

/** A role a provisioning script creates with LOGIN: the step that runs the script sets its password. */
export interface ProvisioningLogin {
  /** The role, by its address. */
  readonly role: string;
  /** Its name in the database. */
  readonly name: string;
  /** The key-store key its password is kept under, as names.json names it for an app running as the role. */
  readonly key: string;
  readonly keySource: KeySource;
}

/** One reason a script cannot be written. */
export interface ProvisioningProblem {
  readonly code: string;
  readonly message: string;
}

/** The model asks for something the scripts cannot write. Every problem is listed; `code` is the first one's. */
export class ProvisioningError extends Error {
  readonly code: string;
  constructor(readonly problems: readonly ProvisioningProblem[]) {
    super(`The provisioning SQL cannot be written:\n${problems.map((p) => `  - ${p.code}: ${p.message}`).join("\n")}`);
    this.name = "ProvisioningError";
    this.code = problems[0]!.code;
  }
}

const HEADER = "-- @generated by @metaobjectsdev/pack-delivery (provisioning): written from the model; edit the model, not this file.";

const PUBLIC_SCHEMA = "public";

// PostgreSQL's reserved key words (Appendix C, "reserved" in the PostgreSQL column, and those
// "requires AS"/"cannot be function or type"): an identifier spelled as one must be quoted.
const RESERVED = new Set(
  (
    "all analyse analyze and any array as asc asymmetric authorization binary both case cast check collate collation " +
    "column concurrently constraint create cross current_catalog current_date current_role current_schema current_time " +
    "current_timestamp current_user default deferrable desc distinct do else end except false fetch for foreign freeze " +
    "from full grant group having ilike in initially inner intersect into is isnull join lateral leading left like limit " +
    "localtime localtimestamp natural not notnull null offset on only or order outer overlaps placing primary references " +
    "returning right select session_user similar some symmetric system_user table tablesample then to trailing true union " +
    "unique user using variadic verbose when where window with"
  ).split(" "),
);

/** An identifier as SQL: bare when PostgreSQL would read it back unchanged, else double-quoted. */
function sqlIdent(name: string): string {
  return /^[a-z_][a-z0-9_$]*$/.test(name) && !RESERVED.has(name) ? name : `"${name.replace(/"/g, '""')}"`;
}

/** A string literal. */
function sqlLiteral(s: string): string {
  return `'${s.replace(/'/g, "''")}'`;
}

const TABLE_PRIVILEGES: Readonly<Record<string, readonly string[]>> = {
  [RDB_ACCESS_READ_WRITE]: ["SELECT", "INSERT", "UPDATE", "DELETE"],
  [RDB_ACCESS_READ]: ["SELECT"],
};
const SEQUENCE_PRIVILEGES: Readonly<Record<string, readonly string[]>> = {
  [RDB_ACCESS_READ_WRITE]: ["USAGE", "SELECT"],
};
const APPEND_ONLY_FORBIDDEN = new Set(["UPDATE", "DELETE", "TRUNCATE"]);

interface RdbGrant {
  readonly role: MetaData;
  readonly schema?: string;
  readonly access: string;
  readonly maintain: boolean;
}

function rdbGrants(resource: MetaData): RdbGrant[] {
  const out: RdbGrant[] = [];
  // ADR-0039: resolving, the roles and grants the system effectively holds.
  for (const role of resource.parent!.children().filter((c) => c.type === TYPE_ROLE)) {
    for (const g of role.children().filter((c) => c.type === TYPE_GRANT && c.subType === GRANT_SUBTYPE_RDB)) {
      if (grantResource(g) !== resource) continue;
      const schema = stringAttr(g, GRANT_ATTR_SCHEMA);
      out.push({
        role,
        ...(schema !== undefined ? { schema } : {}),
        access: stringAttr(g, GRANT_ATTR_ACCESS) ?? RDB_ACCESS_READ,
        maintain: g.attr(GRANT_ATTR_MAINTAIN) === true,
      });
    }
  }
  return out;
}

/** The groups a role is a member of, resolved. */
function groupsOf(role: MetaData): MetaData[] {
  return refList(role, ROLE_ATTR_MEMBER_OF)
    .map((raw) => resolveIn(role, ROLE_ATTR_MEMBER_OF, raw, [TYPE_ROLE]))
    .filter((g): g is MetaData => g?.type === TYPE_ROLE);
}

/** The roles that hold a grant, and every role that is a member of one of them, at any depth. */
function rolesInScript(resource: MetaData, holders: ReadonlySet<MetaData>): Set<MetaData> {
  const roles = new Set(holders);
  // ADR-0039: resolving, the system's effective roles.
  const all = resource.parent!.children().filter((c) => c.type === TYPE_ROLE);
  for (let grew = true; grew; ) {
    grew = false;
    for (const r of all) {
      if (!roles.has(r) && groupsOf(r).some((g) => roles.has(g))) {
        roles.add(r);
        grew = true;
      }
    }
  }
  return roles;
}

function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

interface Plan {
  readonly system: MetaData;
  readonly resource: MetaData;
  readonly names: NameResource;
  readonly schemas: readonly string[];
  readonly grants: readonly RdbGrant[];
  readonly roles: readonly MetaData[];
  /** The role that owns the database: the owner grant that names no schema. */
  readonly databaseOwner?: MetaData;
  /** Each schema's owner; a schema absent here is owned by the administrator. */
  readonly schemaOwners: ReadonlyMap<string, MetaData>;
  /** Append-only tables in this resource, grouped by schema (ADR-0074). */
  readonly appendOnlyBySchema: ReadonlyMap<string, readonly string[]>;
}

function appendOnlyTablesForResource(root: MetaRoot, resource: MetaData): Map<string, string[]> {
  const bySchema = new Map<string, Set<string>>();
  for (const obj of root.objects()) {
    if (obj.subType !== OBJECT_SUBTYPE_ENTITY || obj.isAbstract) continue;
    if (!isAppendOnly(obj, root)) continue;
    for (const source of obj.children()) {
      if (source.type !== TYPE_SOURCE || source.subType !== SOURCE_SUBTYPE_RDB) continue;
      const role = source.attr(SOURCE_ATTR_ROLE);
      if (role !== undefined && role !== SOURCE_ROLE_PRIMARY) continue;
      const kind = source.attr(SOURCE_ATTR_KIND);
      if (kind !== undefined && kind !== SOURCE_KIND_TABLE) continue;
      const ref = stringAttr(source, SOURCE_ATTR_RESOURCE);
      if (ref === undefined || resolveIn(source, SOURCE_ATTR_RESOURCE, ref, [TYPE_RESOURCE]) !== resource) continue;
      const schema = stringAttr(source, SOURCE_ATTR_SCHEMA) ?? PUBLIC_SCHEMA;
      const set = bySchema.get(schema) ?? new Set<string>();
      set.add(resolveTableName(obj));
      bySchema.set(schema, set);
    }
  }
  return new Map([...bySchema.entries()].sort(([a], [b]) => cmp(a, b)).map(([s, set]) => [s, [...set].sort(cmp)]));
}

function plan(root: MetaRoot, system: MetaData, resource: MetaData, names: NameResource, report: (code: string, message: string) => void): Plan {
  const grants = rdbGrants(resource);
  const schemas = names.schemas !== undefined && names.schemas.length > 0 ? names.schemas : [PUBLIC_SCHEMA];
  const roles = [...rolesInScript(resource, new Set(grants.map((g) => g.role)))].sort((a, b) => cmp(nodeAddress(a), nodeAddress(b)));
  const owners = grants.filter((g) => g.access === RDB_ACCESS_OWNER);
  const wholeOwners = [...new Set(owners.filter((g) => g.schema === undefined).map((g) => g.role))];
  if (wholeOwners.length > 1) {
    report(
      ERR_PROVISION_OWNER_AMBIGUOUS,
      `${nodeAddress(resource)} has ${wholeOwners.length} owners of the whole database (${wholeOwners.map(nodeAddress).join(", ")}): one role owns it, and migrations run as that role.`,
    );
  }
  const schemaOwners = new Map<string, MetaData>();
  for (const s of schemas) {
    const own = [...new Set(owners.filter((g) => g.schema === s).map((g) => g.role))];
    if (own.length > 1) {
      report(
        ERR_PROVISION_OWNER_AMBIGUOUS,
        `${nodeAddress(resource)} schema ${s} has ${own.length} owners (${own.map(nodeAddress).join(", ")}): a schema has one owner.`,
      );
    }
    const owner = own[0] ?? wholeOwners[0];
    if (owner !== undefined) schemaOwners.set(s, owner);
  }
  return {
    system,
    resource,
    names,
    schemas,
    grants,
    roles,
    ...(wholeOwners[0] !== undefined ? { databaseOwner: wholeOwners[0] } : {}),
    schemaOwners,
    appendOnlyBySchema: appendOnlyTablesForResource(root, resource),
  };
}

function write(p: Plan, roleNames: ReadonlyMap<MetaData, string>): string {
  const role = (r: MetaData): string => sqlIdent(roleNames.get(r)!);
  const db = p.names.database!;
  const lines: string[] = [
    HEADER,
    `-- From: resource.rdb ${nodeAddress(p.resource)} (database ${db}; schemas ${p.schemas.join(", ")}) and every grant.rdb that names it.`,
    "-- Run by the provisioning step, as the administrator, before migrations: psql -v ON_ERROR_STOP=1 -f <this file>.",
    "-- Running it again changes nothing. It only adds: a privilege the model no longer grants stays until removed by hand.",
    "-- Passwords are not set here: the step sets each login's password from the secret store, so none is written to a file.",
    "",
    "\\set ON_ERROR_STOP on",
  ];

  const maintainers = p.grants.filter((g) => g.maintain && g.access !== RDB_ACCESS_OWNER);
  if (maintainers.length > 0) {
    lines.push(
      "",
      `-- maintain: true is PostgreSQL's MAINTAIN privilege, which exists from PostgreSQL ${POSTGRES_MAINTAIN_SINCE}. An older server is refused`,
      "-- here, before anything changes: there, only ownership would let these roles refresh a materialized view.",
      "DO $$ BEGIN",
      `  IF current_setting('server_version_num')::int < ${POSTGRES_MAINTAIN_SINCE}0000 THEN`,
      `    RAISE EXCEPTION '${ERR_PRODUCT_CANNOT}: maintain needs PostgreSQL ${POSTGRES_MAINTAIN_SINCE} or later (MAINTAIN), and this server is %', current_setting('server_version');`,
      "  END IF;",
      "END $$;",
    );
  }

  lines.push("", "-- Roles. Created only when missing; a group cannot log in.");
  for (const r of p.roles) {
    const name = roleNames.get(r)!;
    const login = r.subType === ROLE_SUBTYPE_GROUP ? "NOLOGIN" : "LOGIN";
    lines.push(
      `-- role.${r.subType} ${r.name}`,
      "DO $$ BEGIN",
      `  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = ${sqlLiteral(name)}) THEN`,
      `    CREATE ROLE ${sqlIdent(name)} ${login};`,
      "  END IF;",
      "END $$;",
    );
  }

  const owners = new Set([...(p.databaseOwner !== undefined ? [p.databaseOwner] : []), ...p.schemaOwners.values()]);
  if (owners.size > 0) {
    lines.push(
      "",
      "-- The administrator acts as each owner (SET ROLE, and its privileges), so it can make the role an owner and grant",
      "-- on what the role owns. Needed when it is not a superuser (CREATEROLE, CREATEDB, as on managed PostgreSQL).",
    );
    for (const r of p.roles.filter((x) => owners.has(x))) lines.push(`GRANT ${role(r)} TO CURRENT_USER WITH INHERIT TRUE, SET TRUE;`);
  }

  const inScript = new Set(p.roles);
  const memberships = p.roles.flatMap((r) => groupsOf(r).filter((g) => inScript.has(g)).map((g) => [g, r] as const));
  if (memberships.length > 0) {
    lines.push("", "-- Memberships (@memberOf): a member has what its group is granted.");
    for (const [g, r] of memberships) lines.push(`GRANT ${role(g)} TO ${role(r)};`);
  }

  lines.push(
    "",
    p.databaseOwner !== undefined
      ? `-- The database, owned by ${p.databaseOwner.name} (access: owner, no schema). Created only when missing.`
      : "-- The database, owned by the administrator: no grant owns the whole database. Created only when missing.",
    `SELECT ${sqlLiteral(`CREATE DATABASE ${sqlIdent(db)}${p.databaseOwner !== undefined ? ` OWNER ${role(p.databaseOwner)}` : ""}`)}`,
    `  WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = ${sqlLiteral(db)})\\gexec`,
  );
  if (p.databaseOwner !== undefined) lines.push(`ALTER DATABASE ${sqlIdent(db)} OWNER TO ${role(p.databaseOwner)};`);
  lines.push(
    p.roles.length > 0
      ? `-- Only the roles below may connect to ${db}.`
      : `-- No grant.rdb names ${db}: only the administrator may connect to ${db}.`,
    `REVOKE ALL ON DATABASE ${sqlIdent(db)} FROM PUBLIC;`,
  );
  if (p.roles.length > 0) lines.push(`GRANT CONNECT ON DATABASE ${sqlIdent(db)} TO ${p.roles.map(role).join(", ")};`);
  lines.push(
    "",
    `\\connect ${sqlIdent(db)}`,
    "",
    "-- Schemas and their owners. Migrations run as the owner, so it owns what they create.",
  );
  for (const s of p.schemas) {
    const owner = p.schemaOwners.get(s);
    if (owner === undefined) {
      lines.push(`CREATE SCHEMA IF NOT EXISTS ${sqlIdent(s)};`);
    } else {
      lines.push(
        `CREATE SCHEMA IF NOT EXISTS ${sqlIdent(s)} AUTHORIZATION ${role(owner)};`,
        `ALTER SCHEMA ${sqlIdent(s)} OWNER TO ${role(owner)};`,
      );
    }
  }
  lines.push(
    "",
    "-- Nobody holds a privilege on a schema unless a grant below gives it: PostgreSQL gives PUBLIC USAGE on public.",
    ...p.schemas.map((s) => `REVOKE ALL ON SCHEMA ${sqlIdent(s)} FROM PUBLIC;`),
  );

  const ordered = [...p.grants].sort(
    (a, b) => cmp(nodeAddress(a.role), nodeAddress(b.role)) || cmp(a.schema ?? "", b.schema ?? ""),
  );
  for (const g of ordered) {
    if (g.access === RDB_ACCESS_OWNER) continue;
    const schemas = g.schema !== undefined ? [g.schema] : p.schemas;
    const tables = [...(TABLE_PRIVILEGES[g.access] ?? []), ...(g.maintain ? ["MAINTAIN"] : [])];
    const sequences = SEQUENCE_PRIVILEGES[g.access] ?? [];
    const who = role(g.role);
    const on = schemas.map(sqlIdent).join(", ");
    const restricted = tables.filter((t) => APPEND_ONLY_FORBIDDEN.has(t));
    const safe = tables.filter((t) => !APPEND_ONLY_FORBIDDEN.has(t));
    const schemasWithAppendOnly = schemas.filter((s) => (p.appendOnlyBySchema.get(s)?.length ?? 0) > 0);
    lines.push(
      "",
      `-- role.${g.role.subType} ${g.role.name}: grant.rdb ${g.schema !== undefined ? `schema ${g.schema}` : "every schema"}, access ${g.access}${g.maintain ? ", maintain" : ""}.`,
      `GRANT USAGE ON SCHEMA ${on} TO ${who};`,
    );
    if (restricted.length === 0 || schemasWithAppendOnly.length === 0) {
      lines.push(`GRANT ${tables.join(", ")} ON ALL TABLES IN SCHEMA ${on} TO ${who};`);
    } else {
      const plainSchemas = schemas.filter((s) => (p.appendOnlyBySchema.get(s)?.length ?? 0) === 0);
      if (plainSchemas.length > 0) {
        lines.push(`GRANT ${tables.join(", ")} ON ALL TABLES IN SCHEMA ${plainSchemas.map(sqlIdent).join(", ")} TO ${who};`);
      }
      for (const s of schemasWithAppendOnly) {
        const aoTables = p.appendOnlyBySchema.get(s)!;
        if (safe.length > 0) {
          lines.push(`GRANT ${safe.join(", ")} ON ALL TABLES IN SCHEMA ${sqlIdent(s)} TO ${who};`);
        }
        lines.push(
          `-- leave out ${restricted.join(", ")} on append-only table(s) in schema ${s}: ${aoTables.join(", ")}`,
          "DO $$ DECLARE t regclass; BEGIN",
          "  FOR t IN",
          "    SELECT c.oid::regclass FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace",
          `    WHERE n.nspname = ${sqlLiteral(s)} AND c.relkind IN ('r', 'p', 'v', 'm', 'f')`,
          `      AND c.relname NOT IN (${aoTables.map(sqlLiteral).join(", ")})`,
          "  LOOP",
          `    EXECUTE format('GRANT ${restricted.join(", ")} ON TABLE %s TO ${who.replace(/'/g, "''")}', t);`,
          "  END LOOP;",
          "END $$;",
        );
      }
    }
    if (sequences.length > 0) lines.push(`GRANT ${sequences.join(", ")} ON ALL SEQUENCES IN SCHEMA ${on} TO ${who};`);
    // Tables created later: the default privileges of each schema's owner (or the administrator's).
    const byOwner = new Map<MetaData | undefined, string[]>();
    for (const s of schemas) {
      const o = p.schemaOwners.get(s);
      byOwner.set(o, [...(byOwner.get(o) ?? []), s]);
    }
    for (const [owner, ss] of byOwner) {
      const forRole = owner !== undefined ? ` FOR ROLE ${role(owner)}` : "";
      const inSchemas = ss.map(sqlIdent).join(", ");
      lines.push(`ALTER DEFAULT PRIVILEGES${forRole} IN SCHEMA ${inSchemas}`, `  GRANT ${tables.join(", ")} ON TABLES TO ${who};`);
      if (sequences.length > 0) {
        lines.push(`ALTER DEFAULT PRIVILEGES${forRole} IN SCHEMA ${inSchemas}`, `  GRANT ${sequences.join(", ")} ON SEQUENCES TO ${who};`);
      }
    }
  }
  if (p.appendOnlyBySchema.size > 0) {
    lines.push("", "-- Append-only tables (ADR-0074): no non-owner role holds UPDATE, DELETE or TRUNCATE.");
    for (const [s, aoTables] of p.appendOnlyBySchema) {
      const nonOwners = p.roles.filter((r) => r !== p.databaseOwner && r !== p.schemaOwners.get(s));
      const grantees = ["PUBLIC", ...nonOwners.map(role)].join(", ");
      for (const t of aoTables) {
        const qualified = `${sqlIdent(s)}.${sqlIdent(t)}`;
        lines.push(
          "DO $$ BEGIN",
          `  IF to_regclass(${sqlLiteral(qualified)}) IS NOT NULL THEN`,
          `    REVOKE UPDATE, DELETE, TRUNCATE ON TABLE ${qualified} FROM ${grantees};`,
          "  END IF;",
          "END $$;",
        );
      }
    }
  }
  return `${lines.join("\n")}\n`;
}

/**
 * One provisioning script per `resource.rdb` of every system the model deploys, in address
 * order. Names come from {@link namesContract}, which throws its own NamesError on a clash.
 * Throws {@link ProvisioningError} when a database or schema has two owners
 * (ERR_PROVISION_OWNER_AMBIGUOUS) or when a name is longer than PostgreSQL keeps
 * (ERR_PROVISION_NAME_TOO_LONG); each lists every case. A script with a `maintain: true` grant
 * refuses a server older than 17 itself (ERR_PRODUCT_CANNOT), before it changes anything.
 */
export function provisioningSql(
  root: MetaRoot,
  contract: NamesContract = namesContract(root),
  databaseNames?: ReadonlyMap<string, string>,
): ProvisioningScript[] {
  const problems: ProvisioningProblem[] = [];
  const report = (code: string, message: string): void => {
    problems.push({ code, message });
  };
  const plans: Plan[] = [];
  const roleNames = new Map<MetaData, string>();
  for (const cs of contract.systems) {
    // ADR-0039: resolving, the root's effective top-level nodes and the system's children.
    const system = root.children().find((c) => c.resolutionKey() === cs.system);
    if (system === undefined) continue;
    const contractRoles = new Map(cs.roles.map((r) => [r.role, r.name]));
    const contractResources = new Map(cs.resources.map((r) => [r.resource, r]));
    for (const r of system.children().filter((c) => c.type === TYPE_ROLE)) {
      const name = contractRoles.get(nodeAddress(r));
      if (name !== undefined) roleNames.set(r, name);
    }
    for (const resource of system.children().filter((c) => c.type === TYPE_RESOURCE && c.subType === RESOURCE_SUBTYPE_RDB)) {
      const names = contractResources.get(nodeAddress(resource));
      if (names?.database === undefined) continue;
      const override = databaseNames?.get(nodeAddress(resource));
      const effectiveNames = override !== undefined && override.trim() !== "" ? { ...names, database: override } : names;
      plans.push(plan(root, system, resource, effectiveNames, report));
    }
  }

  for (const p of plans) {
    const names = [p.names.database!, ...p.schemas, ...p.roles.map((r) => roleNames.get(r)!)];
    for (const n of new Set(names)) {
      if (Buffer.byteLength(n, "utf8") > POSTGRES_NAME_MAX_BYTES) {
        report(
          ERR_PROVISION_NAME_TOO_LONG,
          `"${n}" (${nodeAddress(p.resource)}) is ${Buffer.byteLength(n, "utf8")} bytes; PostgreSQL keeps ${POSTGRES_NAME_MAX_BYTES} and cuts the rest, so two long names could become one.`,
        );
      }
    }
  }
  if (problems.length > 0) throw new ProvisioningError(problems);
  return plans
    .map((p) => ({
      system: p.system.resolutionKey(),
      resource: nodeAddress(p.resource),
      database: p.names.database!,
      sql: write(p, roleNames),
      logins: p.roles
        .filter((r) => r.subType !== ROLE_SUBTYPE_GROUP)
        .map((r) => ({ role: nodeAddress(r), name: roleNames.get(r)!, ...roleSecretKey(r, p.resource, PASSWORD_OUTPUT) })),
    }))
    .sort((a, b) => cmp(a.resource, b.resource));
}
