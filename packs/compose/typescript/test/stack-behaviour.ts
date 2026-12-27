// What a running test stack is asked to prove, against what the model declares about it
// (stack-model.json). Each check names everything it found wrong at once, and a refusal counts only
// when it is the product's own permission error: SQLSTATE 42501, or Valkey's NOPERM.
// It imports no package, so the `estate` lane runs it on the committed files alone.
import { expect } from "bun:test";
import { readFileSync, readdirSync, existsSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

export interface RdbGrant {
  readonly schema?: string;
  readonly access: string;
  readonly maintain?: boolean;
}
export interface KeyValueGrant {
  /** Empty: every key. */
  readonly keyPrefix: string;
  readonly access: string;
}
export interface StackRole<G> {
  /** As the model writes it: `Parcels.api`. */
  readonly role: string;
  /** Its name in the product. */
  readonly name: string;
  readonly group?: true;
  readonly passwordVariable?: string;
  readonly memberOf: readonly string[];
  readonly grants: readonly G[];
}
export interface StackDatabase {
  readonly service: string;
  readonly name: string;
  readonly schemas: readonly string[];
  readonly materializedViews: readonly { readonly schema: string; readonly name: string; readonly columns: readonly string[] }[];
  readonly roles: readonly StackRole<RdbGrant>[];
}
export interface StackCache {
  readonly service: string;
  readonly resource: string;
  readonly adminVariable: string;
  readonly roles: readonly StackRole<KeyValueGrant>[];
}
export interface StackModel {
  readonly databases: readonly StackDatabase[];
  readonly caches: readonly StackCache[];
  readonly volumes: readonly string[];
}

export interface RunOptions {
  readonly input?: string;
  readonly env?: Record<string, string>;
  /** Return the output of a command that fails instead of throwing. */
  readonly mayFail?: boolean;
}
/** A started stack: how to run a command in its project, its variables and its declarations. */
export interface Stack {
  readonly dir: string;
  /** The platform's unexpressed.md. */
  readonly unexpressed: string;
  readonly project: string;
  readonly vars: Readonly<Record<string, string>>;
  readonly model: StackModel;
  readonly run: (cmd: string, args: readonly string[], options?: RunOptions) => string;
}

const FIXTURES = resolve(import.meta.dir, "../../fixtures");

// ---------------------------------------------------------------------------------------------
// PostgreSQL
// ---------------------------------------------------------------------------------------------

const OK = "00000";
const INSUFFICIENT_PRIVILEGE = "42501";

const sqlAsAdmin = (s: Stack, db: StackDatabase, database: string, sql: string): string =>
  s.run("docker", ["compose", "exec", "-T", db.service, "psql", "-X", "-q", "-At", "-v", "ON_ERROR_STOP=1", "-U", "postgres", "-d", database], { input: sql });

/**
 * psql as a login, with its password. The host is the service's own name: the image trusts
 * 127.0.0.1 and the socket, and asks for a password only on the container's network address.
 */
function sqlAsLogin(s: Stack, db: StackDatabase, role: StackRole<RdbGrant>, sql: string, options: { readonly password?: string; readonly stopOnError?: boolean } = {}): string {
  return s.run(
    "docker",
    ["compose", "exec", "-T", "-e", "PGPASSWORD", db.service, "psql", "-X", "-q", "-At", "-v", `ON_ERROR_STOP=${options.stopOnError === true ? 1 : 0}`, "-h", db.service, "-U", role.name, "-d", db.name],
    { input: sql, env: { PGPASSWORD: options.password ?? s.vars[role.passwordVariable!]! }, mayFail: options.stopOnError !== true },
  );
}

/** Runs each statement as the role, in a transaction rolled back after it: "allowed", "refused" or the other error. */
function tryAs(s: Stack, db: StackDatabase, role: StackRole<RdbGrant>, statements: Readonly<Record<string, string>>): Record<string, string> {
  const what = Object.keys(statements);
  const script = what.map((w, i) => `BEGIN;\n${statements[w]};\n\\echo tried ${i} :SQLSTATE :LAST_ERROR_MESSAGE\nROLLBACK;`).join("\n");
  // A group cannot log in, so the administrator becomes it; every other role connects as itself.
  const out = role.group === true ? sqlAsAdminSession(s, db, `SET SESSION AUTHORIZATION ${role.name};\n${script}`) : sqlAsLogin(s, db, role, script);
  const results: Record<string, string> = {};
  for (const m of out.matchAll(/^tried (\d+) (\S+) ?(.*)$/gm)) {
    results[what[Number(m[1])]!] = m[2] === OK ? "allowed" : m[2] === INSUFFICIENT_PRIVILEGE ? "refused" : `${m[2]} ${m[3]}`;
  }
  if (Object.keys(results).length !== what.length) throw new Error(`${role.name} on ${db.name} did not run every statement:\n${out}`);
  return results;
}

const sqlAsAdminSession = (s: Stack, db: StackDatabase, sql: string): string =>
  s.run("docker", ["compose", "exec", "-T", db.service, "psql", "-X", "-q", "-At", "-U", "postgres", "-d", db.name], { input: sql });

/** The role that owns the whole database: migrations run as it. */
function ownerOf(db: StackDatabase): StackRole<RdbGrant> {
  const owner = db.roles.find((r) => r.grants.some((g) => g.access === "owner" && g.schema === undefined));
  if (owner === undefined) throw new Error(`no role owns ${db.name}`);
  return owner;
}

/** What the role may do, its own grants and those of every group it is in. */
function effectiveGrants<G>(db: { readonly roles: readonly StackRole<G>[] }, role: StackRole<G>): G[] {
  return [...role.grants, ...role.memberOf.flatMap((g) => effectiveGrants(db, db.roles.find((r) => r.name === g)!))];
}

/** Migrations, as the owner: the fixture's files for this database, then a table and a view per schema to try grants on. */
export function migrate(s: Stack, db: StackDatabase): void {
  const owner = ownerOf(db);
  const dir = join(FIXTURES, "migrations", db.name);
  const files = existsSync(dir) ? readdirSync(dir).sort() : [];
  for (const f of files) sqlAsLogin(s, db, owner, readFileSync(join(dir, f), "utf8"), { stopOnError: true });
  for (const schema of db.schemas) {
    sqlAsLogin(
      s, db, owner,
      `CREATE TABLE ${schema}.tried (id serial PRIMARY KEY, n int);\nCREATE MATERIALIZED VIEW ${schema}.tried_view AS SELECT n FROM ${schema}.tried;`,
      { stopOnError: true },
    );
  }
  // Every materialized view the model declares is there, with the model's columns.
  const found = sqlAsAdmin(
    s, db, db.name,
    `SELECT c.relnamespace::regnamespace || '.' || c.relname || ' ' || string_agg(a.attname, ',' ORDER BY a.attnum) FROM pg_class c
       JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 WHERE c.relkind = 'm' AND c.relname <> 'tried_view' GROUP BY c.oid ORDER BY 1;`,
  );
  expect(found.trim().split("\n").filter(Boolean)).toEqual(db.materializedViews.map((v) => `${v.schema}.${v.name} ${v.columns.join(",")}`).sort());
}

/** Every role does what its grants allow, on every schema, and is refused the rest. */
export function databaseGrants(s: Stack, db: StackDatabase): void {
  // The model's roles and no other: one the generator adds or forgets fails here.
  const there = sqlAsAdmin(s, db, "postgres", "SELECT rolname, CASE WHEN rolcanlogin THEN 'login' ELSE 'group' END FROM pg_roles WHERE rolname !~ '^pg_' AND rolname <> 'postgres' ORDER BY 1;");
  expect(there.trim().split("\n")).toEqual(db.roles.map((r) => `${r.name}|${r.group === true ? "group" : "login"}`).sort());

  for (const role of db.roles) {
    const grants = effectiveGrants(db, role);
    const statements: Record<string, string> = {};
    const expected: Record<string, string> = {};
    const add = (what: string, sql: string, allowed: boolean): void => {
      statements[what] = sql;
      expected[what] = allowed ? "allowed" : "refused";
    };
    for (const schema of db.schemas) {
      const here = grants.filter((g) => g.schema === undefined || g.schema === schema);
      for (const g of here) if (!["owner", "readWrite", "read"].includes(g.access)) throw new Error(`grant.rdb access ${g.access} has no check here`);
      const owns = here.some((g) => g.access === "owner");
      const writes = owns || here.some((g) => g.access === "readWrite");
      const reads = writes || here.some((g) => g.access === "read");
      const maintains = owns || here.some((g) => g.maintain === true);
      add(`reads ${schema}`, `SELECT n FROM ${schema}.tried`, reads);
      // With its own id: the default one needs the sequence too, whose refusal would hide a right to insert.
      add(`inserts into ${schema}`, `INSERT INTO ${schema}.tried (id, n) VALUES (0, 1)`, writes);
      add(`updates ${schema}`, `UPDATE ${schema}.tried SET n = 2`, writes);
      add(`deletes from ${schema}`, `DELETE FROM ${schema}.tried`, writes);
      add(`uses a sequence of ${schema}`, `SELECT nextval('${schema}.tried_id_seq')`, writes);
      add(`truncates ${schema}`, `TRUNCATE ${schema}.tried`, owns);
      add(`reads a materialized view of ${schema}`, `SELECT n FROM ${schema}.tried_view`, reads);
      add(`refreshes a materialized view of ${schema}`, `REFRESH MATERIALIZED VIEW ${schema}.tried_view`, maintains);
      add(`creates a table in ${schema}`, `CREATE TABLE ${schema}.made (id int)`, owns);
    }
    add("creates a schema", "CREATE SCHEMA made", grants.some((g) => g.access === "owner" && g.schema === undefined));
    add("creates a role", "CREATE ROLE made", false);
    // One of each at least, or the role proves nothing.
    expect([role.name, ...new Set(Object.values(expected))].sort()).toEqual(["allowed", role.name, "refused"].sort());
    expect({ role: role.name, ...tryAs(s, db, role, statements) }).toEqual({ role: role.name, ...expected });

    if (role.group === true) {
      const login = s.run("docker", ["compose", "exec", "-T", db.service, "psql", "-X", "-U", role.name, "-d", db.name, "-c", "SELECT 1"], { mayFail: true });
      expect(login).toContain(`role "${role.name}" is not permitted to log in`);
    } else {
      expect(sqlAsLogin(s, db, role, "SELECT 1;", { password: "not the password" })).toContain(`password authentication failed for user "${role.name}"`);
    }
  }
}

/** The service that runs the job, its hand-written body, and what the body reads. */
const EXPORT_SERVICE = "manifest-export";
const EXPORT_DATABASE = "parcels_db";

/** The export job's role refreshes the view and reads it; a role with neither grant can do neither. */
export function exportJob(s: Stack, db: StackDatabase): void {
  if (db.name !== EXPORT_DATABASE) return;
  const [view] = db.materializedViews;
  const name = `${view!.schema}.${view!.name}`;
  const role = (n: string): StackRole<RdbGrant> => db.roles.find((r) => r.role === n)!;
  sqlAsLogin(
    s, db, role("Parcels.api"),
    "INSERT INTO app.shipments (id, tracking_number, recipient_name, destination_country) VALUES (gen_random_uuid(), 'QH-1', 'R. Vos', 'NL');",
    { stopOnError: true },
  );
  expect(sqlAsLogin(s, db, role("Parcels.exporter"), `SELECT count(*) FROM ${name};`, { stopOnError: true }).trim()).toBe("0"); // until the job refreshes it
  const job = s.run("docker", ["compose", "run", "--rm", "--no-deps", "-T", EXPORT_SERVICE, "bash", "-s"], { input: readFileSync(join(FIXTURES, "jobs", `${EXPORT_SERVICE}.sh`), "utf8") });
  expect(job.trim()).toBe("QH-1|NL");

  const ungranted = db.roles.filter((r) => !effectiveGrants(db, r).some((g) => g.schema === undefined || g.schema === view!.schema));
  expect(ungranted.length).toBeGreaterThan(0);
  for (const r of ungranted) {
    const tried: Record<string, string> = { role: r.name, ...tryAs(s, db, r, { refresh: `REFRESH MATERIALIZED VIEW ${name}`, read: `SELECT * FROM ${name}` }) };
    expect(tried).toEqual({ role: r.name, refresh: "refused", read: "refused" });
  }
}

// ---------------------------------------------------------------------------------------------
// Valkey
// ---------------------------------------------------------------------------------------------

/** Sends each command to the cache as a user, and returns one reply each. */
function keyValue(s: Stack, cache: StackCache, user: string, password: string, commands: readonly string[]): string[] {
  const out = s.run("docker", ["compose", "exec", "-T", "-e", "REDISCLI_AUTH", cache.service, "valkey-cli", "--user", user, "--no-auth-warning"], {
    input: `${commands.join("\n")}\n`,
    env: { REDISCLI_AUTH: password },
  });
  const replies = out.split("\n").filter((l) => l !== "" && !l.startsWith("AUTH failed"));
  if (replies.length !== commands.length) throw new Error(`${user} on ${cache.service}: ${commands.length} commands, ${replies.length} replies:\n${out}`);
  return replies;
}

/** Every user reads and writes the keys its effective grants (including `@memberOf` groups) name, and is refused the rest. */
export function cacheGrants(s: Stack, cache: StackCache): void {
  const admin = (...commands: string[]): string[] => keyValue(s, cache, "default", s.vars[cache.adminVariable]!, commands);
  const users = cache.roles
    .filter((r) => r.group !== true)
    .map((r) => ({ ...r, grants: effectiveGrants(cache, r) }))
    .filter((r) => r.grants.length > 0);

  const acl = s.run("docker", ["compose", "exec", "-T", "-e", "REDISCLI_AUTH", cache.service, "valkey-cli", "--no-auth-warning", "ACL", "USERS"], { env: { REDISCLI_AUTH: s.vars[cache.adminVariable]! } });
  expect(acl.trim().split("\n").sort()).toEqual(["default", ...users.map((u) => u.name)].sort());

  const OUTSIDE = "no-grant-names-this:tried";
  const prefixes = [...new Set(users.flatMap((u) => u.grants.map((g) => g.keyPrefix)))].sort();
  const keys = [...prefixes.map((p) => `${p}tried`), OUTSIDE];
  expect(admin(...keys.map((k) => `SET ${k} seed`))).toEqual(keys.map(() => "OK"));
  for (const u of users) {
    const commands: string[] = [];
    const expected: Record<string, string> = {};
    const covers = (key: string, access?: string): boolean => u.grants.some((g) => key.startsWith(g.keyPrefix) && (access === undefined || g.access === access));
    for (const g of u.grants) if (!["readWrite", "read"].includes(g.access)) throw new Error(`grant.keyValue access ${g.access} has no check here`);
    for (const key of keys) {
      for (const [command, allowed] of [[`GET ${key}`, covers(key)], [`SET ${key} seed`, covers(key, "readWrite")], [`EXPIRE ${key} 600`, covers(key, "readWrite")]] as const) {
        commands.push(command);
        expected[command] = allowed ? "allowed" : "refused";
      }
    }
    commands.push("CONFIG GET maxmemory");
    expected["CONFIG GET maxmemory"] = "refused";
    expect([...new Set(Object.values(expected))].sort()).toEqual(["allowed", "refused"]);
    const replies = keyValue(s, cache, u.name, s.vars[u.passwordVariable!]!, commands);
    const got = Object.fromEntries(commands.map((c, i) => [c, replies[i]!.startsWith("NOPERM") ? "refused" : ["OK", "seed", "1"].includes(replies[i]!) ? "allowed" : replies[i]!]));
    expect({ user: u.name, ...got }).toEqual({ user: u.name, ...expected });
    expect(keyValue(s, cache, u.name, "not-the-password", ["GET x"])[0]).toStartWith("NOAUTH");
  }
}

// ---------------------------------------------------------------------------------------------
// Running provision.sh again
// ---------------------------------------------------------------------------------------------

const CLUSTER = `
SELECT 'role', r.oid, rolname, rolsuper, rolinherit, rolcreaterole, rolcreatedb, rolcanlogin, rolreplication, rolbypassrls, rolconnlimit, rolvaliduntil FROM pg_roles r WHERE rolname !~ '^pg_' ORDER BY 3;
SELECT 'member', roleid::regrole, member::regrole, grantor::regrole, admin_option, inherit_option, set_option FROM pg_auth_members WHERE roleid::regrole::text !~ '^pg_' ORDER BY 2, 3, 4;
SELECT 'database', oid, datname, datdba::regrole, datacl FROM pg_database ORDER BY 3;
SELECT 'role setting', setdatabase, setrole::regrole, setconfig FROM pg_db_role_setting ORDER BY 2, 3;
SELECT 'setting', name, setting FROM pg_settings WHERE source NOT IN ('default', 'client', 'session') ORDER BY 2;`;
const PER_DATABASE = `
SELECT 'schema', oid, nspname, nspowner::regrole, nspacl FROM pg_namespace WHERE nspname !~ '^(pg_|information_schema)' ORDER BY 3;
SELECT 'relation', oid, relnamespace::regnamespace, relname, relkind, relowner::regrole, relacl FROM pg_class WHERE relnamespace::regnamespace::text !~ '^(pg_|information_schema)' ORDER BY 3, 4;
SELECT 'default privileges', defaclrole::regrole, defaclnamespace::regnamespace, defaclobjtype, defaclacl FROM pg_default_acl ORDER BY 2, 3, 4;`;

/**
 * All that a second run of provision.sh could change: roles, memberships, grants, default privileges,
 * ownership, settings and cache users, and the servers themselves. Passwords are left out of
 * PostgreSQL's part, since setting the same one again stores a new salt: the logins are tried instead.
 */
function state(s: Stack): string[] {
  const lines: string[] = [];
  for (const db of s.model.databases) {
    lines.push(...sqlAsAdmin(s, db, "postgres", CLUSTER).split("\n"), ...sqlAsAdmin(s, db, db.name, PER_DATABASE).split("\n"));
  }
  for (const c of s.model.caches) {
    const acl = (...args: string[]): string => s.run("docker", ["compose", "exec", "-T", "-e", "REDISCLI_AUTH", c.service, ...args], { env: { REDISCLI_AUTH: s.vars[c.adminVariable]! } });
    lines.push(...acl("valkey-cli", "--no-auth-warning", "ACL", "LIST").split("\n").sort(), ...acl("cat", "/data/users.acl").split("\n").sort());
  }
  const servers = [...s.model.databases, ...s.model.caches].map((r) => r.service);
  lines.push(...s.run("docker", ["inspect", "--format", "{{.Name}} {{.Id}} {{.State.StartedAt}}", ...s.run("docker", ["compose", "ps", "--quiet", ...servers]).trim().split("\n")]).split("\n").sort());
  return lines.filter(Boolean);
}

/** provision.sh again, on a database the migrations have filled: it succeeds and changes nothing. */
export function provisionAgain(s: Stack): void {
  const before = state(s);
  for (const db of s.model.databases) for (const r of db.roles) expect(before.some((l) => l.startsWith("role|") && l.includes(`|${r.name}|`))).toBe(true);
  s.run("bash", ["provision.sh"]);
  expect(state(s)).toEqual(before);
  for (const db of s.model.databases) {
    for (const r of db.roles.filter((x) => x.group !== true)) expect(sqlAsLogin(s, db, r, "SELECT current_user;", { stopOnError: true }).trim()).toBe(r.name);
  }
}

// ---------------------------------------------------------------------------------------------
// Volumes
// ---------------------------------------------------------------------------------------------

/**
 * A test stack's volume is memory: what an app writes is shared with every container that has the
 * volume at that moment, and is gone once the last of them stops, so it does not survive a restart of
 * its only container. (The standing compose.yaml's does: live.test.ts.) The file mounts it in each app
 * whose role has a grant on it; a file of the test's own only gives those apps an image that exists.
 * Returns the files the stack then consists of.
 */
export function testVolumes(s: Stack, image: string): string[] {
  const files = ["compose.test.yaml"];
  interface Mount { readonly source: string; readonly target: string; readonly read_only?: boolean }
  const { services } = Bun.YAML.parse(readFileSync(join(s.dir, files[0]!), "utf8")) as { services: Record<string, { volumes?: Mount[]; profiles?: string[] }> };
  for (const volume of s.model.volumes) {
    const users = Object.entries(services).flatMap(([name, { volumes, profiles }]) =>
      (volumes ?? []).filter((m) => m.source === volume).map((m) => ({ name, job: profiles !== undefined, readOnly: m.read_only === true, path: m.target })),
    );
    const writer = users.find((u) => !u.readOnly && !u.job)!;
    const reader = users.find((u) => u.readOnly)!;
    const file = `with-${volume}.yaml`;
    writeFileSync(join(s.dir, file), `services:\n${users.map((u) => `  ${u.name}:\n    image: ${image}\n    tmpfs: ["/data:size=16m"]\n`).join("")}`);
    files.push(file);
    const env = { COMPOSE_FILE: files.join(":") };
    const compose = (...args: string[]): string => s.run("docker", ["compose", ...args], { env });
    const inApp = (script: string): string => compose("exec", "-T", writer.name, "sh", "-c", script).trim();
    compose("up", "-d", "--wait", "--no-deps", writer.name);
    expect(inApp(`echo written by the app > ${writer.path}/file && stat -f -c %T ${writer.path} && df -k ${writer.path} | awk 'END { print $2 }'`)).toBe(`tmpfs\n${2 * 1024 * 1024}`);
    const inReader = ["compose", "run", "--rm", "--no-deps", "-T", reader.name, "sh", "-c"];
    expect(s.run("docker", [...inReader, `cat ${reader.path}/file`], { env }).trim()).toBe("written by the app");
    expect(s.run("docker", [...inReader, `echo changed > ${reader.path}/file`], { env, mayFail: true })).toContain("Read-only file system");
    compose("restart", writer.name);
    expect(inApp(`ls -A ${writer.path}`)).toBe("");
    inApp(`echo again > ${writer.path}/file`);
  }
  return files;
}

/** What Docker still holds of the project: nothing, once it is removed. */
export function leftovers(s: Stack): string[] {
  const label = `label=com.docker.compose.project=${s.project}`;
  return [
    ["ps", "--all", "--filter", label, "--format", "container {{.Names}}"],
    ["volume", "ls", "--filter", label, "--format", "volume {{.Name}}"],
    ["network", "ls", "--filter", label, "--format", "network {{.Name}}"],
  ].flatMap((args) => s.run("docker", args).split("\n").filter(Boolean));
}
