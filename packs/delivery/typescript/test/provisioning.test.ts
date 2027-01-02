// Provisioning SQL over the Quillhaven estate (packs/delivery/fixtures/quillhaven/, the fixture
// README is the contract): each relational database's roles and grants, written from the model.
//
//   1. expected/provisioning/<database>.sql is what provisioningSql writes for the unchanged estate.
//   2. Every role, database and schema name is the names contract's.
//   3. What the scripts cannot write is refused, every case named.
//
// provisioning-postgres.test.ts runs the scripts on PostgreSQL 18. UPDATE_ESTATE_CONFORMANCE=1
// rewrites the expected files instead of comparing (a file whose bytes would not change is left
// alone). Review the diff: it is the contract.
import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  ERR_PROVISION_NAME_TOO_LONG,
  ERR_PROVISION_OWNER_AMBIGUOUS,
  ProvisioningError,
  namesContract,
  provisioningSql,
} from "../src/index.js";
import { ESTATE_CORPUS, estateFiles, loadEstate, type EstateFile } from "./estate.js";

const UPDATE = process.env.UPDATE_ESTATE_CONFORMANCE === "1";
const EXPECTED = join(ESTATE_CORPUS, "expected", "provisioning");

const { root } = await loadEstate(estateFiles());

/** The estate with `edit` applied to Parcels' file; `edit` must change it. */
function parcels(edit: (yaml: string) => string): EstateFile[] {
  return estateFiles().map((f) => {
    if (!f.id.endsWith("meta.parcels.yaml")) return f;
    const yaml = edit(f.yaml);
    expect(yaml).not.toBe(f.yaml);
    return { ...f, yaml };
  });
}

function refusal(run: () => unknown): ProvisioningError {
  let err: unknown;
  try {
    run();
  } catch (e) {
    err = e;
  }
  expect(err).toBeInstanceOf(ProvisioningError);
  return err as ProvisioningError;
}

const MIGRATOR = "          - role.service:\n              name: migrator\n              children:\n";

describe("provisioning SQL: the Quillhaven estate", () => {
  test("expected/provisioning/<database>.sql, one per relational database the estate deploys", () => {
    const scripts = provisioningSql(root!);
    expect(scripts.map((s) => s.resource)).toEqual([
      "corvid::wayfinder::Wayfinder.db",
      "quillhaven::ledger::Ledger.db",
      "quillhaven::parcels::Parcels.db",
      "quillhaven::rates::Rates.db",
    ]);
    if (UPDATE) mkdirSync(EXPECTED, { recursive: true });
    for (const s of scripts) {
      const file = join(EXPECTED, `${s.database}.sql`);
      if (UPDATE) {
        if (!existsSync(file) || readFileSync(file, "utf8") !== s.sql) writeFileSync(file, s.sql);
      } else {
        expect(s.sql).toBe(readFileSync(file, "utf8"));
      }
    }
    expect(readdirSync(EXPECTED).sort()).toEqual(scripts.map((s) => `${s.database}.sql`).sort());
  });

  test("every role, database and schema is named by the names contract", () => {
    const contract = namesContract(root!);
    const roles = new Set(contract.systems.flatMap((s) => s.roles.map((r) => r.name)));
    for (const s of provisioningSql(root!)) {
      const resource = contract.systems.flatMap((x) => x.resources).find((r) => r.resource === s.resource)!;
      expect(s.database).toBe(resource.database!);
      for (const m of s.sql.matchAll(/CREATE ROLE (\S+)/g)) expect(roles.has(m[1]!)).toBe(true);
      for (const m of s.sql.matchAll(/CREATE SCHEMA IF NOT EXISTS (\S+?)[ ;]/g)) {
        expect([...(resource.schemas ?? ["public"])]).toContain(m[1]!);
      }
    }
  });

  test("a member of a group that holds a grant is in the script, with its membership", () => {
    const sql = provisioningSql(root!).find((s) => s.database === "parcels_db")!.sql;
    expect(sql).toContain("CREATE ROLE parcels_support NOLOGIN;");
    expect(sql).toContain("CREATE ROLE parcels_dana LOGIN;");
    expect(sql).toContain("GRANT parcels_support TO parcels_dana;");
    // Roles that hold no grant.rdb on the database are not provisioned in it.
    expect(sql).not.toContain("parcels_indexer");
  });

  test("maintain: true is MAINTAIN, and the script refuses a server older than 17 itself", () => {
    const ledger = provisioningSql(root!).find((s) => s.database === "ledger_db")!.sql;
    expect(ledger).toContain("GRANT SELECT, MAINTAIN ON ALL TABLES IN SCHEMA reporting TO ledger_settlements;");
    expect(ledger).toContain("IF current_setting('server_version_num')::int < 170000 THEN");
    // No grant maintains Rates' database, so its script runs on any version.
    expect(provisioningSql(root!).find((s) => s.database === "rates_db")!.sql).not.toContain("server_version_num");
  });

  test("the administrator is granted each owner, with SET and INHERIT, and no other role", () => {
    const ledger = provisioningSql(root!).find((s) => s.database === "ledger_db")!.sql;
    expect([...ledger.matchAll(/GRANT (\S+) TO CURRENT_USER WITH INHERIT TRUE, SET TRUE;/g)].map((m) => m[1])).toEqual(["ledger_migrator"]);
  });

  test("each login is listed with the key its password is kept under, as names.json names it; a group is not", () => {
    const rates = provisioningSql(root!).find((s) => s.resource === "quillhaven::rates::Rates.db")!;
    expect(rates.logins).toEqual([
      { role: "quillhaven::rates::Rates.api", name: "rates_api", key: "RATES_API_DB_PASSWORD", keySource: "generated" },
      { role: "quillhaven::rates::Rates.ci", name: "rates_ci", key: "RATES_CI_DB_PASSWORD", keySource: "generated" },
      { role: "quillhaven::rates::Rates.migrator", name: "rates_migrator", key: "RATES_MIGRATOR_DB_PASSWORD", keySource: "generated" },
    ]);
    const contract = namesContract(root!);
    for (const s of provisioningSql(root!)) {
      for (const l of s.logins) expect(s.sql).toContain(`CREATE ROLE ${l.name} LOGIN;`);
      // A login an app runs as reads the same key from names.json.
      const vars = contract.systems.flatMap((cs) => cs.apps).filter((a) => a.runsAs !== undefined);
      for (const l of s.logins) {
        for (const a of vars.filter((x) => x.runsAs === l.role)) {
          const pw = a.variables.find((v) => v.of === s.resource && v.output === "password");
          if (pw !== undefined) expect(pw.key).toBe(l.key);
        }
      }
    }
  });

  test("a database no grant.rdb names grants CONNECT to nobody", async () => {
    const { root: r, errors } = await loadEstate(
      parcels((y) => y.replace("          - resource.keyValue:\n", "          - resource.rdb:\n              name: archive\n\n          - resource.keyValue:\n")),
    );
    expect(errors).toEqual([]);
    const archive = provisioningSql(r!).find((s) => s.resource === "quillhaven::parcels::Parcels.archive")!;
    expect(archive.sql).toContain(`REVOKE ALL ON DATABASE ${archive.database} FROM PUBLIC;`);
    expect(archive.sql).not.toContain("GRANT CONNECT");
    expect(archive.sql).not.toContain("CREATE ROLE");
    expect(archive.sql).not.toContain("CURRENT_USER");
  });
});

describe("provisioning SQL: refusals", () => {
  test("two owners of the whole database are refused", async () => {
    const { root: r, errors } = await loadEstate(
      parcels((y) =>
        y.replace(
          MIGRATOR,
          `          - role.service:\n              name: deployer\n              children:\n                - grant.rdb:\n                    resource: db\n                    access: owner\n${MIGRATOR}`,
        ),
      ),
    );
    expect(errors).toEqual([]);
    const e = refusal(() => provisioningSql(r!));
    expect(e.code).toBe(ERR_PROVISION_OWNER_AMBIGUOUS);
    expect(e.problems).toHaveLength(1);
    expect(e.problems[0]!.message).toContain("quillhaven::parcels::Parcels.deployer, quillhaven::parcels::Parcels.migrator");
  });

  test("two owners of one schema are refused; one schema owner beside the database owner is not", async () => {
    const schemaOwner = (name: string): string =>
      `          - role.service:\n              name: ${name}\n              children:\n                - grant.rdb:\n                    resource: db\n                    schema: reporting\n                    access: owner\n`;
    const one = await loadEstate(parcels((y) => y.replace(MIGRATOR, `${schemaOwner("reporter")}${MIGRATOR}`)));
    expect(one.errors).toEqual([]);
    const sql = provisioningSql(one.root!).find((s) => s.database === "parcels_db")!.sql;
    expect(sql).toContain("ALTER SCHEMA reporting OWNER TO parcels_reporter;");
    expect(sql).toContain("ALTER SCHEMA app OWNER TO parcels_migrator;");
    expect(sql).toContain("ALTER DEFAULT PRIVILEGES FOR ROLE parcels_reporter IN SCHEMA reporting\n  GRANT SELECT, MAINTAIN ON TABLES TO parcels_exporter;");

    const two = await loadEstate(parcels((y) => y.replace(MIGRATOR, `${schemaOwner("reporter")}${schemaOwner("archivist")}${MIGRATOR}`)));
    expect(two.errors).toEqual([]);
    const e = refusal(() => provisioningSql(two.root!));
    expect(e.code).toBe(ERR_PROVISION_OWNER_AMBIGUOUS);
    expect(e.problems[0]!.message).toContain("schema reporting has 2 owners");
  });

  test("a name longer than PostgreSQL keeps is refused", async () => {
    const long = `s${"x".repeat(70)}`;
    const { root: r, errors } = await loadEstate(parcels((y) => y.replace("                - app\n", `                - app\n                - ${long}\n`)));
    expect(errors).toEqual([]);
    const e = refusal(() => provisioningSql(r!));
    expect(e.code).toBe(ERR_PROVISION_NAME_TOO_LONG);
    expect(e.problems[0]!.message).toContain(`"${long}"`);
  });
});

describe("provisioning SQL: identifiers", () => {
  test("a plain lower-case name stays bare; a reserved word or a capital, which PostgreSQL would read differently, is quoted", async () => {
    const { root: r, errors } = await loadEstate(
      parcels((y) => y.replace("                - app\n", "                - app\n                - user\n                - Archive\n")),
    );
    expect(errors).toEqual([]);
    const sql = provisioningSql(r!).find((s) => s.database === "parcels_db")!.sql;
    expect(sql).toContain("CREATE SCHEMA IF NOT EXISTS app AUTHORIZATION parcels_migrator;");
    expect(sql).toContain('CREATE SCHEMA IF NOT EXISTS "user" AUTHORIZATION parcels_migrator;');
    expect(sql).toContain('CREATE SCHEMA IF NOT EXISTS "Archive" AUTHORIZATION parcels_migrator;');
  });

  test("the connect-restriction comment names the database it applies to", async () => {
    for (const s of provisioningSql(root!)) {
      expect(s.sql).toContain(`-- Only the roles below may connect to ${s.database}.\nREVOKE ALL ON DATABASE ${s.database} FROM PUBLIC;`);
    }
    const { root: ungranted, errors } = await loadEstate(
      parcels((y) => y.replace("          - resource.rdb:\n              name: db\n", "          - resource.rdb:\n              name: scratch\n          - resource.rdb:\n              name: db\n")),
    );
    expect(errors).toEqual([]);
    const scratchSql = provisioningSql(ungranted!).find((s) => s.database === "parcels_scratch")!.sql;
    expect(scratchSql).toContain("-- No grant.rdb names parcels_scratch: only the administrator may connect to parcels_scratch.\nREVOKE ALL ON DATABASE parcels_scratch FROM PUBLIC;");
  });
});
