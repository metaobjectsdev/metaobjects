/**
 * TPH subtype unique keys (`identity.secondary` and `@unique`) end-to-end through
 * `meta migrate` and `meta verify --db` on real SQLite (always) and real Postgres
 * (env-gated on MIGRATE_TS_PG_URL).
 *
 * Proves:
 *  - All 3 cases (inherited base field, sibling-shared column + `@unique`, `@expr`) reject
 *    duplicates within the declaring subtype and accept rows of other subtypes on both DBs.
 *  - Introspection converges: `meta verify --db` exits 0 and a second `meta migrate` is a no-op
 *    (including Postgres's rewritten `WHERE` predicate for both `=` and `IN (...)`).
 *  - Pre-existing DB missing the keys: `meta verify --db` flags them until migrated.
 *  - Adding a new concrete descendant updates the discriminator value list in one migration
 *    without `--allow drop-index`, while editing a hand-written `@where` still blocks.
 *  - Existing duplicates in live rows (both filtered subtype keys and plain base keys) are
 *    caught read-only before migrate writes or applies anything, naming index/table/filter,
 *    duplicated key count, up to 5 offending primary keys, and the exact SELECT — without
 *    ever printing the duplicated key values.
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

function partyModel(opts: { withSubtypeKeys: boolean; withBaseUnique?: boolean; withBaseWhere?: string }): string {
  return JSON.stringify({
    "metadata.root": {
      package: "demo",
      children: [
        {
          "object.entity": {
            name: "Party",
            "@discriminator": "kind",
            children: [
              { "source.rdb": { "@table": "parties" } },
              { "field.long": { name: "id" } },
              { "field.string": { name: "kind", "@required": true } },
              { "field.string": { name: "email" } },
              { "field.string": { name: "tag" } },
              { "identity.primary": { name: "pk", "@fields": ["id"] } },
              ...(opts.withBaseUnique
                ? [{ "identity.secondary": { name: "partyByTag", "@fields": ["tag"] } }]
                : []),
              ...(opts.withBaseWhere !== undefined
                ? [{ "identity.secondary": { name: "partyByEmailWhere", "@fields": ["email"], "@where": opts.withBaseWhere } }]
                : []),
            ],
          },
        },
        {
          "object.entity": {
            name: "Carrier",
            extends: "Party",
            "@discriminatorValue": "Carrier",
            children: [
              { "field.string": { name: "code" } },
              { "field.string": { name: "mcNumber", ...(opts.withSubtypeKeys ? { "@unique": true } : {}) } },
              { "field.string": { name: "dotNumber" } },
              ...(opts.withSubtypeKeys
                ? [
                    // Case 1: inherited base field
                    { "identity.secondary": { name: "carrierByEmail", "@fields": ["email"] } },
                    // Case 2: sibling-shared column
                    { "identity.secondary": { name: "carrierByCode", "@fields": ["code"] } },
                    // Case 3: @expr
                    { "identity.secondary": { name: "carrierDotNorm", "@expr": "coalesce(dot_number, '')" } },
                  ]
                : []),
            ],
          },
        },
        {
          "object.entity": {
            name: "Broker",
            extends: "Party",
            "@discriminatorValue": "Broker",
            children: [
              { "field.string": { name: "code" } },
              { "field.string": { name: "mcNumber" } },
            ],
          },
        },
      ],
    },
  });
}

function hierarchyModel(opts: { includeCorp: boolean }): string {
  return JSON.stringify({
    "metadata.root": {
      package: "billing",
      children: [
        {
          "object.entity": {
            name: "Auth",
            "@discriminator": "kind",
            children: [
              { "source.rdb": { "@table": "tph_uauths" } },
              { "field.long": { name: "id" } },
              // String discriminator so adding CorporateCard tests the index update alone (no enum CHECK change).
              { "field.string": { name: "kind", "@required": true } },
              { "identity.primary": { name: "pk", "@fields": ["id"] } },
            ],
          },
        },
        {
          "object.entity": {
            name: "CouponAuth",
            extends: "Auth",
            "@discriminatorValue": "Coupon",
            children: [
              { "field.string": { name: "cardToken" } },
            ],
          },
        },
        {
          "object.entity": {
            name: "CardAuth",
            extends: "Auth",
            "@discriminatorValue": "Card",
            children: [
              { "field.string": { name: "cardToken" } },
              { "identity.secondary": { name: "cardByToken", "@fields": ["cardToken"] } },
            ],
          },
        },
        ...(opts.includeCorp
          ? [
              {
                "object.entity": {
                  name: "CorporateCardAuth",
                  extends: "CardAuth",
                  "@discriminatorValue": "CorporateCard",
                  children: [],
                },
              },
            ]
          : []),
      ],
    },
  });
}

function makeProject(dialect: "sqlite" | "postgres", modelJson: string): string {
  const root = mkdtempSync(join(tmpdir(), `tph-subtype-uq-${dialect}-`));
  mkdirSync(join(root, "metaobjects"), { recursive: true });
  mkdirSync(join(root, ".metaobjects", "migrations"), { recursive: true });
  writeFileSync(join(root, "metaobjects", "meta.model.json"), modelJson, "utf8");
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

function extractInspectSql(output: string): string {
  const m = /(SELECT \* FROM \(SELECT \*, COUNT\(\*\) OVER[\s\S]+?WHERE _dup_count > 1;)/.exec(output);
  if (!m) throw new Error(`Expected inspect SELECT in output:\n${output}`);
  return m[1]!;
}

describe("TPH subtype unique keys — sqlite end-to-end", () => {
  test("all three cases reject duplicates in the subtype, accept rows of other subtypes, and converge", async () => {
    const root = makeProject("sqlite", partyModel({ withSubtypeKeys: true }));
    const dbUrl = `file:${join(root, "test.db")}`;
    try {
      const m1 = await captured(["migrate", "--from-db", "--cwd", root, "--db", dbUrl, "--slug", "init", "--apply"]);
      expect(m1.exit).toBe(0);
      expect(migrationDirs(root)).toHaveLength(1);

      const client = createClient({ url: dbUrl });
      try {
        // Seed one Carrier row.
        await client.execute(
          `INSERT INTO parties (id, kind, email, code, mc_number, dot_number) VALUES (1, 'Carrier', 'dup@x.test', 'C1', 'MC1', 'DOT1')`,
        );

        // Case 1: duplicate Carrier email refused; duplicate Broker emails & Broker matching Carrier email accepted.
        await expect(
          client.execute(`INSERT INTO parties (id, kind, email, dot_number) VALUES (2, 'Carrier', 'dup@x.test', 'DOT2')`),
        ).rejects.toThrow(/UNIQUE/i);
        await client.execute(`INSERT INTO parties (id, kind, email) VALUES (3, 'Broker', 'dup@x.test')`);
        await client.execute(`INSERT INTO parties (id, kind, email) VALUES (4, 'Broker', 'dup@x.test')`);

        // Case 2a: sibling-shared `code` identity.secondary — duplicate Carrier.code refused; Broker.code duplicates accepted.
        await expect(
          client.execute(`INSERT INTO parties (id, kind, code, dot_number) VALUES (5, 'Carrier', 'C1', 'DOT5')`),
        ).rejects.toThrow(/UNIQUE/i);
        await client.execute(`INSERT INTO parties (id, kind, code) VALUES (6, 'Broker', 'C1')`);
        await client.execute(`INSERT INTO parties (id, kind, code) VALUES (7, 'Broker', 'C1')`);

        // Case 2b: `@unique` on Carrier.mcNumber — duplicate Carrier.mc_number refused; Broker.mc_number accepted.
        await expect(
          client.execute(`INSERT INTO parties (id, kind, mc_number, dot_number) VALUES (8, 'Carrier', 'MC1', 'DOT8')`),
        ).rejects.toThrow(/UNIQUE/i);
        await client.execute(`INSERT INTO parties (id, kind, mc_number) VALUES (9, 'Broker', 'MC1')`);
        await client.execute(`INSERT INTO parties (id, kind, mc_number) VALUES (10, 'Broker', 'MC1')`);

        // Case 3: `@expr: coalesce(dot_number, '')` — second Carrier with NULL dot_number refused; multiple Brokers with NULL accepted.
        await client.execute(`INSERT INTO parties (id, kind, dot_number) VALUES (11, 'Carrier', NULL)`);
        await expect(
          client.execute(`INSERT INTO parties (id, kind, dot_number) VALUES (12, 'Carrier', NULL)`),
        ).rejects.toThrow(/UNIQUE/i);
        await client.execute(`INSERT INTO parties (id, kind, dot_number) VALUES (13, 'Broker', NULL)`);
        await client.execute(`INSERT INTO parties (id, kind, dot_number) VALUES (14, 'Broker', NULL)`);
      } finally {
        client.close();
      }

      // Introspection converges: verify is clean and second migrate writes nothing.
      const v1 = await captured(["verify", "--cwd", root, "--db", dbUrl]);
      expect(v1.exit).toBe(0);
      const m2 = await captured(["migrate", "--from-db", "--cwd", root, "--db", dbUrl]);
      expect(m2.exit).toBe(0);
      expect(migrationDirs(root)).toHaveLength(1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("pre-existing DB: verify flags missing keys; duplicate pre-check refuses without leaking PII; after cleanup migrate succeeds", async () => {
    const root = makeProject("sqlite", partyModel({ withSubtypeKeys: false }));
    const dbUrl = `file:${join(root, "test.db")}`;
    try {
      const m0 = await captured(["migrate", "--from-db", "--cwd", root, "--db", dbUrl, "--slug", "init", "--apply"]);
      expect(m0.exit).toBe(0);

      // Populate rows BEFORE adding unique keys:
      // - 2 Brokers share an email and have NULL dot_number (must NOT trigger Carrier's filtered indexes!)
      // - 6 Carriers share a sensitive email (must trigger carrierByEmail, cap sample PKs at 5, never print the email!)
      // - 2 Carriers also have NULL dot_number (must trigger carrierDotNorm @expr duplicate check!)
      const client = createClient({ url: dbUrl });
      try {
        await client.execute(`INSERT INTO parties (id, kind, email, dot_number) VALUES (1, 'Broker', 'broker-dup@example.test', NULL)`);
        await client.execute(`INSERT INTO parties (id, kind, email, dot_number) VALUES (2, 'Broker', 'broker-dup@example.test', NULL)`);
        for (let i = 10; i < 16; i++) {
          const dot = i >= 14 ? "NULL" : `'DOT-${i}'`;
          await client.execute(
            `INSERT INTO parties (id, kind, email, dot_number) VALUES (${i}, 'Carrier', 'secret-pii-value@example.test', ${dot})`,
          );
        }
      } finally {
        client.close();
      }

      // Add subtype unique keys to the model.
      writeFileSync(join(root, "metaobjects", "meta.model.json"), partyModel({ withSubtypeKeys: true }), "utf8");

      // verify --db reports the missing keys.
      const v1 = await captured(["verify", "--cwd", root, "--db", dbUrl]);
      expect(v1.exit).toBe(1);
      expect(v1.out).toContain("carrierByEmail");
      expect(v1.out).toContain("carrierByCode");
      expect(v1.out).toContain("parties_carrier_mc_number_unique");
      expect(v1.out).toContain("carrierDotNorm");

      // migrate refuses BEFORE writing or applying, names index/table/filter/count/5 PKs/SELECT, never prints PII.
      const mDup = await captured(["migrate", "--from-db", "--cwd", root, "--db", dbUrl, "--slug", "add-uq", "--apply"]);
      expect(mDup.exit).toBe(1);
      expect(migrationDirs(root)).toHaveLength(1); // nothing written!
      expect(mDup.out).toContain(`"carrierByEmail"`);
      expect(mDup.out).toContain(`"carrierDotNorm"`);
      expect(mDup.out).toContain(`"parties"`);
      expect(mDup.out).toContain(`"kind" = 'Carrier'`);
      expect(mDup.out).toContain("1 duplicated key(s)");
      expect(mDup.out).toContain("id=10, id=11, id=12, id=13, id=14");
      expect(mDup.out).toContain("id=14, id=15");
      expect(mDup.out).not.toContain("id=15,"); // carrierByEmail capped at 5
      expect(mDup.out).not.toContain("secret-pii-value@example.test");
      expect(mDup.out).not.toContain("broker-dup@example.test");

      // The printed SELECT actually runs and returns all 6 offending Carrier rows (and zero Brokers).
      const inspectSql = extractInspectSql(mDup.out);
      const c2 = createClient({ url: dbUrl });
      try {
        const res = await c2.execute(inspectSql);
        expect(res.rows.map((r) => Number(r["id"])).sort((a, b) => a - b)).toEqual([10, 11, 12, 13, 14, 15]);
        // Deduplicate the Carriers, leaving duplicate Brokers intact!
        await c2.execute(`DELETE FROM parties WHERE id IN (11, 12, 13, 14, 15)`);
      } finally {
        c2.close();
      }

      // Now migrate succeeds and verify is clean.
      const mOk = await captured(["migrate", "--from-db", "--cwd", root, "--db", dbUrl, "--slug", "add-uq", "--apply"]);
      expect(mOk.exit).toBe(0);
      expect(migrationDirs(root)).toHaveLength(2);
      const v2 = await captured(["verify", "--cwd", root, "--db", dbUrl]);
      expect(v2.exit).toBe(0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("plain base unique index on an existing table with duplicates is also caught before creation", async () => {
    const root = makeProject("sqlite", partyModel({ withSubtypeKeys: false, withBaseUnique: false }));
    const dbUrl = `file:${join(root, "test.db")}`;
    try {
      expect((await captured(["migrate", "--from-db", "--cwd", root, "--db", dbUrl, "--slug", "init", "--apply"])).exit).toBe(0);
      const client = createClient({ url: dbUrl });
      try {
        await client.execute(`INSERT INTO parties (id, kind, tag) VALUES (1, 'Carrier', 'private-tag-val')`);
        await client.execute(`INSERT INTO parties (id, kind, tag) VALUES (2, 'Broker', 'private-tag-val')`);
      } finally {
        client.close();
      }
      writeFileSync(join(root, "metaobjects", "meta.model.json"), partyModel({ withSubtypeKeys: false, withBaseUnique: true }), "utf8");
      const mDup = await captured(["migrate", "--from-db", "--cwd", root, "--db", dbUrl, "--slug", "add-base-uq", "--apply"]);
      expect(mDup.exit).toBe(1);
      expect(migrationDirs(root)).toHaveLength(1);
      expect(mDup.out).toContain(`"partyByTag"`);
      expect(mDup.out).toContain("1 duplicated key(s)");
      expect(mDup.out).toContain("id=1, id=2");
      expect(mDup.out).not.toContain("private-tag-val");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("adding a concrete descendant subtype updates the index in one migration; hand-written @where edit still needs --allow drop-index", async () => {
    const root = makeProject("sqlite", hierarchyModel({ includeCorp: false }));
    const dbUrl = `file:${join(root, "test.db")}`;
    try {
      expect((await captured(["migrate", "--from-db", "--cwd", root, "--db", dbUrl, "--slug", "init", "--apply"])).exit).toBe(0);

      // Add CorporateCardAuth extending CardAuth.
      writeFileSync(join(root, "metaobjects", "meta.model.json"), hierarchyModel({ includeCorp: true }), "utf8");

      // verify --db sees the predicate difference.
      const v1 = await captured(["verify", "--cwd", root, "--db", dbUrl]);
      expect(v1.exit).toBe(1);
      expect(v1.out).toContain("cardByToken");

      // migrate replaces cardByToken in ONE migration WITHOUT --allow drop-index.
      const m1 = await captured(["migrate", "--from-db", "--cwd", root, "--db", dbUrl, "--slug", "add-corp", "--apply"]);
      expect(m1.exit).toBe(0);
      expect(migrationDirs(root)).toHaveLength(2);
      const addDir = migrationDirs(root).find((d) => d.endsWith("-add-corp"))!;
      const upSql = readFileSync(join(root, ".metaobjects", "migrations", addDir, "up.sql"), "utf8");
      expect(upSql).toContain(`DROP INDEX IF EXISTS "cardByToken";`);
      expect(upSql).toContain(`CREATE UNIQUE INDEX "cardByToken" ON "tph_uauths" ("card_token") WHERE ("kind" IN ('Card', 'CorporateCard'));`);

      // Verify runtime enforcement across Card + CorporateCard vs Coupon.
      const client = createClient({ url: dbUrl });
      try {
        await client.execute(`INSERT INTO tph_uauths (id, kind, card_token) VALUES (1, 'Card', 'tok-1')`);
        await expect(
          client.execute(`INSERT INTO tph_uauths (id, kind, card_token) VALUES (2, 'CorporateCard', 'tok-1')`),
        ).rejects.toThrow(/UNIQUE/i);
        await client.execute(`INSERT INTO tph_uauths (id, kind, card_token) VALUES (3, 'Coupon', 'tok-1')`);
        await client.execute(`INSERT INTO tph_uauths (id, kind, card_token) VALUES (4, 'Coupon', 'tok-1')`);
      } finally {
        client.close();
      }

      // Converged: verify is 0 and next migrate is a no-op.
      expect((await captured(["verify", "--cwd", root, "--db", dbUrl])).exit).toBe(0);
      expect((await captured(["migrate", "--from-db", "--cwd", root, "--db", dbUrl])).exit).toBe(0);
      expect(migrationDirs(root)).toHaveLength(2);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }

    // Contrast: editing a hand-written @where on a base index STILL requires --allow drop-index.
    const root2 = makeProject("sqlite", partyModel({ withSubtypeKeys: false, withBaseWhere: `"kind" = 'Carrier'` }));
    const dbUrl2 = `file:${join(root2, "test.db")}`;
    try {
      expect((await captured(["migrate", "--from-db", "--cwd", root2, "--db", dbUrl2, "--slug", "init", "--apply"])).exit).toBe(0);
      writeFileSync(
        join(root2, "metaobjects", "meta.model.json"),
        partyModel({ withSubtypeKeys: false, withBaseWhere: `"kind" IN ('Carrier', 'Broker')` }),
        "utf8",
      );
      const blocked = await captured(["migrate", "--from-db", "--cwd", root2, "--db", dbUrl2, "--slug", "widen-hand", "--apply"]);
      expect(blocked.exit).toBe(1);
      expect(blocked.out).toContain("drop-index");
      expect(migrationDirs(root2)).toHaveLength(1);
    } finally {
      rmSync(root2, { recursive: true, force: true });
    }
  });
});

async function withPgDatabase(fn: (url: string, client: pg.Client) => Promise<void>): Promise<void> {
  const admin = new pg.Client({ connectionString: PG_URL });
  await admin.connect();
  const db = `mt_tphuq_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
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

describe("TPH subtype unique keys — postgres end-to-end (env-gated)", () => {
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

  test("all three cases reject duplicates in the subtype, accept rows of other subtypes, and converge despite PG WHERE rewrites", async () => {
    await withPgDatabase(async (url, client) => {
      const root = makeProject("postgres", partyModel({ withSubtypeKeys: true }));
      try {
        const m1 = await captured(["migrate", "--from-db", "--cwd", root, "--db", url, "--slug", "init", "--apply"]);
        expect(m1.exit).toBe(0);
        expect(migrationDirs(root)).toHaveLength(1);

        await client.query(
          `INSERT INTO parties (id, kind, email, code, mc_number, dot_number) VALUES (1, 'Carrier', 'dup@x.test', 'C1', 'MC1', 'DOT1')`,
        );

        // Case 1: inherited base field
        await expect(
          client.query(`INSERT INTO parties (id, kind, email, dot_number) VALUES (2, 'Carrier', 'dup@x.test', 'DOT2')`),
        ).rejects.toThrow(/duplicate key|unique/i);
        await client.query(`INSERT INTO parties (id, kind, email) VALUES (3, 'Broker', 'dup@x.test')`);
        await client.query(`INSERT INTO parties (id, kind, email) VALUES (4, 'Broker', 'dup@x.test')`);

        // Case 2a: sibling-shared column identity.secondary
        await expect(
          client.query(`INSERT INTO parties (id, kind, code, dot_number) VALUES (5, 'Carrier', 'C1', 'DOT5')`),
        ).rejects.toThrow(/duplicate key|unique/i);
        await client.query(`INSERT INTO parties (id, kind, code) VALUES (6, 'Broker', 'C1')`);
        await client.query(`INSERT INTO parties (id, kind, code) VALUES (7, 'Broker', 'C1')`);

        // Case 2b: subtype @unique
        await expect(
          client.query(`INSERT INTO parties (id, kind, mc_number, dot_number) VALUES (8, 'Carrier', 'MC1', 'DOT8')`),
        ).rejects.toThrow(/duplicate key|unique/i);
        await client.query(`INSERT INTO parties (id, kind, mc_number) VALUES (9, 'Broker', 'MC1')`);
        await client.query(`INSERT INTO parties (id, kind, mc_number) VALUES (10, 'Broker', 'MC1')`);

        // Case 3: @expr coalesce(dot_number, '')
        await client.query(`INSERT INTO parties (id, kind, dot_number) VALUES (11, 'Carrier', NULL)`);
        await expect(
          client.query(`INSERT INTO parties (id, kind, dot_number) VALUES (12, 'Carrier', NULL)`),
        ).rejects.toThrow(/duplicate key|unique/i);
        await client.query(`INSERT INTO parties (id, kind, dot_number) VALUES (13, 'Broker', NULL)`);
        await client.query(`INSERT INTO parties (id, kind, dot_number) VALUES (14, 'Broker', NULL)`);

        // Introspection converges on real Postgres: verify exits 0 and second migrate is a no-op.
        const v1 = await captured(["verify", "--cwd", root, "--db", url]);
        expect(v1.exit).toBe(0);
        const m2 = await captured(["migrate", "--from-db", "--cwd", root, "--db", url]);
        expect(m2.exit).toBe(0);
        expect(migrationDirs(root)).toHaveLength(1);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });
  }, 30000);

  test("pre-existing PG DB: verify flags missing keys; duplicate pre-check refuses without leaking PII; after cleanup migrate succeeds", async () => {
    await withPgDatabase(async (url, client) => {
      const root = makeProject("postgres", partyModel({ withSubtypeKeys: false }));
      try {
        expect((await captured(["migrate", "--from-db", "--cwd", root, "--db", url, "--slug", "init", "--apply"])).exit).toBe(0);

        await client.query(`INSERT INTO parties (id, kind, email, dot_number) VALUES (1, 'Broker', 'broker-dup@example.test', NULL)`);
        await client.query(`INSERT INTO parties (id, kind, email, dot_number) VALUES (2, 'Broker', 'broker-dup@example.test', NULL)`);
        for (let i = 10; i < 16; i++) {
          const dot = i >= 14 ? "NULL" : `'DOT-${i}'`;
          await client.query(
            `INSERT INTO parties (id, kind, email, dot_number) VALUES (${i}, 'Carrier', 'secret-pii-value@example.test', ${dot})`,
          );
        }

        writeFileSync(join(root, "metaobjects", "meta.model.json"), partyModel({ withSubtypeKeys: true }), "utf8");

        const v1 = await captured(["verify", "--cwd", root, "--db", url]);
        expect(v1.exit).toBe(1);
        expect(v1.out).toContain("carrierByEmail");

        const mDup = await captured(["migrate", "--from-db", "--cwd", root, "--db", url, "--slug", "add-uq", "--apply"]);
        expect(mDup.exit).toBe(1);
        expect(migrationDirs(root)).toHaveLength(1);
        expect(mDup.out).toContain(`"carrierByEmail"`);
        expect(mDup.out).toContain(`"carrierDotNorm"`);
        expect(mDup.out).toContain(`"parties"`);
        expect(mDup.out).toMatch(/WHERE .*kind.*=.*'Carrier'/);
        expect(mDup.out).toContain("1 duplicated key(s)");
        expect(mDup.out).toContain("id=10, id=11, id=12, id=13, id=14");
        expect(mDup.out).toContain("id=14, id=15");
        expect(mDup.out).not.toContain("id=15,");
        expect(mDup.out).not.toContain("secret-pii-value@example.test");

        const inspectSql = extractInspectSql(mDup.out);
        const res = await client.query(inspectSql);
        expect(res.rows.map((r: { id: string | number }) => Number(r.id)).sort((a: number, b: number) => a - b)).toEqual([
          10, 11, 12, 13, 14, 15,
        ]);

        await client.query(`DELETE FROM parties WHERE id IN (11, 12, 13, 14, 15)`);

        const mOk = await captured(["migrate", "--from-db", "--cwd", root, "--db", url, "--slug", "add-uq", "--apply"]);
        expect(mOk.exit).toBe(0);
        expect(migrationDirs(root)).toHaveLength(2);
        expect((await captured(["verify", "--cwd", root, "--db", url])).exit).toBe(0);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });
  }, 30000);

  test("adding a concrete descendant subtype updates the PG IN-list index in one migration and converges", async () => {
    await withPgDatabase(async (url, client) => {
      const root = makeProject("postgres", hierarchyModel({ includeCorp: false }));
      try {
        expect((await captured(["migrate", "--from-db", "--cwd", root, "--db", url, "--slug", "init", "--apply"])).exit).toBe(0);

        writeFileSync(join(root, "metaobjects", "meta.model.json"), hierarchyModel({ includeCorp: true }), "utf8");

        const v1 = await captured(["verify", "--cwd", root, "--db", url]);
        expect(v1.exit).toBe(1);
        expect(v1.out).toContain("cardByToken");

        // Replaces in ONE migration without --allow drop-index.
        const m1 = await captured(["migrate", "--from-db", "--cwd", root, "--db", url, "--slug", "add-corp", "--apply"]);
        expect(m1.exit).toBe(0);
        expect(migrationDirs(root)).toHaveLength(2);

        await client.query(`INSERT INTO tph_uauths (id, kind, card_token) VALUES (1, 'Card', 'tok-1')`);
        await expect(
          client.query(`INSERT INTO tph_uauths (id, kind, card_token) VALUES (2, 'CorporateCard', 'tok-1')`),
        ).rejects.toThrow(/duplicate key|unique/i);
        await client.query(`INSERT INTO tph_uauths (id, kind, card_token) VALUES (3, 'Coupon', 'tok-1')`);
        await client.query(`INSERT INTO tph_uauths (id, kind, card_token) VALUES (4, 'Coupon', 'tok-1')`);

        // Introspection converges with PG's `= ANY (ARRAY[...])` rewrite!
        expect((await captured(["verify", "--cwd", root, "--db", url])).exit).toBe(0);
        expect((await captured(["migrate", "--from-db", "--cwd", root, "--db", url])).exit).toBe(0);
        expect(migrationDirs(root)).toHaveLength(2);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });

    // Contrast on real PG: editing a hand-written @where STILL requires --allow drop-index.
    await withPgDatabase(async (url) => {
      const root = makeProject("postgres", partyModel({ withSubtypeKeys: false, withBaseWhere: `"kind" = 'Carrier'` }));
      try {
        expect((await captured(["migrate", "--from-db", "--cwd", root, "--db", url, "--slug", "init", "--apply"])).exit).toBe(0);
        writeFileSync(
          join(root, "metaobjects", "meta.model.json"),
          partyModel({ withSubtypeKeys: false, withBaseWhere: `"kind" IN ('Carrier', 'Broker')` }),
          "utf8",
        );
        const blocked = await captured(["migrate", "--from-db", "--cwd", root, "--db", url, "--slug", "widen-hand", "--apply"]);
        expect(blocked.exit).toBe(1);
        expect(blocked.out).toContain("drop-index");
        expect(migrationDirs(root)).toHaveLength(1);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });
  }, 30000);
});
