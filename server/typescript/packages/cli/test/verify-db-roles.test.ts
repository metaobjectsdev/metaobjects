/**
 * `meta verify --db` compares the database's roles, grants, schema owners and MAINTAIN with the
 * model (round 2 design slice 12). On a real PostgreSQL 18 (MAINTAIN exists from 17):
 *
 *   1. A clean estate passes: the administrator runs the delivery pack's own `provisioningSql` for
 *      the model, `meta migrate --apply` runs as the owner, and `meta verify --db` reports the
 *      schema and the roles in sync. So do an estate on the default `public` schema and one with a
 *      schema no grant owns, each provisioned the same way, and a materialized view MAINTAIN covers.
 *   2. Drift is found: each change below is a finding that fails the run, named.
 *   3. The comparison changes nothing: it runs on a connection that refuses every write.
 *
 * The database runs in a throwaway container: data on a capped tmpfs at the image's VOLUME,
 * fsync, synchronous_commit and full_page_writes off, a port picked at run time, removed when the
 * run ends. Without Docker the test is skipped, saying so.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Kysely, PostgresDialect } from "kysely";
import { Pool } from "pg";
import { InMemoryStringSource, MetaDataLoader, composeRegistry, coreProviders, type MetaRoot } from "@metaobjectsdev/metadata";
import { provider as deliveryProvider, provisioningSql } from "@metaobjectsdev/pack-delivery";
import { checkRoleDrift, roleDriftEstate } from "@metaobjectsdev/migrate-ts";
import { migrateCommand } from "../src/commands/migrate.js";
import { verifyCommand } from "../src/commands/verify.js";

const IMAGE = "postgres:18";
const DATA_DIR = "/var/lib/postgresql";
const dockerUp = spawnSync("docker", ["info"], { stdio: "ignore", timeout: 20_000 }).status === 0;
if (!dockerUp) console.warn("verify-db-roles: SKIPPED, Docker is not available here.");

const PACKAGE = "acme::parcels";

/** One estate's names: a system whose roles are `<system>_<role>` in the one server. */
function names(system: string) {
  const sys = system.toLowerCase();
  return { system, sys, owner: `${sys}_migrator`, api: `${sys}_api`, reports: `${sys}_reports`, analyst: `${sys}_analyst`, stranger: `${sys}_stranger` };
}

/** The model's system: an owner, a writer, a role that reads and refreshes, and a member of a group. */
function systemNode(system: string, resourceSchemas: readonly string[] | undefined, grants: { owner: object; api: object; reports: object }) {
  return {
    "system.software": {
      name: system,
      children: [
        { "resource.rdb": { name: "db", ...(resourceSchemas !== undefined ? { "@schemas": resourceSchemas } : {}) } },
        { "role.service": { name: "migrator", children: [{ "grant.rdb": { "@resource": "db", "@access": "owner", ...grants.owner } }] } },
        { "role.service": { name: "api", children: [{ "grant.rdb": { "@resource": "db", "@access": "readWrite", ...grants.api } }] } },
        { "role.group": { name: "reports", children: [{ "grant.rdb": { "@resource": "db", "@access": "read", "@maintain": true, ...grants.reports } }] } },
        { "role.user": { name: "analyst", "@memberOf": ["reports"] } },
        { "app.service": { name: "api", "@runsAs": "api" } },
      ],
    },
  };
}

function entityNode(system: string, schema: string | undefined) {
  return {
    "object.entity": {
      name: "Parcel",
      children: [
        { "source.rdb": { "@resource": `${system}.db`, ...(schema !== undefined ? { "@schema": schema } : {}), "@table": "parcels" } },
        { "field.long": { name: "id" } },
        { "field.string": { name: "trackingNumber" } },
        { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
      ],
    },
  };
}

function modelOf(children: readonly object[]) {
  return { "metadata.root": { package: PACKAGE, children } };
}

/** What a deployment adds so the delivery pack's provisioning writes this system's script. */
function deployment(system: string): object[] {
  return [
    { "organization.company": { name: "Acme" } },
    { "environment.stage": { name: "Production", "@owner": `${PACKAGE}::Acme`, "@purpose": "production" } },
    { "location.jurisdiction": { name: "EU", "@countries": ["FR"], children: [{ "location.region": { name: "EuWest", children: [{ "location.zone": { name: "a" } }] } }] } },
    { "deployment.system": { name: "prod", "@system": `${PACKAGE}::${system}`, "@environment": "Production", "@locations": ["EU.EuWest"] } },
  ];
}

/** Estate A: the schema `app`, one owner for all of it; the CLI migrates and verifies it. */
const A = names(`Rv${randomBytes(3).toString("hex")}`);
const MODEL = modelOf([
  systemNode(A.system, ["app"], { owner: {}, api: { "@schema": "app" }, reports: { "@schema": "app" } }),
  entityNode(A.system, "app"),
]);
/** Estate B: the default `public` schema, which PostgreSQL gives PUBLIC USAGE on. */
const B = names(`Rw${randomBytes(3).toString("hex")}`);
const MODEL_B = modelOf([systemNode(B.system, undefined, { owner: {}, api: {}, reports: {} }), entityNode(B.system, undefined)]);
/** Estate C: schema `app` owned by the migrator, and schema `extra`, which no grant owns (the administrator does). */
const C = names(`Rx${randomBytes(3).toString("hex")}`);
const MODEL_C = modelOf([
  systemNode(C.system, ["app", "extra"], { owner: { "@schema": "app" }, api: { "@schema": "extra" }, reports: { "@schema": "extra" } }),
  entityNode(C.system, "app"),
]);

let DATABASE = "";

let container: string | undefined;
let port = "";
const dirs: string[] = [];

function removeContainer(): void {
  if (container !== undefined) spawnSync("docker", ["rm", "-f", "-v", container], { stdio: "ignore", timeout: 60_000 });
  container = undefined;
}
process.on("exit", removeContainer);

const url = (db: string, user = "postgres"): string => `postgres://${user}:x@127.0.0.1:${port}/${db}`;

/** Runs each statement on its own (CREATE DATABASE refuses a multi-statement block). */
async function exec(db: string, text: string, user = "postgres"): Promise<void> {
  const pool = new Pool({ connectionString: url(db, user) });
  try {
    for (const statement of text.split(";").map((t) => t.trim()).filter((t) => t !== "")) await pool.query(statement);
  } finally {
    await pool.end();
  }
}

async function capture(fn: () => Promise<number>): Promise<{ code: number; out: string }> {
  const lines: string[] = [];
  const log = console.log;
  const err = console.error;
  const warn = console.warn;
  const keep = (...a: unknown[]): void => {
    lines.push(a.map(String).join(" "));
  };
  console.log = keep;
  console.error = keep;
  console.warn = keep;
  try {
    const code = await fn();
    return { code, out: lines.join("\n") };
  } finally {
    console.log = log;
    console.error = err;
    console.warn = warn;
  }
}

async function project(): Promise<string> {
  const root = await mkdtemp(join(process.env["DEV_SCRATCH"] ?? tmpdir(), "verify-db-roles-"));
  dirs.push(root);
  await mkdir(join(root, "metaobjects"), { recursive: true });
  await writeFile(join(root, "metaobjects", "meta.parcels.json"), JSON.stringify(MODEL), "utf8");
  await mkdir(join(root, ".metaobjects"), { recursive: true });
  await writeFile(join(root, ".metaobjects", "config.json"), JSON.stringify({ schema_version: 1 }), "utf8");
  return root;
}

/** checkRoleDrift on a connection that refuses every write. */
async function readOnlyFindings(model: object = MODEL, database: string = DATABASE): Promise<string[]> {
  const result = await MetaDataLoader.fromString(JSON.stringify(model), "json");
  if (result.errors.length > 0) throw new Error(result.errors.map((e) => e.message).join("\n"));
  const estate = roleDriftEstate(result.root as MetaRoot);
  if (estate === undefined) throw new Error("the model declares no roles on its database");
  const pool = new Pool({ connectionString: url(database), options: "-c default_transaction_read_only=on" });
  const db = new Kysely<Record<string, unknown>>({ dialect: new PostgresDialect({ pool }) });
  try {
    return await checkRoleDrift(db, estate);
  } finally {
    await db.destroy();
  }
}

/** Runs the delivery pack's provisioning script for the model, as the administrator, with psql in the container. */
async function provision(model: { "metadata.root": { children: readonly object[] } }, system: string): Promise<string> {
  const children = [...model["metadata.root"].children, ...deployment(system)];
  const loaded = await new MetaDataLoader({ registry: composeRegistry([...coreProviders, deliveryProvider]), strict: true }).load([
    new InMemoryStringSource(JSON.stringify(modelOf(children)), { id: "estate.json", format: "json" }),
  ]);
  if (loaded.errors.length > 0) throw new Error(loaded.errors.map((e) => e.message).join("\n"));
  const scripts = provisioningSql(loaded.root as MetaRoot);
  if (scripts.length !== 1) throw new Error(`expected one provisioning script, got ${scripts.length}`);
  const run = spawnSync("docker", ["exec", "-i", container!, "psql", "-X", "-q", "-v", "ON_ERROR_STOP=1", "-U", "postgres", "-d", "postgres"], {
    input: scripts[0]!.sql,
    encoding: "utf8",
    timeout: 60_000,
  });
  if (run.status !== 0) throw new Error(`provisioning ${system} failed:\n${run.stderr}\n${scripts[0]!.sql}`);
  return scripts[0]!.database;
}

describe.skipIf(!dockerUp)("meta verify --db — roles, grants, schema owners and MAINTAIN", () => {
  let root = "";

  beforeAll(async () => {
    const name = `mo-cli-verify-db-roles-${randomBytes(4).toString("hex")}`;
    const run = spawnSync(
      "docker",
      [
        "run", "-d", "--rm", "--name", name,
        "--tmpfs", `${DATA_DIR}:rw,size=2g`,
        "-e", "POSTGRES_HOST_AUTH_METHOD=trust",
        "-p", "127.0.0.1::5432",
        IMAGE, "-c", "fsync=off", "-c", "synchronous_commit=off", "-c", "full_page_writes=off",
      ],
      { encoding: "utf8", timeout: 180_000 },
    );
    if (run.status !== 0) throw new Error(`docker run ${IMAGE} failed: ${run.stderr}`);
    container = name;
    port = (spawnSync("docker", ["port", name, "5432/tcp"], { encoding: "utf8" }).stdout.trim().split("\n")[0] ?? "").split(":").pop() ?? "";
    const deadline = Date.now() + 90_000;
    for (;;) {
      const logs = spawnSync("docker", ["logs", name], { encoding: "utf8" });
      if (`${logs.stdout}${logs.stderr}`.includes("PostgreSQL init process complete")) {
        try {
          await exec("postgres", "SELECT 1");
          break;
        } catch {
          // the real server is still starting
        }
      }
      if (Date.now() > deadline) throw new Error(`${IMAGE} did not start: ${logs.stdout}${logs.stderr}`);
      await Bun.sleep(250);
    }
    DATABASE = await provision(MODEL, A.system);
    root = await project();
    // The migration runs as the owner (P1b), so the owner owns the table and its sequence.
    const migrated = await capture(() => migrateCommand(["--db", url(DATABASE, A.owner), "--slug", "init", "--apply"], root));
    if (migrated.code !== 0) throw new Error(`meta migrate --apply failed:\n${migrated.out}`);
    // A materialized view the owner creates later: MAINTAIN reaches it through the default privileges.
    await exec(DATABASE, "CREATE MATERIALIZED VIEW app.parcel_totals AS SELECT count(*) AS total FROM app.parcels", A.owner);
  }, 240_000);

  afterAll(async () => {
    removeContainer();
    for (const d of dirs) await rm(d, { recursive: true, force: true });
  });

  test("a clean estate passes", async () => {
    expect(await readOnlyFindings()).toEqual([]);
    const clean = await capture(() => verifyCommand(["--db", url(DATABASE)], root));
    expect(clean.out).not.toContain("roles:");
    expect(clean.out).toContain("schema in sync");
    expect(clean.code).toBe(0);
  }, 60_000);

  test("drift is found, each change named, and the run fails", async () => {
    await exec(
      DATABASE,
      `REVOKE INSERT ON app.parcels FROM ${A.api};
       REVOKE MAINTAIN ON app.parcels FROM ${A.reports};
       REVOKE MAINTAIN ON app.parcel_totals FROM ${A.reports};
       GRANT UPDATE ON app.parcels TO ${A.reports};
       CREATE ROLE ${A.stranger} LOGIN;
       GRANT SELECT ON app.parcels TO ${A.stranger};
       REVOKE ${A.reports} FROM ${A.analyst};
       ALTER ROLE ${A.reports} LOGIN;
       GRANT CONNECT ON DATABASE ${DATABASE} TO PUBLIC;
       ALTER DEFAULT PRIVILEGES FOR ROLE ${A.owner} IN SCHEMA app REVOKE DELETE ON TABLES FROM ${A.api};
       REVOKE CONNECT ON DATABASE ${DATABASE} FROM ${A.analyst};
       DROP ROLE ${A.analyst};
       ALTER SCHEMA app OWNER TO ${A.api};`,
    );
    const findings = await readOnlyFindings();
    const expected = [
      `roles: role ${A.analyst} (role.user acme::parcels::${A.system}.analyst) does not exist.`,
      `roles: role ${A.reports} (role.group acme::parcels::${A.system}.reports) can log in; a group cannot.`,
      `roles: PUBLIC holds CONNECT on database ${DATABASE}, which the model does not grant.`,
      `roles: schema app is owned by ${A.api}; the model's owner is ${A.owner}.`,
      `roles: role ${A.api} lacks INSERT on app.parcels (grant.rdb access readWrite).`,
      `roles: role ${A.reports} lacks MAINTAIN on app.parcels (grant.rdb access read, maintain).`,
      `roles: role ${A.reports} lacks MAINTAIN on app.parcel_totals (grant.rdb access read, maintain).`,
      `roles: role ${A.api} lacks default DELETE on tables ${A.owner} creates in schema app (grant.rdb access readWrite).`,
      `roles: role ${A.reports} holds UPDATE on app.parcels, which the model does not grant.`,
      `roles: role ${A.stranger}, which the model does not name, holds SELECT on app.parcels, which the model does not grant.`,
    ];
    for (const line of expected) expect(findings).toContain(line);

    const drifted = await capture(() => verifyCommand(["--db", url(DATABASE)], root));
    for (const line of expected) expect(drifted.out).toContain(line);
    expect(drifted.code).toBe(1);

    // The comparison changed nothing: the extra role is still there, and still holds its grant.
    const pool = new Pool({ connectionString: url(DATABASE) });
    try {
      const rows = await pool.query(`SELECT has_table_privilege('${A.stranger}', 'app.parcels', 'SELECT') AS ok`);
      expect(rows.rows[0]?.ok).toBe(true);
    } finally {
      await pool.end();
    }
  }, 60_000);

  test("a member that lost its group is found", async () => {
    // The membership finding needs the member to exist: recreate the analyst without the group.
    await exec(DATABASE, `CREATE ROLE ${A.analyst} LOGIN; GRANT CONNECT ON DATABASE ${DATABASE} TO ${A.analyst};`);
    expect(await readOnlyFindings()).toContain(`roles: role ${A.analyst} is not a member of ${A.reports} (@memberOf).`);
  }, 60_000);

  test("an estate on the default public schema, provisioned by the pack, passes; PUBLIC's USAGE on it is drift", async () => {
    const db = await provision(MODEL_B, B.system);
    await exec(
      db,
      `CREATE TABLE public.parcels (id serial PRIMARY KEY, tracking text);
       CREATE MATERIALIZED VIEW public.parcel_totals AS SELECT count(*) AS total FROM public.parcels`,
      B.owner,
    );
    expect(await readOnlyFindings(MODEL_B, db)).toEqual([]);
    await exec(db, "GRANT USAGE ON SCHEMA public TO PUBLIC");
    expect(await readOnlyFindings(MODEL_B, db)).toContain("roles: PUBLIC holds USAGE on schema public, which the model does not grant.");
  }, 60_000);

  test("a schema no grant owns, provisioned by the pack, passes; PUBLIC's USAGE on it is drift", async () => {
    const db = await provision(MODEL_C, C.system);
    await exec(db, "CREATE TABLE app.parcels (id serial PRIMARY KEY, tracking text)", C.owner);
    // The administrator owns `extra`, so its tables take the default privileges of the administrator.
    await exec(db, "CREATE TABLE extra.notes (id serial PRIMARY KEY, body text)");
    expect(await readOnlyFindings(MODEL_C, db)).toEqual([]);
    await exec(db, "GRANT USAGE ON SCHEMA extra TO PUBLIC");
    expect(await readOnlyFindings(MODEL_C, db)).toContain("roles: PUBLIC holds USAGE on schema extra, which the model does not grant.");
  }, 60_000);
});
