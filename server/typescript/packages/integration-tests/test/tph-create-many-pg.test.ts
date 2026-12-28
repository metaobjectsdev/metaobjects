// createMany on a TPH subtype writes the subtype's discriminator, as create does. Without it the
// rows are saved untyped and no subtype read finds them.

import { expect, test } from "bun:test";
import { ObjectManager } from "@metaobjectsdev/runtime-ts";
import { kyselyDriver } from "@metaobjectsdev/runtime-ts/drivers";
import { Kysely, PostgresDialect } from "kysely";
import { Pool } from "pg";

import { readCanonicalSchemaSql } from "../src/canonical-schema.ts";
import { loadMetadataDir } from "../src/load-metadata.ts";
import { CANONICAL_DIR } from "../src/paths.ts";
import { pgPoolCloser } from "../src/pg-pool-close.ts";
import { executeSql } from "../src/postgres-sql.ts";
import { startPostgres } from "../src/postgres-container.ts";

test("rows created in bulk on a subtype are visible to that subtype and to no sibling", async () => {
  const pg = await startPostgres();
  try {
    await executeSql(pg.connectionUri, readCanonicalSchemaSql());
    const root = await loadMetadataDir(CANONICAL_DIR);
    // The canonical schema's columns are literal (ADR-0058); the bare loader does not read the setting.
    (root as unknown as { physicalNaming: unknown }).physicalNaming = { columns: "literal", tables: "snake_case" };
    const pool = new Pool({ connectionString: pg.connectionUri });
    const kysely = new Kysely<Record<string, never>>({
      dialect: new PostgresDialect({ pool }),
    });
    const closePool = pgPoolCloser(pool, () => kysely.destroy());
    try {
      const om = new ObjectManager({ metadata: root, driver: kyselyDriver({ db: kysely as never, dialect: "postgres" }) });

      const created = await om.createMany("BridgeAuth", [
        { reference: "ONE", quantity: 1 },
        // The entity names the subtype: another type in the data is overwritten, as create does.
        { reference: "TWO", quantity: 2, type: "Coupon" },
      ]);
      expect(created.map((r) => r.type)).toEqual(["Bridge", "Bridge"]);

      const bridges = await om.findMany("BridgeAuth", undefined, { orderBy: [["reference", "asc"]] });
      expect(bridges.map((r) => [r.reference, r.type])).toEqual([["ONE", "Bridge"], ["TWO", "Bridge"]]);
      expect(await om.count("CouponAuth")).toBe(0);
    } finally {
      await closePool();
    }
  } finally {
    await pg.stop();
  }
}, 120_000);
