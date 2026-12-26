import { createContext, useContext } from "react";
import { sharedScreensContext, type ScreenModelSpec, type ScreensConfig } from "@metaobjectsdev/runtime-web";

const ScreensContext = sharedScreensContext(() => createContext<ScreensConfig<any> | null>(null));

/** Read the nearest `ScreensProvider` value, or `undefined` when none is mounted. */
export function useOptionalScreens<M extends ScreenModelSpec = ScreenModelSpec>(): ScreensConfig<M> | undefined {
  return (useContext(ScreensContext) ?? undefined) as ScreensConfig<M> | undefined;
}
