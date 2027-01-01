// What a generated thin Fastify transport over the service layer imports (ADR-0067 layer 5,
// `meta gen` generator `service-routes`): parse the request, call one service operation, send what
// it answered. Its own entry, beside the store mechanics in `./index.ts`, so the flat routes'
// adapter (`../drizzle-fastify`) and what `meta eject routes` copies of it stay as they were.

import type { FastifyReply } from "fastify";
import { toJson, type JsonNames } from "@metaobjectsdev/metadata/json-names";
import type { OpResult, ReadOnlyPage } from "./index.js";
import { refusedWriteBody, type RefusedWriteResource } from "./refused-write.js";
import type { ReportExportSpec } from "../drizzle-fastify/report-export.js";
import { sendExport } from "../drizzle-fastify/send-export.js";
import { listBody } from "../list-read.js";

export { withContractErrorHandler } from "../drizzle-fastify/route-error-handler.js";
export { omitCredentials } from "../wire-format.js";
export { parseListQueryString, rawQueryOf } from "../drizzle-fastify/list-query.js";
export { listQueryBeside, queryInput, type QueryMemberKind } from "./query-input.js";
export { jsonBody, jsonQuery } from "../json-request.js";

/**
 * Send `result` on `reply`: a failure with the status the service gave it and its body as is, a
 * success with `okStatus` and the value mapped to the wire by `toWire` (absent, sent as is).
 * `okStatus` 204 sends no body. A service answers model names; `names` is the table of the type sent,
 * when a field of it has a name of its own in JSON.
 */
export function sendOpResult<T>(
  reply: FastifyReply,
  result: OpResult<T>,
  okStatus = 200,
  toWire?: (value: T) => unknown,
  names?: JsonNames,
): FastifyReply {
  if (!result.ok) return reply.code(result.status).send(result.error);
  if (okStatus === 204) return reply.code(204).send();
  return reply.code(okStatus).send(toJson(names, toWire === undefined ? result.value : toWire(result.value)));
}

/** The body a read-only object answers a write with: `405 { "error": "method_not_allowed" }`. */
export function methodNotAllowed(method: string, resource: RefusedWriteResource): { error: string; message: string } {
  return refusedWriteBody(method, resource);
}

/**
 * Send a list page: the rows mapped to the wire, in an envelope when the query opted into one
 * (`withCount`, `withMore`, `withNext`); with an export spec and an export format asked (`?format=`), the rows
 * rendered in that format as a download named after `path`'s last segment.
 */
export function sendListPage<T>(
  reply: FastifyReply,
  result: OpResult<ReadOnlyPage<T>>,
  toWire: (row: T) => unknown,
  exportOf?: { readonly spec: ReportExportSpec; readonly path: string },
  names?: JsonNames,
): FastifyReply {
  if (!result.ok) return reply.code(result.status).send(result.error);
  const page = result.value;
  const rows = page.rows.map(toWire);
  if (exportOf !== undefined && page.format !== undefined) return sendExport(reply, exportOf.spec, page.format, rows, page.total, exportOf.path, page.more, names);
  return reply.send(listBody(page, rows.map((row) => toJson(names, row))));
}
