import type { Context } from "hono";
import { EXPORT_CONTENT_TYPES, exportContentDisposition, renderExport, type ExportFormat, type ReportExportSpec } from "../drizzle-fastify/report-export.js";

/** Answer a list as a download named after `path`'s last segment. */
export function exportResponse(
  c: Context, spec: ReportExportSpec, format: ExportFormat, rows: readonly unknown[], total: number | undefined, path: string, more?: boolean,
): Response {
  return c.body(renderExport(spec, format, rows as Record<string, unknown>[], total, more), 200, {
    "content-type": EXPORT_CONTENT_TYPES[format],
    "content-disposition": exportContentDisposition(path, format),
  });
}
