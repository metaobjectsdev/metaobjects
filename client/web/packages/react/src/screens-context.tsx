// React context for the shared screens file (`ScreensProvider`, `useScreens`, `createUseOpen`).
//
// Keeps React out of `@metaobjectsdev/runtime-web`: the pure types (`ScreensConfig`,
// `OpenFn`, `UseOpenHook`) live in `runtime-web`, and React apps wire them once at the
// root via `<ScreensProvider screens={screens}>`.

import { createContext, useContext, type ReactElement, type ReactNode } from "react";
import {
  scopeOpen,
  sharedScreensContext,
  type OpenFn,
  type OpensMap,
  type ScopedOpen,
  type ScreenModelSpec,
  type ScreensConfig,
  type UseOpenHook,
} from "@metaobjectsdev/runtime-web";

const ScreensContext = sharedScreensContext(() => createContext<ScreensConfig<any> | null>(null));

export interface ScreensProviderProps<M extends ScreenModelSpec = ScreenModelSpec> {
  readonly screens: ScreensConfig<M>;
  readonly children?: ReactNode;
}

/** Provide the app's shared `defineScreens(...)` configuration to the React tree. */
export function ScreensProvider<M extends ScreenModelSpec = ScreenModelSpec>(
  props: ScreensProviderProps<M>,
): ReactElement {
  return <ScreensContext.Provider value={props.screens}>{props.children}</ScreensContext.Provider>;
}

/** Read the nearest `ScreensProvider` value. Throws when called outside `<ScreensProvider>`. */
export function useScreens<M extends ScreenModelSpec = ScreenModelSpec>(): ScreensConfig<M> {
  const ctx = useContext(ScreensContext);
  if (ctx === null) {
    throw new Error("useScreens() requires a <ScreensProvider> ancestor.");
  }
  return ctx as ScreensConfig<M>;
}

/** Read the nearest `ScreensProvider` value, or `undefined` when none is mounted. */
export function useOptionalScreens<M extends ScreenModelSpec = ScreenModelSpec>(): ScreensConfig<M> | undefined {
  return (useContext(ScreensContext) ?? undefined) as ScreensConfig<M> | undefined;
}

/**
 * Create a model-typed `useOpen(from)` React hook for a project's generated `Opens` map.
 *
 * Inside a hand-written page, `const open = useOpen("today")` returns an `open` function
 * whose type accepts ONLY the places `today` is declared to open.
 */
export function createUseOpen<
  P extends string,
  Opens extends OpensMap<P>,
  ValuesMap extends Partial<Record<string, Readonly<Record<string, unknown>>>> = Record<string, Readonly<Record<string, unknown>>>,
>(): UseOpenHook<P, Opens, ValuesMap> {
  return function useOpen<From extends P>(from: From): ScopedOpen<P, Opens, From, ValuesMap> {
    const screens = useScreens();
    if (!screens.open) {
      throw new Error("useOpen() requires `open` to be configured in defineScreens().");
    }
    return scopeOpen<P, Opens, From, ValuesMap>(screens.open as unknown as OpenFn<P, ValuesMap>, from);
  };
}
