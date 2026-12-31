import { computed, signal, type WritableSignal } from "@angular/core";
import {
  MAX_REFERENCE_BATCH_SIZE, NO_FETCHER_MESSAGE, buildFilterQs, chunkReferenceIds,
  createWords, encodeRecordKey, extractListRows, fetchReferenceRows, jsonFetcher, lookupWordOverride,
  onRecordsChanged, opensPlace, partStateFromError, webOpen,
  type AnyWordsTable, type DrawRenderer, type EntityFetcher, type JsonNames, type KeyPrimitive,
  type OpenFn, type PartState, type RecordKey, type ReferenceTargetSpec,
  type ScreenDraw, type ScreensConfig,
} from "@metaobjectsdev/runtime-web";
import { resolveAngularFetcher, resolveGridCellValue, resolveRecordFieldValue } from "./screens.js";

export const DEFAULT_RELATED_LIST_LIMIT = 20;
const fallbackOpen: OpenFn<string> = webOpen<string>();

const errorOfState = (s: PartState<unknown>): Error | null =>
  s.status === "failed" ? s.error : s.status === "refused" || s.status === "gone" ? new Error(s.message ?? s.code ?? s.status) : null;

export interface RecordControllerOptions<Row> {
  readonly initialRecord?: Row | undefined;
  readonly screens?: ScreensConfig<any> | undefined;
  readonly fetcher?: EntityFetcher | undefined;
  /** When true (to-one joined sections), a missing id settles as `gone` ("None.") instead of failed. */
  readonly allowMissing?: boolean | undefined;
  /** The names table of what this address serves, when a field of it has a JSON name of its own. */
  readonly jsonNames?: JsonNames | undefined;
}

/** Signal-based single-record data controller (`GET <path>/:id`). Also powers to-one sections. */
export class RecordController<Row = Record<string, unknown>> {
  private readonly fetcher: EntityFetcher | undefined;
  private currentId: RecordKey | undefined;
  private initialRecord: Row | undefined;
  private loadedAddress = "";
  private token = 0;
  private readonly unsub: () => void;

  readonly state = signal<PartState<Row>>({ status: "reading" });
  readonly record = computed<Row | undefined>(() => { const s = this.state(); return s.status === "ready" ? s.data : undefined; });
  readonly isLoading = computed(() => this.state().status === "reading");
  readonly error = computed(() => errorOfState(this.state()));

  constructor(private readonly path: string, private readonly opts: RecordControllerOptions<Row> = {}) {
    this.fetcher = resolveAngularFetcher(opts.screens, opts.fetcher);
    if (opts.initialRecord !== undefined) this.setInitialRecord(opts.initialRecord);
    this.unsub = onRecordsChanged(() => { void this.refetch(); });
  }

  setInitialRecord(row: Row): void {
    this.token += 1;
    this.loadedAddress = "";
    this.initialRecord = row;
    this.state.set({ status: "ready", data: row });
  }

  async load(id: RecordKey | null | undefined): Promise<void> {
    const key = id === null || id === "" ? undefined : id;
    this.currentId = key;
    this.initialRecord = undefined;
    const seq = ++this.token;
    if (key === undefined) {
      this.state.set(this.opts.allowMissing
        ? { status: "gone", code: "not_found", message: "None." }
        : { status: "failed", error: new Error("No record id to read: pass `id` or `record`."), message: "No record id to read: pass `id` or `record`." });
      return;
    }
    if (this.fetcher === undefined) {
      this.state.set({ status: "failed", error: new Error(NO_FETCHER_MESSAGE), message: NO_FETCHER_MESSAGE });
      return;
    }
    const address = `${this.path}/${encodeRecordKey(key)}`;
    if (!(this.loadedAddress === address && this.state().status === "ready")) this.state.set({ status: "reading" });
    try {
      const data = await jsonFetcher(this.fetcher, this.opts.jsonNames)<Row>(address);
      if (seq !== this.token) return;
      this.loadedAddress = address;
      this.state.set({ status: "ready", data });
    } catch (err) {
      if (seq === this.token) this.state.set(partStateFromError(err));
    }
  }

  refetch(): Promise<void> { return this.initialRecord !== undefined || this.currentId === undefined ? Promise.resolve() : this.load(this.currentId); }
  destroy(): void { this.token += 1; this.unsub(); }
}

export type RelatedListFetchSpec =
  | { readonly kind: "oneToMany"; readonly targetPath: string; readonly fkField: string; readonly parentId: KeyPrimitive | undefined; readonly limit?: number | undefined; readonly offset?: number | undefined; readonly filter?: Readonly<Record<string, unknown>> | undefined; readonly maxLimit?: number | undefined; readonly jsonNames?: JsonNames | undefined }
  | { readonly kind: "manyToMany"; readonly sourcePath: string; readonly relationName: string; readonly parentId: KeyPrimitive | undefined; readonly limit?: number | undefined; readonly offset?: number | undefined; readonly maxLimit?: number | undefined; readonly jsonNames?: JsonNames | undefined };

export interface RelatedListMetaOptions {
  readonly parentEntity: string; readonly relationName: string; readonly targetEntity: string;
  readonly targetGroup?: string | undefined; readonly targetPkField: string; readonly title: string;
  readonly backRefField?: string | undefined; readonly createEntity?: string | undefined;
  readonly createParentField?: string | undefined; readonly createPermission?: string | undefined;
  readonly screens?: ScreensConfig<any> | undefined; readonly fetcher?: EntityFetcher | undefined;
}

const relatedPageSize = (s: RelatedListFetchSpec): number => {
  const req = s.limit ?? DEFAULT_RELATED_LIST_LIMIT;
  return s.maxLimit === undefined ? req : Math.min(req, s.kind === "manyToMany" ? Math.max(1, s.maxLimit - 1) : s.maxLimit);
};

/** Signal-based 1:N and M:N related-list controller (mirrors React `RecordRelatedListSection`). */
export class RelatedListController<Row = Readonly<Record<string, unknown>>> {
  private readonly fetcher: EntityFetcher | undefined;
  private loadedUrl = "";
  private token = 0;
  private readonly unsub: () => void;
  private readonly spec: WritableSignal<RelatedListFetchSpec>;

  readonly screensSig: WritableSignal<ScreensConfig<any> | undefined>;
  readonly state = signal<PartState<readonly Row[]>>({ status: "reading" });
  readonly total = signal<number | undefined>(undefined);
  readonly hasMore = signal(false);
  readonly rows = computed<readonly Row[]>(() => (this.state().status === "ready" ? (this.state() as { data: readonly Row[] }).data : []));
  readonly isLoading = computed(() => this.state().status === "reading");
  readonly error = computed(() => errorOfState(this.state()));

  readonly title = computed(() => {
    const words = this.screensSig()?.words as AnyWordsTable | undefined;
    return lookupWordOverride(words, `${this.opts.parentEntity}.${this.opts.relationName}.title`)
      ?? lookupWordOverride(words, `${this.opts.targetEntity}.${this.opts.targetGroup ?? "list"}.title`)
      ?? this.opts.title;
  });
  readonly emptyMessage = computed(() => createWords({ words: this.screensSig()?.words as never })(`${this.opts.targetEntity}.${this.opts.targetGroup ?? "list"}.empty`));
  readonly canSeeAll = computed(() => this.opts.backRefField !== undefined && this.spec().parentId !== undefined && this.state().status !== "refused"
    && opensPlace(this.openFn(), `${this.opts.targetEntity}.list`));
  readonly seeAllHref = computed(() => this.canSeeAll()
    ? this.openFn().href(`${this.opts.targetEntity}.list`, undefined, { filter: { [this.opts.backRefField!]: this.spec().parentId } })
    : undefined);
  readonly canCreate = computed(() => {
    if (this.state().status === "refused" || this.opts.createEntity === undefined || this.spec().parentId === undefined) return false;
    if (!opensPlace(this.openFn(), `${this.opts.createEntity}.create`)) return false;
    const can = this.screensSig()?.can as ((p: string) => boolean) | undefined;
    return can === undefined || this.opts.createPermission === undefined || can(this.opts.createPermission);
  });
  readonly countLabel = computed(() => {
    if (this.opts.backRefField !== undefined) return undefined;
    const len = this.rows().length;
    const tot = this.total();
    return tot !== undefined && tot > len ? `${len} of ${tot}` : tot === undefined && this.hasMore() ? `${len}+` : undefined;
  });

  constructor(spec: RelatedListFetchSpec, private readonly opts: RelatedListMetaOptions) {
    this.spec = signal(spec);
    this.screensSig = signal<ScreensConfig<any> | undefined>(opts.screens);
    this.fetcher = resolveAngularFetcher(opts.screens, opts.fetcher);
    this.unsub = onRecordsChanged(() => { void this.load(); });
  }

  private openFn(): OpenFn<string> { return (this.screensSig()?.open as OpenFn<string> | undefined) ?? fallbackOpen; }

  async load(spec: RelatedListFetchSpec = this.spec()): Promise<void> {
    this.spec.set(spec);
    if (this.fetcher === undefined) { this.state.set({ status: "failed", error: new Error(NO_FETCHER_MESSAGE), message: NO_FETCHER_MESSAGE }); return; }
    if (spec.parentId === undefined) return;
    const pageSize = relatedPageSize(spec);
    const url = spec.kind === "oneToMany"
      ? `${spec.targetPath}?${buildFilterQs({ ...(spec.filter ?? {}), [spec.fkField]: spec.parentId, limit: pageSize, ...(spec.offset !== undefined ? { offset: spec.offset } : {}), withCount: 1 }, undefined, spec.jsonNames)}`
      : `${spec.sourcePath}/${encodeRecordKey(spec.parentId)}/${spec.relationName}?${buildFilterQs({ limit: pageSize + 1, ...(spec.offset !== undefined ? { offset: spec.offset } : {}) })}`;
    const seq = ++this.token;
    if (!(this.loadedUrl === url && this.state().status === "ready")) this.state.set({ status: "reading" });
    try {
      const payload = await jsonFetcher(this.fetcher, spec.jsonNames)<unknown>(url);
      if (seq !== this.token) return;
      const fetched = extractListRows(payload) as unknown as Row[];
      const rawTotal = typeof payload === "object" && payload !== null && typeof (payload as { total?: unknown }).total === "number" ? (payload as { total: number }).total : undefined;
      const offset = spec.offset ?? 0;
      const m2m = spec.kind === "manyToMany";
      const rows = m2m ? fetched.slice(0, pageSize) : fetched;
      const count = rawTotal ?? (offset === 0 && (m2m ? fetched.length <= pageSize : fetched.length < pageSize) ? rows.length : undefined);
      this.loadedUrl = url;
      this.total.set(count);
      this.hasMore.set(m2m ? fetched.length > pageSize : count !== undefined && offset + rows.length < count);
      this.state.set({ status: "ready", data: rows });
    } catch (err) {
      if (seq !== this.token) return;
      this.total.set(undefined); this.hasMore.set(false); this.state.set(partStateFromError(err));
    }
  }

  seeAll(): void { if (this.canSeeAll()) (this.screensSig()?.open as OpenFn<string> | undefined)?.(`${this.opts.targetEntity}.list`, undefined, { filter: { [this.opts.backRefField!]: this.spec().parentId } }); }
  create(): void {
    if (!this.canCreate() || this.opts.createEntity === undefined) return;
    this.openFn()(`${this.opts.createEntity}.create`, undefined, this.opts.createParentField !== undefined ? { [this.opts.createParentField]: this.spec().parentId } : undefined);
  }
  openRow(row: Readonly<Record<string, unknown>>): void {
    const pk = row[this.opts.targetPkField];
    const place = `${this.opts.targetEntity}.view`;
    if (!opensPlace(this.openFn(), place)) return;
    if (typeof pk === "string" || typeof pk === "number") (this.screensSig()?.open as OpenFn<string> | undefined)?.(place, pk);
  }
  destroy(): void { this.token += 1; this.unsub(); }
}

export interface ReferenceBatchRequest { readonly target: ReferenceTargetSpec; readonly ids: readonly unknown[]; }
export interface RenderedReference { readonly text: string; readonly href?: string | undefined; readonly open?: (() => void) | undefined; }

/** Batches reference lookups (`filter[<pk>][in]`, ≤100 per chunk) and retries failed lookups on next request. */
export class ReferenceBatchController {
  private readonly fetcher: EntityFetcher | undefined;
  private readonly fetchedKeys = new Set<string>();
  readonly rowsByKey = signal<ReadonlyMap<string, Readonly<Record<string, unknown>>>>(new Map());

  constructor(opts: { readonly screens?: ScreensConfig<any> | undefined; readonly fetcher?: EntityFetcher | undefined } = {}) {
    this.fetcher = resolveAngularFetcher(opts.screens, opts.fetcher);
  }

  async load(requests: readonly ReferenceBatchRequest[]): Promise<void> {
    if (this.fetcher === undefined) return;
    const byTarget = new Map<string, { target: ReferenceTargetSpec; ids: KeyPrimitive[] }>();
    for (const req of requests) {
      const flat = chunkReferenceIds(req.ids, MAX_REFERENCE_BATCH_SIZE).flat();
      if (flat.length === 0) continue;
      const k = `${req.target.path}\0${req.target.pkField}`;
      const hit = byTarget.get(k);
      if (hit === undefined) byTarget.set(k, { target: req.target, ids: flat }); else hit.ids.push(...flat);
    }
    const pending = [...byTarget.values()].flatMap(({ target, ids }) => {
      const missing = chunkReferenceIds(ids, MAX_REFERENCE_BATCH_SIZE).flat().filter((id) => {
        const key = `${target.path}\0${String(id)}`;
        if (this.fetchedKeys.has(key)) return false;
        this.fetchedKeys.add(key);
        return true;
      });
      return missing.length > 0 ? [{ target, missing }] : [];
    });
    if (pending.length === 0) return;
    const batches = await Promise.all(pending.map(async ({ target, missing }) => ({
      path: target.path,
      rows: await fetchReferenceRows(this.fetcher!, target, missing, MAX_REFERENCE_BATCH_SIZE),
    })));
    batches.forEach((b, i) => { for (const id of pending[i]!.missing) if (!b.rows.has(String(id))) this.fetchedKeys.delete(`${b.path}\0${String(id)}`); });
    if (!batches.some((b) => b.rows.size > 0)) return;
    const next = new Map(this.rowsByKey());
    for (const b of batches) for (const [id, row] of b.rows) next.set(`${b.path}\0${id}`, row);
    this.rowsByKey.set(next);
  }

  lookup(targetPath: string, id: unknown): Readonly<Record<string, unknown>> | undefined {
    return id == null ? undefined : this.rowsByKey().get(`${targetPath}\0${String(id)}`);
  }

  display(
    value: unknown,
    target: ReferenceTargetSpec,
    opts: { readonly draw?: ScreenDraw<string, DrawRenderer<any, unknown>> | undefined; readonly open?: OpenFn<any, any> | undefined; readonly link?: boolean | undefined; readonly surface?: "record" | "grid" | undefined } = {},
  ): RenderedReference {
    if (value == null || value === "") return { text: "" };
    const row = this.lookup(target.path, value);
    const parts = row === undefined ? [] : target.choice.flatMap((e) => {
      const v = row[e.field];
      if (v == null || v === "") return [];
      const r = opts.surface === "grid"
        ? resolveGridCellValue(opts.draw, e.key, { view: e.view, currency: e.currency?.currency, locale: e.currency?.locale }, v, row)
        : resolveRecordFieldValue(opts.draw, e.view, v, { field: e.key, record: row }, e.currency);
      return r.text.length > 0 ? [r.text] : [];
    });
    const text = parts.length > 0 ? parts.join(" ") : String(value);
    if (!opts.link || (typeof value !== "string" && typeof value !== "number")) return { text };
    const place = `${target.entity}.view`;
    const open = (opts.open as OpenFn<string> | undefined) ?? fallbackOpen;
    if (!opensPlace(open, place)) return { text };
    return {
      text,
      href: open.href(place, value),
      ...(opts.open !== undefined ? { open: () => opts.open!(place, value) } : {}),
    };
  }
}
