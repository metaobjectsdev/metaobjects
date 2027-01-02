import { computed, signal } from "@angular/core";
import {
  applyDraft, buildIfMatchHeaders, edit, encodeRecordKey, evaluateDependentFields,
  extractListRows, extractServerFormError, forgetSaved, formatChoiceLabel, formatChoiceOption, formSentence, formTestId,
  hasFormDraft, isFormDirty, isSlotDirty, jsonFetcher, lookupWordOverride, mergeFormDefaults, openSlot,
  parseStoredDraft, partStateFromError, patchOf, rebase, recordsChanged, runSave, saved,
  slotValues, stripHiddenDependentValues, toStoredDraft,
  type AnyWordsTable, type DependentFieldRule, type EntityFetcher, type FormDraftAdapter,
  type FormState, type FormTestIdPart, type JsonNames, type RecordSlot, type SaveRequest, type SaveRun, type ScreensConfig,
  type ServerFormError, type UiChoiceOption,
} from "@metaobjectsdev/runtime-web";
import {
  guidedCheckMessage, layoutFields, listProblems,
  type FormFieldFacts, type WholeFormGuideOptions, type WholeFormProblem,
} from "./form-guide.js";
import { resolveAngularFetcher } from "./screens.js";
import type { WholeFormLayout } from "./whole-form-view.component.js";

export interface WholeFormCheck {
  readonly kind: "required" | "minLength" | "maxLength" | "regex" | "numMin" | "numMax" | "arrMin" | "arrMax";
  readonly fieldName: string;
  readonly nonEmptyString?: boolean | undefined;
  readonly value?: number | undefined;
  readonly pattern?: string | undefined;
  readonly message: string;
}

export interface JoinedSectionDescriptor {
  readonly key: string; readonly relationship: string; readonly fkField: string;
  readonly targetEntity: string; readonly targetPath: string; readonly targetPkField: string;
  readonly targetJsonNames?: JsonNames | undefined;
  readonly targetChoiceFields: readonly string[]; readonly targetLockField?: string | undefined;
  readonly targetUpdatePermission: string; readonly title: string;
  readonly editableFields: readonly string[]; readonly blankFields: readonly string[];
  readonly checks?: readonly WholeFormCheck[] | undefined;
  readonly dependentRules?: readonly DependentFieldRule[] | undefined;
}

export interface WholeFormDescriptor {
  readonly entityName: string; readonly entityPath?: string | undefined; readonly pkField?: string | undefined;
  /** The names table of what this address serves, when a field of it has a JSON name of its own. */
  readonly jsonNames?: JsonNames | undefined;
  readonly lockField?: string | undefined; readonly editable: boolean;
  readonly fieldTypes?: Readonly<Record<string, "number" | "boolean">> | undefined;
  readonly modelDefaults?: Readonly<Record<string, unknown>> | undefined;
  readonly dependentRules?: readonly DependentFieldRule[] | undefined;
  readonly createEditableFields: readonly string[]; readonly updateEditableFields: readonly string[];
  /** Fields the server owns: a create never sends them, whatever value the form was seeded with. */
  readonly createOmittedFields?: readonly string[] | undefined;
  readonly createBlankFields: readonly string[]; readonly updateBlankFields: readonly string[];
  readonly createChecks?: readonly WholeFormCheck[] | undefined; readonly updateChecks?: readonly WholeFormCheck[] | undefined;
  readonly joinedSections?: readonly JoinedSectionDescriptor[] | undefined;
  /** Whether this form guides the person filling it in, unless the page or `screens.form` says. */
  readonly guided?: boolean | undefined;
}

export interface WholeFormControllerOptions<TRow = Record<string, unknown>> extends WholeFormGuideOptions {
  readonly mode?: "create" | "update" | undefined; readonly id?: string | number | undefined;
  readonly defaultValues?: Partial<TRow> | undefined; readonly parent?: Partial<TRow> | undefined;
  readonly initialValues?: Partial<TRow> | undefined; readonly given?: Partial<TRow> | undefined;
  readonly onSubmit?: ((values: Partial<TRow>) => unknown) | undefined;
  readonly onDone?: ((savedRecord: TRow) => void) | undefined;
  readonly onReload?: (() => Promise<Partial<TRow> | undefined> | Partial<TRow> | undefined) | undefined;
  readonly draft?: FormDraftAdapter | false | undefined; readonly draftKey?: string | undefined;
  readonly warnUnsaved?: boolean | undefined; readonly screens?: ScreensConfig<any> | undefined;
  readonly words?: AnyWordsTable | undefined; readonly fetcher?: EntityFetcher | undefined;
  readonly joinedValues?: Readonly<Record<string, Readonly<Record<string, unknown>> | null | undefined>> | undefined;
  readonly canUpdateJoined?: Readonly<Record<string, boolean | undefined>> | undefined;
}

export interface PartialSaveSummary {
  readonly saved: readonly string[]; readonly failedKey: string; readonly failedLabel: string;
  readonly message: string; readonly isConflict: boolean;
}

const toIdStr = (v: unknown): string | undefined => (v == null || v === "" ? undefined : String(v));

function coerceTypedValues(
  fieldTypes: Readonly<Record<string, "number" | "boolean">> | undefined,
  values: Readonly<Record<string, unknown>> | undefined,
): Record<string, unknown> | undefined {
  if (values === undefined) return undefined;
  if (fieldTypes === undefined) return { ...values };
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(values)) {
    const kind = fieldTypes[k];
    if (kind === "number" && typeof v === "string") {
      if (v.trim() === "") continue;
      const n = Number(v);
      out[k] = Number.isNaN(n) ? v : n;
    } else if (kind === "boolean" && typeof v === "string") {
      const trimmed = v.trim();
      if (trimmed === "") continue;
      const lower = trimmed.toLowerCase();
      out[k] = lower === "true" || lower === "1" ? true : lower === "false" || lower === "0" ? false : v;
    } else {
      out[k] = v;
    }
  }
  return out;
}

function runChecks(values: Readonly<Record<string, unknown>>, checks: readonly WholeFormCheck[], hidden: ReadonlySet<string>, req: ReadonlySet<string>, facts?: FormFieldFacts): Record<string, string> {
  const errors: Record<string, string> = {};
  const say = (field: string, plain: string, check?: WholeFormCheck): string => facts === undefined ? plain : guidedCheckMessage(facts, field, values, check);
  for (const f of req) if (!hidden.has(f) && (values[f] == null || values[f] === "")) errors[f] = say(f, "Required");
  for (const c of checks) {
    if (hidden.has(c.fieldName) || errors[c.fieldName] !== undefined) continue;
    const v = values[c.fieldName];
    if (c.kind === "required") { if (v == null || (c.nonEmptyString !== false && v === "")) errors[c.fieldName] = say(c.fieldName, c.message, c); continue; }
    if (v == null || v === "") continue;
    if ((c.kind === "minLength" && typeof v === "string" && c.value !== undefined && v.length < c.value)
      || (c.kind === "maxLength" && typeof v === "string" && c.value !== undefined && v.length > c.value)
      || (c.kind === "regex" && typeof v === "string" && c.pattern !== undefined && !new RegExp(c.pattern).test(v))
      || (c.kind === "numMin" && typeof v === "number" && c.value !== undefined && v < c.value)
      || (c.kind === "numMax" && typeof v === "number" && c.value !== undefined && v > c.value)
      || (c.kind === "arrMin" && Array.isArray(v) && c.value !== undefined && v.length < c.value)
      || (c.kind === "arrMax" && Array.isArray(v) && c.value !== undefined && v.length > c.value)) {
      errors[c.fieldName] = say(c.fieldName, c.message, c);
    }
  }
  return errors;
}

/** Signal-based whole-form controller mirroring React's `useWholeEntityForm` via `runtime-web`. */
export class WholeFormController<TRow extends object = Record<string, unknown>> {
  private opts: WholeFormControllerOptions<TRow>;
  private destroyed = false;
  private saving = false;
  private createdSinceLastEdit = false;
  private nextToken = 1;
  private lastSaved: Readonly<Record<string, unknown>> | undefined;

  readonly screensSig = signal<ScreensConfig<any> | undefined>(undefined);
  readonly wordsSig = signal<AnyWordsTable | undefined>(undefined);
  readonly state = signal<FormState>({ identity: "", main: openSlot(undefined, {}), joined: {}, draftApplied: false, save: { phase: "idle", saved: [] } });
  readonly lastError = signal<ServerFormError | undefined>(undefined);
  readonly partialSave = signal<PartialSaveSummary | undefined>(undefined);
  readonly savedTick = signal(0);
  private readonly modeSig = signal<"create" | "update">("create");
  private readonly guideSig = signal<WholeFormGuideOptions>({});
  private readonly layoutSig = signal<WholeFormLayout | undefined>(undefined);
  /** The state a guided edit was submitted in with nothing changed; any later edit ends the answer. */
  private readonly unchangedAt = signal<FormState | undefined>(undefined);

  readonly mode = this.modeSig.asReadonly();
  readonly isEdit = computed(() => this.mode() === "update");
  readonly status = computed(() => this.state().main.status);
  readonly values = computed(() => slotValues(this.state().main));
  readonly record = computed(() => this.state().main.baseline ?? undefined);
  readonly errors = computed(() => this.state().main.errors);
  readonly overwrites = computed(() => this.state().main.overwrites);
  readonly isDirty = computed(() => isFormDirty(this.state()));
  readonly hasDraft = computed(() => hasFormDraft(this.state()));
  readonly isSaving = computed(() => this.state().save.phase === "saving");
  readonly conflict = computed(() => { const m = this.state().main; return m.isConflict && m.refusal !== undefined ? { code: "stale_write", message: m.refusal } : undefined; });
  readonly dependent = computed(() => evaluateDependentFields(this.desc.dependentRules ?? [], this.values()));
  readonly hiddenFields = computed(() => this.dependent().hidden);
  readonly requiredFields = computed(() => this.dependent().required);
  readonly savedNotice = computed(() => this.savedTick() === 0 ? undefined : this.optionalWord(`${this.desc.entityName}.${this.mode()}.done`, this.lastSaved));

  readonly guided = computed(() => this.guideSig().guided ?? this.screensSig()?.form?.guided ?? this.desc.guided ?? false);
  /** Every field that needs a fix, in the form's order. */
  readonly problems = computed((): readonly WholeFormProblem[] => {
    const s = this.state();
    const out = listProblems(this.mainFacts(), s.main.errors, slotValues(s.main));
    for (const sec of this.desc.joinedSections ?? []) {
      const slot = s.joined[sec.key];
      if (slot !== undefined) out.push(...listProblems(this.joinedFacts(sec), slot.errors, slotValues(slot), `${sec.key}.`));
    }
    return out;
  });
  readonly problemsTitle = computed(() => this.sentence("problems", this.problems().length));
  /** Set when a guided form was submitted with nothing changed: nothing was sent. */
  readonly unchanged = computed(() => {
    const at = this.unchangedAt();
    const s = this.state();
    return at !== undefined && at.main === s.main && at.joined === s.joined ? this.sentence("unchanged") : undefined;
  });
  readonly cancelLabel = computed(() => this.sentence("cancel"));
  /** The page's `onCancel`. */
  readonly cancel = computed(() => this.guideSig().onCancel);

  constructor(private readonly desc: WholeFormDescriptor, opts: WholeFormControllerOptions<TRow> = {}) {
    this.opts = opts;
    this.screensSig.set(opts.screens); this.wordsSig.set(opts.words);
    this.open(opts);
  }

  private words = (): AnyWordsTable | undefined => this.wordsSig() ?? (this.screensSig()?.words as AnyWordsTable | undefined);
  private fetcher = (): EntityFetcher | undefined => this.opts.fetcher ?? resolveAngularFetcher(this.screensSig());
  private draft = (): FormDraftAdapter | undefined => this.opts.draft === false ? undefined : (this.opts.draft ?? this.screensSig()?.form?.draft);
  private draftKey = (): string => this.opts.draftKey ?? (this.state().main.id !== undefined ? `${this.desc.entityName}:update:${this.state().main.id}` : `${this.desc.entityName}:${this.mode()}`);

  private sentence = (slot: "problems" | "unchanged" | "cancel" | "optional", count?: number): string =>
    formSentence(slot, { entity: this.desc.entityName, mode: this.mode(), words: this.words() }, count);

  private mainFacts(): FormFieldFacts {
    const mode = this.mode();
    return { entity: this.desc.entityName, mode, fields: layoutFields(this.layoutSig(), mode).main, words: this.words(), labelsFromWords: true };
  }

  private joinedFacts(sec: JoinedSectionDescriptor): FormFieldFacts {
    const fields = layoutFields(this.layoutSig(), this.mode()).joined[sec.key] ?? [];
    return { entity: sec.targetEntity, mode: "update", fields, words: this.words(), labelsFromWords: false };
  }

  /** Change what guides the person filling in the form, without opening the record again. */
  setGuide(options: WholeFormGuideOptions): void {
    const { guided, testId, optionalMark, onCancel } = options;
    this.guideSig.set({ guided, testId, optionalMark, onCancel });
  }
  /** The layout the form is drawn from: where the labels in its messages come from. */
  setLayout(layout: WholeFormLayout | undefined): void { this.layoutSig.set(layout); }
  /** The id a test finds a part by, when `testId` is set. */
  testId(part: FormTestIdPart["part"], name?: string): string | undefined {
    return formTestId(this.guideSig().testId ?? this.screensSig()?.form?.testId, { entity: this.desc.entityName, mode: this.mode(), part, name });
  }
  /** The word beside a field that may be left empty, when the app asked for one. */
  optionalMark(required: boolean): string | undefined {
    return !required && (this.guideSig().optionalMark ?? this.screensSig()?.form?.optionalMark ?? false) ? this.sentence("optional") : undefined;
  }

  get warnUnsaved(): boolean { return this.opts.warnUnsaved ?? this.screensSig()?.form?.warnUnsaved ?? false; }
  setWords(words: AnyWordsTable | undefined): void { this.wordsSig.set(words); }
  word(key: string, fallback: string, rec?: unknown): string { return lookupWordOverride(this.words(), key, rec ?? this.values()) ?? fallback; }
  optionalWord(key: string, rec?: unknown): string | undefined { return lookupWordOverride(this.words(), key, rec ?? this.values()); }
  isVisible(field: string): boolean { return !this.hiddenFields().has(field); }
  isRequired(field: string): boolean { return this.requiredFields().has(field); }

  canEditJoined(key: string): boolean {
    const ov = this.opts.canUpdateJoined?.[key];
    if (ov !== undefined) return ov;
    const sec = this.desc.joinedSections?.find((s) => s.key === key);
    const can = this.screensSig()?.can as ((p: string) => boolean) | undefined;
    return sec !== undefined && (can === undefined || can(sec.targetUpdatePermission));
  }

  joinedHeading(key: string): string {
    const sec = this.desc.joinedSections?.find((s) => s.key === key);
    const slot = this.state().joined[key];
    return !sec ? key : (slot?.baseline ? formatChoiceLabel(slot.baseline, sec.targetPkField, sec.targetChoiceFields) || sec.title : sec.title);
  }

  joinedDependent(key: string) {
    const sec = this.desc.joinedSections?.find((s) => s.key === key);
    const slot = this.state().joined[key];
    return evaluateDependentFields(sec?.dependentRules ?? [], slot ? slotValues(slot) : {});
  }

  private mergedInitial(opts: WholeFormControllerOptions<TRow>): Record<string, unknown> | undefined {
    if (opts.initialValues === undefined && opts.given === undefined) return undefined;
    return coerceTypedValues(this.desc.fieldTypes, {
      ...(opts.initialValues as Record<string, unknown> | undefined),
      ...(opts.given as Record<string, unknown> | undefined),
    });
  }

  private createDefaults(opts: WholeFormControllerOptions<TRow>): Record<string, unknown> {
    const boolDefaults: Record<string, unknown> = {};
    if (this.desc.fieldTypes !== undefined && this.desc.createChecks !== undefined) {
      const editable = new Set(this.desc.createEditableFields);
      for (const check of this.desc.createChecks) {
        if (check.kind === "required" && editable.has(check.fieldName) && this.desc.fieldTypes[check.fieldName] === "boolean") {
          boolDefaults[check.fieldName] = false;
        }
      }
    }
    const defaults = Object.keys(boolDefaults).length > 0
      ? { ...boolDefaults, ...this.desc.modelDefaults }
      : this.desc.modelDefaults;
    return mergeFormDefaults(
      defaults,
      coerceTypedValues(this.desc.fieldTypes, opts.parent as Record<string, unknown> | undefined),
      this.mergedInitial(opts),
    );
  }

  open(opts: WholeFormControllerOptions<TRow>): void {
    this.opts = opts;
    this.setGuide(opts);
    this.unchangedAt.set(undefined);
    this.createdSinceLastEdit = false;
    this.screensSig.set(opts.screens ?? this.screensSig()); this.wordsSig.set(opts.words ?? this.wordsSig());
    const mode = !this.desc.editable ? "create" : (opts.mode ?? (opts.id !== undefined || opts.defaultValues !== undefined ? "update" : "create"));
    this.modeSig.set(mode);
    const pk = this.desc.pkField ?? "id";
    const idStr = mode === "update" ? toIdStr(opts.id ?? (opts.defaultValues as Record<string, unknown> | undefined)?.[pk]) : undefined;
    const identity = `${this.desc.entityName}:${mode}:${idStr ?? ""}`;
    const adapter = this.draft();
    const dKey = opts.draftKey ?? (idStr !== undefined ? `${this.desc.entityName}:update:${idStr}` : `${this.desc.entityName}:${mode}`);
    const rawDraft = adapter?.load(dKey);
    const stored = parseStoredDraft(rawDraft);
    if (rawDraft !== undefined && stored === undefined) adapter?.clear(dKey);

    const starting = this.mergedInitial(opts);
    let mainSlot: RecordSlot;
    let draftApplied = false;
    if (mode === "create") {
      mainSlot = openSlot(undefined, this.createDefaults(opts), this.nextToken++);
    } else if (opts.defaultValues !== undefined) {
      mainSlot = openSlot(idStr, opts.defaultValues as Record<string, unknown>, this.nextToken++);
      if (starting !== undefined) mainSlot = edit(mainSlot, { ...slotValues(mainSlot), ...starting }, this.desc.updateEditableFields);
    } else {
      mainSlot = openSlot(idStr, undefined, this.nextToken++);
    }
    if (stored?.main !== undefined && stored.main.id === idStr) {
      mainSlot = applyDraft(mainSlot, stored.main);
      if (mainSlot.status === "ready" && Object.keys(mainSlot.edits).length > 0) draftApplied = true;
    }

    const joined: Record<string, RecordSlot> = {};
    if (mode === "update") {
      for (const sec of this.desc.joinedSections ?? []) {
        const pre = opts.joinedValues?.[sec.key];
        const fkId = toIdStr(slotValues(mainSlot)[sec.fkField] ?? (pre ? pre[sec.targetPkField] : undefined));
        let slot = pre !== undefined ? openSlot(fkId, pre, this.nextToken++) : openSlot(fkId, undefined, this.nextToken++);
        const draft = stored?.joined?.[sec.key];
        if (draft !== undefined) {
          slot = mainSlot.status === "loading" && pre === undefined ? { ...slot, pendingDraft: draft } : applyDraft(slot, draft);
          if (slot.status === "ready" && Object.keys(slot.edits).length > 0) draftApplied = true;
        }
        joined[sec.key] = slot;
      }
    }
    this.lastError.set(undefined); this.partialSave.set(undefined); this.savedTick.set(0);
    this.state.set({ identity, main: mainSlot, joined, draftApplied, save: { phase: "idle", saved: [] } });
    this.persistDraft();
    if (mode === "update" && mainSlot.status === "loading" && idStr !== undefined) void this.fetchSlot(identity, "main", `${this.desc.entityPath}/${encodeRecordKey(idStr)}`, idStr, mainSlot.token, false);
    if (mode === "update") {
      for (const sec of this.desc.joinedSections ?? []) {
        const j = joined[sec.key];
        if (j?.status === "loading" && j.id !== undefined) void this.fetchSlot(identity, sec.key, `${sec.targetPath}/${encodeRecordKey(j.id)}`, j.id, j.token, false);
      }
    }
  }

  private persistDraft(): void {
    const adapter = this.draft();
    if (!adapter) return;
    const data = toStoredDraft(this.state());
    if (data === undefined) adapter.clear(this.draftKey()); else adapter.save(this.draftKey(), data as unknown as Record<string, unknown>);
  }

  private async fetchSlot(identity: string, slotKey: string, url: string, id: string, token: number, isReload: boolean): Promise<void> {
    const fetcher = this.fetcher();
    const isMain = slotKey === "main";
    const names = isMain ? this.desc.jsonNames : this.desc.joinedSections?.find((sec) => sec.key === slotKey)?.targetJsonNames;
    if (fetcher === undefined && !(isMain && isReload && this.opts.onReload)) {
      this.patch(identity, (s) => {
        const cur = isMain ? s.main : s.joined[slotKey];
        if (!cur || cur.token !== token) return s;
        const next: RecordSlot = { ...cur, status: "failed", baseline: null, refusal: "No fetcher configured." };
        return isMain ? { ...s, main: next } : { ...s, joined: { ...s.joined, [slotKey]: next } };
      });
      return;
    }
    try {
      const fresh = isMain && isReload && this.opts.onReload ? await this.opts.onReload() : await jsonFetcher(fetcher!, names)<Record<string, unknown>>(url);
      if (this.destroyed || !fresh || typeof fresh !== "object") return;
      this.patch(identity, (s) => {
        const cur = isMain ? s.main : s.joined[slotKey];
        if (!cur || cur.token !== token) return s;
        const hadPending = cur.pendingDraft !== undefined;
        let nextSlot = rebase(cur, fresh as Record<string, unknown>);
        const starting = isMain && !isReload ? this.mergedInitial(this.opts) : undefined;
        if (starting !== undefined && Object.keys(nextSlot.edits).length === 0) {
          nextSlot = edit(nextSlot, { ...slotValues(nextSlot), ...starting }, this.desc.updateEditableFields);
        }
        const draftApplied = s.draftApplied || (hadPending && Object.keys(nextSlot.edits).length > 0);
        if (!isMain) return { ...s, joined: { ...s.joined, [slotKey]: nextSlot }, draftApplied };
        const nextJoined = { ...s.joined };
        if (!isReload) {
          for (const sec of this.desc.joinedSections ?? []) {
            const jCur = nextJoined[sec.key];
            if (jCur?.status === "ready") continue;
            const fkId = toIdStr(slotValues(nextSlot)[sec.fkField]);
            if (fkId !== jCur?.id || jCur?.status === "none") {
              const reopened = openSlot(fkId, undefined, this.nextToken++);
              nextJoined[sec.key] = jCur?.pendingDraft ? applyDraft(reopened, jCur.pendingDraft) : reopened;
              if (nextJoined[sec.key]!.status === "loading" && fkId !== undefined) void this.fetchSlot(identity, sec.key, `${sec.targetPath}/${encodeRecordKey(fkId)}`, fkId, nextJoined[sec.key]!.token, false);
            }
          }
        }
        return { ...s, main: nextSlot, joined: nextJoined, draftApplied };
      });
      this.persistDraft();
    } catch (raw) {
      if (this.destroyed) return;
      const ps = partStateFromError(raw);
      this.patch(identity, (s) => {
        const cur = isMain ? s.main : s.joined[slotKey];
        if (!cur || cur.token !== token) return s;
        const next: RecordSlot = isReload
          ? { ...cur, refusal: ps.message ?? "Could not reload." }
          : ps.status === "gone"
            ? { ...openSlot(id, null, token), pendingDraft: undefined }
            : { ...cur, status: "failed", baseline: null, refusal: ps.message ?? "Could not load." };
        return isMain ? { ...s, main: next } : { ...s, joined: { ...s.joined, [slotKey]: next } };
      });
    }
  }

  private patch(identity: string, fn: (s: FormState) => FormState): void {
    const cur = this.state();
    if (cur.identity === identity) this.state.set(fn(cur));
  }

  setValue(field: string, value: unknown): void {
    this.createdSinceLastEdit = false;
    const s = this.state();
    const editable = this.isEdit() ? this.desc.updateEditableFields : this.desc.createEditableFields;
    const nextMain = edit(s.main, { ...slotValues(s.main), [field]: value }, editable);
    const nextJoined = { ...s.joined };
    if (this.isEdit()) {
      for (const sec of this.desc.joinedSections ?? []) {
        if (sec.fkField !== field) continue;
        const fkId = toIdStr(value);
        if (fkId !== s.joined[sec.key]?.id) {
          const reopened = openSlot(fkId, undefined, this.nextToken++);
          nextJoined[sec.key] = reopened;
          if (reopened.status === "loading" && fkId !== undefined) void this.fetchSlot(s.identity, sec.key, `${sec.targetPath}/${encodeRecordKey(fkId)}`, fkId, reopened.token, false);
        }
      }
    }
    this.state.set({ ...s, main: nextMain, joined: nextJoined });
    this.persistDraft();
  }

  setJoinedValue(key: string, field: string, value: unknown): void {
    const sec = this.desc.joinedSections?.find((j) => j.key === key);
    const s = this.state();
    const cur = s.joined[key];
    if (!sec || !cur || cur.status !== "ready" || !this.canEditJoined(key)) return;
    const edited = edit(cur, { ...slotValues(cur), [field]: value }, sec.editableFields);
    this.state.set({ ...s, joined: { ...s.joined, [key]: { ...edited, refusal: cur.isConflict ? cur.refusal : undefined } } });
    this.persistDraft();
  }

  async reload(): Promise<void> {
    if (this.saving || this.isSaving()) return;
    const s = this.state();
    if (s.main.id === undefined && !this.opts.onReload) return;
    const token = this.nextToken++;
    this.state.set({ ...s, main: { ...s.main, token } });
    await this.fetchSlot(s.identity, "main", `${this.desc.entityPath}/${encodeRecordKey(s.main.id ?? "")}`, s.main.id ?? "", token, true);
  }

  async reloadJoined(key: string): Promise<void> {
    if (this.saving || this.isSaving()) return;
    const sec = this.desc.joinedSections?.find((j) => j.key === key);
    const s = this.state();
    const cur = s.joined[key];
    if (!sec || !cur?.id) return;
    const token = this.nextToken++;
    this.state.set({ ...s, joined: { ...s.joined, [key]: { ...cur, token } } });
    await this.fetchSlot(s.identity, key, `${sec.targetPath}/${encodeRecordKey(cur.id)}`, cur.id, token, true);
  }

  discardDraft(): void {
    if (this.saving || this.isSaving()) return;
    this.draft()?.clear(this.draftKey());
    const s = this.state();
    const clear = (slot: RecordSlot): RecordSlot => ({
      ...slot, edits: {}, overwrites: [], errors: {}, refusal: undefined, isConflict: false, pendingDraft: undefined,
    });
    this.lastError.set(undefined);
    this.partialSave.set(undefined);
    this.savedTick.set(0);
    this.state.set({ ...s, main: clear(s.main), joined: Object.fromEntries(Object.entries(s.joined).map(([k, v]) => [k, clear(v)])), draftApplied: false });
  }

  async submit(): Promise<boolean> {
    if (this.saving || this.isSaving() || this.state().main.status !== "ready") return false;
    const s = this.state();
    const isEdit = this.isEdit();
    if (!isEdit && this.createdSinceLastEdit && Object.keys(s.main.edits).length === 0) return false;
    const editable = isEdit ? this.desc.updateEditableFields : this.desc.createEditableFields;
    const blanks = isEdit ? this.desc.updateBlankFields : this.desc.createBlankFields;
    const vals = slotValues(s.main);
    const dep = evaluateDependentFields(this.desc.dependentRules ?? [], vals);
    const cleanMain = stripHiddenDependentValues(vals, dep.hidden, isEdit, s.main.baseline ?? undefined);
    const mainErrs = runChecks(cleanMain, isEdit ? (this.desc.updateChecks ?? []) : (this.desc.createChecks ?? []), dep.hidden, dep.required, this.guided() ? this.mainFacts() : undefined);
    const joinedErrs: Record<string, Record<string, string>> = {};
    for (const sec of this.desc.joinedSections ?? []) {
      const slot = s.joined[sec.key];
      if (!slot || slot.status !== "ready" || !this.canEditJoined(sec.key) || !isSlotDirty(slot)) continue;
      const jVals = slotValues(slot);
      const jDep = evaluateDependentFields(sec.dependentRules ?? [], jVals);
      const e = runChecks(stripHiddenDependentValues(jVals, jDep.hidden, true, slot.baseline ?? undefined), sec.checks ?? [], jDep.hidden, jDep.required, this.guided() ? this.joinedFacts(sec) : undefined);
      if (Object.keys(e).length > 0) joinedErrs[sec.key] = e;
    }
    if (Object.keys(mainErrs).length > 0 || Object.keys(joinedErrs).length > 0) {
      const nextJoined = { ...s.joined };
      for (const [k, e] of Object.entries(joinedErrs)) nextJoined[k] = { ...nextJoined[k]!, errors: e };
      this.state.set({ ...s, main: { ...s.main, errors: mainErrs }, joined: nextJoined });
      return false;
    }

    const fetcher = this.fetcher();
    const mainPatch = patchOf(s.main, cleanMain, { editableFields: editable, blankFields: blanks, dependentRules: this.desc.dependentRules, isEdit });
    if (!isEdit) for (const field of this.desc.createOmittedFields ?? []) delete mainPatch[field];
    const requests: SaveRequest[] = [];
    if (!isEdit || Object.keys(mainPatch).length > 0) {
      const failMain = (msg: string): false => {
        const err = extractServerFormError(new Error(msg), { entity: this.desc.entityName, action: this.mode(), words: this.words(), record: vals });
        this.lastError.set(err); this.state.set({ ...s, main: { ...s.main, refusal: err.message } }); return false;
      };
      if (isEdit && s.main.id === undefined && !this.opts.onSubmit) return failMain("Cannot update without a record id.");
      if (!this.opts.onSubmit && (fetcher === undefined || this.desc.entityPath === undefined)) return failMain("No submit handler or fetcher configured.");
      const lockVal = this.desc.lockField ? s.main.baseline?.[this.desc.lockField] : undefined;
      const capSubmit = this.opts.onSubmit;
      requests.push({
        slot: "main", id: s.main.id, typed: { ...s.main.edits }, replaces: capSubmit === undefined, patch: mainPatch, record: vals,
        send: async () => capSubmit
          ? await capSubmit(mainPatch as Partial<TRow>)
          : await jsonFetcher(fetcher!, this.desc.jsonNames)(isEdit ? `${this.desc.entityPath}/${encodeRecordKey(s.main.id!)}` : this.desc.entityPath!, {
              method: isEdit ? "PATCH" : "POST", headers: buildIfMatchHeaders(isEdit ? lockVal : undefined), body: JSON.stringify(mainPatch),
            }),
      });
    }
    if (isEdit) {
      for (const sec of this.desc.joinedSections ?? []) {
        const slot = s.joined[sec.key];
        if (!slot || slot.status !== "ready" || slot.id === undefined || !this.canEditJoined(sec.key)) continue;
        const jVals = slotValues(slot);
        const jPatch = patchOf(slot, jVals, { editableFields: sec.editableFields, blankFields: sec.blankFields, dependentRules: sec.dependentRules, isEdit: true });
        if (Object.keys(jPatch).length === 0) continue;
        const lockVal = sec.targetLockField ? slot.baseline?.[sec.targetLockField] : undefined;
        const targetId = slot.id;
        requests.push({
          slot: sec.key, id: targetId, typed: { ...slot.edits }, replaces: true, patch: jPatch, record: jVals,
          heading: this.joinedHeading(sec.key), targetEntity: sec.targetEntity,
          send: async () => {
            if (!fetcher) throw new Error("No fetcher configured.");
            return await jsonFetcher(fetcher, sec.targetJsonNames)(`${sec.targetPath}/${encodeRecordKey(targetId)}`, { method: "PATCH", headers: buildIfMatchHeaders(lockVal), body: JSON.stringify(jPatch) });
          },
        });
      }
    }
    if (requests.length === 0) {
      if (this.guided()) {
        this.state.set({ ...s, main: { ...s.main, errors: {} } });
        this.unchangedAt.set(this.state());
        return false;
      }
      this.savedTick.update((n) => n + 1);
      this.opts.onDone?.(s.main.baseline as TRow);
      return true;
    }

    const identity = s.identity;
    const run: SaveRun = { draft: this.draft(), draftKey: this.draftKey(), requests };
    this.saving = true; this.lastError.set(undefined); this.partialSave.set(undefined);
    const saveToken = this.nextToken++;
    const clearedJoined: Record<string, RecordSlot> = {};
    for (const [k, slot] of Object.entries(s.joined)) {
      clearedJoined[k] = slot.status === "ready"
        ? { ...slot, token: saveToken, refusal: undefined, isConflict: false, errors: {} }
        : slot;
    }
    this.state.set({
      ...s,
      main: { ...s.main, token: saveToken, refusal: undefined, isConflict: false, errors: {} },
      joined: clearedJoined,
      save: { phase: "saving", saved: [] },
    });
    let ok = false;
    const savedLabels: string[] = [];
    const entityFields = [...new Set([...this.desc.createEditableFields, ...this.desc.updateEditableFields, ...(this.desc.lockField ? [this.desc.lockField] : []), ...(this.desc.pkField ? [this.desc.pkField] : [])])];

    try {
      await runSave(run, (step) => {
        const live = !this.destroyed && this.state().identity === identity;
        if (step.type === "saved") {
          forgetSaved(run, step.request);
          savedLabels.push(step.request.slot === "main" ? this.desc.entityName : (step.request.heading ?? step.request.slot));
          if (!live) return;
          const cur = this.state();
          if (step.request.slot === "main") {
            const nextMain = saved(cur.main, step.answer, step.request.patch, step.request.typed, step.request.replaces, entityFields);
            this.lastSaved = nextMain.baseline ?? undefined;
            this.state.set({ ...cur, main: nextMain, save: { phase: "saving", saved: [...savedLabels] } });
          } else {
            const jCur = cur.joined[step.request.slot];
            const nextJoined = jCur?.status === "ready" && jCur.id === step.request.id
              ? { ...cur.joined, [step.request.slot]: saved(jCur, step.answer, step.request.patch, step.request.typed, step.request.replaces) }
              : cur.joined;
            this.state.set({ ...cur, joined: nextJoined, save: { phase: "saving", saved: [...savedLabels] } });
          }
          return;
        }
        if (step.type === "failed") {
          if (!live) return;
          const isMain = step.request.slot === "main";
          const parsed = extractServerFormError(step.error, { entity: isMain ? this.desc.entityName : (step.request.targetEntity ?? this.desc.entityName), action: isMain ? this.mode() : "update", words: this.words(), record: step.request.record });
          const fieldErrs = Object.fromEntries(parsed.fieldIssues.map((i) => [i.field, i.message]));
          const cur = this.state();
          if (isMain) {
            this.lastError.set(parsed);
            this.state.set({ ...cur, main: { ...cur.main, errors: fieldErrs, refusal: parsed.message, isConflict: parsed.isConflict }, save: { phase: "idle", saved: [] } });
          } else {
            const jCur = cur.joined[step.request.slot];
            if (savedLabels.length > 0) this.partialSave.set({ saved: [...savedLabels], failedKey: step.request.slot, failedLabel: step.request.heading ?? step.request.slot, message: parsed.message, isConflict: parsed.isConflict });
            this.state.set({
              ...cur,
              joined: jCur ? { ...cur.joined, [step.request.slot]: { ...jCur, errors: fieldErrs, refusal: parsed.message, isConflict: parsed.isConflict } } : cur.joined,
              save: { phase: "idle", saved: [...savedLabels], failedKey: step.request.slot, message: parsed.message, isConflict: parsed.isConflict },
            });
          }
          this.persistDraft();
          return;
        }
        ok = true;
        if (!live) return;
        const cur = this.state();
        let nextMain = cur.main;
        if (!isEdit) {
          const createDefaults = this.createDefaults(this.opts);
          nextMain = edit(
            openSlot(undefined, createDefaults, this.nextToken++),
            cur.main.edits,
            Object.keys(cur.main.edits),
          );
          this.createdSinceLastEdit = Object.keys(nextMain.edits).length === 0;
        }
        this.state.set({ ...cur, main: nextMain, draftApplied: false, save: { phase: "idle", saved: [] } });
        this.savedTick.update((n) => n + 1);
        this.persistDraft();
        recordsChanged();
        this.opts.onDone?.((step.mainAnswer ?? this.lastSaved) as TRow);
      });
    } finally {
      this.saving = false;
      const cur = this.state();
      if (!this.destroyed && cur.identity === identity && cur.save.phase === "saving") this.state.set({ ...cur, save: { phase: "idle", saved: [] } });
    }
    return ok;
  }

  destroy(): void { this.destroyed = true; this.nextToken += 1; }
}

export interface ReferencePickerOptions {
  readonly targetPath: string; readonly pkField: string; readonly choiceFields: readonly string[];
  readonly numericKey: boolean; readonly maxLimit?: number | undefined; readonly isEdit: boolean;
  readonly jsonNames?: JsonNames | undefined;
  readonly screens?: ScreensConfig<any> | undefined; readonly fetcher?: EntityFetcher | undefined;
}

/** Related-record picker (`search=<typed>&limit=20` capped by `maxLimit`, drawn with `choice`). */
export class ReferencePickerController {
  private readonly fetcher: EntityFetcher | undefined;
  private searchSeq = 0;
  private labelSeq = 0;

  readonly search = signal("");
  readonly options = signal<readonly UiChoiceOption[]>([]);
  readonly selectedLabel = signal<string | undefined>(undefined);
  readonly labelError = signal<string | undefined>(undefined);
  readonly isLoading = signal(false);

  constructor(private readonly opts: ReferencePickerOptions) {
    const fetcher = resolveAngularFetcher(opts.screens, opts.fetcher);
    this.fetcher = fetcher && jsonFetcher(fetcher, opts.jsonNames);
  }

  async setSearch(term: string): Promise<void> {
    this.search.set(term);
    if (this.fetcher === undefined) return;
    const seq = ++this.searchSeq;
    this.isLoading.set(true);
    try {
      const limit = Math.min(20, this.opts.maxLimit ?? 20);
      const sep = this.opts.targetPath.includes("?") ? "&" : "?";
      const res = await this.fetcher<unknown>(`${this.opts.targetPath}${sep}search=${encodeURIComponent(term)}&limit=${limit}`);
      if (seq === this.searchSeq) this.options.set(extractListRows(res).map((r) => formatChoiceOption(r, this.opts.pkField, this.opts.choiceFields)));
    } catch {
      if (seq === this.searchSeq) this.options.set([]);
    } finally {
      if (seq === this.searchSeq) this.isLoading.set(false);
    }
  }

  async setValue(value: unknown): Promise<void> {
    const strVal = toIdStr(value);
    const seq = ++this.labelSeq;
    this.selectedLabel.set(undefined); this.labelError.set(undefined);
    if (strVal === undefined) return;
    const hit = this.options().find((o) => o.value === strVal);
    if (hit !== undefined) { this.selectedLabel.set(hit.detail !== undefined ? `${hit.label} — ${hit.detail}` : hit.label); return; }
    if (this.fetcher === undefined) return;
    try {
      const res = await this.fetcher<unknown>(`${this.opts.targetPath}/${encodeURIComponent(strVal)}`);
      if (seq === this.labelSeq && typeof res === "object" && res !== null) {
        const text = formatChoiceLabel(res as Record<string, unknown>, this.opts.pkField, this.opts.choiceFields);
        if (text) this.selectedLabel.set(text);
      }
    } catch (err) {
      if (seq === this.labelSeq) this.labelError.set(partStateFromError(err).message ?? "Could not load selected record.");
    }
  }

  parseSelection(raw: string | undefined): unknown {
    if (raw === undefined || raw === "") return this.opts.isEdit ? null : undefined;
    if (!this.opts.numericKey) return raw;
    const n = Number(raw);
    return Number.isNaN(n) ? raw : n;
  }
}
