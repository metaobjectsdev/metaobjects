// api-contract-server.ts — minimal Fastify server implementing the cross-port
// REST API contract for the `Author` entity from the api-contract-conformance
// corpus.
//
// This is intentionally hand-rolled (rather than using the existing
// `routesFile()` codegen + `mountCrudRoutes`) because:
//
//   1. The corpus IS the contract — the runner needs to be a faithful
//      reference of the contract, not a downstream consumer of a generator
//      that may drift. If the generator and the contract diverge, the
//      generator is wrong.
//   2. The TS `runtime-ts/fastify` mountCrudRoutes helper does not yet
//      implement `withCount=1` or the `invalid_sort` 400 gate (those live in
//      `drizzle-fastify/mount-read-only.ts` which is Drizzle-only). Keeping
//      the runner self-contained avoids pulling Drizzle just for the test.
//   3. The TS Fastify server bound here is the **reference** that other ports'
//      controllers (Kotlin Spring, Java Spring, ASP.NET, FastAPI) must match.
//
// The server backs onto the standard `runtime-ts` ObjectManager + Kysely
// driver, so the persistence semantics are the same code-path other tests
// exercise.

import Fastify, { type FastifyInstance, type RouteHandlerMethod } from "fastify";
import { type MetaRoot } from "@metaobjectsdev/metadata";
import { ObjectManager, ValidationError, type Filter, type ValidationFailure } from "@metaobjectsdev/runtime-ts";
import { kyselyDriver } from "@metaobjectsdev/runtime-ts/drivers";
import { Kysely, PostgresDialect } from "kysely";
import { Pool } from "pg";
import { executeSql } from "./postgres-sql.ts";
import { pgPoolCloser } from "./pg-pool-close.ts";
import { bigintAsNumberTypes } from "./pg-bigint-number-types.ts";

const ENTITY = "Author";
const ROUTE_BASE = "/api/authors";
// Cross-port contract: the sort allowlist is the set of fields the server will
// accept in `?sort=<field>:asc|desc`. Anything else → 400 invalid_sort.
const SORT_ALLOWLIST = new Set(["id", "name", "createdAt"]);
// Cross-port contract: each field's DECLARED @sortableDefaultOrder, the direction a
// `?sort=<field>` with no `:dir` takes. Hardcoded from meta.json for the same reason the
// allowlist above is: this is the hand-rolled fixed point the generated servers are
// checked against, so it must not read the generator's code to reach the same answer.
// Fields absent here declare nothing and take the "asc" fallback below — one place per
// port spells the default, which is what keeps five ports from drifting by baking a
// different one into an allowlist artifact.
const SORT_DEFAULT_ORDER: Record<string, "asc" | "desc"> = { createdAt: "desc" };

// Cross-port contract: the filter allowlist gates which fields accept which
// operators in `?filter[<field>][<op>]=<value>`. Per FR-009 §5, operators are
// gated by field subtype:
//   string  → eq, ne, in, like, isNull
//   number  → eq, ne, gt, gte, lt, lte, in, isNull
//   date/timestamp → eq, ne, gt, gte, lt, lte, in, isNull
//   boolean → eq, isNull
const FILTER_ALLOWLIST: Record<string, { subType: "string" | "number" | "datetime" | "boolean"; ops: Set<string> }> = {
  id:        { subType: "number",   ops: new Set(["eq", "ne", "gt", "gte", "lt", "lte", "in", "isNull"]) },
  name:      { subType: "string",   ops: new Set(["eq", "ne", "in", "like", "isNull"]) },
  bio:       { subType: "string",   ops: new Set(["eq", "ne", "in", "like", "isNull"]) },
  createdAt: { subType: "datetime", ops: new Set(["eq", "ne", "gt", "gte", "lt", "lte", "in", "isNull"]) },
};

export interface ServerHandle {
  fastify: FastifyInstance;
  kysely: Kysely<Record<string, never>>;
  /** Base URL the server is listening on (http://127.0.0.1:<port>). */
  baseUrl: string;
  /** Truncate authors and restart the autoincrement id sequence. */
  truncate(): Promise<void>;
  /** Insert the seed rows (id-explicit, then advance the sequence). */
  applySeed(rows: AuthorRow[]): Promise<void>;
  close(): Promise<void>;
}

export interface AuthorRow {
  id?: number;
  name: string;
  bio?: string | null;
  createdAt: string;
  // FR-037 R1 — @mutability: "writeOnce". Settable on create, frozen after; the
  // seed supplies it so a PATCH can prove the presented value is STRIPPED.
  issuedCurrency?: string | null;
  // #203 / ADR-0045 — @autoSet timestamps. Present verbatim in the seed (an OLD
  // sentinel) so a PATCH can prove it bumps autoUpdatedAt (onUpdate) while
  // leaving autoCreatedAt (onCreate) untouched.
  autoCreatedAt?: string;
  autoUpdatedAt?: string;
}

/**
 * Spin up the Fastify reference server bound to a freshly-created
 * `authors` table on the provided Postgres connection.
 */
export async function startServer(connectionUri: string, root: MetaRoot): Promise<ServerHandle> {
  const pool = new Pool({ connectionString: connectionUri, types: bigintAsNumberTypes });
  const kysely = new Kysely<Record<string, never>>({
    dialect: new PostgresDialect({
      // BIGINT (OID 20) → Number is configured PER-POOL via `types`, not on the
      // global `pg` type registry. This corpus uses small ids (1-100) and its
      // expectations carry `id` as a JSON number, but a global mutation would
      // leak into the persistence-conformance query tests (which require the
      // default bigint→string wire contract) when both run in one process.
      pool,
    }),
  });
  const closePool = pgPoolCloser(pool, () => kysely.destroy());

  // Hand-create the schema rather than going through migrate-ts. The corpus
  // explicitly pins the physical column names = field names (literal naming),
  // so a 4-line CREATE TABLE matches the entity exactly and is far easier to
  // reason about than the full migrate pipeline.
  await kysely.schema
    .createTable("authors")
    .addColumn("id", "bigserial", (c) => c.primaryKey())
    .addColumn("name", "varchar(100)", (c) => c.notNull())
    .addColumn("bio", "varchar(1000)")
    .addColumn("createdAt", "timestamp", (c) => c.notNull())
    // FR-037 R1 — the @mutability: "writeOnce" column. Nullable at the DDL tier;
    // the create path supplies it and the update path never touches it.
    .addColumn("issuedCurrency", "varchar(3)")
    // #203 / ADR-0045 — @autoSet timestamp columns (literal naming = field name).
    // Nullable at the DDL tier; the seed / POST / PATCH paths always supply a
    // value, so the reference server owns the @autoSet stamping explicitly.
    .addColumn("autoCreatedAt", "timestamp")
    .addColumn("autoUpdatedAt", "timestamp")
    .execute();

  const driver = kyselyDriver({ db: kysely as never, dialect: "postgres" });
  const om = new ObjectManager({ metadata: root, driver });

  const fastify = Fastify();

  // FR-035 PATCH-2: a per-field validation failure (e.g. an explicit null on a
  // @required field, or a value that fails a length/format rule) surfaces from
  // om.create/om.update as a ValidationError. Map it to the cross-port 400
  // {error:"validation"} envelope uniformly across create + update + updateMany,
  // rather than a per-handler try/catch. Any other error keeps Fastify's default
  // 500 handling.
  fastify.setErrorHandler((err, _req, reply) => {
    if (err instanceof ValidationError) {
      reply.code(400).send({ error: "validation", issues: err.errors.map(toIssue) });
      return;
    }
    throw err;
  });

  // Fastify pattern: every handler MUST either `return value` OR `reply.send()`,
  // never both — doing both raises ERR_HTTP_HEADERS_SENT. We use `reply.send()`
  // explicitly and return the reply object (Fastify's recommended async pattern
  // for branches with non-200 status codes).

  // GET /api/authors — list with filter + sort + pagination + withCount envelope.
  fastify.get(ROUTE_BASE, async (req, reply) => {
    const qs = req.query as Record<string, string | undefined>;
    const sort = parseSort(qs["sort"]);
    if (sort !== null && "invalid" in sort) {
      reply.code(400).send({ error: "invalid_sort", field: sort.field });
      return reply;
    }

    // Filter parsing — Fastify's default qs parser leaves bracket-nested keys
    // flat (`filter[name][eq]` becomes a single string key), so we parse the
    // raw URL search string ourselves. Returns { error } on validation failure.
    const filterResult = parseFilterFromUrl(req.url);
    if ("error" in filterResult) {
      reply.code(400).send({ error: filterResult.error, field: filterResult.field });
      return reply;
    }

    const limit = qs["limit"] !== undefined ? Number(qs["limit"]) : undefined;
    if (limit !== undefined && limit > 1000) {
      reply.code(400).send({
        error: "limit_too_large",
        maxLimit: 1000,
        message: "At most 1000 rows per response; read in pages with ?limit= and ?offset=, or raise api.pagination.maxLimit.",
      });
      return reply;
    }
    const offset = qs["offset"] !== undefined ? Number(qs["offset"]) : undefined;
    const withCount = qs["withCount"] === "1" || qs["withCount"] === "true";

    const opts: { orderBy?: [string, "asc" | "desc"][]; limit?: number; offset?: number } = {};
    // Default ordering is by `id` ascending — gives pagination stability across
    // ports without forcing the caller to specify sort everywhere.
    opts.orderBy = sort ? [sort] : [["id", "asc"]];
    if (limit !== undefined) opts.limit = limit;
    if (offset !== undefined) opts.offset = offset;

    const rows = await om.findMany(ENTITY, filterResult.filter, opts);
    if (!withCount) return rows;
    const total = await om.count(ENTITY, filterResult.filter);
    return { rows, total };
  });

  // GET /api/authors/:id
  fastify.get(`${ROUTE_BASE}/:id`, async (req, reply) => {
    const { id } = req.params as { id: string };
    const row = await om.findById(ENTITY, Number(id));
    if (row) return row;
    reply.code(404).send({ error: "not_found" });
    return reply;
  });

  // The keys a client may write, as the generated routes' Insert/Update schemas have them: the
  // server-generated `id` and the @autoSet columns are declared but server-owned, so they are
  // DROPPED silently (never 400'd), and `issuedCurrency` (writeOnce) is settable on create only.
  // A key the entity does not declare is refused first: `api.unknownFields` at its default,
  // `reject`, which this corpus does not change.
  const DECLARED_KEYS = new Set(["id", "name", "bio", "createdAt", "issuedCurrency", "autoCreatedAt", "autoUpdatedAt"]);
  const unknownKeys = (body: unknown): string[] =>
    body !== null && typeof body === "object" && !Array.isArray(body)
      ? Object.keys(body).filter((k) => !DECLARED_KEYS.has(k)).sort()
      : [];
  const CREATE_KEYS = ["name", "bio", "createdAt", "issuedCurrency"] as const;
  const UPDATE_KEYS = ["name", "bio", "createdAt"] as const;
  const pick = (body: unknown, keys: readonly string[]): Record<string, unknown> => {
    const src = (body ?? {}) as Record<string, unknown>;
    return Object.fromEntries(keys.filter((k) => Object.hasOwn(src, k)).map((k) => [k, src[k]]));
  };

  // POST /api/authors
  fastify.post(ROUTE_BASE, async (req, reply) => {
    // #203 / ADR-0045 — the TS runtime ObjectManager does NOT stamp @autoSet
    // (that is codegen-only), so the reference server stamps explicitly to match
    // the generated lane's InsertSchema. Both onCreate + onUpdate columns get the
    // SAME captured now() on create; any caller-supplied value is ignored.
    const unknown = unknownKeys(req.body);
    if (unknown.length > 0) return reply.code(400).send({ error: "unknown_fields", fields: unknown });
    const now = new Date().toISOString();
    const body = { ...pick(req.body, CREATE_KEYS), autoCreatedAt: now, autoUpdatedAt: now };
    const row = await om.create(ENTITY, body);
    reply.code(201).send(row);
    return reply;
  });

  // PATCH + PUT /api/authors/:id — same body shape per the cross-port contract.
  const updateHandler: RouteHandlerMethod = async (req, reply) => {
    const { id } = req.params as { id: string };
    // #203 / ADR-0045 — @autoSet onUpdate: bump autoUpdatedAt to now() on EVERY
    // update; NEVER write autoCreatedAt (onCreate is immutable — dropping it here
    // guards the lost-update bug of rewriting the creation stamp). The runtime OM
    // does not stamp @autoSet, so the reference server does it explicitly.
    // FR-037 R1 — a @mutability: "writeOnce" column is not in the PATCH settable
    // set: drop it here exactly as @autoSet:onCreate is dropped. STRIPPED, never
    // 400'd — the uniform behaviour of every excluded key on this path, and what
    // the generated routes do (their UpdateSchema simply omits the field, and a
    // plain z.object() discards unknown keys). Dropping it also covers the
    // present-NULL arm for free: clearing is a write, so an explicit null must
    // not reach the column either.
    const unknown = unknownKeys(req.body);
    if (unknown.length > 0) return reply.code(400).send({ error: "unknown_fields", fields: unknown });
    const body = { ...pick(req.body, UPDATE_KEYS), autoUpdatedAt: new Date().toISOString() };
    // A ValidationError (e.g. FR-035 present-null on a @required field) propagates
    // to the shared setErrorHandler above → 400 {error:"validation"}.
    const row = await om.update(ENTITY, Number(id), body, { ifMissing: "ignore" });
    if (row) return row;
    reply.code(404).send({ error: "not_found" });
    return reply;
  };
  fastify.patch(`${ROUTE_BASE}/:id`, updateHandler);
  fastify.put(`${ROUTE_BASE}/:id`, updateHandler);

  // DELETE /api/authors/:id
  fastify.delete(`${ROUTE_BASE}/:id`, async (req, reply) => {
    const { id } = req.params as { id: string };
    const ok = await om.delete(ENTITY, Number(id), { ifMissing: "ignore" });
    if (ok) reply.code(204).send();
    else reply.code(404).send({ error: "not_found" });
    return reply;
  });

  // Listen on a real ephemeral port. fastify.inject() (light-my-request) has
  // compat issues under bun's http server impl — using a real port + fetch
  // is the boring, portable path.
  const baseUrl = await fastify.listen({ host: "127.0.0.1", port: 0 });

  return {
    fastify,
    kysely,
    baseUrl,
    truncate: async () => {
      // RESTART IDENTITY rewinds the bigserial sequence so create-201 lands at
      // a deterministic id when the test order matters. Used by list-empty.
      await executeSql(connectionUri, 'TRUNCATE TABLE "authors" RESTART IDENTITY');
    },
    applySeed: async (rows: AuthorRow[]) => {
      await executeSql(connectionUri, 'TRUNCATE TABLE "authors" RESTART IDENTITY');
      for (const r of rows) {
        // #203 / ADR-0045 — seed writes autoCreatedAt/autoUpdatedAt VERBATIM (the
        // OLD sentinel). om.create does NOT stamp @autoSet (only the POST route
        // handler above does), so the seed row keeps its original timestamps —
        // exactly what the autoset-patch scenario needs to observe a bump.
        await om.create(ENTITY, r as unknown as Record<string, unknown>);
      }
      // After explicit-id inserts, bump the bigserial sequence past the max id
      // so the next implicit-id create lands at id = max+1.
      await executeSql(
        connectionUri,
        `SELECT setval(pg_get_serial_sequence('authors', 'id'), COALESCE((SELECT MAX(id) FROM authors), 1))`,
      );
    },
    close: async () => {
      await fastify.close();
      await closePool();
    },
  };
}

/**
 * Parse `filter[<field>][<op>]=<value>` (and the `filter[<field>]=<value>` =eq
 * sugar form) from a raw request URL. Multiple `filter[...]` params combine
 * with implicit-AND.
 *
 * The hand-rolled raw parse is deliberate: Fastify's default querystring
 * parser flattens bracket keys into single strings (`filter[name][eq]`),
 * and the runtime-ts/drizzle-fastify parser is Drizzle-SQL-specific. We
 * only need to produce an ObjectManager `Filter` for this reference server.
 *
 * Returns `{ filter }` on success (filter is `undefined` when no filter params
 * are present) or `{ error }` on validation failure.
 */
// Cross-port cap on `in`-list size. A larger list is rejected with the
// `filter.in_too_large` envelope so a caller cannot force an unbounded
// IN (...) against the DB. Matches the runtime-ts filter parser's
// DEFAULT_MAX_IN_LIST and every other port's generated parser.
const MAX_IN_LIST = 100;

function parseFilterFromUrl(
  url: string,
):
  | { filter: Filter | undefined }
  | {
      error: "invalid_filter_field" | "invalid_filter_op" | "invalid_filter_value" | "filter.in_too_large";
      field: string;
    } {
  const qIdx = url.indexOf("?");
  if (qIdx === -1) return { filter: undefined };
  const search = url.slice(qIdx + 1);

  const entries: { field: string; op: string; value: string }[] = [];
  // URLSearchParams is the WHATWG form-urlencoded parse: `+` is a space, `%XX` a byte, and a
  // `%` that starts no valid escape stays LITERAL (`like=A%` is the pattern `A%`) — never the
  // URIError decodeURIComponent throws on it. See filter-like-raw-percent.yaml.
  for (const [key, value] of new URLSearchParams(search)) {
    if (!key.startsWith("filter[")) continue;
    // Match filter[field] or filter[field][op]
    const match = key.match(/^filter\[([^\]]+)\](?:\[([^\]]+)\])?$/);
    if (!match) continue;
    const field = match[1]!;
    const op = match[2] ?? "eq";
    entries.push({ field, op, value });
  }

  if (entries.length === 0) return { filter: undefined };

  const subFilters: Filter[] = [];
  for (const e of entries) {
    const rule = FILTER_ALLOWLIST[e.field];
    if (!rule) return { error: "invalid_filter_field", field: e.field };
    if (!rule.ops.has(e.op)) return { error: "invalid_filter_op", field: e.field };
    const coerced = coerceFilterValue(e.value, rule.subType, e.op);
    if (coerced === INVALID) return { error: "invalid_filter_value", field: e.field };
    if (e.op === "in" && Array.isArray(coerced) && coerced.length > MAX_IN_LIST) {
      return { error: "filter.in_too_large", field: e.field };
    }
    subFilters.push({ [e.field]: { [`$${e.op}`]: coerced } } as Filter);
  }

  if (subFilters.length === 1) return { filter: subFilters[0]! };
  return { filter: { $and: subFilters } };
}

const INVALID = Symbol("invalid-filter-value");

function coerceFilterValue(
  raw: string,
  subType: "string" | "number" | "datetime" | "boolean",
  op: string,
): string | number | boolean | (string | number)[] | typeof INVALID {
  if (op === "isNull") {
    if (raw === "true") return true;
    if (raw === "false") return false;
    return INVALID;
  }
  if (op === "in") {
    const parts = raw.split(",").map((s) => s.trim());
    if (subType === "number") {
      const nums = parts.map((s) => Number(s));
      if (nums.some((n) => !Number.isFinite(n))) return INVALID;
      return nums;
    }
    return parts;
  }
  switch (subType) {
    case "string":
    case "datetime":
      // The repository binds these via parameterized SQL; the driver coerces
      // the raw string to the column type (varchar / timestamp respectively).
      return raw;
    case "boolean":
      if (raw === "true") return true;
      if (raw === "false") return false;
      return INVALID;
    case "number": {
      const n = Number(raw);
      if (!Number.isFinite(n)) return INVALID;
      return n;
    }
  }
}

/**
 * Parse a `?sort=<field>:<dir>` value.
 *   - `null` → no sort param present
 *   - `{ invalid: true, field }` → the field/dir is malformed or off-allowlist;
 *     `field` is what the 400 `invalid_sort` envelope must name (it is required
 *     cross-port — see docs/features/api-contract.md, "Error response")
 *   - `[field, dir]` → valid
 */
function parseSort(
  raw: string | undefined,
): [string, "asc" | "desc"] | null | { invalid: true; field: string } {
  if (raw === undefined || raw === "") return null;
  const [field, dirRaw] = raw.split(":", 2);
  if (!field || !SORT_ALLOWLIST.has(field)) return { invalid: true, field: field ?? "" };
  // No `:dir` supplied → the named field's declared @sortableDefaultOrder; "asc" when it
  // declares none. The explicit branch is untouched, so a caller-supplied order always
  // beats the declaration.
  const dir = (dirRaw ?? SORT_DEFAULT_ORDER[field] ?? "asc").toLowerCase();
  if (dir !== "asc" && dir !== "desc") return { invalid: true, field };
  return [field, dir];
}

/**
 * One ObjectManager validation failure as a contract issue: `{ code, path, message }`, with the
 * code taken from Zod's names (the generated routes' vocabulary) so every lane answers alike.
 */
function toIssue(f: ValidationFailure): { code: string; path: string[]; message: string } {
  const expected = (f.expected ?? {}) as { min?: unknown; max?: unknown };
  let code: string;
  switch (f.rule) {
    case "required":
    case "type":
    case "array":
      code = "invalid_type";
      break;
    case "length":
    case "range":
      // A floor names `min` alone; a ceiling, or a decimal that overflows its precision, is too big.
      code = expected.min !== undefined && expected.max === undefined ? "too_small" : "too_big";
      break;
    case "regex":
    case "format":
    case "numeric":
      code = "invalid_format";
      break;
    default:
      code = "custom";
  }
  return { code, path: f.field.split("."), message: f.message };
}
