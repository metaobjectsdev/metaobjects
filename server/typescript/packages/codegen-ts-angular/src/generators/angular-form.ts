import { OBJECT_SUBTYPE_VALUE, type MetaObject, type MetaRoot } from "@metaobjectsdev/metadata";
import {
  perEntity, type Generator, type GeneratorFactory, entityOutputPath,
  effectivePackage, assertNoProjectionWriteGroups,
} from "@metaobjectsdev/codegen-ts";
import { hasGeneratedFormTarget, isOperationInputObject } from "@metaobjectsdev/codegen-ts/templates/form-whole";
import { renderFormFile } from "../templates/form-file.js";

export interface AngularFormOpts {
  filter?: (entity: MetaObject) => boolean;
  target?: string;
  /**
   * `true`: every form guides the person filling it in: plain messages, a list of the fields that
   * need a fix with a way to each, a cancel button when the page passes `onCancel`, test ids, an
   * optional mark, and an answer when an edit changed nothing. The page (`guided`) and
   * `screens.form.guided` can turn it off. Unset: the generated files stay as they were.
   */
  guided?: boolean;
  /**
   * The value objects that are the input of an operation the app declares with a word of its own.
   * They get a form like the input of an `operation.*` does. It gives the typed values to the
   * page's `onSubmit`. `filter` still narrows them.
   */
  inputs?: (object: MetaObject) => boolean;
}

/** Per-entity Angular form-component generator (`<Entity>.form.component.ts`). */
export const angularFormFile = function angularFormFile(opts?: AngularFormOpts): Generator {
  const userFilter = opts?.filter ?? (() => true);
  const isInput = (entity: MetaObject, root?: MetaRoot): boolean =>
    isOperationInputObject(entity, root)
    || (entity.subType === OBJECT_SUBTYPE_VALUE && !entity.isAbstract && opts?.inputs?.(entity) === true);
  const emit = perEntity(async (entity, ctx) => {
    if (!ctx.renderContext) throw new Error("angular-form: renderContext is required (provided by runGen)");
    const operationInput = isInput(entity, ctx.renderContext.loadedRoot);
    const outName = operationInput
      ? ctx.renderContext.valueObjectEmittedName(entity)
      : entity.name;
    return {
      path: entityOutputPath(ctx.renderContext.outputLayout, effectivePackage(entity), `${outName}.form.component.ts`),
      content: renderFormFile(entity, ctx.renderContext, { guided: opts?.guided, operationInput }),
    };
  });
  const generator: Generator = {
    name: "angular-form",
    provides: { uiTier: true },
    filter: (e: MetaObject) => userFilter(e) && (hasGeneratedFormTarget(e) || isInput(e)),
    generate: async (ctx) => {
      assertNoProjectionWriteGroups(ctx.entities.filter((e) => (ctx.selected?.(e) ?? true) && userFilter(e)));
      return emit(ctx);
    },
  };
  if (opts?.target) generator.target = opts.target;
  return generator;
} as GeneratorFactory<AngularFormOpts | void>;
