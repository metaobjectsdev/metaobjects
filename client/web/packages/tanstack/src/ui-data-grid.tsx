// The UI catalog's `DataGrid` (v0), rendered by `<EntityGrid>`.
//
// A generated screen asks the app's component map for `DataGrid` and hands it exactly
// what the generated grid hook returns plus the generated columns and grid config. This
// is the default answer: the TanStack Table grid this package already ships. An app with
// its own table points `DataGrid` at that instead; nothing generated changes.
//
//   import { defaultComponents } from "@metaobjectsdev/react";
//   import { defaultDataGrid } from "@metaobjectsdev/tanstack";
//   export const components = { ...defaultComponents, DataGrid: defaultDataGrid };

import type { ReactNode } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import type { GridPresentation, UiDataGridProps } from "@metaobjectsdev/runtime-web";
import { EntityGrid } from "./entity-grid.js";

/** The catalog `DataGrid` props as React sees them. */
export type DataGridProps = UiDataGridProps<object, unknown, ReactNode> & {
  /** How the table looks, as `<EntityList table>` and `defineScreens({ grid: { table } })` give it. */
  table?: GridPresentation<any, ReactNode> | undefined;
};

/** The default `DataGrid` for a component map: `<EntityGrid>` over the generated columns. */
export function defaultDataGrid(props: DataGridProps): ReactNode {
  const { columns, ...rest } = props;
  // The catalog types a column as the framework's own column definition, which for every
  // generated grid is a TanStack `ColumnDef` (`<Entity>.columns.tsx`). The catalog cannot
  // name TanStack, so the type is restored here, at the one place that renders it.
  return <EntityGrid<object> {...rest} columns={columns as ColumnDef<object>[]} />;
}
