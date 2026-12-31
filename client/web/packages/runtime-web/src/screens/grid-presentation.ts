// How an application's table looks: its class names, test ids and markup choices.
//
// Set once for every list in the screens file (`defineScreens({ grid: { table } })`), and for one
// list on the list itself. Everything is optional. Without any of it a grid draws as it always did.

/** A part of the drawn table that takes attributes of the application's own. */
export type GridPart =
  | "root"
  | "toolbar"
  | "search"
  | "chips"
  | "chip"
  | "scroller"
  | "table"
  | "head"
  | "headRow"
  | "headCell"
  | "sortButton"
  | "body"
  | "row"
  | "cell"
  | "rowLink"
  | "empty"
  | "loading"
  | "skeleton"
  | "error"
  | "pager"
  | "pagerPrevious"
  | "pagerNext"
  | "cards"
  | "card"
  | "cardTitle"
  | "cardFacts"
  | "cardLabel"
  | "cardValue"
  | "cardActions";

/** What a part's attributes may depend on. */
export interface GridPartContext<Row = object> {
  /** The record, for a row, a card and what is in them. */
  readonly row?: Row | undefined;
  /** The column's entry text, for a heading and a cell. */
  readonly column?: string | undefined;
  /** The row is the one that is open. */
  readonly current?: boolean | undefined;
}

export interface GridPartAttributes {
  readonly className?: string | undefined;
  readonly style?: Readonly<Record<string, string | number>> | undefined;
  readonly id?: string | undefined;
  readonly title?: string | undefined;
  readonly [data: `data-${string}`]: string | number | boolean | undefined;
}

export type GridPartAttributesOf<Row = object> =
  | GridPartAttributes
  | ((context: GridPartContext<Row>) => GridPartAttributes | undefined);

/** A condition on the list, as a person sees it, with the way to take it off. */
export interface GridFilterChip {
  readonly id: string;
  readonly label: string;
  /** Left out, the condition cannot be taken off. */
  readonly onRemove?: (() => void) | undefined;
}

/** The sentences a table says itself. */
export interface GridLabels {
  readonly search: string;
  readonly filters: string;
  readonly clearFilters: string;
  /** Said when conditions are set and no row meets them. */
  readonly filteredEmpty: string;
  readonly loading: string;
  readonly previous: string;
  readonly next: string;
  readonly sort: string;
  /** What the link of a row without a title says. */
  readonly open: string;
  readonly actions: string;
  readonly tryAgain: string;
  readonly removeFilter: (label: string) => string;
}

export const DEFAULT_GRID_LABELS: GridLabels = {
  search: "Search",
  filters: "Filters",
  clearFilters: "Clear the filters",
  filteredEmpty: "Nothing matches these filters.",
  loading: "Loading…",
  previous: "Previous",
  next: "Next",
  sort: "Sort by",
  open: "Open",
  actions: "Actions",
  tryAgain: "Try again",
  removeFilter: (label) => `Remove ${label}`,
};

/** `N` is the framework's node type. */
export interface GridPresentation<Row = any, N = unknown> {
  /** Attributes by part: class names, test ids, and by row or cell when a function. */
  readonly attrs?: Partial<Readonly<Record<GridPart, GridPartAttributesOf<Row>>>> | undefined;
  /** The small table inside a record: no search, no filters, and a pager only when there are more rows. */
  readonly compact?: boolean | undefined;
  /** `"simple"` is the range with Previous and Next. */
  readonly pager?: "full" | "simple" | undefined;
  /** `false` leaves out the menu that shows, hides and moves columns. */
  readonly columnMenu?: boolean | undefined;
  /** `false` leaves out the filters under the headings; filters from the address still apply. */
  readonly columnFilters?: boolean | undefined;
  /**
   * Cards in place of the table on a narrow window. `false` keeps the table; a list names the
   * columns on a card, the first of them its title. Left out, a card has the first three columns.
   */
  readonly cards?: boolean | readonly string[] | undefined;
  /** The window width in pixels under which cards are drawn; 600 when left out. */
  readonly cardsBelow?: number | undefined;
  /** The address a row goes to: a real link on the first cell, and the whole row can be pressed. */
  readonly rowHref?: ((row: Row) => string | undefined) | undefined;
  /** The column that holds the row's link, when not the first one that is no link already. */
  readonly linkColumn?: string | undefined;
  /** The row that is open beside the list. */
  readonly isCurrent?: ((row: Row) => boolean) | undefined;
  /** `false` leaves out the row of active filters. */
  readonly chips?: boolean | undefined;
  /** Conditions the application set itself, drawn with the active filters. */
  readonly extraChips?: readonly GridFilterChip[] | undefined;
  /** Also called when the person clears the filters, for conditions the application set. */
  readonly onClearFilters?: (() => void) | undefined;
  /** In place of the sentence for "conditions are set and no row meets them". */
  readonly filteredEmpty?: N | undefined;
  /** Placeholder rows before the first answer; 5 when left out. */
  readonly skeletonRows?: number | undefined;
  readonly labels?: Partial<GridLabels> | undefined;
}

/** One list's presentation over the application's: the nearer wins, part by part. */
export function mergeGridPresentation<P extends GridPresentation>(far: P | undefined, near: P | undefined): P | undefined {
  if (far === undefined || near === undefined) return near ?? far;
  const out: Record<string, unknown> = { ...(far as object) };
  for (const [key, value] of Object.entries(near)) if (value !== undefined) out[key] = value;
  if (far.attrs !== undefined && near.attrs !== undefined) out.attrs = { ...far.attrs, ...near.attrs };
  if (far.labels !== undefined && near.labels !== undefined) out.labels = { ...far.labels, ...near.labels };
  return out as P;
}
