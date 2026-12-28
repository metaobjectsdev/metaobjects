import type { MetaObject, MetaRoot } from "@metaobjectsdev/metadata";
import { perEntity, type Generator, type GeneratorFactory, entityOutputPath, entityMetaFileName, renderEntityMetaFile, servesClientTier, isTphSubtype,
  withClientDirective, namesRef, namesConstArg,
  effectivePackage,
  assertNoProjectionWriteGroups,
} from "@metaobjectsdev/codegen-ts";
import { hasGridSurface, warnMissingDataGridLayout } from "./data-grid-gate.js";
import { gridHookRequiredGenerators, renderGridHookFile } from "./templates/grid-hook-file.js";

const PACKAGED_GRID_HOOKS = new WeakSet<Generator>();

export function gridHookRequiredForRun(
  generator: Generator,
  root: MetaRoot,
): readonly string[] {
  if (!PACKAGED_GRID_HOOKS.has(generator)) return ["entity", "grid", "hooks"];
  const entities = root.objects().filter((o) => generator.filter?.(o) ?? true);
  return gridHookRequiredGenerators(entities, root);
}

export interface TanstackGridHookOpts {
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
}

/**
 * Per-entity generator that emits <Entity>.grid.ts — one
 * use<Entity><Grid>Grid() hook per layout[dataGrid] declared on the entity.
 *
 * Per-entity opt-IN: presence of at least one dataGrid layout on the object
 * (mirrors tanstackGrid).
 *
 * A TPH subtype additionally needs `tphSubtypeGrids` — pass the SAME predicate to
 * tanstackGrid(), or this generator emits a `<Sub>.grid.ts` with no `<Sub>.columns.tsx`
 * beside it.
 *
 * Decide per generator what you consume: wire only the generators whose output you
 * actually import, and narrow this one with its `filter` option. There is no `@emit*`
 * metadata attribute — those were never registered vocabulary, so `meta verify` rejects
 * them (ERR_UNKNOWN_ATTR).
 */
export const tanstackGridHook = function tanstackGridHook(opts?: TanstackGridHookOpts): Generator {
  const userFilter = opts?.filter ?? (() => true);
  // Default OFF — byte-identical to the behaviour every project that never declared a
  // per-subtype grid already had.
  const tphSubtypeGrids = opts?.tphSubtypeGrids ?? (() => false);
  // Every gate EXCEPT the dataGrid-layout opt-in: the framework instance-artifact
  // guard (skips abstract types) and the user filter. Split out so the discoverability
  // note can name exactly the entities the LAYOUT gate alone held back (#287).
  //
  // The TPH clause must MATCH tanstackGrid's exactly, which means the SAME
  // `tphSubtypeGrids` predicate must be passed to both. A TPH subtype inherits its base's
  // dataGrid layout via extends, so `hasDataGridLayout` is true for it — but tanstackGrid
  // deliberately emits no per-subtype columns unless `tphSubtypeGrids` opts it in (the
  // base's polymorphic grid is the single source of truth). Where the two predicates
  // disagree, a TPH subtype gets a `<Sub>.grid.ts` whose sibling `<Sub>.columns.tsx` is
  // never emitted: a dangling `use<Sub>DefaultGrid()` with nothing to pair it with, and an
  // outright TS2307 when the inherited layout carries an `@filter` preset (the hook then
  // imports `<sub>DefaultFilter` from the missing columns module).
  const passesOtherGates = (e: MetaObject): boolean =>
    servesClientTier(e)
    && userFilter(e)
    && (!isTphSubtype(e) || tphSubtypeGrids(e));
  const emit = perEntity(async (entity: MetaObject, ctx) => {
    if (!ctx.renderContext) {
      throw new Error("tanstack-grid-hook: renderContext is required (provided by runGen)");
    }
    // Also emit the DB-free descriptor module this file imports from. Each UI
    // generator emits it rather than relying on the consumer wiring an extra one:
    // the entity generator is scaffold-and-own (ADR-0034), so it cannot be changed
    // from the package. Emissions are byte-identical between generators, which the
    // runner collapses (#266).
    //
    // §A6/§B2 — same `namesRef` pair every other §A6 site builds, scoped to THIS
    // generator's own render context (see tanstack-query.ts's matching comment for why
    // `.meta.ts` needs its own target-scoped check rather than reusing the entity
    // module's).
    const rc = ctx.renderContext;
    const metaNames = namesRef(entity, rc);
    const pkg = effectivePackage(entity);
    return [{
      path: entityOutputPath(ctx.renderContext.outputLayout, pkg,
        entityMetaFileName(entity.name)),
      content: renderEntityMetaFile(
        entity,
        ctx.renderContext.apiPrefix,
        namesConstArg(metaNames),
      ),
    }, {
      path: entityOutputPath(
        ctx.renderContext.outputLayout,
        pkg,
        `${entity.name}.grid.ts`,
      ),
      content: withClientDirective(
        renderGridHookFile(entity, ctx.renderContext),
        ctx.renderContext.clientDirective,
      ),
    }];
  });
  const generator: Generator = {
    name: "tanstack-grid-hook",
    // Marks this generator as part of the CLIENT UI tier — the runner aggregates it
    // into ctx.config.includeUiTier so `agent/ui.md` describes a tier that this run
    // actually emits, rather than one the metadata merely permits.
    provides: { uiTier: true },
    filter: (e: MetaObject) => passesOtherGates(e) && hasGridSurface(e),
    generate: async (ctx) => {
      assertNoProjectionWriteGroups(
        ctx.entities.filter((e) => (ctx.selected?.(e) ?? true) && userFilter(e)),
      );
      warnMissingDataGridLayout(ctx, passesOtherGates, "<Entity>.grid.ts");
      return emit(ctx);
    },
  };
  if (opts?.target) {
    generator.target = opts.target;
  }
  PACKAGED_GRID_HOOKS.add(generator);
  return generator;
} as GeneratorFactory<TanstackGridHookOpts | void>;
