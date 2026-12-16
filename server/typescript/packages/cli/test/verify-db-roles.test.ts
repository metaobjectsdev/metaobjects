/**
 * `meta verify --db` compares the database's roles, grants, schema owners and MAINTAIN with the
 * model (round 2 design slice 12). On a real PostgreSQL 18 (MAINTAIN exists from 17):
 *
 *   1. A clean estate passes: the administrator provisions what the model grants, as the delivery
 *      pack's provisioning step writes it, `meta migrate --apply` runs as the owner, and
 *      `meta verify --db` reports the schema and the roles in sync.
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

const IMAGE = "postgres:18";
const DATA_DIR = "/var/lib/postgresql";
const dockerUp = spawnSync("docker", ["info"], { stdio: "ignore", timeout: 20_000 }).status === 0;
if (!dockerUp) console.warn("verify-db-roles: SKIPPED, Docker is not available here.");

const SYSTEM = `Rv${randomBytes(3).toString("hex")}`;
const sys = SYSTEM.toLowerCase();
const OWNER = `${sys}_migrator`;
const API = `${sys}_api`;
const REPORTS = `${sys}_reports`;
const ANALYST = `${sys}_analyst`;
const DATABASE = "parcels";

/** The model: an owner, a writer, a group that reads and refreshes, and a member of the group. */
const MODEL = {
  "metadata.root": {
    package: "acme::parcels",
    children: [
      {
        "system.software": {
          name: SYSTEM,
          children: [
            { "resource.rdb": { name: "db", "@schemas": ["app"] } },
            { "role.service": { name: "migrator", children: [{ "grant.rdb": { "@resource": "db", "@access": "owner" } }] } },
            { "role.service": { name: "api", children: [{ "grant.rdb": { "@resource": "db", "@schema": "app", "@access": "readWrite" } }] } },
            {
              "role.group": {
                name: "reports",
                children: [{ "grant.rdb": { "@resource": "db", "@schema": "app", "@access": "read", "@maintain": true } }],
              },
            },
            { "role.user": { name: "analyst", "@memberOf": ["reports"] } },
          ],
        },
      },
      {
        "object.entity": {
          name: "Parcel",
          children: [
            { "source.rdb": { "@resource": `${SYSTEM}.db`, "@schema": "app", "@table": "parcels" } },
            { "field.long": { name: "id" } },
            { "field.string": { name: "trackingNumber" } },
            { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
          ],
        },
      },
    ],
  },
};

/** What the provisioning step does for this model, as the administrator (packs/delivery provisioning.ts). */
const PROVISION_CLUSTER = `
  CREATE ROLE ${OWNER} LOGIN; CREATE ROLE ${API} LOGIN; CREATE ROLE ${REPORTS} NOLOGIN; CREATE ROLE ${ANALYST} LOGIN;
  GRANT ${REPORTS} TO ${ANALYST};
  CREATE DATABASE ${DATABASE} OWNER ${OWNER};
  REVOKE ALL ON DATABASE ${DATABASE} FROM PUBLIC;
  GRANT CONNECT ON DATABASE ${DATABASE} TO ${ANALYST}, ${API}, ${OWNER}, ${REPORTS};`;
const PROVISION_DATABASE = `
  CREATE SCHEMA app AUTHORIZATION ${OWNER};
  GRANT USAGE ON SCHEMA app TO ${API};
  GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA app TO ${API};
  GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA app TO ${API};
  ALTER DEFAULT PRIVILEGES FOR ROLE ${OWNER} IN SCHEMA app GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ${API};
  ALTER DEFAULT PRIVILEGES FOR ROLE ${OWNER} IN SCHEMA app GRANT USAGE, SELECT ON SEQUENCES TO ${API};
  GRANT USAGE ON SCHEMA app TO ${REPORTS};
  GRANT SELECT, MAINTAIN ON ALL TABLES IN SCHEMA app TO ${REPORTS};
  ALTER DEFAULT PRIVILEGES FOR ROLE ${OWNER} IN SCHEMA app GRANT SELECT, MAINTAIN ON TABLES TO ${REPORTS};`;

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
async function readOnlyFindings(): Promise<string[]> {
  const result = await MetaDataLoader.fromString(JSON.stringify(MODEL), "json");
  if (result.errors.length > 0) throw new Error(result.errors.map((e) => e.message).join("\n"));
  const estate = roleDriftEstate(result.root as MetaRoot);
  if (estate === undefined) throw new Error("the model declares no roles on its database");
  const pool = new Pool({ connectionString: url(DATABASE), options: "-c default_transaction_read_only=on" });
  const db = new Kysely<Record<string, unknown>>({ dialect: new PostgresDialect({ pool }) });
  try {
    return await checkRoleDrift(db, estate);
  } finally {
    await db.destroy();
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
    const migrated = await capture(() => migrateCommand(["--db", url(DATABASE, OWNER), "--slug", "init", "--apply"], root));
    if (migrated.code !== 0) throw new Error(`meta migrate --apply failed:\n${migrated.out}`);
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
      `REVOKE INSERT ON app.parcels FROM ${API};
       REVOKE MAINTAIN ON app.parcels FROM ${REPORTS};
       GRANT UPDATE ON app.parcels TO ${REPORTS};
       CREATE ROLE ${sys}_stranger LOGIN;
       GRANT SELECT ON app.parcels TO ${sys}_stranger;
       REVOKE ${REPORTS} FROM ${ANALYST};
       ALTER ROLE ${REPORTS} LOGIN;
       GRANT CONNECT ON DATABASE ${DATABASE} TO PUBLIC;
       ALTER DEFAULT PRIVILEGES FOR ROLE ${OWNER} IN SCHEMA app REVOKE DELETE ON TABLES FROM ${API};
       REVOKE CONNECT ON DATABASE ${DATABASE} FROM ${ANALYST};
       DROP ROLE ${ANALYST};
       ALTER SCHEMA app OWNER TO ${API};`,
    );
    const findings = await readOnlyFindings();
    const expected = [
      `roles: role ${ANALYST} (role.user acme::parcels::${SYSTEM}.analyst) does not exist.`,
      `roles: role ${REPORTS} (role.group acme::parcels::${SYSTEM}.reports) can log in; a group cannot.`,
      `roles: PUBLIC holds CONNECT on database ${DATABASE}, which the model does not grant.`,
      `roles: schema app is owned by ${API}; the model's owner is ${OWNER}.`,
      `roles: role ${API} lacks INSERT on app.parcels (grant.rdb access readWrite).`,
      `roles: role ${REPORTS} lacks MAINTAIN on app.parcels (grant.rdb access read, maintain).`,
      `roles: role ${API} lacks default DELETE on tables ${OWNER} creates in schema app (grant.rdb access readWrite).`,
      `roles: role ${REPORTS} holds UPDATE on app.parcels, which the model does not grant.`,
      `roles: role ${sys}_stranger, which the model does not name, holds SELECT on app.parcels, which the model does not grant.`,
    ];
    for (const line of expected) expect(findings).toContain(line);

    const drifted = await capture(() => verifyCommand(["--db", url(DATABASE)], root));
    for (const line of expected) expect(drifted.out).toContain(line);
    expect(drifted.code).toBe(1);

    // The comparison changed nothing: the extra role is still there, and still holds its grant.
    const pool = new Pool({ connectionString: url(DATABASE) });
    try {
      const rows = await pool.query(`SELECT has_table_privilege('${sys}_stranger', 'app.parcels', 'SELECT') AS ok`);
      expect(rows.rows[0]?.ok).toBe(true);
    } finally {
      await pool.end();
    }
  }, 60_000);

  test("a member that lost its group is found", async () => {
    // The membership finding needs the member to exist: recreate the analyst without the group.
    await exec(DATABASE, `CREATE ROLE ${ANALYST} LOGIN; GRANT CONNECT ON DATABASE ${DATABASE} TO ${ANALYST};`);
    expect(await readOnlyFindings()).toContain(`roles: role ${ANALYST} is not a member of ${REPORTS} (@memberOf).`);
  }, 60_000);
});
