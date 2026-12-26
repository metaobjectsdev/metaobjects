// Generated grid-hook template — emits one use<Entity><Grid>Grid() per
// layout[dataGrid] declared on the entity. The hook owns
// {sorting, pagination, columnFilters, search} state and runs the query
// against the entity's CRUD list route with withCount=1 (opt-in envelope).
//
// The hook returns the controlled-<EntityGrid> prop shape, so a consumer
// page is just:
//   const grid = useSubscriberDefaultGrid();
//   <EntityGrid {...grid} columns={subscriberDefaultColumns} grid={subscriberDefaultGrid} />

import { str, TsWriter } from "@metaobjectsdev/codegen-ts/engine";
import type { MetaObject, MetaLayout, MetaRoot, TextSortCaseValue } from "@metaobjectsdev/metadata";
import { GROUP_NAME_LIST, LAYOUT_SUBTYPE_DATA_GRID, apiPaginationOf, DEFAULT_MAX_PAGE_LIMIT, groupViews } from "@metaobjectsdev/metadata";
import type { RenderContext } from "@metaobjectsdev/codegen-ts/engine";

import {
  GENERATED_HEADER,
  GENERATED_EDIT_NOTE,
  entityModuleSpecifier,
  siblingSpecifier,
  effectivePackage,
  flatSurfaceFields,
  assertNoProjectionWriteGroup,
} from "@metaobjectsdev/codegen-ts/engine";
import {
  isSortableField,
  isTextSortField,
  resolveGridDefaultSort,
  type GridDefaultSort,
} from "@metaobjectsdev/codegen-ts/templates/filter-shared";
import { declaredFilterFieldNames } from "@metaobjectsdev/codegen-ts/templates/filter-type";

/** The DB-free `<Entity>.meta` descriptor. The UI generator writes it into ITS OWN target,
 *  beside this file, so it is always a sibling import — never the entity module's path,
 *  which on a multi-target project is another package's importBase. The UI files take the
 *  `<Entity>` descriptor from there so a browser bundle never pulls the Drizzle table in —
 *  it is the ONLY value they import from the entity module; everything else is `import type`. */
function metaModuleOf(entity: MetaObject, ctx: RenderContext): string {
  return siblingSpecifier(ctx.selfTarget, effectivePackage(entity), `${entity.name}.meta`, ctx.extStyle);
}

interface GridSpec {
  name: string;           // e.g. "default", "activeOnly", "list"
  pageSize: number;
  hasFilterPreset: boolean;
  // Resolved through the SAME call the grid const uses, so the hook's initial
  // sorting and the const's `defaultSort` cannot disagree about one declaration.
  defaultSort?: GridDefaultSort | undefined;
  /** Optional text-column sort case mode declared by `@textSortCase` on `layout.dataGrid`. */
  textSortCase?: TextSortCaseValue | undefined;
  /** True when the grid's columns come from a `group.views` with dotted entry IDs (`id.link`). */
  hasDottedColumns?: boolean;
}

function groupHasDottedEntries(entity: MetaObject, groupName: string): boolean {
  return groupViews(entity, groupName).some((e) => e.field !== undefined && e.text !== e.field.name);
}

function extractGrids(entity: MetaObject, root: MetaRoot): GridSpec[] {
  const maxLimit = apiPaginationOf(root)?.maxLimit ?? DEFAULT_MAX_PAGE_LIMIT;
  const listGroup = entity.group(GROUP_NAME_LIST);
  const out: GridSpec[] = [];
  for (const l of entity.layouts() as MetaLayout[]) {
    if (l.subType !== LAYOUT_SUBTYPE_DATA_GRID) continue;
    const gridName = l.name || "default";
    const matchingGroup = entity.group(gridName) ?? listGroup;
    const hasDottedColumns = matchingGroup !== undefined && groupHasDottedEntries(entity, matchingGroup.name);
    const textSortCase = l.textSortCase;
    out.push({
      name: gridName,
      pageSize: Math.min(l.pageSize ?? 25, maxLimit),
      hasFilterPreset: l.filter !== undefined,
      // A @defaultSortField naming a credential resolves to no initial sort, as in the grid const.
      defaultSort: resolveGridDefaultSort(entity, l, root),
      ...(textSortCase !== undefined ? { textSortCase } : {}),
      ...(hasDottedColumns ? { hasDottedColumns: true } : {}),
    });
  }
  if (out.length === 0 && listGroup !== undefined) {
    out.push({
      name: GROUP_NAME_LIST,
      pageSize: Math.min(25, maxLimit),
      hasFilterPreset: false,
      defaultSort: undefined,
      ...(groupHasDottedEntries(entity, GROUP_NAME_LIST) ? { hasDottedColumns: true } : {}),
    });
  }
  return out;
}

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** The grid hooks module for `entity`, or "" when it declares no dataGrid or list group. */
export function renderGridHookFile(entity: MetaObject, ctx: RenderContext): string {
  assertNoProjectionWriteGroup(entity);
  if (extractGrids(entity, ctx.loadedRoot).length === 0) return "";
  const w = new TsWriter();
  writeGridHookFile(w, entity, ctx);
  return w.toString();
}

/** Write one use<Entity><Grid>Grid() hook per dataGrid layout (or list group) of `entity` into `w`. */
export function writeGridHookFile(w: TsWriter, entity: MetaObject, ctx: RenderContext): void {
  assertNoProjectionWriteGroup(entity);
  const entityName = entity.name;
  const lcEntity   = entityName.charAt(0).toLowerCase() + entityName.slice(1);
  const grids      = extractGrids(entity, ctx.loadedRoot);
  const pkg = effectivePackage(entity);

  w.header(
    `// ${GENERATED_HEADER}-tanstack — ${GENERATED_EDIT_NOTE}`,
    `// Source metadata: ${entityName} (${entity.fqn()})`,
  );

  // Import the entity's own file. Same target → relative "./Entity"; cross
  // target → importBase-qualified package path.
  const entityModule = entityModuleSpecifier(
    ctx.selfTarget,
    ctx.entityModuleTarget,
    pkg,
    entityName,
    ctx.extStyle,
  );
  const meta = w.use(entityName, metaModuleOf(entity, ctx));
  const row = w.useType(entityName, entityModule, `${entityName}Row`);
  // Columns file is a same-target sibling of the grid-hook (both emitted to
  // selfTarget) — always relative, package-layout aware. It holds the filter presets.
  const columnsModule = siblingSpecifier(ctx.selfTarget, pkg, `${entityName}.columns`, ctx.extStyle);

  const useState = w.use("useState", "react");
  // The hook sets `search` and `withCount` itself, so those two stay list options.
  const filterFields = declaredFilterFieldNames(entity, undefined, ctx.loadedRoot)
    .filter((n) => n !== "search" && n !== "withCount")
    .map(str)
    .join(", ");
  const hasAnyTextSortCase = grids.some((g) => g.textSortCase !== undefined);
  const textSortFields = hasAnyTextSortCase
    ? flatSurfaceFields(entity).filter((f) => isSortableField(f) && isTextSortField(f)).map((f) => f.name)
    : [];
  if (hasAnyTextSortCase) {
    w.blank();
    w.line(`const TEXT_SORT_FIELDS = new Set<string>([${textSortFields.map(str).join(", ")}]);`);
  }
  const rowsType = `{ rows: ${row}[]; total: number }`;
  for (const grid of grids) {
    const cap = capitalize(grid.name);
    const preset = grid.hasFilterPreset ? w.use(`${lcEntity}${cap}Filter`, columnsModule) : undefined;
    const initialSorting = grid.defaultSort
      ? `[{ id: ${str(grid.defaultSort.field)}, desc: ${JSON.stringify(grid.defaultSort.order === "desc")} }]`
      : "[]";

    w.blank();
    w.block(`export function use${entityName}${cap}Grid() {`, () => {
      w.line(`const [sorting, setSorting] = ${useState}<${w.useType("SortingState", "@tanstack/react-table")}>(${initialSorting});`);
      w.line(`const [pagination, setPagination] = ${useState}<${w.useType("PaginationState", "@tanstack/react-table")}>({ pageIndex: 0, pageSize: ${grid.pageSize} });`);
      w.line(`const [columnFilters, setColumnFilters] = ${useState}<${w.useType("ColumnFiltersState", "@tanstack/react-table")}>([]);`);
      w.line(`const [search, setSearch] = ${useState}<string>("");`);
      w.blank();
      w.line(`const fetcher = ${w.use("useEntityPathFetcher", "@metaobjectsdev/tanstack")}();`);
      w.blank();
      w.open(`const qs = ${w.use("useMemo", "react")}(() => {`);
      w.line(`const filterObj: Record<string, unknown> = ${preset !== undefined ? `{ ...${preset} }` : "{}"};`);
      if (grid.hasDottedColumns) {
        w.block("for (const f of columnFilters) {", () => w.line('filterObj[f.id.split(".")[0] ?? f.id] = f.value as unknown;'));
        w.line("const sortEntry = sorting[0];");
        w.line('const sortField = sortEntry ? (sortEntry.id.split(".")[0] ?? sortEntry.id) : undefined;');
        if (grid.textSortCase !== undefined) {
          w.line(`const sortCase = sortField && TEXT_SORT_FIELDS.has(sortField) ? ":${grid.textSortCase}" : "";`);
          w.line('const sort = sortEntry && sortField ? `${sortField}:${sortEntry.desc ? "desc" : "asc"}${sortCase}` : undefined;');
        } else {
          w.line('const sort = sortEntry && sortField ? `${sortField}:${sortEntry.desc ? "desc" : "asc"}` : undefined;');
        }
      } else {
        w.block("for (const f of columnFilters) {", () => w.line("filterObj[f.id] = f.value as unknown;"));
        w.line("const sortEntry = sorting[0];");
        if (grid.textSortCase !== undefined) {
          w.line(`const sortCase = sortEntry && TEXT_SORT_FIELDS.has(sortEntry.id) ? ":${grid.textSortCase}" : "";`);
          w.line('const sort = sortEntry ? `${sortEntry.id}:${sortEntry.desc ? "desc" : "asc"}${sortCase}` : undefined;');
        } else {
          w.line('const sort = sortEntry ? `${sortEntry.id}:${sortEntry.desc ? "desc" : "asc"}` : undefined;');
        }
      }
      w.block(`return ${w.use("buildFilterQs", "@metaobjectsdev/runtime-web")}({`, () => {
        w.line("...filterObj,");
        w.line("...(sort !== undefined ? { sort } : {}),");
        w.line("limit: pagination.pageSize,");
        w.line("offset: pagination.pageIndex * pagination.pageSize,");
        w.line('...(search !== "" ? { search } : {}),');
        w.line("withCount: 1,");
      }, `}, [${filterFields}]);`);
      w.close("}, [sorting, pagination, columnFilters, search]);");
      w.blank();
      w.block(`const query = ${w.use("useQuery", "@tanstack/react-query")}<${rowsType}>({`, () => {
        w.line(`queryKey: [${str(lcEntity)}, "grid", ${str(grid.name)}, qs],`);
        w.line(`queryFn: () => fetcher<${rowsType}>(\`\${${meta}.$path}?\${qs}\`),`);
      }, "});");
      w.blank();
      w.block("return {", () => {
        w.line("data: query.data?.rows ?? [],");
        w.line("rowCount: query.data?.total ?? 0,");
        w.line("state: { sorting, pagination, columnFilters },");
        w.line("onSortingChange: setSorting,");
        w.line("onPaginationChange: setPagination,");
        w.line("onColumnFiltersChange: setColumnFilters,");
        w.line("search,");
        w.line("onSearchChange: setSearch,");
        w.line("isLoading: query.isLoading,");
        w.line("error: query.error,");
      }, "};");
    });
  }
}
