// The `iam` library's organisation and sign-in rules, held by the real schema `iam/db` and
// `iam/signin-db` produce.
//
// Each rule here is a UNIQUE KEY or a DEFAULT, so loading the metadata proves nothing about
// it: NULL owners being distinct in a unique key, in particular, is only visible on an
// engine. Both engines `meta migrate` writes for, under both column namings, because
// `uqBuiltInRoleKey`'s and `uqVerifiedEmailDomain`'s predicates are raw SQL naming a physical
// column.
import { describe, expect, test } from "bun:test";
import { PGlite } from "@electric-sql/pglite";
import { LibsqlDialect } from "@libsql/kysely-libsql";
import { Kysely, sql } from "kysely";
import { type MetaData, MetaDataLoader } from "@metaobjectsdev/metadata";
import { librarySources } from "@metaobjectsdev/metadata/library";
import { diff } from "../../src/diff/index.js";
import { emit } from "../../src/emit/index.js";
import { buildExpectedSchema } from "../../src/expected-schema.js";

type Dialect = "sqlite" | "postgres";
type Naming = "snake_case" | "literal";
interface Db {
  exec(text: string): Promise<void>;
  rows(text: string): Promise<Record<string, unknown>[]>;
  close(): Promise<void>;
}

async function open(dialect: Dialect): Promise<Db> {
  if (dialect === "postgres") {
    // PGlite's WASM runtime leaks its own exit status into process.exitCode.
    const hostExitCode = process.exitCode;
    const pg = new PGlite();
    return {
      exec: async (text) => { await pg.exec(text); },
      rows: async (text) => (await pg.query<Record<string, unknown>>(text)).rows,
      close: async () => { await pg.close(); process.exitCode = hostExitCode ?? 0; },
    };
  }
  const k = new Kysely<unknown>({ dialect: new LibsqlDialect({ url: ":memory:" }) });
  await sql.raw("PRAGMA foreign_keys = ON").execute(k);
  return {
    exec: async (text) => {
      for (const s of text.split(";").map((t) => t.trim()).filter(Boolean)) await sql.raw(s).execute(k);
    },
    rows: async (text) => (await sql.raw<Record<string, unknown>>(text).execute(k)).rows,
    close: () => k.destroy(),
  };
}

const uuid = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [TYPE, ACME, BETA, USER, ADMIN] = [uuid(1), uuid(2), uuid(3), uuid(4), uuid(5)];
/** Columns the library names itself, because a partial key's predicate names them. */
const PINNED: Record<string, string> = {
  "iam_role.organisationId": "organisation_id", "iam_email_domain.verifiedAt": "verified_at",
};

for (const dialect of ["sqlite", "postgres"] as const) {
  for (const naming of ["snake_case", "literal"] as const satisfies readonly Naming[]) {
    describe(`the iam library on ${dialect}, ${naming} columns`, () => {
      async function withSchema(
        run: (db: Db, insert: Insert, tables: string[]) => Promise<void>, layer = "iam/db",
      ): Promise<void> {
        const { root, errors } = await new MetaDataLoader({ strict: true }).load(librarySources([layer]));
        expect(errors).toEqual([]);
        // The project's naming, stamped on the root as the config loader does.
        (root as MetaData & { physicalNaming: unknown }).physicalNaming = { columns: naming, tables: "snake_case" };
        const expected = buildExpectedSchema(root, { dialect });
        const initial = await diff({ expected, actual: { tables: [], views: [] }, dialect });
        const db = await open(dialect);
        const column = (field: string): string =>
          // Two fields are pinned by `column` (see PINNED); every other name is the strategy's.
          naming === "snake_case" ? field.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`) : field;
        const insert: Insert = (table, row) => {
          const names = Object.keys(row).map((f) => `"${PINNED[`${table}.${f}`] ?? column(f)}"`);
          return db.exec(`INSERT INTO "${table}" (${names.join(", ")}) VALUES (${
            Object.values(row).map((v) => `'${v}'`).join(", ")})`);
        };
        try {
          await db.exec(emit(initial.changes, { dialect, expectedSchema: expected }).up);
          await insert("iam_group_type", { id: TYPE, key: "tenant", name: "Tenant" });
          for (const [id, key] of [[ACME, "acme"], [BETA, "beta"]] as const) {
            await insert("iam_group", { id, groupTypeId: TYPE, organisationId: id, key, name: key });
          }
          await run(db, insert, expected.tables.map((t) => t.name).sort());
        } finally {
          await db.close();
        }
      }

      test("two organisations each have a group with the same key, one organisation does not", () =>
        withSchema(async (_db, insert) => {
          const team = { groupTypeId: TYPE, key: "finance", name: "Finance" };
          await insert("iam_group", { id: uuid(10), organisationId: ACME, ...team });
          await insert("iam_group", { id: uuid(11), organisationId: BETA, ...team });
          await expect(insert("iam_group", { id: uuid(12), organisationId: ACME, ...team })).rejects.toThrow();
          await expect(insert("iam_group", { id: uuid(13), groupTypeId: TYPE, key: "x", name: "X" })).rejects.toThrow();
        }));

      test("an organisation is deleted once nothing else names it", () =>
        withSchema(async (db, insert) => {
          await insert("iam_group", { id: uuid(10), groupTypeId: TYPE, organisationId: ACME, key: "t", name: "T" });
          const drop = (id: string) => db.exec(`DELETE FROM "iam_group" WHERE "id" = '${id}'`);
          await expect(drop(ACME)).rejects.toThrow();
          await drop(uuid(10));
          await drop(ACME);
          expect((await db.rows(`SELECT "key" FROM "iam_group"`)).map((r) => r.key)).toEqual(["beta"]);
        }));

      test("a role belongs to one organisation, beside built-in roles", () =>
        withSchema(async (_db, insert) => {
          const role = (n: number, organisationId?: string) =>
            insert("iam_role", { id: uuid(n), key: "admin", name: "Admin", ...(organisationId && { organisationId }) });
          await role(20);
          await role(21, ACME);
          await role(22, BETA);
          // Within one organisation, and among the built-in roles, the key is unique.
          await expect(role(23, ACME)).rejects.toThrow();
          await expect(role(24)).rejects.toThrow();
        }));

      test("a membership naming only its participants is active and added by hand", () =>
        withSchema(async (db, insert) => {
          await insert("iam_user", { id: USER, username: "ada", email: "ada@example.com" });
          await insert("iam_group_member", { userId: USER, groupId: ACME });
          await insert("iam_group_member", { userId: USER, groupId: BETA, status: "invited", source: "invitation" });
          const rows = await db.rows(`SELECT "status", "source" FROM "iam_group_member" ORDER BY "status"`);
          expect(rows.map((r) => ({ ...r }))).toEqual([
            { status: "active", source: "manual" },
            { status: "invited", source: "invitation" },
          ]);
        }));

      test("`iam/signin-db` adds six tables, and `iam/db` has none of them", async () => {
        let before: string[] = [];
        await withSchema(async (_db, _insert, tables) => { before = tables; });
        expect(before).toEqual([
          "iam_group", "iam_group_member", "iam_group_member_role", "iam_group_type",
          "iam_permission", "iam_role", "iam_role_permission", "iam_user", "iam_user_role",
        ]);
        await withSchema(async (_db, _insert, tables) => {
          expect(tables.filter((t) => !before.includes(t))).toEqual([
            "iam_api_token", "iam_email_domain", "iam_invitation", "iam_session",
            "iam_sign_in_connection", "iam_user_identity",
          ]);
          expect(tables).toHaveLength(before.length + 6);
        }, "iam/signin-db");
      });

      const LATER = "2030-01-01T00:00:00Z";
      const withSignIn = (run: (db: Db, insert: Insert) => Promise<void>) =>
        withSchema(async (db, insert) => {
          await insert("iam_user", { id: USER, username: "ada", email: "ada@example.com" });
          await insert("iam_user", { id: ADMIN, username: "grace", email: "grace@example.com" });
          await run(db, insert);
        }, "iam/signin-db");

      test("an outside id is unique per connection, never across connections", () =>
        withSignIn(async (db, insert) => {
          const [one, two] = [uuid(30), uuid(31)];
          const connection = { protocol: "oidc", issuer: "https://login.example.com" };
          await insert("iam_sign_in_connection", { id: one, organisationId: ACME, name: "Staff", ...connection });
          await insert("iam_sign_in_connection", { id: two, organisationId: BETA, name: "Staff", ...connection });
          for (const [i, field] of (["subject", "externalId"] as const).entries()) {
            const link = (n: number, connectionId: string, userId: string) =>
              insert("iam_user_identity", { id: uuid(40 + 10 * i + n), userId, connectionId, [field]: "u-1" });
            await link(0, one, USER);
            await link(1, two, USER);
            await expect(link(2, one, ADMIN)).rejects.toThrow();
          }
          // The connection cannot be deleted while a user signs in through it.
          await expect(db.exec(`DELETE FROM "iam_sign_in_connection"`)).rejects.toThrow();
        }));

      test("any organisation may claim a domain, and one holds it verified", () =>
        withSignIn(async (_db, insert) => {
          const claim = (n: number, organisationId: string, verifiedAt?: string) =>
            insert("iam_email_domain", {
              id: uuid(n), organisationId, domain: n < 60 ? "example.com" : "example.org",
              verificationRecord: `proof-${n}`, ...(verifiedAt && { verifiedAt }),
            });
          await claim(50, ACME);
          await claim(51, BETA, LATER);
          await expect(claim(52, ACME)).rejects.toThrow();
          await claim(60, ACME, LATER);
          await expect(claim(61, BETA, LATER)).rejects.toThrow();
        }));

      test("a token hash is unique, and the rows go with their user but not with whoever made them", () =>
        withSignIn(async (db, insert) => {
          const token = { tokenPrefix: "mo_a1", expiresAt: LATER };
          await insert("iam_session", { id: uuid(70), userId: USER, tokenHash: "h1", ...token });
          await expect(
            insert("iam_session", { id: uuid(71), userId: ADMIN, tokenHash: "h1", ...token }),
          ).rejects.toThrow();
          await insert("iam_api_token", {
            id: uuid(72), userId: USER, organisationId: ACME, name: "Export", tokenHash: "h2",
            createdByUserId: ADMIN, ...token,
          });
          await insert("iam_invitation", {
            id: uuid(73), organisationId: ACME, email: "new@example.com", tokenHash: "h3",
            invitedByUserId: ADMIN, ...token,
          });
          expect((await db.rows(`SELECT "status" FROM "iam_invitation"`)).map((r) => r.status)).toEqual(["pending"]);

          const count = async (table: string) => (await db.rows(`SELECT "id" FROM "${table}"`)).length;
          const removeUser = (id: string) => db.exec(`DELETE FROM "iam_user" WHERE "id" = '${id}'`);
          await removeUser(ADMIN);
          expect([await count("iam_api_token"), await count("iam_invitation")]).toEqual([1, 1]);
          await removeUser(USER);
          expect([await count("iam_api_token"), await count("iam_session")]).toEqual([0, 0]);
        }));
    });
  }
}

type Insert = (table: string, row: Record<string, string>) => Promise<void>;
