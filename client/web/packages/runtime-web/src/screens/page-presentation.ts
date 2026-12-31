// How an application's pages look: class names, test ids and the few words a page says itself.
//
// Set once for every page in the screens file (`defineScreens({ page })`), and for one page on the
// page itself. Everything is optional.

import type { GridPartAttributes } from "./grid-presentation.js";

/** A part of a list page, a record page or a drawer that takes the application's attributes. */
export type PagePart =
  | "page"
  | "back"
  | "header"
  | "title"
  | "description"
  | "actions"
  | "more"
  | "moreButton"
  | "moreMenu"
  | "facts"
  | "fact"
  | "factLabel"
  | "factValue"
  | "fields"
  | "field"
  | "fieldLabel"
  | "fieldValue"
  | "section"
  | "sectionTitle"
  | "related"
  | "tabList"
  | "tab"
  | "tabCount"
  | "tabPanel"
  | "retry"
  | "scrim"
  | "drawer"
  | "drawerBar"
  | "drawerButton"
  | "drawerBody";

/** What a part's attributes may depend on. */
export interface PagePartContext {
  readonly entity?: string | undefined;
  /** The entry, section or tab the part belongs to; for a drawer's button what it does. */
  readonly key?: string | undefined;
  /** The tab is the one that is shown. */
  readonly current?: boolean | undefined;
  readonly layout?: RecordPageLayout | undefined;
}

export type RecordPageLayout = "page" | "drawer";

export type PagePartAttributesOf =
  | GridPartAttributes
  | ((context: PagePartContext) => GridPartAttributes | undefined);

/** The words a page says itself. */
export interface PageLabels {
  readonly back: string;
  readonly more: string;
  readonly previous: string;
  readonly next: string;
  readonly close: string;
  readonly openPage: string;
  readonly tryAgain: string;
  /** What the row of tabs is called to a screen reader. */
  readonly related: string;
}

export const DEFAULT_PAGE_LABELS: PageLabels = {
  back: "Back",
  more: "More actions",
  previous: "Previous",
  next: "Next",
  close: "Close",
  openPage: "Open page",
  tryAgain: "Try again",
  related: "Related",
};

export interface PagePresentation {
  /** Attributes by part. A part with a class name or a style gets none of the built-in style. */
  readonly attrs?: Partial<Readonly<Record<PagePart, PagePartAttributesOf>>> | undefined;
  readonly labels?: Partial<PageLabels> | undefined;
  /** The window width in pixels from which a row opens beside its list; 700 when left out. */
  readonly drawerFrom?: number | undefined;
  /** How many actions stand beside a record's title before the rest go under "More actions"; 1. */
  readonly actionsShown?: number | undefined;
}

/** One page's presentation over the application's: the nearer wins, part by part. */
export function mergePagePresentation(
  far: PagePresentation | undefined,
  near: PagePresentation | undefined,
): PagePresentation | undefined {
  if (far === undefined || near === undefined) return near ?? far;
  return {
    attrs: { ...far.attrs, ...near.attrs },
    labels: { ...far.labels, ...near.labels },
    drawerFrom: near.drawerFrom ?? far.drawerFrom,
    actionsShown: near.actionsShown ?? far.actionsShown,
  };
}
