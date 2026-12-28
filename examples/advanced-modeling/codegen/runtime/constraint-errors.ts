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
import { ConstraintViolationError, InvalidKeyError } from "./errors.js";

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

/** Exact string error codes (Postgres SQLSTATE, extended SQLite, MySQL). */
const CODE_KIND: Readonly<Record<string, ConstraintKind>> = {
  "23001": "foreign_key",
  "23503": "foreign_key",
  "23505": "unique",
  "23514": "check",
  "23502": "not_null",
  SQLITE_CONSTRAINT_FOREIGNKEY: "foreign_key",
  SQLITE_CONSTRAINT_UNIQUE: "unique",
  SQLITE_CONSTRAINT_PRIMARYKEY: "unique",
  SQLITE_CONSTRAINT_CHECK: "check",
  SQLITE_CONSTRAINT_NOTNULL: "not_null",
  ER_NO_REFERENCED_ROW: "foreign_key",
  ER_NO_REFERENCED_ROW_2: "foreign_key",
  ER_ROW_IS_REFERENCED: "foreign_key",
  ER_ROW_IS_REFERENCED_2: "foreign_key",
  ER_DUP_ENTRY: "unique",
  ER_CHECK_CONSTRAINT_VIOLATED: "check",
  ER_BAD_NULL_ERROR: "not_null",
};

/** Exact numeric error codes (SQLite extended result codes, MySQL errnos). */
const ERRNO_KIND: Readonly<Record<number, ConstraintKind>> = {
  787: "foreign_key",
  2067: "unique",
  1555: "unique",
  275: "check",
  1299: "not_null",
  1216: "foreign_key",
  1217: "foreign_key",
  1451: "foreign_key",
  1452: "foreign_key",
  1062: "unique",
  3819: "check",
  1048: "not_null",
};

/**
 * Fixed opening words SQLite (under generic `SQLITE_CONSTRAINT` / errno 19) and Cloudflare D1
 * write when the driver gives no specific constraint code. Anchored to the start of the
 * driver's own message so written values quoted later can never match.
 */
const SQLITE_MESSAGE_PREFIX =
  /^(?:(?:SQLITE_CONSTRAINT(?:_[A-Z]+)?|D1_ERROR):\s*)?(FOREIGN KEY|UNIQUE|PRIMARY KEY|CHECK|NOT NULL) constraint failed(?::|$)/;

const SQLITE_PREFIX_KIND: Readonly<Record<string, ConstraintKind>> = {
  "FOREIGN KEY": "foreign_key",
  UNIQUE: "unique",
  "PRIMARY KEY": "unique",
  CHECK: "check",
  "NOT NULL": "not_null",
};

/**
 * Exact message SQLite writes for an `ON DELETE RESTRICT` / `ON UPDATE RESTRICT` foreign-key
 * refusal, which SQLite reports under code 1811 (`SQLITE_CONSTRAINT_TRIGGER`). Any other 1811
 * message comes from a user-defined trigger and must remain unclassified.
 */
const SQLITE_TRIGGER_FK_MESSAGE =
  /^(?:(?:SQLITE_CONSTRAINT_TRIGGER|D1_ERROR):\s*)?FOREIGN KEY constraint failed(?::\s*SQLITE_CONSTRAINT(?:_TRIGGER)?)?$/;

function codeKind(e: Record<string, unknown>): ConstraintKind | undefined {
  if (typeof e.code === "string" && Object.hasOwn(CODE_KIND, e.code)) return CODE_KIND[e.code];
  if (typeof e.sqlState === "string" && Object.hasOwn(CODE_KIND, e.sqlState)) return CODE_KIND[e.sqlState];
  if (typeof e.errno === "number" && Object.hasOwn(ERRNO_KIND, e.errno)) return ERRNO_KIND[e.errno];
  if (typeof e.rawCode === "number" && Object.hasOwn(ERRNO_KIND, e.rawCode)) return ERRNO_KIND[e.rawCode];
  return undefined;
}

function sqliteMessageKind(e: Record<string, unknown>): ConstraintKind | undefined {
  // Never read message text from a wrapper carrying the query or bound parameter values
  // (DrizzleQueryError's message is "Failed query: <sql>\nparams: <values>").
  if ("query" in e || "params" in e) return undefined;
  if (typeof e.message !== "string") return undefined;
  // SQLite reports ON DELETE/UPDATE RESTRICT under code 1811 (SQLITE_CONSTRAINT_TRIGGER) with
  // the exact fixed text "FOREIGN KEY constraint failed". User triggers also use 1811 with
  // arbitrary text, so only that exact message classifies as foreign_key.
  if (e.code === "SQLITE_CONSTRAINT_TRIGGER" || e.errno === 1811 || e.rawCode === 1811) {
    return SQLITE_TRIGGER_FK_MESSAGE.test(e.message) ? "foreign_key" : undefined;
  }
  const genericSqlite = e.code === "SQLITE_CONSTRAINT" || e.code === "D1_ERROR" || e.errno === 19;
  const codeless = e.code === undefined && e.errno === undefined && e.sqlState === undefined && e.rawCode === undefined;
  if (!genericSqlite && !codeless) return undefined;
  const match = SQLITE_MESSAGE_PREFIX.exec(e.message);
  return match ? SQLITE_PREFIX_KIND[match[1]!] : undefined;
}

/**
 * The constraint kind an error (or any error in its `cause` chain) represents, or `undefined`.
 *
 * Each link in the cause chain is inspected on its own: driver error codes are matched by exact
 * equality first (Postgres SQLSTATE, extended SQLite codes, MySQL codes and errnos). Message
 * text is read ONLY from the driver's own error — never from a wrapper carrying a query or its
 * bound parameter values, whose text holds user data — and ONLY when the code does not name the
 * constraint kind (generic `SQLITE_CONSTRAINT` or D1), anchored to the database's fixed opening
 * words.
 */
export function constraintKindOf(err: unknown): ConstraintKind | undefined {
  for (const e of errorChain(err)) {
    if (e instanceof ConstraintViolationError) return e.kind;
    const byCode = codeKind(e);
    if (byCode !== undefined) return byCode;
    const byMsg = sqliteMessageKind(e);
    if (byMsg !== undefined) return byMsg;
  }
  return undefined;
}

/**
 * Recognise a constraint violation across the drivers this package supports.
 *
 * Walks the `cause` chain so wrapped driver errors (such as Drizzle's `DrizzleQueryError`) are
 * classified from the underlying driver error's exact code (or, for generic `SQLITE_CONSTRAINT`
 * and D1, its fixed opening words) without searching wrapper messages that contain SQL or bound
 * parameter values.
 */
export function classifyConstraintError(err: unknown): ConstraintFailure | undefined {
  const kind = constraintKindOf(err);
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
