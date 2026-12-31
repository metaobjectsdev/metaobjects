// M:N traversal route — mounts `GET {path}/:id/{relationName}` returning the
// related target rows reached through a junction table.
//
// This is the Drizzle-direct executor for a many-to-many relationship. Codegen
// derives the static descriptor at BUILD time (the source/target junction FK
// columns come from the junction entity's two `identity.reference` children via
// the shared `deriveM2MFields` SSOT — see relation-resolver.ts in codegen-ts),
// then emits a `mountM2mRoute({...})` call carrying those resolved column names.
// At runtime this helper performs the same two-stage join the ObjectManager
// `n2m-resolver` performs, but expressed in Drizzle so it stays self-evident
// Drizzle code in the user's app (no ObjectManager dependency, no metadata at
// runtime — ADR-0001 build-time binding).
//
// Three modes, identical to the runtime resolver:
//   1. Hetero (sourceCol != targetCol entity): junction WHERE sourceCol = :id,
//      collect targetCol, target WHERE pk IN (...).
//   2. Directed self-join: same traversal; codegen picked which junction FK is
//      the source side (via @sourceRefField) → sourceColumn/targetColumn.
//   3. Symmetric self-join: junction WHERE sourceCol = :id OR targetCol = :id;
//      per row the related id is whichever column is NOT the source id.
//
// A target that is a TPH SUBTYPE lives in its discriminator base's table, and the
// junction FK can only point at that base table — so it can hold the id of a row of
// another subtype. `targetDiscriminator` ANDs the subtype predicate into stage 2 so
// only rows of the declared target come back.
//
// The SOURCE has the mirror problem. An M:N declared ON a subtype mounts under that
// subtype's segment (`/auths/bridge/:id/linkedAuths`), but the junction FK still points
// at the shared base table, so a SIBLING subtype's id traverses it just as well and the
// subtype segment in the path would be decorative. `sourceDiscriminator` adds a stage 0
// that checks the source row's own discriminator first.

import type { FastifyInstance, FastifyReply, FastifyRequest, RouteShorthandOptions } from "fastify";
import { toJson } from "@metaobjectsdev/metadata/json-names";
import { m2mRelated, type M2mKeyColumns } from "../m2m-read.js";
import { InvalidIdError } from "../read-only-read.js";
import type { ColumnMap } from "../column-map.js";
import { timestampWire, timestampWireMapped } from "../timestamp-wire.js";
import { withWire, type WireOptions } from "../wire-format.js";
import { withContractErrorHandler } from "./route-error-handler.js";
import { evaluateRouteGuard, type RoutePolicy } from "../route-guard-policy.js";
import { FilterParseError, parseM2mPage, type PageSize } from "./list-params.js";
import { contractErrorCode } from "./util.js";
import { timed } from "../timers.js";

/** Permission guard for a Fastify M:N traversal mount (asks target entity's `list`). */
export interface FastifyM2mGuard<P extends string = string, A = unknown> {
  readonly policy: RoutePolicy<P, A>;
  readonly getActor: (request: FastifyRequest) => A | undefined | Promise<A | undefined>;
  readonly permission: P;
}

// Loose Drizzle types — the helper works across libsql / better-sqlite3 / pg.
// biome-ignore lint/suspicious/noExplicitAny: dynamic dispatch over user's Drizzle instance
type AnyDrizzle = any;
// biome-ignore lint/suspicious/noExplicitAny: dynamic dispatch over user's Drizzle table
type AnyTable = any;

export interface M2mRouteOptions extends WireOptions {
  fastify: FastifyInstance;
  /** Source resource path, e.g. "/posts". The route mounts at `{path}/:id/{relationName}`. */
  path: string;
  /** Navigation member name, e.g. "tags" → GET /posts/:id/tags. */
  relationName: string;
  /** User's Drizzle instance. */
  db: AnyDrizzle;
  /** The junction Drizzle table const (e.g. postTags). */
  junctionTable: AnyTable;
  /** The target Drizzle table const (e.g. tags). */
  targetTable: AnyTable;
  /** The source Drizzle table const (required when `sourceKey` or symmetric composite `targetKey` is set). */
  sourceTable?: AnyTable;
  /** Source entity PK column (physical column name, e.g. "id"). Defaults to "id". */
  sourcePkColumn?: string;
  /** Junction FK column holding the SOURCE key (physical column name, e.g. "post_id"). */
  sourceColumn: string;
  /** Junction FK column holding the TARGET key (physical column name, e.g. "tag_id"). */
  targetColumn: string;
  /** Target entity PK column (physical column name, e.g. "id"). Defaults to "id". */
  targetPkColumn?: string;
  /** Every column pair of a composite target key, in place of `targetColumn`/`targetPkColumn`. */
  targetKey?: readonly M2mKeyColumns[];
  /** The same for the source side, which a symmetric read joins to the target too. */
  sourceKey?: readonly M2mKeyColumns[];
  /** Undirected self-join: union both junction FK columns on read. */
  symmetric: boolean;
  /**
   * The target is a TPH subtype: `targetTable` is its discriminator base's table, and
   * stage 2 keeps only rows whose discriminator `column` (physical name) equals `value`.
   * Absent → every related row is returned, behaviour unchanged.
   */
  targetDiscriminator?: { column: string; value: string };
  /**
   * The SOURCE is a TPH subtype: this route is mounted under the subtype's path segment,
   * but the junction FK addresses the shared base table, so an id belonging to a SIBLING
   * subtype would traverse it successfully and return that sibling's relations. Stage 0
   * reads the source row's discriminator from `table` (the base table the row lives in)
   * and yields an empty list when it is not `value` — the id names no row of THIS
   * subtype, so it has no relations, which is a 200 with `[]` rather than an error.
   * Absent → no source check, behaviour unchanged.
   */
  sourceDiscriminator?: { table: AnyTable; pkColumn: string; column: string; value: string };
  /** The target is stored in a TPH table with colliding subtype columns: maps them to field names. */
  columnMap?: ColumnMap;
  /** Fastify route-level hooks (auth, etc.). */
  routeOptions?: RouteShorthandOptions;
  /** Permission guard (`api.guard: required`, ADR-0066 Amendment 1): asks the target entity's `list` permission. */
  // biome-ignore lint/suspicious/noExplicitAny: accepts any narrowed RoutePolicy<P, A> from generated routes
  guard?: FastifyM2mGuard<any, any>;
  /** Project `api.pagination` setting (`maxLimit` governs the M:N ceiling; default 1000). */
  pagination?: PageSize;
  /** Full model name (`pkg::Entity`) when `timers.generate` is true; absent disables timing. */
  timerName?: string;
}

export function mountM2mRoute(opts: M2mRouteOptions): void {
  const route = `${opts.path}/:id/${opts.relationName}`;
  // Route-scoped contract error handler — see route-error-handler.ts.
  const ro = withContractErrorHandler(opts.routeOptions);
  const ts = opts.columnMap === undefined
    ? timestampWire(opts.targetTable)
    : timestampWireMapped(opts.targetTable, opts.columnMap);
  const toWire = withWire(ts, opts);

  const handler = async (req: FastifyRequest, reply: FastifyReply) => {
    if (opts.guard !== undefined) {
      const denied = await evaluateRouteGuard(opts.guard.policy, opts.guard.permission, await opts.guard.getActor(req));
      if (denied !== undefined) return reply.code(denied.status).send(denied.body);
    }
    const { id } = req.params as { id: string };
    try {
      const page = parseM2mPage((req.query ?? {}) as Record<string, unknown>, opts.pagination);
      return (await m2mRelated(opts.db, opts, id, {}, page)).map((row) => toJson(opts.jsonNames, toWire(row)));
    } catch (e) {
      if (e instanceof InvalidIdError) return reply.code(400).send({ error: "invalid_id" });
      if (e instanceof FilterParseError) {
        return reply.code(400).send({ error: contractErrorCode(e.code), ...(e.details ?? {}) });
      }
      throw e;
    }
  };
  opts.fastify.get(
    route,
    ro,
    opts.timerName === undefined ? handler : (req, reply) => timed(opts.timerName!, opts.relationName, () => handler(req, reply)),
  );
}
