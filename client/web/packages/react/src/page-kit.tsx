// What the page parts share: the application's attributes and words, and one parameter of the address.

import { useCallback, useMemo, useState, useSyncExternalStore, type CSSProperties, type MouseEvent, type ReactElement, type ReactNode } from "react";
import {
  DEFAULT_PAGE_LABELS,
  addressParameter,
  mergePagePresentation,
  narrowerThan,
  setAddressParameter,
  type AddressAdapter,
  type GridPartAttributes,
  type PageLabels,
  type PagePart,
  type PagePartContext,
  type PagePresentation,
  type ScreensConfig,
} from "@metaobjectsdev/runtime-web";
import { useOptionalScreens } from "./screens-context.js";

/** Only what a part needs to work at all; the look is the application's. */
const BUILT_IN_STYLE: Partial<Record<PagePart, CSSProperties>> = {
  header: { display: "flex", flexWrap: "wrap", gap: "0.5rem 1rem", alignItems: "baseline", justifyContent: "space-between" },
  actions: { display: "flex", flexWrap: "wrap", gap: "0.5rem", alignItems: "center" },
  more: { position: "relative" },
  moreMenu: {
    position: "absolute", insetInlineEnd: 0, zIndex: 1, display: "grid", gap: "0.25rem", minWidth: "max-content",
    padding: "0.5rem", background: "Canvas", color: "CanvasText", border: "1px solid",
  },
  facts: { display: "flex", flexWrap: "wrap", gap: "0.5rem 2rem" },
  tabList: { display: "flex", overflowX: "auto" },
  scrim: { position: "fixed", inset: 0, zIndex: 40, background: "rgb(0 0 0 / 0.4)" },
  drawer: {
    position: "fixed", insetBlock: 0, insetInlineEnd: 0, zIndex: 41, width: "min(45rem, 100vw)", boxSizing: "border-box",
    overflowY: "auto", overscrollBehavior: "contain", background: "Canvas", color: "CanvasText",
  },
  drawerBar: { display: "flex", flexWrap: "wrap", gap: "0.5rem", justifyContent: "flex-end", padding: "0.5rem" },
  drawerBody: { padding: "0 1rem 1rem" },
};

const CLASS_NAMES: Partial<Record<PagePart, string>> = {
  title: "metaobjects-record-title",
  field: "metaobjects-record-field",
  fieldLabel: "metaobjects-record-label",
  fieldValue: "metaobjects-record-value",
  fields: "metaobjects-record-fields",
  section: "metaobjects-record-section",
  sectionTitle: "metaobjects-record-section-title",
};

const dashed = (part: string): string => part.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

export interface PageKit {
  readonly screens: ScreensConfig<any> | undefined;
  readonly presentation: PagePresentation;
  readonly labels: PageLabels;
  readonly attrs: (part: PagePart, context?: PagePartContext) => GridPartAttributes;
}

/** The look of a page: the application's in the screens file, under the page's own. */
export function usePageKit(near: PagePresentation | undefined, appScreens?: ScreensConfig<any> | undefined): PageKit {
  const mounted = useOptionalScreens();
  const screens = (mounted ?? appScreens) as ScreensConfig<any> | undefined;
  const far = screens?.page;
  return useMemo(() => {
    const presentation = mergePagePresentation(far, near) ?? {};
    return {
      screens,
      presentation,
      labels: { ...DEFAULT_PAGE_LABELS, ...presentation.labels },
      attrs: (part, context = {}) => {
        const given = presentation.attrs?.[part];
        const own = typeof given === "function" ? given(context) : given;
        const styled = own?.className !== undefined || own?.style !== undefined;
        return {
          className: CLASS_NAMES[part] ?? `metaobjects-page-${dashed(part)}`,
          ...(!styled && BUILT_IN_STYLE[part] !== undefined
            ? { style: BUILT_IN_STYLE[part] as Readonly<Record<string, string | number>> }
            : {}),
          ...own,
        };
      },
    };
  }, [screens, far, near]);
}

/** Whether the window is narrower than `below` pixels; not so on a server. */
export function useNarrowWindow(below: number): boolean {
  const watch = useMemo(() => narrowerThan(below), [below]);
  return useSyncExternalStore(watch.subscribe, watch.matches, () => false);
}

/** The address behind the application's `open`, when it is one of `webOpen`. */
export function screensAddress(screens: ScreensConfig<any> | undefined): AddressAdapter | undefined {
  return (screens?.open as { readonly address?: AddressAdapter } | undefined)?.address;
}

const nothing = (): void => {};

/**
 * One parameter of the page's address and the way to set it; Back and Forward are followed.
 * Without an address the value is kept in memory.
 */
export function useAddressParameter(
  address: AddressAdapter | undefined,
  name: string,
): readonly [string | undefined, (value: string | undefined, mode?: "push" | "replace") => void] {
  const [kept, setKept] = useState<string>();
  const subscribe = useCallback((listener: () => void) => address?.subscribe?.(listener) ?? nothing, [address]);
  const read = useCallback(
    () => (address === undefined ? undefined : addressParameter(address.current(), name)),
    [address, name],
  );
  const shown = useSyncExternalStore(subscribe, read, () => undefined);
  const set = useCallback((value: string | undefined, mode?: "push" | "replace") => {
    if (address !== undefined) setAddressParameter(address, name, value, mode);
    // Also with an address: one that tells nobody of its changes still draws the new value.
    setKept(value);
  }, [address, name]);
  return [address === undefined ? kept : shown, set];
}

/** A real link to a place that opens it inside the application on a plain click. */
export function PlaceLink({ href, onOpen, children, ...attributes }: {
  readonly href: string;
  readonly onOpen?: (() => void) | undefined;
  readonly children?: ReactNode;
  readonly [attribute: string]: unknown;
}): ReactElement {
  const onClick = (e: MouseEvent): void => {
    if (onOpen === undefined || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    onOpen();
  };
  return <a {...attributes} href={href} onClick={onClick}>{children}</a>;
}
