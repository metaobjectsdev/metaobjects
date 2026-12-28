/**
 * A rename the model records keeps every row, on SQLite, on D1 and on Postgres.
 *
 * Each case builds a database from the model as it was, puts rows in it, plans the model as it
 * is, applies that and reads the rows back under their new names. The second plan must be
 * empty. A case runs twice: against a database that knows nothing about the model
 * (`introspected`), and with the model item of each table and column as the committed schema
 * file records it (`recorded`).
 *
 * Postgres is skipped when MIGRATE_TS_PG_URL is not set. It works in a database of its own.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Kysely, PostgresDialect, sql } from "kysely";
import { LibsqlDialect } from "@libsql/kysely-libsql";
import { Pool } from "pg";
import { InMemoryStringSource, MetaDataLoader } from "@metaobjectsdev/metadata";
import { buildExpectedSchema } from "../../src/expected-schema.js";
import { diff } from "../../src/diff/index.js";
import { renderD1Files } from "../../src/emit/d1.js";
import { emit } from "../../src/emit/index.js";
import { introspectPostgres } from "../../src/introspect/postgres.js";
import { introspectSqlite } from "../../src/introspect/sqlite.js";
import { withRecordedOrigins } from "../../src/recorded-origins.js";
import { splitSqlStatements } from "../../src/sql/split-statements.js";
import { pgPoolCloser } from "../support/pg-pool-close.js";
import type { AllowOptions, SchemaSnapshot } from "../../src/types.js";

type Node = Record<string, unknown>;
type Db = Kysely<Record<string, unknown>>;
type Engine = "sqlite" | "d1" | "postgres";
type Knows = "introspected" | "recorded";

const PG_URL = process.env["MIGRATE_TS_PG_URL"];

const node = (type: string, body: Node): Node => ({ [type]: body });
const str = (name: string, more: Node = {}): Node => node("field.string", { name, ...more });
const pk = [node("field.long", { name: "id" }), node("identity.primary", { name: "pk", "@fields": ["id"] })];
const entity = (name: string, children: Node[], more: Node = {}): Node =>
  node("object.entity", { name, ...more, children: [...pk, ...children] });
const table = (more: Node = {}): Node => node("source.rdb", more);
const was = (names: Record<string, string>): Node => ({ "@renamedFrom": names });

interface Case {
  name: string;
  before: Node[];
  after: Node[];
  /** The package of the model before; the model after is always `acme`. */
  packageBefore?: string;
  seed: string[];
  read: string;
  rows: Record<string, unknown>[];
  /** What the plan holds, in order. */
  plan: string[];
  /** Default both. */
  knows?: Knows[];
  engines?: Engine[];
  allow?: AllowOptions;
}

const customer = (field: Node): Node => entity("Customer", [table(), field]);
const seedCustomer = ["INSERT INTO customers (id, email) VALUES (1, 'a@x'), (2, 'b@x')"];

const CASES: Case[] = [
  {
    name: "a renamed field, and its column with it",
    before: [customer(str("email"))],
    after: [customer(str("contactEmail", was({ name: "acme::Customer.email" })))],
    seed: seedCustomer,
    read: "SELECT id, contact_email FROM customers ORDER BY id",
    rows: [{ id: 1, contact_email: "a@x" }, { id: 2, contact_email: "b@x" }],
    plan: ["rename-column"],
  },
  {
    name: "a renamed field that keeps its column changes nothing",
    before: [customer(str("email"))],
    after: [customer(str("contactEmail", { "@column": "email", ...was({ name: "acme::Customer.email" }) }))],
    seed: seedCustomer,
    read: "SELECT id, email FROM customers ORDER BY id",
    rows: [{ id: 1, email: "a@x" }, { id: 2, email: "b@x" }],
    plan: [],
  },
  {
    name: "a renamed column whose field stays, with the old column written down",
    before: [customer(str("email", { "@column": "e_mail" }))],
    after: [customer(str("email", { "@column": "mail_address", ...was({ column: "public.customers.e_mail" }) }))],
    seed: ["INSERT INTO customers (id, e_mail) VALUES (1, 'a@x')"],
    read: "SELECT id, mail_address FROM customers",
    rows: [{ id: 1, mail_address: "a@x" }],
    plan: ["rename-column"],
  },
  {
    name: "a renamed column whose field stays needs no line when the origin is recorded",
    before: [customer(str("email", { "@column": "e_mail" }))],
    after: [customer(str("email", { "@column": "mail_address" }))],
    seed: ["INSERT INTO customers (id, e_mail) VALUES (1, 'a@x')"],
    read: "SELECT id, mail_address FROM customers",
    rows: [{ id: 1, mail_address: "a@x" }],
    plan: ["rename-column"],
    knows: ["recorded"],
  },
  {
    name: "a field renamed twice: the old name this database has is the one used",
    before: [customer(str("email"))],
    after: [customer(str("contactEmail", was({ name: "acme::Customer.mail, acme::Customer.email" })))],
    seed: seedCustomer,
    read: "SELECT count(contact_email) AS n FROM customers",
    rows: [{ n: 2 }],
    plan: ["rename-column"],
  },
  {
    name: "a renamed field that also becomes required is renamed, then changed",
    before: [customer(str("email"))],
    after: [customer(str("contactEmail", { "@required": true, ...was({ name: "acme::Customer.email" }) }))],
    seed: seedCustomer,
    read: "SELECT id, contact_email FROM customers ORDER BY id",
    rows: [{ id: 1, contact_email: "a@x" }, { id: 2, contact_email: "b@x" }],
    plan: ["rename-column", "change-column-nullable"],
    allow: { nullableToNotNull: true },
  },
  {
    name: "a renamed field that also changes its type",
    before: [customer(str("email", { "@maxLength": 40 }))],
    after: [customer(str("contactEmail", { "@maxLength": 80, ...was({ name: "acme::Customer.email" }) }))],
    seed: seedCustomer,
    read: "SELECT id, contact_email FROM customers ORDER BY id",
    rows: [{ id: 1, contact_email: "a@x" }, { id: 2, contact_email: "b@x" }],
    plan: ["rename-column", "change-column-type"],
    engines: ["postgres"],
    allow: { typeChange: true },
  },
  {
    name: "a renamed entity, and its table with it",
    before: [entity("Customer", [table(), str("email")])],
    after: [entity("Client", [table(), str("email")], was({ name: "acme::Customer" }))],
    seed: seedCustomer,
    read: "SELECT id, email FROM clients ORDER BY id",
    rows: [{ id: 1, email: "a@x" }, { id: 2, email: "b@x" }],
    plan: ["rename-table"],
  },
  {
    name: "a renamed table whose entity stays, with the old table written down",
    before: [entity("Customer", [table({ "@table": "crm_people" }), str("email")])],
    after: [entity("Customer", [table({ "@table": "crm_contacts", ...was({ table: "public.crm_people" }) }), str("email")])],
    seed: ["INSERT INTO crm_people (id, email) VALUES (1, 'a@x')"],
    read: "SELECT id, email FROM crm_contacts",
    rows: [{ id: 1, email: "a@x" }],
    plan: ["rename-table"],
  },
  {
    name: "a renamed table whose entity stays needs no line when the origin is recorded",
    before: [entity("Customer", [table({ "@table": "crm_people" }), str("email")])],
    after: [entity("Customer", [table({ "@table": "crm_contacts" }), str("email")])],
    seed: ["INSERT INTO crm_people (id, email) VALUES (1, 'a@x')"],
    read: "SELECT id, email FROM crm_contacts",
    rows: [{ id: 1, email: "a@x" }],
    plan: ["rename-table"],
    knows: ["recorded"],
  },
  {
    name: "a table and a column of it renamed together",
    before: [entity("Customer", [table(), str("email")])],
    after: [entity("Client", [table(), str("contactEmail", was({ name: "acme::Client.email" }))], was({ name: "acme::Customer" }))],
    seed: seedCustomer,
    read: "SELECT id, contact_email FROM clients ORDER BY id",
    rows: [{ id: 1, contact_email: "a@x" }, { id: 2, contact_email: "b@x" }],
    plan: ["rename-table", "rename-column"],
  },
  {
    name: "a renamed package leaves the database alone",
    packageBefore: "legacy",
    before: [customer(str("email"))],
    after: [entity("Customer", [table(), str("email")], was({ name: "legacy::Customer" }))],
    seed: seedCustomer,
    read: "SELECT count(*) AS n FROM customers",
    rows: [{ n: 2 }],
    plan: [],
  },
  {
    name: "a renamed field of an abstract base is renamed in every table that has it",
    before: [
      node("object.entity", { name: "Base", abstract: true, children: [...pk, str("note")] }),
      node("object.entity", { name: "Cat", extends: "Base", children: [table()] }),
      node("object.entity", { name: "Dog", extends: "Base", children: [table()] }),
    ],
    after: [
      node("object.entity", { name: "Base", abstract: true, children: [...pk, str("remark", was({ name: "acme::Base.note" }))] }),
      node("object.entity", { name: "Cat", extends: "Base", children: [table()] }),
      node("object.entity", { name: "Dog", extends: "Base", children: [table()] }),
    ],
    seed: ["INSERT INTO cats (id, note) VALUES (1, 'c')", "INSERT INTO dogs (id, note) VALUES (1, 'd')"],
    read: "SELECT cats.remark AS cat, dogs.remark AS dog FROM cats, dogs",
    rows: [{ cat: "c", dog: "d" }],
    plan: ["rename-column", "rename-column"],
  },
  {
    name: "a renamed field of a subtype that shares its base's table",
    before: [
      node("object.entity", { name: "Party", "@discriminator": "kind", children: [...pk, table(), node("field.enum", { name: "kind", "@values": ["PERSON", "FIRM"], "@required": true })] }),
      node("object.entity", { name: "Person", extends: "Party", "@discriminatorValue": "PERSON", children: [str("nick")] }),
      node("object.entity", { name: "Firm", extends: "Party", "@discriminatorValue": "FIRM", children: [str("vat")] }),
    ],
    after: [
      node("object.entity", { name: "Party", "@discriminator": "kind", children: [...pk, table(), node("field.enum", { name: "kind", "@values": ["PERSON", "FIRM"], "@required": true })] }),
      node("object.entity", { name: "Person", extends: "Party", "@discriminatorValue": "PERSON", children: [str("alias", was({ name: "acme::Person.nick" }))] }),
      node("object.entity", { name: "Firm", extends: "Party", "@discriminatorValue": "FIRM", children: [str("vat")] }),
    ],
    seed: ["INSERT INTO parties (id, kind, nick) VALUES (1, 'PERSON', 'Bo')"],
    read: "SELECT id, alias FROM parties",
    rows: [{ id: 1, alias: "Bo" }],
    plan: ["rename-column"],
  },
  {
    name: "a renamed member of a flattened value object",
    before: [
      node("object.value", { name: "Address", children: [str("city"), str("zip")] }),
      entity("Customer", [table(), node("field.object", { name: "home", "@objectRef": "Address", "@storage": "flattened" })]),
    ],
    after: [
      node("object.value", { name: "Address", children: [str("town", was({ name: "acme::Address.city" })), str("zip")] }),
      entity("Customer", [table(), node("field.object", { name: "home", "@objectRef": "Address", "@storage": "flattened" })]),
    ],
    seed: ["INSERT INTO customers (id, home_city, home_zip) VALUES (1, 'Oslo', '1')"],
    read: "SELECT home_town, home_zip FROM customers",
    rows: [{ home_town: "Oslo", home_zip: "1" }],
    plan: ["rename-column"],
  },
  {
    name: "a renamed flattened field renames each column it writes",
    before: [
      node("object.value", { name: "Address", children: [str("city"), str("zip")] }),
      entity("Customer", [table(), node("field.object", { name: "home", "@objectRef": "Address", "@storage": "flattened" })]),
    ],
    after: [
      node("object.value", { name: "Address", children: [str("city"), str("zip")] }),
      entity("Customer", [table(), node("field.object", { name: "house", "@objectRef": "Address", "@storage": "flattened", ...was({ name: "acme::Customer.home" }) })]),
    ],
    seed: ["INSERT INTO customers (id, home_city, home_zip) VALUES (1, 'Oslo', '1')"],
    read: "SELECT house_city, house_zip FROM customers",
    rows: [{ house_city: "Oslo", house_zip: "1" }],
    plan: ["rename-column", "rename-column"],
  },
  {
    name: "the indexes, checks and foreign keys of a renamed column and table go with it",
    before: [
      entity("Customer", [table(), str("email", { "@required": true }), node("field.enum", { name: "tier", "@values": ["A", "B"] }),
        node("identity.secondary", { name: "byEmail", "@fields": ["email"] })]),
      entity("Order", [table(), node("field.long", { name: "customerId" }),
        node("identity.reference", { name: "customer", "@fields": ["customerId"], "@references": "Customer" })]),
    ],
    after: [
      entity("Client", [table(), str("contactEmail", { "@required": true, ...was({ name: "acme::Customer.email" }) }),
        node("field.enum", { name: "level", "@values": ["A", "B"], ...was({ name: "acme::Customer.tier" }) }),
        node("identity.secondary", { name: "byEmail", "@fields": ["contactEmail"] })], was({ name: "acme::Customer" })),
      entity("Order", [table(), node("field.long", { name: "clientId", ...was({ name: "acme::Order.customerId" }) }),
        node("identity.reference", { name: "customer", "@fields": ["clientId"], "@references": "Client" })]),
    ],
    seed: ["INSERT INTO customers (id, email, tier) VALUES (1, 'a@x', 'A')", "INSERT INTO orders (id, customer_id) VALUES (7, 1)"],
    read: "SELECT orders.id, clients.contact_email, clients.level FROM orders JOIN clients ON clients.id = orders.client_id",
    rows: [{ id: 7, contact_email: "a@x", level: "A" }],
    plan: [], // differs per engine; the empty second plan and the rows are the proof
  },
  {
    name: "a table moved to another schema, with the old one written down",
    before: [entity("Customer", [table({ "@schema": "rf_old" }), str("email")])],
    after: [entity("Customer", [table({ "@schema": "rf_new", ...was({ table: "rf_old.customers" }) }), str("email")])],
    seed: ["INSERT INTO rf_old.customers (id, email) VALUES (1, 'a@x')"],
    read: "SELECT id, email FROM rf_new.customers",
    rows: [{ id: 1, email: "a@x" }],
    plan: ["rename-table"],
    engines: ["postgres"],
  },
  {
    name: "a table moved to another schema needs no line when the origin is recorded",
    before: [entity("Customer", [table({ "@schema": "rf_old" }), str("email")])],
    after: [entity("Customer", [table({ "@schema": "rf_new" }), str("email")])],
    seed: ["INSERT INTO rf_old.customers (id, email) VALUES (1, 'a@x')"],
    read: "SELECT id, email FROM rf_new.customers",
    rows: [{ id: 1, email: "a@x" }],
    plan: ["rename-table"],
    engines: ["postgres"],
    knows: ["recorded"],
  },
  {
    name: "a table moved out of the default schema and renamed, with a column",
    before: [entity("Customer", [table(), str("email")])],
    after: [entity("Client", [table({ "@schema": "rf_new", ...was({ table: "public.customers" }) }),
      str("contactEmail", was({ column: "public.customers.email" }))], was({ name: "acme::Customer" }))],
    seed: seedCustomer,
    read: "SELECT id, contact_email FROM rf_new.clients ORDER BY id",
    rows: [{ id: 1, contact_email: "a@x" }, { id: 2, contact_email: "b@x" }],
    plan: ["rename-table", "rename-column"],
    engines: ["postgres"],
  },
];

async function expectedOf(pkg: string, children: Node[], dialect: Engine): Promise<SchemaSnapshot> {
  const text = JSON.stringify({ "metadata.root": { package: pkg, children } });
  const loaded = await new MetaDataLoader().load([new InMemoryStringSource(text)]);
  expect(loaded.errors.map((e) => e.message)).toEqual([]);
  return buildExpectedSchema(loaded.root, { dialect });
}

function suite(engine: Engine, open: () => Promise<{ db: Db; close: () => Promise<void> }>): void {
  const read = (db: Db): Promise<SchemaSnapshot> => (engine === "postgres" ? introspectPostgres(db) : introspectSqlite(db));
  const apply = async (db: Db, text: string): Promise<void> => {
    const statements = splitSqlStatements(text);
    if (engine !== "d1") {
      for (const stmt of statements) await sql.raw(stmt).execute(db);
      return;
    }
    // D1 runs a migration file as one transaction, with foreign keys enforced.
    await sql.raw("PRAGMA foreign_keys = ON").execute(db);
    await db.transaction().execute(async (tx) => {
      for (const stmt of statements) await sql.raw(stmt).execute(tx);
    });
  };

  for (const c of CASES) {
    if (c.engines !== undefined && !c.engines.includes(engine)) continue;
    for (const knows of c.knows ?? (["introspected", "recorded"] as const)) {
      test(`${c.name} (${knows})`, async () => {
        const { db, close } = await open();
        try {
          const before = await expectedOf(c.packageBefore ?? "acme", c.before, engine);
          const after = await expectedOf("acme", c.after, engine);
          const create = await diff({ expected: before, actual: await read(db), dialect: engine });
          await apply(db, emit(create.changes, { dialect: engine, expectedSchema: before }).up);
          for (const s of c.seed) await sql.raw(s).execute(db);

          const live = await read(db);
          const actual = knows === "recorded" ? withRecordedOrigins(live, before) : live;
          const r = await diff({ expected: after, actual, dialect: engine, ...(c.allow !== undefined ? { allow: c.allow } : {}) });
          expect(r.blocked).toEqual([]);
          if (c.plan.length > 0 || !c.name.startsWith("the indexes")) expect(r.changes.map((x): string => x.kind)).toEqual(c.plan);
          const files = engine === "d1"
            ? renderD1Files(r.changes, after, actual.meta, actual)
            : [emit(r.changes, { dialect: engine, expectedSchema: after, actualSchema: actual })];
          for (const f of files) await apply(db, f.up);
          const rowsOf = async (q: string) => (await sql.raw<Record<string, unknown>>(q).execute(db)).rows
            .map((row) => Object.fromEntries(Object.entries(row).map(([k, v]) => [k, /^\d+$/.test(String(v)) && k !== "home_zip" && k !== "house_zip" ? Number(v) : v])));
          expect(await rowsOf(c.read)).toEqual(c.rows);
          const again = await diff({ expected: after, actual: await read(db), dialect: engine });
          expect(again.changes).toEqual([]);

          // And back: the down returns the database to the model before, rows included.
          // A D1 rebuild of a referenced table has no down of its own, by design.
          if (engine === "d1" && files.some((f) => f.recreatedTables.size > 0)) return;
          for (const f of [...files].reverse()) await apply(db, f.down);
          expect((await diff({ expected: before, actual: await read(db), dialect: engine })).changes).toEqual([]);
          for (const f of files) await apply(db, f.up);
          expect(await rowsOf(c.read)).toEqual(c.rows);
        } finally {
          await close();
        }
      });
    }
  }
}

describe.each(["sqlite", "d1"] as const)("a rename the model records keeps the rows (%s)", (engine) => {
  suite(engine, async () => {
    const dir = mkdtempSync(join(process.env["DEV_SCRATCH"] ?? tmpdir(), "renamed-from-"));
    const db: Db = new Kysely({ dialect: new LibsqlDialect({ url: `file:${join(dir, "t.db")}` }) });
    return { db, close: async () => { await db.destroy(); rmSync(dir, { recursive: true, force: true }); } };
  });
});

describe("a rename the model records keeps the rows (Postgres)", () => {
  if (!PG_URL) {
    test.skip("skipped — MIGRATE_TS_PG_URL not set", () => {});
    return;
  }
  const name = `renamed_from_${process.pid}`;
  const admin = new Pool({ connectionString: PG_URL, max: 1 });
  const url = new URL(PG_URL);
  url.pathname = `/${name}`;
  beforeAll(async () => { await admin.query(`DROP DATABASE IF EXISTS ${name}`); await admin.query(`CREATE DATABASE ${name}`); });
  afterAll(async () => { await admin.query(`DROP DATABASE IF EXISTS ${name}`); await admin.end(); });
  suite("postgres", async () => {
    const pool = new Pool({ connectionString: url.toString() });
    const db: Db = new Kysely({ dialect: new PostgresDialect({ pool }) });
    const closePool = pgPoolCloser(pool, () => db.destroy());
    for (const s of ["public", "rf_old", "rf_new"]) await sql.raw(`DROP SCHEMA IF EXISTS ${s} CASCADE`).execute(db);
    await sql.raw("CREATE SCHEMA public").execute(db);
    return { db, close: closePool };
  });
});
