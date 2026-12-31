import { computed, signal } from "@angular/core";
import {
  actionDone, actionFormError, actionLabel, actionRefusal, actionResultLines,
  createWords, isActionOffered, openAfterAction, opensPlace, readAgainOnConflict,
  recordKeyOf, recordsChanged, sendAction,
  type AnyWordsTable, type EntityFetcher, type OpenFn, type RecordKey,
  type ScreenActionSpec, type ScreensConfig,
} from "@metaobjectsdev/runtime-web";
import { resolveAngularFetcher } from "./screens.js";

export type RecordActionSpec = ScreenActionSpec<unknown>;

export interface RecordActionsSpec {
  readonly object: string;
  readonly keyFields: readonly string[];
  readonly actions: readonly RecordActionSpec[];
  readonly guarded?: boolean | undefined;
}

export interface RecordActionsOptions {
  readonly screens?: ScreensConfig<any> | undefined;
  readonly fetcher?: EntityFetcher | undefined;
  readonly onDone?: ((action: string, result: unknown) => void) | undefined;
}

/** Signal-based record actions controller mirroring React's `useRecordActions`. */
export class RecordActionsController {
  private lastKeyJson = "";

  readonly screensSig = signal<ScreensConfig<any> | undefined>(undefined);
  readonly record = signal<object | undefined>(undefined);
  readonly pending = signal<string | undefined>(undefined);
  readonly confirming = signal<RecordActionSpec | undefined>(undefined);
  readonly asking = signal<RecordActionSpec | undefined>(undefined);
  readonly refused = signal<{ readonly action: string; readonly message: string } | undefined>(undefined);
  readonly done = signal<{ readonly action: RecordActionSpec; readonly record: object; readonly result?: unknown } | undefined>(undefined);

  private readonly words = computed(() => this.screensSig()?.words as AnyWordsTable | undefined);
  private readonly t = computed(() => createWords({ words: this.words() as never }) as unknown as (key: string, record?: unknown) => string);

  readonly key = computed<RecordKey | undefined>(() => { const r = this.record(); return r === undefined ? undefined : recordKeyOf(r, this.spec.keyFields); });

  readonly offered = computed<readonly RecordActionSpec[]>(() => {
    const rec = this.record();
    if (rec === undefined || this.key() === undefined) return [];
    const screens = this.screensSig();
    const can = screens?.can as ((p: string) => boolean) | undefined;
    const open = screens?.open as OpenFn<any, any> | undefined;
    const allowed = (p: string | undefined): boolean => p === undefined || (can !== undefined ? can(p) : this.spec.guarded !== true);
    return this.spec.actions.filter((a) => allowed(a.permission) && isActionOffered(a.when, rec) && (a.place === undefined || opensPlace(open, a.place)));
  });

  readonly doneMessage = computed(() => { const d = this.done(); return d === undefined ? undefined : actionDone(d.action, this.words(), this.t(), d.record); });
  readonly resultLines = computed(() => { const d = this.done(); return d?.result != null && typeof d.result === "object" ? actionResultLines(d.result, d.action.money) : undefined; });
  readonly refusedButGone = computed(() => { const r = this.refused(); return r !== undefined && !this.offered().some((a) => a.name === r.action) ? r.message : undefined; });

  constructor(private readonly spec: RecordActionsSpec, private readonly opts: RecordActionsOptions = {}) {
    this.screensSig.set(opts.screens);
  }

  setRecord(record: object | undefined): void {
    const nextJson = JSON.stringify(record === undefined ? undefined : recordKeyOf(record, this.spec.keyFields));
    if (nextJson !== this.lastKeyJson) {
      this.lastKeyJson = nextJson;
      this.refused.set(undefined); this.confirming.set(undefined); this.asking.set(undefined); this.done.set(undefined);
    }
    this.record.set(record);
  }

  setWords(words: AnyWordsTable | undefined): void {
    this.screensSig.set({ ...(this.screensSig() ?? ({} as ScreensConfig<any>)), words } as ScreensConfig<any>);
  }

  labelOf(a: RecordActionSpec): string { return actionLabel(a, this.words(), this.t(), this.record()); }
  pendingLabelOf(a: RecordActionSpec): string { return this.t()(`${a.word}.pending`, this.record()); }
  confirmOf(a: RecordActionSpec): string | undefined { return a.confirm === true ? this.t()(`${a.word}.confirm`, this.record()) : undefined; }
  givenFor(a: RecordActionSpec): Record<string, unknown> { const k = this.key(); return a.keyField !== undefined && k !== undefined ? { [a.keyField]: k } : {}; }

  async trigger(name: string): Promise<void> {
    if (this.pending() !== undefined) return;
    const action = this.offered().find((a) => a.name === name);
    const rec = this.record();
    const k = this.key();
    if (action === undefined || rec === undefined || k === undefined) return;
    this.refused.set(undefined); this.done.set(undefined);
    if (action.place !== undefined) { (this.screensSig()?.open as OpenFn<any, any> | undefined)?.(action.place, action.on === "row" ? k : undefined); return; }
    if (action.form !== undefined) { this.asking.set(action); return; }
    if (action.confirm === true) { this.confirming.set(action); return; }
    await this.execute(action, rec, k);
  }

  async confirmRun(): Promise<void> {
    const action = this.confirming(); const rec = this.record(); const k = this.key();
    this.confirming.set(undefined);
    if (action !== undefined && rec !== undefined && k !== undefined) await this.execute(action, rec, k);
  }

  async submitForm(values: object): Promise<void> {
    const action = this.asking(); const rec = this.record(); const k = this.key();
    if (action === undefined || rec === undefined || k === undefined) return;
    try {
      await this.send(action, rec, k, values);
    } catch (raw) {
      readAgainOnConflict(raw);
      throw actionFormError(raw, actionRefusal(raw, action.word, this.words(), this.t(), rec));
    }
  }

  cancelConfirm(): void { this.confirming.set(undefined); }
  closeForm(): void { this.asking.set(undefined); }
  dismissDone(): void { this.done.set(undefined); }
  dismissRefusal(): void { this.refused.set(undefined); }

  private async execute(action: RecordActionSpec, rec: object, k: RecordKey): Promise<void> {
    this.pending.set(action.name);
    try {
      await this.send(action, rec, k);
    } catch (raw) {
      this.refused.set({ action: action.name, message: actionRefusal(raw, action.word, this.words(), this.t(), rec) });
      readAgainOnConflict(raw);
    } finally {
      this.pending.set(undefined);
    }
  }

  private async send(action: RecordActionSpec, rec: object, k: RecordKey, values?: object): Promise<void> {
    const fetcher = resolveAngularFetcher(this.screensSig(), this.opts.fetcher);
    if (fetcher === undefined) throw new Error("No fetcher is configured to run this action.");
    const result = await sendAction(fetcher, action, { recordKey: k, values });
    this.asking.set(undefined);
    this.done.set({ action, record: rec, ...(action.showResult === true && result !== undefined && result !== null ? { result } : {}) });
    this.opts.onDone?.(action.name, result);
    openAfterAction(action.opens, this.screensSig()?.open as OpenFn<any, any> | undefined, result, rec);
    recordsChanged();
  }
}
