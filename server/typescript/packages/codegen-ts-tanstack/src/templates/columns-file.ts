import { CodegenError } from "@metaobjectsdev/codegen-ts";
import { arr, json, props, str, TsWriter, type HasInputForm, type Props } from "@metaobjectsdev/codegen-ts/engine";
import type { MetaObject, MetaField, MetaRoot, TextSortCaseValue } from "@metaobjectsdev/metadata";
import {
  GROUP_NAME_CREATE,
  GROUP_NAME_LIST,
  GROUP_NAME_UPDATE,
  LAYOUT_SUBTYPE_DATA_GRID,
  LAYOUT_DATA_GRID_ATTR_PAGE_SIZE,
  LAYOUT_DATA_GRID_ATTR_FILTERABLE,
  LAYOUT_DATA_GRID_ATTR_FILTER,
  LAYOUT_DATA_GRID_ATTR_COLUMNS,
  LAYOUT_DATA_GRID_ATTR_TEXT_SORT_CASE,
  TEXT_SORT_CASE_INSENSITIVE,
  TEXT_SORT_CASE_SENSITIVE,
  OBJECT_ATTR_DISCRIMINATOR,
  VIEW_SUBTYPE_HIDDEN,
  FILTER_COMPOSE_AND,
  FILTER_COMPOSE_OR,
  apiPaginationOf,
  DEFAULT_MAX_PAGE_LIMIT,
  groupViews,
} from "@metaobjectsdev/metadata";
import type { RenderContext } from "@metaobjectsdev/codegen-ts/engine";
import {
  GENERATED_HEADER,
  GENERATED_EDIT_NOTE,
  entityModuleSpecifier,
  viewForContext,
  VIEW_CONTEXT_GRID,
  effectivePackage,
  flatSurfaceFields,
  tphHierarchy,
  relativeModuleSpecifier,
  assertNoProjectionWriteGroup,
  restPath,
  jsonNameColumnMap,
} from "@metaobjectsdev/codegen-ts/engine";
import {
  currencyMetaForEntry,
  labelForEntry,
  viewKindForEntry,
} from "@metaobjectsdev/codegen-ts/templates/field-meta";
import {
  modelHasAnyGroup,
  referenceFieldLabel,
  referenceTargetForField,
  type ReferenceTargetMeta,
} from "@metaobjectsdev/codegen-ts/templates/record-groups";
import {
  credentialFieldNames,
  isFilterableField,
  isSortableField,
  isTextSortField,
  resolveGridDefaultSort,
  sortableFields,
  type GridDefaultSort,
} from "@metaobjectsdev/codegen-ts/templates/filter-shared";
import { filterAllowlistRules, isSearchField } from "@metaobjectsdev/codegen-ts/templates/filter-allowlist";
import {
  columnFilterOf,
  columnLinkOf,
  listSurfaceOf,
  setListSurface,
  type ColumnFilter,
  type ColumnLink,
} from "@metaobjectsdev/codegen-ts/templates/list-surface";
import {
  isTphDiscriminatorBase,
  collectTphSubtypeFields,
} from "@metaobjectsdev/codegen-ts/templates/tph-discriminator";

/** FR-017 TPH grid context, threaded into extractGrids when the entity is a
 *  discriminator base: the discriminator field name (badged in the polymorphic
 *  grid) and the subtype-only fields folded in as extra columns. */
interface TphGridInfo {
  discField: string;
  subtypeFields: MetaField[];
}

interface ColumnSpec {
  id:          string;
  accessorKey: string;
  header:      string;     // humanized label
  viewKind:    string;     // field's view subtype, falls back to "text"
  sortable?:   boolean;
  renderer?:   string;
  currency?:   { currency: string; locale: string } | undefined;
  reference?:  ReferenceTargetMeta | undefined;
  link?:       ColumnLink | undefined;
  filter?:     ColumnFilter | undefined;
}

interface GridSpec {
  name:               string;
  pageSize:           number;
  // One RESOLVED value, never a field and an order that can disagree: emitting
  // `defaultSort` only when BOTH attrs were declared is what silently dropped the
  // initial sort of every grid that named a field and let the field's
  // @sortableDefaultOrder supply the direction.
  defaultSort?:       GridDefaultSort;
  filterable:         boolean;
  textSortCase?:      TextSortCaseValue;
  filter?:            Record<string, unknown>;   // desugared, load-time-validated @filter object
  columns:            ColumnSpec[];
  /** True when columns were resolved from a written `group.views` (e.g. `list`). */
  fromGroup?:         boolean;
}

function humanize(s: string): string {
  return s
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/^./, (c) => c.toUpperCase());
}

function fieldViewKind(field: MetaField, owner: MetaObject): string {
  // #356: the view declared for the GRID, never whichever view came first — a
  // field declaring a form control and a grid cell must render both.
  // ADR-0039: resolving — a field's view may be inherited via extends.
  const view = viewForContext(field, VIEW_CONTEXT_GRID, owner);
  return view?.subType ?? "text";
}

function fieldLabel(field: MetaField, owner: MetaObject): string {
  // #353 — this read `@label`, which NO provider registers, so the override branch was
  // unreachable: authoring it fails the strict load `meta verify` runs (ERR_UNKNOWN_ATTR)
  // and every header fell back to humanize(). `title` is already a registered common attr
  // on every node and already means "a noun phrase", so nothing was registered for this
  // — ADR-0037 step 0: the vocabulary existed, only the read was wrong.
  // View first, then the field itself: a view-level title is the more specific override
  // (this rendering of the field); a field-level one names the field wherever it appears.
  // ADR-0039: resolving — a field's view (and its @title) may be inherited via extends.
  // #356: the GRID's own view — a form control's @title must not retitle a column.
  const viewTitle = viewForContext(field, VIEW_CONTEXT_GRID, owner)?.attr("title");
  if (typeof viewTitle === "string" && viewTitle.length > 0) return viewTitle;
  const fieldTitle = field.attr("title");
  if (typeof fieldTitle === "string" && fieldTitle.length > 0) return fieldTitle;
  return humanize(field.name);
}

/**
 * Every column name a credential occupies anywhere in `entity`'s single table: a TPH base's
 * polymorphic grid folds in subtype-only columns, so the marks of every subtype count, not only
 * the base's own (`credentialFieldNames` answers for one object's own columns).
 */
function gridCredentialNames(entity: MetaObject, root: MetaRoot): ReadonlySet<string> {
  return new Set(tphHierarchy(entity, root).flatMap((o) => [...credentialFieldNames(o, root)]));
}

/**
 * The first credential a grid's `@filter` preset names, at any depth of its `and` / `or`
 * composition, or undefined when it names none.
 */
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
    if (field === undefined) continue;
    if (credentials.has(field.name)) continue;
    const viewKind = viewKindForEntry(field, entry.view);
    if (viewKind === VIEW_SUBTYPE_HIDDEN) continue;
    coveredFields.add(field.name);
    const currency = currencyMetaForEntry(field, entry.view) ?? undefined;
    const refMeta = ctx !== undefined ? referenceTargetForField(entity, field, ctx) : undefined;
    const header = refMeta !== undefined
      ? referenceFieldLabel(field, entry.view, refMeta)
      : labelForEntry(field, entry.view);
    const spec: ColumnSpec = {
      id:          wireColumnId(entry.text, field),
      accessorKey: field.effectiveJsonName,
      header,
      viewKind,
      sortable:    isSortableField(field),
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
        id:          f.effectiveJsonName,
        accessorKey: f.effectiveJsonName,
        header:      fieldLabel(f, entity),
        viewKind,
        sortable:    isSortableField(f),
      };
      if (f.name === tph.discField) spec.renderer = "badge";
      columns.push(spec);
    }
  }
  return columns;
}

/**
 * Extract grid specs from an entity's dataGrid layouts (and/or written `list` group),
 * resolving column metadata against the entity's field list.
 *
 * A written `list` group (or a group matching the grid's name) wins over
 * `layout.dataGrid @columns`; without either, columns fall back to all entity fields.
 * An entity with a written `list` group and no `layout.dataGrid` gets a `list` grid.
 */
function extractGrids(entity: MetaObject, root: MetaRoot, tph?: TphGridInfo, ctx?: RenderContext): GridSpec[] {
  // fields() and layouts() are both effective (own + inherited via extends:/super:).
  // For a TPH base, also index the subtype-only fields so they can be folded
  // into the polymorphic grid's column set.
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
    let fromGroup = false;
    if (matchingGroup !== undefined) {
      columns = columnsFromGroup(entity, matchingGroup.name, credentials, tph, ctx);
      fromGroup = true;
    } else {
      // @columns is a stringArray attr on the layout (set by E-T4 migration).
      // Fall back to all entity fields if not present.
      // ADR-0039: resolving — a dataGrid layout may inherit its @* attrs via extends.
      const columnsAttr = layout.attr(LAYOUT_DATA_GRID_ATTR_COLUMNS);
      const columnNames: string[] = Array.isArray(columnsAttr)
        ? (columnsAttr as unknown[]).filter((x): x is string => typeof x === "string")
        : [...fieldsByName.keys()];

      // FR-017: a polymorphic (TPH base) grid folds in every subtype-only column
      // so mixed rows can render their subtype fields (the runtime grid renders a
      // null cell as an em-dash for rows of other subtypes). Appended after the
      // declared columns, deduped.
      if (tph) {
        for (const f of tph.subtypeFields) {
          if (!columnNames.includes(f.name)) columnNames.push(f.name);
        }
      }

      columns = columnNames.flatMap((name) => {
        const field = fieldsByName.get(name);
        if (!field) return [];     // columns ref that doesn't exist on entity; defensive skip
        // A credential (a `view.password` on any declaration of the column) is never a column,
        // even when @columns names it: the generated API never returns its value, and a header
        // would offer a sort and a filter the server's allowlists refuse. Same rule as the
        // generated forms, which skip it.
        if (credentials.has(name)) return [];
        const viewKind = fieldViewKind(field, entity);
        // #355 — `view.hidden` is registered as "Not rendered; carried but not shown", and
        // the generated FORM has always honoured that (an <input type="hidden">). The grid
        // did not: no renderer is keyed `hidden`, so EntityGrid's `if (!renderer) return col`
        // fell through to TanStack's default cell and PRINTED the value — the opposite of
        // what the subtype says. Emitting a blank cell would not fix it either: the column
        // would still hold a header and a sort target, so the value would be hidden while
        // the column was not. The column is dropped instead, which is what "not rendered"
        // means. This applies even when @columns names the field: a declaration that the
        // field is a column and a declaration that it is not rendered contradict each other,
        // and the one about RENDERING is the specific answer to the question a grid asks.
        if (viewKind === VIEW_SUBTYPE_HIDDEN) return [];
        const spec: ColumnSpec = {
          id:          field.effectiveJsonName,
          accessorKey: field.effectiveJsonName,
          header:      fieldLabel(field, entity),
          viewKind,
          // #352 — ALWAYS emitted, never left absent. EntityGrid gates on
          // `meta?.sortable !== false`, so an omitted flag reads as "offer it" and the
          // header renders clickable for a field the server's SortAllowlist rejects
          // (400 `sort.unknown_field`). isSortableField is the SAME predicate that builds
          // that allowlist — imported (#354), never reimplemented, so the two cannot drift.
          sortable: isSortableField(field),
        };
        // FR-017: the discriminator column renders as a subtype badge.
        if (tph && name === tph.discField) spec.renderer = "badge";
        return [spec];
      });
    }

    // ADR-0039: resolving — dataGrid layout attrs may be inherited via extends.
    // A @defaultSortField naming a credential resolves to no initial sort.
    const defaultSort = resolveGridDefaultSort(entity, layout, root);

    const filterAttr = layout.attr(LAYOUT_DATA_GRID_ATTR_FILTER);
    const textSortCaseAttr = layout.attr(LAYOUT_DATA_GRID_ATTR_TEXT_SORT_CASE);
    const textSortCase: TextSortCaseValue | undefined =
      textSortCaseAttr === TEXT_SORT_CASE_INSENSITIVE || textSortCaseAttr === TEXT_SORT_CASE_SENSITIVE
        ? textSortCaseAttr
        : undefined;
    const grid: GridSpec = {
      name:       layoutName,
      pageSize:   Math.min((layout.attr(LAYOUT_DATA_GRID_ATTR_PAGE_SIZE) as number | undefined) ?? 25, maxLimit),
      filterable: layout.attr(LAYOUT_DATA_GRID_ATTR_FILTERABLE) === true,
      ...(textSortCase !== undefined ? { textSortCase } : {}),
      columns,
      ...(fromGroup ? { fromGroup: true } : {}),
    };
    if (defaultSort !== undefined) grid.defaultSort = defaultSort;
    if (typeof filterAttr === "object" && filterAttr !== null && !Array.isArray(filterAttr)) {
      const filter = filterAttr as Record<string, unknown>;
      // A preset filter over a credential is refused, not rewritten. The server's filter
      // allowlist never holds a credential, so the grid's every request would answer 400; and
      // dropping the clause would silently change which rows the grid shows.
      const credential = credentialInFilter(filter, credentials);
      if (credential !== undefined) {
        throw new CodegenError(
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
      name:       GROUP_NAME_LIST,
      pageSize:   Math.min(25, maxLimit),
      filterable: false,
      columns:    columnsFromGroup(entity, GROUP_NAME_LIST, credentials, tph, ctx),
      fromGroup:  true,
    });
  }
  return grids;
}

/** The polymorphic-grid context of a TPH discriminator base, else undefined. */
function tphGridInfo(entity: MetaObject, root: MetaRoot): TphGridInfo | undefined {
  if (!isTphDiscriminatorBase(entity, root)) return undefined;
  return {
    // ADR-0039: own — @discriminator is read own to identify the TPH base level
    // (this entity is the base, guarded by isTphDiscriminatorBase above).
    discField: (entity.ownAttr(OBJECT_ATTR_DISCRIMINATOR) as string) ?? "",
    subtypeFields: collectTphSubtypeFields(entity, root),
  };
}

/** The view subtypes the grids of `entity` render, one per column. */
export function gridViewSubTypes(entity: MetaObject, root: MetaRoot): string[] {
  return extractGrids(entity, root, tphGridInfo(entity, root))
    .flatMap((grid) => grid.columns.map((col) => col.viewKind));
}

/** One column definition: `{ id, accessorKey, header, meta: { view, ... } }`. */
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

/** Options of the columns template. */
export interface ColumnsFileRenderOpts {
  /**
   * The application's component map module (UI catalog v0), which exports `components`.
   * Set, each grid also gets a `<Entity><Grid>DataGrid` component rendering the map's
   * `DataGrid`. A relative specifier is relative to the output root, like `dbImport`.
   */
  componentMap?: string | undefined;
  /**
   * The application's shared screens module (`defineScreens({ draw, ... })`, exporting
   * `screens`). When a module specifier is given, each grid gets a `<Entity><Grid>DataGrid`
   * component that forwards `screens.draw`.
   */
  screens?: string | undefined;
  /** Whether this run writes the form of a command's input beside the list; default no. */
  hasInputForm?: HasInputForm | undefined;
}

/** The grid columns module for `entity`, as a file. */
export function renderColumnsFile(entity: MetaObject, ctx: RenderContext, opts: ColumnsFileRenderOpts = {}): string {
  const w = new TsWriter();
  writeColumnsFile(w, entity, ctx, opts);
  return w.toString();
}

/** Write the grid columns module for `entity` (one grid const, column list and filter preset per dataGrid). */
export function writeColumnsFile(w: TsWriter, entity: MetaObject, ctx: RenderContext, opts: ColumnsFileRenderOpts = {}): void {
  assertNoProjectionWriteGroup(entity);
  const entityName = entity.name;
  const lcEntity   = entityName.charAt(0).toLowerCase() + entityName.slice(1);
  // FR-017: a TPH discriminator base emits a polymorphic grid typed against the
  // raw single-table row (<Base>Row — all columns, subtype-only nullable),
  // NOT the discriminated union (whose members lack the other subtypes' fields).
  const tph = tphGridInfo(entity, ctx.loadedRoot);
  const hasGroups = modelHasAnyGroup(ctx.loadedRoot);
  const grids      = extractGrids(entity, ctx.loadedRoot, tph, hasGroups ? ctx : undefined);

  w.header(
    `// ${GENERATED_HEADER}-tanstack — ${GENERATED_EDIT_NOTE}`,
    `// Source metadata: ${entityName} (${entity.fqn()})`,
  );

  // Import the entity's own file. Same target → relative "./Entity"; cross
  // target → importBase-qualified package path.
  const entityModule = entityModuleSpecifier(
    ctx.selfTarget,
    ctx.entityModuleTarget,
    effectivePackage(entity),
    entityName,
    ctx.extStyle,
  );
  // TPH base: <Base>Row is a distinct export (the all-columns row); import it
  // directly. Non-TPH: the entity type IS the row, imported under the Row alias.
  // <Entity>Filter is imported only by a grid that emits a filter const.
  const row = tph
    ? w.useType(`${entityName}Row`, entityModule)
    : w.useType(entityName, entityModule, `${entityName}Row`);
  const columnDefType = w.useType("ColumnDef", "@tanstack/react-table");
  const ui = opts.componentMap === undefined
    ? undefined
    : w.use("components", relativeModuleSpecifier(ctx.outputLayout, effectivePackage(entity), opts.componentMap, ctx.extStyle), "ui");
  const appScreens = opts.screens !== undefined
    ? w.use("screens", relativeModuleSpecifier(ctx.outputLayout, effectivePackage(entity), opts.screens, ctx.extStyle), "appScreens")
    : undefined;

  for (const grid of grids) {
    const gridConst = props()
      .set("name", str(grid.name))
      .set("pageSize", String(grid.pageSize));
    if (grid.defaultSort) {
      gridConst.set("defaultSort", props()
        .set("field", str(grid.defaultSort.field))
        .set("order", `${str(grid.defaultSort.order)} as const`));
    }
    gridConst.set("filterable", String(grid.filterable));
    if (grid.textSortCase !== undefined) {
      gridConst.set("textSortCase", `${str(grid.textSortCase)} as const`);
    }
    w.blank();
    w.line(`export const ${lcEntity}${capitalize(grid.name)}Grid = `, gridConst, ";");
    w.blank();
    w.line(`export const ${lcEntity}${capitalize(grid.name)}Columns: ${columnDefType}<${row}>[] = `, arr(grid.columns.map(columnDef)), ";");
    const colKeyType = grid.fromGroup === true ? `${entityName}${capitalize(grid.name)}ColumnKey` : undefined;
    if (colKeyType !== undefined) {
      const keys = [...new Set(grid.columns.map((c) => c.id))];
      w.blank();
      w.line(`export type ${colKeyType} = ${keys.length === 0 ? "never" : keys.map(str).join(" | ")};`);
    }
    // Emit per-grid filter const when @filter is set. The value is already a
    // desugared, load-time-validated object — emit it verbatim.
    if (grid.filter !== undefined) {
      const filterType = w.useType(`${entityName}Filter`, entityModule);
      w.blank();
      w.line(`export const ${lcEntity}${capitalize(grid.name)}Filter: ${filterType} = `, json(grid.filter), ";");
    }
    if (ui !== undefined || appScreens !== undefined) {
      writeDataGridComponent(w, entityName, lcEntity, grid.name, row, columnDefType, ui, appScreens, colKeyType);
    }
  }

  // ADR-0075 (§7.2, build 11): when the model uses view groups, also emit the self-fetching
  // `<Entity>List` part with typed `filter`, `group`, and `cells` hooks, plus its pure
  // data hook `use<Entity>List`. Models without groups emit nothing new (byte-identical).
  if (hasGroups && grids.length > 0) {
    writeEntityListPart(w, entity, ctx, {
      entityName,
      lcEntity,
      entityModule,
      row,
      columnDefType,
      ui,
      appScreens,
      tph,
      primaryGrid: grids[0]!,
      filterable: listIsFilterable(entity),
      hasInputForm: opts.hasInputForm ?? (() => false),
    });
  }
}

/**
 * Whether the generated list filters: what its `layout.dataGrid @filterable` says, and without a
 * layout, whether any field is filterable.
 */
function listIsFilterable(entity: MetaObject): boolean {
  const layout = entity.layouts().find((l) => l.subType === LAYOUT_SUBTYPE_DATA_GRID);
  return layout === undefined
    ? entity.fields().some(isFilterableField)
    : layout.attr(LAYOUT_DATA_GRID_ATTR_FILTERABLE) === true;
}

/** `columns`, each with the filter the server answers for its field; a field drawn twice filters once. */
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

/** What a list of `entity` cannot offer although the model asks for it, for the generator to say. */
export function listWarnings(entity: MetaObject, root: MetaRoot, hasInputForm: HasInputForm = () => false): string[] {
  if (!modelHasAnyGroup(root) || (entity.group(GROUP_NAME_LIST) === undefined && !entity.layouts().some((l) => l.subType === LAYOUT_SUBTYPE_DATA_GRID))) return [];
  return listSurfaceOf(entity, root, listGroupNames(entity), hasInputForm).warnings;
}

function listGroupNames(entity: MetaObject): string[] {
  const extra = entity.groups().map((g) => g.name)
    .filter((n) => n !== GROUP_NAME_LIST && n !== GROUP_NAME_CREATE && n !== GROUP_NAME_UPDATE);
  return [...new Set([GROUP_NAME_LIST, ...extra])];
}

/** Collect every group name on `entity` that can be drawn as a list (always `"list"` + extra non-form groups). */
function listableGroupSpecs(
  entity: MetaObject,
  ctx: RenderContext,
  tph: TphGridInfo | undefined,
  primaryGrid: GridSpec,
): Array<{ name: string; columns: ColumnSpec[] }> {
  const credentials = gridCredentialNames(entity, ctx.loadedRoot);
  const out: Array<{ name: string; columns: ColumnSpec[] }> = [];
  for (const name of listGroupNames(entity)) {
    out.push({
      name,
      columns: name === GROUP_NAME_LIST && entity.group(name) === undefined
        ? primaryGrid.columns
        : columnsFromGroup(entity, name, credentials, tph, ctx),
    });
  }
  return out;
}

function writeEntityListPart(
  w: TsWriter,
  entity: MetaObject,
  ctx: RenderContext,
  info: {
    entityName: string;
    lcEntity: string;
    entityModule: string;
    row: string;
    columnDefType: string;
    ui: string | undefined;
    appScreens: string | undefined;
    tph: TphGridInfo | undefined;
    primaryGrid: GridSpec;
    filterable: boolean;
    hasInputForm: HasInputForm;
  },
): void {
  const { entityName, lcEntity, entityModule, row, columnDefType, ui, appScreens, tph, primaryGrid, filterable, hasInputForm } = info;
  const filterType = w.useType(`${entityName}Filter`, entityModule);
  const reactNode = w.useType("ReactNode", "react");
  const reactElement = w.useType("ReactElement", "react");
  const useEntityListData = w.use("useEntityListData", "@metaobjectsdev/tanstack");
  const listDataResultType = w.useType("UseEntityListDataResult", "@metaobjectsdev/tanstack");
  const useOptionalScreens = w.use("useOptionalScreens", "@metaobjectsdev/tanstack");
  const cellRendererType = w.useType("UiCellRenderer", "@metaobjectsdev/runtime-web");
  const listView = w.use("EntityListView", "@metaobjectsdev/tanstack");
  const listHooksType = w.useType("EntityListHooks", "@metaobjectsdev/tanstack");
  const listSpecType = w.useType("ListSpec", "@metaobjectsdev/tanstack");

  const groupSpecs = listableGroupSpecs(entity, ctx, tph, primaryGrid)
    .map((g) => (filterable ? { ...g, columns: withFilters(entity, g.columns, ctx) } : g));
  const entityPath = restPath(entity);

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
  for (const g of groupSpecs) {
    groupColsObj.set(g.name, arr(g.columns.map(columnDef)));
  }
  w.line(
    `export const ${lcEntity}GroupColumns: Record<${entityName}ListGroupName, ${columnDefType}<${row}>[]> = `,
    groupColsObj,
    ";",
  );

  // What the model declares about this object's lists; `<Entity>List` and `use<Entity>List` read it.
  const spec = props()
    .set("object", str(entityName))
    .set("path", str(entityPath))
    .set("pageSize", String(primaryGrid.pageSize))
    // The search box asks for text in the filterable text fields, so without one there is none.
    .set("filterable", String(filterable && entity.fields().some((f) => isFilterableField(f) && isSearchField(f))));
  const maxLimit = apiPaginationOf(ctx.loadedRoot)?.maxLimit;
  if (maxLimit !== undefined) spec.set("maxLimit", String(maxLimit));
  const wordNames = {
    ...jsonNameColumnMap(entity),
    ...Object.fromEntries((tph?.subtypeFields ?? []).filter((f) => f.effectiveJsonName !== f.name).map((f) => [f.effectiveJsonName, f.name])),
  };
  if (Object.keys(wordNames).length > 0) spec.set("wordNames", json(wordNames));
  if (primaryGrid.filter !== undefined) spec.set("presetFilter", `${lcEntity}${capitalize(primaryGrid.name)}Filter`);
  if (primaryGrid.defaultSort !== undefined) {
    spec.set("defaultSort", props()
      .set("field", str(primaryGrid.defaultSort.field))
      .set("order", str(primaryGrid.defaultSort.order)));
  }
  if (primaryGrid.textSortCase !== undefined) {
    spec.set("textSort", props()
      .set("case", str(primaryGrid.textSortCase))
      .set("fields", arr(sortableFields(entity, ctx.loadedRoot).filter(isTextSortField).map((f) => str(f.effectiveJsonName)))));
  }
  setListSurface(w, spec, listSurfaceOf(entity, ctx.loadedRoot, groupSpecs.map((g) => g.name), hasInputForm), entity, ctx);
  w.blank();
  w.line(`export const ${lcEntity}List: ${listSpecType} = `, spec, ";");

  // Pure data hook (draws nothing).
  w.blank();
  w.doc(`The rows of a ${entityName} list and its state, for cards or a layout of your own. Draws nothing.`);
  const dataOptionsType = w.useType("UseEntityListDataOptions", "@metaobjectsdev/tanstack");
  w.block(
    `export function use${entityName}List(opts?: Omit<${dataOptionsType}<${filterType}>, "path" | "presetFilter" | "defaultSort" | "textSort" | "screens">): ${listDataResultType}<${row}> {`,
    () => {
      w.line(`const screens = ${useOptionalScreens}();`);
      w.block(`return ${useEntityListData}<${row}, ${filterType}>({`, () => {
        w.line(`...${lcEntity}List,`);
        w.line("...opts,");
        w.line(`pageSize: opts?.pageSize ?? ${lcEntity}List.pageSize,`);
        w.line(`screens: ${appScreens !== undefined ? `screens ?? ${appScreens}` : "screens"},`);
      }, "});");
    },
  );

  // Generated list part `<Entity>List`: the runtime's list view over this object's spec.
  w.blank();
  w.block(
    `export interface ${entityName}ListProps<G extends ${entityName}ListGroupName = "list"> extends ${listHooksType}<${row}, ${filterType}> {`,
    () => {
      w.line("group?: G | undefined;");
      w.line(`cells?: Partial<Record<${entityName}ListGroupColumnKey<G>, ${cellRendererType}<${row}, ${reactNode}>>> | undefined;`);
    },
  );

  w.blank();
  w.doc(`The ${entityName} list: rows, filters, paging, selection and the actions the model declares, each with a hook.`);
  w.block(
    `export function ${entityName}List<G extends ${entityName}ListGroupName = "list">({ group, cells, ...hooks }: ${entityName}ListProps<G>): ${reactElement} {`,
    () => {
      w.line(`const groupName: ${entityName}ListGroupName = group ?? "list";`);
      w.block("return (", () => {
        w.block(`<${listView}<${row}, ${filterType}>`, () => {
          w.line("{...hooks}");
          w.line(`spec={${lcEntity}List}`);
          w.line("group={groupName}");
          w.line(`baseColumns={${lcEntity}GroupColumns[groupName]}`);
          w.line(`cells={cells as Partial<Record<string, ${cellRendererType}<${row}, ${reactNode}>>> | undefined}`);
          if (appScreens !== undefined) w.line(`screens={${appScreens}}`);
          if (ui !== undefined) w.line(`components={${ui}}`);
        }, "/>");
      }, ");");
    },
  );
}

/**
 * The grid through the app's component map (or `defaultDataGrid` when `screens` is
 * configured without a map): the catalog `DataGrid` with this grid's columns and config
 * applied, taking the rest (the generated grid hook's result, a row click) as props.
 * `const grid = useXDefaultGrid(); <XDefaultDataGrid {...grid} />`.
 */
function writeDataGridComponent(
  w: TsWriter,
  entityName: string,
  lcEntity: string,
  gridName: string,
  row: string,
  columnDefType: string,
  ui: string | undefined,
  appScreens: string | undefined,
  colKeyType?: string | undefined,
): void {
  const cap = capitalize(gridName);
  const propsType = w.useType("UiDataGridProps", "@metaobjectsdev/runtime-web");
  const reactNode = w.useType("ReactNode", "react");
  const reactElement = w.useType("ReactElement", "react");
  const gridTag = ui !== undefined
    ? `${ui}.DataGrid`
    : w.use("defaultDataGrid", "@metaobjectsdev/tanstack", "DefaultDataGrid");
  const drawType = appScreens === undefined
    ? undefined
    : `${w.useType("ScreenDraw", "@metaobjectsdev/runtime-web")}<string, ${w.useType("DrawRenderer", "@metaobjectsdev/runtime-web")}<any, ${reactNode}>> | undefined`;
  const useOptionalScreens = appScreens === undefined
    ? undefined
    : w.use("useOptionalScreens", "@metaobjectsdev/tanstack");
  const cellRendererType = colKeyType !== undefined
    ? w.useType("UiCellRenderer", "@metaobjectsdev/runtime-web")
    : undefined;
  const columnsProp = `{ columns?: ${columnDefType}<${row}>[] | undefined }`;
  const propsParam = colKeyType !== undefined && cellRendererType !== undefined
    ? `Omit<${propsType}<${row}, ${columnDefType}<${row}>, ${reactNode}>, "columns" | "grid" | "cells"> & ${columnsProp} & { cells?: Partial<Record<${colKeyType}, ${cellRendererType}<${row}, ${reactNode}>>> | undefined }`
    : `Omit<${propsType}<${row}, ${columnDefType}<${row}>, ${reactNode}>, "columns" | "grid"> & ${columnsProp}`;
  w.blank();
  w.doc(`The ${gridName} grid of ${entityName}, rendered by ${ui !== undefined ? "the component map's `DataGrid`" : "`defaultDataGrid`"}.`);
  w.block(
    `export function ${entityName}${cap}DataGrid(props: ${propsParam}): ${reactElement} {`,
    () => {
      if (useOptionalScreens !== undefined && drawType !== undefined) {
        w.line(`const screens = ${useOptionalScreens}();`);
        w.line(`const draw = props.draw ?? (screens?.draw as ${drawType}) ?? (${appScreens}.draw as ${drawType});`);
      }
      const screensAttr = colKeyType === undefined || appScreens === undefined ? "" : ` screens={props.screens ?? screens ?? ${appScreens}}`;
      const drawAttr = appScreens === undefined ? "" : ` draw={draw}${screensAttr}`;
      if (ui !== undefined) {
        w.line(`return <${gridTag} {...props} columns={props.columns ?? ${lcEntity}${cap}Columns} grid={${lcEntity}${cap}Grid}${drawAttr} />;`);
        return;
      }
      w.line(`return <${gridTag} {...(props as unknown as ${propsType}<object, unknown, ${reactNode}>)} columns={props.columns ?? ${lcEntity}${cap}Columns} grid={${lcEntity}${cap}Grid}${drawAttr} /> as ${reactElement};`);
    },
  );
}

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}
