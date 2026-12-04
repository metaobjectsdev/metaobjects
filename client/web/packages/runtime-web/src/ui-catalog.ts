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
// generated grid hook feeds. `Page` and `Panel` are what the record-admin screen generator
// composes those two into. Controls that need new metadata (a reference picker, a detail
// list, a confirm dialog) wait for the UI vocabulary; adding a name is a catalog version.

import type { GridConfig } from "./fetcher.js";

/** The catalog version this module describes. A name added or a prop changed is a new version. */
export const UI_CATALOG_VERSION = "0" as const;

/** Every component name in catalog v0, in a stable order. */
export const UI_CATALOG_COMPONENTS = [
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

/** A component name in catalog v0. */
export type UiCatalogName = (typeof UI_CATALOG_COMPONENTS)[number];

/** The names a generated FORM asks for — a map serving only forms may supply just these. */
export const UI_CATALOG_FORM_COMPONENTS = [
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
] as const satisfies readonly UiCatalogName[];

/** A component name a generated form asks for. */
export type UiCatalogFormName = (typeof UI_CATALOG_FORM_COMPONENTS)[number];

// ---------------------------------------------------------------------------
// Form structure
// ---------------------------------------------------------------------------

/** The form element. `entity` is the entity name (`data-entity` in the default markup). */
export interface UiFormProps<N = unknown, E = unknown> {
  entity: string;
  className?: string | undefined;
  onSubmit(event: E): unknown;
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
  error?: string | undefined;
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
  "aria-label"?: string | undefined;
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
  variant?: "primary" | "secondary" | "danger" | undefined;
  disabled?: boolean | undefined;
  onClick?(): unknown;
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
  emptyState?: N;
  onRowClick?(row: Row): unknown;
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
}
