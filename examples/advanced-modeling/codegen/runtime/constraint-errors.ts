/**
 * Map a database constraint violation to a wire response — WITHOUT echoing the query.
 *
 * A generated CRUD route had no try/catch around its write, so a driver error reached
 * Fastify's default handler and came back to the caller as:
 *
 *     HTTP/1.1 500 Internal Server Error
 *     {"statusCode":500,"error":"Internal Server Error","message":"Failed query: insert into
 *      \"tickets\" (\"id\",\"customer_id\",…) values (null, ?, ?, ?, ?, null, ?) returning …
 *      \nparams: 999,x,y,OPEN,2026-08-29T02:40:44.804Z"}
 *
 * Two problems, and the second is the serious one:
 *
 *  1. **Wrong status.** A client-supplied foreign key that does not exist is a client
 *     error. The `identity.reference` that declares the constraint is the same metadata
 *     the route already uses to reject bad enum members and missing required fields — it
 *     just never translated the one constraint the database enforces.
 *  2. **The response body carried the SQL and the BOUND PARAMETER VALUES.** Here that is
 *     harmless; on a POST whose columns hold PII, a token, or an address, it is that data
 *     reflected back to an unauthenticated caller, out of generated code the adopter never
 *     wrote and is not prompted to review.
 *
 * Scope kept deliberately narrow: `docs/features/api-contract.md` states the `error` code
 * vocabulary is not a hard cross-port invariant beyond `not_found` and the filter-parser
 * codes, so this introduces ONE code (`constraint_violation`) with the offending
 * constraint KIND, rather than inventing a taxonomy the other four ports would then have
 * to match. An unrecognised error is still a 500 — but a 500 whose body says nothing about
 * the query, with the real error left to the server log where it belongs.
 */
import { InvalidKeyError } from "./errors.js";

/** The constraint kinds worth telling a client apart. */
export type ConstraintKind = "foreign_key" | "unique" | "check" | "not_null";

export interface ConstraintFailure {
  /** HTTP status for this failure. */
  status: number;
  /** Response body — never contains SQL, parameters, or driver text. */
  body: { error: string; constraint?: ConstraintKind };
}

/** What a write that breaks a constraint of `kind` answers. */
export function constraintFailure(kind: ConstraintKind): ConstraintFailure {
  const status = kind === "foreign_key" || kind === "unique" ? 409 : 400;
  return { status, body: { error: "constraint_violation", constraint: kind } };
}

/**
 * Recognise a constraint violation across the drivers this package supports.
 *
 * Matching is on driver error CODES first (SQLite's extended result codes, Postgres's
 * SQLSTATE class 23), falling back to message text only where a driver gives no code.
 * Message text is checked case-insensitively against the constraint NAME vocabulary the
 * engines use, never against user data.
 */
export function classifyConstraintError(err: unknown): ConstraintFailure | undefined {
  // Walk the `cause` chain. Drizzle wraps every driver failure in a `DrizzleQueryError`
  // whose own message is "Failed query: <sql>\nparams: <values>" — the constraint detail
  // is one level down:
  //
  //   DrizzleQueryError: Failed query: insert into "tickets" …
  //     cause: LibsqlError: SQLITE_CONSTRAINT: FOREIGN KEY constraint failed
  //
  // Reading only the top level therefore classified NOTHING and every violation fell to
  // the redacted 500 — which is how the first cut of this function behaved against a real
  // libsql server. Note the code there is the generic `SQLITE_CONSTRAINT`, not the extended
  // `SQLITE_CONSTRAINT_FOREIGNKEY`, so the message text carries the discriminating word.
  const haystack = errorChainText(err);

  // Postgres SQLSTATE 23xxx — integrity constraint violation.
  const kind: ConstraintKind | undefined =
    haystack.includes("23503") ||
    haystack.includes("FOREIGN KEY") ||             // also MySQL 1451/1452 message text
    haystack.includes("SQLITE_CONSTRAINT_FOREIGNKEY")   // extended code: no space
      ? "foreign_key"
      : haystack.includes("23505") ||
          haystack.includes("SQLITE_CONSTRAINT_UNIQUE") ||
          haystack.includes("ER_DUP_ENTRY") ||            // MySQL 1062
          haystack.includes("UNIQUE CONSTRAINT")
        ? "unique"
        : haystack.includes("23514") ||
            haystack.includes("SQLITE_CONSTRAINT_CHECK") ||
            haystack.includes("CHECK CONSTRAINT")
          ? "check"
          : haystack.includes("23502") ||
              haystack.includes("SQLITE_CONSTRAINT_NOTNULL") ||
              haystack.includes("ER_BAD_NULL_ERROR") ||   // MySQL 1048
              haystack.includes("NOT NULL")
            ? "not_null"
            : undefined;

  if (kind === undefined) return undefined;

  // 409 for referential/uniqueness conflicts with existing state; 400 for a value the
  // request itself got wrong. Both are client errors — neither is a 500.
  return constraintFailure(kind);
}

/**
 * Run a write and convert any database failure into a safe response.
 *
 * `onFailure` receives the status + body to send. An UNRECOGNISED error is rethrown as a
 * redacted `Error` after being handed to `logError`. The default logs {@link errorSummary}: the
 * kind and place of the failure, never a value. A `logError` of your own receives the raw error.
 */
export async function withConstraintMapping<T>(
  write: () => Promise<T>,
  onFailure: (f: ConstraintFailure) => T,
  logError: (err: unknown) => void = logAndRedact,
): Promise<T> {
  try {
    return await write();
  } catch (err) {
    const failure = classifyConstraintError(err);
    if (failure !== undefined) return onFailure(failure);
    // A key text that is no key carries no database detail, and the route's error handler
    // answers it 400 `invalid_id`; redacting it to a 500 would hide a caller's own mistake.
    if (err instanceof InvalidKeyError) throw err;
    // Not a constraint problem — the operator needs the detail, the caller must not have it.
    logError(err);
    throw new RedactedDatabaseError();
  }
}

/**
 * `code` + `message` for an error and everything in its `cause` chain, upper-cased.
 *
 * Depth-bounded (a malformed `cause` can be self-referential) and read defensively: a
 * driver error is whatever the driver decided to throw, not necessarily an `Error`.
 * Only the code and message are read — never a `query` or `params` property, so the
 * matched text can never contain user data.
 */
function errorChainText(err: unknown): string {
  return errorChain(err)
    .flatMap((e) => [e.code, e.message])
    .filter((v) => v !== undefined)
    .map(String)
    .join(" ")
    .toUpperCase();
}

/** What an operator may read of a failure: its kind and place, never a value a row or a request carried. */
export interface ErrorSummary {
  readonly name: string;
  /** The error's own text; absent when it may quote a value (see {@link errorSummary}). */
  readonly message?: string;
  readonly [detail: string]: unknown;
}

/**
 * The driver properties that name a place in the schema or the kind of failure. `detail`, `where`
 * and `hint` (Postgres), `sql` and `sqlMessage` (MySQL) and `params` (Drizzle) carry row values, so
 * they are never read.
 */
const SAFE_DETAILS = [
  "code", "errno", "sqlState", "severity", "schema", "table", "column", "dataType", "constraint", "routine", "syscall",
] as const;

/** Built-in errors whose text quotes the value they refused (`Cannot convert hunter2 to a BigInt`). */
const VALUE_QUOTING_ERRORS: ReadonlySet<string> = new Set(["SyntaxError", "RangeError"]);

/** A driver message that names only a missing column or table: a bound value is never one. */
const MISSING_NAME = new RegExp(
  "^(?:[A-Z0-9_]+: )?(?:" +
    [
      "no such (?:column|table): \\S+",
      "table \\S+ has no column named \\S+",
      "(?:column|relation) \\S+(?: of relation \\S+)? does not exist",
      "Unknown column '\\S+' in '[a-z ]+'",
      "Table '\\S+' doesn't exist",
    ].join("|") +
    ")$",
);

const MAX_CAUSE_DEPTH = 8;

/** The error and everything in its `cause` chain, depth-bounded: a malformed `cause` can be self-referential. */
function errorChain(err: unknown): Record<string, unknown>[] {
  const chain: Record<string, unknown>[] = [];
  let cur: unknown = err;
  while (chain.length < MAX_CAUSE_DEPTH && typeof cur === "object" && cur !== null && !chain.includes(cur as Record<string, unknown>)) {
    chain.push(cur as Record<string, unknown>);
    cur = (cur as { cause?: unknown }).cause;
  }
  return chain;
}

/** True when the text of `e` may quote a value: a driver's or a validator's error, or a built-in that quotes. */
function mayQuoteValue(e: Record<string, unknown>): boolean {
  return "code" in e || "errno" in e || "query" in e || "params" in e || "issues" in e || VALUE_QUOTING_ERRORS.has(String(e.name));
}

/** The stack's frames, without the message a stack starts with. */
function stackFrames(e: Record<string, unknown>): string[] {
  const stack = typeof e.stack === "string" ? e.stack : "";
  const message = typeof e.message === "string" ? e.message : "";
  const at = message === "" ? -1 : stack.indexOf(message);
  const frames = at === -1 ? stack : stack.slice(at + message.length);
  return frames.split("\n").filter((l) => /^\s*at /.test(l)).map((l) => l.trim());
}

/**
 * What to log of an unexpected error: the kind of each error in its cause chain, the table, column
 * and constraint the driver named, Drizzle's statement (its values are placeholders) and where it was
 * thrown. A driver's message quotes the value it refused, and the row being written may hold a
 * `@secret`, so no message is kept once anything in the chain is a driver's or a validator's error.
 * A message that names only a missing column or table is kept, as is an application's own plain error's.
 */
export function errorSummary(err: unknown): ErrorSummary {
  const chain = errorChain(err);
  if (chain.length === 0) return { name: `a thrown ${err === null ? "null" : typeof err}` };
  const quotes = chain.some(mayQuoteValue);
  const links = chain.map((e) => {
    const out: Record<string, unknown> = { name: typeof e.name === "string" ? e.name : "Error" };
    const message = typeof e.message === "string" ? e.message : undefined;
    if (message !== undefined && (!quotes || MISSING_NAME.test(message))) out.message = message;
    else if (quotes) out.messageOmitted = "it may quote a value";
    for (const key of SAFE_DETAILS) if (typeof e[key] === "string" || typeof e[key] === "number") out[key] = e[key];
    if (typeof e.query === "string") out.query = e.query;
    out.stack = stackFrames(e);
    return out;
  });
  return links.reduceRight((cause, link) => ({ ...link, cause })) as ErrorSummary;
}

/** Log the operator-facing summary before the caller raises the redacted error. */
export function logAndRedact(err: unknown): void {
  console.error(errorSummary(err));
}

/**
 * Thrown in place of a driver error so the framework's default 500 handler has nothing
 * to leak. The original is logged before this is raised.
 */
export class RedactedDatabaseError extends Error {
  constructor() {
    super("database error");
    this.name = "RedactedDatabaseError";
  }
}
