// The whole generated list: the grid, its toolbar (New, the actions of the list, CSV, search is
// in the grid), the actions on each row, the bar of actions on the selected rows, the footer,
// and the five states every screen part reports.
//
// A generated `<Entity>List` passes what the model declares (`ListSpec`) and the hooks of one
// use; everything a person sees or does with it is here, so a generated file stays a few lines.

import { Fragment, useEffect, useMemo, useRef, useState, type ComponentType, type ReactElement, type ReactNode } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import {
  createWords,
  encodeRecordKey,
  lookupWordOverride,
  partStateFromError,
  type AnyWordsTable,
  type DrawRenderer,
  type GridExportFormat,
  type GridPagingMode,
  type GridRowActionsMode,
  type GridStateAdapter,
  type OpenFn,
  type RecordKey,
  type ScreenDraw,
  type ScreensConfig,
  type UiActionProps,
  type UiCellRenderer,
  type UiColumnFilterSpec,
  type UiDataGridProps,
  type UiNoticeProps,
  type UiPanelProps,
} from "@metaobjectsdev/runtime-web";
import { useResolvedGridFetcher } from "./reference-batch.js";
import { useOptionalScreens } from "./screens-context.js";
import { defaultDataGrid } from "./ui-data-grid.js";
import { rowKeyOf, useEntityListData, type ListTextSort, type UseEntityListDataResult } from "./use-entity-list.js";

/** What an action's generated input form needs from the list that shows it. */
export interface ListActionFormProps {
  /** What the list knows already, and the form does not ask for. */
  readonly given?: any;
  readonly draft?: false | undefined;
  readonly onSubmit: (values: any) => unknown;
  readonly submitLabel?: string | undefined;
}

/** Where an action goes once it succeeded. A place that takes no key names no fields. */
export interface ListOpensSpec {
  readonly place: string;
  readonly from?: "result" | "row" | undefined;
  readonly key?: readonly string[] | undefined;
}

/** One operation a list offers. */
export interface ListActionSpec {
  readonly name: string;
  /** What `words` files it under: `"Purchase.refund"`. */
  readonly word: string;
  /** The model's title, used as the label when `words` has none. */
  readonly title?: string | undefined;
  /** On each row, on the list as a whole, or on the selected rows. */
  readonly on: "row" | "list" | "selection";
  /** Absent, with `path`, when `place` runs it. */
  readonly method?: string | undefined;
  /** The route, with `:key` where a row's key goes. */
  readonly path?: string | undefined;
  /** The input's field that names the row; the path carries it, so the body does not. */
  readonly keyField?: string | undefined;
  /** The input's field that carries the selected rows' keys. */
  readonly keysField?: string | undefined;
  readonly permission?: string | undefined;
  /** Ask before running it. */
  readonly confirm?: boolean | undefined;
  readonly danger?: boolean | undefined;
  /** Offered only while the row's `field` holds one of these states. */
  readonly when?: { readonly field: string; readonly in: readonly string[] } | undefined;
  /** The form for what the action asks the person. */
  readonly form?: ComponentType<ListActionFormProps> | undefined;
  /** A place opened instead of running anything here: an edit form, or a page a group names. */
  readonly place?: string | undefined;
  /** The place to go to once it succeeded, and which fields of the answer or the row are its key. */
  readonly opens?: ListOpensSpec | undefined;
  /** Its answer is something of its own (a code, a count) and is shown until dismissed. */
  readonly showResult?: boolean | undefined;
}

/** A place a list opens, and the permission it needs. */
export interface ListPlaceSpec {
  readonly place: string;
  readonly permission?: string | undefined;
}

/** What the model declares about an object's lists; written by the generator. */
export interface ListSpec {
  readonly object: string;
  readonly path: string;
  readonly keyFields?: readonly string[] | undefined;
  readonly pageSize?: number | undefined;
  /** The list route's row cap, when the server configures one. */
  readonly maxLimit?: number | undefined;
  readonly filterable: boolean;
  readonly presetFilter?: Readonly<Record<string, unknown>> | undefined;
  readonly defaultSort?: { readonly field: string; readonly order: "asc" | "desc" } | undefined;
  /** The declared `@textSortCase`, and the fields it orders. */
  readonly textSort?: ListTextSort | undefined;
  readonly actions?: readonly ListActionSpec[] | undefined;
  /** The New button's place. */
  readonly create?: ListPlaceSpec | undefined;
  /** What a click on a row opens. */
  readonly view?: ListPlaceSpec | undefined;
  /** Groups that name an action: they offer exactly those, `create` among them. */
  readonly groupActions?: Readonly<Record<string, readonly string[]>> | undefined;
}

/** What the `toolbar` and `footer` hooks get. */
export interface ListSlotContext {
  /** Read the list again. */
  readonly refresh: () => void;
  readonly selection: readonly RecordKey[];
  /** Save the rows as filtered and sorted as a file. */
  readonly download: (format: GridExportFormat) => Promise<void>;
  /** What the list draws there when no hook is given. */
  readonly defaults: ReactNode;
}

/** What the `rowActions` hook gets beside the row. */
export interface ListRowSlotContext {
  readonly refresh: () => void;
  readonly key: RecordKey | undefined;
  readonly defaults: ReactNode;
}

/** The hooks of one use of a list. */
export interface EntityListHooks<Row extends object, Filter = Record<string, unknown>> {
  filter?: Filter | undefined;
  columns?: ((columns: readonly ColumnDef<Row>[]) => ColumnDef<Row>[]) | undefined;
  pageSize?: number | undefined;
  /** This list's way of paging, over the screens file's `grid.paging`. */
  paging?: GridPagingMode | undefined;
  /** Replaces what each row offers; `defaults` in the context is what the model declares. */
  rowActions?: ((row: Row, context: ListRowSlotContext) => ReactNode) | undefined;
  /** Replaces the buttons over the grid; `defaults` in the context is what the model declares. */
  toolbar?: ((context: ListSlotContext) => ReactNode) | undefined;
  /** Drawn under the grid, for totals. */
  footer?: ReactNode | ((context: ListSlotContext) => ReactNode);
  /** Called after an action succeeded, with its name and what it answered. */
  onDone?: ((action: string, result: unknown) => void) | undefined;
  onRowClick?: ((row: Row) => void) | undefined;
  draw?: ScreenDraw<string, DrawRenderer<any, ReactNode>> | undefined;
  emptyState?: ReactNode;
  /** Read again whenever this changes. */
  refresh?: string | number | undefined;
  /** What the state adapter files this list under; needed when a screen shows two of one object. */
  gridKey?: string | undefined;
  /** Where this list keeps its state; `false` keeps it in memory. */
  gridState?: GridStateAdapter | false | undefined;
  /** The files this list offers to download. The list's route must serve them. */
  exports?: readonly GridExportFormat[] | undefined;
  /** Offer row selection although no declared action needs it. */
  selectable?: boolean | undefined;
}

export interface EntityListViewProps<Row extends object, Filter = Record<string, unknown>>
  extends EntityListHooks<Row, Filter> {
  spec: ListSpec;
  group: string;
  baseColumns: readonly ColumnDef<Row>[];
  cells?: Partial<Record<string, UiCellRenderer<Row, ReactNode>>> | undefined;
  screens?: ScreensConfig<any> | undefined;
  /** The application's component map; the screens file's `parts` win over it. */
  components?: object | undefined;
}

interface ListParts {
  readonly DataGrid: ComponentType<UiDataGridProps<any, any, ReactNode>>;
  readonly Action: ComponentType<UiActionProps<ReactNode>>;
  readonly Notice: ComponentType<UiNoticeProps<ReactNode>>;
  readonly Panel: ComponentType<UiPanelProps<ReactNode>>;
}

function Dialog({ label, onClose, children }: { label: string; onClose(): void; children: ReactNode }): ReactElement {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (el === null) return;
    const before = el.ownerDocument.activeElement as HTMLElement | null;
    if (typeof el.showModal === "function") el.showModal();
    else el.setAttribute("open", "");
    // Taken out of the page rather than closed, a dialog leaves the focus nowhere.
    return () => before?.focus?.();
  }, []);
  return (
    <dialog ref={ref} aria-label={label} onClose={onClose} onCancel={onClose}>
      {children}
    </dialog>
  );
}

function PlainAction(props: UiActionProps<ReactNode>): ReactElement {
  const [asking, setAsking] = useState(false);
  const ask = props.confirm !== undefined;
  return (
    <span className="metaobjects-action" data-action={props.name}>
      <button
        type="button"
        disabled={props.disabled === true}
        // Not `disabled` while it runs: that would drop the focus, and a refusal is said right here.
        aria-disabled={props.pending === true}
        onClick={() => { if (props.pending === true) return; if (ask) setAsking(true); else props.onRun(); }}
      >
        {props.pending === true ? (props.pendingLabel ?? props.label) : props.label}
      </button>
      {asking && (
        <Dialog label={props.label} onClose={() => setAsking(false)}>
          <p>{props.confirm}</p>
          <button type="button" onClick={() => { setAsking(false); props.onRun(); }}>{props.confirmLabel ?? props.label}</button>{" "}
          <button type="button" onClick={() => { setAsking(false); props.onCancel?.(); }}>{props.cancelLabel ?? "Cancel"}</button>
        </Dialog>
      )}
      {props.refusal !== undefined && <span role="alert"> {props.refusal}</span>}
    </span>
  );
}

function PlainNotice(props: UiNoticeProps<ReactNode>): ReactElement {
  return (
    <div
      className={`metaobjects-notice metaobjects-notice-${props.tone}`}
      role={props.tone === "error" || props.tone === "warning" ? "alert" : "status"}
    >
      {props.title !== undefined && <strong>{props.title} </strong>}
      {props.message !== undefined && <span>{props.message} </span>}
      {props.children}
      {props.action}
      {props.onDismiss !== undefined && (
        <button type="button" onClick={() => props.onDismiss?.()}>{props.dismissLabel ?? "Dismiss"}</button>
      )}
    </div>
  );
}

function PlainPanel(props: UiPanelProps<ReactNode>): ReactElement {
  return (
    <Dialog label={props.title} onClose={() => { props.onClose(); }}>
      <h2>{props.title}</h2>
      {props.children}
      <button type="button" onClick={() => props.onClose()}>Cancel</button>
    </Dialog>
  );
}

const PLAIN_PARTS: ListParts = {
  DataGrid: defaultDataGrid as unknown as ListParts["DataGrid"],
  Action: PlainAction,
  Notice: PlainNotice,
  Panel: PlainPanel,
};

function refusalSentence(
  raw: unknown,
  word: string,
  words: AnyWordsTable | undefined,
  t: (key: string, record?: unknown) => string,
  record: unknown,
): string {
  const state = partStateFromError(raw);
  const own = state.code !== undefined ? lookupWordOverride(words, `${word}.${state.code}`, record) : undefined;
  if (own !== undefined) return own;
  if (state.status === "refused" && state.reason === "unauthenticated") return "Sign in to do this.";
  if (state.status === "refused" && state.reason === "forbidden") return "You are not allowed to do this.";
  // A sentence the server wrote says more than its code; a client's "HTTP 409" says less.
  const body = (raw as { body?: { message?: unknown } | null } | null)?.body;
  if (typeof body?.message === "string" && body.message !== "") return body.message;
  if (state.code !== undefined) return t(`${word}.${state.code}`, record);
  return state.message || "This could not be done.";
}

function ResultBody({ value }: { value: unknown }): ReactElement {
  if (typeof value !== "object" || value === null) return <span>{String(value)}</span>;
  return (
    <dl>
      {Object.entries(value).map(([name, v]) => (
        <Fragment key={name}>
          <dt>{name.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/^./, (c) => c.toUpperCase())}</dt>
          <dd>{typeof v === "object" && v !== null ? JSON.stringify(v) : String(v ?? "—")}</dd>
        </Fragment>
      ))}
    </dl>
  );
}

/** One use of an action: what it acts on. */
interface ActionTarget {
  readonly spec: ListActionSpec;
  readonly recordKey?: RecordKey | undefined;
  readonly row?: object | undefined;
}

interface ActionRunner {
  readonly parts: ListParts;
  readonly screens: ScreensConfig<any> | undefined;
  readonly words: AnyWordsTable | undefined;
  readonly t: (key: string, record?: unknown) => string;
  readonly selection: readonly RecordKey[];
  /** Send it, with what the person entered. */
  readonly send: (target: ActionTarget, values?: Readonly<Record<string, unknown>>) => Promise<void>;
  /** Show its form. */
  readonly ask: (target: ActionTarget) => void;
}

function pathKey(key: RecordKey): string {
  return (typeof key === "object" ? Object.values(key) : [key]).map((k) => encodeURIComponent(String(k))).join("/");
}

function confirmSentence(target: ActionTarget, runner: ActionRunner): string | undefined {
  const { spec, row } = target;
  const { words, t, selection } = runner;
  if (spec.confirm !== true) return undefined;
  if (spec.on !== "selection") return t(`${spec.word}.confirm`, row);
  return lookupWordOverride(words, `${spec.word}.confirm`) ?? `${t(`${spec.word}.label`)}: ${selection.length} selected?`;
}

/** One action's button, with its question and its refusal. */
function ListAction({ runner, ...target }: ActionTarget & { readonly runner: ActionRunner }): ReactElement | null {
  const { spec, recordKey, row } = target;
  const { parts, words, t } = runner;
  const open = runner.screens?.open as OpenFn<any, any> | undefined;
  const [pending, setPending] = useState(false);
  const [refusal, setRefusal] = useState<string>();
  const label = lookupWordOverride(words, `${spec.word}.label`, row) ?? spec.title ?? t(`${spec.word}.label`, row);
  if (spec.place !== undefined && open === undefined) return null;

  const run = async (): Promise<void> => {
    setRefusal(undefined);
    if (spec.place !== undefined) return open?.(spec.place, recordKey);
    if (spec.form !== undefined) return runner.ask(target);
    setPending(true);
    try {
      await runner.send(target);
    } catch (raw) {
      setRefusal(refusalSentence(raw, spec.word, words, t, row));
    } finally {
      setPending(false);
    }
  };

  return (
    <parts.Action
      name={spec.name}
      label={label}
      variant={spec.danger === true ? "danger" : "secondary"}
      pending={pending}
      pendingLabel={t(`${spec.word}.pending`, row)}
      // A form is its own question: the person still has to send it.
      confirm={spec.form === undefined ? confirmSentence(target, runner) : undefined}
      confirmLabel={label}
      onRun={run}
      refusal={refusal}
    />
  );
}

/** The button that saves the list as a file. */
function ExportAction(props: { word: string; runner: ActionRunner; download: () => Promise<void> }): ReactElement {
  const { word, runner, download } = props;
  const { parts, words, t } = runner;
  const [pending, setPending] = useState(false);
  const [refusal, setRefusal] = useState<string>();
  return (
    <parts.Action
      name="export"
      label={lookupWordOverride(words, word) ?? "Download CSV"}
      variant="secondary"
      pending={pending}
      onRun={async () => {
        setRefusal(undefined);
        setPending(true);
        try {
          await download();
        } catch (raw) {
          setRefusal(refusalSentence(raw, word, words, t, undefined));
        } finally {
          setPending(false);
        }
      }}
      refusal={refusal}
    />
  );
}

/** The form of an action, over the grid: a panel in a table cell would sit inside the row. */
function ActionPanel(props: { target: ActionTarget; runner: ActionRunner; onClose: () => void }): ReactElement {
  const { target, runner, onClose } = props;
  const { spec, row } = target;
  const { parts, words, t } = runner;
  const label = lookupWordOverride(words, `${spec.word}.label`, row) ?? spec.title ?? t(`${spec.word}.label`, row);
  const question = confirmSentence(target, runner);
  const Form = spec.form!;
  const given = {
    ...(spec.keyField !== undefined ? { [spec.keyField]: target.recordKey } : {}),
    ...(spec.keysField !== undefined ? { [spec.keysField]: runner.selection } : {}),
  };
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    const page = el?.ownerDocument;
    const before = page?.activeElement as HTMLElement | null | undefined;
    if (el !== null && page !== undefined && !el.contains(page.activeElement)) {
      el.querySelector<HTMLElement>("input,select,textarea")?.focus();
    }
    return () => before?.focus?.();
  }, []);
  return (
    <div ref={ref} onKeyDown={(e) => { if (e.key === "Escape" && !e.defaultPrevented) onClose(); }}>
      <parts.Panel title={label} onClose={onClose}>
        {question !== undefined && <p>{question}</p>}
        <Form
          submitLabel={label}
          given={given}
          draft={false}
          onSubmit={async (values: Record<string, unknown>) => {
            try {
              await runner.send(target, values);
            } catch (raw) {
              // The form shows the refusal; it gets the action's own sentence, and the issues
              // that name its fields.
              const state = partStateFromError(raw);
              const issues = state.status === "refused" ? state.issues : undefined;
              throw Object.assign(new Error(refusalSentence(raw, spec.word, words, t, row)), {
                ...("httpStatus" in state ? { status: state.httpStatus } : {}),
                ...(state.code !== undefined ? { code: state.code } : {}),
                ...(issues !== undefined ? { issues } : {}),
              });
            }
          }}
        />
      </parts.Panel>
    </div>
  );
}

function isOffered(when: ListActionSpec["when"], row: object): boolean {
  if (when === undefined) return true;
  const state = (row as Record<string, unknown>)[when.field];
  return typeof state === "string" && when.in.includes(state);
}

/** The actions a group offers: exactly those it names, else what the screens file asks for. */
function offeredActions(
  spec: ListSpec,
  group: string,
  mode: GridRowActionsMode,
  allowed: (permission: string | undefined) => boolean,
): readonly ListActionSpec[] {
  const named = spec.groupActions?.[group];
  return (spec.actions ?? []).filter((a) => {
    if (!allowed(a.permission)) return false;
    if (a.on === "row" && mode !== "declared") return mode === "all";
    // A button to a page is there only where a group names the page.
    return named !== undefined ? named.includes(a.name) : a.on !== "row" && a.place === undefined;
  });
}

/** A whole list of one object: everything a generated `<Entity>List` draws. */
export function EntityListView<Row extends object, Filter = Record<string, unknown>>(
  props: EntityListViewProps<Row, Filter>,
): ReactElement {
  const { spec, group } = props;
  const mounted = useOptionalScreens();
  const screens = mounted ?? props.screens;
  const words = screens?.words as AnyWordsTable | undefined;
  const open = screens?.open as OpenFn<any, any> | undefined;
  const can = screens?.can as ((permission: string) => boolean) | undefined;
  const parts = useMemo(
    () => ({ ...PLAIN_PARTS, ...props.components, ...screens?.parts }) as ListParts,
    [props.components, screens?.parts],
  );
  const t = useMemo(
    () => createWords({ words: words as never }) as unknown as (key: string, record?: unknown) => string,
    [words],
  );
  const titledColumns = useMemo<readonly ColumnDef<Row>[]>(() => {
    if (words === undefined) return props.baseColumns;
    return props.baseColumns.map((col) => {
      const accessorKey = typeof (col as { accessorKey?: unknown }).accessorKey === "string"
        ? (col as { accessorKey: string }).accessorKey
        : undefined;
      const nextHeader = typeof col.header === "string" && accessorKey !== undefined
        ? (lookupWordOverride(words, `${spec.object}.${accessorKey}.label`) ?? col.header)
        : undefined;
      const meta = col.meta as { filter?: UiColumnFilterSpec | undefined } | undefined;
      const filter = meta?.filter;
      const nextOptions = filter?.kind === "choice" && filter.options !== undefined
        ? filter.options.map((opt) => ({
            ...opt,
            label: lookupWordOverride(words, `${spec.object}.${filter.field}.${opt.value}`) ?? opt.label,
          }))
        : undefined;
      const headerChanged = nextHeader !== undefined && nextHeader !== col.header;
      if (!headerChanged && nextOptions === undefined) return col;
      return {
        ...col,
        ...(headerChanged ? { header: nextHeader } : {}),
        ...(nextOptions !== undefined ? { meta: { ...meta, filter: { ...filter!, options: nextOptions } } } : {}),
      } as ColumnDef<Row>;
    });
  }, [props.baseColumns, spec.object, words]);
  const allowed = (permission: string | undefined): boolean =>
    permission === undefined || can === undefined || can(permission);

  const actions = offeredActions(spec, group, screens?.grid?.rowActions ?? "declared", allowed);
  const rowActions = actions.filter((a) => a.on === "row");
  const listActions = actions.filter((a) => a.on === "list");
  const bulkActions = actions.filter((a) => a.on === "selection");

  const list: UseEntityListDataResult<Row> = useEntityListData<Row, Filter>({
    path: spec.path,
    filter: props.filter,
    presetFilter: spec.presetFilter,
    defaultSort: spec.defaultSort,
    textSort: spec.textSort,
    pageSize: props.pageSize ?? spec.pageSize,
    maxLimit: spec.maxLimit,
    paging: props.paging,
    keyFields: spec.keyFields,
    selectable: props.selectable ?? bulkActions.length > 0,
    gridKey: props.gridKey ?? `${spec.object}.${group}`,
    gridState: props.gridState,
    refresh: props.refresh,
    screens,
  });
  const fetcher = useResolvedGridFetcher(screens);
  const [done, setDone] = useState<{ word: string; row?: unknown; result?: unknown }>();
  const [asked, setAsked] = useState<ActionTarget>();
  const section = useRef<HTMLElement>(null);
  const acted = useRef(false);
  // A finished action often takes its own button away (the row is gone, nothing is selected any
  // more). The focus then goes to the list, not to the top of the page.
  useEffect(() => {
    const page = section.current?.ownerDocument;
    if (!acted.current || page === undefined || (page.activeElement !== null && page.activeElement !== page.body)) return;
    acted.current = false;
    section.current?.focus({ preventScroll: true });
  });

  const send: ActionRunner["send"] = async ({ spec: action, recordKey, row }, values) => {
    if (fetcher === undefined) throw new Error("No fetcher is configured to run this action.");
    if (action.path === undefined) return;
    let path = recordKey === undefined ? action.path : action.path.replace(":key", pathKey(recordKey));
    const body: Record<string, unknown> = {
      ...values,
      ...(action.keysField !== undefined ? { [action.keysField]: list.selection } : {}),
    };
    if (action.keyField !== undefined) delete body[action.keyField];
    // A DELETE carries no body: its input travels in the address, as in the generated client.
    const inQuery = action.method === "DELETE";
    if (inQuery) {
      const qs = new URLSearchParams();
      for (const [name, value] of Object.entries(body)) {
        for (const v of Array.isArray(value) ? value : [value]) {
          if (v !== undefined && v !== null) qs.append(name, typeof v === "object" ? JSON.stringify(v) : String(v));
        }
      }
      if (qs.toString() !== "") path += `?${qs}`;
    }
    const hasBody = !inQuery && (values !== undefined || action.keysField !== undefined);
    const result = await fetcher<unknown>(path, {
      method: action.method ?? "POST",
      ...(hasBody ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}),
    });
    acted.current = true;
    setAsked(undefined);
    setDone({
      word: action.word,
      ...(row !== undefined ? { row } : {}),
      ...(action.showResult === true && result !== undefined && result !== null ? { result } : {}),
    });
    // A row the action may have taken away must not stay selected.
    if (row === undefined) list.controls.selection?.clear();
    else list.controls.selection?.setSelected([row as Row], false);
    list.refetch();
    props.onDone?.(action.name, result);
    if (action.opens !== undefined && open !== undefined) {
      const { place, from, key } = action.opens;
      const source = from === "result" ? result : row;
      open(place, from !== undefined && typeof source === "object" && source !== null ? rowKeyOf(source, key) : undefined);
    }
  };

  const { Notice, DataGrid, Action } = parts;
  const { partState } = list;
  if (partState.status === "gone" || (partState.status === "refused" && partState.reason !== "validation")) {
    const code = partState.code ?? (partState.status === "refused" ? partState.reason : partState.status);
    const own = lookupWordOverride(words, `${spec.object}.${group}.${code}`);
    const message = own ?? (partState.status === "gone"
      ? "This list is not here any more."
      : partState.reason === "unauthenticated"
        ? "Sign in to see this list."
        : "You do not have permission to see this list.");
    return <div data-state={partState.status}><Notice tone="warning" message={message} /></div>;
  }

  const runner: ActionRunner = { parts, screens, words, t, selection: list.selection, send, ask: setAsked };
  const named = spec.groupActions?.[group];
  const create = spec.create;
  const offersNew = create !== undefined && open !== undefined && allowed(create.permission)
    && (named === undefined || named.includes("create"));
  const exportsCsv = props.exports?.includes("csv") === true;
  const toolbarDefaults: ReactNode = offersNew || listActions.length > 0 || exportsCsv
    ? (
      <>
        {offersNew && (
          <Action
            name="create"
            label={lookupWordOverride(words, `${spec.object}.create.label`) ?? "New"}
            variant="primary"
            onRun={() => open(create.place)}
          />
        )}
        {listActions.map((a) => <ListAction key={a.name} spec={a} runner={runner} />)}
        {exportsCsv && (
          <ExportAction word={`${spec.object}.${group}.export`} runner={runner} download={() => list.download("csv")} />
        )}
      </>
    )
    : null;
  const slot: ListSlotContext = {
    refresh: list.refetch,
    selection: list.selection,
    download: list.download,
    defaults: toolbarDefaults,
  };
  const toolbar = props.toolbar !== undefined ? props.toolbar(slot) : toolbarDefaults;
  const footer = typeof props.footer === "function" ? props.footer({ ...slot, defaults: null }) : props.footer;

  const rowActionsOf = (row: Row): ReactNode => {
    const key = rowKeyOf(row, spec.keyFields);
    const shown = key === undefined ? [] : rowActions.filter((a) => isOffered(a.when, row));
    const defaults = shown.length === 0
      ? null
      : shown.map((a) => <ListAction key={a.name} spec={a} row={row} recordKey={key} runner={runner} />);
    const drawn = props.rowActions !== undefined ? props.rowActions(row, { refresh: list.refetch, key, defaults }) : defaults;
    // The grid keys rows by place; a question or a refusal belongs to the record.
    return <Fragment key={key === undefined ? undefined : encodeRecordKey(key)}>{drawn}</Fragment>;
  };

  const view = spec.view;
  const openRow = view !== undefined && open !== undefined && allowed(view.permission)
    ? (row: Row) => {
        const key = rowKeyOf(row, spec.keyFields);
        if (key !== undefined) open(view.place, key);
      }
    : undefined;
  const onRowClick = props.onRowClick ?? openRow;
  const failed = partState.status === "failed" || partState.status === "refused";

  return (
    <section
      ref={section}
      tabIndex={-1}
      onKeyDownCapture={() => { acted.current = false; }}
      onPointerDownCapture={() => { acted.current = false; }}
      className="metaobjects-list"
      aria-label={t(`${spec.object}.${group}.title`)}
      data-state={partState.status}
    >
      {toolbar !== null && toolbar !== undefined && (
        <div className="metaobjects-list-toolbar" role="group" aria-label="List actions">{toolbar}</div>
      )}
      {done !== undefined && (
        <Notice tone="success" message={t(`${done.word}.done`, done.row)} onDismiss={() => setDone(undefined)}>
          {done.result !== undefined ? <ResultBody value={done.result} /> : undefined}
        </Notice>
      )}
      {failed && (
        <Notice
          tone="error"
          message={partState.message || "The list could not be read."}
          action={<button type="button" onClick={() => { acted.current = true; list.refetch(); }}>Try again</button>}
        />
      )}
      {asked !== undefined && <ActionPanel target={asked} runner={runner} onClose={() => setAsked(undefined)} />}
      {bulkActions.length > 0 && list.selection.length > 0 && (
        <div className="metaobjects-list-selection" role="group" aria-label="Actions on the selected rows">
          <span role="status">{list.selection.length} selected</span>{" "}
          {bulkActions.map((a) => <ListAction key={a.name} spec={a} runner={runner} />)}{" "}
          <button type="button" onClick={() => list.controls.selection?.clear()}>Clear selection</button>
        </div>
      )}
      <DataGrid
        columns={props.columns !== undefined ? props.columns(titledColumns) : [...titledColumns]}
        grid={{ name: group, pageSize: props.pageSize ?? spec.pageSize ?? 25, filterable: spec.filterable }}
        data={list.data}
        rowCount={list.rowCount}
        state={list.state as UiDataGridProps["state"]}
        onSortingChange={list.onSortingChange as UiDataGridProps["onSortingChange"]}
        onPaginationChange={list.onPaginationChange as UiDataGridProps["onPaginationChange"]}
        onColumnFiltersChange={list.onColumnFiltersChange as UiDataGridProps["onColumnFiltersChange"]}
        {...(spec.filterable ? { search: list.search, onSearchChange: list.onSearchChange } : {})}
        isLoading={list.isLoading}
        // The notice above says what went wrong, and offers to try again.
        error={null}
        emptyState={failed ? null : props.emptyState ?? t(`${spec.object}.${group}.empty`)}
        {...(onRowClick !== undefined ? { onRowClick } : {})}
        {...(rowActions.length > 0 || props.rowActions !== undefined ? { actions: rowActionsOf } : {})}
        cells={props.cells}
        draw={props.draw ?? (screens?.draw as EntityListViewProps<Row>["draw"])}
        screens={screens}
        controls={list.controls}
      />
      {footer !== null && footer !== undefined && <div className="metaobjects-list-footer">{footer}</div>}
    </section>
  );
}
