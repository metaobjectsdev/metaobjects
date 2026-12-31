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
import type { RenderContext, RelationEntry } from "@metaobjectsdev/codegen-ts/engine";

import {
  GENERATED_HEADER,
  GENERATED_EDIT_NOTE,
  entityModuleSpecifier,
  siblingSpecifier,
  effectivePackage,
  assertNoProjectionWriteGroup,
  getPkInfo,
  hasCompositeKey,
} from "@metaobjectsdev/codegen-ts/engine";
import {
  isTextSortField,
  sortableFields,
  resolveGridDefaultSort,
  type GridDefaultSort,
} from "@metaobjectsdev/codegen-ts/templates/filter-shared";
import { filterNamesArg, pathFetcher } from "./json-fetcher.js";
import { modelHasAnyGroup } from "@metaobjectsdev/codegen-ts/templates/record-groups";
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

function gridImportsColumns(grid: Pick<GridSpec, "hasFilterPreset">): boolean {
  return grid.hasFilterPreset;
}

/** Stable names of the generators whose modules `<Entity>.grid.ts` imports for `entities`. */
export function gridHookRequiredGenerators(
  entities: readonly MetaObject[],
  root: MetaRoot,
): string[] {
  if (entities.length === 0) return [];
  const needsGrid = entities.some((e) => extractGrids(e, root).some(gridImportsColumns));
  return needsGrid ? ["entity", "grid"] : ["entity"];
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
  const hasGroups = modelHasAnyGroup(ctx.loadedRoot);
  const filterType = w.useType(`${entityName}Filter`, entityModule);
  const combineFilters = w.use("combineFilters", "@metaobjectsdev/runtime-web");
  // The hook sets `search` and `withCount` itself, so those two stay list options.
  const filterFields = declaredFilterFieldNames(entity, undefined, ctx.loadedRoot)
    .filter((n) => n !== "search" && n !== "withCount")
    .map(str)
    .join(", ");
  const hasAnyTextSortCase = grids.some((g) => g.textSortCase !== undefined);
  const textSortFields = hasAnyTextSortCase
    ? sortableFields(entity, ctx.loadedRoot).filter(isTextSortField).map((f) => f.name)
    : [];
  if (hasAnyTextSortCase) {
    w.blank();
    w.line(`const TEXT_SORT_FIELDS = new Set<string>([${textSortFields.map(str).join(", ")}]);`);
  }
  const rowsType = `{ rows: ${row}[]; total: number }`;
  for (const grid of grids) {
    const cap = capitalize(grid.name);
    const preset = gridImportsColumns(grid) ? w.use(`${lcEntity}${cap}Filter`, columnsModule) : undefined;
    const initialSorting = grid.defaultSort
      ? `[{ id: ${str(grid.defaultSort.field)}, desc: ${JSON.stringify(grid.defaultSort.order === "desc")} }]`
      : "[]";

    w.blank();
    const hookSig = `export function use${entityName}${cap}Grid(opts?: { readonly filter?: ${filterType} | undefined; readonly pageSize?: number | undefined; readonly enabled?: boolean | undefined }) {`;
    w.block(hookSig, () => {
      w.line(`const [sorting, setSorting] = ${useState}<${w.useType("SortingState", "@tanstack/react-table")}>(${initialSorting});`);
      w.line(
        `const [pagination, setPagination] = ${useState}<${w.useType("PaginationState", "@tanstack/react-table")}>({ pageIndex: 0, pageSize: opts?.pageSize ?? ${grid.pageSize} });`,
      );
      w.line(`const [columnFilters, setColumnFilters] = ${useState}<${w.useType("ColumnFiltersState", "@tanstack/react-table")}>([]);`);
      w.line(`const [search, setSearch] = ${useState}<string>("");`);
      w.blank();
      w.line(`const fetcher = ${pathFetcher(w, entity)};`);
      w.line("// Typing asks the server once it pauses, and any other set of rows starts at its first page.");
      w.line(`const settled = ${w.use("useSettled", "@metaobjectsdev/tanstack")}({ columnFilters, search });`);
      w.line("const extraFilterKey = JSON.stringify(opts?.filter ?? null);");
      w.line("const resultSetKey = JSON.stringify([extraFilterKey, sorting, settled]);");
      w.line(`const [pagedKey, setPagedKey] = ${useState}(resultSetKey);`);
      w.block("if (pagedKey !== resultSetKey) {", () => {
        w.line("setPagedKey(resultSetKey);");
        w.line("setPagination((prev) => ({ ...prev, pageIndex: 0 }));");
      });
      w.blank();
      w.open(`const qs = ${w.use("useMemo", "react")}(() => {`);
      w.line("const columnFilterObj: Record<string, unknown> = {};");
      // The declared sort case follows each text key; the server refuses it on any other.
      const caseOf = (field: string): string =>
        grid.textSortCase !== undefined ? `\${TEXT_SORT_FIELDS.has(${field}) ? ":${grid.textSortCase}" : ""}` : "";
      if (grid.hasDottedColumns) {
        w.block("for (const f of settled.columnFilters) {", () => w.line('columnFilterObj[f.id.split(".")[0] ?? f.id] = f.value as unknown;'));
        w.line("// Two entries of one field (`id`, `id.link`) are one sort key.");
        w.line("const sortKeys = new Map<string, string>();");
        w.block("for (const s of sorting) {", () => {
          w.line('const field = s.id.split(".")[0] ?? s.id;');
          w.line('if (!sortKeys.has(field)) sortKeys.set(field, s.desc ? "desc" : "asc");');
        });
        w.line(`const sort = sortKeys.size > 0 ? [...sortKeys].map(([field, order]) => \`\${field}:\${order}${caseOf("field")}\`).join(",") : undefined;`);
      } else {
        w.block("for (const f of settled.columnFilters) {", () => w.line("columnFilterObj[f.id] = f.value as unknown;"));
        w.line(`const sort = sorting.length > 0 ? sorting.map((s) => \`\${s.id}:\${s.desc ? "desc" : "asc"}${caseOf("s.id")}\`).join(",") : undefined;`);
      }
      w.line(
        `const filterObj = ${combineFilters}(${preset !== undefined ? `${preset}, ` : ""}opts?.filter as Readonly<Record<string, unknown>> | undefined, columnFilterObj);`,
      );
      w.block(`return ${w.use("buildFilterQs", "@metaobjectsdev/runtime-web")}({`, () => {
        w.line("...filterObj,");
        w.line("...(sort !== undefined ? { sort } : {}),");
        w.line("limit: pagination.pageSize,");
        w.line("offset: pagination.pageIndex * pagination.pageSize,");
        w.line('...(settled.search !== "" ? { search: settled.search } : {}),');
        w.line("withCount: 1,");
      }, `}, [${filterFields}]${filterNamesArg(w, entity)});`);
      w.close("}, [sorting, pagination, settled, extraFilterKey]);");
      w.blank();
      w.block(`const query = ${w.use("useQuery", "@tanstack/react-query")}<${rowsType}>({`, () => {
        w.line(`queryKey: [${str(lcEntity)}, "grid", ${str(grid.name)}, qs],`);
        w.line(`queryFn: () => fetcher<${rowsType}>(\`\${${meta}.$path}?\${qs}\`),`);
        w.line("enabled: opts?.enabled ?? true,");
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

  // ADR-0075 (build 11): emit a TanStack list hook for each M:N relationship on grouped models.
  if (hasGroups) {
    // A composite-key source has no `/:id/<relation>` route to list from.
    const m2mEntries: RelationEntry[] = hasCompositeKey(entity) ? [] : (ctx.relationMap.get(entityName) ?? []).filter(
      (e) => e.cardinality === "many" && e.junctionEntity !== undefined,
    );
    if (m2mEntries.length > 0) {
      const pkType = getPkInfo(entity, ctx).tsType;
      const partStateFromResult = w.use("partStateFromResult", "@metaobjectsdev/runtime-web");
      // One row past the page goes out as the probe for more rows, so the page stops short of the cap.
      const maxLimit = apiPaginationOf(ctx.loadedRoot)?.maxLimit;
      const maxPageSize = maxLimit === undefined ? undefined : Math.max(1, maxLimit - 1);
      for (const rel of m2mEntries) {
        const targetMod = entityModuleSpecifier(
          ctx.selfTarget,
          ctx.entityModuleTarget,
          effectivePackage(rel.target),
          rel.targetEntity,
          ctx.extStyle,
        );
        const targetRow = w.useType(rel.targetEntity, targetMod, `${rel.targetEntity}RelRow`);
        w.blank();
        w.block(
          `export function use${entityName}${capitalize(rel.name)}List(sourceId: ${pkType} | undefined, opts?: { readonly pageSize?: number | undefined; readonly enabled?: boolean | undefined }) {`,
          () => {
            const paginationState = maxPageSize === undefined ? "pagination" : "requested";
            w.line(`const [${paginationState}, setPagination] = ${useState}<${w.useType("PaginationState", "@tanstack/react-table")}>({ pageIndex: 0, pageSize: opts?.pageSize ?? 20 });`);
            if (maxPageSize !== undefined) {
              w.line(`const pagination = { pageIndex: requested.pageIndex, pageSize: Math.min(requested.pageSize, ${maxPageSize}) };`);
            }
            w.line(`const [pagedSourceId, setPagedSourceId] = ${useState}(sourceId);`);
            w.block("if (pagedSourceId !== sourceId) {", () => {
              w.line("setPagedSourceId(sourceId);");
              w.line("setPagination((prev) => ({ ...prev, pageIndex: 0 }));");
            });
            w.line(`const fetcher = ${pathFetcher(w, rel.target)};`);
            w.line("const offset = pagination.pageIndex * pagination.pageSize;");
            w.block(`const query = ${w.use("useQuery", "@tanstack/react-query")}<${targetRow}[]>({`, () => {
              w.line(`queryKey: [${str(lcEntity)}, "relationList", ${str(rel.name)}, sourceId ?? null, pagination.pageIndex, pagination.pageSize],`);
              w.line(`queryFn: () => fetcher<${targetRow}[]>(\`\${${meta}.$path}/\${sourceId}/${rel.name}?limit=\${pagination.pageSize + 1}&offset=\${offset}\`),`);
              w.line("enabled: sourceId != null && (opts?.enabled ?? true),");
            }, "});");
            w.line("const rows = query.data ?? [];");
            w.line("const hasMore = rows.length > pagination.pageSize;");
            w.line("const pageRows = hasMore ? rows.slice(0, pagination.pageSize) : rows;");
            w.block("return {", () => {
              w.line("data: pageRows,");
              w.line("rowCount: offset + pageRows.length + (hasMore ? 1 : 0),");
              w.line("hasMore,");
              w.line(`state: { sorting: [] as ${w.useType("SortingState", "@tanstack/react-table")}, pagination, columnFilters: [] as ${w.useType("ColumnFiltersState", "@tanstack/react-table")} },`);
              w.line("onSortingChange: () => {},");
              w.line("onPaginationChange: setPagination,");
              w.line("onColumnFiltersChange: () => {},");
              w.line("isLoading: query.isLoading,");
              w.line("error: query.error,");
              w.line(`partState: ${partStateFromResult}(query),`);
            }, "};");
          },
        );
      }
    }
  }
}
