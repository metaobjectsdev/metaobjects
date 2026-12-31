// Metadata-driven grid — the runtime twin of the `tanstackGrid()` codegen.
//
// Builds grid columns + config by walking a loaded MetaObject's fields and
// views at RUNTIME. Fully generic: no object or field names are hardcoded, so
// one call renders any object you've described in metadata. Pass any MetaObject
// (e.g. obtained from a loader, or via a MetaObjectAware row's getMetaData()).
//
// Mirrors the derivation in codegen-ts-tanstack's columns-file (humanized
// headers, the field's view subtype as the cell-renderer hint, @columns / grid
// attrs from the dataGrid layout) so a runtime-built grid matches a generated
// one. Browser-safe: types come from the local MetaRead surface (./meta-read.js)
// below, never from @metaobjectsdev/metadata's classes, and the only values
// imported from that package come from its browser-safe /constants subpath
// (#287 — the metadata root barrel cannot be bundled). A real MetaObject
// satisfies MetaRead structurally, so server callers are unaffected.
import type { MetaRead, MetaFieldRead, MetaLayoutRead, MetaViewRead } from "./meta-read.js";
// #287: metamodel VALUES come from the browser-safe constants subpath, never the package
// root. The root exports MetaDataLoader -> library-sources.ts -> `node:url`, so a single
// constant import from it made every browser bundle fail ("Browser polyfill for module
// node:url doesn't have a matching export named fileURLToPath"). The type import above is
// fine on the root: `import type` is erased at build time and drags in no runtime dep.
import {
  LAYOUT_SUBTYPE_DATA_GRID,
  LAYOUT_DATA_GRID_ATTR_COLUMNS,
  LAYOUT_DATA_GRID_ATTR_PAGE_SIZE,
  LAYOUT_DATA_GRID_ATTR_DEFAULT_SORT_FIELD,
  LAYOUT_DATA_GRID_ATTR_DEFAULT_SORT_ORDER,
  LAYOUT_DATA_GRID_ATTR_FILTERABLE,
  LAYOUT_DATA_GRID_ATTR_TEXT_SORT_CASE,
  TEXT_SORT_CASE_INSENSITIVE,
  TEXT_SORT_CASE_SENSITIVE,
  FIELD_ATTR_SECRET,
  FIELD_ATTR_JSON_NAME,
  FIELD_ATTR_SORTABLE_DEFAULT_ORDER,
  DOC_ATTR_TITLE,
  VIEW_SUBTYPE_PASSWORD,
  DEFAULT_MAX_PAGE_LIMIT,
} from "@metaobjectsdev/metadata/constants";
import type { GridConfig } from "./fetcher.js";
import { groupViews } from "./screens/group-views.js";

const DEFAULT_PAGE_SIZE = 25;
const DEFAULT_GRID_NAME = "default";


/** A neutral, framework-agnostic column descriptor derived from metadata. */
export interface MetaColumn {
  /** The field's logical name (the data accessor key). */
  field: string;
  /** Display header — the field view's `label`, else the humanized field name. */
  header: string;
  /** Cell-renderer hint — the field's view subtype, else the field subtype. */
  viewKind: string;
}

export interface MetaGrid {
  config: GridConfig;
  columns: MetaColumn[];
}

/** camelCase / PascalCase → "Title Case" (matches the codegen `humanize`). */
function humanize(s: string): string {
  return s.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/^./, (c) => c.toUpperCase());
}

function firstView(field: MetaFieldRead): MetaViewRead | undefined {
  // views(), not ownViews(): ADR-0039 — a field that `extends` an abstract parent
  // inherits the parent's view, and an own-only read drops it, so the column would
  // silently lose both its header and its renderer hint.
  return field.views()[0];
}

// A credential (a field carrying `@secret: true` or declaring/inheriting `view.password`)
// is never a grid column or initial sort: the server's filter and sort allowlists refuse it.
// A TPH sibling subtype's credential mark on a shared column is not visible here without a model root.
function isCredential(field: MetaFieldRead): boolean {
  return (
    field.attr(FIELD_ATTR_SECRET) === true ||
    field.views().some((v) => v.subType === VIEW_SUBTYPE_PASSWORD)
  );
}

function header(field: MetaFieldRead): string {
  // DOC_ATTR_TITLE, not the literal "label". `@label` is registered by NO provider in
  // any port — `@title` is the documentation commonAttr chartered as the display label
  // — so this read was `undefined` for every field that ever set one, and every grid
  // header silently fell back to humanize(field.name). Same shape as `attr("isArray")`:
  // an unregistered name answers `undefined`, which is indistinguishable from "unset".
  //
  // attr(), not ownAttr(), for the same ADR-0039 reason as firstView above.
  const label = firstView(field)?.attr(DOC_ATTR_TITLE);
  return typeof label === "string" ? label : humanize(field.name);
}

function jsonNameOf(field: MetaFieldRead): string {
  const v = field.attr(FIELD_ATTR_JSON_NAME);
  return typeof v === "string" && v.length > 0 ? v : field.name;
}

function viewKind(field: MetaFieldRead): string {
  return firstView(field)?.subType ?? field.subType;
}

/**
 * A grid's initial sort DIRECTION: the layout's `@defaultSortOrder` when it declares one,
 * otherwise the named field's `@sortableDefaultOrder`, otherwise ascending.
 *
 * This is the runtime twin of `resolveGridDefaultSort()` in `codegen-ts`'s
 * `filter-shared.ts`, and it must stay identical to it. It is duplicated rather than
 * imported because that module lives in a SERVER package: `runtime-web` is the pure
 * browser core and may depend only on `@metaobjectsdev/metadata` (see #287 — a single
 * value import from the wrong entry point made every browser bundle fail).
 *
 * Reading only `@defaultSortOrder` — which this did — makes the runtime-built grid sort
 * the opposite way from the generated grid AND from the endpoint it queries, for the one
 * case the attribute exists to cover: a layout that names a field and lets the field say
 * which way it runs.
 *
 * ADR-0039: `attr()` resolves, so a `@sortableDefaultOrder` inherited via `extends` counts.
 */
function gridDefaultSortOrder(
  declaredOrder: unknown,
  field: MetaFieldRead | undefined,
): "asc" | "desc" {
  if (declaredOrder === "asc" || declaredOrder === "desc") return declaredOrder;
  const fromField = field?.attr(FIELD_ATTR_SORTABLE_DEFAULT_ORDER);
  return fromField === "desc" ? "desc" : "asc";
}

/**
 * Resolve a dataGrid layout's initial sort (`field` + `order`) at runtime.
 * Mirrors `resolveGridDefaultSort()` in `codegen-ts`'s `filter-shared.ts`:
 * skips credentials, prefers `@defaultSortOrder`, else falls back to the field's
 * `@sortableDefaultOrder`, else `"asc"`.
 */
export function resolveRuntimeGridDefaultSort(
  meta: MetaRead,
  layout: MetaLayoutRead | undefined,
): { readonly field: string; readonly order: "asc" | "desc" } | undefined {
  if (layout === undefined) return undefined;
  const fieldName = layout.attr(LAYOUT_DATA_GRID_ATTR_DEFAULT_SORT_FIELD);
  if (typeof fieldName !== "string" || fieldName === "") return undefined;
  const field = meta.fields().find((f) => f.name === fieldName);
  if (field !== undefined && isCredential(field)) return undefined;
  const declared = layout.attr(LAYOUT_DATA_GRID_ATTR_DEFAULT_SORT_ORDER);
  return { field: field !== undefined ? jsonNameOf(field) : fieldName, order: gridDefaultSortOrder(declared, field) };
}

/** The fields and views of the object's view group `name`; undefined without such a group. */
function groupColumns(meta: MetaRead, name: string): Map<string, MetaViewRead | undefined> | undefined {
  if (!(meta.groups?.() ?? []).some((g) => g.name === name)) return undefined;
  const alone = { objects: () => [meta], object: (n: string) => (n === meta.name ? meta : undefined) };
  return new Map(groupViews(alone, meta, name).flatMap((e) => (e.field !== undefined ? [[e.field.name, e.view] as const] : [])));
}

/**
 * Build a grid (config + columns) from a MetaObject at runtime.
 *
 * If the object declares a `dataGrid` layout (optionally selected by `gridName`),
 * its `@columns`, `@pageSize`, sort and `@filterable` attrs drive the result.
 * A `gridName` that is the name of a view group (`"list"`) takes that group's fields
 * where no layout of the name gives `@columns`, so the columns are written once.
 * Otherwise every field becomes a column with sensible defaults — so it works
 * for ANY object, with or without a declared grid.
 */
export function buildGrid(meta: MetaRead, gridName?: string, maxLimit: number = DEFAULT_MAX_PAGE_LIMIT): MetaGrid {
  const layouts = meta.layouts().filter((l) => l.subType === LAYOUT_SUBTYPE_DATA_GRID);
  const layout = gridName ? layouts.find((l) => l.name === gridName) : layouts[0];

  const fieldsByName = new Map(meta.fields().map((f) => [f.name, f] as const));

  // attr(), not ownAttr(), on every layout read below — same ADR-0039 reason as
  // firstView/header above, which this file already applies to its FIELD reads: a
  // `layout.dataGrid` that inherits its attrs via `extends` keeps them on the parent,
  // and an own-only read silently drops every one of them (no columns, default page
  // size, no initial sort) on a grid that plainly declares them.
  const columnsAttr = layout?.attr(LAYOUT_DATA_GRID_ATTR_COLUMNS);
  const fromGroup = gridName !== undefined && !Array.isArray(columnsAttr) ? groupColumns(meta, gridName) : undefined;
  const names: string[] = Array.isArray(columnsAttr)
    ? columnsAttr.filter((x): x is string => typeof x === "string")
    : fromGroup !== undefined ? [...fromGroup.keys()] : meta.fields().map((f) => f.name);

  const columns: MetaColumn[] = names
    .map((n) => fieldsByName.get(n))
    .filter((f): f is MetaFieldRead => f !== undefined && !isCredential(f))
    .map((f) => ({ field: jsonNameOf(f), header: header(f), viewKind: fromGroup?.get(f.name)?.subType ?? viewKind(f) }));

  const pageSizeAttr = layout?.attr(LAYOUT_DATA_GRID_ATTR_PAGE_SIZE);
  const defaultSort = resolveRuntimeGridDefaultSort(meta, layout);

  const rawPageSize = typeof pageSizeAttr === "number" ? pageSizeAttr : DEFAULT_PAGE_SIZE;
  const textSortCaseAttr = layout?.attr(LAYOUT_DATA_GRID_ATTR_TEXT_SORT_CASE);
  const textSortCase = textSortCaseAttr === TEXT_SORT_CASE_INSENSITIVE || textSortCaseAttr === TEXT_SORT_CASE_SENSITIVE
    ? textSortCaseAttr
    : undefined;
  const config: GridConfig = {
    name: layout?.name ?? gridName ?? DEFAULT_GRID_NAME,
    pageSize: Math.min(rawPageSize, maxLimit),
    filterable: layout?.attr(LAYOUT_DATA_GRID_ATTR_FILTERABLE) === true,
    ...(defaultSort !== undefined ? { defaultSort } : {}),
    ...(textSortCase !== undefined ? { textSortCase } : {}),
  };

  return { config, columns };
}
