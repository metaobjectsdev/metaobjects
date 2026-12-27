/**
 * `meta verify --db` compares the database's roles, grants, schema owners and MAINTAIN with the
 * model (round 2 design slice 12). On a real PostgreSQL 18 (MAINTAIN exists from 17):
 *
 *   1. A clean estate passes: the administrator provisions what the model grants (hand-written
 *      here, as the delivery pack's provisioning step writes it), `meta migrate --apply` runs as the
 *      owner, and `meta verify --db` reports the schema and the roles in sync. Core never names a
 *      pack (ADR-0069 §2): the pack-side test packs/delivery/typescript/test/provisioning-roles-drift.test.ts
 *      ties the pack's own `provisioningSql` output to this check, on the default `public` schema, on
 *      a schema no grant owns, and on a view MAINTAIN covers.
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
import { MetaDataLoader, type MetaRoot } from "@metaobjectsdev/metadata";
import { checkRoleDrift, roleDriftEstate } from "@metaobjectsdev/migrate-ts";
import { migrateCommand } from "../src/commands/migrate.js";
import { verifyCommand } from "../src/commands/verify.js";
import { pgPoolCloser } from "../src/lib/kysely.js";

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

function appendOnlyEntityNode(system: string, schema: string | undefined) {
  return {
    "object.entity": {
      name: "AuditLog",
      "@appendOnly": true,
      children: [
        { "source.rdb": { "@resource": `${system}.db`, ...(schema !== undefined ? { "@schema": schema } : {}), "@table": "audit_logs" } },
        { "field.long": { name: "id" } },
        { "field.string": { name: "message" } },
        { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
      ],
    },
  };
}

function modelOf(children: readonly object[]) {
  return { "metadata.root": { package: PACKAGE, children } };
}

/** Estate A: the schema `app`, one owner for all of it; the CLI migrates and verifies it. */
const A = names(`Rv${randomBytes(3).toString("hex")}`);
const MODEL = modelOf([
  systemNode(A.system, ["app"], { owner: {}, api: { "@schema": "app" }, reports: { "@schema": "app" } }),
  entityNode(A.system, "app"),
  appendOnlyEntityNode(A.system, "app"),
]);
/** What the provisioning step does for estate A, as the administrator (packs/delivery provisioning.ts writes the same). */
const DATABASE = `${A.sys}_parcels`;
const PROVISION_CLUSTER = `
  CREATE ROLE ${A.owner} LOGIN; CREATE ROLE ${A.api} LOGIN; CREATE ROLE ${A.reports} NOLOGIN; CREATE ROLE ${A.analyst} LOGIN;
  GRANT ${A.reports} TO ${A.analyst};
  CREATE DATABASE ${DATABASE} OWNER ${A.owner};
  REVOKE ALL ON DATABASE ${DATABASE} FROM PUBLIC;
  GRANT CONNECT ON DATABASE ${DATABASE} TO ${A.analyst}, ${A.api}, ${A.owner}, ${A.reports};`;
const PROVISION_DATABASE = `
  CREATE SCHEMA app AUTHORIZATION ${A.owner};
  REVOKE ALL ON SCHEMA app FROM PUBLIC;
  GRANT USAGE ON SCHEMA app TO ${A.api};
  GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA app TO ${A.api};
  GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA app TO ${A.api};
  ALTER DEFAULT PRIVILEGES FOR ROLE ${A.owner} IN SCHEMA app GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ${A.api};
  ALTER DEFAULT PRIVILEGES FOR ROLE ${A.owner} IN SCHEMA app GRANT USAGE, SELECT ON SEQUENCES TO ${A.api};
  GRANT USAGE ON SCHEMA app TO ${A.reports};
  GRANT SELECT, MAINTAIN ON ALL TABLES IN SCHEMA app TO ${A.reports};
  ALTER DEFAULT PRIVILEGES FOR ROLE ${A.owner} IN SCHEMA app GRANT SELECT, MAINTAIN ON TABLES TO ${A.reports};`;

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
  const close = pgPoolCloser(pool);
  try {
    for (const statement of text.split(";").map((t) => t.trim()).filter((t) => t !== "")) await pool.query(statement);
  } finally {
    await close();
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
  const close = pgPoolCloser(pool, () => db.destroy());
  try {
    return await checkRoleDrift(db, estate);
  } finally {
    await close();
  }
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
    await exec("postgres", PROVISION_CLUSTER);
    await exec(DATABASE, PROVISION_DATABASE);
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
    const close = pgPoolCloser(pool);
    try {
      const rows = await pool.query(`SELECT has_table_privilege('${A.stranger}', 'app.parcels', 'SELECT') AS ok`);
      expect(rows.rows[0]?.ok).toBe(true);
    } finally {
      await close();
    }
  }, 60_000);

  test("a member that lost its group is found", async () => {
    // The membership finding needs the member to exist: recreate the analyst without the group.
    await exec(DATABASE, `CREATE ROLE ${A.analyst} LOGIN; GRANT CONNECT ON DATABASE ${DATABASE} TO ${A.analyst};`);
    expect(await readOnlyFindings()).toContain(`roles: role ${A.analyst} is not a member of ${A.reports} (@memberOf).`);
  }, 60_000);

  test("an append-only table has no UPDATE, DELETE or TRUNCATE and verify reports any role that holds one", async () => {
    await exec(DATABASE, `GRANT UPDATE, DELETE, TRUNCATE ON TABLE app.audit_logs TO ${A.api};`);
    const findings = await readOnlyFindings();
    expect(findings).toContain(`roles: role ${A.api} holds UPDATE on app.audit_logs, which is append-only.`);
    expect(findings).toContain(`roles: role ${A.api} holds DELETE on app.audit_logs, which is append-only.`);
    expect(findings).toContain(`roles: role ${A.api} holds TRUNCATE on app.audit_logs, which is append-only.`);
  }, 60_000);
});
