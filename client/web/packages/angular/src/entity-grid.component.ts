import {
  ChangeDetectionStrategy,
  Component,
  Input,
  Output,
  EventEmitter,
  computed,
  inject,
  signal,
  type OnChanges,
  type SimpleChanges,
} from "@angular/core";
import { CommonModule } from "@angular/common";
import {
  opensPlace,
  orderGridColumns,
  rangeWords,
  type DrawRenderer,
  type GridConfig,
  type GridSortKey,
  type KeyPrimitive,
  type OpenFn,
  type RecordKey,
  type ReferenceTargetSpec,
  type ScreenDraw,
  type ScreensConfig,
  type UiColumnFilterSpec,
  type UiGridControls,
} from "@metaobjectsdev/runtime-web";
import { EntityFetcherToken } from "./entity-fetcher.token.js";
import { ReferenceBatchController } from "./record.controller.js";
import { resolveGridCellValue, ScreensToken, type ResolvedGridCell } from "./screens.js";

/** Where a cell's link goes: a place, and the row field (or fields) that hold its key. */
export interface GridCellLink {
  readonly place: string;
  readonly key?: string | readonly string[] | undefined;
}

/** Column metadata emitted by `angularGridFile()` and read by `<mo-entity-grid>` / `EntityListController`. */
export interface EntityGridColumnMeta {
  view?: string | undefined;
  sortable?: boolean | undefined;
  width?: number | undefined;
  renderer?: string | undefined;
  currency?: string | undefined;
  locale?: string | undefined;
  reference?: ReferenceTargetSpec | undefined;
  link?: GridCellLink | undefined;
  filter?: UiColumnFilterSpec | undefined;
}

/**
 * Column definition for `<mo-entity-grid>` — structural superset of the column
 * metadata emitted by the codegen (matching TanStack `ColumnDef` fields).
 */
export interface EntityGridColumn {
  /** Stable column id; matches `accessorKey` when key-based. */
  id: string;
  /** Property on each row used to read the value. */
  accessorKey?: string | undefined;
  /** Visible header text. */
  header: string;
  /** Optional column-level metadata (`view`, `sortable`, `renderer`, `currency`, `reference`, `link`, `filter`). */
  meta?: EntityGridColumnMeta | undefined;
}

/** Page change event emitted by `<mo-entity-grid>` when the user navigates pages. */
export interface EntityGridPageChange {
  /** Zero-based page index. */
  readonly pageIndex: number;
  /** Rows requested per page. */
  readonly pageSize: number;
}

/** Cell output resolved for rendering (value + optional link place/key/href). */
export interface RenderedGridCell {
  readonly resolved: ResolvedGridCell;
  readonly text: string;
  readonly badge: boolean;
  readonly href?: string | undefined;
  readonly internal?: boolean | undefined;
  readonly place?: string | undefined;
  readonly linkKey?: RecordKey | undefined;
}

/** Resolve the target record key carried by a link cell. */
export function resolveLinkKey(row: object, key: string | readonly string[] | undefined): RecordKey | undefined {
  if (key === undefined) return undefined;
  const rec = row as Record<string, unknown>;
  if (typeof key === "string") {
    const v = rec[key];
    return typeof v === "string" || typeof v === "number" ? v : undefined;
  }
  const out: Record<string, KeyPrimitive> = {};
  for (const k of key) {
    const v = rec[k];
    if (typeof v !== "string" && typeof v !== "number") return undefined;
    out[k] = v;
  }
  return out;
}

/** The field a column entry reads: `id.link` reads field `id`. */
export function gridEntryField(entry: string): string {
  return entry.split(".")[0] ?? entry;
}

const MAX_GRID_SORT_KEYS = 3;

/**
 * Opinionated metadata-driven grid. Server-controlled (no client-side sort/filter
 * row model), matching React/TanStack `<EntityGrid>`:
 * - W3: consults `draw` on `"grid"`/`"cell"`, falls back to `formatFieldValue` (badges,
 *   internal/external hotlinks, currency, checkbox, JSON text for value objects) and
 *   per-column `cells` overrides.
 * - Reference columns batch-resolve via `ReferenceBatchController`.
 * - Keyboard-accessible sortable `<button>` headers (`aria-sort`), `aria-busy`,
 *   error `<p role="alert">`, and keyboard-activatable clickable rows.
 */
@Component({
  selector: "mo-entity-grid",
  standalone: true,
  imports: [CommonModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div [class]="className ?? ''">
      <div *ngIf="error" role="alert" class="metaobjects-grid-error">
        {{ error.message || "The list could not be read." }}
      </div>
      <table [attr.aria-busy]="isLoading">
        <thead>
          <tr>
            <th *ngIf="selectable" scope="col">
              <input type="checkbox"
                     aria-label="Select all on page"
                     [checked]="allOnPageSelected()"
                     (change)="onToggleAllSelect($event)" />
            </th>
            <th *ngFor="let col of visibleColumns(); trackBy: trackById"
                scope="col"
                [style.width.px]="col.meta?.width ?? null"
                [attr.aria-sort]="ariaSortFor(col)">
              <button *ngIf="isColumnSortable(col); else plainHeader"
                      type="button"
                      (click)="toggleSort(col, $event.shiftKey)">
                {{ col.header }}
              </button>
              <ng-template #plainHeader>{{ col.header }}</ng-template>
            </th>
            <th *ngIf="rowActionsFor" scope="col">Actions</th>
          </tr>
        </thead>
        <tbody>
          <tr *ngFor="let row of data; let i = index; trackBy: trackByIndex"
              [attr.tabindex]="rowClick.observed ? 0 : null"
              (click)="onRowClickInternal(row)"
              (keydown)="onRowKeyDown($event, row)">
            <td *ngIf="selectable" (click)="$event.stopPropagation()">
              <input type="checkbox"
                     [attr.aria-label]="'Select row ' + (i + 1)"
                     [checked]="isSelected ? isSelected(row) : false"
                     (change)="onToggleRowSelect(row, $event)" />
            </td>
            <td *ngFor="let col of visibleColumns(); trackBy: trackById">
              <ng-container *ngIf="resolveCell(col, row) as cell">
                <a *ngIf="cell.href; else plainCell"
                   [attr.href]="cell.href"
                   (click)="onLinkClick($event, cell)">{{ cell.text }}</a>
                <ng-template #plainCell>
                  <span *ngIf="cell.badge; else textCell" class="metaobjects-badge">{{ cell.text }}</span>
                  <ng-template #textCell>{{ cell.text }}</ng-template>
                </ng-template>
              </ng-container>
            </td>
            <td *ngIf="rowActionsFor" (click)="$event.stopPropagation()">
              <span class="metaobjects-row-actions">
                <button *ngFor="let act of rowActionsFor(row)"
                        type="button"
                        [attr.data-action]="act.name"
                        [attr.data-danger]="act.danger ? 'true' : null"
                        (click)="rowAction.emit({ name: act.name, row })">{{ act.label }}</button>
              </span>
              <span *ngIf="rowRefusalFor && rowRefusalFor(row) as refused" role="alert" class="metaobjects-row-refusal">
                {{ refused.message }}
                <button type="button" (click)="dismissRowRefusal.emit()">Dismiss</button>
              </span>
            </td>
          </tr>
        </tbody>
      </table>
      <p *ngIf="isLoading" role="status" class="metaobjects-grid-loading">Loading…</p>
      <div *ngIf="data.length === 0 && !isLoading && !error">
        <span *ngIf="emptyState">{{ emptyState }}</span>
        <ng-content select="[empty]"></ng-content>
      </div>
      <div *ngIf="showPager()" [class]="paginationClassName ?? ''">
        <button *ngIf="controls?.paging" type="button" (click)="firstPage()" [disabled]="!canPreviousPage()">First</button>
        <button type="button" (click)="previousPage()" [disabled]="!canPreviousPage()">Prev</button>
        <ng-container *ngIf="!controls || controls.paging.mode === 'count'">
          <span>Page {{ pageIndex + 1 }} of {{ pageCount() }}</span>
          <span>{{ rowCount }} total</span>
          <input *ngIf="controls?.paging?.goTo"
                 type="number"
                 aria-label="Go to page"
                 [min]="1"
                 [max]="pageCount()"
                 [value]="pageIndex + 1"
                 (change)="onJumpPage($event)" />
        </ng-container>
        <span *ngIf="cursorRange() as words">{{ words }}</span>
        <button type="button" (click)="nextPage()" [disabled]="!canNextPage()">Next</button>
        <button *ngIf="controls?.paging?.last" type="button" (click)="lastPage()" [disabled]="!canNextPage()">Last</button>
        <select *ngIf="controls?.paging && controls.paging.pageSizes.length > 0"
                aria-label="Page size"
                [value]="effectivePageSize()"
                (change)="onPageSizeChange($event)">
          <option *ngFor="let sz of controls.paging.pageSizes" [value]="sz" [selected]="sz === effectivePageSize()">{{ sz }}</option>
        </select>
      </div>
    </div>
  `,
})
export class EntityGridComponent implements OnChanges {
  @Input() columns: EntityGridColumn[] = [];
  @Input() data: Record<string, unknown>[] = [];
  @Input() grid!: GridConfig;
  @Input() rowCount = 0;
  @Input() pageIndex = 0;
  @Input() pageSize?: number;
  @Input() isLoading = false;
  @Input() error: Error | null = null;
  @Input() emptyState?: string;
  @Input() sorting: readonly GridSortKey[] = [];
  @Input() cells?: Partial<Record<string, (row: Record<string, unknown>, value: unknown) => unknown>>;
  @Input() draw?: ScreenDraw<string, DrawRenderer<any, unknown>>;
  @Input() screens?: ScreensConfig<any>;
  @Input() controls?: UiGridControls<Record<string, unknown>>;
  @Input() references?: ReferenceBatchController;
  @Input() selectable = false;
  @Input() isSelected?: (row: Record<string, unknown>) => boolean;
  @Input() rowActionsFor?: (row: Record<string, unknown>) => readonly { readonly name: string; readonly label: string; readonly danger?: boolean | undefined }[];
  @Input() rowRefusalFor?: (row: Record<string, unknown>) => { readonly message: string } | undefined;
  @Input() className?: string;
  @Input() paginationClassName?: string;
  @Output() rowClick = new EventEmitter<Record<string, unknown>>();
  @Output() pageChange = new EventEmitter<EntityGridPageChange>();
  @Output() sortChange = new EventEmitter<readonly GridSortKey[]>();
  @Output() toggleRowSelect = new EventEmitter<{ readonly row: Record<string, unknown>; readonly selected: boolean }>();
  @Output() toggleAllSelect = new EventEmitter<boolean>();
  @Output() rowAction = new EventEmitter<{ readonly name: string; readonly row: Record<string, unknown> }>();
  @Output() dismissRowRefusal = new EventEmitter<void>();

  readonly columnsSig = signal<EntityGridColumn[]>([]);
  readonly dataSig = signal<Record<string, unknown>[]>([]);
  readonly resolvedColumns = computed(() => this.columnsSig());

  private readonly injectedScreens = inject(ScreensToken, { optional: true }) ?? undefined;
  private readonly injectedFetcher = inject(EntityFetcherToken, { optional: true }) ?? undefined;
  private refBatch: ReferenceBatchController | undefined;
  private refBatchScreens: ScreensConfig<any> | undefined;

  ngOnChanges(changes: SimpleChanges): void {
    if (changes["columns"]) this.columnsSig.set(this.columns);
    if (changes["data"]) this.dataSig.set(this.data);
    if (!this.references && (changes["columns"] || changes["data"] || changes["screens"])) {
      void this.syncReferences();
    }
  }

  private effectiveScreens(): ScreensConfig<any> | undefined {
    return this.screens ?? this.injectedScreens;
  }

  private effectiveDraw(): ScreenDraw<string, DrawRenderer<any, unknown>> | undefined {
    return this.draw ?? (this.effectiveScreens()?.draw as ScreenDraw<string, DrawRenderer<any, unknown>> | undefined);
  }

  private ensureRefBatch(): ReferenceBatchController | undefined {
    if (this.references !== undefined) return this.references;
    const screens = this.effectiveScreens();
    if (screens?.fetcher === undefined && this.injectedFetcher === undefined) return undefined;
    if (this.refBatch === undefined || this.refBatchScreens !== screens) {
      this.refBatchScreens = screens;
      this.refBatch = new ReferenceBatchController({ screens, fetcher: this.injectedFetcher });
    }
    return this.refBatch;
  }

  /** Batch-fetch referenced target rows for all visible reference columns. */
  async syncReferences(): Promise<void> {
    const batch = this.ensureRefBatch();
    if (batch === undefined) return;
    const requests: { target: ReferenceTargetSpec; ids: unknown[] }[] = [];
    for (const col of this.visibleColumns()) {
      const ref = col.meta?.reference;
      if (ref === undefined || this.cells?.[col.id] !== undefined) continue;
      const accessor = col.accessorKey ?? col.id;
      const ids = this.data.map((r) => r[accessor]).filter((v) => v !== null && v !== undefined && v !== "");
      if (ids.length > 0) requests.push({ target: ref, ids });
    }
    if (requests.length > 0) await batch.load(requests);
  }

  visibleColumns(): EntityGridColumn[] {
    const base = this.columns;
    const ordered = orderGridColumns(base, this.controls?.columnOrder ?? [], (c) => c.id);
    const hidden = this.controls?.hiddenColumns ?? [];
    return hidden.length === 0 ? ordered : ordered.filter((c) => !hidden.includes(c.id));
  }

  isColumnSortable(col: EntityGridColumn): boolean {
    return col.meta?.sortable !== false;
  }

  ariaSortFor(col: EntityGridColumn): "ascending" | "descending" | "none" | null {
    if (!this.isColumnSortable(col)) return null;
    const field = gridEntryField(col.accessorKey ?? col.id);
    const found = this.sorting.find((s) => s.field === field);
    if (found === undefined) return "none";
    return found.order === "desc" ? "descending" : "ascending";
  }

  toggleSort(col: EntityGridColumn, additive = false): void {
    if (!this.isColumnSortable(col)) return;
    const field = gridEntryField(col.accessorKey ?? col.id);
    const prev = this.sorting;
    const idx = prev.findIndex((s) => s.field === field);
    let next: GridSortKey[];
    if (!additive) {
      if (idx === -1) next = [{ field, order: "asc" }];
      else if (prev[idx]!.order === "asc") next = [{ field, order: "desc" }];
      else next = [];
    } else if (idx === -1) {
      next = [...prev, { field, order: "asc" as const }].slice(0, MAX_GRID_SORT_KEYS);
    } else if (prev[idx]!.order === "asc") {
      next = prev.map((s, i) => (i === idx ? { field, order: "desc" as const } : s));
    } else {
      next = prev.filter((_, i) => i !== idx);
    }
    this.sortChange.emit(next);
  }

  trackById = (_: number, col: EntityGridColumn): string => col.id;
  trackByIndex = (i: number): number => i;

  effectivePageSize(): number {
    const size = this.pageSize ?? this.grid?.pageSize ?? 25;
    return size > 0 ? size : 25;
  }

  pageCount(): number {
    return Math.max(1, Math.ceil(this.rowCount / this.effectivePageSize()));
  }

  /** A cursor list has no page numbers; with a total it says which rows of how many it shows. */
  cursorRange(): string | undefined {
    const paging = this.controls?.paging;
    return paging?.mode === "cursor" && paging.total !== undefined ? rangeWords(paging, this.data.length) : undefined;
  }

  canPreviousPage(): boolean {
    return this.controls?.paging.hasPrevious ?? this.pageIndex > 0;
  }

  canNextPage(): boolean {
    return this.controls?.paging.hasNext ?? this.pageIndex + 1 < this.pageCount();
  }

  showPager(): boolean {
    return this.canPreviousPage() || this.canNextPage() || (this.controls?.paging.pageSizes.length ?? 0) > 0;
  }

  firstPage(): void {
    if (!this.canPreviousPage() || this.isLoading) return;
    this.controls?.paging.first();
  }

  lastPage(): void {
    if (!this.canNextPage() || this.isLoading) return;
    this.controls?.paging.last?.();
  }

  onJumpPage(event: Event): void {
    const raw = Number((event.target as HTMLInputElement | null)?.value);
    if (!Number.isFinite(raw) || raw < 1) return;
    this.controls?.paging.goTo?.(Math.floor(raw));
  }

  onPageSizeChange(event: Event): void {
    const raw = Number((event.target as HTMLSelectElement | null)?.value);
    if (!Number.isFinite(raw) || raw < 1) return;
    this.controls?.paging.setPageSize(Math.floor(raw));
  }

  allOnPageSelected(): boolean {
    return this.data.length > 0 && this.isSelected !== undefined && this.data.every((r) => this.isSelected!(r));
  }

  onToggleAllSelect(event: Event): void {
    this.toggleAllSelect.emit(Boolean((event.target as HTMLInputElement | null)?.checked));
  }

  onToggleRowSelect(row: Record<string, unknown>, event: Event): void {
    this.toggleRowSelect.emit({ row, selected: Boolean((event.target as HTMLInputElement | null)?.checked) });
  }

  previousPage(): void {
    if (!this.canPreviousPage()) return;
    if (this.controls === undefined) this.pageChange.emit({ pageIndex: this.pageIndex - 1, pageSize: this.effectivePageSize() });
    else if (!this.isLoading) this.controls.paging.previous();
  }

  nextPage(): void {
    if (!this.canNextPage()) return;
    if (this.controls === undefined) this.pageChange.emit({ pageIndex: this.pageIndex + 1, pageSize: this.effectivePageSize() });
    else if (!this.isLoading) this.controls.paging.next();
  }

  onRowClickInternal(row: Record<string, unknown>): void {
    this.rowClick.emit(row);
  }

  onRowKeyDown(event: { key: string; preventDefault?: () => void }, row: Record<string, unknown>): void {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault?.();
    this.rowClick.emit(row);
  }

  onLinkClick(
    event: { stopPropagation?: () => void; preventDefault?: () => void; metaKey?: boolean; ctrlKey?: boolean; shiftKey?: boolean; altKey?: boolean; button?: number },
    cell: RenderedGridCell,
  ): void {
    event.stopPropagation?.();
    if (cell.place === undefined) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || (event.button !== undefined && event.button !== 0)) {
      return;
    }
    const open = this.effectiveScreens()?.open as OpenFn<any, any> | undefined;
    if (open === undefined) return;
    event.preventDefault?.();
    open(cell.place, cell.linkKey);
  }

  resolveCell(col: EntityGridColumn, row: Record<string, unknown>): RenderedGridCell {
    const key = col.accessorKey ?? col.id;
    const raw = row[key];
    const override = this.cells?.[col.id];
    if (override !== undefined) {
      const out = override(row, raw);
      const text = out == null ? "" : String(out);
      return { resolved: { kind: "custom", value: out, text }, text, badge: false };
    }
    const draw = this.effectiveDraw();
    const open = this.effectiveScreens()?.open as OpenFn<any, any> | undefined;
    const meta = col.meta;
    const ref = meta?.reference;
    const link: GridCellLink | undefined =
      meta?.link ??
      (ref !== undefined && meta?.view === "hotlink"
        ? { place: `${ref.entity}.view`, key }
        : undefined);
    const empty = raw === null || raw === undefined || raw === "";

    if (ref !== undefined) {
      if (empty) return { resolved: { kind: "text", text: "" }, text: "", badge: false };
      const batch = this.ensureRefBatch();
      const displayed = batch
        ? batch.display(raw, ref, { draw, open, link: false, surface: "grid" })
        : { text: String(raw) };
      const targetKey = link !== undefined ? resolveLinkKey(row, link.key) : undefined;
      if (link !== undefined && open !== undefined && opensPlace(open, link.place) && (link.key === undefined || targetKey !== undefined)) {
        const href = open.href(link.place, targetKey);
        return {
          resolved: { kind: "link", text: displayed.text, href, internal: true },
          text: displayed.text, badge: false, href, internal: true, place: link.place, linkKey: targetKey,
        };
      }
      return { resolved: { kind: "text", text: displayed.text }, text: displayed.text, badge: false };
    }

    const resolved = resolveGridCellValue(draw, col.id, meta, raw, row, link !== undefined);
    if (link !== undefined && open !== undefined && opensPlace(open, link.place) && !empty) {
      const targetKey = resolveLinkKey(row, link.key);
      if (link.key === undefined || targetKey !== undefined) {
        const href = open.href(link.place, targetKey);
        return {
          resolved,
          text: resolved.text,
          badge: resolved.kind === "badge",
          href,
          internal: true,
          place: link.place,
          linkKey: targetKey,
        };
      }
    }
    return {
      resolved,
      text: resolved.text,
      badge: resolved.kind === "badge",
      ...(resolved.kind === "link" ? { href: resolved.href, internal: resolved.internal } : {}),
    };
  }

  renderCell(col: EntityGridColumn, row: Record<string, unknown>): string {
    return this.resolveCell(col, row).text;
  }
}
