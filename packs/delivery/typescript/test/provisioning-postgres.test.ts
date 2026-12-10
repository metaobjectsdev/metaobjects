// The provisioning scripts on a real PostgreSQL (round 2 design slice 6; the Part 6 run): the
// Quillhaven estate's four scripts, run as the administrator, then a migration as each
// database's owner, then the scripts again. The administrator is the superuser `postgres` in one
// container and, in another, a role with LOGIN CREATEROLE CREATEDB that is not a superuser, as the
// master user of managed PostgreSQL is.
//
//   1. The second run changes nothing: the roles, memberships, databases, schemas, table ACLs and
//      default privileges read from the catalogs are the same before and after it.
//   2. Each role is probed, connected as itself (a group, which cannot log in, through SET ROLE):
//      one thing its grants allow succeeds, one thing they do not is refused.
//   3. On PostgreSQL 16, a script with `maintain: true` refuses the server before changing anything.
//
// Each database runs in a throwaway container: data on a capped tmpfs at the image's VOLUME,
// fsync, synchronous_commit and full_page_writes off, no published port (psql runs inside the
// container), removed when the run ends. Without Docker the file is skipped, saying so.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { provisioningSql, type ProvisioningScript } from "../src/index.js";
import { estateFiles, loadEstate } from "./estate.js";

const PG18 = "postgres:18";
const PG16 = "postgres:16";
const DURABILITY_OFF = ["-c", "fsync=off", "-c", "synchronous_commit=off", "-c", "full_page_writes=off"];
/** The data directory each image declares as its VOLUME (`docker image inspect`). */
const DATA_DIR: Readonly<Record<string, string>> = { [PG18]: "/var/lib/postgresql", [PG16]: "/var/lib/postgresql/data" };

const dockerUp = spawnSync("docker", ["info"], { stdio: "ignore", timeout: 20_000 }).status === 0;
if (!dockerUp) console.warn("provisioning-postgres: SKIPPED, Docker is not available here.");

const started = new Set<string>();
function removeAll(): void {
  if (started.size > 0) spawnSync("docker", ["rm", "-f", "-v", ...started], { stdio: "ignore", timeout: 60_000 });
  started.clear();
}
process.on("exit", removeAll);

interface Result {
  readonly ok: boolean;
  readonly out: string;
  readonly err: string;
}

class Pg {
  private constructor(readonly name: string) {}

  static start(image: string): Pg {
    const name = `mo-pack-delivery-provisioning-${randomBytes(4).toString("hex")}`;
    const run = spawnSync(
      "docker",
      [
        "run", "-d", "--rm", "--name", name,
        "--tmpfs", `${DATA_DIR[image]!}:rw,size=2g`,
        "-e", "POSTGRES_HOST_AUTH_METHOD=trust",
        image, ...DURABILITY_OFF,
      ],
      { encoding: "utf8", timeout: 120_000 },
    );
    if (run.status !== 0) throw new Error(`docker run ${image} failed: ${run.stderr}`);
    started.add(name);
    const pg = new Pg(name);
    const deadline = Date.now() + 60_000;
    // The image's entrypoint starts a temporary server for its init, stops it and starts the
    // real one: wait for the init to finish before asking whether the server is up.
    for (;;) {
      const logs = spawnSync("docker", ["logs", name], { encoding: "utf8" });
      if (`${logs.stdout}${logs.stderr}`.includes("PostgreSQL init process complete") && pg.psql("postgres", "postgres", "SELECT 1").ok) return pg;
      if (Date.now() > deadline) throw new Error(`${image} did not start: ${logs.stdout}${logs.stderr}`);
      Bun.sleepSync(250);
    }
  }

  /** Run `sql` connected as `user` to `db`; stops at the first error. */
  psql(user: string, db: string, sql: string): Result {
    const r = spawnSync(
      "docker",
      ["exec", "-i", this.name, "psql", "-X", "-q", "-At", "-v", "ON_ERROR_STOP=1", "-U", user, "-d", db],
      { input: sql, encoding: "utf8", timeout: 60_000 },
    );
    return { ok: r.status === 0, out: r.stdout.trim(), err: r.stderr.trim() };
  }

  admin(db: string, sql: string, user = "postgres"): string {
    const r = this.psql(user, db, sql);
    if (!r.ok) throw new Error(`as ${user} on ${db}: ${r.err}\n${sql}`);
    return r.out;
  }

  stop(): void {
    spawnSync("docker", ["rm", "-f", "-v", this.name], { stdio: "ignore", timeout: 60_000 });
    started.delete(this.name);
  }
}

// What a second run could change, read from the catalogs: cluster-wide, then per database.
const CLUSTER = `
SELECT 'role', rolname, rolcanlogin FROM pg_roles WHERE rolname !~ '^pg_' ORDER BY 2;
SELECT 'member', r.rolname, m.rolname, g.rolname FROM pg_auth_members a
  JOIN pg_roles r ON r.oid = a.roleid JOIN pg_roles m ON m.oid = a.member JOIN pg_roles g ON g.oid = a.grantor
  WHERE r.rolname !~ '^pg_' ORDER BY 2, 3;
SELECT 'database', datname, pg_get_userbyid(datdba), datacl::text FROM pg_database ORDER BY 2;`;
const PER_DATABASE = `
SELECT 'schema', nspname, pg_get_userbyid(nspowner), nspacl::text FROM pg_namespace
  WHERE nspname !~ '^(pg_|information_schema)' ORDER BY 2;
SELECT 'relation', n.nspname, c.relname, c.relkind, pg_get_userbyid(c.relowner), c.relacl::text FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname !~ '^(pg_|information_schema)' ORDER BY 2, 3;
SELECT 'default', pg_get_userbyid(d.defaclrole), d.defaclnamespace::regnamespace::text, d.defaclobjtype, d.defaclacl::text
  FROM pg_default_acl d ORDER BY 2, 3, 4;`;

function snapshot(pg: Pg, scripts: readonly ProvisioningScript[]): string {
  return [pg.admin("postgres", CLUSTER), ...scripts.map((s) => `${s.database}\n${pg.admin(s.database, PER_DATABASE)}`)].join("\n");
}

// A migration, run as each database's owner: a table in each schema, a sequence behind it, and
// in each reporting schema a materialized view, which only MAINTAIN (or ownership) refreshes.
const MIGRATIONS: Readonly<Record<string, { owner: string; sql: string }>> = {
  ledger_db: {
    owner: "ledger_migrator",
    sql: `CREATE TABLE books.entries (id serial PRIMARY KEY, amount numeric NOT NULL);
          CREATE TABLE reporting.settlements (week date PRIMARY KEY, total numeric NOT NULL);
          CREATE MATERIALIZED VIEW reporting.weekly_settlement AS SELECT week, total FROM reporting.settlements;`,
  },
  parcels_db: {
    owner: "parcels_migrator",
    sql: `CREATE TABLE app.parcels (id serial PRIMARY KEY, tracking text NOT NULL);
          CREATE TABLE reporting.manifests (day date PRIMARY KEY, parcels int NOT NULL);
          CREATE MATERIALIZED VIEW reporting.manifest_feed AS SELECT day, parcels FROM reporting.manifests;`,
  },
  rates_db: { owner: "rates_migrator", sql: "CREATE TABLE public.rates (id serial PRIMARY KEY, price numeric NOT NULL);" },
  wayfinder_db: { owner: "wayfinder_planner", sql: "CREATE TABLE public.routes (id serial PRIMARY KEY, stops int NOT NULL);" },
};

/** One probe: `sql` as `role` on `db` is allowed or refused. A group is probed through SET ROLE. */
interface Probe {
  readonly role: string;
  readonly db: string;
  readonly allowed: boolean;
  readonly what: string;
  readonly sql: string;
  readonly group?: true;
}

// One allowed and one refused probe per role (round 2 design Part 6), from its grants.
const PROBES: readonly Probe[] = [
  // Ledger
  { role: "ledger_migrator", db: "ledger_db", allowed: true, what: "creates a table in books (owner)", sql: "CREATE TABLE books.probe (id int); DROP TABLE books.probe;" },
  { role: "ledger_migrator", db: "parcels_db", allowed: false, what: "connects to another system's database", sql: "SELECT 1;" },
  { role: "ledger_api", db: "ledger_db", allowed: true, what: "writes to books (readWrite)", sql: "INSERT INTO books.entries (amount) VALUES (1);" },
  { role: "ledger_api", db: "ledger_db", allowed: false, what: "reads reporting (no grant)", sql: "SELECT * FROM reporting.weekly_settlement;" },
  { role: "ledger_api", db: "ledger_db", allowed: false, what: "creates a table in books (not owner)", sql: "CREATE TABLE books.probe (id int);" },
  { role: "ledger_payments", db: "ledger_db", allowed: true, what: "writes to books (readWrite)", sql: "INSERT INTO books.entries (amount) VALUES (2);" },
  { role: "ledger_payments", db: "ledger_db", allowed: false, what: "reads reporting (no grant)", sql: "SELECT * FROM reporting.settlements;" },
  { role: "ledger_settlements", db: "ledger_db", allowed: true, what: "refreshes the view (maintain: true)", sql: "REFRESH MATERIALIZED VIEW reporting.weekly_settlement;" },
  { role: "ledger_settlements", db: "ledger_db", allowed: true, what: "reads the view (access: read)", sql: "SELECT * FROM reporting.weekly_settlement;" },
  { role: "ledger_settlements", db: "ledger_db", allowed: false, what: "reads books (no grant)", sql: "SELECT * FROM books.entries;" },
  { role: "ledger_auditors", db: "ledger_db", allowed: true, group: true, what: "reads books and the view (read, every schema)", sql: "SELECT * FROM books.entries; SELECT * FROM reporting.weekly_settlement;" },
  { role: "ledger_auditors", db: "ledger_db", allowed: false, group: true, what: "refreshes the view (no maintain)", sql: "REFRESH MATERIALIZED VIEW reporting.weekly_settlement;" },
  { role: "ledger_auditors", db: "ledger_db", allowed: false, what: "logs in (a group)", sql: "SELECT 1;" },
  // Parcels
  { role: "parcels_migrator", db: "parcels_db", allowed: true, what: "creates a table in app (owner)", sql: "CREATE TABLE app.probe (id int); DROP TABLE app.probe;" },
  { role: "parcels_migrator", db: "ledger_db", allowed: false, what: "connects to another system's database", sql: "SELECT 1;" },
  { role: "parcels_api", db: "parcels_db", allowed: true, what: "writes to app (readWrite)", sql: "INSERT INTO app.parcels (tracking) VALUES ('a');" },
  { role: "parcels_api", db: "parcels_db", allowed: false, what: "reads reporting (no grant)", sql: "SELECT * FROM reporting.manifest_feed;" },
  { role: "parcels_importer", db: "parcels_db", allowed: true, what: "writes to app (readWrite)", sql: "INSERT INTO app.parcels (tracking) VALUES ('b');" },
  { role: "parcels_importer", db: "parcels_db", allowed: false, what: "reads reporting (no grant)", sql: "SELECT * FROM reporting.manifests;" },
  { role: "parcels_exporter", db: "parcels_db", allowed: true, what: "refreshes the view (maintain: true)", sql: "REFRESH MATERIALIZED VIEW reporting.manifest_feed;" },
  { role: "parcels_exporter", db: "parcels_db", allowed: false, what: "writes to app (no grant)", sql: "INSERT INTO app.parcels (tracking) VALUES ('c');" },
  { role: "parcels_support", db: "parcels_db", allowed: true, group: true, what: "reads app (read)", sql: "SELECT * FROM app.parcels;" },
  { role: "parcels_support", db: "parcels_db", allowed: false, group: true, what: "writes to app (read only)", sql: "INSERT INTO app.parcels (tracking) VALUES ('d');" },
  { role: "parcels_dana", db: "parcels_db", allowed: true, what: "reads app (member of support)", sql: "SELECT * FROM app.parcels;" },
  { role: "parcels_dana", db: "parcels_db", allowed: false, what: "reads reporting (support has no grant there)", sql: "SELECT * FROM reporting.manifests;" },
  // Rates
  { role: "rates_migrator", db: "rates_db", allowed: true, what: "creates a table in public (owner)", sql: "CREATE TABLE public.probe (id int); DROP TABLE public.probe;" },
  { role: "rates_migrator", db: "wayfinder_db", allowed: false, what: "connects to another system's database", sql: "SELECT 1;" },
  { role: "rates_api", db: "rates_db", allowed: true, what: "writes rates (readWrite)", sql: "INSERT INTO public.rates (price) VALUES (1);" },
  { role: "rates_api", db: "rates_db", allowed: false, what: "creates a table (not owner)", sql: "CREATE TABLE public.probe (id int);" },
  { role: "rates_ci", db: "rates_db", allowed: true, what: "reads rates (a token, read)", sql: "SELECT * FROM public.rates;" },
  { role: "rates_ci", db: "rates_db", allowed: false, what: "writes rates (read only)", sql: "INSERT INTO public.rates (price) VALUES (2);" },
  // Wayfinder
  { role: "wayfinder_planner", db: "wayfinder_db", allowed: true, what: "creates a table in public (owner)", sql: "CREATE TABLE public.probe (id int); DROP TABLE public.probe;" },
  { role: "wayfinder_planner", db: "rates_db", allowed: false, what: "connects to another system's database", sql: "SELECT 1;" },
  { role: "wayfinder_solver", db: "wayfinder_db", allowed: true, what: "writes routes (readWrite)", sql: "INSERT INTO public.routes (stops) VALUES (3);" },
  { role: "wayfinder_solver", db: "wayfinder_db", allowed: false, what: "creates a table (not owner)", sql: "CREATE TABLE public.probe (id int);" },
];

const { root } = await loadEstate(estateFiles());
const scripts = provisioningSql(root!);

/** The administrators the scripts are run as: the superuser, and one that is not. */
const ADMINISTRATORS: readonly { readonly user: string; readonly create?: string }[] = [
  { user: "postgres" },
  { user: "provisioner", create: "CREATE ROLE provisioner LOGIN CREATEROLE CREATEDB;" },
];

for (const administrator of ADMINISTRATORS) describe.skipIf(!dockerUp)(`provisioning SQL on PostgreSQL 18, run as ${administrator.user}`, () => {
  let pg: Pg;
  let afterMigration = "";
  let afterSecondRun = "";

  beforeAll(() => {
    pg = Pg.start(PG18);
    if (administrator.create !== undefined) pg.admin("postgres", administrator.create);
    for (const s of scripts) pg.admin("postgres", s.sql, administrator.user);
    for (const [db, m] of Object.entries(MIGRATIONS)) {
      const r = pg.psql(m.owner, db, m.sql);
      if (!r.ok) throw new Error(`migration of ${db} as ${m.owner}: ${r.err}`);
    }
    afterMigration = snapshot(pg, scripts);
    for (const s of scripts) pg.admin("postgres", s.sql, administrator.user);
    afterSecondRun = snapshot(pg, scripts);
  }, 180_000);

  afterAll(() => pg?.stop());

  test("every script ran, and a migration ran as each database's owner", () => {
    expect(scripts.map((s) => s.database).sort()).toEqual(Object.keys(MIGRATIONS).sort());
    expect(afterMigration).toContain("relation|reporting|weekly_settlement|m|ledger_migrator|");
    expect(pg.admin("postgres", "SELECT rolsuper FROM pg_roles WHERE rolname = current_user;", administrator.user)).toBe(administrator.create === undefined ? "t" : "f");
  });

  test("the second run changes nothing", () => {
    expect(afterSecondRun).toBe(afterMigration);
  });

  test("every role the scripts create is probed both ways", () => {
    const created = new Set(scripts.flatMap((s) => [...s.sql.matchAll(/CREATE ROLE (\S+)/g)].map((m) => m[1]!)));
    for (const role of created) {
      expect(PROBES.some((p) => p.role === role && p.allowed)).toBe(true);
      expect(PROBES.some((p) => p.role === role && !p.allowed)).toBe(true);
    }
  });

  for (const p of PROBES) {
    test(`${p.role} ${p.allowed ? "may" : "may not"}: ${p.what}`, () => {
      // Each probe runs in a transaction rolled back after it, so probes do not change what the next one sees.
      const sql = `BEGIN;\n${p.group === true ? `SET ROLE ${p.role};\n` : ""}${p.sql}\nROLLBACK;`;
      const r = p.group === true ? pg.psql("postgres", p.db, sql) : pg.psql(p.role, p.db, sql);
      if (r.ok !== p.allowed) throw new Error(`expected ${p.allowed ? "success" : "refusal"}; got ${r.ok ? `success (${r.out})` : r.err}`);
      if (!p.allowed) expect(r.err).toMatch(/permission denied|is not permitted to log in|must be owner/);
    });
  }
});

describe.skipIf(!dockerUp)("provisioning SQL on PostgreSQL 16", () => {
  let pg: Pg;
  beforeAll(() => {
    pg = Pg.start(PG16);
  }, 180_000);
  afterAll(() => pg?.stop());

  test("a script with maintain: true refuses the server before changing anything", () => {
    const ledger = scripts.find((s) => s.database === "ledger_db")!;
    const r = pg.psql("postgres", "postgres", ledger.sql);
    expect(r.ok).toBe(false);
    expect(r.err).toContain("ERR_PRODUCT_CANNOT: maintain needs PostgreSQL 17 or later");
    expect(pg.admin("postgres", "SELECT count(*) FROM pg_roles WHERE rolname LIKE 'ledger\\_%';")).toBe("0");
    expect(pg.admin("postgres", "SELECT count(*) FROM pg_database WHERE datname = 'ledger_db';")).toBe("0");
  });

  test("a script without maintain runs there", () => {
    const rates = scripts.find((s) => s.database === "rates_db")!;
    pg.admin("postgres", rates.sql);
    expect(pg.admin("postgres", "SELECT count(*) FROM pg_roles WHERE rolname LIKE 'rates\\_%';")).toBe("3");
  });
});
