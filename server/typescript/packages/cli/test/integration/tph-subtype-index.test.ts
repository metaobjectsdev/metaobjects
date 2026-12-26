/**
 * TPH subtype `index.lookup` end-to-end through `meta migrate` and `meta verify --db`
 * on real SQLite (always) and real Postgres (env-gated on MIGRATE_TS_PG_URL).
 *
 * Proves:
 *  - Greenfield: `meta migrate` creates indexes declared on TPH subtypes (direct, abstract
 *    intermediate, and deep sub-subtype) on the shared base table; `meta verify --db` exits 0;
 *    a second `meta migrate` proposes no changes.
 *  - Pre-existing DB (migrated before this fix): `meta verify --db` reports the missing subtype
 *    index; `meta migrate` adds it; `meta verify --db` then exits 0; a second `meta migrate`
 *    proposes no changes.
 */
import { describe, test, expect } from "bun:test";
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createClient } from "@libsql/client";
import pg from "pg";
import { run } from "../../src/index.js";

const PG_URL = process.env.MIGRATE_TS_PG_URL;
const PG_EXPECT = process.env.MIGRATE_TS_PG_EXPECT === "1";

function tphModel(opts: { withSubtypeIndexes: boolean }): string {
  const { withSubtypeIndexes } = opts;
  return JSON.stringify({
    "metadata.root": {
      package: "billing",
      children: [
        {
          "object.entity": {
            name: "Auth",
            "@discriminator": "kind",
            children: [
              { "source.rdb": { "@table": "tph_auths" } },
              { "field.long": { name: "id" } },
              { "field.enum": { name: "kind", "@values": ["Coupon", "Card", "CorporateCard"], "@required": true } },
              { "field.string": { name: "reference", "@required": true } },
              { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
              { "index.lookup": { name: "tphAuthByReference", "@fields": ["reference"] } },
            ],
          },
        },
        {
          "object.entity": {
            name: "CouponAuth",
            extends: "Auth",
            "@discriminatorValue": "Coupon",
            children: [
              { "field.string": { name: "couponCode", "@filterable": true } },
              ...(withSubtypeIndexes
                ? [{ "index.lookup": { name: "couponAuthByCouponCode", "@fields": ["couponCode"] } }]
                : []),
            ],
          },
        },
        {
          "object.entity": {
            name: "PaymentAuth",
            extends: "Auth",
            abstract: true,
            children: [
              { "field.string": { name: "processorRef", "@filterable": true } },
              ...(withSubtypeIndexes
                ? [{ "index.lookup": { name: "paymentAuthByProcessorRef", "@fields": ["processorRef"] } }]
                : []),
            ],
          },
        },
        {
          "object.entity": {
            name: "CardAuth",
            extends: "PaymentAuth",
            "@discriminatorValue": "Card",
            children: [
              { "field.string": { name: "lastFour" } },
            ],
          },
        },
        {
          "object.entity": {
            name: "CorporateCardAuth",
            extends: "CardAuth",
            "@discriminatorValue": "CorporateCard",
            children: [
              { "field.string": { name: "costCenter", "@sortable": true } },
              ...(withSubtypeIndexes
                ? [{ "index.lookup": { name: "corporateCardAuthByCostCenter", "@fields": ["costCenter"] } }]
                : []),
            ],
          },
        },
      ],
    },
  });
}

function makeProject(dialect: "sqlite" | "postgres", withSubtypeIndexes: boolean): string {
  const root = mkdtempSync(join(tmpdir(), `tph-subtype-idx-${dialect}-`));
  mkdirSync(join(root, "metaobjects"), { recursive: true });
  mkdirSync(join(root, ".metaobjects", "migrations"), { recursive: true });
  writeFileSync(join(root, "metaobjects", "meta.billing.json"), tphModel({ withSubtypeIndexes }), "utf8");
  writeFileSync(
    join(root, ".metaobjects", "config.json"),
    JSON.stringify({ schema_version: 1, migrate: { dialect } }),
    "utf8",
  );
  return root;
}

function migrationDirs(root: string): string[] {
  return readdirSync(join(root, ".metaobjects", "migrations")).filter((e) => !e.startsWith("."));
}

async function captured(argv: string[]): Promise<{ exit: number; out: string }> {
  const lines: string[] = [];
  const keep = (...a: unknown[]): void => {
    lines.push(a.map(String).join(" "));
  };
  const orig = [console.log, console.error, console.warn] as const;
  console.log = keep;
  console.error = keep;
  console.warn = keep;
  try {
    return { exit: await run(argv), out: lines.join("\n") };
  } finally {
    [console.log, console.error, console.warn] = orig;
  }
}

describe("TPH subtype index.lookup — sqlite end-to-end", () => {
  test("greenfield migrate creates subtype indexes on the shared table; verify is clean; second migrate is a no-op", async () => {
    const root = makeProject("sqlite", true);
    const dbUrl = `file:${join(root, "test.db")}`;
    try {
      const m1 = await captured(["migrate", "--from-db", "--cwd", root, "--db", dbUrl, "--slug", "init", "--apply"]);
      expect(m1.exit).toBe(0);
      const dirs1 = migrationDirs(root);
      expect(dirs1).toHaveLength(1);
      const upSql = readFileSync(join(root, ".metaobjects", "migrations", dirs1[0]!, "up.sql"), "utf8");
      expect(upSql).toContain('"tphAuthByReference"');
      expect(upSql).toContain('"couponAuthByCouponCode"');
      expect(upSql).toContain('"paymentAuthByProcessorRef"');
      expect(upSql).toContain('"corporateCardAuthByCostCenter"');

      // Inspect real SQLite sqlite_master for the created indexes on tph_auths.
      const client = createClient({ url: dbUrl });
      try {
        const res = await client.execute(
          `SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'tph_auths' AND name NOT LIKE 'sqlite_%' ORDER BY name`,
        );
        expect(res.rows.map((r) => String(r["name"]))).toEqual([
          "corporateCardAuthByCostCenter",
          "couponAuthByCouponCode",
          "paymentAuthByProcessorRef",
          "tphAuthByReference",
        ]);
      } finally {
        client.close();
      }

      // verify --db is clean, and advisory verify reports no unindexed query fields.
      const v1 = await captured(["verify", "--cwd", root, "--db", dbUrl]);
      expect(v1.exit).toBe(0);
      expect(v1.out).not.toContain("@sortable/@filterable field(s) with no covering index");

      // Second migrate reports no changes and writes no second migration.
      const m2 = await captured(["migrate", "--from-db", "--cwd", root, "--db", dbUrl]);
      expect(m2.exit).toBe(0);
      expect(migrationDirs(root)).toHaveLength(1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("pre-existing DB without subtype indexes: verify flags them, next migrate creates them, second migrate is a no-op", async () => {
    const root = makeProject("sqlite", false);
    const dbUrl = `file:${join(root, "test.db")}`;
    try {
      // Simulate a DB migrated before this change (table + base index exist, subtype indexes do not).
      const m0 = await captured(["migrate", "--from-db", "--cwd", root, "--db", dbUrl, "--slug", "pre-fix", "--apply"]);
      expect(m0.exit).toBe(0);
      expect(migrationDirs(root)).toHaveLength(1);

      // Now upgrade the model (or run with the fixed schema builder) where the subtype indexes are expected.
      writeFileSync(join(root, "metaobjects", "meta.billing.json"), tphModel({ withSubtypeIndexes: true }), "utf8");

      // verify --db must detect the missing subtype indexes.
      const drift = await captured(["verify", "--cwd", root, "--db", dbUrl]);
      expect(drift.exit).toBe(1);
      expect(drift.out).toContain("couponAuthByCouponCode");
      expect(drift.out).toContain("paymentAuthByProcessorRef");
      expect(drift.out).toContain("corporateCardAuthByCostCenter");

      // Next migrate creates the missing subtype indexes on the existing table.
      const m1 = await captured(["migrate", "--from-db", "--cwd", root, "--db", dbUrl, "--slug", "add-subtype-idx", "--apply"]);
      expect(m1.exit).toBe(0);
      const dirsAfter = migrationDirs(root);
      expect(dirsAfter).toHaveLength(2);
      const addDir = dirsAfter.find((d) => d.endsWith("-add-subtype-idx"))!;
      const upSql = readFileSync(join(root, ".metaobjects", "migrations", addDir, "up.sql"), "utf8");
      expect(upSql).toContain('CREATE INDEX "couponAuthByCouponCode" ON "tph_auths" ("coupon_code")');
      expect(upSql).toContain('CREATE INDEX "paymentAuthByProcessorRef" ON "tph_auths" ("processor_ref")');
      expect(upSql).toContain('CREATE INDEX "corporateCardAuthByCostCenter" ON "tph_auths" ("cost_center")');

      // verify --db is now clean, and a second migrate reports no change.
      const clean = await captured(["verify", "--cwd", root, "--db", dbUrl]);
      expect(clean.exit).toBe(0);
      const m2 = await captured(["migrate", "--from-db", "--cwd", root, "--db", dbUrl]);
      expect(m2.exit).toBe(0);
      expect(migrationDirs(root)).toHaveLength(2);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

async function withPgDatabase(fn: (url: string, client: pg.Client) => Promise<void>): Promise<void> {
  const admin = new pg.Client({ connectionString: PG_URL });
  await admin.connect();
  const db = `mt_tphidx_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
  await admin.query(`CREATE DATABASE ${db}`);
  const url = new URL(PG_URL!);
  url.pathname = `/${db}`;
  const client = new pg.Client({ connectionString: url.toString() });
  await client.connect();
  try {
    await fn(url.toString(), client);
  } finally {
    await client.end();
    await admin.query(`DROP DATABASE IF EXISTS ${db} WITH (FORCE)`);
    await admin.end();
  }
}

describe("TPH subtype index.lookup — postgres end-to-end (env-gated)", () => {
  if (PG_URL === undefined || PG_URL.length === 0) {
    if (PG_EXPECT) {
      test("MIGRATE_TS_PG_URL is set where MIGRATE_TS_PG_EXPECT=1 says a Postgres is", () => {
        expect(PG_URL).toBeDefined();
      });
    } else {
      test.skip("skipped — MIGRATE_TS_PG_URL not set", () => {});
    }
    return;
  }

  test("greenfield migrate creates subtype indexes on the shared table; verify is clean; second migrate is a no-op", async () => {
    await withPgDatabase(async (url, client) => {
      const root = makeProject("postgres", true);
      try {
        const m1 = await captured(["migrate", "--from-db", "--cwd", root, "--db", url, "--slug", "init", "--apply"]);
        expect(m1.exit).toBe(0);
        expect(migrationDirs(root)).toHaveLength(1);

        const res = await client.query(
          `SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'tph_auths' ORDER BY indexname`,
        );
        const names = res.rows.map((r: { indexname: string }) => r.indexname);
        expect(names).toContain("tphAuthByReference");
        expect(names).toContain("couponAuthByCouponCode");
        expect(names).toContain("paymentAuthByProcessorRef");
        expect(names).toContain("corporateCardAuthByCostCenter");

        const v1 = await captured(["verify", "--cwd", root, "--db", url]);
        expect(v1.exit).toBe(0);
        expect(v1.out).not.toContain("@sortable/@filterable field(s) with no covering index");

        const m2 = await captured(["migrate", "--from-db", "--cwd", root, "--db", url]);
        expect(m2.exit).toBe(0);
        expect(migrationDirs(root)).toHaveLength(1);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });
  }, 30000);

  test("pre-existing DB without subtype indexes: verify flags them, next migrate creates them, second migrate is a no-op", async () => {
    await withPgDatabase(async (url, client) => {
      const root = makeProject("postgres", false);
      try {
        const m0 = await captured(["migrate", "--from-db", "--cwd", root, "--db", url, "--slug", "pre-fix", "--apply"]);
        expect(m0.exit).toBe(0);
        expect(migrationDirs(root)).toHaveLength(1);

        writeFileSync(join(root, "metaobjects", "meta.billing.json"), tphModel({ withSubtypeIndexes: true }), "utf8");

        const drift = await captured(["verify", "--cwd", root, "--db", url]);
        expect(drift.exit).toBe(1);
        expect(drift.out).toContain("couponAuthByCouponCode");
        expect(drift.out).toContain("paymentAuthByProcessorRef");
        expect(drift.out).toContain("corporateCardAuthByCostCenter");

        const m1 = await captured(["migrate", "--from-db", "--cwd", root, "--db", url, "--slug", "add-subtype-idx", "--apply"]);
        expect(m1.exit).toBe(0);
        expect(migrationDirs(root)).toHaveLength(2);

        const res = await client.query(
          `SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'tph_auths' ORDER BY indexname`,
        );
        const names = res.rows.map((r: { indexname: string }) => r.indexname);
        expect(names).toContain("couponAuthByCouponCode");
        expect(names).toContain("paymentAuthByProcessorRef");
        expect(names).toContain("corporateCardAuthByCostCenter");

        const clean = await captured(["verify", "--cwd", root, "--db", url]);
        expect(clean.exit).toBe(0);

        const m2 = await captured(["migrate", "--from-db", "--cwd", root, "--db", url]);
        expect(m2.exit).toBe(0);
        expect(migrationDirs(root)).toHaveLength(2);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });
  }, 30000);
});
