// What a generated list needs to stand under the record its rows belong to.

import type { ColumnDef } from "@tanstack/react-table";
import type { RecordKey } from "@metaobjectsdev/runtime-web";
import type { EntityListHooks } from "./list-view.js";

/** The tab a related list stands in: it is told the count, and may bring hooks of the application's own. */
export interface RelatedListTab {
  readonly onTotal?: ((total: number | undefined) => void) | undefined;
  readonly list?: object | undefined;
}

/**
 * The hooks of a generated list that shows the rows of one parent: only its rows, without the
 * column that names it, with New starting from it, and with a state of its own that stays out of
 * the address. The application's hooks for the list are kept; its filter narrows further.
 */
export function relatedListHooks<Row extends object, Filter = Record<string, unknown>>(
  parentField: string,
  parentKey: RecordKey | null | undefined,
  tab: RelatedListTab = {},
): EntityListHooks<Row, Filter> {
  const own = tab.list as EntityListHooks<Row, Filter> | undefined;
  const parent = { [parentField]: parentKey };
  const withoutParent = (columns: readonly ColumnDef<Row>[]): ColumnDef<Row>[] => {
    const rest = columns.filter((c) => (c as { accessorKey?: unknown }).accessorKey !== parentField);
    return own?.columns?.(rest) ?? rest;
  };
  return {
    gridState: false,
    ...own,
    filter: { ...own?.filter, ...parent } as Filter,
    createValues: { ...own?.createValues, ...parent },
    columns: withoutParent,
    table: { compact: true, ...own?.table },
    onTotal: (total) => {
      own?.onTotal?.(total);
      tab.onTotal?.(total);
    },
  };
}
