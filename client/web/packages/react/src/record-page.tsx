// One record as a page or in a drawer beside its list: title, key facts, actions, sections, and its
// related lists as tabs.
//
// It draws the generated `<Entity>Record`: labels, values, links and actions are the model's. This
// part only lays them out, by standing in for the application's `Record` part while it does.

import {
  Children,
  createContext,
  isValidElement,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
} from "react";
import {
  type AnyWordsTable,
  type JsonNames,
  type PagePresentation,
  type RecordKey,
  type RecordPageLayout,
  type ScreensConfig,
  type UiRecordField,
  type UiRecordProps,
  type UiRecordSection,
  encodeRecordKey,
  opensPlace,
  recordKeyOf,
} from "@metaobjectsdev/runtime-web";
import { PlaceLink, screensAddress, useAddressParameter, usePageKit, type PageKit } from "./page-kit.js";
import {
  RecordStateNotice,
  RelatedListTotalContext,
  resolveScreenWord,
  useRecordData,
} from "./record-runtime.js";
import { ScreensProvider } from "./screens-context.js";
import { defaultComponents, type UiComponentMap } from "./ui-components.js";

/** What a related list is told by the tab it stands in. */
export interface RecordTabContext {
  /** Tell the tab how many rows there are, for its count. */
  readonly onTotal: (total: number | undefined) => void;
  readonly layout: RecordPageLayout;
  /** What the page was given for this tab's list in `lists`. */
  readonly list?: object | undefined;
}

/** One tab under a record. */
export interface RecordTab<Row = any> {
  readonly title?: string | undefined;
  /** How many there are, when the record knows; else the list says it once it is read. */
  readonly count?: ((record: Row) => number | null | undefined) | undefined;
  /** Left out, the tab shows what the generated record draws under its key. */
  readonly content?: ((record: Row, tab: RecordTabContext) => ReactNode) | undefined;
}

/** A related list of the model, as the generator writes it. */
export interface RecordTabSpec<Row = any> extends RecordTab<Row> {
  readonly key: string;
  readonly title: string;
  /** The word keys that may replace the title, the first one found first. */
  readonly words?: readonly string[] | undefined;
}

/** A key fact: the text of a field entry, or one of the application's own. */
export type RecordFact<Row = any> = string | {
  readonly key: string;
  readonly label: string;
  readonly value: (record: Row) => ReactNode;
};

/** What the model says about an object's record page; written by the generator. */
export interface RecordPageSpec<Row = any> {
  readonly entity: string;
  readonly path: string;
  /** The record's names table, when a field of it has a JSON name of its own. */
  readonly jsonNames?: JsonNames | undefined;
  /** The field whose value is the record's title. */
  readonly titleField?: string | undefined;
  readonly listPlace?: string | undefined;
  readonly related?: readonly RecordTabSpec<Row>[] | undefined;
}

type Slot<Row> = ReactNode | ((record: Row) => ReactNode);

/** The slots of one use of a record page. */
export interface RecordPageSlots<Row = any> {
  readonly layout?: RecordPageLayout | undefined;
  readonly title?: Slot<Row>;
  /** Under the title. */
  readonly description?: Slot<Row>;
  /** Entries of the record's `view` group that stand first, in this order. */
  readonly facts?: readonly RecordFact<Row>[] | undefined;
  /** Replaces the actions; `defaults` are the ones the model declares. */
  readonly actions?: ((record: Row, defaults: readonly ReactNode[]) => ReactNode) | undefined;
  /** The names of the actions beside the title; the others go under "More actions". */
  readonly leadActions?: readonly string[] | undefined;
  /** Field entries and sections this page leaves out. */
  readonly omit?: readonly string[] | undefined;
  /** Between the record's fields and its tabs. */
  readonly extras?: Slot<Row>;
  /** Changes a tab by its key, adds one under a new key, or takes one away with `false`. */
  readonly tabs?: Readonly<Record<string, RecordTab<Row> | false>> | undefined;
  /** What each related list gets on top of what the model says: its page size, columns, row actions. */
  readonly lists?: Readonly<Record<string, object | undefined>> | undefined;
  /** `"stacked"` draws the related lists under each other; that is how a drawer shows them. */
  readonly related?: "tabs" | "stacked" | "none" | undefined;
  /** The address parameter that names the open tab; `false` keeps it out of the address. */
  readonly tabParameter?: string | false | undefined;
  /** The way back to the list. Left out, a page has it when the list has an address. */
  readonly back?: ReactNode;
  /** The class names, test ids and words of this page, over the screens file's `page`. */
  readonly look?: PagePresentation | undefined;
}

export interface RecordPageProps<Row = any> extends RecordPageSlots<Row> {
  readonly spec: RecordPageSpec<Row>;
  readonly recordKey?: RecordKey | undefined;
  /** A record already read; then nothing is requested. */
  readonly record?: Row | undefined;
  readonly screens?: ScreensConfig<any> | undefined;
  /** The application's component map; the screens file's `parts` win over it. */
  readonly components?: Partial<UiComponentMap> | undefined;
  /** Draws the generated record. */
  readonly children: (record: Row) => ReactNode;
}

type RecordPart = ComponentType<UiRecordProps<ReactNode>>;

interface PageContextValue {
  readonly kit: PageKit;
  readonly props: RecordPageProps;
  readonly record: object;
  readonly titleId: string;
}

/** The page that is drawing its own record; `null` inside its content, where a record is plain. */
const PageContext = createContext<PageContextValue | null>(null);
/** The application's own `Record` part, for the records inside a page. */
const PlainRecordContext = createContext<RecordPart>(defaultComponents.Record);
/** The id a drawer takes its name from. */
export const DrawerTitleContext = createContext<string | undefined>(undefined);

function slot<Row>(value: Slot<Row>, record: Row): ReactNode {
  return typeof value === "function" ? value(record) : value;
}

/** Stands in for the `Record` part. */
function PageRecord(drawn: UiRecordProps<ReactNode>): ReactElement {
  const page = useContext(PageContext);
  const Plain = useContext(PlainRecordContext);
  if (page === null || page.props.spec.entity !== drawn.entity) return <Plain {...drawn} />;
  return <PageLayout page={page} drawn={drawn} />;
}

function Fields({ kit, fields, facts }: {
  kit: PageKit;
  fields: readonly UiRecordField<ReactNode>[];
  facts?: boolean;
}): ReactElement | null {
  if (fields.length === 0) return null;
  const [list, item, label, value] = facts === true
    ? (["facts", "fact", "factLabel", "factValue"] as const)
    : (["fields", "field", "fieldLabel", "fieldValue"] as const);
  return (
    <dl {...kit.attrs(list)}>
      {fields.map((f) => (
        <div key={f.key} data-field={f.key} {...kit.attrs(item, { key: f.key })}>
          <dt {...kit.attrs(label, { key: f.key })}>{f.label}</dt>
          <dd {...kit.attrs(value, { key: f.key })}>{f.value}</dd>
        </div>
      ))}
    </dl>
  );
}

function PageLayout({ page, drawn }: { page: PageContextValue; drawn: UiRecordProps<ReactNode> }): ReactElement {
  const { kit, props, record, titleId } = page;
  const { spec } = props;
  const layout = props.layout ?? "page";
  const words = kit.screens?.words as AnyWordsTable | undefined;
  const about = { entity: spec.entity, layout };

  const omitted = new Set(props.omit);
  const related = (spec.related ?? []).filter((r) => props.tabs?.[r.key] !== false && !omitted.has(r.key));
  const relatedKeys = new Set((spec.related ?? []).map((r) => r.key));
  const known = [...(drawn.fields ?? []), ...(drawn.sections ?? []).flatMap((s) => s.fields ?? [])];
  const facts = (props.facts ?? []).flatMap((fact): UiRecordField<ReactNode>[] => {
    if (typeof fact !== "string") return [{ key: fact.key, label: fact.label, value: fact.value(record) }];
    const field = known.find((f) => f.key === fact);
    return field === undefined ? [] : [field];
  });
  const taken = new Set([...omitted, ...facts.map((f) => f.key)]);
  const left = (fields: readonly UiRecordField<ReactNode>[] | undefined) => (fields ?? []).filter((f) => !taken.has(f.key));
  const sections = (drawn.sections ?? []).filter((s) => !relatedKeys.has(s.key) && !omitted.has(s.key));

  const field = spec.titleField === undefined ? undefined : (record as Record<string, unknown>)[spec.titleField];
  const title = props.title !== undefined
    ? slot(props.title, record)
    : resolveScreenWord(words, `${spec.entity}.view.title`, record, "")
      || (field === null || field === undefined || field === "" ? drawn.title ?? spec.entity : String(field));
  const Heading = layout === "page" ? "h1" : "h2";

  const tabs: ShownTab[] = [
    ...related.map((r): ShownTab => {
      const own = props.tabs?.[r.key] === false ? undefined : (props.tabs?.[r.key] as RecordTab | undefined);
      const section = drawn.sections?.find((s) => s.key === r.key);
      const word = r.words?.map((key) => resolveScreenWord(words, key, undefined, "")).find((w) => w !== "");
      return {
        key: r.key,
        title: own?.title ?? word ?? r.title,
        count: (own?.count ?? r.count)?.(record) ?? undefined,
        content: own?.content ?? r.content ?? (() => section?.content),
      };
    }),
    ...Object.entries(props.tabs ?? {}).flatMap(([key, tab]): ShownTab[] =>
      tab === false || relatedKeys.has(key)
        ? []
        : [{ key, title: tab.title ?? key, count: tab.count?.(record) ?? undefined, content: tab.content ?? (() => null) }]),
  ];
  const shownAs = props.related ?? (layout === "drawer" ? "stacked" : "tabs");

  return (
    <article data-entity={spec.entity} {...kit.attrs("page", about)}>
      <header {...kit.attrs("header", about)}>
        <Heading {...kit.attrs("title", about)} id={titleId}>{title}</Heading>
        <Actions kit={kit} props={props} record={record} declared={drawn.actions} />
      </header>
      <PageContext.Provider value={null}>
        {props.description !== undefined && <div {...kit.attrs("description", about)}>{slot(props.description, record)}</div>}
        <Fields kit={kit} fields={facts} facts />
        <Fields kit={kit} fields={left(drawn.fields)} />
        {sections.map((s) => <Section key={s.key} kit={kit} section={s} fields={left(s.fields)} />)}
        {drawn.children}
        {slot(props.extras, record)}
        {tabs.length > 0 && shownAs !== "none" && (
          <Related kit={kit} tabs={tabs} lists={props.lists} record={record} layout={layout} stacked={shownAs === "stacked"}
            parameter={layout === "drawer" || props.tabParameter === false ? undefined : props.tabParameter ?? "tab"} />
        )}
      </PageContext.Provider>
    </article>
  );
}

function Section({ kit, section, fields }: {
  kit: PageKit;
  section: UiRecordSection<ReactNode>;
  fields: readonly UiRecordField<ReactNode>[];
}): ReactElement | null {
  // Every field of it became a key fact: a title over nothing says nothing.
  if (fields.length === 0 && (section.content === undefined || section.content === null)) return null;
  return (
    <section data-section={section.key} {...kit.attrs("section", { key: section.key })}>
      {section.title !== undefined && <h3 {...kit.attrs("sectionTitle", { key: section.key })}>{section.title}</h3>}
      <Fields kit={kit} fields={fields} />
      {section.content}
    </section>
  );
}

function Actions({ kit, props, record, declared }: {
  kit: PageKit;
  props: RecordPageProps;
  record: object;
  declared: ReactNode;
}): ReactElement | null {
  const defaults = Children.toArray(declared);
  const all = props.actions === undefined ? defaults : Children.toArray(props.actions(record, defaults));
  if (all.length === 0) return null;
  const nameOf = (node: ReactNode): unknown =>
    isValidElement(node) ? (node.props as { readonly name?: unknown }).name : undefined;
  const lead = props.leadActions;
  const first = lead !== undefined
    ? lead.flatMap((name) => all.filter((a) => nameOf(a) === name))
    : all.slice(0, kit.presentation.actionsShown ?? 1);
  const rest = all.filter((a) => !first.includes(a));
  return (
    <div {...kit.attrs("actions")}>
      {first}
      {rest.length > 0 && <MoreActions kit={kit}>{rest}</MoreActions>}
    </div>
  );
}

/** A button that shows the other actions. They may ask a question, so this is no ARIA menu. */
function MoreActions({ kit, children }: { kit: PageKit; children: ReactNode }): ReactElement {
  const [shown, setShown] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const id = useId();
  useEffect(() => {
    const page = box.current?.ownerDocument;
    if (!shown || page === undefined) return undefined;
    const outside = (e: Event): void => {
      // What an action opens outside this box (a dialog of the application's) is still part of it.
      const target = e.target as Element;
      if (!box.current!.contains(target) && target.closest?.('[role="dialog"],dialog') === box.current!.closest('[role="dialog"],dialog')) {
        setShown(false);
      }
    };
    page.addEventListener("pointerdown", outside);
    return () => page.removeEventListener("pointerdown", outside);
  }, [shown]);
  const onKeyDown = (e: KeyboardEvent): void => {
    if (!shown || e.key !== "Escape") return;
    const dialog = (e.target as Element).closest('[role="dialog"],dialog');
    if (dialog !== null && box.current!.contains(dialog)) return;
    e.stopPropagation();
    e.preventDefault();
    setShown(false);
    button.current?.focus();
  };
  return (
    <div ref={box} onKeyDown={onKeyDown} {...kit.attrs("more")}>
      <button
        ref={button}
        type="button"
        aria-expanded={shown}
        aria-controls={id}
        onClick={() => setShown(!shown)}
        {...kit.attrs("moreButton")}
      >
        {kit.labels.more}
      </button>
      {shown && <div role="group" aria-label={kit.labels.more} {...kit.attrs("moreMenu")} id={id}>{children}</div>}
    </div>
  );
}

interface ShownTab {
  readonly key: string;
  readonly title: string;
  readonly count: number | undefined;
  readonly content: (record: any, tab: RecordTabContext) => ReactNode;
}

function Related({ kit, tabs, lists, record, layout, stacked, parameter }: {
  kit: PageKit;
  tabs: readonly ShownTab[];
  lists: RecordPageSlots["lists"];
  record: object;
  layout: RecordPageLayout;
  stacked: boolean;
  parameter: string | undefined;
}): ReactElement {
  const id = useId();
  const row = useRef<HTMLDivElement>(null);
  const [asked, setAsked] = useAddressParameter(
    parameter === undefined ? undefined : screensAddress(kit.screens),
    parameter ?? "tab",
  );
  const [totals, setTotals] = useState<Readonly<Record<string, number | undefined>>>({});
  const current = tabs.find((t) => t.key === asked) ?? tabs[0]!;
  // A tab once shown stays as it is: its list keeps its page, and going back to it reads nothing.
  const [visited, setVisited] = useState<ReadonlySet<string>>(new Set());
  if (!stacked && !visited.has(current.key)) setVisited(new Set([...visited, current.key]));

  const countOf = (tab: ShownTab): number | undefined => totals[tab.key] ?? tab.count;
  const content = (tab: ShownTab): ReactNode => {
    const onTotal = (total: number | undefined): void =>
      setTotals((before) => (before[tab.key] === total ? before : { ...before, [tab.key]: total }));
    return (
      <RelatedListTotalContext.Provider value={onTotal}>{tab.content(record, { onTotal, layout, list: lists?.[tab.key] })}</RelatedListTotalContext.Provider>
    );
  };
  const heading = (tab: ShownTab, isCurrent?: boolean): ReactNode => {
    const count = countOf(tab);
    return (
      <>
        {tab.title}
        {count !== undefined && <>{" "}<span {...kit.attrs("tabCount", { key: tab.key, current: isCurrent })}>{count}</span></>}
      </>
    );
  };

  if (stacked) {
    return (
      <div {...kit.attrs("related", { layout })}>
        {tabs.map((tab) => (
          <section key={tab.key} data-section={tab.key} aria-label={tab.title} {...kit.attrs("section", { key: tab.key })}>
            <h3 {...kit.attrs("sectionTitle", { key: tab.key })}>{heading(tab)}</h3>
            {content(tab)}
          </section>
        ))}
      </div>
    );
  }

  const onKeyDown = (e: KeyboardEvent): void => {
    const at = tabs.indexOf(current);
    const rtl = row.current!.ownerDocument.defaultView?.getComputedStyle(row.current!).direction === "rtl";
    const to = e.key === "Home" ? 0
      : e.key === "End" ? tabs.length - 1
      : e.key === (rtl ? "ArrowLeft" : "ArrowRight") ? (at + 1) % tabs.length
      : e.key === (rtl ? "ArrowRight" : "ArrowLeft") ? (at - 1 + tabs.length) % tabs.length
      : undefined;
    if (to === undefined) return;
    e.preventDefault();
    setAsked(tabs[to]!.key);
    row.current!.querySelectorAll<HTMLElement>('[role="tab"]')[to]?.focus();
  };
  return (
    <div {...kit.attrs("related", { layout })}>
      <div ref={row} role="tablist" aria-label={kit.labels.related} onKeyDown={onKeyDown} {...kit.attrs("tabList")}>
        {tabs.map((tab) => (
          <button
            key={tab.key}
            type="button"
            role="tab"
            aria-selected={tab === current}
            aria-controls={`${id}-panel-${tab.key}`}
            tabIndex={tab === current ? 0 : -1}
            onClick={() => setAsked(tab.key)}
            {...kit.attrs("tab", { key: tab.key, current: tab === current })}
            id={`${id}-tab-${tab.key}`}
          >
            {heading(tab, tab === current)}
          </button>
        ))}
      </div>
      {tabs.map((tab) => (
        <div
          key={tab.key}
          role="tabpanel"
          aria-labelledby={`${id}-tab-${tab.key}`}
          tabIndex={0}
          hidden={tab !== current}
          {...kit.attrs("tabPanel", { key: tab.key, current: tab === current })}
          id={`${id}-panel-${tab.key}`}
        >
          {(tab === current || visited.has(tab.key)) && content(tab)}
        </div>
      ))}
    </div>
  );
}

function BackLink({ kit, spec }: { kit: PageKit; spec: RecordPageSpec }): ReactElement | null {
  const open = kit.screens?.open;
  if (open === undefined || spec.listPlace === undefined || !opensPlace(open, spec.listPlace)) return null;
  const place = spec.listPlace;
  return (
    <PlaceLink href={open.href(place)} onOpen={() => { void open(place); }} {...kit.attrs("back", { entity: spec.entity })}>
      {kit.labels.back}
    </PlaceLink>
  );
}

/** A record's page, or its content in a drawer. Reads the record, and says so when it cannot. */
export function RecordPage<Row extends object>(props: RecordPageProps<Row>): ReactElement {
  const { spec } = props;
  const kit = usePageKit(props.look, props.screens);
  const base = kit.screens;
  const loaded = useRecordData<Row>(spec.path, props.recordKey, {
    initialRecord: props.record, screens: props.screens, jsonNames: spec.jsonNames,
  });
  const ownId = useId();
  const titleId = useContext(DrawerTitleContext) ?? ownId;
  const given = (base?.parts ?? props.components) as Partial<UiComponentMap> | undefined;
  const plain = (given?.Record ?? defaultComponents.Record) as RecordPart;
  // Inside another page this one's `given` already holds the stand-in.
  const outerPlain = useContext(PlainRecordContext);
  const laid = useMemo(
    () => ({ ...base, parts: { ...given, Record: PageRecord } }) as unknown as ScreensConfig<any>,
    [base, given],
  );

  const { state, record } = loaded;
  const back = props.back !== undefined ? props.back : props.layout === "drawer" ? null : <BackLink kit={kit} spec={spec} />;
  if (state.status !== "ready" || record === undefined) {
    return (
      <>
        {back}
        <RecordStateNotice
          state={state.status === "ready" ? { status: "gone" } : state}
          entity={spec.entity}
          parts={given}
          words={base?.words as AnyWordsTable | undefined}
        />
        {state.status === "failed" && (
          <button type="button" onClick={loaded.refetch} {...kit.attrs("retry")}>{kit.labels.tryAgain}</button>
        )}
      </>
    );
  }
  return (
    <>
      {back}
      <PlainRecordContext.Provider
        key={encodeRecordKey(recordKeyOf(record, ["id"]) ?? props.recordKey ?? "")}
        value={plain === PageRecord ? outerPlain : plain}
      >
        <PageContext.Provider value={{ kit, props: props as RecordPageProps, record, titleId }}>
          <ScreensProvider screens={laid}>{props.children(record)}</ScreensProvider>
        </PageContext.Provider>
      </PlainRecordContext.Provider>
    </>
  );
}
