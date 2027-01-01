import type { MetaObject } from "@metaobjectsdev/metadata";
import type { Generator, GenContext, EmittedFile } from "../generator.js";
import { DEFAULT_OUTPUT_LAYOUT, entityOutputPath } from "../import-path.js";
import { servesReadApi } from "../api-surface.js";
import { effectivePackage } from "../docs-paths.js";
import { refuseTenantScoped, tenantScopedClassOf } from "../service-tenancy.js";
import { isReport } from "../source-detect.js";
import {
  DEFAULT_EXPORT_MAX_ROWS, DEFAULT_XML_NULLS, EXPORT_WRITERS_BASENAME,
  listExportColumns, renderExportWriters, renderReportExportModule, type XmlNulls,
} from "../templates/report-export-file.js";

/**
 * `report-export`: the `?format=csv|json|xml` export of a served `object.report`
 * (api-contract.md, "Report export"). Standalone: it is never implied by a library, and it
 * emits nothing a project did not wire it for.
 *
 * Wiring it does two things. It emits one `<Name>.export.ts` per served report, entity and projection
 * it covers (`filter`; tenant-scoped entities and projections have no list export) plus ONE shared
 * `report-export-writers.ts` per target, and it marks the run (`provides.reportExport`,
 * `provides.listExport`) so the routes generators emit the `format` branch and import that module.
 * A project that wires no `report-export` gets routes byte-identical to before export existed.
 *
 * One cap, two names: `maxRows` here is the export cap. With `?format` set it governs and the list
 * route's `reportMaxRows` (`report_too_large`) never answers; without `?format` the list route's own
 * cap is untouched.
 */
export interface ReportExportOpts {
  /** The most rows an export answers; more is `400 export_too_large`, never a truncation. Default 100000. */
  maxRows?: number;
  /**
   * How XML writes a null: `"empty"` an empty element (the default: TypeScript has no XML standard of
   * its own, and an empty element is what a null is in CSV), `"nil"` an empty element carrying
   * `xsi:nil="true"` with `xmlns:xsi` declared on the root. Becomes a generated constant.
   */
  xmlNulls?: XmlNulls;
  /** Write a UTF-8 byte order mark before the first CSV record (Excel on Windows). Default false. Becomes `EXPORT_CSV_BOM`. */
  csvBom?: boolean;
  filter?: (entity: MetaObject) => boolean;
  target?: string;
}

export function reportExport(opts?: ReportExportOpts): Generator {
  const emit = {
    maxRows: opts?.maxRows ?? DEFAULT_EXPORT_MAX_ROWS,
    xmlNulls: opts?.xmlNulls ?? DEFAULT_XML_NULLS,
    csvBom: opts?.csvBom ?? false,
  };
  if (!Number.isInteger(emit.maxRows) || emit.maxRows < 1) {
    throw new Error(`report-export: maxRows must be an integer of at least 1, got ${String(opts?.maxRows)}.`);
  }
  const generator: Generator = {
    name: "report-export",
    provides: { reportExport: true, listExport: true },
    generate: async (ctx: GenContext): Promise<EmittedFile[]> => {
      const layout = ctx.config.outputLayout ?? DEFAULT_OUTPUT_LAYOUT;
      const extStyle = ctx.config.extStyle ?? "js";
      const selfTarget = ctx.renderContext?.selfTarget;
      if (selfTarget === undefined) throw new Error("report-export: no render context (run it through runGen).");
      const matched = ctx.entities.filter(ctx.matches);
      // A tenant-scoped entity or projection has no list export; its flat export would read every tenant.
      const lists = matched.filter(
        (e) => !isReport(e) && servesReadApi(e) && tenantScopedClassOf(e, ctx.loadedRoot) === undefined,
      );
      const targets = [...matched.filter(isReport), ...lists];
      if (targets.length === 0) return [];
      const headers = targets.some((o) => listExportColumns(o, ctx.loadedRoot).some((c) => c.header !== undefined));
      const out: EmittedFile[] = [
        { path: `${EXPORT_WRITERS_BASENAME}.ts`, content: renderExportWriters({ ...emit, headers }) },
      ];
      // One module per object `meta gen <Entity>` named; the writers above serve them all.
      for (const obj of targets.filter((o) => ctx.selected?.(o) ?? true)) {
        refuseTenantScoped("report-export", obj, ctx.loadedRoot, "The flat list route it extends is not generated for this object either; leave it out with this generator's `filter`.");
        const pkg = effectivePackage(obj);
        out.push({
          path: entityOutputPath(layout, pkg, `${obj.name}.export.ts`),
          content: renderReportExportModule(obj, { selfTarget, pkg, extStyle, root: ctx.loadedRoot }, emit),
        });
      }
      return out;
    },
  };
  if (opts?.filter) generator.filter = opts.filter;
  if (opts?.target) generator.target = opts.target;
  return generator;
}
