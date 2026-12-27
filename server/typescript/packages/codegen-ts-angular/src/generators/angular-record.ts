import type { MetaObject } from "@metaobjectsdev/metadata";
import {
  perEntity, type Generator, type GeneratorFactory, entityOutputPath,
  servesClientTier, effectivePackage, assertNoProjectionWriteGroups,
} from "@metaobjectsdev/codegen-ts";
import { renderRecordFile } from "../templates/record-file.js";

export interface AngularRecordOpts {
  filter?: (entity: MetaObject) => boolean;
  target?: string;
}

/** Per-entity Angular record-component generator (`<Entity>.record.component.ts`). */
export const angularRecordFile = function angularRecordFile(opts?: AngularRecordOpts): Generator {
  const userFilter = opts?.filter ?? (() => true);
  const emit = perEntity(async (entity, ctx) => {
    if (!ctx.renderContext) throw new Error("angular-record: renderContext is required (provided by runGen)");
    const forms = ctx.generators?.find((g) => g.name === "angular-form" && g.target === opts?.target);
    const hasInputForm = (input: MetaObject): boolean => forms !== undefined && (forms.filter?.(input) ?? true);
    return {
      path: entityOutputPath(ctx.renderContext.outputLayout, effectivePackage(entity), `${entity.name}.record.component.ts`),
      content: renderRecordFile(entity, ctx.renderContext, { hasInputForm }),
    };
  });
  const generator: Generator = {
    name: "angular-record",
    provides: { uiTier: true },
    filter: (e: MetaObject) => servesClientTier(e) && userFilter(e),
    generate: async (ctx) => {
      assertNoProjectionWriteGroups(ctx.entities.filter((e) => (ctx.selected?.(e) ?? true) && userFilter(e)));
      return emit(ctx);
    },
  };
  if (opts?.target) generator.target = opts.target;
  return generator;
} as GeneratorFactory<AngularRecordOpts | void>;
