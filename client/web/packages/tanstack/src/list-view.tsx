// The whole generated list: the grid, its toolbar (New, the actions of the list, CSV, search is
// in the grid), the actions on each row, the bar of actions on the selected rows, the footer,
// and the five states every screen part reports.
//
// A generated `<Entity>List` passes what the model declares (`ListSpec`) and the hooks of one
// use; everything a person sees or does with it is here, so a generated file stays a few lines.

import { Fragment, useEffect, useMemo, useRef, useState, type ComponentType, type ReactElement, type ReactNode } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import {
  DEFAULT_PAGE_LABELS,
  actionFormError,
  actionDone, actionLabel,
  actionRefusal,
  actionResultLines,
  createWords,
  encodeRecordKey,
  isActionOffered,
  lookupWordOverride,
  mergeGridPresentation,
  openAfterAction,
  readAgainOnConflict,
  recordKeyOf,
  recordsChanged,
  sendAction,
  type ActionOpensSpec,
  type AnyWordsTable,
  type DrawRenderer,
  type GridExportFormat,
  type GridPagingMode,
  type GridPresentation,
  type GridRowActionsMode,
  type GridStateAdapter,
  type OpenFn,
  type RecordKey,
  type ScreenActionSpec,
  type ScreenDraw,
  type ScreensConfig,
  type UiActionProps,
  type UiCellRenderer,
  type UiColumnFilterSpec,
  type UiDataGridProps,
  type UiNoticeProps,
  type UiPanelProps,
  opensPlace,
  filterWords,
} from "@metaobjectsdev/runtime-web";
import { useResolvedGridFetcher } from "./reference-batch.js";
import { useOptionalScreens } from "./screens-context.js";
import { defaultDataGrid } from "./ui-data-grid.js";
import { useEntityListData, type ListTextSort, type UseEntityListDataResult } from "./use-entity-list.js";

/** What an action's generated input form needs from the list that shows it. */
export interface ListActionFormProps {
  /** What the list knows already, and the form does not ask for. */
  readonly given?: any;
  readonly draft?: false | undefined;
  readonly onSubmit: (values: any) => unknown;
  readonly submitLabel?: string | undefined;
}

/** Where an action goes once it succeeded. */
export type ListOpensSpec = ActionOpensSpec;

/** One operation a list offers. */
export type ListActionSpec = ScreenActionSpec<ComponentType<ListActionFormProps>>;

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
  /** The API refuses what no permission allows: without `can`, nothing that needs one is offered. */
  readonly guarded?: boolean | undefined;
  /** JSON name -> field name, where they differ: what a column's or a filter's word keys are built from. */
  readonly wordNames?: Readonly<Record<string, string>> | undefined;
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

export interface ListLinkFilter {
  readonly values: Readonly<Record<string, unknown>>;
  readonly onRemove?: ((field?: string) => void) | undefined;
}

/** The hooks of one use of a list. */
export interface EntityListHooks<Row extends object, Filter = Record<string, unknown>> {
  filter?: Filter | undefined;
  /** Conditions the person came with, such as those of the address. They are added to `filter` and
   *  drawn as chips, which `onRemove` takes off: the one on a field, or all of them. */
  linkFilter?: ListLinkFilter | undefined;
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
  /** How this list's table looks, over the screens file's `grid.table`. With either of them, a row
   *  is a link to its own page when the model gives the object one. */
  table?: GridPresentation<Row, ReactNode> | undefined;
  /** Called with the keys of the rows on the page, in order, whenever they change. */
  onRowKeys?: ((keys: readonly RecordKey[]) => void) | undefined;
  /** Called with how many rows there are, whenever a read tells it. */
  onTotal?: ((total: number | undefined) => void) | undefined;
  /** What the New button starts its form with, such as the parent of a related list. */
  createValues?: Readonly<Record<string, unknown>> | undefined;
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

/** `table` with a chip for each condition the person came with. */
function withLinkChips<Row extends object>(
  table: GridPresentation<Row, ReactNode> | undefined,
  link: ListLinkFilter | undefined,
  own: unknown,
  columns: readonly ColumnDef<Row>[],
  nameOf: (field: string) => string,
): GridPresentation<Row, ReactNode> | undefined {
  // A condition of the list's own on the same field has taken the place of the link's.
  const values = Object.entries(link?.values ?? {}).filter(([field]) => (own as Record<string, unknown> | undefined)?.[field] === undefined);
  if (table === undefined || link === undefined || values.length === 0) return table;
  const chips = values.map(([field, value]) => {
    const column = columns.find((c) => (c.meta as { filter?: UiColumnFilterSpec } | undefined)?.filter?.field === field);
    const name = typeof column?.header === "string" ? column.header : nameOf(field);
    const filter = (column?.meta as { filter?: UiColumnFilterSpec } | undefined)?.filter;
    return {
      id: `link:${field}`,
      label: filter !== undefined ? `${name}: ${filterWords(filter, value)}` : typeof value === "object" ? name : `${name}: ${String(value)}`,
      ...(link.onRemove !== undefined ? { onRemove: () => link.onRemove!(field) } : {}),
    };
  });
  return {
    ...table,
    extraChips: [...(table.extraChips ?? []), ...chips],
    onClearFilters: () => {
      if (table.onClearFilters !== undefined) table.onClearFilters();
      else for (const chip of table.extraChips ?? []) chip.onRemove?.();
      link.onRemove?.();
    },
  };
}

interface ListParts {
  readonly DataGrid: ComponentType<UiDataGridProps<any, any, ReactNode> & { table?: GridPresentation<any, ReactNode> | undefined }>;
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

function ResultBody({ value, money }: { value: unknown; money?: ListActionSpec["money"] }): ReactElement {
  if (typeof value !== "object" || value === null) return <span>{String(value)}</span>;
  return (
    <dl>
      {actionResultLines(value, money).map(([name, text]) => (
        <Fragment key={name}>
          <dt>{name}</dt>
          <dd>{text}</dd>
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

interface RowRefusal {
  readonly action: string;
  readonly key: string;
  readonly message: string;
}

interface ActionRunner {
  readonly parts: ListParts;
  readonly screens: ScreensConfig<any> | undefined;
  readonly words: AnyWordsTable | undefined;
  readonly t: (key: string, record?: unknown) => string;
  readonly selection: readonly RecordKey[];
  /** Send it, with what the person entered. */
  readonly send: (target: ActionTarget, values?: Readonly<Record<string, unknown>>) => Promise<void>;
  /** Keep a refusal with its record: the list reads again and may take the button away. */
  readonly refused: (refusal: RowRefusal | undefined) => void;
  /** Show its form. */
  readonly ask: (target: ActionTarget) => void;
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
  const label = actionLabel(spec, words, t, row);
  if (spec.place !== undefined && !opensPlace(open, spec.place)) return null;

  const run = async (): Promise<void> => {
    setRefusal(undefined);
    runner.refused(undefined);
    if (spec.place !== undefined) return open?.(spec.place, recordKey);
    if (spec.form !== undefined) return runner.ask(target);
    setPending(true);
    try {
      await runner.send(target);
    } catch (raw) {
      const message = actionRefusal(raw, spec.word, words, t, row);
      setRefusal(message);
      if (readAgainOnConflict(raw) && recordKey !== undefined) {
        runner.refused({ action: spec.name, key: encodeRecordKey(recordKey), message });
      }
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
          setRefusal(actionRefusal(raw, word, words, t, undefined));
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
  const label = actionLabel(spec, words, t, row);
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
              readAgainOnConflict(raw);
              // The form shows the refusal; it gets the action's own sentence, and the issues
              // that name its fields.
              throw actionFormError(raw, actionRefusal(raw, spec.word, words, t, row));
            }
          }}
        />
      </parts.Panel>
    </div>
  );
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
        ? (lookupWordOverride(words, `${spec.object}.${spec.wordNames?.[accessorKey] ?? accessorKey}.label`) ?? col.header)
        : undefined;
      const meta = col.meta as { filter?: UiColumnFilterSpec | undefined } | undefined;
      const filter = meta?.filter;
      const nextOptions = filter?.kind === "choice" && filter.options !== undefined
        ? filter.options.map((opt) => ({
            ...opt,
            label: lookupWordOverride(words, `${spec.object}.${spec.wordNames?.[filter.field] ?? filter.field}.${opt.value}`) ?? opt.label,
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
  }, [props.baseColumns, spec.object, spec.wordNames, words]);
  const allowed = (permission: string | undefined): boolean =>
    permission === undefined || (can !== undefined ? can(permission) : spec.guarded !== true);

  const actions = offeredActions(spec, group, screens?.grid?.rowActions ?? "declared", allowed);
  const rowActions = actions.filter((a) => a.on === "row");
  const listActions = actions.filter((a) => a.on === "list");
  const bulkActions = actions.filter((a) => a.on === "selection");

  const list: UseEntityListDataResult<Row> = useEntityListData<Row, Filter>({
    path: spec.path,
    filter: props.linkFilter === undefined ? props.filter : { ...props.linkFilter.values, ...props.filter } as Filter,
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
  const [done, setDone] = useState<{ action: ListActionSpec; row?: unknown; result?: unknown }>();
  const [asked, setAsked] = useState<ActionTarget>();
  const [rowRefusal, setRowRefusal] = useState<RowRefusal>();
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
    const result = await sendAction(fetcher, action, { recordKey, values, selection: list.selection });
    acted.current = true;
    setAsked(undefined);
    setDone({
      action,
      ...(row !== undefined ? { row } : {}),
      ...(action.showResult === true && result !== undefined && result !== null ? { result } : {}),
    });
    // A row the action may have taken away must not stay selected.
    if (row === undefined) list.controls.selection?.clear();
    else list.controls.selection?.setSelected([row as Row], false);
    // This list, and every other list and record on the page.
    recordsChanged();
    props.onDone?.(action.name, result);
    openAfterAction(action.opens, open, result, row);
  };

  const { onRowKeys } = props;
  const rowKeys = list.data.map((row) => recordKeyOf(row, spec.keyFields)).filter((key) => key !== undefined);
  const rowKeysText = rowKeys.map(encodeRecordKey).join("\n");
  useEffect(() => {
    onRowKeys?.(rowKeys);
    // The keys are the same rows as long as their text is.
  }, [rowKeysText, onRowKeys]);
  const { onTotal } = props;
  const known = list.partState.status === "ready";
  const { total } = list.controls.paging;
  useEffect(() => {
    if (known) onTotal?.(total);
  }, [known, total, onTotal]);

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

  const runner: ActionRunner = { parts, screens, words, t, selection: list.selection, send, ask: setAsked, refused: setRowRefusal };
  const named = spec.groupActions?.[group];
  const create = spec.create;
  const offersNew = create !== undefined && open !== undefined && opensPlace(open, create.place) && allowed(create.permission)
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
            onRun={() => (props.createValues === undefined
              ? open(create.place)
              : open(create.place, undefined, props.createValues))}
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
    const key = recordKeyOf(row, spec.keyFields);
    const shown = key === undefined ? [] : rowActions.filter((a) => isActionOffered(a.when, row));
    const refused = key !== undefined && rowRefusal?.key === encodeRecordKey(key)
      && !shown.some((a) => a.name === rowRefusal.action) ? rowRefusal : undefined;
    const defaults = shown.length === 0 && refused === undefined
      ? null
      : (
        <>
          {shown.map((a) => <ListAction key={a.name} spec={a} row={row} recordKey={key} runner={runner} />)}
          {refused !== undefined && (
            <Notice tone="error" message={refused.message} onDismiss={() => setRowRefusal(undefined)} />
          )}
        </>
      );
    const drawn = props.rowActions !== undefined ? props.rowActions(row, { refresh: list.refetch, key, defaults }) : defaults;
    // The grid keys rows by place; a question or a refusal belongs to the record.
    return <Fragment key={key === undefined ? undefined : encodeRecordKey(key)}>{drawn}</Fragment>;
  };

  const view = spec.view;
  const openRow = view !== undefined && open !== undefined && opensPlace(open, view.place) && allowed(view.permission)
    ? (row: Row) => {
        const key = recordKeyOf(row, spec.keyFields);
        if (key !== undefined) open(view.place, key);
      }
    : undefined;
  const onRowClick = props.onRowClick ?? openRow;
  const presented = withLinkChips(
    mergeGridPresentation(screens?.grid?.table as GridPresentation<Row, ReactNode> | undefined, props.table),
    props.linkFilter,
    props.filter,
    titledColumns,
    (field) => t(`${spec.object}.${spec.wordNames?.[field] ?? field}.label`),
  );
  const table = presented === undefined || presented.rowHref !== undefined || openRow === undefined
    ? presented
    : {
        ...presented,
        rowHref: (row: Row): string | undefined => {
          const key = recordKeyOf(row, spec.keyFields);
          return key === undefined ? undefined : open!.href(view!.place, key);
        },
      };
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
        <Notice tone="success" message={actionDone(done.action, words, t, done.row)} onDismiss={() => setDone(undefined)}>
          {done.result !== undefined ? <ResultBody value={done.result} money={done.action.money} /> : undefined}
        </Notice>
      )}
      {failed && (
        <Notice
          tone="error"
          message={partState.message || "The list could not be read."}
          action={(
            <button type="button" onClick={() => { acted.current = true; list.refetch(); }}>
              {table?.labels?.tryAgain ?? screens?.page?.labels?.tryAgain ?? DEFAULT_PAGE_LABELS.tryAgain}
            </button>
          )}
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
        {...(table !== undefined ? { table } : {})}
      />
      {footer !== null && footer !== undefined && <div className="metaobjects-list-footer">{footer}</div>}
    </section>
  );
}
