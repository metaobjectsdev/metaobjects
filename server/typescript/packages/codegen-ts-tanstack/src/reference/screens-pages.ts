// REFERENCE TEMPLATE — copy this into your repo (e.g. codegen/generators/screens-pages.ts) and own it.
// Then import it LOCALLY in metaobjects.config.ts:
//   import { screensPages } from "./codegen/generators/screens-pages.js";
//
// RUNTIME: this file executes under whatever runs `meta gen` — NODE, even in a Bun
// project. Do not reach for `Bun.*` globals here.
// targets:       React + TanStack. Joins the generated list, record and form of each entity
//                into whole pages over the page parts of `@metaobjectsdev/react`.
// use-when:      you want a working list page, record page, side drawer and related-list tabs,
//                and only want to write their look, the route names and the fetch call.
// emits:         <target>/<Entity>.pages.tsx, <target>/screens.table.ts, <target>/screens.pages.tsx
// customize:     this generator is YOURS. The functions of `pages-file.ts` (copied beside this
//                file under `templates/`) produce the file contents — wrap or edit them directly.
// composes-with: grid.ts, record.ts, form.ts and hooks.ts into the SAME target. An entity gets a
//                page for each of those parts that the run writes.

import type { MetaObject, MetaRoot } from "@metaobjectsdev/metadata";
import {
  effectivePackage,
  entityOutputPath,
  screensPlacesModelOf,
  withClientDirective,
  type EmittedFile,
  type Generator,
  type GeneratorFactory,
  type ScreensObjectInfo,
  type ScreensPlacesModel,
} from "@metaobjectsdev/codegen-ts/engine";
import {
  hasPages,
  renderPagesFile,
  renderScreensPagesFile,
  renderScreensTableFile,
  screensObjectOf,
  type PagesOf,
} from "../templates/pages-file.js";

export interface ScreensPagesOpts {
  /** Narrow the objects that get pages. */
  filter?: (entity: MetaObject) => boolean;
  target?: string;
  /** Module of the application's component map, as given to the other screen generators. */
  componentMap?: string;
  /** Module of the application's shared screens file, as given to the other screen generators. */
  screens?: string;
}

/** Which pages each object can have: those whose generated part this run writes to the same target. */
function pagesOfRun(
  root: MetaRoot,
  model: ScreensPlacesModel,
  generators: readonly Generator[] | undefined,
  target: string | undefined,
  selected: (entity: MetaObject) => boolean,
): (object: ScreensObjectInfo) => PagesOf {
  const written = (generator: string): ReadonlySet<ScreensObjectInfo> => {
    const runs = (generators ?? []).filter((g) => g.name === generator && g.target === target);
    return new Set(
      root.objects()
        .filter((o) => runs.some((g) => g.filter?.(o) ?? true))
        .flatMap((o) => screensObjectOf(model, o) ?? []),
    );
  };
  const mine = new Set(root.objects().filter(selected).flatMap((o) => screensObjectOf(model, o) ?? []));
  const [grids, records, forms] = [written("tanstack-grid"), written("record-file"), written("form-file")];
  return (o) => {
    const saves = mine.has(o) && forms.has(o) && model.hasWholeForms && o.hasForm && !o.isProjection;
    return {
      list: mine.has(o) && grids.has(o) && o.hasListPart,
      record: mine.has(o) && records.has(o) && model.hasGroups && o.hasItemRoute,
      create: saves,
      update: saves && !o.isAppendOnly && o.hasItemRoute,
    };
  };
}

/**
 * Generates whole pages from the generated list, record and form: `<Entity>.pages.tsx` per entity,
 * `screens.table.ts` with the address of each page, and `screens.pages.tsx` that draws the page
 * the address names. Opt-in; a page exists for each part that the same run writes to the same
 * target. The application gives its look, its route names and its fetch call, and any slot.
 */
export const screensPages = function screensPages(opts?: ScreensPagesOpts): Generator {
  const selected = (entity: MetaObject): boolean => opts?.filter?.(entity) ?? true;
  const generator: Generator = {
    name: "screens-pages",
    filter: selected,
    provides: { uiTier: true },
    generate: (ctx) => {
      const { renderContext } = ctx;
      if (!renderContext) throw new Error("screens-pages: renderContext is required (provided by runGen)");
      const model = screensPlacesModelOf(ctx.loadedRoot);
      const pagesOf = pagesOfRun(ctx.loadedRoot, model, ctx.generators, generator.target, selected);
      if (!model.objects.some((o) => hasPages(pagesOf(o)))) return [];
      const render = { pagesOf, componentMap: opts?.componentMap, screens: opts?.screens };
      const files: EmittedFile[] = [];
      for (const entity of ctx.entities) {
        const object = screensObjectOf(model, entity);
        if (object === undefined || !hasPages(pagesOf(object))) continue;
        if (!ctx.matches(entity) || !(ctx.selected?.(entity) ?? true)) continue;
        files.push({
          path: entityOutputPath(renderContext.outputLayout, effectivePackage(entity), `${entity.name}.pages.tsx`),
          content: withClientDirective(renderPagesFile(entity, model, renderContext, render), renderContext.clientDirective),
        });
      }
      files.push(
        { path: "screens.table.ts", content: renderScreensTableFile(model, pagesOf) },
        {
          path: "screens.pages.tsx",
          content: withClientDirective(renderScreensPagesFile(model, renderContext, render), renderContext.clientDirective),
        },
      );
      return files;
    },
  };
  if (opts?.target) generator.target = opts.target;
  return generator;
} as GeneratorFactory<ScreensPagesOpts | undefined>;
