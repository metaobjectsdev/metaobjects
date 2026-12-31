// UI component catalog, version 0 — the closed list of components a generated screen or
// form may ask an application's COMPONENT MAP for, and the props each one receives.
//
// The catalog is a CONTRACT, not a look. It is framework-neutral (it lives beside
// `GridConfig`, and imports nothing else) and every prop type is generic in what a framework
// decides for itself:
//
//   N — what a child or slot is (a React `ReactNode`, a Vue VNode, ...);
//   E — the event a bound control's handlers receive;
//   R — the ref a bound control must attach to its native element;
//   C — the column definition a data grid takes (`DataGrid` only).
//
// A framework integration instantiates the catalog once (`@metaobjectsdev/react`'s
// `UiComponentMap`); an application then supplies one component per name — its own design
// system, a kit, or the plain defaults — in a single module, and points the generators at
// it with their `componentMap` option. No generator is edited to change the look.
//
// v0 is derived from what the TypeScript form and grid generators ALREADY emit, nothing
// more: the form's wrapper, field shell, the five controls it dispatches a field to, the
// nested value-object fieldset and repeatable group, its submit button, and the grid the
// generated grid hook feeds. `Page` and `Panel` are what `screensRoutes()` composes those
// into for full-page and panel presentations. Controls that need new metadata (a reference picker, a detail
// list, a confirm dialog) wait for the UI vocabulary; adding a name is a catalog version.

import type { GridConfig } from "./fetcher.js";
import type { DrawRenderer, ScreenDraw, ScreensConfig } from "./screens/define-screens.js";

/** The catalog version this module describes. A name added or a prop changed is a new version. */
export const UI_CATALOG_VERSION = "1" as const;

/** Component names present since catalog v0 (required on every component map). */
export const UI_CATALOG_V0_COMPONENTS = [
  "Form",
  "FormActions",
  "Field",
  "FormSection",
  "FieldArray",
  "TextInput",
  "TextArea",
  "Select",
  "Checkbox",
  "RadioGroup",
  "Button",
  "DataGrid",
  "Page",
  "Panel",
] as const;

/** Screen parts added in catalog v1 (frame, record, related list, action, choice picker, notice). */
export const UI_CATALOG_V1_COMPONENTS = [
  "Frame",
  "Record",
  "RelatedList",
  "Action",
  "ChoicePicker",
  "Notice",
] as const;

/** Every component name in the UI catalog, in a stable order. */
export const UI_CATALOG_COMPONENTS = [
  ...UI_CATALOG_V0_COMPONENTS,
  ...UI_CATALOG_V1_COMPONENTS,
] as const;

/** A component name from catalog v0. */
export type UiCatalogV0Name = (typeof UI_CATALOG_V0_COMPONENTS)[number];

/** A component name added in catalog v1. */
export type UiCatalogV1Name = (typeof UI_CATALOG_V1_COMPONENTS)[number];

/** Any component name in the UI catalog. */
export type UiCatalogName = (typeof UI_CATALOG_COMPONENTS)[number];

// ---------------------------------------------------------------------------
// Form structure
// ---------------------------------------------------------------------------

/** The form element. `entity` is the entity name (`data-entity` in the default markup). */
export interface UiFormProps<N = unknown, E = unknown> {
  entity: string;
  className?: string | undefined;
  onSubmit(event: E): unknown;
  /** Leave the browser's own messages off: the form shows its own. */
  noValidate?: boolean | undefined;
  /** The id a test finds the form by, when the app set `testId`. */
  testId?: string | undefined;
  children?: N;
}

/** The row of buttons at the foot of a form. */
export interface UiFormActionsProps<N = unknown> {
  children?: N;
}

/**
 * The shell of one field: its label, its control (`children`) and its validation message.
 * `error` is present exactly when the field failed validation; its text may be empty.
 */
export interface UiFieldProps<N = unknown> {
  /** The form path of the field (`email`, `address.city`). */
  name: string;
  label: string;
  /** The id the label points at, when the control carries one. */
  htmlFor?: string | undefined;
  /** Optional helper text from `words` (`<Object>.<field>.hint`). */
  hint?: string | undefined;
  /** Whether the field is currently required (including via `requiredWhen` / `presentIff`). */
  required?: boolean | undefined;
  /** The word to show beside the label of a field that may be left empty ("optional"), when the app asked for one. */
  optional?: string | undefined;
  error?: string | undefined;
  /** The id of the element holding `error`: the control's `aria-describedby` points at it. */
  errorId?: string | undefined;
  /** The id a test finds the field's control by. The control already carries it; a look may use it for the shell. */
  testId?: string | undefined;
  children?: N;
}

/** A group of fields with a caption: a nested value object, or one item of a repeatable group. */
export interface UiFormSectionProps<N = unknown> {
  legend: string;
  /** Present on an item of a repeatable group: removes the item. */
  onRemove?(): unknown;
  removeLabel?: string | undefined;
  children?: N;
}

/** A repeatable group (an array of value objects): its items are `children`. */
export interface UiFieldArrayProps<N = unknown> {
  label: string;
  addLabel: string;
  onAdd(): unknown;
  children?: N;
}

// ---------------------------------------------------------------------------
// Bound controls
// ---------------------------------------------------------------------------

/**
 * What every bound control receives from the form library: its form path, the change and
 * blur handlers, and the ref the library reads the native element through. A control
 * passes all of them to its native element; dropping `ref` loses the initial value.
 */
export interface UiControlBinding<E = unknown, R = unknown> {
  name: string;
  onChange(event: E): unknown;
  onBlur(event: E): unknown;
  ref?: R;
  disabled?: boolean | undefined;
  id?: string | undefined;
  "data-testid"?: string | undefined;
  "aria-label"?: string | undefined;
  "aria-invalid"?: boolean | undefined;
  "aria-describedby"?: string | undefined;
}

/** One choice of a select or radio group. `value` is the stored member symbol. */
export interface UiOption {
  value: string;
  label: string;
}

/** The HTML `inputmode` values: the keyboard a touch device shows. */
export type UiInputMode = "none" | "text" | "decimal" | "numeric" | "tel" | "search" | "email" | "url";

/** A single-line input. `type` is an HTML input type (`text`, `number`, `date`, `time`, `datetime-local`, ...). */
export interface UiTextInputProps<E = unknown, R = unknown> extends UiControlBinding<E, R> {
  type?: string | undefined;
  step?: string | undefined;
  inputMode?: UiInputMode | undefined;
  placeholder?: string | undefined;
}

/** A multi-line input. */
export interface UiTextAreaProps<E = unknown, R = unknown> extends UiControlBinding<E, R> {
  rows?: number | undefined;
}

/** A dropdown. `placeholder` is the blank first choice an optional field offers. */
export interface UiSelectProps<E = unknown, R = unknown> extends UiControlBinding<E, R> {
  options: readonly UiOption[];
  placeholder?: string | undefined;
}

/** A boolean checkbox. */
export type UiCheckboxProps<E = unknown, R = unknown> = UiControlBinding<E, R>;

/** A set of radio buttons over the same choices a select offers. */
export interface UiRadioGroupProps<E = unknown, R = unknown> extends UiControlBinding<E, R> {
  options: readonly UiOption[];
}

/** A button. A form's submit is `type: "submit"`, `variant: "primary"`. */
export interface UiButtonProps<N = unknown> {
  type?: "button" | "submit" | undefined;
  variant?: "primary" | "secondary" | undefined;
  disabled?: boolean | undefined;
  onClick?(): unknown;
  /** The id a test finds the button by. */
  testId?: string | undefined;
  children?: N;
}

// ---------------------------------------------------------------------------
// Data grid
// ---------------------------------------------------------------------------

/** One sorted column. */
export interface UiGridSort {
  id: string;
  desc: boolean;
}

/** One column filter. */
export interface UiGridColumnFilter {
  id: string;
  value: unknown;
}

/** The page being shown. */
export interface UiGridPagination {
  pageIndex: number;
  pageSize: number;
}

/** The grid's controlled state, owned by the generated grid hook. */
export interface UiGridState {
  sorting: UiGridSort[];
  pagination: UiGridPagination;
  columnFilters: UiGridColumnFilter[];
}

/** A state setter that takes a value or an updater, as a React `useState` setter does. */
export type UiGridChange<T> = (update: T | ((previous: T) => T)) => void;

/** Per-column cell renderer (bivariant in `Row`, matching `onRowClick` and `actions`). */
export type UiCellRenderer<Row = object, N = unknown> = {
  bivarianceHack(row: Row, value: unknown): N;
}["bivarianceHack"];

/** The control a column filter is drawn with, chosen by the generator from the field's type. */
export type UiColumnFilterKind =
  | "text"
  | "number"
  | "currency"
  | "date"
  | "datetime"
  | "instant"
  | "time"
  | "boolean"
  | "choice";

/** What a filterable column carries in its `meta.filter`: the wire field and what the server accepts for it. */
export interface UiColumnFilterSpec {
  readonly field: string;
  readonly kind: UiColumnFilterKind;
  /** The list request's operators for this field (`eq`, `like`, `gte`, …). */
  readonly ops: readonly string[];
  readonly options?: readonly UiOption[] | undefined;
  readonly currency?: string | undefined;
  readonly locale?: string | undefined;
}

/** Paging as a grid draws it, the same shape for all three ways of paging. */
export interface UiGridPaging {
  readonly mode: "count" | "more" | "cursor";
  /** 1-based page number; not known when paging by cursor. */
  readonly page?: number | undefined;
  /** Known only when the server counts. */
  readonly pageCount?: number | undefined;
  readonly total?: number | undefined;
  readonly pageSize: number;
  readonly pageSizes: readonly number[];
  readonly hasPrevious: boolean;
  readonly hasNext: boolean;
  first(): void;
  previous(): void;
  next(): void;
  /** Present only when the page count is known. */
  readonly last?: (() => void) | undefined;
  /** Present only when the page count is known. */
  readonly goTo?: ((page: number) => void) | undefined;
  setPageSize(size: number): void;
}

/** Row selection, kept over pages and cleared when the filters or the search change. */
export interface UiGridSelection<Row = object> {
  readonly count: number;
  isSelected: { bivarianceHack(row: Row): boolean }["bivarianceHack"];
  setSelected: { bivarianceHack(rows: readonly Row[], selected: boolean): void }["bivarianceHack"];
  clear(): void;
}

/**
 * Everything a whole list adds to a grid: column filters, paging, selection and the column
 * choice. Optional as one piece, so a `DataGrid` that ignores it draws the plain grid.
 */
export interface UiGridControls<Row = object> {
  /** Active column filters by field, in the list request's own form. */
  readonly filters: Readonly<Record<string, unknown>>;
  /** Set one field's filter; `undefined` removes it. */
  setFilter(field: string, value: unknown): void;
  clearFilters(): void;
  readonly hiddenColumns: readonly string[];
  /** Column entry texts in the person's order; empty means the declared order. */
  readonly columnOrder: readonly string[];
  setHiddenColumns(columns: readonly string[]): void;
  setColumnOrder(columns: readonly string[]): void;
  readonly paging: UiGridPaging;
  /** Present when a bulk action (or the application) needs a selection. */
  readonly selection?: UiGridSelection<Row> | undefined;
}

/**
 * A server-driven data grid: exactly the generated grid hook's result, plus the generated
 * column definitions and grid config. `C` is the framework's column-definition type (the
 * TanStack Table `ColumnDef` the grid generator emits).
 */
export interface UiDataGridProps<Row = object, C = unknown, N = unknown> {
  columns: readonly C[];
  grid: GridConfig;
  /** The single server page of rows. */
  data: Row[];
  /** Total rows matching the filter. */
  rowCount: number;
  state: UiGridState;
  onSortingChange: UiGridChange<UiGridSort[]>;
  onPaginationChange: UiGridChange<UiGridPagination>;
  onColumnFiltersChange: UiGridChange<UiGridColumnFilter[]>;
  search?: string | undefined;
  onSearchChange?(value: string): unknown;
  isLoading?: boolean | undefined;
  error?: Error | null | undefined;
  /** Rendered when not loading and `data` is empty. */
  emptyState?: N | undefined;
  onRowClick?(row: Row): unknown;
  /** Per-row action controls appended as a trailing column. */
  actions?(row: Row): N;
  /** Per-column cell overrides keyed by the column's entry text (`"id"`, `"id.link"`, …). */
  cells?: Partial<Record<string, UiCellRenderer<Row, N>>> | undefined;
  /** App-wide value drawings (`defineScreens({ draw })`), overriding default cell renderers. */
  draw?: ScreenDraw<string, DrawRenderer<any, N>> | undefined;
  /** The screens file a grid reads `fetcher`, `baseUrl` and `open` from when none is mounted around it. */
  screens?: ScreensConfig<any> | undefined;
  /** Column filters, paging, selection and column choice of a whole list. */
  controls?: UiGridControls<Row> | undefined;
}

// ---------------------------------------------------------------------------
// Screen composition
// ---------------------------------------------------------------------------

/** A titled screen with an optional row of actions. */
export interface UiPageProps<N = unknown> {
  title: string;
  actions?: N;
  children?: N;
}

/** A titled panel the screen opens over or beside the grid (a drawer, a dialog, a side card). */
export interface UiPanelProps<N = unknown> {
  title: string;
  onClose(): unknown;
  /** A failure to show above the content (a save the server refused). */
  error?: string | undefined;
  children?: N;
}

// ---------------------------------------------------------------------------
// Screen parts (catalog v1: frame, record, related list, action, choice picker, notice)
// ---------------------------------------------------------------------------

/** One entry in the application menu, derived from the frame's `opens` (§6.2). */
export interface UiMenuItem<P extends string = string> {
  readonly place: P;
  readonly label: string;
  readonly href?: string | undefined;
  readonly active?: boolean | undefined;
  /** Child entries when this item is a menu section (a place that only opens others). */
  readonly children?: readonly UiMenuItem<P>[] | undefined;
}

/** One breadcrumb step above the current screen. */
export interface UiBreadcrumbItem<P extends string = string> {
  readonly place: P;
  readonly label: string;
  readonly href?: string | undefined;
  readonly onSelect?: (() => unknown) | undefined;
}

/** Application shell: receives the menu as typed data, plus optional breadcrumbs, back and notices. */
export interface UiFrameProps<N = unknown, P extends string = string> {
  title?: string | undefined;
  menu: readonly UiMenuItem<P>[];
  currentPlace?: P | undefined;
  onNavigate?: ((place: P) => unknown) | undefined;
  breadcrumbs?: readonly UiBreadcrumbItem<P>[] | undefined;
  onBack?: (() => unknown) | undefined;
  notices?: N;
  headerActions?: N;
  children?: N;
}

/** One read-only field entry inside a record view or section. */
export interface UiRecordField<N = unknown> {
  readonly key: string;
  readonly label: string;
  readonly value: N;
}

/** One titled section of fields or custom content inside a record view. */
export interface UiRecordSection<N = unknown> {
  readonly key: string;
  readonly title?: string | undefined;
  readonly fields?: readonly UiRecordField<N>[] | undefined;
  readonly content?: N;
}

/** A single-record view screen (`view` group): title, fields, sections, actions. */
export interface UiRecordProps<N = unknown> {
  entity: string;
  title?: string | undefined;
  fields?: readonly UiRecordField<N>[] | undefined;
  sections?: readonly UiRecordSection<N>[] | undefined;
  actions?: N;
  children?: N;
}

/** A related list under a record: target rows, optional count, "See all" link, and "New" button. */
export interface UiRelatedListProps<N = unknown> {
  title: string;
  count?: number | undefined;
  /** Optional formatted count text beside the title (e.g. `"20 of 25"` when capped without a "See all" link). */
  countLabel?: string | undefined;
  seeAllHref?: string | undefined;
  onSeeAll?: (() => unknown) | undefined;
  seeAllLabel?: string | undefined;
  onCreate?: (() => unknown) | undefined;
  createLabel?: string | undefined;
  actions?: N;
  emptyState?: N;
  isEmpty?: boolean | undefined;
  children?: N;
}

/** A declared action or state transition: trigger, optional confirm/input, refusal, and result. */
export interface UiActionProps<N = unknown> {
  name: string;
  label: string;
  variant?: "primary" | "secondary" | "danger" | undefined;
  disabled?: boolean | undefined;
  pending?: boolean | undefined;
  pendingLabel?: string | undefined;
  confirm?: string | undefined;
  open?: boolean | undefined;
  confirmLabel?: string | undefined;
  cancelLabel?: string | undefined;
  onRun(): unknown;
  onCancel?: (() => unknown) | undefined;
  input?: N;
  refusal?: string | undefined;
  result?: N;
  onDismissResult?: (() => unknown) | undefined;
}

/** One selectable related record in a {@link UiChoicePickerProps}. */
export interface UiChoiceOption {
  readonly value: string;
  readonly label: string;
  readonly detail?: string | undefined;
}

/** Searchable picker over a related entity's `choice` group (`search=<typed>&limit=20`). */
export interface UiChoicePickerProps<E = unknown, R = unknown> {
  name: string;
  value?: string | undefined;
  selectedLabel?: string | undefined;
  search?: string | undefined;
  onSearchChange?(query: string): unknown;
  options: readonly UiChoiceOption[];
  onSelect(value: string | undefined): unknown;
  onBlur?(event: E): unknown;
  ref?: R;
  placeholder?: string | undefined;
  disabled?: boolean | undefined;
  isLoading?: boolean | undefined;
  clearable?: boolean | undefined;
  id?: string | undefined;
  "data-testid"?: string | undefined;
  "aria-label"?: string | undefined;
  "aria-invalid"?: boolean | undefined;
  "aria-describedby"?: string | undefined;
}

/** Semantic severity of a {@link UiNoticeProps} banner or toast. */
export type UiNoticeTone = "info" | "success" | "warning" | "error";

/** A status banner, toast, or state message (saved, gone, refused, failed). */
export interface UiNoticeProps<N = unknown> {
  tone: UiNoticeTone;
  title?: string | undefined;
  message?: string | undefined;
  action?: N;
  onDismiss?: (() => unknown) | undefined;
  dismissLabel?: string | undefined;
  /** The id a test finds the notice by. */
  testId?: string | undefined;
  children?: N;
}

// ---------------------------------------------------------------------------
// The whole catalog
// ---------------------------------------------------------------------------

/** The props of every catalog component, keyed by name, for one framework's N / E / R / C. */
export interface UiCatalogProps<N = unknown, E = unknown, R = unknown, C = unknown> {
  Form: UiFormProps<N, E>;
  FormActions: UiFormActionsProps<N>;
  Field: UiFieldProps<N>;
  FormSection: UiFormSectionProps<N>;
  FieldArray: UiFieldArrayProps<N>;
  TextInput: UiTextInputProps<E, R>;
  TextArea: UiTextAreaProps<E, R>;
  Select: UiSelectProps<E, R>;
  Checkbox: UiCheckboxProps<E, R>;
  RadioGroup: UiRadioGroupProps<E, R>;
  Button: UiButtonProps<N>;
  DataGrid: UiDataGridProps<object, C, N>;
  Page: UiPageProps<N>;
  Panel: UiPanelProps<N>;
  Frame: UiFrameProps<N>;
  Record: UiRecordProps<N>;
  RelatedList: UiRelatedListProps<N>;
  Action: UiActionProps<N>;
  ChoicePicker: UiChoicePickerProps<E, R>;
  Notice: UiNoticeProps<N>;
}
