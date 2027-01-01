import type { FastifyReply } from "fastify";
import type { JsonNames } from "@metaobjectsdev/metadata/json-names";
import { EXPORT_CONTENT_TYPES, exportContentDisposition, renderExport, type ExportFormat, type ReportExportSpec } from "./report-export.js";

/** Answer a list as a download named after `path`'s last segment. */
export function sendExport(
  reply: FastifyReply, spec: ReportExportSpec, format: ExportFormat, rows: readonly unknown[], total: number | undefined, path: string, more?: boolean,
  jsonNames?: JsonNames,
): FastifyReply {
  // Rendered before any header is set, so a writer that throws leaves no download headers on the
  // 500. A Buffer, not a string: Fastify appends "; charset=utf-8" to a string body's
  // application/json, and the contract pins the content type exactly.
  const body = Buffer.from(renderExport(spec, format, rows as Record<string, unknown>[], total, more, jsonNames), "utf8");
  return reply.header("content-disposition", exportContentDisposition(path, format)).header("content-type", EXPORT_CONTENT_TYPES[format]).send(body);
}
