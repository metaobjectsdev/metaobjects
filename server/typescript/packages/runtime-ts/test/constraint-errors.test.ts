// A2 — a constraint violation must not return 500 with the query and its bound parameters.
//
// A generated CRUD route had no try/catch around its write, so a driver error reached the
// framework's default handler and the caller got:
//
//   HTTP/1.1 500 Internal Server Error
//   {"statusCode":500,"error":"Internal Server Error","message":"Failed query: insert into
//    \"tickets\" (…) values (null, ?, ?, ?, ?, null, ?) …\nparams: 999,x,y,OPEN,2026-…"}
//
// The status is wrong (a client-supplied FK that does not exist is a client error) and the
// body carries the SQL and the bound VALUES — on a POST holding PII or a token, that is
// user data reflected to an unauthenticated caller out of generated code.
//
// Found by POSTing a non-existent customerId to a from-scratch generated app.

import { describe, test, expect } from "bun:test";
import { Database } from "bun:sqlite";
import { createClient } from "@libsql/client";
import {
  classifyConstraintError,
  withConstraintMapping,
  RedactedDatabaseError,
  type ConstraintKind,
} from "../src/constraint-errors.js";
import { ConstraintViolationError } from "../src/errors.js";

/** Verbatim shapes the supported drivers actually throw. */
const SQLITE_FK = Object.assign(new Error("SQLITE_CONSTRAINT_FOREIGNKEY: FOREIGN KEY constraint failed"), {
  code: "SQLITE_CONSTRAINT_FOREIGNKEY",
});
const SQLITE_UNIQUE = Object.assign(
  new Error("SQLITE_CONSTRAINT_UNIQUE: UNIQUE constraint failed: customers.email"),
  { code: "SQLITE_CONSTRAINT_UNIQUE" },
);
const PG_FK = Object.assign(new Error('insert or update on table "tickets" violates foreign key constraint'), {
  code: "23503",
});
const PG_UNIQUE = Object.assign(new Error('duplicate key value violates unique constraint'), { code: "23505" });
const PG_CHECK = Object.assign(new Error('new row violates check constraint'), { code: "23514" });

describe("A2 — constraint classification", () => {
  test("recognises foreign-key violations on both engines as 409", () => {
    for (const err of [SQLITE_FK, PG_FK]) {
      const f = classifyConstraintError(err);
      expect(f?.status).toBe(409);
      expect(f?.body).toEqual({ error: "constraint_violation", constraint: "foreign_key" });
    }
  });

  test("recognises unique violations as 409 and check violations as 400", () => {
    expect(classifyConstraintError(SQLITE_UNIQUE)?.status).toBe(409);
    expect(classifyConstraintError(PG_UNIQUE)?.body.constraint).toBe("unique");
    expect(classifyConstraintError(PG_CHECK)?.status).toBe(400);
  });

  test("the response body NEVER carries the query or its parameters", () => {
    // The whole point. Assert on the serialized body, since that is what ships.
    const leaky = Object.assign(
      new Error(
        'Failed query: insert into "tickets" ("id","customer_id") values (null, ?) returning "id"\n' +
          "params: 999,secret@example.test,tok_live_abc123",
      ),
      { code: "SQLITE_CONSTRAINT_FOREIGNKEY" },
    );
    const body = JSON.stringify(classifyConstraintError(leaky)?.body);
    expect(body).not.toContain("insert into");
    expect(body).not.toContain("params");
    expect(body).not.toContain("secret@example.test");
    expect(body).not.toContain("tok_live_abc123");
  });

  test("an unrelated error is NOT misclassified as a constraint problem", () => {
    expect(classifyConstraintError(new Error("connection refused"))).toBeUndefined();
    expect(classifyConstraintError(undefined)).toBeUndefined();
    expect(classifyConstraintError({ nope: true })).toBeUndefined();
  });
});

describe("A2 — the wrapped shape drivers ACTUALLY throw", () => {
  // The first cut of the classifier read only the top-level code+message and therefore
  // matched NOTHING against a real libsql server: Drizzle wraps every driver failure in a
  // DrizzleQueryError whose own message is "Failed query: <sql>\nparams: <values>", with
  // the constraint one level down in `cause`. Captured verbatim from a live server.
  const drizzleWrapped = Object.assign(
    new Error(
      'Failed query: insert into "tickets" ("id","customer_id") values (null, ?)\n' +
        "params: 999,x,y,OPEN",
    ),
    {
      name: "DrizzleQueryError",
      query: 'insert into "tickets" ("id","customer_id") values (null, ?)',
      params: [999, "x", "y", "OPEN"],
      // NOTE the code here is the GENERIC SQLITE_CONSTRAINT, not the extended
      // SQLITE_CONSTRAINT_FOREIGNKEY — the message carries the discriminating word.
      cause: Object.assign(new Error("SQLITE_CONSTRAINT: FOREIGN KEY constraint failed"), {
        code: "SQLITE_CONSTRAINT",
      }),
    },
  );

  test("classifies through the cause chain", () => {
    const f = classifyConstraintError(drizzleWrapped);
    expect(f?.status).toBe(409);
    expect(f?.body.constraint).toBe("foreign_key");
  });

  test("and STILL does not leak the wrapper's query or params", () => {
    const body = JSON.stringify(classifyConstraintError(drizzleWrapped)?.body);
    expect(body).not.toContain("insert into");
    expect(body).not.toContain("999");
  });

  test("survives a self-referential cause without hanging", () => {
    const loop = new Error("weird") as Error & { cause?: unknown };
    loop.cause = loop;
    expect(classifyConstraintError(loop)).toBeUndefined();
  });
});

describe("A2 — withConstraintMapping", () => {
  test("passes a successful write straight through", async () => {
    const out = await withConstraintMapping(async () => "ok", () => "mapped");
    expect(out).toBe("ok");
  });

  test("maps a constraint failure instead of throwing", async () => {
    const out = await withConstraintMapping(
      async () => {
        throw SQLITE_FK;
      },
      (f) => `${f.status}:${f.body.constraint}`,
    );
    expect(out).toBe("409:foreign_key");
  });

  test("an unrecognised driver error is LOGGED in full and rethrown REDACTED", async () => {
    const logged: unknown[] = [];
    await expect(
      withConstraintMapping(
        async () => {
          throw new Error("Failed query: select * from secrets\nparams: tok_live_abc123");
        },
        () => "mapped",
        (e) => logged.push(e),
      ),
    ).rejects.toBeInstanceOf(RedactedDatabaseError);

    // The operator keeps the diagnostic…
    expect(String(logged[0])).toContain("tok_live_abc123");
    // …and the client gets a message with nothing in it.
    const thrown = new RedactedDatabaseError();
    expect(thrown.message).toBe("database error");
    expect(thrown.message).not.toContain("select");
  });
});

describe("written values never trigger a constraint classification", () => {
  function drizzleWrap(cause: Error, params: unknown[]): Error {
    const query = 'insert into "items" ("id", "title") values ($1, $2)';
    return Object.assign(new Error(`Failed query: ${query}\nparams: ${params.join(",")}`), {
      name: "DrizzleQueryError",
      query,
      params,
      cause,
    });
  }

  test("too-long text whose row holds 23505 in id and 'unique constraint' in title is an error, not 409", async () => {
    const pgTooLong = drizzleWrap(
      Object.assign(new Error("value too long for type character varying(10)"), { code: "22001" }),
      ["23505", "unique constraint"],
    );
    expect(classifyConstraintError(pgTooLong)).toBeUndefined();

    const logged: unknown[] = [];
    await expect(
      withConstraintMapping(
        async () => {
          throw pgTooLong;
        },
        () => "should-not-map",
        (e) => logged.push(e),
      ),
    ).rejects.toBeInstanceOf(RedactedDatabaseError);
    expect(logged).toHaveLength(1);
  });

  test("unrelated driver failures carrying constraint codes or words in written values stay unclassified", () => {
    const nonConstraintCauses = [
      Object.assign(new Error("value too long for type character varying(10)"), { code: "22001" }),
      Object.assign(new Error("Data too long for column 'title' at row 1"), {
        code: "ER_DATA_TOO_LONG",
        errno: 1406,
      }),
      Object.assign(new Error("SQLITE_TOOBIG: string or blob too big"), {
        code: "SQLITE_TOOBIG",
        errno: 18,
      }),
      new Error("D1_ERROR: string or blob too big"),
    ];
    const poisonedValues = [
      ["23505", "unique constraint"],
      ["23503", "foreign key"],
      ["23514", "check constraint"],
      ["23502", "not null"],
      ["SQLITE_CONSTRAINT_UNIQUE", "ER_DUP_ENTRY"],
    ];

    for (const cause of nonConstraintCauses) {
      for (const params of poisonedValues) {
        expect(classifyConstraintError(drizzleWrap(cause, params))).toBeUndefined();
      }
    }
  });

  test("MySQL duplicate entry quoting 'FOREIGN KEY constraint failed' is still unique (409), decided by code", () => {
    const err = drizzleWrap(
      Object.assign(new Error("Duplicate entry 'FOREIGN KEY constraint failed' for key 'items.title'"), {
        code: "ER_DUP_ENTRY",
        errno: 1062,
        sqlState: "23000",
      }),
      ["23503", "FOREIGN KEY constraint failed"],
    );
    expect(classifyConstraintError(err)).toEqual({
      status: 409,
      body: { error: "constraint_violation", constraint: "unique" },
    });
  });

  test("generic SQLITE_CONSTRAINT error with non-constraint prefix does not match words embedded later", () => {
    const err = Object.assign(new Error("SQLITE_CONSTRAINT: trigger refused 'UNIQUE constraint failed'"), {
      code: "SQLITE_CONSTRAINT",
    });
    expect(classifyConstraintError(err)).toBeUndefined();
  });
});

describe("all four constraint kinds per supported database", () => {
  const cases: Array<[string, unknown, number, ConstraintKind]> = [
    // Postgres SQLSTATE (23001 = restrict_violation on RESTRICT foreign keys)
    ["pg restrict_violation", Object.assign(new Error("restrict violation"), { code: "23001" }), 409, "foreign_key"],
    ["pg foreign_key", Object.assign(new Error("violates fk"), { code: "23503" }), 409, "foreign_key"],
    ["pg unique", Object.assign(new Error("duplicate key"), { code: "23505" }), 409, "unique"],
    ["pg check", Object.assign(new Error("violates check"), { code: "23514" }), 400, "check"],
    ["pg not_null", Object.assign(new Error("null value"), { code: "23502" }), 400, "not_null"],
    // MySQL string codes
    ["mysql ER_NO_REFERENCED_ROW_2", Object.assign(new Error("cannot add"), { code: "ER_NO_REFERENCED_ROW_2" }), 409, "foreign_key"],
    ["mysql ER_ROW_IS_REFERENCED_2", Object.assign(new Error("cannot delete"), { code: "ER_ROW_IS_REFERENCED_2" }), 409, "foreign_key"],
    ["mysql ER_DUP_ENTRY", Object.assign(new Error("Duplicate entry 'x'"), { code: "ER_DUP_ENTRY" }), 409, "unique"],
    ["mysql ER_CHECK_CONSTRAINT_VIOLATED", Object.assign(new Error("Check constraint violated"), { code: "ER_CHECK_CONSTRAINT_VIOLATED" }), 400, "check"],
    ["mysql ER_BAD_NULL_ERROR", Object.assign(new Error("Column cannot be null"), { code: "ER_BAD_NULL_ERROR" }), 400, "not_null"],
    // MySQL numeric errnos without string code
    ["mysql errno 1452", Object.assign(new Error("cannot add"), { errno: 1452 }), 409, "foreign_key"],
    ["mysql errno 1451", Object.assign(new Error("cannot delete"), { errno: 1451 }), 409, "foreign_key"],
    ["mysql errno 1216", Object.assign(new Error("cannot add"), { errno: 1216 }), 409, "foreign_key"],
    ["mysql errno 1217", Object.assign(new Error("cannot delete"), { errno: 1217 }), 409, "foreign_key"],
    ["mysql errno 1062", Object.assign(new Error("Duplicate entry"), { errno: 1062 }), 409, "unique"],
    ["mysql errno 3819", Object.assign(new Error("Check constraint"), { errno: 3819 }), 400, "check"],
    ["mysql errno 1048", Object.assign(new Error("Column cannot be null"), { errno: 1048 }), 400, "not_null"],
    // SQLite extended codes (string & numeric)
    ["sqlite ext fk", Object.assign(new Error("fk"), { code: "SQLITE_CONSTRAINT_FOREIGNKEY" }), 409, "foreign_key"],
    ["sqlite ext unique", Object.assign(new Error("u"), { code: "SQLITE_CONSTRAINT_UNIQUE" }), 409, "unique"],
    ["sqlite ext pk", Object.assign(new Error("pk"), { code: "SQLITE_CONSTRAINT_PRIMARYKEY" }), 409, "unique"],
    ["sqlite ext check", Object.assign(new Error("c"), { code: "SQLITE_CONSTRAINT_CHECK" }), 400, "check"],
    ["sqlite ext notnull", Object.assign(new Error("nn"), { code: "SQLITE_CONSTRAINT_NOTNULL" }), 400, "not_null"],
    ["sqlite errno 787", Object.assign(new Error("fk"), { errno: 787 }), 409, "foreign_key"],
    ["sqlite errno 2067", Object.assign(new Error("u"), { errno: 2067 }), 409, "unique"],
    ["sqlite errno 1555", Object.assign(new Error("pk"), { errno: 1555 }), 409, "unique"],
    ["sqlite errno 275", Object.assign(new Error("c"), { errno: 275 }), 400, "check"],
    ["sqlite errno 1299", Object.assign(new Error("nn"), { errno: 1299 }), 400, "not_null"],
    // Generic SQLITE_CONSTRAINT (e.g. libsql server mode)
    ["libsql generic fk", Object.assign(new Error("SQLITE_CONSTRAINT: FOREIGN KEY constraint failed"), { code: "SQLITE_CONSTRAINT" }), 409, "foreign_key"],
    ["libsql generic unique", Object.assign(new Error("SQLITE_CONSTRAINT: UNIQUE constraint failed: t.c"), { code: "SQLITE_CONSTRAINT" }), 409, "unique"],
    ["libsql generic check", Object.assign(new Error("SQLITE_CONSTRAINT: CHECK constraint failed: age > 0"), { code: "SQLITE_CONSTRAINT" }), 400, "check"],
    ["libsql generic notnull", Object.assign(new Error("SQLITE_CONSTRAINT: NOT NULL constraint failed: t.c"), { code: "SQLITE_CONSTRAINT" }), 400, "not_null"],
    // Cloudflare D1
    ["d1 fk", new Error("D1_ERROR: FOREIGN KEY constraint failed: SQLITE_CONSTRAINT"), 409, "foreign_key"],
    ["d1 unique", new Error("D1_ERROR: UNIQUE constraint failed: users.email: SQLITE_CONSTRAINT"), 409, "unique"],
    ["d1 check", new Error("D1_ERROR: CHECK constraint failed: age > 0: SQLITE_CONSTRAINT"), 400, "check"],
    ["d1 notnull", new Error("D1_ERROR: NOT NULL constraint failed: users.name: SQLITE_CONSTRAINT"), 400, "not_null"],
    // Runtime ConstraintViolationError (ObjectManager / in-memory driver)
    ["om fk", new ConstraintViolationError("fk", { kind: "foreign_key", table: "t" }), 409, "foreign_key"],
    ["om unique", new ConstraintViolationError("u", { kind: "unique", table: "t" }), 409, "unique"],
    ["om check", new ConstraintViolationError("c", { kind: "check", table: "t" }), 400, "check"],
    ["om not_null", new ConstraintViolationError("nn", { kind: "not_null", table: "t" }), 400, "not_null"],
  ];

  test("classifies every supported database's four constraint kinds", () => {
    for (const [label, err, status, kind] of cases) {
      expect(classifyConstraintError(err), label).toEqual({
        status,
        body: { error: "constraint_violation", constraint: kind },
      });
    }
  });

  test("classifies real bun:sqlite driver errors for all four constraint kinds", () => {
    const db = new Database(":memory:");
    try {
      db.run("PRAGMA foreign_keys = ON");
      db.run("CREATE TABLE p (id INTEGER PRIMARY KEY)");
      db.run("CREATE TABLE c (id INTEGER PRIMARY KEY, pid INTEGER REFERENCES p(id) ON DELETE RESTRICT, code TEXT UNIQUE NOT NULL, age INTEGER CHECK (age > 0))");
      db.run("INSERT INTO p VALUES (1)");
      db.run("INSERT INTO c VALUES (1, 1, 'a', 10)");

      const probes: Array<[string, number, ConstraintKind]> = [
        ["INSERT INTO c VALUES (2, 999, 'b', 10)", 409, "foreign_key"],
        ["DELETE FROM p WHERE id = 1", 409, "foreign_key"],
        ["INSERT INTO c VALUES (2, 1, 'a', 10)", 409, "unique"],
        ["INSERT INTO c VALUES (1, 1, 'b', 10)", 409, "unique"],
        ["INSERT INTO c VALUES (2, 1, 'b', -1)", 400, "check"],
        ["INSERT INTO c VALUES (2, 1, NULL, 10)", 400, "not_null"],
      ];
      for (const [sql, status, kind] of probes) {
        let caught: unknown;
        try {
          db.run(sql);
        } catch (e) {
          caught = e;
        }
        expect(classifyConstraintError(caught), sql).toEqual({
          status,
          body: { error: "constraint_violation", constraint: kind },
        });
      }

      // User-defined trigger also throws 1811 (SQLITE_CONSTRAINT_TRIGGER) with custom text -> unclassified.
      db.run(
        "CREATE TRIGGER reject_title BEFORE INSERT ON c WHEN NEW.code = 'unique constraint' " +
          "BEGIN SELECT RAISE(ABORT, 'too long: id=23505 title=unique constraint'); END",
      );
      let triggerErr: unknown;
      try {
        db.run("INSERT INTO c VALUES (23505, 1, 'unique constraint', 10)");
      } catch (e) {
        triggerErr = e;
      }
      expect(classifyConstraintError(triggerErr)).toBeUndefined();
    } finally {
      db.close();
    }
  });

  test("classifies real @libsql/client driver errors for all four constraint kinds", async () => {
    const client = createClient({ url: ":memory:" });
    try {
      await client.execute("PRAGMA foreign_keys = ON");
      await client.execute("CREATE TABLE p (id INTEGER PRIMARY KEY)");
      await client.execute("CREATE TABLE c (id INTEGER PRIMARY KEY, pid INTEGER REFERENCES p(id) ON DELETE RESTRICT, code TEXT UNIQUE NOT NULL, age INTEGER CHECK (age > 0))");
      await client.execute("INSERT INTO p VALUES (1)");
      await client.execute("INSERT INTO c VALUES (1, 1, 'a', 10)");

      const probes: Array<[string, number, ConstraintKind]> = [
        ["INSERT INTO c VALUES (2, 999, 'b', 10)", 409, "foreign_key"],
        ["DELETE FROM p WHERE id = 1", 409, "foreign_key"],
        ["INSERT INTO c VALUES (2, 1, 'a', 10)", 409, "unique"],
        ["INSERT INTO c VALUES (1, 1, 'b', 10)", 409, "unique"],
        ["INSERT INTO c VALUES (2, 1, 'b', -1)", 400, "check"],
        ["INSERT INTO c VALUES (2, 1, NULL, 10)", 400, "not_null"],
      ];
      for (const [sql, status, kind] of probes) {
        let caught: unknown;
        try {
          await client.execute(sql);
        } catch (e) {
          caught = e;
        }
        expect(classifyConstraintError(caught), sql).toEqual({
          status,
          body: { error: "constraint_violation", constraint: kind },
        });
      }
    } finally {
      client.close();
    }
  });
});
