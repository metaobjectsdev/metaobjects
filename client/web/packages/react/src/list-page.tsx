// A list as a page, with the record a row stands for in a drawer beside it, and the component that
// draws the page the address names.

import {
  Fragment,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type ReactElement,
  type ReactNode,
} from "react";
import {
  createWords,
  decodeRecordKey,
  encodeRecordKey,
  mergeGridPresentation,
  recordKeyOf,
  recordsChanged,
  type AddressAdapter,
  type GridLabels,
  type GridPresentation,
  type OpenFn,
  type PagePresentation,
  type RecordKey,
  type ScreensConfig,
  type WebOpen,
  opensPlace,
  withoutAddressFilter,
} from "@metaobjectsdev/runtime-web";
import { PlaceLink, screensAddress, useAddressParameter, useNarrowWindow, usePageKit, type PageKit } from "./page-kit.js";
import { DrawerTitleContext } from "./record-page.js";
import { resolveScreenWord } from "./record-runtime.js";

/** The width from which a row opens beside its list. */
const DRAWER_FROM = 700;
const DIALOG = '[role="dialog"],dialog';
/** Where an arrow key already means something. */
const TAKES_ARROWS =
  'input,textarea,select,[contenteditable]:not([contenteditable="false"]),[role="tab"],[role="listbox"],[role="combobox"],[role="menu"],[role="slider"],[role="spinbutton"],[role="grid"]';
const FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

export interface RecordDrawerProps {
  /** What the drawer is called until its record has a title. */
  readonly label: string;
  readonly onClose: () => void;
  readonly onPrevious?: (() => void) | undefined;
  readonly onNext?: (() => void) | undefined;
  /** The record's own page. */
  readonly pageHref?: string | undefined;
  readonly onOpenPage?: (() => void) | undefined;
  readonly look?: PagePresentation | undefined;
  readonly screens?: ScreensConfig<any> | undefined;
  readonly children?: ReactNode;
}

/**
 * A panel at the side, over the page. Escape closes it and gives the focus back; the up and down
 * arrows go to the previous and the next record; Tab stays inside.
 */
export function RecordDrawer(props: RecordDrawerProps): ReactElement {
  const kit = usePageKit(props.look, props.screens);
  const { labels, attrs } = kit;
  const drawer = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const latest = useRef(props);
  latest.current = props;

  useEffect(() => {
    const el = drawer.current!;
    const page = el.ownerDocument;
    const before = page.activeElement as HTMLElement | null;
    el.focus({ preventScroll: true });
    const root = page.documentElement;
    const overflow = root.style.overflow;
    root.style.overflow = "hidden";

    const onKeyDown = (e: globalThis.KeyboardEvent): void => {
      if (e.defaultPrevented || e.isComposing) return;
      const target = e.target as Element;
      const inside = el.contains(target);
      // A finished action may take the focused button away; the focus is then on the page itself.
      if (!inside && target !== page.body && target !== root) return;
      // A question asked inside the drawer answers its own keys.
      if (inside && target.closest(DIALOG) !== el) return;
      const { onClose, onPrevious, onNext } = latest.current;
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      } else if ((e.key === "ArrowUp" || e.key === "ArrowDown") && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
        const move = e.key === "ArrowUp" ? onPrevious : onNext;
        if (move === undefined || target.closest(TAKES_ARROWS) !== null) return;
        e.preventDefault();
        move();
      } else if (e.key === "Tab") {
        const stops = Array.from(el.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((s) => s.closest("[hidden]") === null);
        const first = stops[0];
        const last = stops[stops.length - 1];
        if (first === undefined || last === undefined) return e.preventDefault();
        const from = page.activeElement;
        if (e.shiftKey ? from === first || from === el || !inside : from === last || !inside) {
          e.preventDefault();
          (e.shiftKey ? last : first).focus();
        }
      }
    };
    page.addEventListener("keydown", onKeyDown);
    return () => {
      page.removeEventListener("keydown", onKeyDown);
      root.style.overflow = overflow;
      if (before !== null && before !== page.body && before.isConnected) before.focus();
    };
  }, []);

  const step = (key: string, label: string, go: (() => void) | undefined): ReactElement => (
    // Not `disabled` at the end of the list: that would drop the focus of a person who steps through.
    <button type="button" aria-disabled={go === undefined} onClick={() => go?.()} {...attrs("drawerButton", { key })}>{label}</button>
  );
  return (
    <>
      <div aria-hidden="true" onClick={props.onClose} {...attrs("scrim")} />
      <div
        ref={drawer}
        role="dialog"
        aria-modal="true"
        aria-label={props.label}
        aria-labelledby={titleId}
        tabIndex={-1}
        {...attrs("drawer")}
      >
        <div {...attrs("drawerBar")}>
          {step("previous", labels.previous, props.onPrevious)}
          {step("next", labels.next, props.onNext)}
          {props.pageHref !== undefined && (
            <PlaceLink href={props.pageHref} onOpen={props.onOpenPage} {...attrs("drawerButton", { key: "page" })}>{labels.openPage}</PlaceLink>
          )}
          <button type="button" onClick={props.onClose} {...attrs("drawerButton", { key: "close" })}>{labels.close}</button>
        </div>
        <div {...attrs("drawerBody")}>
          <DrawerTitleContext.Provider value={titleId}>{props.children}</DrawerTitleContext.Provider>
        </div>
      </div>
    </>
  );
}

/** What a list needs so that its rows open beside it; spread them on the generated list. */
export interface OpenRowHooks<Row> {
  readonly onRowClick?: (row: Row) => void;
  readonly onRowKeys: (keys: readonly RecordKey[]) => void;
  readonly table: {
    readonly isCurrent?: (row: Row) => boolean;
    readonly labels?: Partial<GridLabels> | undefined;
  };
}

export interface UseOpenRecordOptions {
  readonly keyFields?: readonly string[] | undefined;
  /** The address parameter that names the open record; `"open"` when left out. */
  readonly parameter?: string | undefined;
  /** Window width from which a row opens here; on a narrower one it goes to its page. */
  readonly drawerFrom?: number | undefined;
  /** Where the open record is kept. Without one it is kept in memory. */
  readonly address?: AddressAdapter | undefined;
}

export interface UseOpenRecordResult<Row> {
  readonly openKey: RecordKey | undefined;
  readonly list: OpenRowHooks<Row>;
  readonly close: () => void;
  readonly previous: (() => void) | undefined;
  readonly next: (() => void) | undefined;
}

/**
 * Which record is open beside a list. Opening one adds an entry to the history, so Back closes it;
 * stepping and closing do not. The rest of the address, with the list's filters, stays as it is.
 */
export function useOpenRecord<Row extends object>(options: UseOpenRecordOptions = {}): UseOpenRecordResult<Row> {
  const { keyFields, address } = options;
  const [encoded, setEncoded] = useAddressParameter(address, options.parameter ?? "open");
  const [keys, setKeys] = useState<readonly string[]>([]);
  const narrow = useNarrowWindow(options.drawerFrom ?? DRAWER_FROM);
  const onRowKeys = useCallback((now: readonly RecordKey[]) => {
    const next = now.map(encodeRecordKey);
    setKeys((before) => (before.join() === next.join() ? before : next));
  }, []);
  const keyOf = (row: Row): string | undefined => {
    const key = recordKeyOf(row, keyFields);
    return key === undefined ? undefined : encodeRecordKey(key);
  };
  const at = encoded === undefined ? -1 : keys.indexOf(encoded);
  const step = (by: number): (() => void) | undefined => {
    const to = at === -1 ? undefined : keys[at + by];
    return to === undefined ? undefined : () => setEncoded(to);
  };
  return {
    openKey: encoded === undefined || encoded === "" ? undefined : decodeRecordKey(encoded),
    close: () => setEncoded(undefined),
    previous: step(-1),
    next: step(1),
    list: {
      onRowKeys,
      table: { isCurrent: (row) => encoded !== undefined && keyOf(row) === encoded },
      ...(narrow
        ? {}
        : { onRowClick: (row: Row) => { const key = keyOf(row); if (key !== undefined) setEncoded(key, "push"); } }),
    },
  };
}

/** The hooks a page gives its list, over the ones the application gave: both are kept. */
export function joinListHooks<Row, P extends object>(
  given: P | undefined,
  hooks: Partial<OpenRowHooks<Row>>,
): P & Partial<OpenRowHooks<Row>> {
  const own = given as Partial<OpenRowHooks<Row>> | undefined;
  return {
    ...hooks,
    ...given,
    table: mergeGridPresentation(hooks.table as GridPresentation | undefined, own?.table as GridPresentation | undefined) ?? {},
    ...(own?.onRowKeys !== undefined && hooks.onRowKeys !== undefined
      ? { onRowKeys: (keys: readonly RecordKey[]) => { own.onRowKeys!(keys); hooks.onRowKeys!(keys); } }
      : {}),
  } as P & Partial<OpenRowHooks<Row>>;
}

/** What the model says about an object's list page; written by the generator. */
export interface ListPageSpec {
  readonly entity: string;
  /** The view group the list draws. */
  readonly group: string;
  readonly title?: string | undefined;
  readonly keyFields?: readonly string[] | undefined;
  readonly viewPlace?: string | undefined;
}

/** The slots of one use of a list page. */
export interface ListPageSlots {
  readonly title?: ReactNode;
  readonly description?: ReactNode;
  /** Beside the title. The list's own buttons stand over the list. */
  readonly actions?: ReactNode;
  /** Between the title and the list, for filters of the application's own. */
  readonly extras?: ReactNode;
  /** The address parameter that names the open record. */
  readonly openParameter?: string | undefined;
  /** The class names, test ids and words of this page, over the screens file's `page`. */
  readonly look?: PagePresentation | undefined;
}

export interface ListPageProps<Row> extends ListPageSlots {
  readonly spec: ListPageSpec;
  readonly screens?: ScreensConfig<any> | undefined;
  /** Draws a record in the drawer. Left out, a row goes to its own page. */
  readonly record?: ((key: RecordKey) => ReactNode) | undefined;
  /** Draws the generated list with these hooks. */
  readonly children: (hooks: Partial<OpenRowHooks<Row>>) => ReactNode;
}

function pageTitle(kit: PageKit, entity: string, group: string, title?: string): string {
  const words = kit.screens?.words;
  const key = `${entity}.${group}.title`;
  return resolveScreenWord(words as never, key, undefined, "") || title
    || (createWords({ words: words as never }) as unknown as (key: string) => string)(key);
}

/** A list's page: title, description, actions, the list, and the drawer beside it. */
export function ListPage<Row extends object>(props: ListPageProps<Row>): ReactElement {
  const { spec } = props;
  const kit = usePageKit(props.look, props.screens);
  const open = kit.screens?.open as OpenFn<string> | undefined;
  const opened = useOpenRecord<Row>({
    keyFields: spec.keyFields,
    parameter: props.openParameter,
    drawerFrom: kit.presentation.drawerFrom,
    address: screensAddress(kit.screens),
  });
  const about = { entity: spec.entity };
  const title = props.title ?? pageTitle(kit, spec.entity, spec.group, spec.title);
  const { openKey } = opened;
  const viewPlace = spec.viewPlace;
  const listLabels = props.look?.labels?.tryAgain !== undefined ? { labels: { tryAgain: props.look.labels.tryAgain } } : undefined;
  const listHooks: Partial<OpenRowHooks<Row>> = props.record === undefined
    ? { table: { ...listLabels } }
    : listLabels === undefined
      ? opened.list
      : { ...opened.list, table: { ...opened.list.table, ...listLabels } };
  return (
    <div data-entity={spec.entity} {...kit.attrs("page", about)}>
      <header {...kit.attrs("header", about)}>
        <h1 {...kit.attrs("title", about)}>{title}</h1>
        {props.actions !== undefined && props.actions !== null && <div {...kit.attrs("actions", about)}>{props.actions}</div>}
      </header>
      {props.description !== undefined && <div {...kit.attrs("description", about)}>{props.description}</div>}
      {props.extras}
      {props.children(listHooks)}
      {props.record !== undefined && openKey !== undefined && (
        <RecordDrawer
          label={spec.entity}
          onClose={opened.close}
          onPrevious={opened.previous}
          onNext={opened.next}
          look={props.look}
          screens={props.screens}
          {...(open !== undefined && viewPlace !== undefined && opensPlace(open, viewPlace)
            ? { pageHref: open.href(viewPlace, openKey), onOpenPage: () => { void open(viewPlace, openKey); } }
            : {})}
        >
          {props.record(openKey)}
        </RecordDrawer>
      )}
    </div>
  );
}

/** What the model says about an object's page to add or to edit a record; written by the generator. */
export interface FormPageSpec {
  readonly entity: string;
  readonly kind: "create" | "update";
  readonly viewPlace?: string | undefined;
  readonly listPlace?: string | undefined;
}

/** The slots of one use of a form page. */
export interface FormPageSlots {
  readonly title?: ReactNode;
  readonly description?: ReactNode;
  /** Left out, a link to the record that is edited, or to the list. */
  readonly back?: ReactNode;
  readonly look?: PagePresentation | undefined;
}

export interface FormPageProps extends FormPageSlots {
  readonly spec: FormPageSpec;
  readonly recordKey?: RecordKey | undefined;
  readonly screens?: ScreensConfig<any> | undefined;
  /** Draws the generated form. Call `saved` with the record's key once it is saved. */
  readonly children: (saved: (key: RecordKey | undefined) => void) => ReactNode;
}

/** The page of a generated form. Saving goes on to the record, in place of the form in the history. */
export function FormPage(props: FormPageProps): ReactElement {
  const { spec } = props;
  const kit = usePageKit(props.look, props.screens);
  const open = kit.screens?.open as OpenFn<string> | undefined;
  const about = { entity: spec.entity, layout: "page" } as const;
  const from = props.recordKey === undefined ? spec.listPlace : spec.viewPlace;
  const go = (place: string, options?: { replace: true }): void => { void open!(place, props.recordKey, undefined, options); };
  const saved = (key: RecordKey | undefined): void => {
    recordsChanged();
    if (open === undefined) return;
    if (spec.viewPlace !== undefined && key !== undefined && opensPlace(open, spec.viewPlace)) {
      void open(spec.viewPlace, key, undefined, { replace: true });
    } else if (spec.listPlace !== undefined && opensPlace(open, spec.listPlace)) {
      void open(spec.listPlace, undefined, undefined, { replace: true });
    }
  };
  return (
    <div data-entity={spec.entity} {...kit.attrs("page", about)}>
      {props.back !== undefined ? props.back : open !== undefined && from !== undefined && opensPlace(open, from) && (
        <PlaceLink href={open.href(from, props.recordKey)} onOpen={() => go(from)} {...kit.attrs("back", about)}>{kit.labels.back}</PlaceLink>
      )}
      <header {...kit.attrs("header", about)}>
        <h1 {...kit.attrs("title", about)}>{props.title ?? pageTitle(kit, spec.entity, spec.kind)}</h1>
      </header>
      {props.description !== undefined && <div {...kit.attrs("description", about)}>{props.description}</div>}
      <Fragment key={encodeRecordKey(props.recordKey ?? "")}>{props.children(saved)}</Fragment>
    </div>
  );
}

/** What a page drawn by `ScreenRoutes` gets. */
export interface ScreenRoutePageProps {
  readonly place: string;
  readonly recordKey?: RecordKey | undefined;
  /** Conditions of a link into a list, such as "See all" of a record's related list. */
  readonly filter?: Readonly<Record<string, unknown>> | undefined;
  /** Takes the condition on one field, or every condition, out of the address. */
  readonly onRemoveFilter?: ((field?: string) => void) | undefined;
  readonly values?: Readonly<Record<string, unknown>> | undefined;
}

export interface ScreenRoutesProps {
  /** The page of each place: the generated table, with the application's own over it. */
  readonly pages: Readonly<Record<string, ComponentType<any> | undefined>>;
  /** Drawn when the address names no page. */
  readonly otherwise?: ReactNode;
  readonly screens?: ScreensConfig<any> | undefined;
}

const LIST_PARAMETERS = new Set(["sort", "limit", "offset", "withCount", "search"]);

/** Draws the page the address names, and follows it. Needs `open: webOpen(...)` in the screens file. */
export function ScreenRoutes(props: ScreenRoutesProps): ReactElement {
  const { screens } = usePageKit(undefined, props.screens);
  const open = screens?.open as WebOpen | undefined;
  const address = open?.address;
  const [now, setNow] = useState(() => address?.current());
  useEffect(() => {
    if (address === undefined) return undefined;
    // The address may have moved between the first drawing and this.
    setNow(address.current());
    return address.subscribe?.(() => setNow(address.current()));
  }, [address]);
  const removeFilter = useCallback((field?: string): void => {
    if (address === undefined) return;
    address.replace(withoutAddressFilter(address.current(), field));
    setNow(address.current());
  }, [address]);
  // `now` only asks for a new drawing; the open function itself knows where it is.
  const at = useMemo(() => open?.current?.() ?? null, [open, now]);
  const Page = at === null ? undefined : props.pages[at.place];
  if (at === null || Page === undefined) return <>{props.otherwise}</>;
  const conditions = Object.entries(at.filter ?? {}).filter(([name]) => !LIST_PARAMETERS.has(name));
  return (
    <Page
      key={at.place}
      place={at.place}
      recordKey={at.key}
      filter={conditions.length > 0 ? Object.fromEntries(conditions) : undefined}
      onRemoveFilter={removeFilter}
      values={at.values}
    />
  );
}
