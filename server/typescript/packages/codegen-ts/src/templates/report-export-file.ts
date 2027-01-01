// Report export emit (api-contract.md, "Report export"): the shared writer module (one per
// project) and the per-report `<Report>.export.ts` module, laid out by the code writer (ADR-0063).
// The shared module imports nothing, and the per-report module imports only the shared one.
//
// The writers consume the list route's wire-form rows (what `JSON.stringify` of the list answer
// holds), so a value's wire form (currency minor units, `YYYY-MM-DD`, decimals per the project
// `wire` setting, booleans) is already decided by the route; the writers only spell it.

import {
  LAYOUT_DATA_GRID_ATTR_COLUMNS,
  LAYOUT_SUBTYPE_DATA_GRID,
  TYPE_LAYOUT,
  type MetaField,
  type MetaObject,
  type MetaRoot,
} from "@metaobjectsdev/metadata";
import { isCredentialField, tphHierarchy } from "../api-surface.js";
import { GENERATED_HEADER, GENERATED_EDIT_NOTE } from "../constants.js";
import { flatSurfaceFields } from "../flattened.js";
import { relativeModuleSpecifier, type ResolvedTarget } from "../import-path.js";
import type { ExtStyle } from "../render-context.js";
import { isReport } from "../source-detect.js";
import { credentialFieldNames } from "./filter-shared.js";
import { CodeWriter } from "../writer/code-writer.js";
import { str, TsWriter } from "../writer/ts-writer.js";

/** Default export cap (rows), the same in every port. */
export const DEFAULT_EXPORT_MAX_ROWS = 100_000;
/** How a null is written in XML: `"empty"` an empty element, `"nil"` an `xsi:nil="true"` one. */
export type XmlNulls = "empty" | "nil";
/** TypeScript's default: no XML standard exists to follow, and an empty element is what the CSV cell is. */
export const DEFAULT_XML_NULLS: XmlNulls = "empty";

/** The shared writer module's basename (flat in the target root, the way `enums.ts` is). */
export const EXPORT_WRITERS_BASENAME = "report-export-writers";

/** Field subtypes whose cells are text a spreadsheet could read as a formula. */
const GUARDED_SUBTYPES: ReadonlySet<string> = new Set(["string", "enum", "uri"]);

export interface ReportExportEmitOpts {
  readonly maxRows: number;
  readonly xmlNulls: XmlNulls;
  readonly csvBom: boolean;
  /** Some exported column has a JSON name: the CSV header line names it. */
  readonly headers?: boolean;
}

/** The shared module: CSV quoting and BOM, the formula-injection guard, XML escaping and the root/row writer. */
export function renderExportWriters(opts: ReportExportEmitOpts): string {
  const w = new CodeWriter();
  writeExportWriters(w, opts);
  return w.toString();
}

/** Write {@link renderExportWriters}'s module into `w`. */
export function writeExportWriters(w: CodeWriter, opts: ReportExportEmitOpts): void {
  w.text(`// ${GENERATED_HEADER} — ${GENERATED_EDIT_NOTE}
// Shared writers for the report-export generator: one module per project, used by every
// <Report>.export module. It imports nothing.

/** Write a UTF-8 byte order mark before the first CSV record. Flip to \`true\` for Excel on Windows. */
export const EXPORT_CSV_BOM = ${opts.csvBom};

/** How XML writes a null: "empty" is an empty element, "nil" an empty element with xsi:nil="true". */
export const EXPORT_XML_NULLS: "empty" | "nil" = ${JSON.stringify(opts.xmlNulls)};

export const XSI_NAMESPACE = "http://www.w3.org/2001/XMLSchema-instance";

/** One exported field of a report, in derived-field order. \`guard\` is true for string-valued cells. */`);
  w.block("export interface ExportColumn {", () => {
    w.line("readonly name: string;");
    w.line("readonly guard: boolean;");
    if (opts.headers !== true) return;
    w.line("/** The field's JSON name, which the CSV header line has, when it differs from `name`. */");
    w.line("readonly header?: string;");
  });
  w.blank();
  w.text(`export type ExportRow = Readonly<Record<string, unknown>>;

/** A cell's text: null is empty, a boolean is true/false, a number its digits, anything structured its JSON. */
export function cellText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") return String(value);
  if (value instanceof Date) return value.toISOString();
  return JSON.stringify(value);
}

const FORMULA_START = /^[=+\\-@\\t\\r]/;

/**
 * One CSV cell. A string-valued cell starting with = + - @ TAB or CR is prefixed with an
 * apostrophe (the render escapers' rule), then any cell holding a quote, comma, CR or LF is
 * quoted with embedded quotes doubled.
 */
export function csvCell(text: string, guard: boolean): string {
  const guarded = guard && FORMULA_START.test(text) ? "'" + text : text;
  return /[",\\r\\n]/.test(guarded) ? '"' + guarded.replaceAll('"', '""') + '"' : guarded;
}

/** RFC 4180: CRLF after every record including the last, a header row of the field names. */
export function writeCsv(columns: readonly ExportColumn[], rows: readonly ExportRow[]): string {
  let out = EXPORT_CSV_BOM ? "\\uFEFF" : "";
  out += columns.map((c) => csvCell(${opts.headers === true ? "c.header ?? c.name" : "c.name"}, false)).join(",") + "\\r\\n";
  for (const row of rows) {
    out +=
      columns
        .map((c) => {
          const value = row[c.name];
          return csvCell(cellText(value), c.guard && typeof value === "string");
        })
        .join(",") + "\\r\\n";
  }
  return out;
}

// Characters XML 1.0 cannot carry at all are replaced; CR is written as a reference so it survives parsing.
const XML_FORBIDDEN = /[\\u0000-\\u0008\\u000B\\u000C\\u000E-\\u001F\\uFFFE\\uFFFF]/g;

/** Text and attribute content: & < > escaped, CR as a reference. There is no injection guard in XML. */
export function xmlText(text: string): string {
  return text
    .replace(XML_FORBIDDEN, "\\uFFFD")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll("\\r", "&#13;");
}

/** <Root><row><field>value</field>...</row>...</Root>, no declaration, no indentation. */
export function writeXml(root: string, columns: readonly ExportColumn[], rows: readonly ExportRow[]): string {
  const nil = EXPORT_XML_NULLS === "nil";
  const open = nil ? root + ' xmlns:xsi="' + XSI_NAMESPACE + '"' : root;
  if (rows.length === 0) return "<" + open + "/>";
  let out = "<" + open + ">";
  for (const row of rows) {
    out += "<row>";
    for (const c of columns) {
      const text = cellText(row[c.name]);
      const isNull = row[c.name] === null || row[c.name] === undefined;
      if (isNull && nil) out += "<" + c.name + ' xsi:nil="true"/>';
      else if (text === "") out += "<" + c.name + "/>";
      else out += "<" + c.name + ">" + xmlText(text) + "</" + c.name + ">";
    }
    out += "</row>";
  }
  return out + "</" + root + ">";
}`);
}

/** One exported column: the field, and its JSON name when that differs. */
export interface ExportColumnSpec {
  readonly name: string;
  readonly guard: boolean;
  readonly header?: string;
}

function columnOf(field: MetaField): ExportColumnSpec {
  const guard = GUARDED_SUBTYPES.has(field.subType);
  return field.effectiveJsonName === field.name ? { name: field.name, guard } : { name: field.name, guard, header: field.effectiveJsonName };
}

/**
 * The report's exported fields, in derived-field order (the read model's declared order). A
 * credential (#484) is not a column: the list route never returns it, and an export names none.
 */
export function exportColumns(report: MetaObject): ExportColumnSpec[] {
  return report.fields().filter((f) => !isCredentialField(f)).map(columnOf);
}

/**
 * The ONE function deciding which columns a list CSV export writes (api-contract.md, "List export"):
 * - a report keeps its derived-field order (`exportColumns`);
 * - an entity or projection uses its `layout.dataGrid @columns` when present and non-empty, else
 *   every non-credential field in declaration order (a later PR adds the object's `list` group of
 *   views here). A credential (`@secret` or `view.password`, anywhere in a single-table hierarchy)
 *   is never exported, even when `@columns` names it.
 */
export function listExportColumns(obj: MetaObject, root?: MetaRoot): ExportColumnSpec[] {
  if (isReport(obj)) return exportColumns(obj);
  const hierarchy = root !== undefined ? tphHierarchy(obj, root) : [obj];
  const credentials = new Set<string>(
    root !== undefined
      ? hierarchy.flatMap((o) => [...credentialFieldNames(o, root)])
      : flatSurfaceFields(obj).filter(isCredentialField).map((f) => f.name),
  );
  // Export the object's own declared fields (matching C#, Java, Kotlin, and Python for TPH bases and subtypes).
  const sourceObjects = [obj];
  const fields: MetaField[] = [];
  const byName = new Map<string, MetaField>();
  for (const o of sourceObjects) {
    for (const f of flatSurfaceFields(o)) {
      if (credentials.has(f.name) || isCredentialField(f) || byName.has(f.name)) continue;
      byName.set(f.name, f);
      fields.push(f);
    }
  }
  const grid = obj.children().find((c) => c.type === TYPE_LAYOUT && c.subType === LAYOUT_SUBTYPE_DATA_GRID);
  const declared = grid?.attr(LAYOUT_DATA_GRID_ATTR_COLUMNS);
  if (Array.isArray(declared) && declared.length > 0) {
    const picked: ExportColumnSpec[] = [];
    const seen = new Set<string>();
    for (const col of declared) {
      const name = String(col);
      if (seen.has(name)) continue;
      const f = byName.get(name);
      if (f === undefined) continue;
      seen.add(name);
      picked.push(columnOf(f));
    }
    if (picked.length > 0) return picked;
  }
  return fields.map(columnOf);
}

/** The per-object export module: its column list and writers, in the shape a mount takes. */
export function renderReportExportModule(
  report: MetaObject,
  site: { selfTarget: ResolvedTarget; pkg: string | undefined; extStyle: ExtStyle; root?: MetaRoot },
  opts: ReportExportEmitOpts,
): string {
  const shared = relativeModuleSpecifier(
    site.selfTarget.outputLayout, site.pkg, `./${EXPORT_WRITERS_BASENAME}`, site.extStyle,
  );
  const w = new TsWriter();
  writeReportExportModule(w, report, shared, opts, site.root);
  return w.toString();
}

/** Write {@link renderReportExportModule}'s module into `w`; `shared` is the writers module's specifier. */
export function writeReportExportModule(
  w: TsWriter,
  report: MetaObject,
  shared: string,
  opts: ReportExportEmitOpts,
  root?: MetaRoot,
): void {
  const reportObj = isReport(report);
  w.header(`// ${GENERATED_HEADER} — ${GENERATED_EDIT_NOTE}`, `// Source metadata: ${report.name} (${report.fqn()})`);
  const writeCsv = w.use("writeCsv", shared);
  const writeXml = reportObj ? w.use("writeXml", shared) : undefined;
  const column = w.useType("ExportColumn", shared);
  const row = w.useType("ExportRow", shared);
  const id = exportConstName(report.name);
  const cols = listExportColumns(report, root);
  w.doc(
    reportObj
      ? `${report.name}'s fields in derived-field order (dimensions, then measures).`
      : `${report.name}'s exported CSV columns (dataGrid @columns when declared, else all non-credential fields).`,
  );
  w.block(`export const ${id}Columns: readonly ${column}[] = [`, () => {
    for (const c of cols) w.line(`{ name: ${str(c.name)}, guard: ${c.guard}${c.header === undefined ? "" : `, header: ${str(c.header)}`} },`);
  }, "];");
  w.blank().doc(
    reportObj
      ? "What the report's list route mounts to answer `?format=csv|json|xml`."
      : "What the list route mounts to answer `?format=csv`.",
  );
  w.block(`export const ${id} = {`, () => {
    w.line(`maxRows: ${opts.maxRows},`);
    if (!reportObj) w.line("json: false,");
    w.line(`csv: (rows: readonly ${row}[]): string => ${writeCsv}(${id}Columns, rows),`);
    if (writeXml !== undefined) {
      w.line(`xml: (rows: readonly ${row}[]): string => ${writeXml}(${str(report.name)}, ${id}Columns, rows),`);
    }
  }, "};");
}

/** The exported spec's identifier for a report, `<Report>Export`. */
export function exportConstName(reportName: string): string {
  return `${reportName}Export`;
}
