import { CommonModule } from "@angular/common";
import { Component, Input, signal, type Type } from "@angular/core";
import {
  type Draft,
  type DrawRenderer,
  rulesFor,
  type GridConfig,
  type Rule,
  type ScreenDraw,
  type ScreensConfig,
} from "@metaobjectsdev/runtime-web";
import { EntityGridComponent, type EntityGridColumn } from "./entity-grid.component.js";
import { EntityListController, type ListActionSpec } from "./list.controller.js";

/**
 * Renders every visible control of a generated Angular list screen (`EntityListController`):
 * search box, per-column filter controls, CSV export button & error alert, New & toolbar
 * list actions, column visibility & reorder menu, cross-page selection bar & bulk actions,
 * confirm & mounted `@inputRef` form dialogs, done/result lines & action refusal banners,
 * five-state notice + Retry, and `<mo-entity-grid>` with row actions, pinned 409 refusals,
 * selection checkboxes, and full paging controls.
 */
@Component({
  selector: "mo-entity-list",
  standalone: true,
  imports: [CommonModule, EntityGridComponent],
  template: `
    <section class="metaobjects-list"
             [attr.aria-label]="controller.title()"
             [attr.data-state]="controller.partState().status">
      <div class="metaobjects-list-toolbar" role="toolbar">
        <input *ngIf="controller.spec.filterable"
               type="search"
               aria-label="Search"
               [value]="controller.search()"
               (input)="onSearchInput($event)" />

        <button *ngIf="controller.offersNew()"
                type="button"
                data-action="create"
                (click)="controller.openCreate()">
          {{ controller.newLabel() }}
        </button>

        <button *ngFor="let act of controller.listActions()"
                type="button"
                [attr.data-action]="act.name"
                [attr.data-danger]="act.danger ? 'true' : null"
                (click)="controller.triggerAction(act)">
          {{ controller.actionLabelFor(act) }}
        </button>

        <ng-container *ngIf="controller.offersExport('csv')">
          <button type="button"
                  data-action="export-csv"
                  [disabled]="controller.exportPending()"
                  (click)="controller.download('csv')">
            {{ controller.exportLabel() }}
          </button>
          <span *ngIf="controller.exportError() as expErr" role="alert" class="metaobjects-export-error">
            {{ expErr }}
          </span>
        </ng-container>

        <button type="button"
                data-action="column-menu"
                [attr.aria-expanded]="columnsOpen()"
                (click)="columnsOpen.set(!columnsOpen())">
          Columns
        </button>
      </div>

      <div *ngIf="columnsOpen()" class="metaobjects-column-menu" role="region" aria-label="Columns">
        <ul>
          <li *ngFor="let col of controller.orderedColumns(); let i = index; let last = last">
            <label>
              <input type="checkbox"
                     [checked]="!controller.gridState().hiddenColumns.includes(col.id)"
                     (change)="controller.toggleColumnVisibility(col.id)" />
              {{ col.header }}
            </label>
            <button type="button" data-action="col-up" [disabled]="i === 0" (click)="controller.moveColumn(col.id, -1)">Up</button>
            <button type="button" data-action="col-down" [disabled]="last" (click)="controller.moveColumn(col.id, 1)">Down</button>
          </li>
        </ul>
        <button type="button" data-action="col-reset" (click)="controller.resetColumns()">Reset columns</button>
      </div>

      <div *ngIf="filterColumns().length > 0" class="metaobjects-list-filters" role="region" aria-label="Filters">
        <div *ngFor="let col of filterColumns()" class="metaobjects-column-filter" [attr.data-filter-field]="col.meta!.filter!.field">
          <label>{{ col.header }}</label>
          <select [attr.aria-label]="col.header + ' rule'"
                  (change)="setDraftRule(col, $event)">
            <option *ngFor="let rule of rulesFor(col)" [value]="rule" [selected]="rule === draftFor(col).rule">{{ rule }}</option>
          </select>

          <ng-container *ngIf="draftFor(col).rule !== 'empty' && draftFor(col).rule !== 'filled'">
            <select *ngIf="col.meta!.filter!.kind === 'choice' && draftFor(col).rule !== 'in'"
                    [attr.aria-label]="col.header + ' value'"
                    (change)="setDraftFrom(col, $event)">
              <option value="">—</option>
              <option *ngFor="let opt of col.meta!.filter!.options ?? []" [value]="opt.value" [selected]="opt.value === draftFor(col).from">{{ opt.label }}</option>
            </select>

            <select *ngIf="col.meta!.filter!.kind === 'choice' && draftFor(col).rule === 'in'"
                    multiple
                    [attr.aria-label]="col.header + ' values'"
                    (change)="setDraftMany(col, $event)">
              <option *ngFor="let opt of col.meta!.filter!.options ?? []" [value]="opt.value" [selected]="draftFor(col).many.includes(opt.value)">{{ opt.label }}</option>
            </select>

            <select *ngIf="col.meta!.filter!.kind === 'boolean'"
                    [attr.aria-label]="col.header + ' value'"
                    [value]="draftFor(col).from"
                    (change)="setDraftFrom(col, $event)">
              <option value="">—</option>
              <option value="true">Yes</option>
              <option value="false">No</option>
            </select>

            <input *ngIf="col.meta!.filter!.kind !== 'choice' && col.meta!.filter!.kind !== 'boolean'"
                   [attr.aria-label]="col.header + ' value'"
                   [attr.type]="filterInputType(col)"
                   [value]="draftFor(col).from"
                   (input)="setDraftFrom(col, $event)"
                   (blur)="setDraftFrom(col, $event)" />

            <input *ngIf="draftFor(col).rule === 'between'"
                   [attr.aria-label]="col.header + ' to'"
                   [attr.type]="filterInputType(col)"
                   [value]="draftFor(col).to"
                   (input)="setDraftTo(col, $event)"
                   (blur)="setDraftTo(col, $event)" />
          </ng-container>

          <button type="button" data-action="apply-filter" (click)="applyFilter(col)">Apply</button>
          <button type="button" data-action="clear-filter" (click)="clearFilter(col)">Clear</button>
          <span *ngIf="filterErrors()[col.meta!.filter!.field] as fErr" role="alert">{{ fErr }}</span>
        </div>

        <button *ngIf="hasActiveFilters()" type="button" data-action="clear-all-filters" (click)="clearAllFilters()">
          Clear all filters
        </button>
      </div>

      <div *ngIf="controller.selection().length > 0" class="metaobjects-selection-bar" role="region" aria-label="Selection">
        <span data-selection-count="true">{{ controller.selection().length }} selected</span>
        <button *ngFor="let act of controller.bulkActions()"
                type="button"
                [attr.data-action]="act.name"
                [attr.data-danger]="act.danger ? 'true' : null"
                (click)="controller.triggerAction(act)">
          {{ controller.actionLabelFor(act) }}
        </button>
        <button type="button" data-action="clear-selection" (click)="controller.clearSelection()">Clear selection</button>
      </div>

      <div *ngIf="controller.pendingConfirm() as conf" role="dialog" class="metaobjects-action-confirm">
        <p>{{ conf.message }}</p>
        <button type="button" data-action="confirm-yes" (click)="controller.confirmPending()">Confirm</button>
        <button type="button" data-action="confirm-no" (click)="controller.cancelConfirm()">Cancel</button>
      </div>

      <div *ngIf="controller.pendingForm() as pf" role="dialog" class="metaobjects-action-form">
        <p *ngIf="pf.confirmMessage">{{ pf.confirmMessage }}</p>
        <ng-container *ngIf="actionFormType(pf.action) as formComp">
          <ng-container *ngComponentOutlet="formComp; inputs: actionFormInputs(pf.given, pf.label)"></ng-container>
        </ng-container>
        <button type="button" data-action="close-form" (click)="controller.cancelForm()">Cancel</button>
      </div>

      <div *ngIf="controller.doneNotice() as done" role="status" class="metaobjects-action-done">
        <p>{{ done.message }}</p>
        <dl *ngIf="done.resultLines as lines">
          <ng-container *ngFor="let line of lines">
            <dt>{{ line[0] }}</dt>
            <dd>{{ line[1] }}</dd>
          </ng-container>
        </dl>
        <button type="button" data-action="dismiss-done" (click)="controller.dismissDone()">Dismiss</button>
      </div>

      <div *ngIf="nonRowRefusals().length > 0" role="alert" class="metaobjects-action-refused">
        <p *ngFor="let msg of nonRowRefusals()">{{ msg }}</p>
      </div>

      <div *ngIf="controller.notice() as n" role="alert" class="metaobjects-list-notice">
        <span>{{ n.message }}</span>
        <button *ngIf="n.canRetry" type="button" data-action="retry" (click)="controller.load()">Try again</button>
      </div>

      <ng-container *ngIf="!controller.notice()?.blocking">
        <mo-entity-grid [columns]="controller.visibleColumns()"
                        [data]="asRecords(controller.data())"
                        [grid]="gridConfig"
                        [rowCount]="controller.rowCount()"
                        [pageIndex]="controller.page() - 1"
                        [pageSize]="controller.pageSize()"
                        [isLoading]="controller.isLoading()"
                        [sorting]="controller.gridState().sort"
                        [controls]="controller.controls()"
                        [references]="controller.references"
                        [draw]="draw"
                        [cells]="cells"
                        [screens]="screens"
                        [emptyState]="controller.emptyMessage()"
                        [selectable]="controller.isSelectable()"
                        [isSelected]="isRowSelected"
                        [rowActionsFor]="hasRowActions() ? rowActionsFor : undefined"
                        [rowRefusalFor]="rowRefusalFor"
                        (rowClick)="controller.openRow($any($event))"
                        (sortChange)="controller.setSort($event)"
                        (toggleRowSelect)="controller.setSelected([$any($event.row)], $event.selected)"
                        (toggleAllSelect)="controller.selectAllOnPage($event)"
                        (rowAction)="onRowAction($event)"
                        (dismissRowRefusal)="controller.dismissRowRefusal()">
        </mo-entity-grid>
      </ng-container>
    </section>
  `,
})
export class EntityListViewComponent {
  @Input() controller!: EntityListController<any, any>;
  @Input() gridConfig!: GridConfig;
  @Input() draw?: ScreenDraw<string, DrawRenderer<any, unknown>>;
  @Input() cells?: Partial<Record<string, (row: Record<string, unknown>, value: unknown) => unknown>>;
  @Input() screens?: ScreensConfig<any>;

  readonly columnsOpen = signal(false);
  readonly filterErrors = signal<Readonly<Record<string, string>>>({});
  private readonly drafts = new Map<string, Draft>();

  asRecords(rows: readonly unknown[]): Record<string, unknown>[] {
    return rows as Record<string, unknown>[];
  }

  onSearchInput(event: Event): void {
    const val = (event.target as HTMLInputElement | null)?.value ?? "";
    this.controller.setSearch(val);
  }

  filterColumns(): readonly EntityGridColumn[] {
    return this.controller.visibleColumns().filter((c) => c.meta?.filter !== undefined && rulesFor(c.meta.filter).length > 0);
  }

  rulesFor(col: EntityGridColumn): readonly Rule[] {
    return rulesFor(col.meta!.filter!);
  }

  filterInputType(col: EntityGridColumn): string {
    return col.meta!.filter!.kind === "date" && this.draftFor(col).rule !== "in" ? "date" : "text";
  }

  hasActiveFilters(): boolean {
    return Object.keys(this.controller.gridState().filters).length > 0;
  }

  draftFor(col: EntityGridColumn): Draft {
    const spec = col.meta!.filter!;
    const existing = this.drafts.get(spec.field);
    if (existing !== undefined) return existing;
    const initial = this.controller.readFilterDraft(spec, rulesFor(spec)[0]!);
    this.drafts.set(spec.field, initial);
    return initial;
  }

  setDraftRule(col: EntityGridColumn, event: Event): void {
    const rule = (event.target as HTMLSelectElement).value as Rule;
    this.drafts.set(col.meta!.filter!.field, { ...this.draftFor(col), rule });
  }

  setDraftFrom(col: EntityGridColumn, event: Event): void {
    const el = event.target as HTMLInputElement;
    this.drafts.set(col.meta!.filter!.field, { ...this.draftFor(col), from: el.value, badFrom: el.validity?.badInput === true });
  }

  setDraftTo(col: EntityGridColumn, event: Event): void {
    const el = event.target as HTMLInputElement;
    this.drafts.set(col.meta!.filter!.field, { ...this.draftFor(col), to: el.value, badTo: el.validity?.badInput === true });
  }

  setDraftMany(col: EntityGridColumn, event: Event): void {
    const many = Array.from((event.target as HTMLSelectElement).selectedOptions, (o) => o.value);
    this.drafts.set(col.meta!.filter!.field, { ...this.draftFor(col), many });
  }

  applyFilter(col: EntityGridColumn): void {
    const spec = col.meta!.filter!;
    const res = this.controller.applyFilterDraft(spec, this.draftFor(col));
    this.filterErrors.update((m) => {
      const next = { ...m };
      if ("error" in res) next[spec.field] = res.error;
      else delete next[spec.field];
      return next;
    });
  }

  clearFilter(col: EntityGridColumn): void {
    const spec = col.meta!.filter!;
    this.drafts.delete(spec.field);
    this.controller.setColumnFilter(spec.field, undefined);
    this.filterErrors.update((m) => { const n = { ...m }; delete n[spec.field]; return n; });
  }

  clearAllFilters(): void {
    this.drafts.clear();
    this.filterErrors.set({});
    this.controller.clearFilters();
  }

  hasRowActions(): boolean {
    return this.controller.rowActions().length > 0 || this.controller.rowRefusal() !== undefined;
  }

  readonly isRowSelected = (row: Record<string, unknown>): boolean => this.controller.isSelected(row);

  readonly rowActionsFor = (row: Record<string, unknown>) =>
    this.controller.rowActionsFor(row).map((a) => ({
      name: a.name,
      label: this.controller.actionLabelFor(a, row),
      danger: a.danger,
    }));

  readonly rowRefusalFor = (row: Record<string, unknown>) => this.controller.rowRefusalFor(row);

  onRowAction(ev: { readonly name: string; readonly row: Record<string, unknown> }): void {
    const action = this.controller.rowActionsFor(ev.row).find((a) => a.name === ev.name);
    if (action) void this.controller.triggerAction(action, ev.row);
  }

  nonRowRefusals(): readonly string[] {
    const rowRef = this.controller.rowRefusal();
    return Object.entries(this.controller.actionRefusals())
      .filter(([k]) => !rowRef || k !== `${rowRef.action}:${rowRef.key}`)
      .map(([, msg]) => msg);
  }

  actionFormType(action: ListActionSpec): Type<unknown> | null {
    return typeof action.form === "function" ? (action.form as Type<unknown>) : null;
  }

  private lastPendingFormKey: unknown;
  private lastPendingFormInputs: Record<string, unknown> = {};

  actionFormInputs(given: Readonly<Record<string, unknown>>, label: string): Record<string, unknown> {
    if (this.lastPendingFormKey === given) return this.lastPendingFormInputs;
    this.lastPendingFormKey = given;
    this.lastPendingFormInputs = {
      given,
      draft: false,
      submitLabel: label,
      onSubmit: (values: Readonly<Record<string, unknown>>) => this.controller.submitForm(values),
    };
    return this.lastPendingFormInputs;
  }
}
