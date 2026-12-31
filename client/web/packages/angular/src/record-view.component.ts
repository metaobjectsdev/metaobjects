import { CommonModule } from "@angular/common";
import {
  Component,
  Input,
  type OnChanges,
  type OnDestroy,
  type SimpleChanges,
  type Type,
} from "@angular/core";
import {
  lookupWordOverride,
  type AnyWordsTable,
  type EntityFetcher,
  type JsonNames,
  type KeyPrimitive,
  type OpenFn,
  type ReferenceTargetSpec,
  type ScreensConfig,
} from "@metaobjectsdev/runtime-web";
import { RecordActionsController, type RecordActionSpec } from "./record-actions.controller.js";
import {
  RecordController,
  ReferenceBatchController,
  RelatedListController,
} from "./record.controller.js";
import {
  resolveNestedRecordValue,
  resolvePartNotice,
  resolveRecordFieldValue,
  type RecordFieldDescriptor,
  type ResolvedRecordValue,
} from "./screens.js";

export interface RecordRelatedColumnSpec {
  readonly key: string;
  readonly field: string;
  readonly label: string;
  readonly view: string;
  readonly currency?: { readonly currency: string; readonly locale: string } | undefined;
  readonly reference?: ReferenceTargetSpec | undefined;
  readonly link?: boolean | undefined;
  readonly linkTarget?: string | undefined;
}

export interface RecordRelatedListSpec {
  readonly key: string;
  readonly relationName: string;
  readonly kind: "oneToMany" | "manyToMany";
  readonly targetEntity: string;
  readonly targetPath: string;
  readonly targetGroup?: string | undefined;
  readonly targetPkField: string;
  readonly title: string;
  readonly sourcePath: string;
  readonly jsonNames?: JsonNames | undefined;
  readonly backRefField?: string | undefined;
  readonly createEntity?: string | undefined;
  readonly createParentField?: string | undefined;
  readonly createPermission?: string | undefined;
  readonly columns: readonly RecordRelatedColumnSpec[];
}

export type RecordLayoutBlock =
  | { readonly kind: "fields"; readonly key: string; readonly entries: readonly RecordFieldDescriptor[] }
  | { readonly kind: "section"; readonly key: string; readonly groupName: string; readonly title: string; readonly entries: readonly RecordFieldDescriptor[]; readonly nestedBlocks: readonly RecordLayoutBlock[] }
  | { readonly kind: "relatedList"; readonly key: string; readonly spec: RecordRelatedListSpec }
  | { readonly kind: "toOneGroup"; readonly key: string; readonly title: string; readonly fkField: string; readonly targetEntity: string; readonly targetPath: string; readonly targetGroup?: string | undefined; readonly jsonNames?: JsonNames | undefined; readonly fields: readonly RecordFieldDescriptor[] };

export interface EntityRecordLayout {
  readonly entity: string;
  readonly path: string;
  /** The names table of what this address serves, when a field of it has a JSON name of its own. */
  readonly jsonNames?: JsonNames | undefined;
  readonly pkField?: string | undefined;
  readonly maxLimit?: number | undefined;
  readonly leadingFields: readonly RecordFieldDescriptor[];
  readonly blocks: readonly RecordLayoutBlock[];
}

interface RenderedEntry {
  readonly key: string;
  readonly label: string;
  readonly text: string;
  readonly href?: string | undefined;
  readonly open?: (() => void) | undefined;
  readonly resolved: ResolvedRecordValue;
}

/** Collect every field descriptor across leading fields and nested section blocks (for reference batching). */
export function collectRecordFieldDescriptors(layout: EntityRecordLayout): readonly RecordFieldDescriptor[] {
  const out: RecordFieldDescriptor[] = [...layout.leadingFields];
  const walk = (blocks: readonly RecordLayoutBlock[]): void => {
    for (const b of blocks) {
      if (b.kind === "fields") out.push(...b.entries);
      else if (b.kind === "section") {
        out.push(...b.entries);
        walk(b.nestedBlocks);
      }
    }
  };
  walk(layout.blocks);
  return out;
}

/**
 * Renders every visible part of a generated Angular record screen:
 * five-state notice + Retry, action bar (offered buttons, confirm dialog, mounted `@inputRef`
 * form dialog, done/result lines with currency, refusal alert), leading & trailing field `<dl>`
 * (reference links, custom `fields` hook, R8 recursive nested & repeated VOs), ordered `<section>`
 * blocks (`sections` hook), isolated to-one `relationship.group` sections, and 1:N / M:N related lists.
 */
@Component({
  selector: "mo-entity-record",
  standalone: true,
  imports: [CommonModule],
  template: `
    <article class="metaobjects-record" [attr.data-entity]="layout.entity" [attr.data-state]="controller.state().status">
      <header class="metaobjects-record-header">
        <h2 *ngIf="title">{{ title }}</h2>
        <div *ngIf="actions && actions.offered().length > 0" class="metaobjects-record-actions" role="toolbar">
          <button *ngFor="let act of actions.offered()"
                  type="button"
                  [attr.data-action]="act.name"
                  [attr.data-danger]="act.danger ? 'true' : null"
                  [disabled]="actions.pending() !== undefined"
                  (click)="actions.trigger(act.name)">
            {{ actions.pending() === act.name ? actions.pendingLabelOf(act) : actions.labelOf(act) }}
          </button>
        </div>
      </header>

      <div *ngIf="actions?.confirming() as conf" role="dialog" class="metaobjects-action-confirm">
        <p>{{ actions!.confirmOf(conf) }}</p>
        <button type="button" data-action="confirm-yes" (click)="actions!.confirmRun()">Confirm</button>
        <button type="button" data-action="confirm-no" (click)="actions!.cancelConfirm()">Cancel</button>
      </div>

      <div *ngIf="actions?.asking() as asking" role="dialog" class="metaobjects-action-form">
        <ng-container *ngIf="actionFormType(asking) as formComp">
          <ng-container *ngComponentOutlet="formComp; inputs: actionFormInputs(asking)"></ng-container>
        </ng-container>
        <button type="button" data-action="close-form" (click)="actions!.closeForm()">Cancel</button>
      </div>

      <div *ngIf="actions?.doneMessage() as doneMsg" role="status" class="metaobjects-action-done">
        <p>{{ doneMsg }}</p>
        <dl *ngIf="actions!.resultLines() as lines">
          <ng-container *ngFor="let line of lines">
            <dt>{{ line[0] }}</dt>
            <dd>{{ line[1] }}</dd>
          </ng-container>
        </dl>
        <button type="button" data-action="dismiss-done" (click)="actions!.dismissDone()">Dismiss</button>
      </div>

      <div *ngIf="actions?.refused() as ref" role="alert" class="metaobjects-action-refused">
        <span>{{ ref.message }}</span>
        <button type="button" data-action="dismiss-refusal" (click)="actions!.dismissRefusal()">Dismiss</button>
      </div>

      <div *ngIf="notice() as n" [attr.role]="controller.state().status === 'reading' ? 'status' : 'alert'" class="metaobjects-record-notice">
        <span>{{ n.message }}</span>
        <button *ngIf="controller.state().status === 'failed'" type="button" data-action="retry" (click)="controller.refetch()">Try again</button>
      </div>

      <ng-container *ngIf="controller.record() as rec">
        <dl *ngIf="layout.leadingFields.length > 0" class="metaobjects-record-fields">
          <ng-container *ngTemplateOutlet="renderFieldList; context: { $implicit: renderEntries(layout.leadingFields, rec) }"></ng-container>
        </dl>

        <ng-container *ngTemplateOutlet="renderBlocks; context: { $implicit: layout.blocks, rec: rec }"></ng-container>
      </ng-container>
    </article>

    <ng-template #renderFieldList let-entries>
      <ng-container *ngFor="let f of entries">
        <dt [attr.data-field]="f.key">{{ f.label }}</dt>
        <dd [attr.data-field-value]="f.key">
          <a *ngIf="f.href; else nonLinkVal" [attr.href]="f.href" (click)="onLinkClick($event, f.open)">{{ f.text }}</a>
          <ng-template #nonLinkVal>
            <ng-container *ngTemplateOutlet="renderNestedValue; context: { $implicit: f.resolved }"></ng-container>
          </ng-template>
        </dd>
      </ng-container>
    </ng-template>

    <ng-template #renderNestedValue let-val>
      <dl *ngIf="val.kind === 'nested'" class="metaobjects-vo-nested">
        <ng-container *ngFor="let sub of val.fields">
          <dt>{{ sub.label }}</dt>
          <dd><ng-container *ngTemplateOutlet="renderNestedValue; context: { $implicit: sub.value }"></ng-container></dd>
        </ng-container>
      </dl>
      <ol *ngIf="val.kind === 'nestedList'" class="metaobjects-vo-list">
        <li *ngFor="let item of val.items">
          <dl>
            <ng-container *ngFor="let sub of item">
              <dt>{{ sub.label }}</dt>
              <dd><ng-container *ngTemplateOutlet="renderNestedValue; context: { $implicit: sub.value }"></ng-container></dd>
            </ng-container>
          </dl>
        </li>
      </ol>
      <ng-container *ngIf="val.kind !== 'nested' && val.kind !== 'nestedList'">{{ val.text }}</ng-container>
    </ng-template>

    <ng-template #renderBlocks let-blocks let-rec="rec">
      <ng-container *ngFor="let block of blocks">
        <dl *ngIf="block.kind === 'fields'" [attr.data-block]="block.key" class="metaobjects-record-fields">
          <ng-container *ngTemplateOutlet="renderFieldList; context: { $implicit: renderEntries(block.entries, rec) }"></ng-container>
        </dl>

        <section *ngIf="block.kind === 'section'" [attr.data-section]="block.key" class="metaobjects-record-section">
          <h3>{{ sectionTitle(block.groupName, block.title, rec) }}</h3>
          <ng-container *ngIf="customSection(block.key, rec) as hookOut; else standardSection">
            <div data-section-hook="true">{{ hookOut }}</div>
          </ng-container>
          <ng-template #standardSection>
            <dl *ngIf="block.entries.length > 0">
              <ng-container *ngTemplateOutlet="renderFieldList; context: { $implicit: renderEntries(block.entries, rec) }"></ng-container>
            </dl>
            <ng-container *ngTemplateOutlet="renderBlocks; context: { $implicit: block.nestedBlocks, rec: rec }"></ng-container>
          </ng-template>
        </section>

        <section *ngIf="block.kind === 'toOneGroup'" [attr.data-to-one]="block.key" class="metaobjects-to-one-section">
          <h3>{{ block.title }}</h3>
          <ng-container *ngIf="customSection(block.key, rec) as hookOut; else standardToOne">
            <div data-section-hook="true">{{ hookOut }}</div>
          </ng-container>
          <ng-template #standardToOne>
            <ng-container *ngIf="toOneFor(block, rec) as child">
              <p *ngIf="toOneNotice(block, child) as n" role="alert">{{ n }}</p>
              <dl *ngIf="child.record() as targetRec">
                <ng-container *ngTemplateOutlet="renderFieldList; context: { $implicit: renderTargetEntries(block.targetEntity, block.fields, targetRec) }"></ng-container>
              </dl>
            </ng-container>
          </ng-template>
        </section>

        <section *ngIf="block.kind === 'relatedList'" [attr.data-related-list]="block.key" class="metaobjects-related-list">
          <ng-container *ngIf="customSection(block.key, rec) as hookOut; else standardRelated">
            <h3>{{ block.spec.title }}</h3>
            <div data-section-hook="true">{{ hookOut }}</div>
          </ng-container>
          <ng-template #standardRelated>
            <ng-container *ngIf="relatedFor(block, rec) as rel">
              <header>
                <h3>
                  {{ rel.title() }}
                  <span *ngIf="rel.countLabel() as cnt" data-related-count="true">{{ cnt }}</span>
                </h3>
                <a *ngIf="rel.canSeeAll()"
                   data-action="see-all"
                   [attr.href]="rel.seeAllHref()"
                   (click)="onSeeAllClick($event, rel)">See all</a>
                <button *ngIf="rel.canCreate()" type="button" data-action="related-new" (click)="rel.create()">New</button>
              </header>
              <p *ngIf="rel.isLoading()" role="status">Loading…</p>
              <div *ngIf="rel.state().status === 'refused'" role="alert">
                {{ relatedNotice(block.spec, rel) }}
              </div>
              <div *ngIf="rel.state().status === 'failed'" role="alert">
                <span>{{ relatedNotice(block.spec, rel) }}</span>
                <button type="button" (click)="rel.load()">Try again</button>
              </div>
              <p *ngIf="rel.state().status === 'ready' && rel.rows().length === 0" data-related-empty="true">
                {{ rel.emptyMessage() }}
              </p>
              <table *ngIf="rel.state().status === 'ready' && rel.rows().length > 0">
                <thead>
                  <tr>
                    <th *ngFor="let col of block.spec.columns">{{ columnLabel(block.spec.targetEntity, col) }}</th>
                  </tr>
                </thead>
                <tbody>
                  <tr *ngFor="let row of rel.rows()" (click)="rel.openRow(row)">
                    <td *ngFor="let col of block.spec.columns">{{ renderRelatedCell(col, row) }}</td>
                  </tr>
                </tbody>
              </table>
            </ng-container>
          </ng-template>
        </section>
      </ng-container>
    </ng-template>
  `,
})
export class EntityRecordViewComponent implements OnChanges, OnDestroy {
  @Input() layout!: EntityRecordLayout;
  @Input() controller!: RecordController<any>;
  @Input() references!: ReferenceBatchController;
  @Input() actions?: RecordActionsController;
  @Input() screens?: ScreensConfig<any>;
  @Input() fetcher?: EntityFetcher;
  @Input() title?: string;
  @Input() fields?: Partial<Record<string, (record: any, value: unknown) => unknown>>;
  @Input() sections?: Partial<Record<string, (record: any) => unknown>>;

  private readonly toOneMap = new Map<string, { ctrl: RecordController<any>; fk: unknown }>();
  private readonly relatedMap = new Map<string, { ctrl: RelatedListController<any>; parentId: unknown }>();

  ngOnChanges(changes: SimpleChanges): void {
    if (changes["screens"] || changes["fetcher"] || changes["layout"]) {
      this.disposeChildren();
    }
  }

  ngOnDestroy(): void {
    this.disposeChildren();
  }

  private disposeChildren(): void {
    for (const { ctrl } of this.toOneMap.values()) ctrl.destroy();
    this.toOneMap.clear();
    for (const { ctrl } of this.relatedMap.values()) ctrl.destroy();
    this.relatedMap.clear();
  }

  notice() {
    const s = this.controller.state();
    return s.status === "ready" ? null : resolvePartNotice(s, this.layout.entity, "view", this.screens?.words as AnyWordsTable | undefined);
  }

  sectionTitle(groupName: string, fallback: string, rec: unknown): string {
    return lookupWordOverride(this.screens?.words as AnyWordsTable | undefined, `${this.layout.entity}.${groupName}.title`, rec) ?? fallback;
  }

  customSection(key: string, rec: unknown): string | null {
    const fn = this.sections?.[key];
    if (!fn) return null;
    const out = fn(rec);
    return out == null ? "" : String(out);
  }

  renderEntries(entries: readonly RecordFieldDescriptor[], rec: Record<string, unknown>): RenderedEntry[] {
    return this.renderTargetEntries(this.layout.entity, entries, rec, true);
  }

  renderTargetEntries(
    entity: string,
    entries: readonly RecordFieldDescriptor[],
    rec: Record<string, unknown>,
    allowFieldHooks = false,
  ): RenderedEntry[] {
    const words = this.screens?.words as AnyWordsTable | undefined;
    const draw = this.screens?.draw as never;
    const open = this.screens?.open as OpenFn<any, any> | undefined;
    return entries.map((e) => {
      const val = rec[e.field];
      const hook = allowFieldHooks ? this.fields?.[e.key] : undefined;
      let resolved: ResolvedRecordValue;
      let href: string | undefined;
      let openFn: (() => void) | undefined;
      if (hook) {
        const out = hook(rec, val);
        resolved = { kind: "custom", value: out, text: String(out ?? "") };
      } else if (e.reference) {
        const disp = this.references.display(val, e.reference, { draw, open, link: Boolean(e.link) });
        resolved = { kind: "text", text: disp.text };
        href = disp.href;
        openFn = disp.open;
      } else {
        resolved = resolveNestedRecordValue(draw, e, val, e.key, rec);
        if (resolved.kind === "link") href = resolved.href;
      }
      return {
        key: e.key,
        label: lookupWordOverride(words, `${entity}.${e.field}.label`, rec) ?? e.label,
        text: resolved.text,
        href,
        open: openFn,
        resolved,
      };
    });
  }

  onLinkClick(event: MouseEvent, open?: () => void): void {
    if (!open) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
    event.preventDefault();
    open();
  }

  toOneFor(
    block: Extract<RecordLayoutBlock, { kind: "toOneGroup" }>,
    rec: Record<string, unknown>,
  ): RecordController<any> {
    const fk = rec[block.fkField];
    const fkKey = typeof fk === "string" || typeof fk === "number" ? fk : undefined;
    let entry = this.toOneMap.get(block.key);
    if (!entry) {
      const ctrl = new RecordController(block.targetPath, {
        screens: this.screens,
        fetcher: this.fetcher,
        allowMissing: true,
        jsonNames: block.jsonNames,
      });
      entry = { ctrl, fk: Symbol("init") };
      this.toOneMap.set(block.key, entry);
    }
    if (entry.fk !== fkKey) {
      entry.fk = fkKey;
      const target = entry.ctrl;
      queueMicrotask(() => { void target.load(fkKey); });
    }
    return entry.ctrl;
  }

  toOneNotice(block: Extract<RecordLayoutBlock, { kind: "toOneGroup" }>, ctrl: RecordController<any>): string | null {
    const s = ctrl.state();
    if (s.status === "ready") return null;
    if (s.status === "gone") return "None";
    return resolvePartNotice(s, block.targetEntity, "view", this.screens?.words as AnyWordsTable | undefined)?.message ?? null;
  }

  relatedFor(
    block: Extract<RecordLayoutBlock, { kind: "relatedList" }>,
    rec: Record<string, unknown>,
  ): RelatedListController<any> {
    const pkField = this.layout.pkField ?? "id";
    const rawId = rec[pkField];
    const parentId: KeyPrimitive | undefined = typeof rawId === "string" || typeof rawId === "number" ? rawId : undefined;
    const spec = block.spec;
    const fetchSpec = spec.kind === "oneToMany"
      ? { kind: "oneToMany" as const, targetPath: spec.targetPath, fkField: spec.backRefField!, parentId, maxLimit: this.layout.maxLimit, jsonNames: spec.jsonNames }
      : { kind: "manyToMany" as const, sourcePath: spec.sourcePath, relationName: spec.relationName, parentId, maxLimit: this.layout.maxLimit, jsonNames: spec.jsonNames };
    let entry = this.relatedMap.get(block.key);
    if (!entry) {
      const ctrl = new RelatedListController(fetchSpec, {
        parentEntity: this.layout.entity,
        relationName: spec.relationName,
        targetEntity: spec.targetEntity,
        targetGroup: spec.targetGroup,
        targetPkField: spec.targetPkField,
        title: spec.title,
        backRefField: spec.backRefField,
        createEntity: spec.createEntity,
        createParentField: spec.createParentField,
        createPermission: spec.createPermission,
        screens: this.screens,
        fetcher: this.fetcher,
      });
      entry = { ctrl, parentId: Symbol("init") };
      this.relatedMap.set(block.key, entry);
    }
    if (entry.parentId !== parentId) {
      entry.parentId = parentId;
      const target = entry.ctrl;
      queueMicrotask(() => { void target.load(fetchSpec); });
    }
    return entry.ctrl;
  }

  relatedNotice(spec: RecordRelatedListSpec, ctrl: RelatedListController<any>): string {
    const s = ctrl.state();
    if (s.status === "ready") return "";
    return resolvePartNotice(s, spec.targetEntity, "list", this.screens?.words as AnyWordsTable | undefined)?.message ?? "";
  }

  onSeeAllClick(event: MouseEvent, rel: RelatedListController<any>): void {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
    event.preventDefault();
    rel.seeAll();
  }

  columnLabel(targetEntity: string, col: RecordRelatedColumnSpec): string {
    return lookupWordOverride(this.screens?.words as AnyWordsTable | undefined, `${targetEntity}.${col.field}.label`) ?? col.label;
  }

  renderRelatedCell(col: RecordRelatedColumnSpec, row: Readonly<Record<string, unknown>>): string {
    const val = row[col.field];
    return resolveRecordFieldValue(this.screens?.draw as never, col.view, val, { field: col.key, record: row }, col.currency).text;
  }

  actionFormType(action: RecordActionSpec): Type<unknown> | null {
    return typeof action.form === "function" ? (action.form as Type<unknown>) : null;
  }

  private lastAskingAction: RecordActionSpec | undefined;
  private lastAskingInputs: Record<string, unknown> = {};

  actionFormInputs(action: RecordActionSpec): Record<string, unknown> {
    if (!this.actions) return {};
    if (this.lastAskingAction === action) return this.lastAskingInputs;
    this.lastAskingAction = action;
    this.lastAskingInputs = {
      given: this.actions.givenFor(action),
      draft: false,
      submitLabel: this.actions.labelOf(action),
      onSubmit: (values: object) => this.actions!.submitForm(values),
    };
    return this.lastAskingInputs;
  }
}
