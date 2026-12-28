import type { MetaObject } from "@metaobjectsdev/metadata";
import {
  perEntity, type Generator, type GeneratorFactory, entityOutputPath,
  effectivePackage, assertNoProjectionWriteGroups,
} from "@metaobjectsdev/codegen-ts";
import { hasGeneratedFormTarget, isOperationInputObject } from "@metaobjectsdev/codegen-ts/templates/form-whole";
import { renderFormFile } from "../templates/form-file.js";

export interface AngularFormOpts {
  filter?: (entity: MetaObject) => boolean;
  target?: string;
}

/** Per-entity Angular form-component generator (`<Entity>.form.component.ts`). */
export const angularFormFile = function angularFormFile(opts?: AngularFormOpts): Generator {
  const userFilter = opts?.filter ?? (() => true);
  const emit = perEntity(async (entity, ctx) => {
    if (!ctx.renderContext) throw new Error("angular-form: renderContext is required (provided by runGen)");
    const outName = isOperationInputObject(entity, ctx.renderContext.loadedRoot)
      ? ctx.renderContext.valueObjectEmittedName(entity)
      : entity.name;
    return {
      path: entityOutputPath(ctx.renderContext.outputLayout, effectivePackage(entity), `${outName}.form.component.ts`),
      content: renderFormFile(entity, ctx.renderContext),
    };
  });
  const generator: Generator = {
    name: "angular-form",
    provides: { uiTier: true },
    filter: (e: MetaObject) => userFilter(e) && hasGeneratedFormTarget(e),
    generate: async (ctx) => {
      assertNoProjectionWriteGroups(ctx.entities.filter((e) => (ctx.selected?.(e) ?? true) && userFilter(e)));
      return emit(ctx);
    },
  };
  if (opts?.target) generator.target = opts.target;
  return generator;
} as GeneratorFactory<AngularFormOpts | void>;
