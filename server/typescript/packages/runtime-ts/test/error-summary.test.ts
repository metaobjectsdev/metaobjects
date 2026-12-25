// What the server logs of an unexpected database failure: enough to find the fault, and none of the
// values the statement carried, one of which may be a `@secret`.
import { describe, expect, spyOn, test } from "bun:test";
import { errorSummary, logAndRedact, withConstraintMapping } from "../src/constraint-errors.js";

const SECRET = "hunter2-live-key";

/** A Postgres driver error as Drizzle wraps it. */
function driverFailure(): Error {
  const cause = Object.assign(new Error(`invalid input syntax for type integer: "${SECRET}"`), {
    code: "22P02", table: "accounts", column: "api_key", detail: `Failing row contains (1, ${SECRET}).`, where: `unnamed portal parameter $1 = '${SECRET}'`,
    sql: `insert into accounts values ('${SECRET}')`,
  });
  return Object.assign(new Error(`Failed query: insert into "accounts" ("api_key") values ($1)\nparams: ${SECRET}`, { cause }), {
    query: 'insert into "accounts" ("api_key") values ($1)', params: [SECRET],
  });
}

describe("errorSummary", () => {
  test("a driver failure names its kind, table, column and statement, and no value", () => {
    const text = JSON.stringify(errorSummary(driverFailure()));
    expect(text).not.toContain(SECRET);
    for (const kept of ["22P02", "accounts", "api_key", "values ($1)", "error-summary.test"]) expect(text).toContain(kept);
  });

  test("an application's own error keeps its message", () => {
    expect(errorSummary(new Error("the ledger is closed")).message).toBe("the ledger is closed");
  });

  test("a built-in error that quotes the value it refused, a validator's error and a thrown string keep none", () => {
    for (const thrown of [new SyntaxError(`Cannot convert ${SECRET} to a BigInt`), Object.assign(new Error(SECRET), { issues: [{ received: SECRET }] }), SECRET]) {
      expect(JSON.stringify(errorSummary(thrown))).not.toContain(SECRET);
    }
  });

  test("a message that names only a missing column or table is kept", () => {
    for (const message of ["no such column: api_key", 'column "api_key" of relation "accounts" does not exist', "Unknown column 'api_key' in 'field list'"]) {
      expect(errorSummary(Object.assign(new Error(message), { code: "X" })).message).toBe(message);
    }
  });

  test("a cause that points at itself ends", () => {
    const loop = new Error("round") as Error & { cause?: unknown };
    loop.cause = loop;
    expect(errorSummary(loop).message).toBe("round");
  });

  test("both logging paths write the summary", async () => {
    const logged: unknown[] = [];
    const spy = spyOn(console, "error").mockImplementation((...args: unknown[]) => { logged.push(...args); });
    try {
      logAndRedact(driverFailure());
      await expect(withConstraintMapping(() => Promise.reject(driverFailure()), () => undefined)).rejects.toThrow("database error");
    } finally {
      spy.mockRestore();
    }
    expect(logged).toHaveLength(2);
    expect(Bun.inspect(logged)).not.toContain(SECRET);
  });
});
