// Shared React context for a loaded `/_meta` model (`loadMetaModel`).
// Backed by `sharedMetaModelContext` so `@metaobjectsdev/react` and `@metaobjectsdev/tanstack`
// read the exact same provider without coupling either package to the other.

import { createContext, useContext, type ReactElement, type ReactNode } from "react";
import { sharedMetaModelContext, type MetaModelRead } from "@metaobjectsdev/runtime-web";

const MetaModelContext = sharedMetaModelContext(() => createContext<MetaModelRead | null>(null));

export interface MetaModelProviderProps {
  readonly model: MetaModelRead;
  readonly children: ReactNode;
}

/** Provide a loaded `/_meta` model to `<MetaForm>`, `<MetaRecord>`, and `<MetaList>`. */
export function MetaModelProvider({ model, children }: MetaModelProviderProps): ReactElement {
  return <MetaModelContext.Provider value={model}>{children}</MetaModelContext.Provider>;
}

/** Read the nearest `<MetaModelProvider>` model, or `undefined` when none is mounted. */
export function useOptionalMetaModel(): MetaModelRead | undefined {
  return useContext(MetaModelContext) ?? undefined;
}
