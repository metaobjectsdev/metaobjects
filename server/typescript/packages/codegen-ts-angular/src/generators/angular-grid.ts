import type { MetaObject } from "@metaobjectsdev/metadata";
import { GROUP_NAME_LIST, LAYOUT_SUBTYPE_DATA_GRID } from "@metaobjectsdev/metadata";
import {
  assertNoProjectionWriteGroups,
  effectivePackage,
  entityOutputPath,
  perEntity,
  servesClientTier,
  type Generator,
  type GeneratorFactory,
} from "@metaobjectsdev/codegen-ts";
import { angularListWarnings, renderGridFile } from "../templates/grid-file.js";

export interface AngularGridOpts {
  filter?: (entity: MetaObject) => boolean;
  target?: string;
}

export function hasAngularGridSurface(entity: MetaObject): boolean {
  return entity.layouts().some((l) => l.subType === LAYOUT_SUBTYPE_DATA_GRID)
    || (typeof entity.group === "function" && entity.group(GROUP_NAME_LIST) !== undefined);
}

/**
 * Per-entity Angular grid/list component generator. Emits
 * `<Entity>.grid.component.ts` — a standalone component over `<mo-entity-grid>`
 * (and `EntityListController` when the model uses view groups), driven by the same
 * `list-surface` and `group.views` rules as TanStack's `columns-file.ts`.
 */
export const angularGridFile = function angularGridFile(
  opts?: AngularGridOpts,
): Generator {
  const userFilter = opts?.filter ?? (() => true);
  const emit = perEntity(async (entity, ctx) => {
    if (!ctx.renderContext) {
      throw new Error("angular-grid: renderContext is required (provided by runGen)");
    }
    const forms = ctx.generators?.find((g) => g.name === "angular-form" && g.target === opts?.target);
    const hasInputForm = (input: MetaObject): boolean => forms !== undefined && (forms.filter?.(input) ?? true);
    return {
      path: entityOutputPath(ctx.renderContext.outputLayout, effectivePackage(entity), `${entity.name}.grid.component.ts`),
      content: renderGridFile(entity, ctx.renderContext, { hasInputForm }),
    };
  });
  const generator: Generator = {
    name: "angular-grid",
    provides: { uiTier: true },
    filter: (e: MetaObject) => servesClientTier(e) && userFilter(e) && hasAngularGridSurface(e),
    generate: async (ctx) => {
      assertNoProjectionWriteGroups(
        ctx.entities.filter((e) => (ctx.selected?.(e) ?? true) && userFilter(e)),
      );
      const forms = ctx.generators?.find((g) => g.name === "angular-form" && g.target === opts?.target);
      const hasInputForm = (input: MetaObject): boolean => forms !== undefined && (forms.filter?.(input) ?? true);
      for (const entity of ctx.entities) {
        if (!ctx.matches(entity) || !(ctx.selected?.(entity) ?? true)) continue;
        for (const warning of angularListWarnings(entity, ctx.loadedRoot, hasInputForm)) {
          ctx.warn(`angular-grid: ${warning}`);
        }
      }
      return emit(ctx);
    },
  };
  if (opts?.target) generator.target = opts.target;
  return generator;
} as GeneratorFactory<AngularGridOpts | void>;
