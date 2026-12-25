// REFERENCE TEMPLATE — copy this into your repo (e.g. codegen/generators/grid.ts) and own it.
// Then import it LOCALLY in metaobjects.config.ts:
//   import { tanstackGrid } from "./codegen/generators/grid.js";
//
// RUNTIME: this file executes under whatever runs `meta gen` — NODE, even in a Bun
// project. Do not reach for `Bun.*` globals here.
// targets:       TanStack Table. The emitted module's `ColumnDef` comes from
//                `@tanstack/react-table`, so it is a CLIENT component.
//                If your framework compiles server and client from one tree and resolves
//                each half under different conditions, the emitted file may need a marker
//                directive — prepend it to `renderColumnsFile`'s result below. That is a
//                one-line change in THIS file and is the intended way to do it.
// use-when:      you want generated grid column definitions for any entity declaring a
//                `layout.dataGrid` child.
// emits:         <target>/<Entity>.columns.tsx — one column set per declared dataGrid
//                layout; a TPH discriminator base's grid folds in its subtypes' fields.
// customize:     this generator is YOURS. `renderColumnsFile` (copied beside this
//                file, `templates/columns-file.ts`) produces the column definitions —
//                wrap it, prepend to it, or replace the call entirely with your own
//                renderer.
// composes-with: entity.ts (imports the Row type the columns are typed against),
//                hooks.ts (the query hook a grid usually pairs with),
//                grid-hook.ts (pass it the SAME `tphSubtypeGrids` predicate).

import { LAYOUT_SUBTYPE_DATA_GRID, LAYOUT_DATA_GRID_ATTR_COLUMNS, type MetaObject } from "@metaobjectsdev/metadata";
import {
  perEntity,
  type Generator,
  type GeneratorFactory,
  entityOutputPath,
  servesClientTier,
  withClientDirective,
  effectivePackage,
  flatSurfaceFields,
  viewForContext,
  VIEW_CONTEXT_GRID,
  isAppOwnedView,
  warnMissingAppOwnedViewDrawings,
  isTphSubtype,
} from "@metaobjectsdev/codegen-ts/engine";
import { hasDataGridLayout, warnMissingDataGridLayout } from "@metaobjectsdev/codegen-ts-tanstack";
import { renderColumnsFile } from "../templates/columns-file.js";

function gridAppOwnedViews(entity: MetaObject): string[] {
  const fieldsByName = new Map(flatSurfaceFields(entity).map((f) => [f.name, f] as const));
  const out: string[] = [];
  for (const layout of entity.layouts()) {
    if (layout.subType !== LAYOUT_SUBTYPE_DATA_GRID) continue;
    const colsAttr = layout.attr(LAYOUT_DATA_GRID_ATTR_COLUMNS);
    const colNames = Array.isArray(colsAttr)
      ? (colsAttr as unknown[]).filter((x): x is string => typeof x === "string")
      : [...fieldsByName.keys()];
    for (const name of colNames) {
      const field = fieldsByName.get(name);
      if (field === undefined) continue;
      const view = viewForContext(field, VIEW_CONTEXT_GRID);
      if (view !== undefined && isAppOwnedView(view.subType)) out.push(view.subType);
    }
  }
  return out;
}

export interface TanstackGridOpts {
  filter?: (entity: MetaObject) => boolean;
  /**
   * Opt a TPH subtype IN to its own per-subtype grid. Default `() => false`: a
   * discriminator base emits ONE polymorphic grid and its subtypes emit none, which is
   * the single-source-of-truth arrangement almost every TPH model wants.
   *
   * This is an OPTION rather than a `filter` clause because it WIDENS. A `filter` is
   * ANDed with the built-in gates, so it can only ever narrow — an opt-in is not
   * expressible through it. (It is not a metadata attribute either: `@emitGrid` was
   * never registered vocabulary, so authoring it failed `meta verify`.)
   *
   * Pass the SAME predicate to `tanstackGrid()` and `tanstackGridHook()`. If they
   * disagree you reproduce #287 exactly: the hook emits a `<Sub>.grid.ts` whose sibling
   * `<Sub>.columns.tsx` is never emitted — a dangling `use<Sub>DefaultGrid()`, and an
   * outright TS2307 when the inherited layout carries an `@filter` preset, since the hook
   * then imports `<sub>DefaultFilter` from the missing columns module.
   */
  tphSubtypeGrids?: (entity: MetaObject) => boolean;
  target?: string;
  /**
   * The app's component map module (UI catalog v0, exporting `components`). Set, the
   * columns module also exports one `<Entity><Grid>DataGrid` component per grid, which
   * renders the map's `DataGrid` with that grid's columns and config. A relative
   * specifier is relative to the output root.
   */
  componentMap?: string;
  /**
   * The app's shared screens module (`defineScreens({ draw, ... })`, exporting `screens`),
   * or `true` to rely on `<ScreensProvider>` / `draw` prop without importing a module.
   */
  screens?: string | boolean;
}

/**
 * Per-entity opt-IN: presence of at least one `dataGrid` layout on the object. If that
 * passes and the user-supplied filter passes, the generator emits.
 *
 * A TPH subtype additionally needs `tphSubtypeGrids` — pass the SAME predicate to
 * tanstackGridHook(), or the emitted `<Sub>.grid.ts` has no `<Sub>.columns.tsx`.
 *
 * Decide per generator what you consume: wire only the generators whose output you
 * actually import, and narrow this one with its `filter` option. There is no `@emit*`
 * metadata attribute — those were never registered vocabulary, so `meta verify` rejects
 * them (ERR_UNKNOWN_ATTR).
 */
export const tanstackGrid = function tanstackGrid(opts?: TanstackGridOpts): Generator {
  const userFilter = opts?.filter ?? (() => true);
  // Default OFF — byte-identical to the behaviour every project that never declared a
  // per-subtype grid already had.
  const tphSubtypeGrids = opts?.tphSubtypeGrids ?? (() => false);
  // Every gate EXCEPT the dataGrid-layout opt-in: the framework instance-artifact
  // guard (skips abstract types) and the user filter.
  // FR-017 Tier 3: a TPH discriminator base emits ONE polymorphic grid. Its
  // subtypes inherit the base's dataGrid layout via extends, but per-subtype grids
  // are opt-IN only, via the `tphSubtypeGrids` option — otherwise the polymorphic
  // grid is the single source of truth. Pass the SAME predicate to tanstackGridHook().
  // Split out so the discoverability note can name exactly the entities the LAYOUT
  // gate alone held back (#287) — an abstract type is not a surprise.
  const passesOtherGates = (e: MetaObject): boolean =>
    servesClientTier(e)
    && userFilter(e)
    && (!isTphSubtype(e) || tphSubtypeGrids(e));
  const emit = perEntity(async (entity: MetaObject, ctx) => {
    if (!ctx.renderContext) {
      throw new Error("tanstack-grid: renderContext is required (provided by runGen)");
    }
    return {
      path: entityOutputPath(ctx.renderContext.outputLayout, effectivePackage(entity), `${entity.name}.columns.tsx`),
      content: withClientDirective(
        renderColumnsFile(entity, ctx.renderContext, {
          componentMap: opts?.componentMap,
          screens: opts?.screens,
        }),
        ctx.renderContext.clientDirective,
      ),
    };
  });
  const generator: Generator = {
    name: "tanstack-grid",
    // Marks this generator as part of the CLIENT UI tier — the runner aggregates it
    // into ctx.config.includeUiTier so `agent/ui.md` describes a tier that this run
    // actually emits, rather than one the metadata merely permits.
    provides: { uiTier: true },
    filter: (e: MetaObject) => passesOtherGates(e) && hasDataGridLayout(e),
    generate: async (ctx) => {
      warnMissingDataGridLayout(ctx, passesOtherGates, "<Entity>.columns.tsx");
      const appViews = new Set<string>();
      for (const entity of ctx.entities) {
        if (!ctx.matches(entity) || !(ctx.selected?.(entity) ?? true)) continue;
        for (const name of gridAppOwnedViews(entity)) appViews.add(name);
      }
      warnMissingAppOwnedViewDrawings(ctx, appViews, VIEW_CONTEXT_GRID, opts?.screens);
      return emit(ctx);
    },
  };
  if (opts?.target) {
    generator.target = opts.target;
  }
  return generator;
} as GeneratorFactory<TanstackGridOpts | undefined>;
