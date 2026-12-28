// Runtime list component (`<MetaList>`) and `<MetaModelProvider>` backed by `EntityListView`.
// Reads the entity's list descriptor from a `loadMetaModel("/_meta")` model and passes the same
// `ListSpec` + `ColumnDef[]` shape that generated `<Entity>List` files emit.

import { createContext, useContext, useMemo, type ComponentType, type ReactElement, type ReactNode } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import {
  buildListDescriptor, sharedMetaModelContext, type ListColumnDescriptor,
  type MetaModelRead, type ScreensConfig, type UiCellRenderer,
} from "@metaobjectsdev/runtime-web";
import { EntityListView, type EntityListHooks, type ListActionFormProps, type ListActionSpec, type ListSpec } from "./list-view.js";

type Row = Record<string, unknown>;
const MetaModelContext = sharedMetaModelContext(() => createContext<MetaModelRead | null>(null));

export interface MetaModelProviderProps { readonly model: MetaModelRead; readonly children: ReactNode }

/** Provide a loaded `/_meta` model to `<MetaList>` (and sibling `@metaobjectsdev/react` runtime parts). */
export function MetaModelProvider({ model, children }: MetaModelProviderProps): ReactElement {
  return <MetaModelContext.Provider value={model}>{children}</MetaModelContext.Provider>;
}

/** Read the nearest `<MetaModelProvider>` model, or `undefined` when none is mounted. */
export function useOptionalMetaModel(): MetaModelRead | undefined {
  return useContext(MetaModelContext) ?? undefined;
}

/** Convert runtime column descriptors into TanStack `ColumnDef[]` matching generated `.columns.ts`. */
export function columnsFromDescriptor(columns: readonly ListColumnDescriptor[]): ColumnDef<Row>[] {
  return columns.map((col) => ({
    id: col.id, accessorKey: col.accessorKey, header: col.header,
    meta: {
      view: col.view, sortable: col.sortable,
      ...(col.currency !== undefined ? { currency: col.currency, locale: col.locale } : {}),
      ...(col.reference !== undefined ? { reference: col.reference } : {}),
      ...(col.link !== undefined ? { link: col.link } : {}),
      ...(col.filter !== undefined ? { filter: col.filter } : {}),
    },
  }));
}

export interface MetaListProps extends EntityListHooks<Row, Record<string, unknown>> {
  readonly entity: string; readonly model?: MetaModelRead | undefined; readonly group?: string | undefined;
  readonly maxLimit?: number | undefined; readonly guarded?: boolean | undefined;
  readonly actionForm?: ((inputObject: string) => ComponentType<ListActionFormProps> | undefined) | undefined;
  readonly cells?: Partial<Record<string, UiCellRenderer<Row, ReactNode>>> | undefined;
  readonly screens?: ScreensConfig<any> | undefined; readonly components?: object | undefined;
}

/** Runtime list screen built from `/_meta`, rendered on the same `EntityListView` as generated lists. */
export function MetaList({
  entity, model: propModel, group = "list", maxLimit, guarded,
  actionForm, cells, screens, components, ...hooks
}: MetaListProps): ReactElement {
  const ctxModel = useOptionalMetaModel();
  const model = propModel ?? ctxModel;
  if (model === undefined) throw new Error("<MetaList> requires a `model` prop or an enclosing <MetaModelProvider>.");
  const descriptor = useMemo(() => buildListDescriptor(model, entity, { maxLimit, guarded }), [model, entity, maxLimit, guarded]);
  const spec = useMemo<ListSpec>(() => {
    const actions: ListActionSpec[] = [];
    for (const action of descriptor.actions) {
      if (action.inputObject !== undefined) {
        const form = actionForm?.(action.inputObject);
        if (form !== undefined) actions.push({ ...action, form });
      } else actions.push(action as ListActionSpec);
    }
    const { groups: _groups, ...rest } = descriptor;
    return { ...rest, actions };
  }, [descriptor, actionForm]);
  const baseColumns = useMemo(() => columnsFromDescriptor(descriptor.groups[group] ?? descriptor.groups.list ?? []), [descriptor, group]);
  return (
    <EntityListView<Row, Record<string, unknown>>
      {...hooks} spec={spec} group={group} baseColumns={baseColumns}
      cells={cells} screens={screens} components={components}
    />
  );
}
