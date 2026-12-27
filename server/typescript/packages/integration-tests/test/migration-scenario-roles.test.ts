import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { dropRolesCreatedSince } from "../src/migration-scenario.ts";
import { startPostgres } from "../src/postgres-container.ts";
import { executeSql, queryRows } from "../src/postgres-sql.ts";

describe("dropRolesCreatedSince on a shared Postgres server", () => {
  test("drops roles named in provision and keeps roles created by another test", async () => {
    const suffix = randomUUID().replace(/-/g, "").slice(0, 10);
    const ownRole = `mo_scen_${suffix}`;
    const otherRole = `mo_other_${suffix}`;
    const provision = `CREATE ROLE ${ownRole} LOGIN PASSWORD 'secret';`;

    const pg = await startPostgres();
    try {
      const before = new Set(
        (await queryRows(pg.connectionUri, `SELECT "rolname" FROM "pg_roles"`)).map((r) => String(r["rolname"])),
      );
      await executeSql(pg.connectionUri, `${provision}\nCREATE ROLE ${otherRole};`);

      await dropRolesCreatedSince(pg.connectionUri, before, provision);

      const after = new Set(
        (await queryRows(pg.connectionUri, `SELECT "rolname" FROM "pg_roles"`)).map((r) => String(r["rolname"])),
      );
      expect(after.has(ownRole)).toBe(false);
      expect(after.has(otherRole)).toBe(true);
    } finally {
      await executeSql(pg.connectionUri, `DROP ROLE IF EXISTS "${otherRole}"; DROP ROLE IF EXISTS "${ownRole}";`);
      await pg.stop();
    }
  }, 60_000);
});
