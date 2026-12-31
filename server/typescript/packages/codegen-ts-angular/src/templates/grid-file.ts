// Angular 18 grid/list template — emits `<Entity>.grid.component.ts`.
// Mirrors TanStack's `columns-file.ts` rules by reusing `@metaobjectsdev/codegen-ts/templates/list-surface`,
// `filter-allowlist`, `filter-shared`, `record-groups`, and `field-meta`.

import {
  arr, json, props, str, TsWriter,
  assertNoProjectionWriteGroup, crossEntitySpecifier, effectivePackage, entityModuleSpecifier,
  flatSurfaceFields, GENERATED_EDIT_NOTE, GENERATED_HEADER, restPath, siblingSpecifier,
  tphHierarchy, viewForContext, VIEW_CONTEXT_GRID,
  type HasInputForm, type Props, type RenderContext, type ScreenActionEntry,
  jsonNameColumnMap,
} from "@metaobjectsdev/codegen-ts/engine";
import {
  currencyMetaForEntry, labelForEntry, viewKindForEntry,
} from "@metaobjectsdev/codegen-ts/templates/field-meta";
import {
  filterAllowlistRules, isSearchField,
} from "@metaobjectsdev/codegen-ts/templates/filter-allowlist";
import {
  credentialFieldNames, isFilterableField, isSortableField, isTextSortField,
  resolveGridDefaultSort, sortableFields, type GridDefaultSort,
} from "@metaobjectsdev/codegen-ts/templates/filter-shared";
import {
  columnFilterOf, columnLinkOf, listSurfaceOf,
  type ColumnFilter, type ColumnLink,
} from "@metaobjectsdev/codegen-ts/templates/list-surface";
import {
  modelHasAnyGroup, referenceFieldLabel, referenceTargetForField,
  type ReferenceTargetMeta,
} from "@metaobjectsdev/codegen-ts/templates/record-groups";
import {
  collectTphSubtypeFields, isTphDiscriminatorBase,
} from "@metaobjectsdev/codegen-ts/templates/tph-discriminator";
import {
  apiPaginationOf, DEFAULT_MAX_PAGE_LIMIT, FILTER_COMPOSE_AND, FILTER_COMPOSE_OR,
  GROUP_NAME_CREATE, GROUP_NAME_LIST, GROUP_NAME_UPDATE, groupViews,
  LAYOUT_DATA_GRID_ATTR_COLUMNS, LAYOUT_DATA_GRID_ATTR_FILTER,
  LAYOUT_DATA_GRID_ATTR_FILTERABLE, LAYOUT_DATA_GRID_ATTR_PAGE_SIZE,
  LAYOUT_DATA_GRID_ATTR_TEXT_SORT_CASE, LAYOUT_SUBTYPE_DATA_GRID,
  OBJECT_ATTR_DISCRIMINATOR, TEXT_SORT_CASE_INSENSITIVE, TEXT_SORT_CASE_SENSITIVE,
  VIEW_SUBTYPE_HIDDEN,
  type MetaField, type MetaObject, type MetaRoot, type TextSortCaseValue,
} from "@metaobjectsdev/metadata";

const ANGULAR = "@metaobjectsdev/angular";

export interface AngularGridRenderOpts {
  hasInputForm?: HasInputForm | undefined;
}

interface TphGridInfo {
  discField: string;
  subtypeFields: MetaField[];
}

interface ColumnSpec {
  id: string;
  accessorKey: string;
  header: string;
  viewKind: string;
  sortable?: boolean;
  renderer?: string;
  currency?: { currency: string; locale: string } | undefined;
  reference?: ReferenceTargetMeta | undefined;
  link?: ColumnLink | undefined;
  filter?: ColumnFilter | undefined;
}

interface GridSpec {
  name: string;
  pageSize: number;
  defaultSort?: GridDefaultSort;
  filterable: boolean;
  textSortCase?: TextSortCaseValue;
  filter?: Record<string, unknown>;
  columns: ColumnSpec[];
}

function humanize(s: string): string {
  return s.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/^./, (c) => c.toUpperCase());
}

function fieldViewKind(field: MetaField, owner: MetaObject): string {
  return viewForContext(field, VIEW_CONTEXT_GRID, owner)?.subType ?? "text";
}

function fieldLabel(field: MetaField, owner: MetaObject): string {
  const viewTitle = viewForContext(field, VIEW_CONTEXT_GRID, owner)?.attr("title");
  if (typeof viewTitle === "string" && viewTitle.length > 0) return viewTitle;
  const fieldTitle = field.attr("title");
  if (typeof fieldTitle === "string" && fieldTitle.length > 0) return fieldTitle;
  return humanize(field.name);
}

function gridCredentialNames(entity: MetaObject, root: MetaRoot): ReadonlySet<string> {
  return new Set(tphHierarchy(entity, root).flatMap((o) => [...credentialFieldNames(o, root)]));
}

function credentialInFilter(filter: Record<string, unknown>, credentials: ReadonlySet<string>): string | undefined {
  for (const [key, clause] of Object.entries(filter)) {
    if (key === FILTER_COMPOSE_AND || key === FILTER_COMPOSE_OR) {
      if (!Array.isArray(clause)) continue;
      for (const sub of clause) {
        if (typeof sub !== "object" || sub === null || Array.isArray(sub)) continue;
        const found = credentialInFilter(sub as Record<string, unknown>, credentials);
        if (found !== undefined) return found;
      }
      continue;
    }
    if (credentials.has(key)) return key;
  }
  return undefined;
}

function tphGridInfo(entity: MetaObject, root: MetaRoot): TphGridInfo | undefined {
  if (!isTphDiscriminatorBase(entity, root)) return undefined;
  return {
    discField: (entity.ownAttr(OBJECT_ATTR_DISCRIMINATOR) as string) ?? "",
    subtypeFields: collectTphSubtypeFields(entity, root),
  };
}

function wireColumnId(entryText: string, field: MetaField): string {
  const dot = entryText.indexOf(".");
  if (dot === -1) return field.effectiveJsonName;
  return `${field.effectiveJsonName}${entryText.slice(dot)}`;
}

function remapPresetFilterToWire(
  filter: Record<string, unknown>,
  fieldsByName: ReadonlyMap<string, MetaField>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(filter)) {
    if ((k === "or" || k === "and") && Array.isArray(v)) {
      out[k] = v.map((branch) =>
        typeof branch === "object" && branch !== null && !Array.isArray(branch)
          ? remapPresetFilterToWire(branch as Record<string, unknown>, fieldsByName)
          : branch,
      );
      continue;
    }
    const field = fieldsByName.get(k);
    out[field !== undefined ? field.effectiveJsonName : k] = v;
  }
  return out;
}

function columnsFromGroup(
  entity: MetaObject,
  groupName: string,
  credentials: ReadonlySet<string>,
  tph?: TphGridInfo,
  ctx?: RenderContext,
): ColumnSpec[] {
  const columns: ColumnSpec[] = [];
  const coveredFields = new Set<string>();
  for (const entry of groupViews(entity, groupName)) {
    const field = entry.field;
    if (field === undefined || credentials.has(field.name)) continue;
    const viewKind = viewKindForEntry(field, entry.view);
    if (viewKind === VIEW_SUBTYPE_HIDDEN) continue;
    coveredFields.add(field.name);
    const currency = currencyMetaForEntry(field, entry.view) ?? undefined;
    const refMeta = ctx !== undefined ? referenceTargetForField(entity, field, ctx) : undefined;
    const header = refMeta !== undefined
      ? referenceFieldLabel(field, entry.view, refMeta)
      : labelForEntry(field, entry.view);
    const spec: ColumnSpec = {
      id: wireColumnId(entry.text, field),
      accessorKey: field.effectiveJsonName,
      header,
      viewKind,
      sortable: isSortableField(field),
      ...(currency !== undefined ? { currency } : {}),
      ...(refMeta !== undefined ? { reference: refMeta } : {}),
      ...(ctx !== undefined ? { link: columnLinkOf(entity, entry, ctx.loadedRoot) } : {}),
    };
    if (tph && field.name === tph.discField) spec.renderer = "badge";
    columns.push(spec);
  }
  if (tph) {
    for (const f of tph.subtypeFields) {
      if (coveredFields.has(f.name) || credentials.has(f.name)) continue;
      const viewKind = fieldViewKind(f, entity);
      if (viewKind === VIEW_SUBTYPE_HIDDEN) continue;
      const spec: ColumnSpec = {
        id: f.effectiveJsonName,
        accessorKey: f.effectiveJsonName,
        header: fieldLabel(f, entity),
        viewKind,
        sortable: isSortableField(f),
      };
      if (f.name === tph.discField) spec.renderer = "badge";
      columns.push(spec);
    }
  }
  return columns;
}

function extractGrids(entity: MetaObject, root: MetaRoot, tph?: TphGridInfo, ctx?: RenderContext): GridSpec[] {
  const fieldsByName = new Map(
    [...flatSurfaceFields(entity), ...(tph?.subtypeFields ?? [])].map((f) => [f.name, f] as const),
  );
  const credentials = gridCredentialNames(entity, root);
  const maxLimit = apiPaginationOf(root)?.maxLimit ?? DEFAULT_MAX_PAGE_LIMIT;
  const listGroup = entity.group(GROUP_NAME_LIST);
  const grids: GridSpec[] = [];

  for (const layout of entity.layouts()) {
    if (layout.subType !== LAYOUT_SUBTYPE_DATA_GRID) continue;
    const layoutName = layout.name || "default";
    const matchingGroup = entity.group(layoutName) ?? listGroup;
    let columns: ColumnSpec[];
    if (matchingGroup !== undefined) {
      columns = columnsFromGroup(entity, matchingGroup.name, credentials, tph, ctx);
    } else {
      const columnsAttr = layout.attr(LAYOUT_DATA_GRID_ATTR_COLUMNS);
      const columnNames: string[] = Array.isArray(columnsAttr)
        ? (columnsAttr as unknown[]).filter((x): x is string => typeof x === "string")
        : [...fieldsByName.keys()];
      if (tph) {
        for (const f of tph.subtypeFields) {
          if (!columnNames.includes(f.name)) columnNames.push(f.name);
        }
      }
      columns = columnNames.flatMap((name) => {
        const f = fieldsByName.get(name);
        if (!f || credentials.has(name)) return [];
        const viewKind = fieldViewKind(f, entity);
        if (viewKind === VIEW_SUBTYPE_HIDDEN) return [];
        const spec: ColumnSpec = {
          id: f.effectiveJsonName,
          accessorKey: f.effectiveJsonName,
          header: fieldLabel(f, entity),
          viewKind,
          sortable: isSortableField(f),
        };
        if (tph && name === tph.discField) spec.renderer = "badge";
        return [spec];
      });
    }

    const defaultSort = resolveGridDefaultSort(entity, layout, root);
    const filterAttr = layout.attr(LAYOUT_DATA_GRID_ATTR_FILTER);
    const textSortCaseAttr = layout.attr(LAYOUT_DATA_GRID_ATTR_TEXT_SORT_CASE);
    const textSortCase: TextSortCaseValue | undefined =
      textSortCaseAttr === TEXT_SORT_CASE_INSENSITIVE || textSortCaseAttr === TEXT_SORT_CASE_SENSITIVE
        ? textSortCaseAttr
        : undefined;
    const grid: GridSpec = {
      name: layoutName,
      pageSize: Math.min((layout.attr(LAYOUT_DATA_GRID_ATTR_PAGE_SIZE) as number | undefined) ?? 25, maxLimit),
      filterable: layout.attr(LAYOUT_DATA_GRID_ATTR_FILTERABLE) === true,
      ...(textSortCase !== undefined ? { textSortCase } : {}),
      columns,
    };
    if (defaultSort !== undefined) grid.defaultSort = defaultSort;
    if (typeof filterAttr === "object" && filterAttr !== null && !Array.isArray(filterAttr)) {
      const filter = filterAttr as Record<string, unknown>;
      const credential = credentialInFilter(filter, credentials);
      if (credential !== undefined) {
        throw new Error(
          `dataGrid layout "${grid.name}" on entity "${entity.name}" has @filter over credential ` +
            `field "${credential}" (it is marked @secret or declares view.password). A credential is never filterable: ` +
            "remove the clause from @filter.",
        );
      }
      grid.filter = remapPresetFilterToWire(filter, fieldsByName);
    }
    grids.push(grid);
  }

  if (grids.length === 0 && listGroup !== undefined) {
    grids.push({
      name: GROUP_NAME_LIST,
      pageSize: Math.min(25, maxLimit),
      filterable: false,
      columns: columnsFromGroup(entity, GROUP_NAME_LIST, credentials, tph, ctx),
    });
  }
  return grids;
}

function listIsFilterable(entity: MetaObject): boolean {
  const layout = entity.layouts().find((l) => l.subType === LAYOUT_SUBTYPE_DATA_GRID);
  return layout === undefined
    ? entity.fields().some(isFilterableField)
    : layout.attr(LAYOUT_DATA_GRID_ATTR_FILTERABLE) === true;
}

function withFilters(entity: MetaObject, columns: ColumnSpec[], ctx: RenderContext): ColumnSpec[] {
  const rules = new Map(filterAllowlistRules(entity, undefined, ctx));
  const fields = new Map(entity.fields().map((f) => [f.effectiveJsonName, f] as const));
  const seen = new Set<string>();
  return columns.map((col) => {
    const field = fields.get(col.accessorKey);
    const rule = rules.get(col.accessorKey);
    if (field === undefined || rule === undefined || !isFilterableField(field) || seen.has(field.name)) return col;
    seen.add(field.name);
    return { ...col, filter: columnFilterOf(field, rule, col.currency ?? currencyMetaForEntry(field, undefined) ?? undefined) };
  });
}

function listGroupNames(entity: MetaObject): string[] {
  const extra = entity.groups().map((g) => g.name)
    .filter((n) => n !== GROUP_NAME_LIST && n !== GROUP_NAME_CREATE && n !== GROUP_NAME_UPDATE);
  return [...new Set([GROUP_NAME_LIST, ...extra])];
}

/** What an Angular list of `entity` cannot offer although the model asks for it. */
export function angularListWarnings(entity: MetaObject, root: MetaRoot, hasInputForm: HasInputForm = () => false): string[] {
  if (!modelHasAnyGroup(root) || (entity.group(GROUP_NAME_LIST) === undefined && !entity.layouts().some((l) => l.subType === LAYOUT_SUBTYPE_DATA_GRID))) {
    return [];
  }
  return listSurfaceOf(entity, root, listGroupNames(entity), hasInputForm).warnings;
}

function columnDef(col: ColumnSpec): Props {
  const meta = props().set("view", str(col.viewKind));
  if (col.sortable !== undefined) meta.set("sortable", String(col.sortable));
  if (col.renderer !== undefined) meta.set("renderer", str(col.renderer));
  if (col.currency !== undefined) {
    meta.set("currency", str(col.currency.currency));
    meta.set("locale", str(col.currency.locale));
  }
  if (col.reference !== undefined) {
    meta.set(
      "reference",
      json({
        entity: col.reference.entity,
        path: col.reference.path,
        pkField: col.reference.pkField,
        choice: col.reference.choice.map((c) => ({
          key: c.key,
          field: c.field,
          view: c.view,
          ...(c.currency !== undefined ? { currency: c.currency } : {}),
        })),
        ...(col.reference.maxLimit !== undefined ? { maxLimit: col.reference.maxLimit } : {}),
      }),
    );
  }
  if (col.link !== undefined) meta.set("link", json(col.link));
  if (col.filter !== undefined) meta.set("filter", json(col.filter));
  return props()
    .set("id", str(col.id))
    .set("accessorKey", str(col.accessorKey))
    .set("header", str(col.header))
    .set("meta", meta);
}

function writeAngularListAction(w: TsWriter, action: ScreenActionEntry, entity: MetaObject, ctx: RenderContext): Props {
  const { form, ...rest } = action;
  const out = props();
  for (const [k, v] of Object.entries(rest)) out.set(k, typeof v === "string" ? str(v) : json(v));
  if (form !== undefined) {
    const name = ctx.valueObjectEmittedName(form);
    out.set("form", w.use(`${name}FormComponent`, crossEntitySpecifier(ctx.outputLayout, effectivePackage(entity), effectivePackage(form), `${name}.form.component`, ctx.extStyle)));
  }
  return out;
}

/** The Angular grid component for `entity`, as a file. */
export function renderGridFile(entity: MetaObject, ctx: RenderContext, opts: AngularGridRenderOpts = {}): string {
  const w = new TsWriter();
  writeGridFile(w, entity, ctx, opts);
  return w.toString();
}

/** Write `<Entity>GridComponent` (and `ListSpec` + `groupColumns` when the model uses view groups). */
export function writeGridFile(w: TsWriter, entity: MetaObject, ctx: RenderContext, opts: AngularGridRenderOpts = {}): void {
  assertNoProjectionWriteGroup(entity);
  const entityName = entity.name;
  const lcEntity = entityName.charAt(0).toLowerCase() + entityName.slice(1);
  const tph = tphGridInfo(entity, ctx.loadedRoot);
  const hasGroups = modelHasAnyGroup(ctx.loadedRoot);
  const grids = extractGrids(entity, ctx.loadedRoot, tph, hasGroups ? ctx : undefined);
  const primary = grids[0];
  if (!primary) throw new Error(`renderGridFile: no dataGrid layout or list group on ${entityName}`);

  const entityModule = entityModuleSpecifier(
    ctx.selfTarget,
    ctx.entityModuleTarget,
    effectivePackage(entity),
    entityName,
    ctx.extStyle,
  );
  w.header(
    `// ${GENERATED_HEADER}-angular — ${GENERATED_EDIT_NOTE}`,
    `// Source metadata: ${entityName} (${entity.fqn()})`,
  );

  const row = tph
    ? w.useType(`${entityName}Row`, entityModule)
    : w.useType(entityName, entityModule, `${entityName}Row`);

  if (!hasGroups) {
    writeLegacyGridComponent(w, entity, ctx, { entityName, row, primary });
    return;
  }

  writeGroupedListComponent(w, entity, ctx, {
    entityName,
    lcEntity,
    entityModule,
    row,
    tph,
    primary,
    hasInputForm: opts.hasInputForm ?? (() => false),
  });
}

function writeGroupedListComponent(
  w: TsWriter,
  entity: MetaObject,
  ctx: RenderContext,
  info: {
    entityName: string;
    lcEntity: string;
    entityModule: string;
    row: string;
    tph: TphGridInfo | undefined;
    primary: GridSpec;
    hasInputForm: HasInputForm;
  },
): void {
  const { entityName, lcEntity, entityModule, row, tph, primary, hasInputForm } = info;
  const filterType = w.useType(`${entityName}Filter`, entityModule);
  const colType = w.useType("EntityGridColumn", ANGULAR);
  const listSpecType = w.useType("ListSpec", ANGULAR);
  const listCtrl = w.use("EntityListController", ANGULAR);
  const filterable = listIsFilterable(entity);
  const credentials = gridCredentialNames(entity, ctx.loadedRoot);

  const groupSpecs = listGroupNames(entity).map((name) => {
    const rawCols = name === GROUP_NAME_LIST && entity.group(name) === undefined
      ? primary.columns
      : columnsFromGroup(entity, name, credentials, tph, ctx);
    return { name, columns: filterable ? withFilters(entity, rawCols, ctx) : rawCols };
  });

  w.blank();
  w.line(`export type ${entityName}ListGroupName = ${groupSpecs.map((g) => str(g.name)).join(" | ")};`);
  w.blank();
  w.block(`export interface ${entityName}ListColumnKeyMap {`, () => {
    for (const g of groupSpecs) {
      const keys = [...new Set(g.columns.map((c) => c.id))];
      w.line(`readonly ${JSON.stringify(g.name)}: ${keys.length === 0 ? "never" : keys.map(str).join(" | ")};`);
    }
  });
  w.line(
    `export type ${entityName}ListGroupColumnKey<G extends ${entityName}ListGroupName = "list"> = ${entityName}ListColumnKeyMap[G];`,
  );

  w.blank();
  const groupColsObj = props();
  for (const g of groupSpecs) groupColsObj.set(g.name, arr(g.columns.map(columnDef)));
  w.line(
    `export const ${lcEntity}GroupColumns: Record<${entityName}ListGroupName, ${colType}[]> = `,
    groupColsObj,
    ";",
  );

  if (primary.filter !== undefined) {
    w.blank();
    w.line(`export const ${lcEntity}PresetFilter: ${filterType} = `, json(primary.filter), ";");
  }

  const surface = listSurfaceOf(entity, ctx.loadedRoot, groupSpecs.map((g) => g.name), hasInputForm);
  const spec = props()
    .set("object", str(entityName))
    .set("path", str(restPath(entity)))
    .set("pageSize", String(primary.pageSize))
    .set("filterable", String(filterable && entity.fields().some((f) => isFilterableField(f) && isSearchField(f))));
  const maxLimit = apiPaginationOf(ctx.loadedRoot)?.maxLimit;
  if (maxLimit !== undefined) spec.set("maxLimit", String(maxLimit));
  const wordNames = {
    ...jsonNameColumnMap(entity),
    ...Object.fromEntries((tph?.subtypeFields ?? []).filter((f) => f.effectiveJsonName !== f.name).map((f) => [f.effectiveJsonName, f.name])),
  };
  if (Object.keys(wordNames).length > 0) spec.set("wordNames", json(wordNames));
  if (primary.filter !== undefined) spec.set("presetFilter", `${lcEntity}PresetFilter`);
  if (primary.defaultSort !== undefined) {
    spec.set("defaultSort", props()
      .set("field", str(primary.defaultSort.field))
      .set("order", str(primary.defaultSort.order)));
  }
  if (primary.textSortCase !== undefined) {
    spec.set("textSort", props()
      .set("case", str(primary.textSortCase))
      .set("fields", arr(sortableFields(entity, ctx.loadedRoot).filter(isTextSortField).map((f) => str(f.effectiveJsonName)))));
  }
  spec.set("keyFields", json(surface.keyFields));
  if (surface.guarded) spec.set("guarded", "true");
  if (surface.create !== undefined) spec.set("create", json(surface.create));
  if (surface.view !== undefined) spec.set("view", json(surface.view));
  if (surface.actions.length > 0) {
    spec.set("actions", arr(surface.actions.map((a) => writeAngularListAction(w, a, entity, ctx))));
  }
  if (Object.keys(surface.groupActions).length > 0) spec.set("groupActions", json(surface.groupActions));

  w.blank();
  w.line(`export const ${lcEntity}List: ${listSpecType} = `, spec, ";");

  const injectFn = w.use("inject", "@angular/core");
  const inputDec = w.use("Input", "@angular/core");
  const onInit = w.useType("OnInit", "@angular/core");
  const onChanges = w.useType("OnChanges", "@angular/core");
  const onDestroy = w.useType("OnDestroy", "@angular/core");
  const simpleChanges = w.useType("SimpleChanges", "@angular/core");
  const screensTok = w.use("ScreensToken", ANGULAR);
  const fetcherTok = w.use("EntityFetcherToken", ANGULAR);
  const listViewComp = w.use("EntityListViewComponent", ANGULAR);
  const pagingModeType = w.useType("GridPagingMode", ANGULAR);
  const exportFmtType = w.useType("GridExportFormat", ANGULAR);
  const stateAdapterType = w.useType("GridStateAdapter", ANGULAR);
  const drawType = w.useType("ScreenDraw", "@metaobjectsdev/runtime-web");
  const drawRendererType = w.useType("DrawRenderer", "@metaobjectsdev/runtime-web");

  w.blank();
  w.doc(`The ${entityName} list: rows, filters, sorting, paging, selection and declared actions.`);
  w.block(`@${w.use("Component", "@angular/core")}({`, () => {
    w.line(`selector: ${str(`${entityName.toLowerCase()}-grid`)},`);
    w.line("standalone: true,");
    w.line("imports: ", arr([w.use("CommonModule", "@angular/common"), listViewComp]), ",");
    w.line(
      `template: \`<mo-entity-list [controller]="controller" [gridConfig]="gridConfig" [draw]="draw" [cells]="$any(cells)" [screens]="screens"></mo-entity-list>\`,`,
    );
  }, "})");
  w.block(`export class ${entityName}GridComponent<G extends ${entityName}ListGroupName = "list"> implements ${onInit}, ${onChanges}, ${onDestroy} {`, () => {
    w.line(`readonly screens = ${injectFn}(${screensTok}, { optional: true }) ?? undefined;`);
    w.line(`private readonly fetcher = ${injectFn}(${fetcherTok}, { optional: true }) ?? undefined;`);
    w.line(`@${inputDec}() group: G = "list" as G;`);
    w.line(`@${inputDec}() filter?: ${filterType};`);
    w.line(`@${inputDec}() columns?: (columns: readonly ${colType}[]) => ${colType}[];`);
    w.line(`@${inputDec}() cells?: Partial<Record<${entityName}ListGroupColumnKey<G>, (row: ${row}, value: unknown) => unknown>>;`);
    w.line(`@${inputDec}() draw?: ${drawType}<string, ${drawRendererType}<any, unknown>>;`);
    w.line(`@${inputDec}() pageSize?: number;`);
    w.line(`@${inputDec}() paging?: ${pagingModeType};`);
    w.line(`@${inputDec}() exports?: readonly ${exportFmtType}[];`);
    w.line(`@${inputDec}() selectable?: boolean;`);
    w.line(`@${inputDec}() gridKey?: string;`);
    w.line(`@${inputDec}() gridState?: ${stateAdapterType} | false;`);
    w.line(`@${inputDec}() refresh?: string | number;`);
    w.line(`@${inputDec}() emptyState?: string;`);
    w.line(`@${inputDec}() onDone?: (action: string, result: unknown) => void;`);
    w.line(`@${inputDec}() onRowClick?: (row: ${row}) => void;`);
    w.blank();
    w.line(`readonly gridConfig: ${w.useType("GridConfig", ANGULAR)} = { name: ${str(primary.name)}, pageSize: ${primary.pageSize}, filterable: ${String(primary.filterable)} };`);
    w.line(`controller!: ${listCtrl}<${row}, ${filterType}>;`);
    w.blank();
    w.block("ngOnInit(): void {", () => {
      w.line(`const groupName = this.group;`);
      w.block(`this.controller = new ${listCtrl}<${row}, ${filterType}>({`, () => {
        w.line(`spec: ${lcEntity}List,`);
        w.line("group: groupName,");
        w.line(`baseColumns: ${lcEntity}GroupColumns[groupName],`);
        w.line("screens: this.screens,");
        w.line("fetcher: this.fetcher,");
        w.line("filter: this.filter,");
        w.line("columns: this.columns,");
        w.line(`cells: this.cells as Partial<Record<string, (row: ${row}, value: unknown) => unknown>> | undefined,`);
        w.line("draw: this.draw,");
        w.line("pageSize: this.pageSize,");
        w.line("paging: this.paging,");
        w.line("exports: this.exports,");
        w.line("selectable: this.selectable,");
        w.line("gridKey: this.gridKey,");
        w.line("gridState: this.gridState,");
        w.line("refresh: this.refresh,");
        w.line("emptyState: this.emptyState,");
        w.line("onDone: this.onDone,");
        w.line("onRowClick: this.onRowClick,");
      }, "});");
      w.line("void this.controller.load();");
    });
    w.blank();
    w.block(`ngOnChanges(changes: ${simpleChanges}): void {`, () => {
      w.line("if (!this.controller) return;");
      w.line('if (changes["group"]) { const g = this.group; this.controller.setGroup(g, ' + `${lcEntity}GroupColumns[g]` + "); }");
      w.line('if (changes["filter"]) this.controller.setFilter(this.filter);');
      w.line('if (changes["refresh"]) this.controller.setRefresh(this.refresh);');
    });
    w.blank();
    w.block("ngOnDestroy(): void {", () => {
      w.line("this.controller?.destroy();");
    });
  });
}

function writeLegacyGridComponent(
  w: TsWriter,
  entity: MetaObject,
  ctx: RenderContext,
  info: { entityName: string; row: string; primary: GridSpec },
): void {
  const { entityName, row, primary } = info;
  const gridConfig = props()
    .set("name", str(primary.name))
    .set("pageSize", String(primary.pageSize))
    .set("filterable", String(primary.filterable));
  if (primary.defaultSort) {
    gridConfig.set("defaultSort", props()
      .set("field", str(primary.defaultSort.field))
      .set("order", str(primary.defaultSort.order)));
  }

  const serviceSpec = siblingSpecifier(ctx.selfTarget, effectivePackage(entity), `${entityName}.service`, ctx.extStyle);
  const serviceCls = w.use(`${entityName}Service`, serviceSpec);
  const injectFn = w.use("inject", "@angular/core");
  const signal = w.use("signal", "@angular/core");
  const onInit = w.useType("OnInit", "@angular/core");
  const pageChangeType = w.useType("EntityGridPageChange", ANGULAR);
  const textSortFields = primary.textSortCase !== undefined
    ? new Set(sortableFields(entity, ctx.loadedRoot).filter(isTextSortField).map((f) => f.effectiveJsonName))
    : undefined;
  const defaultSortParam = primary.defaultSort
    ? `${primary.defaultSort.field}:${primary.defaultSort.order}${textSortFields?.has(primary.defaultSort.field) ? `:${primary.textSortCase}` : ""}`
    : undefined;

  w.blank();
  w.doc(
    `Generated Angular grid component for ${entityName}. Wraps <mo-entity-grid>`,
    "with column defs derived from layout.dataGrid metadata and requests pages",
    `from ${entityName}Service with withCount=1 by default.`,
  );
  w.block(`@${w.use("Component", "@angular/core")}({`, () => {
    w.line(`selector: ${str(`${entityName.toLowerCase()}-grid`)},`);
    w.line("standalone: true,");
    w.line("imports: ", arr([w.use("CommonModule", "@angular/common"), w.use("EntityGridComponent", ANGULAR)]), ",");
    w.block("template: `", () => {
      w.block("<mo-entity-grid", () => {
        w.line('[columns]="columns"');
        w.line('[data]="data()"');
        w.line('[grid]="gridConfig"');
        w.line('[rowCount]="rowCount()"');
        w.line('[pageIndex]="pageIndex()"');
        w.line('[pageSize]="gridConfig.pageSize"');
        w.line('[isLoading]="isLoading()"');
        w.line('(pageChange)="onPageChange($event)"');
      }, "></mo-entity-grid>");
    }, "`,");
  }, "})");
  w.block(`export class ${entityName}GridComponent implements ${onInit} {`, () => {
    w.line(`private readonly service = ${injectFn}(${serviceCls});`);
    w.blank();
    w.line(`readonly data = ${signal}<${row}[]>([]);`);
    w.line(`readonly rowCount = ${signal}<number>(0);`);
    w.line(`readonly pageIndex = ${signal}<number>(0);`);
    w.line(`readonly isLoading = ${signal}<boolean>(false);`);
    w.line(`readonly error = ${signal}<unknown>(null);`);
    w.blank();
    w.line(`readonly columns: ${w.useType("EntityGridColumn", ANGULAR)}[] = `, arr(primary.columns.map(columnDef)), ";");
    w.blank();
    w.line(`readonly gridConfig: ${w.useType("GridConfig", ANGULAR)} = `, gridConfig, ";");
    w.blank();
    w.block("ngOnInit(): void {", () => {
      w.line("void this.loadPage(0);");
    });
    w.blank();
    w.block(`onPageChange(event: ${pageChangeType}): void {`, () => {
      w.line("void this.loadPage(event.pageIndex);");
    });
    w.blank();
    w.block("async loadPage(index: number): Promise<void> {", () => {
      w.line("this.isLoading.set(true);");
      w.line("this.error.set(null);");
      w.open("try {");
      const opts = defaultSortParam !== undefined
        ? `{ limit: this.gridConfig.pageSize, offset: index * this.gridConfig.pageSize, sort: ${str(defaultSortParam)} }`
        : "{ limit: this.gridConfig.pageSize, offset: index * this.gridConfig.pageSize }";
      w.line(`const page = await this.service.listPage(${opts});`);
      w.line("this.data.set(page.rows);");
      w.line("this.rowCount.set(page.total);");
      w.line("this.pageIndex.set(index);");
      w.reopen("} catch (err: unknown) {");
      w.line("this.error.set(err);");
      w.reopen("} finally {");
      w.line("this.isLoading.set(false);");
      w.close("}");
    });
  });
}
