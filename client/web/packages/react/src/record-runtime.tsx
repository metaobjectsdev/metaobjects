// Runtime hooks and parts powering generated `<Entity>Record` screens (build 11):
//   - `useResolvedEntityFetcher` — reads fetcher + baseUrl from `<ScreensProvider>`,
//     `<EntityFetcherProvider>`, or a configured `screens` module.
//   - `useRecordData` — pure data hook for one record (`GET <path>/:id`), returning `PartState<Row>`.
//   - `useRelatedListData` — pure data hook for 1:N and M:N related lists (20 rows by default).
//   - `useReferenceBatchLookup` — batches reference lookups per target via `filter[<pk>][in]`
//     in chunks of at most 100 (never one request per row); falls back to raw id on 401/403/error.
//   - `RecordRelatedListSection`, `RecordToOneGroupSection`, `RecordStateNotice` — render
//     through the shared file's `parts`, `words`, `draw`, `open`, and `can`.

import {
  Fragment,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type MouseEvent,
  type ReactElement,
  type ReactNode,
} from "react";
import {
  onRecordsChanged,
  MAX_REFERENCE_BATCH_SIZE,
  NO_FETCHER_MESSAGE,
  buildFilterQs,
  chunkReferenceIds,
  createWords,
  encodeRecordKey,
  fetchReferenceRows,
  joinBaseUrl,
  jsonFetcher,
  lookupWordOverride,
  partStateFromError,
  sharedEntityFetcherContext,
  webOpen,
  type AnyWordsTable,
  type ChoiceEntrySpec,
  type DrawRenderer,
  type EntityFetcher,
  type JsonNames,
  type KeyPrimitive,
  type OpenFn,
  type PartState,
  type RecordKey,
  type ReferenceTargetSpec,
  type ScreenDraw,
  type ScreensConfig,
  type UiDataGridProps,
  type UiGridColumnFilter,
  type UiGridPagination,
  type UiGridSort,
  opensPlace,
  type UiRelatedListProps,
} from "@metaobjectsdev/runtime-web";
import { renderRecordFieldValue } from "./draw-value.js";
import { useOptionalScreens } from "./screens-context.js";
import { defaultComponents, type UiComponentMap } from "./ui-components.js";

const EntityFetcherContext = sharedEntityFetcherContext(() => createContext<EntityFetcher | null>(null));

/** Default related-list row cap (ADR-0075 §7.3 rule 4). */
export const DEFAULT_RELATED_LIST_LIMIT = 20;

const fallbackWebOpen: OpenFn<string> = webOpen<string>();

/**
 * Resolve an entity-path fetcher from (in order):
 *   1. nearest `<ScreensProvider>` (`screens.fetcher` + `screens.baseUrl`);
 *   2. nearest `<EntityFetcherProvider>` (already bound to `baseUrl`);
 *   3. optional module-imported `appScreens` (`appScreens.fetcher` + `appScreens.baseUrl`).
 */
export function useResolvedEntityFetcher(appScreens?: ScreensConfig<any> | undefined): EntityFetcher | undefined {
  const ctxScreens = useOptionalScreens();
  const ctxFetcher = useContext(EntityFetcherContext);
  const effectiveScreens = ctxScreens ?? (ctxFetcher === null ? appScreens : undefined);
  const rawFetcher = effectiveScreens?.fetcher;
  const baseUrl = effectiveScreens?.baseUrl;

  return useMemo<EntityFetcher | undefined>(() => {
    if (rawFetcher !== undefined) {
      return (<T,>(path: string, init?: RequestInit) =>
        rawFetcher<T>(joinBaseUrl(baseUrl, path), init)) as EntityFetcher;
    }
    return ctxFetcher ?? undefined;
  }, [rawFetcher, baseUrl, ctxFetcher]);
}

/** Resolve one wording key against the shared `words` table first, else return `fallback`. */
export function resolveScreenWord(
  words: AnyWordsTable | undefined,
  key: string,
  record: unknown,
  fallback: string,
): string {
  return lookupWordOverride(words, key, record) ?? fallback;
}

/** Options for {@link useRecordData}. */
export interface UseRecordDataOptions<Row> {
  readonly initialRecord?: Row | undefined;
  readonly screens?: ScreensConfig<any> | undefined;
  /** The record's names table, when a field of it has a JSON name of its own. */
  readonly jsonNames?: JsonNames | undefined;
  readonly enabled?: boolean | undefined;
}

/** Return shape of {@link useRecordData} and generated `use<Entity>Record` hooks. */
export interface UseRecordDataResult<Row> {
  readonly state: PartState<Row>;
  readonly record: Row | undefined;
  readonly isLoading: boolean;
  readonly error: Error | null;
  readonly refetch: () => void;
}

/** Pure data hook for a single record (`GET <path>/:id`). Draws nothing. */
export function useRecordData<Row>(
  path: string,
  id: RecordKey | undefined,
  opts: UseRecordDataOptions<Row> = {},
): UseRecordDataResult<Row> {
  const fetcher = useResolvedEntityFetcher(opts.screens);
  const [reloadTick, setReloadTick] = useState(0);
  const [fetched, setFetched] = useState<{ of: string; state: PartState<Row> }>({ of: "", state: { status: "reading" } });
  const idKey = id === undefined ? "" : encodeRecordKey(id);
  const address = `${path}/${idKey}`;
  const shouldFetch = opts.initialRecord === undefined && id !== undefined && opts.enabled !== false && fetcher !== undefined;

  useEffect(() => {
    if (!shouldFetch || fetcher === undefined || id === undefined) return;
    let cancelled = false;
    // Reading the same record again keeps it on the page, with whatever a person has open in it.
    setFetched((shown) => (shown.of === address && shown.state.status === "ready" ? shown : { of: address, state: { status: "reading" } }));
    jsonFetcher(fetcher, opts.jsonNames)<Row>(address).then(
      (data) => {
        if (!cancelled) setFetched({ of: address, state: { status: "ready", data } });
      },
      (err) => {
        if (!cancelled) setFetched({ of: address, state: partStateFromError(err) });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [shouldFetch, fetcher, path, idKey, reloadTick]);

  const refetch = useCallback(() => {
    setReloadTick((n) => n + 1);
  }, []);
  useEffect(() => onRecordsChanged(refetch), [refetch]);

  if (opts.initialRecord !== undefined) {
    return {
      state: { status: "ready", data: opts.initialRecord },
      record: opts.initialRecord,
      isLoading: false,
      error: null,
      refetch,
    };
  }

  const blocked = opts.enabled === false
    ? undefined
    : id === undefined
      ? "No record id to read: pass `id` or `record`."
      : fetcher === undefined
        ? NO_FETCHER_MESSAGE
        : undefined;
  const state: PartState<Row> = blocked !== undefined
    ? { status: "failed", error: new Error(blocked), message: blocked }
    : id === undefined ? { status: "reading" } : fetched.state;
  const record = state.status === "ready" ? state.data : undefined;
  const error =
    state.status === "failed"
      ? state.error
      : state.status === "refused" || state.status === "gone"
        ? new Error(state.message ?? state.code ?? state.status)
        : null;
  return {
    state,
    record,
    isLoading: state.status === "reading",
    error,
    refetch,
  };
}

/** Fetch descriptor for a 1:N or M:N related list under a parent record. */
export type RelatedListFetchSpec =
  | {
      readonly kind: "oneToMany";
      readonly targetPath: string;
      readonly fkField: string;
      readonly parentId: KeyPrimitive | undefined;
      readonly limit?: number | undefined;
      readonly offset?: number | undefined;
      readonly filter?: Readonly<Record<string, unknown>> | undefined;
      readonly maxLimit?: number | undefined;
      /** The target's names table, when a field of it has a JSON name of its own. */
      readonly jsonNames?: JsonNames | undefined;
    }
  | {
      readonly kind: "manyToMany";
      readonly sourcePath: string;
      readonly relationName: string;
      readonly parentId: KeyPrimitive | undefined;
      readonly limit?: number | undefined;
      readonly offset?: number | undefined;
      readonly maxLimit?: number | undefined;
      readonly jsonNames?: JsonNames | undefined;
    };

/** Options for {@link useRelatedListData}. */
export interface UseRelatedListDataOptions {
  readonly screens?: ScreensConfig<any> | undefined;
  readonly enabled?: boolean | undefined;
}

/** Return shape of {@link useRelatedListData} and generated related-list data hooks. */
export interface UseRelatedListDataResult<Row> {
  readonly state: PartState<readonly Row[]>;
  readonly rows: readonly Row[];
  readonly total: number | undefined;
  /** Whether rows exist past the ones returned here. */
  readonly hasMore: boolean;
  readonly isLoading: boolean;
  readonly error: Error | null;
  readonly refetch: () => void;
}

/** The rows one page shows. A many-to-many page leaves room under the cap for its probe row. */
function relatedPageSize(spec: RelatedListFetchSpec): number {
  const requested = spec.limit ?? DEFAULT_RELATED_LIST_LIMIT;
  if (spec.maxLimit === undefined) return requested;
  const cap = spec.kind === "manyToMany" ? Math.max(1, spec.maxLimit - 1) : spec.maxLimit;
  return Math.min(requested, cap);
}

function buildRelatedListUrl(spec: RelatedListFetchSpec): string | undefined {
  if (spec.parentId === undefined) return undefined;
  if (spec.kind === "oneToMany") {
    const limit = relatedPageSize(spec);
    const qs = buildFilterQs({
      ...(spec.filter ?? {}),
      [spec.fkField]: spec.parentId,
      limit,
      ...(spec.offset !== undefined ? { offset: spec.offset } : {}),
      withCount: 1,
    }, undefined, spec.jsonNames);
    return `${spec.targetPath}?${qs}`;
  }
  // The many-to-many route counts nothing, so one row past the page says whether more exist.
  const qs = buildFilterQs({
    limit: relatedPageSize(spec) + 1,
    ...(spec.offset !== undefined ? { offset: spec.offset } : {}),
  });
  return `${spec.sourcePath}/${encodeRecordKey(spec.parentId)}/${spec.relationName}?${qs}`;
}

function unpackListPayload<Row>(payload: unknown): { rows: readonly Row[]; total: number | undefined } {
  if (Array.isArray(payload)) {
    return { rows: payload as readonly Row[], total: undefined };
  }
  if (typeof payload === "object" && payload !== null) {
    const rec = payload as { rows?: unknown; total?: unknown };
    if (Array.isArray(rec.rows)) {
      return {
        rows: rec.rows as readonly Row[],
        total: typeof rec.total === "number" ? rec.total : undefined,
      };
    }
  }
  return { rows: [], total: 0 };
}

/** Pure data hook for a 1:N or M:N related list. Draws nothing. */
export function useRelatedListData<Row = Readonly<Record<string, unknown>>>(
  spec: RelatedListFetchSpec,
  opts: UseRelatedListDataOptions = {},
): UseRelatedListDataResult<Row> {
  const fetcher = useResolvedEntityFetcher(opts.screens);
  const [reloadTick, setReloadTick] = useState(0);
  const [result, setResult] = useState<{
    state: PartState<readonly Row[]>;
    total: number | undefined;
    hasMore: boolean;
    of?: string | undefined;
  }>({ state: { status: "reading" }, total: undefined, hasMore: false });
  const url = buildRelatedListUrl(spec);
  const enabled = opts.enabled !== false && url !== undefined && fetcher !== undefined;

  useEffect(() => {
    if (!enabled || fetcher === undefined || url === undefined) return;
    let cancelled = false;
    setResult((shown) =>
      shown.of === url && shown.state.status === "ready"
        ? shown
        : { state: { status: "reading" }, total: undefined, hasMore: false });
    const pageSize = relatedPageSize(spec);
    jsonFetcher(fetcher, spec.jsonNames)<unknown>(url).then(
      (payload) => {
        if (cancelled) return;
        const { rows: fetched, total } = unpackListPayload<Row>(payload);
        const offset = spec.offset ?? 0;
        const manyToMany = spec.kind === "manyToMany";
        const rows = manyToMany ? fetched.slice(0, pageSize) : fetched;
        const complete = offset === 0 && (manyToMany ? fetched.length <= pageSize : fetched.length < pageSize);
        const count = total ?? (complete ? rows.length : undefined);
        const hasMore = manyToMany
          ? fetched.length > pageSize
          : count !== undefined && offset + rows.length < count;
        setResult({ state: { status: "ready", data: rows }, total: count, hasMore, of: url });
      },
      (err) => {
        if (!cancelled) setResult({ state: partStateFromError(err), total: undefined, hasMore: false });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [enabled, fetcher, url, reloadTick]);

  const refetch = useCallback(() => {
    setReloadTick((n) => n + 1);
  }, []);
  useEffect(() => onRecordsChanged(refetch), [refetch]);

  const state: PartState<readonly Row[]> = opts.enabled !== false && fetcher === undefined
    ? { status: "failed", error: new Error(NO_FETCHER_MESSAGE), message: NO_FETCHER_MESSAGE }
    : result.state;
  const rows = state.status === "ready" ? state.data : [];
  const error =
    state.status === "failed"
      ? state.error
      : state.status === "refused" || state.status === "gone"
        ? new Error(state.message ?? state.code ?? state.status)
        : null;
  return {
    state,
    rows,
    total: result.total,
    hasMore: result.hasMore,
    isLoading: state.status === "reading",
    error,
    refetch,
  };
}

/** One target batch request passed to {@link useReferenceBatchLookup}. */
export interface ReferenceBatchRequest {
  readonly target: ReferenceTargetSpec;
  readonly ids: readonly unknown[];
}

/** Lookup function returned by {@link useReferenceBatchLookup}. */
export type ReferenceRowLookup = (
  targetPath: string,
  id: unknown,
) => Readonly<Record<string, unknown>> | undefined;

/**
 * Batch-resolve referenced records across one or more target entities using
 * `filter[<pk>][in]=...` in chunks of at most 100. Deduplicates across fields that point
 * to the same target and across re-renders. On 401/403 or failure, leaves those ids
 * absent so callers fall back to displaying the raw id.
 */
export function useReferenceBatchLookup(
  requests: readonly ReferenceBatchRequest[],
  opts: { readonly screens?: ScreensConfig<any> | undefined; readonly enabled?: boolean | undefined } = {},
): ReferenceRowLookup {
  const fetcher = useResolvedEntityFetcher(opts.screens);
  const [rowsByKey, setRowsByKey] = useState<ReadonlyMap<string, Readonly<Record<string, unknown>>>>(
    () => new Map(),
  );
  const fetchedKeysRef = useRef<Set<string>>(new Set());

  const grouped = useMemo(() => {
    const byTarget = new Map<string, { target: ReferenceTargetSpec; ids: KeyPrimitive[] }>();
    for (const req of requests) {
      const chunks = chunkReferenceIds(req.ids, MAX_REFERENCE_BATCH_SIZE);
      if (chunks.length === 0) continue;
      const flatIds = chunks.flat();
      const mapKey = `${req.target.path}\0${req.target.pkField}`;
      const existing = byTarget.get(mapKey);
      if (existing === undefined) {
        byTarget.set(mapKey, { target: req.target, ids: flatIds });
      } else {
        existing.ids.push(...flatIds);
      }
    }
    const normalized: Array<{ mapKey: string; target: ReferenceTargetSpec; ids: KeyPrimitive[] }> = [];
    for (const [mapKey, entry] of byTarget) {
      const deduped = chunkReferenceIds(entry.ids, MAX_REFERENCE_BATCH_SIZE).flat();
      if (deduped.length > 0) {
        normalized.push({ mapKey, target: entry.target, ids: deduped });
      }
    }
    normalized.sort((a, b) => (a.mapKey < b.mapKey ? -1 : a.mapKey > b.mapKey ? 1 : 0));
    const signature = normalized
      .map((g) => `${g.mapKey}:${g.ids.map(String).sort().join(",")}`)
      .join("|");
    return { normalized, signature };
  }, [requests]);

  useEffect(() => {
    if (opts.enabled === false || fetcher === undefined || grouped.normalized.length === 0) return;

    const pending: Array<{ target: ReferenceTargetSpec; missing: KeyPrimitive[] }> = [];
    for (const item of grouped.normalized) {
      const missing: KeyPrimitive[] = [];
      for (const id of item.ids) {
        const cacheKey = `${item.target.path}\0${String(id)}`;
        if (!fetchedKeysRef.current.has(cacheKey)) {
          fetchedKeysRef.current.add(cacheKey);
          missing.push(id);
        }
      }
      if (missing.length > 0) pending.push({ target: item.target, missing });
    }
    if (pending.length === 0) return;

    Promise.all(
      pending.map(async ({ target, missing }) => ({
        path: target.path,
        rows: await fetchReferenceRows(fetcher, target, missing, MAX_REFERENCE_BATCH_SIZE),
      })),
    ).then((batches) => {
      batches.forEach((b, i) => {
        for (const id of pending[i]!.missing) {
          if (!b.rows.has(String(id))) fetchedKeysRef.current.delete(`${b.path}\0${String(id)}`);
        }
      });
      if (!batches.some((b) => b.rows.size > 0)) return;
      setRowsByKey((prev) => {
        const next = new Map(prev);
        for (const b of batches) {
          for (const [id, row] of b.rows) {
            next.set(`${b.path}\0${id}`, row);
          }
        }
        return next;
      });
    });
  }, [opts.enabled, fetcher, grouped.signature]);

  return useCallback<ReferenceRowLookup>(
    (targetPath, id) => {
      if (id === null || id === undefined) return undefined;
      return rowsByKey.get(`${targetPath}\0${String(id)}`);
    },
    [rowsByKey],
  );
}

/** Render a target record's `choice` group entries using `draw` / built-in formatting. */
export function renderChoiceDisplay(
  row: Readonly<Record<string, unknown>>,
  choice: readonly ChoiceEntrySpec[],
  draw: ScreenDraw<string, DrawRenderer<any, ReactNode>> | undefined,
): ReactNode {
  const rendered: ReactNode[] = [];
  for (const entry of choice) {
    const val = row[entry.field];
    if (val === null || val === undefined || val === "") continue;
    rendered.push(
      renderRecordFieldValue(
        draw,
        entry.view,
        val,
        { field: entry.key, record: row },
        entry.currency,
      ),
    );
  }
  if (rendered.length === 0) return "";
  if (rendered.length === 1) return rendered[0];
  return (
    <>
      {rendered.map((node, i) => (
        <Fragment key={i}>
          {i > 0 ? " " : null}
          {node}
        </Fragment>
      ))}
    </>
  );
}

/**
 * Draw a reference value using the target's `choice` group when fetched, falling back to
 * the raw id when the reader may not read the target (or while loading). Wraps in an
 * anchor opening `<Target>.view` when `link` is true.
 */
export function renderReferenceDisplay(
  value: unknown,
  target: ReferenceTargetSpec,
  lookup: ReferenceRowLookup,
  opts: {
    readonly draw?: ScreenDraw<string, DrawRenderer<any, ReactNode>> | undefined;
    readonly open?: OpenFn<any, any> | undefined;
    readonly link?: boolean | undefined;
  } = {},
): ReactNode {
  if (value === null || value === undefined || value === "") return "";
  const targetRow = lookup(target.path, value);
  const label = targetRow !== undefined ? renderChoiceDisplay(targetRow, target.choice, opts.draw) : "";
  const content = label !== "" ? label : String(value);
  if (!opts.link || (typeof value !== "string" && typeof value !== "number")) {
    return content;
  }
  const targetPlace = `${target.entity}.view`;
  const effectiveOpen: OpenFn<string> = (opts.open as OpenFn<string> | undefined) ?? fallbackWebOpen;
  if (!opensPlace(effectiveOpen, targetPlace)) return content;
  const href = effectiveOpen.href(targetPlace, value);
  const onClick = opts.open
    ? (e: MouseEvent<HTMLAnchorElement>) => {
        e.stopPropagation();
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
        e.preventDefault();
        opts.open!(targetPlace, value);
      }
    : undefined;
  return (
    <a className="metaobjects-record-link" href={href} onClick={onClick}>
      {content}
    </a>
  );
}

/** Render a non-ready `PartState` (`reading`, `gone`, `refused`, `failed`) through `parts.Notice` and `words`. */
export function RecordStateNotice(props: {
  readonly state: Exclude<PartState<any>, { status: "ready" }>;
  readonly entity: string;
  readonly group?: string | undefined;
  readonly parts?: Partial<UiComponentMap> | undefined;
  readonly words?: AnyWordsTable | undefined;
}): ReactElement {
  const NoticePart = props.parts?.Notice ?? defaultComponents.Notice;
  const group = props.group ?? "view";

  if (props.state.status === "reading") {
    const message = resolveScreenWord(props.words, `${props.entity}.${group}.loading`, undefined, "Loading…");
    return (
      <div className="metaobjects-part-state" data-state="reading">
        <NoticePart tone="info" message={message} />
      </div>
    );
  }
  if (props.state.status === "gone") {
    const message = resolveScreenWord(
      props.words,
      `${props.entity}.${group}.gone`,
      undefined,
      props.state.message ?? "Not found.",
    );
    return (
      <div className="metaobjects-part-state" data-state="gone">
        <NoticePart tone="warning" message={message} />
      </div>
    );
  }
  if (props.state.status === "refused") {
    const defaultMsg =
      props.state.reason === "unauthenticated"
        ? "Sign in required."
        : "You do not have permission to view this.";
    const codeKey = props.state.code !== undefined ? `${props.entity}.${group}.${props.state.code}` : undefined;
    const message =
      (codeKey !== undefined ? resolveScreenWord(props.words, codeKey, undefined, "") : "") ||
      resolveScreenWord(props.words, `${props.entity}.${group}.refused`, undefined, defaultMsg);
    return (
      <div className="metaobjects-part-state" data-state="refused" data-reason={props.state.reason}>
        <NoticePart tone="error" message={message} />
      </div>
    );
  }
  const message = resolveScreenWord(
    props.words,
    `${props.entity}.${group}.failed`,
    undefined,
    props.state.message || "Could not load.",
  );
  return (
    <div className="metaobjects-part-state" data-state="failed">
      <NoticePart tone="error" message={message} />
    </div>
  );
}

/** One column of a related list section rendered inside a record. */
export interface RelatedListColumnSpec {
  readonly key: string;
  readonly field: string;
  readonly label: string;
  readonly view: string;
  readonly currency?: { readonly currency: string; readonly locale: string } | undefined;
  readonly reference?: ReferenceTargetSpec | undefined;
  readonly link?: boolean | undefined;
  readonly linkTarget?: string | undefined;
}

/** Props for {@link RecordRelatedListSection}. */
export interface RecordRelatedListSectionProps {
  readonly parentEntity: string;
  readonly relationName: string;
  readonly targetEntity: string;
  readonly targetGroup: string;
  readonly targetPkField: string;
  readonly title: string;
  readonly fetchSpec: RelatedListFetchSpec;
  readonly columns: readonly RelatedListColumnSpec[];
  readonly backRefField?: string | undefined;
  readonly createEntity?: string | undefined;
  readonly createParentField?: string | undefined;
  readonly createPermission?: string | undefined;
  readonly draw?: ScreenDraw<string, DrawRenderer<any, ReactNode>> | undefined;
  readonly parts?: Partial<UiComponentMap> | undefined;
  readonly screens?: ScreensConfig<any> | undefined;
}

const noopGridChange = (): void => {};

/** Where a related list tells the tab it stands in how many rows there are. */
export const RelatedListTotalContext = createContext<((total: number | undefined) => void) | undefined>(undefined);

/** The plain related list without its heading. */
function UntitledRelatedList(props: UiRelatedListProps<ReactNode>): ReactElement {
  const { seeAllHref, onSeeAll, onCreate, countLabel } = props;
  const follow = (e: MouseEvent): void => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    onSeeAll?.();
  };
  return (
    <div className="metaobjects-related-list">
      {(countLabel !== undefined || seeAllHref !== undefined || onCreate !== undefined) && (
        <div className="metaobjects-related-list-actions">
          {countLabel !== undefined && <span className="metaobjects-related-list-count">{countLabel}</span>}{" "}
          {seeAllHref !== undefined && (
            <a className="metaobjects-related-list-see-all" href={seeAllHref} onClick={onSeeAll !== undefined ? follow : undefined}>
              {props.seeAllLabel ?? "See all"}
            </a>
          )}{" "}
          {onCreate !== undefined && (
            <button type="button" className="metaobjects-related-list-create" onClick={() => onCreate()}>
              {props.createLabel ?? "New"}
            </button>
          )}
        </div>
      )}
      {props.isEmpty === true && props.emptyState !== undefined ? props.emptyState : props.children}
    </div>
  );
}

/**
 * Generated related-list section (ADR-0075 §7.3 rule 4):
 * draws the target's `list` (or named) group without the back-reference field, up to 20
 * rows, a "See all" link to the target's list filtered by this record, and a "New" button
 * that sets the parent. A refused request (401/403) renders a refusal notice inside this
 * section while the rest of the record stays intact.
 */
export function RecordRelatedListSection(props: RecordRelatedListSectionProps): ReactElement {
  const ctxScreens = useOptionalScreens();
  const effectiveScreens = ctxScreens ?? props.screens;
  const parts = (props.parts ?? effectiveScreens?.parts) as Partial<UiComponentMap> | undefined;
  const words = effectiveScreens?.words as AnyWordsTable | undefined;
  const open = effectiveScreens?.open as OpenFn<any, any> | undefined;
  const can = effectiveScreens?.can as ((perm: string) => boolean) | undefined;
  const draw = props.draw ?? (effectiveScreens?.draw as ScreenDraw<string, DrawRenderer<any, ReactNode>> | undefined);

  const tellTotal = useContext(RelatedListTotalContext);
  // On a record's page the tab or the heading over the list has said its name already.
  const RelatedListPart = parts?.RelatedList ?? (tellTotal !== undefined ? UntitledRelatedList : defaultComponents.RelatedList);
  const DataGridPart = parts?.DataGrid as ComponentType<UiDataGridProps<any, any, ReactNode>> | undefined;

  const { state, rows, total, hasMore } = useRelatedListData<Readonly<Record<string, unknown>>>(props.fetchSpec, {
    screens: effectiveScreens,
  });

  const displayLimit = relatedPageSize(props.fetchSpec);
  const visibleRows = useMemo(
    () => (rows.length > displayLimit ? rows.slice(0, displayLimit) : rows),
    [rows, displayLimit],
  );

  const refRequests = useMemo<ReferenceBatchRequest[]>(() => {
    if (visibleRows.length === 0) return [];
    const reqs: ReferenceBatchRequest[] = [];
    for (const col of props.columns) {
      if (col.reference === undefined) continue;
      reqs.push({
        target: col.reference,
        ids: visibleRows.map((r) => r[col.field]),
      });
    }
    return reqs;
  }, [props.columns, visibleRows]);

  const refLookup = useReferenceBatchLookup(refRequests, { screens: effectiveScreens });

  const t = useMemo(() => createWords({ words: words as never }), [words]);
  const title =
    resolveScreenWord(words, `${props.parentEntity}.${props.relationName}.title`, undefined, "") ||
    resolveScreenWord(words, `${props.targetEntity}.${props.targetGroup}.title`, undefined, props.title);
  const emptyMessage = t(`${props.targetEntity}.${props.targetGroup}.empty`);
  const seeAllLabel = resolveScreenWord(words, `${props.targetEntity}.${props.targetGroup}.seeAll`, undefined, "See all");
  const createLabel = resolveScreenWord(words, `${props.createEntity ?? props.targetEntity}.create.label`, undefined, "New");

  const parentId = props.fetchSpec.parentId;
  const effectiveOpen: OpenFn<string> = (open as OpenFn<string> | undefined) ?? fallbackWebOpen;
  // "See all" is drawn only when the target list can be filtered by this record (one-to-many).
  // Many-to-many leaves it out so the link never opens unrelated rows of the target.
  const seeAllPlace = `${props.targetEntity}.list`;
  const canSeeAll = props.backRefField !== undefined && parentId !== undefined && opensPlace(effectiveOpen, seeAllPlace);
  const seeAllValues = canSeeAll ? { filter: { [props.backRefField!]: parentId } } : undefined;
  const seeAllHref =
    canSeeAll && state.status !== "refused"
      ? effectiveOpen.href(seeAllPlace, undefined, seeAllValues)
      : undefined;
  const onSeeAll =
    canSeeAll && state.status !== "refused" && open !== undefined
      ? () => open(seeAllPlace, undefined, seeAllValues)
      : undefined;

  const canCreate =
    state.status !== "refused" &&
    props.createEntity !== undefined &&
    parentId !== undefined &&
    (can === undefined || props.createPermission === undefined || can(props.createPermission));
  const createPlace = props.createEntity !== undefined ? `${props.createEntity}.create` : undefined;
  const createValues =
    props.createParentField !== undefined && parentId !== undefined
      ? { [props.createParentField]: parentId }
      : undefined;
  const onCreate =
    canCreate && createPlace !== undefined && opensPlace(effectiveOpen, createPlace)
      ? () => effectiveOpen(createPlace, undefined, createValues)
      : undefined;

  const renderCell = (row: Readonly<Record<string, unknown>>, col: RelatedListColumnSpec): ReactNode => {
    const raw = row[col.field];
    if (col.reference !== undefined) {
      return renderReferenceDisplay(raw, col.reference, refLookup, {
        draw,
        open,
        link: col.link,
      });
    }
    if (col.link && col.linkTarget !== undefined && opensPlace(effectiveOpen, col.linkTarget) && (typeof raw === "string" || typeof raw === "number")) {
      const text = renderRecordFieldValue(draw, "text", raw, { field: col.key, record: row }, col.currency);
      const href = effectiveOpen.href(col.linkTarget, raw);
      const onClick = open
        ? (e: MouseEvent<HTMLAnchorElement>) => {
            e.stopPropagation();
            if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
            e.preventDefault();
            open(col.linkTarget!, raw);
          }
        : undefined;
      return (
        <a className="metaobjects-record-link" href={href} onClick={onClick}>
          {text}
        </a>
      );
    }
    return renderRecordFieldValue(draw, col.view, raw, { field: col.key, record: row }, col.currency);
  };

  const isEmpty = state.status === "ready" && visibleRows.length === 0;
  const totalCount = state.status === "ready" ? total : undefined;
  useEffect(() => {
    if (state.status === "ready") tellTotal?.(totalCount);
  }, [state.status, totalCount]);
  let countLabel: string | undefined;
  if (!canSeeAll && totalCount !== undefined && totalCount > visibleRows.length) {
    countLabel = `${visibleRows.length} of ${totalCount}`;
  } else if (!canSeeAll && totalCount === undefined && hasMore) {
    countLabel = `${visibleRows.length}+`;
  }
  const onRowClick =
    open !== undefined && opensPlace(open, `${props.targetEntity}.view`)
      ? (row: Readonly<Record<string, unknown>>) => {
          const pk = row[props.targetPkField];
          if (typeof pk === "string" || typeof pk === "number") {
            open(`${props.targetEntity}.view`, pk);
          }
        }
      : undefined;

  let body: ReactNode = null;
  if (state.status !== "ready") {
    body = (
      <RecordStateNotice
        state={state}
        entity={props.targetEntity}
        group={props.targetGroup}
        parts={parts}
        words={words}
      />
    );
  } else if (visibleRows.length > 0) {
    if (DataGridPart !== undefined) {
      const gridCols = props.columns.map((col) => ({
        id: col.key,
        accessorKey: col.field,
        header: resolveScreenWord(words, `${props.targetEntity}.${col.field}.label`, undefined, col.label),
        meta: {
          view: col.view,
          sortable: false,
          ...(col.currency !== undefined ? col.currency : {}),
        },
      }));
      const preRenderedCells: Record<string, (row: Readonly<Record<string, unknown>>, value: unknown) => ReactNode> = {};
      for (const col of props.columns) {
        if (col.reference !== undefined || col.link) {
          preRenderedCells[col.key] = (row) => renderCell(row, col);
        }
      }
      const gridState = {
        sorting: [] as UiGridSort[],
        pagination: { pageIndex: 0, pageSize: displayLimit } as UiGridPagination,
        columnFilters: [] as UiGridColumnFilter[],
      };
      body = (
        <div className="metaobjects-related-list-scroll" style={{ overflowX: "auto" }}>
          <DataGridPart
            columns={gridCols}
            grid={{ name: props.targetGroup, pageSize: displayLimit, filterable: false }}
            data={visibleRows as Readonly<Record<string, unknown>>[]}
            rowCount={visibleRows.length}
            state={gridState}
            onSortingChange={noopGridChange}
            onPaginationChange={noopGridChange}
            onColumnFiltersChange={noopGridChange}
            cells={Object.keys(preRenderedCells).length > 0 ? preRenderedCells : undefined}
            draw={draw}
            {...(onRowClick !== undefined ? { onRowClick } : {})}
          />
        </div>
      );
    } else {
      body = (
        <div className="metaobjects-related-list-scroll" style={{ overflowX: "auto" }}>
          <table className="metaobjects-related-list-table">
            <thead>
              <tr>
                {props.columns.map((col) => (
                  <th key={col.key}>
                    {resolveScreenWord(words, `${props.targetEntity}.${col.field}.label`, undefined, col.label)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {visibleRows.map((row, idx) => {
                const pk = row[props.targetPkField];
                const rowKey = typeof pk === "string" || typeof pk === "number" ? String(pk) : String(idx);
                return (
                  <tr
                    key={rowKey}
                    onClick={onRowClick !== undefined ? () => onRowClick(row) : undefined}
                    style={onRowClick !== undefined ? { cursor: "pointer" } : undefined}
                  >
                    {props.columns.map((col) => (
                      <td key={col.key}>{renderCell(row, col)}</td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      );
    }
  }

  return (
    <RelatedListPart
      title={title}
      count={totalCount}
      countLabel={countLabel}
      seeAllHref={seeAllHref}
      onSeeAll={onSeeAll}
      seeAllLabel={seeAllLabel}
      onCreate={onCreate}
      createLabel={createLabel}
      isEmpty={isEmpty}
      emptyState={<p className="metaobjects-empty">{emptyMessage}</p>}
    >
      {body}
    </RelatedListPart>
  );
}

/** One field of a to-one `relationship.group` section on a record. */
export interface ToOneGroupFieldSpec {
  readonly key: string;
  readonly field: string;
  readonly label: string;
  readonly view: string;
  readonly currency?: { readonly currency: string; readonly locale: string } | undefined;
  readonly reference?: ReferenceTargetSpec | undefined;
}

/**
 * Generated section for a to-one `relationship.group` entry (e.g. `customer.contact`):
 * fetches the related record by its FK id and renders the target group's fields, showing
 * loading/empty/refused/failed states inside its own section.
 */
export function RecordToOneGroupSection(props: {
  readonly targetEntity: string;
  readonly targetPath: string;
  readonly targetGroup: string;
  /** The related record's names table, when a field of it has a JSON name of its own. */
  readonly jsonNames?: JsonNames | undefined;
  readonly fkValue: KeyPrimitive | undefined;
  readonly fields: readonly ToOneGroupFieldSpec[];
  readonly draw?: ScreenDraw<string, DrawRenderer<any, ReactNode>> | undefined;
  readonly parts?: Partial<UiComponentMap> | undefined;
  readonly screens?: ScreensConfig<any> | undefined;
}): ReactElement {
  const ctxScreens = useOptionalScreens();
  const effectiveScreens = ctxScreens ?? props.screens;
  const parts = (props.parts ?? effectiveScreens?.parts) as Partial<UiComponentMap> | undefined;
  const words = effectiveScreens?.words as AnyWordsTable | undefined;
  const open = effectiveScreens?.open as OpenFn<any, any> | undefined;
  const draw = props.draw ?? (effectiveScreens?.draw as ScreenDraw<string, DrawRenderer<any, ReactNode>> | undefined);

  const { state, record } = useRecordData<Readonly<Record<string, unknown>>>(
    props.targetPath,
    props.fkValue,
    { screens: effectiveScreens, enabled: props.fkValue !== undefined, jsonNames: props.jsonNames },
  );

  const refRequests = useMemo<ReferenceBatchRequest[]>(() => {
    if (record === undefined) return [];
    const reqs: ReferenceBatchRequest[] = [];
    for (const f of props.fields) {
      if (f.reference === undefined) continue;
      reqs.push({ target: f.reference, ids: [record[f.field]] });
    }
    return reqs;
  }, [props.fields, record]);

  const refLookup = useReferenceBatchLookup(refRequests, { screens: effectiveScreens });

  if (props.fkValue === undefined) {
    const emptyMsg = resolveScreenWord(words, `${props.targetEntity}.${props.targetGroup}.empty`, undefined, "None");
    return <p className="metaobjects-empty">{emptyMsg}</p>;
  }

  if (state.status !== "ready" || record === undefined) {
    return (
      <RecordStateNotice
        state={state.status === "ready" ? { status: "gone" } : state}
        entity={props.targetEntity}
        group={props.targetGroup}
        parts={parts}
        words={words}
      />
    );
  }

  return (
    <dl className="metaobjects-record-fields">
      {props.fields.map((f) => {
        const label = resolveScreenWord(words, `${props.targetEntity}.${f.field}.label`, record, f.label);
        const val =
          f.reference !== undefined
            ? renderReferenceDisplay(record[f.field], f.reference, refLookup, { draw, open })
            : renderRecordFieldValue(draw, f.view, record[f.field], { field: f.key, record }, f.currency);
        return (
          <div key={f.key} className="metaobjects-record-field" data-field={f.key}>
            <dt className="metaobjects-record-label">{label}</dt>
            <dd className="metaobjects-record-value">{val}</dd>
          </div>
        );
      })}
    </dl>
  );
}
