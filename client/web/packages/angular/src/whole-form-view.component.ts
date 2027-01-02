import { CommonModule } from "@angular/common";
import { Component, ElementRef, inject, Input, type OnChanges, type SimpleChanges } from "@angular/core";
import {
  formatFieldValue,
  slotValues,
  type EntityFetcher,
  type JsonNames,
  type ScreensConfig,
} from "@metaobjectsdev/runtime-web";
import { CurrencyInputComponent } from "./currency-input.component.js";
import { layoutFields, problemText, type WholeFormProblem } from "./form-guide.js";
import {
  ReferencePickerController,
  WholeFormController,
} from "./form.controller.js";

export interface WholeFormFieldNode {
  readonly kind: "field";
  readonly key: string;
  readonly field: string;
  readonly mode: "input" | "readOnly";
  readonly duplicateOfInput?: boolean | undefined;
  readonly view: string;
  readonly label: string;
  readonly fieldType?: string | undefined;
  readonly required?: boolean | undefined;
  readonly options?: readonly string[] | undefined;
  readonly currency?: { readonly currency: string; readonly locale: string } | undefined;
  readonly isArray?: boolean | undefined;
}

export interface WholeFormSectionNode {
  readonly kind: "section";
  readonly key: string;
  readonly title: string;
  readonly items: readonly WholeFormLayoutNode[];
}

export interface WholeFormJoinedSectionNode {
  readonly kind: "joinedSection";
  readonly key: string;
  readonly title: string;
  readonly fkField: string;
  readonly targetEntity: string;
  readonly entries: readonly WholeFormFieldNode[];
}

export type WholeFormLayoutNode =
  | WholeFormFieldNode
  | WholeFormSectionNode
  | WholeFormJoinedSectionNode;

export interface WholeFormLayout {
  readonly create: readonly WholeFormLayoutNode[];
  readonly update: readonly WholeFormLayoutNode[];
}

export interface WholeFormPickerMeta {
  readonly targetPath: string;
  readonly pkField: string;
  readonly choiceFields: readonly string[];
  readonly numericKey: boolean;
  readonly maxLimit?: number | undefined;
  readonly jsonNames?: JsonNames | undefined;
}

/**
 * Renders every visible control of a generated whole-form component (`WholeFormController`):
 * declared field inputs & read-only displays, dependent visibility/required markers, nested
 * sections (`sections` hook), joined record sections (§5.6 B), reference pickers, inline
 * field validation errors, draft-restored / 409 conflict / partial-save / refusal notices,
 * and submit control.
 */
@Component({
  selector: "mo-whole-form",
  standalone: true,
  imports: [CommonModule, CurrencyInputComponent],
  template: `
    <div *ngIf="controller.status() === 'loading'" role="status" class="metaobjects-form-loading">Loading…</div>
    <div *ngIf="controller.status() === 'none'" role="status" class="metaobjects-form-gone">
      {{ controller.word(entityName + '.update.gone', 'This record no longer exists.') }}
    </div>
    <div *ngIf="controller.status() === 'failed'" role="alert" class="metaobjects-form-failed">
      <span>{{ controller.state().main.refusal || 'Could not load.' }}</span>
      <button type="button" data-action="reload" (click)="controller.reload()">Try again</button>
    </div>

    <form *ngIf="controller.status() === 'ready'"
          novalidate
          class="metaobjects-form"
          [attr.data-mode]="controller.mode()"
          [attr.data-testid]="controller.testId('form') ?? null"
          (submit)="onFormSubmit($event)">
      <div *ngIf="controller.hasDraft() && controller.state().draftApplied" role="status" class="metaobjects-form-draft">
        <span>{{ controller.word(entityName + '.' + controller.mode() + '.draftRestored', 'Unsaved draft restored.') }}</span>
        <button type="button" data-action="discard-draft" (click)="controller.discardDraft()">Discard</button>
      </div>

      <div *ngIf="controller.conflict() as conf" role="alert" class="metaobjects-form-conflict">
        <p>{{ conf.message }}</p>
        <p *ngIf="controller.overwrites().length > 0" data-overwrites="true">
          Overwritten fields: {{ controller.overwrites().join(', ') }}
        </p>
        <button type="button" data-action="reload-conflict" (click)="controller.reload()">Reload</button>
        <button type="button" data-action="discard-conflict" (click)="controller.discardDraft()">Discard</button>
      </div>

      <div *ngIf="controller.partialSave() as ps" role="alert" class="metaobjects-form-partial">
        Saved: {{ ps.saved.join(', ') }}. Failed ({{ ps.failedLabel }}): {{ ps.message }}
      </div>

      <div *ngIf="controller.state().main.refusal && !controller.conflict()" role="alert" class="metaobjects-form-refusal">
        {{ controller.state().main.refusal }}
      </div>

      <ng-container *ngIf="controller.guided()">
        <div *ngIf="controller.problems().length > 0; else noProblems" role="alert" class="metaobjects-form-summary"
             [attr.data-testid]="controller.testId('summary') ?? null">
          <p>{{ controller.problemsTitle() }}</p>
          <ul class="metaobjects-form-problems">
            <li *ngFor="let problem of controller.problems(); trackBy: trackByName">
              <button type="button" [attr.data-problem]="problem.name"
                      [attr.data-testid]="controller.testId('summaryLink', problem.name) ?? null"
                      (click)="focusField(problem.name)">{{ textOf(problem) }}</button>
            </li>
          </ul>
        </div>
        <ng-template #noProblems>
          <p *ngIf="controller.unchanged() as unchanged" role="status" class="metaobjects-form-unchanged"
             [attr.data-testid]="controller.testId('summary') ?? null">{{ unchanged }}</p>
        </ng-template>
      </ng-container>

      <ng-container *ngTemplateOutlet="renderNodes; context: { $implicit: activeNodes() }"></ng-container>

      <div class="metaobjects-form-actions">
        <button type="submit" [disabled]="controller.isSaving()"
                [attr.data-testid]="controller.testId('save') ?? null">{{ effectiveSubmitLabel() }}</button>
        <button *ngIf="controller.cancel() as cancel" type="button" data-action="cancel" [disabled]="controller.isSaving()"
                [attr.data-testid]="controller.testId('cancel') ?? null"
                (click)="cancel()">{{ controller.cancelLabel() }}</button>
        <span *ngIf="controller.savedNotice() as done" role="status" class="metaobjects-form-saved">{{ done }}</span>
      </div>
    </form>

    <ng-template #renderNodes let-nodes>
      <ng-container *ngFor="let node of nodes; trackBy: trackByKey">
        <ng-container *ngIf="node.kind === 'field' && isFieldShown(node)">
          <div class="metaobjects-field"
               [attr.data-field]="node.key"
               [attr.data-readonly]="node.mode === 'readOnly' ? 'true' : null">
            <ng-container *ngIf="customField(node) as hookOut; else standardField">
              <label>{{ fieldLabel(node) }}</label>
              <span data-field-hook="true">{{ hookOut }}</span>
            </ng-container>
            <ng-template #standardField>
              <label [attr.for]="'mo-f-' + node.key">
                {{ fieldLabel(node) }}
                <span *ngIf="isFieldRequired(node)" aria-hidden="true">*</span>
                <span *ngIf="node.mode === 'input' && controller.optionalMark(isFieldRequired(node)) as mark" class="metaobjects-field-optional">{{ mark }}</span>
              </label>

              <output *ngIf="node.mode === 'readOnly'" [attr.id]="'mo-f-' + node.key" data-readonly-value="true">
                {{ displayReadOnly(node, controller.values()[node.field]) }}
              </output>

              <ng-container *ngIf="node.mode === 'input'">
                <ng-container *ngIf="pickerFor(node.field) as picker; else nonPickerInput">
                  <div class="metaobjects-picker" [attr.data-picker]="node.field">
                    <input [attr.id]="'mo-f-' + node.key"
                           type="search"
                           [attr.aria-describedby]="messageId(node)"
                           [attr.data-testid]="controller.testId('field', node.field) ?? null"
                           role="combobox"
                           [attr.aria-label]="fieldLabel(node)"
                           [attr.aria-invalid]="controller.errors()[node.field] ? 'true' : null"
                           [value]="picker.search()"
                           (input)="onPickerSearch(picker, $event)" />
                    <span *ngIf="picker.selectedLabel() as sel" data-picker-selected="true">{{ sel }}</span>
                    <button *ngIf="controller.values()[node.field] != null && controller.values()[node.field] !== ''"
                            type="button"
                            data-picker-clear="true"
                            (click)="clearPicker(node.field, picker)">Clear</button>
                    <p *ngIf="picker.labelError() as pErr" role="alert">{{ pErr }}</p>
                    <ul *ngIf="picker.options().length > 0" role="listbox">
                      <li *ngFor="let opt of picker.options()" role="option">
                        <button type="button" (click)="selectPicker(node.field, picker, opt.value, opt.label)">
                          {{ opt.label }}<span *ngIf="opt.detail"> — {{ opt.detail }}</span>
                        </button>
                      </li>
                    </ul>
                  </div>
                </ng-container>

                <ng-template #nonPickerInput>
                  <ng-container [ngSwitch]="controlKind(node)">
                    <mo-currency-input *ngSwitchCase="'currency'"
                                       [currency]="node.currency?.currency ?? 'USD'"
                                       [locale]="node.currency?.locale ?? 'en-US'"
                                       [required]="isFieldRequired(node)"
                                       [invalid]="marksParts() && controller.errors()[node.field] !== undefined"
                                       [describedBy]="messageId(node) ?? undefined"
                                       [testId]="controller.testId('field', node.field)"
                                       [valueCents]="asNumberOrNull(controller.values()[node.field])"
                                       (valueChange)="controller.setValue(node.field, $event)">
                    </mo-currency-input>

                    <input *ngSwitchCase="'checkbox'"
                           [attr.id]="'mo-f-' + node.key"
                           [attr.aria-describedby]="messageId(node)"
                           [attr.data-testid]="controller.testId('field', node.field) ?? null"
                           [attr.name]="node.field"
                           type="checkbox"
                           [checked]="controller.values()[node.field] === true"
                           (change)="controller.setValue(node.field, readChecked($event))" />

                    <select *ngSwitchCase="'tristate'"
                            [attr.id]="'mo-f-' + node.key"
                            [attr.aria-describedby]="messageId(node)"
                            [attr.data-testid]="controller.testId('field', node.field) ?? null"
                            [attr.name]="node.field"
                            [attr.aria-invalid]="controller.errors()[node.field] ? 'true' : null"
                            [value]="tristateValue(controller.values()[node.field])"
                            (change)="controller.setValue(node.field, parseTristate($event))">
                      <option value="">—</option>
                      <option value="true">Yes</option>
                      <option value="false">No</option>
                    </select>

                    <select *ngSwitchCase="'select'"
                            [attr.id]="'mo-f-' + node.key"
                            [attr.aria-describedby]="messageId(node)"
                            [attr.data-testid]="controller.testId('field', node.field) ?? null"
                            [attr.name]="node.field"
                            [required]="isFieldRequired(node)"
                            [attr.aria-invalid]="controller.errors()[node.field] ? 'true' : null"
                            [value]="asString(controller.values()[node.field])"
                            (change)="controller.setValue(node.field, readSelectValue($event))">
                      <option *ngIf="!isFieldRequired(node)" value="">—</option>
                      <option *ngFor="let opt of node.options ?? []" [value]="opt">{{ enumLabel(node.field, opt) }}</option>
                    </select>

                    <div *ngSwitchCase="'radio'" role="radiogroup" [attr.aria-label]="fieldLabel(node)"
                         [attr.aria-describedby]="messageId(node)"
                         [attr.data-testid]="controller.testId('field', node.field) ?? null">
                      <label *ngFor="let opt of node.options ?? []">
                        <input type="radio"
                               [attr.name]="node.field"
                               [value]="opt"
                               [checked]="controller.values()[node.field] === opt"
                               (change)="controller.setValue(node.field, opt)" />
                        {{ enumLabel(node.field, opt) }}
                      </label>
                    </div>

                    <textarea *ngSwitchCase="'textarea'"
                              [attr.id]="'mo-f-' + node.key"
                              [attr.aria-describedby]="messageId(node)"
                              [attr.data-testid]="controller.testId('field', node.field) ?? null"
                              [attr.name]="node.field"
                              [required]="isFieldRequired(node)"
                              [attr.aria-invalid]="controller.errors()[node.field] ? 'true' : null"
                              [value]="asString(controller.values()[node.field])"
                              (input)="controller.setValue(node.field, readText($event))"></textarea>

                    <input *ngSwitchDefault
                           [attr.id]="'mo-f-' + node.key"
                           [attr.aria-describedby]="messageId(node)"
                           [attr.data-testid]="controller.testId('field', node.field) ?? null"
                           [attr.name]="node.field"
                           [attr.type]="inputType(node)"
                           [required]="isFieldRequired(node)"
                           [attr.aria-invalid]="controller.errors()[node.field] ? 'true' : null"
                           [value]="asString(controller.values()[node.field])"
                           (input)="controller.setValue(node.field, readInputValue(node, $event))" />
                  </ng-container>
                </ng-template>
              </ng-container>

              <p *ngIf="controller.errors()[node.field] as err" role="alert" class="metaobjects-field-error" [attr.id]="messageId(node)">{{ err }}</p>
            </ng-template>
          </div>
        </ng-container>

        <fieldset *ngIf="node.kind === 'section'" [attr.data-section]="node.key" class="metaobjects-section">
          <legend>{{ sectionTitle(node) }}</legend>
          <ng-container *ngIf="customSection(node.key) as secOut; else sectionItems">
            <div data-section-hook="true">{{ secOut }}</div>
          </ng-container>
          <ng-template #sectionItems>
            <ng-container *ngTemplateOutlet="renderNodes; context: { $implicit: node.items }"></ng-container>
          </ng-template>
        </fieldset>

        <fieldset *ngIf="node.kind === 'joinedSection'" [attr.data-joined-section]="node.key" class="metaobjects-joined-section">
          <legend>{{ controller.joinedHeading(node.key) }}</legend>
          <ng-container *ngIf="joinedSlot(node.key) as jSlot">
            <p *ngIf="jSlot.status === 'loading'" role="status">Loading…</p>
            <p *ngIf="jSlot.status === 'none'" data-joined-none="true">None</p>
            <div *ngIf="jSlot.status === 'failed'" role="alert">
              <span>{{ jSlot.refusal || 'Could not load.' }}</span>
              <button type="button" (click)="controller.reloadJoined(node.key)">Try again</button>
            </div>
            <ng-container *ngIf="jSlot.status === 'ready'">
              <div *ngIf="jSlot.refusal" role="alert" class="metaobjects-joined-refusal">
                <span>{{ jSlot.refusal }}</span>
                <span *ngIf="jSlot.overwrites.length > 0"> ({{ jSlot.overwrites.join(', ') }})</span>
                <button *ngIf="jSlot.isConflict" type="button" (click)="controller.reloadJoined(node.key)">Reload</button>
              </div>
              <ng-container *ngFor="let entry of node.entries; trackBy: trackByKey">
                <div *ngIf="isJoinedFieldVisible(node.key, entry.field)"
                     class="metaobjects-field"
                     [attr.data-joined-field]="node.key + '.' + entry.key">
                  <label [attr.for]="'mo-jf-' + node.key + '-' + entry.key">{{ entry.label }}</label>
                  <output *ngIf="entry.mode === 'readOnly' || !controller.canEditJoined(node.key)"
                          data-readonly-value="true">
                    {{ displayReadOnly(entry, joinedValues(node.key)[entry.field]) }}
                  </output>
                  <input *ngIf="entry.mode === 'input' && controller.canEditJoined(node.key)"
                         [attr.id]="'mo-jf-' + node.key + '-' + entry.key"
                         [attr.name]="node.key + '.' + entry.field"
                         [attr.type]="inputType(entry)"
                         [attr.aria-invalid]="jSlot.errors[entry.field] ? 'true' : null"
                         [attr.aria-describedby]="joinedMessageId(node.key, entry)"
                         [attr.data-testid]="controller.testId('field', node.key + '.' + entry.field) ?? null"
                         [value]="asString(joinedValues(node.key)[entry.field])"
                         (input)="controller.setJoinedValue(node.key, entry.field, readInputValue(entry, $event))" />
                  <p *ngIf="jSlot.errors[entry.field] as jErr" role="alert" class="metaobjects-field-error" [attr.id]="joinedMessageId(node.key, entry)">{{ jErr }}</p>
                </div>
              </ng-container>
            </ng-container>
          </ng-container>
        </fieldset>
      </ng-container>
    </ng-template>
  `,
})
export class WholeFormViewComponent implements OnChanges {
  @Input() entityName = "";
  @Input() controller!: WholeFormController<any>;
  @Input() layout!: WholeFormLayout;
  @Input() pickers?: Readonly<Record<string, WholeFormPickerMeta>>;
  @Input() screens?: ScreensConfig<any>;
  @Input() fetcher?: EntityFetcher;
  @Input() fields?: Partial<Record<string, (ctx: unknown) => unknown>>;
  @Input() sections?: Partial<Record<string, (ctx: unknown) => unknown>>;
  @Input() submitLabel?: string;
  @Input() given?: Readonly<Record<string, unknown>>;
  @Input() hideGiven = false;

  private readonly pickerMap = new Map<string, ReferencePickerController>();
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  ngOnChanges(changes: SimpleChanges): void {
    if (changes["controller"] || changes["layout"]) this.controller.setLayout(this.layout);
    if (changes["pickers"] || changes["screens"] || changes["fetcher"] || changes["controller"]) {
      this.pickerMap.clear();
    }
  }

  trackByKey = (_: number, node: WholeFormLayoutNode): string => node.key;

  trackByName = (_: number, problem: WholeFormProblem): string => problem.name;

  textOf(problem: WholeFormProblem): string {
    return problemText(problem);
  }

  /** Whether controls are tied to their messages: a form that asks for none of it keeps its markup. */
  marksParts(): boolean {
    return this.controller.guided() || this.controller.testId("form") !== undefined;
  }

  /** The id of the message under a field, while it has one. */
  messageId(node: WholeFormFieldNode): string | null {
    return this.marksParts() && this.controller.errors()[node.field] !== undefined ? `mo-f-${node.key}-problem` : null;
  }

  joinedMessageId(section: string, entry: WholeFormFieldNode): string | null {
    const error = this.joinedSlot(section)?.errors[entry.field];
    return this.marksParts() && error !== undefined ? `mo-jf-${section}-${entry.key}-problem` : null;
  }

  /** Move the keyboard focus to a field named in the list of problems. */
  focusField(name: string): void {
    const field = Array.from(this.host.nativeElement.querySelectorAll<HTMLElement>("[data-field],[data-joined-field]")).find((el) => {
      const joined = el.getAttribute("data-joined-field");
      return joined !== null ? joined === this.joinedKeyOf(name) : this.nodeKeyOf(name) === el.getAttribute("data-field");
    });
    field?.querySelector<HTMLElement>("input:not([disabled]), select:not([disabled]), textarea:not([disabled]), button:not([disabled])")?.focus();
  }

  private nodeKeyOf(name: string): string | undefined {
    return layoutFields(this.layout, this.controller.mode()).main.find((n) => n.field === name && n.mode === "input")?.key;
  }

  /** `<section>.<field>` as the joined field's own element carries it: `<section>.<entry key>`. */
  private joinedKeyOf(name: string): string | undefined {
    for (const [section, entries] of Object.entries(layoutFields(this.layout, this.controller.mode()).joined)) {
      const entry = entries.find((e) => `${section}.${e.field}` === name && e.mode === "input");
      if (entry !== undefined) return `${section}.${entry.key}`;
    }
    return undefined;
  }

  activeNodes(): readonly WholeFormLayoutNode[] {
    if (!this.layout) return [];
    return this.controller.isEdit() ? this.layout.update : this.layout.create;
  }

  isFieldShown(node: WholeFormFieldNode): boolean {
    if (!this.controller.isVisible(node.field)) return false;
    if (this.hideGiven && this.given !== undefined && this.given[node.field] !== undefined) return false;
    return true;
  }

  isFieldRequired(node: WholeFormFieldNode): boolean {
    return node.required === true || this.controller.isRequired(node.field);
  }

  fieldLabel(node: WholeFormFieldNode): string {
    return this.controller.word(`${this.entityName}.${node.field}.label`, node.label);
  }

  sectionTitle(node: WholeFormSectionNode): string {
    return this.controller.word(`${this.entityName}.${node.key}.title`, node.title);
  }

  enumLabel(field: string, value: string): string {
    return this.controller.word(`${this.entityName}.${field}.${value}`, value);
  }

  effectiveSubmitLabel(): string {
    if (this.submitLabel) return this.submitLabel;
    return this.controller.word(`${this.entityName}.${this.controller.mode()}.submit`, "Save");
  }

  customField(node: WholeFormFieldNode): string | null {
    const fn = this.fields?.[node.key];
    if (!fn) return null;
    const out = fn({ field: node.field, value: this.controller.values()[node.field], values: this.controller.values() });
    return out == null ? "" : String(out);
  }

  customSection(key: string): string | null {
    const fn = this.sections?.[key];
    if (!fn) return null;
    const out = fn({ key, values: this.controller.values() });
    return out == null ? "" : String(out);
  }

  pickerFor(field: string): ReferencePickerController | undefined {
    const meta = this.pickers?.[field];
    if (!meta) return undefined;
    let ctrl = this.pickerMap.get(field);
    if (!ctrl) {
      ctrl = new ReferencePickerController({
        ...meta,
        isEdit: this.controller.isEdit(),
        screens: this.screens,
        fetcher: this.fetcher,
      });
      this.pickerMap.set(field, ctrl);
      const cur = this.controller.values()[field];
      if (cur != null && cur !== "") {
        const target = ctrl;
        queueMicrotask(() => { void target.setValue(cur); });
      }
    }
    return ctrl;
  }

  onPickerSearch(picker: ReferencePickerController, event: Event): void {
    void picker.setSearch(this.readText(event));
  }

  selectPicker(field: string, picker: ReferencePickerController, raw: string, label: string): void {
    const parsed = picker.parseSelection(raw);
    this.controller.setValue(field, parsed);
    picker.selectedLabel.set(label);
    picker.options.set([]);
  }

  clearPicker(field: string, picker: ReferencePickerController): void {
    this.controller.setValue(field, picker.parseSelection(""));
    picker.selectedLabel.set(undefined);
    picker.search.set("");
  }

  controlKind(node: WholeFormFieldNode): string {
    if (node.view === "currency" || node.fieldType === "currency") return "currency";
    if (node.view === "checkbox" || node.fieldType === "boolean") {
      return this.isFieldRequired(node) ? "checkbox" : "tristate";
    }
    if (node.view === "radio" && (node.options?.length ?? 0) > 0) return "radio";
    if (node.view === "select" || node.view === "dropdown" || (node.options?.length ?? 0) > 0) return "select";
    if (node.view === "textarea") return "textarea";
    return "input";
  }

  inputType(node: WholeFormFieldNode): string {
    if (node.view === "date" || node.fieldType === "date") return "date";
    if (node.view === "time" || node.fieldType === "time") return "time";
    if (node.view === "timestamp" || node.fieldType === "timestamp") return "datetime-local";
    if (node.view === "email") return "email";
    if (node.view === "url") return "url";
    if (node.fieldType === "decimal") return "text";
    if (node.view === "number" || node.fieldType === "number") return "number";
    return "text";
  }

  displayReadOnly(node: WholeFormFieldNode, value: unknown): string {
    if (value == null || value === "") return "";
    if (node.currency) return formatFieldValue("currency", value, node.currency).text;
    return formatFieldValue(node.view, value).text;
  }

  asString(value: unknown): string {
    return value == null ? "" : String(value);
  }

  asNumberOrNull(value: unknown): number | null {
    return typeof value === "number" && Number.isFinite(value) ? value : null;
  }

  readText(event: Event): string {
    return (event.target as HTMLInputElement | HTMLTextAreaElement | null)?.value ?? "";
  }

  readChecked(event: Event): boolean {
    return Boolean((event.target as HTMLInputElement | null)?.checked);
  }

  readSelectValue(event: Event): string | null | undefined {
    const val = (event.target as HTMLSelectElement | null)?.value ?? "";
    if (val === "") return this.controller.isEdit() ? null : undefined;
    return val;
  }

  tristateValue(value: unknown): string {
    return value === true ? "true" : value === false ? "false" : "";
  }

  parseTristate(event: Event): boolean | null | undefined {
    const raw = (event.target as HTMLSelectElement | null)?.value ?? "";
    if (raw === "") return this.controller.isEdit() ? null : undefined;
    return raw === "true";
  }

  readInputValue(node: WholeFormFieldNode, event: Event): unknown {
    const raw = this.readText(event);
    if (this.inputType(node) === "number") {
      if (raw === "") return this.controller.isEdit() ? null : undefined;
      const n = Number(raw);
      return Number.isNaN(n) ? raw : n;
    }
    return raw;
  }

  joinedSlot(key: string) {
    return this.controller.state().joined[key];
  }

  joinedValues(key: string): Record<string, unknown> {
    const slot = this.joinedSlot(key);
    return slot ? slotValues(slot) : {};
  }

  isJoinedFieldVisible(key: string, field: string): boolean {
    return !this.controller.joinedDependent(key).hidden.has(field);
  }

  onFormSubmit(event: Event): void {
    event.preventDefault();
    void this.controller.submit();
  }
}
