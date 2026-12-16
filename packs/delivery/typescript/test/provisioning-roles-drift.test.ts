// The delivery pack's own provisioning script, run on a real PostgreSQL 18, against the check
// `meta verify --db` makes of roles, grants, schema owners and MAINTAIN (`checkRoleDrift`, round 2
// design slice 12). Core never names a pack (ADR-0069 §2), so the tie between the two lives here:
// what `provisioningSql` writes is, by the check's reading of the same model, a clean estate.
//
//   1. A clean estate reads as in sync: the default `public` schema (no @schemas, no @schema), a
//      schema no grant owns (the administrator owns it), and a schema with a table, a view and a
//      materialized view that MAINTAIN covers.
//   2. One drift per estate is found, named: PUBLIC's USAGE re-granted on a schema, MAINTAIN
//      revoked from the materialized view.
//
// The database runs in a throwaway container: data on a capped tmpfs at the image's VOLUME,
// fsync, synchronous_commit and full_page_writes off, a port picked at run time, removed when the
// run ends. Without Docker the file is skipped, saying so.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { Kysely, PostgresDialect } from "kysely";
import { Pool } from "pg";
import { InMemoryStringSource, MetaDataLoader, composeRegistry, coreProviders, type MetaRoot } from "@metaobjectsdev/metadata";
import { checkRoleDrift, roleDriftEstate } from "@metaobjectsdev/migrate-ts";
import { provider as deliveryProvider, provisioningSql } from "../src/index.js";

const IMAGE = "postgres:18";
const DATA_DIR = "/var/lib/postgresql";
const dockerUp = spawnSync("docker", ["info"], { stdio: "ignore", timeout: 20_000 }).status === 0;
if (!dockerUp) console.warn("provisioning-roles-drift: SKIPPED, Docker is not available here.");

const PACKAGE = "acme::parcels";

interface Estate {
  readonly system: string;
  readonly model: object;
  readonly owner: string;
  readonly reports: string;
  readonly database: string;
}

/**
 * One estate: a system whose roles are `<system>_<role>`: an owner, a writer, a group that reads
 * and refreshes, and a member of it. `resourceSchemas` is the resource's @schemas (absent: the
 * schemas its grants and sources name, and `public` when none does); `schemas` says where each
 * grant lands and where the entity's table lives.
 */
function estate(prefix: string, resourceSchemas: readonly string[] | undefined, schemas: { owner?: string; api?: string; reports?: string; table?: string }): Estate {
  const system = `${prefix}${randomBytes(3).toString("hex")}`;
  const sys = system.toLowerCase();
  const at = (schema: string | undefined): object => (schema !== undefined ? { "@schema": schema } : {});
  const model = {
    "metadata.root": {
      package: PACKAGE,
      children: [
        {
          "system.software": {
            name: system,
            children: [
              { "resource.rdb": { name: "db", ...(resourceSchemas !== undefined ? { "@schemas": resourceSchemas } : {}) } },
              { "role.service": { name: "migrator", children: [{ "grant.rdb": { "@resource": "db", "@access": "owner", ...at(schemas.owner) } }] } },
              { "role.service": { name: "api", children: [{ "grant.rdb": { "@resource": "db", "@access": "readWrite", ...at(schemas.api) } }] } },
              { "role.group": { name: "reports", children: [{ "grant.rdb": { "@resource": "db", "@access": "read", "@maintain": true, ...at(schemas.reports) } }] } },
              { "role.user": { name: "analyst", "@memberOf": ["reports"] } },
              { "app.service": { name: "api", "@runsAs": "api" } },
            ],
          },
        },
        {
          "object.entity": {
            name: "Parcel",
            children: [
              { "source.rdb": { "@resource": `${system}.db`, ...at(schemas.table), "@table": "parcels" } },
              { "field.long": { name: "id" } },
              { "field.string": { name: "trackingNumber" } },
              { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
            ],
          },
        },
        // What a deployment adds so the pack's provisioning writes this system's script.
        { "organization.company": { name: "Acme" } },
        { "environment.stage": { name: "Production", "@owner": `${PACKAGE}::Acme`, "@purpose": "production" } },
        { "location.jurisdiction": { name: "EU", "@countries": ["FR"], children: [{ "location.region": { name: "EuWest", children: [{ "location.zone": { name: "a" } }] } }] } },
        { "deployment.system": { name: "prod", "@system": `${PACKAGE}::${system}`, "@environment": "Production", "@locations": ["EU.EuWest"] } },
      ],
    },
  };
  return { system, model, owner: `${sys}_migrator`, reports: `${sys}_reports`, database: "" };
}

const PUBLIC = estate("Rp", undefined, {});
const EXTRA = estate("Rq", ["app", "extra"], { owner: "app", api: "extra", reports: "extra", table: "app" });
const VIEWS = estate("Rr", ["app"], { api: "app", reports: "app", table: "app" });

let container: string | undefined;
let port = "";

function removeContainer(): void {
  if (container !== undefined) spawnSync("docker", ["rm", "-f", "-v", container], { stdio: "ignore", timeout: 60_000 });
  container = undefined;
}
process.on("exit", removeContainer);

const url = (db: string, user = "postgres"): string => `postgres://${user}:x@127.0.0.1:${port}/${db}`;

async function exec(db: string, text: string, user = "postgres"): Promise<void> {
  const pool = new Pool({ connectionString: url(db, user) });
  try {
    for (const statement of text.split(";").map((t) => t.trim()).filter((t) => t !== "")) await pool.query(statement);
  } finally {
    await pool.end();
  }
}

async function load(model: object): Promise<MetaRoot> {
  const loaded = await new MetaDataLoader({ registry: composeRegistry([...coreProviders, deliveryProvider]), strict: true }).load([
    new InMemoryStringSource(JSON.stringify(model), { id: "estate.json", format: "json" }),
  ]);
  if (loaded.errors.length > 0) throw new Error(loaded.errors.map((e) => e.message).join("\n"));
  return loaded.root as MetaRoot;
}

/** Runs the pack's provisioning script for the estate as the administrator, with psql in the container; returns its database. */
async function provision(e: Estate): Promise<string> {
  const scripts = provisioningSql(await load(e.model));
  if (scripts.length !== 1) throw new Error(`expected one provisioning script, got ${scripts.length}`);
  const run = spawnSync("docker", ["exec", "-i", container!, "psql", "-X", "-q", "-v", "ON_ERROR_STOP=1", "-U", "postgres", "-d", "postgres"], {
    input: scripts[0]!.sql,
    encoding: "utf8",
    timeout: 60_000,
  });
  if (run.status !== 0) throw new Error(`provisioning ${e.system} failed:\n${run.stderr}\n${scripts[0]!.sql}`);
  return scripts[0]!.database;
}

/** checkRoleDrift on a connection that refuses every write. */
async function findings(e: Estate, database: string): Promise<string[]> {
  const estate = roleDriftEstate(await load(e.model));
  if (estate === undefined) throw new Error("the model declares no roles on its database");
  const pool = new Pool({ connectionString: url(database), options: "-c default_transaction_read_only=on" });
  const db = new Kysely<Record<string, unknown>>({ dialect: new PostgresDialect({ pool }) });
  try {
    return await checkRoleDrift(db, estate);
  } finally {
    await db.destroy();
  }
}

describe.skipIf(!dockerUp)("the delivery pack's provisioning, read by the roles check of meta verify --db", () => {
  beforeAll(async () => {
    const name = `mo-pack-delivery-roles-drift-${randomBytes(4).toString("hex")}`;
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
  }, 240_000);

  afterAll(removeContainer);

  test("the default public schema: clean after provisioning; PUBLIC's USAGE re-granted is drift", async () => {
    const db = await provision(PUBLIC);
    await exec(db, "CREATE TABLE public.parcels (id serial PRIMARY KEY, tracking text)", PUBLIC.owner);
    expect(await findings(PUBLIC, db)).toEqual([]);
    await exec(db, "GRANT USAGE ON SCHEMA public TO PUBLIC");
    expect(await findings(PUBLIC, db)).toContain("roles: PUBLIC holds USAGE on schema public, which the model does not grant.");
  }, 60_000);

  test("a schema no grant owns: clean after provisioning; PUBLIC's USAGE re-granted is drift", async () => {
    const db = await provision(EXTRA);
    await exec(db, "CREATE TABLE app.parcels (id serial PRIMARY KEY, tracking text)", EXTRA.owner);
    // The administrator owns `extra`, so its tables take the default privileges of the administrator.
    await exec(db, "CREATE TABLE extra.notes (id serial PRIMARY KEY, body text)");
    expect(await findings(EXTRA, db)).toEqual([]);
    await exec(db, "GRANT USAGE ON SCHEMA extra TO PUBLIC");
    expect(await findings(EXTRA, db)).toContain("roles: PUBLIC holds USAGE on schema extra, which the model does not grant.");
  }, 60_000);

  test("a view and a materialized view MAINTAIN covers: clean after provisioning; MAINTAIN revoked is drift", async () => {
    const db = await provision(VIEWS);
    await exec(
      db,
      `CREATE TABLE app.parcels (id serial PRIMARY KEY, tracking text);
       CREATE VIEW app.parcel_list AS SELECT id, tracking FROM app.parcels;
       CREATE MATERIALIZED VIEW app.parcel_totals AS SELECT count(*) AS total FROM app.parcels`,
      VIEWS.owner,
    );
    expect(await findings(VIEWS, db)).toEqual([]);
    await exec(db, `REVOKE MAINTAIN ON app.parcel_totals FROM ${VIEWS.reports}`);
    expect(await findings(VIEWS, db)).toContain(`roles: role ${VIEWS.reports} lacks MAINTAIN on app.parcel_totals (grant.rdb access read, maintain).`);
  }, 60_000);
});
