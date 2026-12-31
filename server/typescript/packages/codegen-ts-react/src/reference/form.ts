// REFERENCE TEMPLATE — copy this into your repo (e.g. codegen/generators/form.ts) and own it.
// Then import it LOCALLY in metaobjects.config.ts:
//   import { formFile } from "./codegen/generators/form.js";
//
// RUNTIME: this file executes under whatever runs `meta gen` — NODE, even in a Bun
// project. Do not reach for `Bun.*` globals here.
// targets:       React with react-hook-form. The emitted component calls `useEntityForm`
//                from `@metaobjectsdev/react`, so it is a CLIENT component.
//                If your framework compiles server and client from one tree and resolves
//                each half under different conditions, the emitted file may need a marker
//                directive — prepend it to `renderFormFile`'s result below. That is a
//                one-line change in THIS file and is the intended way to do it.
// use-when:      you want a generated form per writable entity.
// emits:         <target>/<Entity>.form.tsx
// customize:     this generator is YOURS. `renderFormFile` (copied beside this
//                file, `templates/form-file.ts`) produces the component body — wrap it,
//                prepend to it, or replace the call entirely with your own renderer.
// composes-with: entity.ts (imports the schemas the form validates against).

import { OBJECT_SUBTYPE_VALUE, type MetaObject, type MetaRoot } from "@metaobjectsdev/metadata";
import {
  perEntity,
  type Generator,
  type GeneratorFactory,
  DEFAULT_OUTPUT_LAYOUT,
  entityOutputPath,
  withClientDirective,
  effectivePackage,
  VIEW_CONTEXT_FORM,
  warnMissingAppOwnedViewDrawings,
  assertNoProjectionWriteGroups,
} from "@metaobjectsdev/codegen-ts/engine";
import {
  formAppOwnedViewFallbackNote,
  formAppOwnedViewFallbacks,
  hasGeneratedFormTarget,
  isOperationInputObject,
  renderFormFile,
  type FormAppOwnedViewFallback,
} from "../templates/form-file.js";

export interface FormFileOpts {
  filter?: (entity: MetaObject) => boolean;
  target?: string;
  /**
   * The app's component map module (UI catalog v0, exporting `components`). Set, the form
   * asks it for every piece of markup (`<ui.Field>`, `<ui.TextInput>`, ...); unset, the
   * form is plain markup. A relative specifier is relative to the output root.
   */
  componentMap?: string;
  /**
   * The app's shared screens module (`defineScreens({ draw, ... })`, exporting `screens`),
   * or `true` to read `draw` from `<ScreensProvider>` / the `draw` prop without importing a
   * module. A relative specifier is relative to the output root.
   */
  screens?: string | boolean;
  /**
   * Whether the form guides the person filling it in: plain messages, a list of the fields that
   * need a fix with a way to each, a cancel button when the page passes `onCancel`, test ids, an
   * optional mark, and an edit that sends only what changed. Unset: a form that asks a component
   * map for its parts is guided when the model has view groups; every other form stays as it was.
   * `true`: every form is. The page (`guided`) and `screens.form.guided` can turn it off.
   */
  guided?: boolean;
  /**
   * The value objects that are the input of an operation the app declares with a word of its own.
   * They get a form like the input of an `operation.*` does. It gives the typed values to the
   * page's `onSubmit`. `filter` still narrows them.
   */
  inputs?: (object: MetaObject) => boolean;
}

/**
 * Forms are opt-in: a user must add `formFile()` to config.generators.
 *
 * Decide per generator what you consume: wire only the generators whose output you
 * actually import, and narrow this one with its `filter` option. There is no `@emit*`
 * metadata attribute — those were never registered vocabulary, so `meta verify` rejects
 * them (ERR_UNKNOWN_ATTR).
 */
export const formFile = function formFile(opts?: FormFileOpts): Generator {
  const userFilter = opts?.filter ?? (() => true);
  const isInput = (entity: MetaObject, root?: MetaRoot): boolean =>
    isOperationInputObject(entity, root)
    || (entity.subType === OBJECT_SUBTYPE_VALUE && !entity.isAbstract && opts?.inputs?.(entity) === true);
  const emit = perEntity((entity, ctx) => {
    if (!ctx.renderContext) {
      throw new Error("form-file: renderContext is required (provided by runGen)");
    }
    // The framework-coupled seam. `withClientDirective` applies the project-level
    // `clientDirective` config knob (FR-040 §6.4); for a directive your framework
    // needs that MetaObjects does not model, prepend it right here.
    const body = withClientDirective(
      renderFormFile(entity, ctx.renderContext, {
        componentMap: opts?.componentMap,
        screens: opts?.screens,
        guided: opts?.guided,
        operationInput: isInput(entity, ctx.renderContext.loadedRoot),
      }),
      ctx.renderContext.clientDirective,
    );
    const outName = isInput(entity, ctx.renderContext.loadedRoot)
      ? ctx.renderContext.valueObjectEmittedName(entity)
      : entity.name;
    return {
      path: entityOutputPath(ctx.config.outputLayout ?? DEFAULT_OUTPUT_LAYOUT, effectivePackage(entity), `${outName}.form.tsx`),
      content: body,
    };
  });
  const generator: Generator = {
    name: "form-file",
    // Marks this generator as part of the CLIENT UI tier — the runner aggregates it
    // into ctx.config.includeUiTier so `agent/ui.md` describes a tier that this run
    // actually emits, rather than one the metadata merely permits.
    provides: { uiTier: true },
    // Always set: AND-composes the framework write-artifact guard
    // (skips abstract types — no instance — and read-only projections —
    // instantiable for read, never for write) with the optional user filter.
    // FR-017 Tier 3: forms are ALWAYS per-subtype. The discriminator base gets
    // NO form (you can't create an abstract base), but each concrete subtype
    // does — even though it has no own writable source (it inherits the base's).
    filter: (e: MetaObject) => {
      // `hasGeneratedFormTarget` composes `hasGeneratedForm` (per-subtype form for a TPH
      // subtype, NO form for a discriminator base, writable non-projection entity otherwise)
      // with concrete `object.value` inputs referenced by an operation's `@inputRef`.
      return userFilter(e) && (hasGeneratedFormTarget(e) || isInput(e));
    },
    generate: async (ctx) => {
      assertNoProjectionWriteGroups(
        ctx.entities.filter((e) => (ctx.selected?.(e) ?? true) && userFilter(e)),
      );
      const fallbacks = new Map<string, FormAppOwnedViewFallback>();
      for (const entity of ctx.entities) {
        if (!ctx.matches(entity) || !(ctx.selected?.(entity) ?? true)) continue;
        for (const [subType, kind] of formAppOwnedViewFallbacks(entity, ctx.loadedRoot)) {
          const prev = fallbacks.get(subType);
          if (prev === undefined) fallbacks.set(subType, kind);
          else if (prev !== kind) fallbacks.set(subType, "both");
        }
      }
      warnMissingAppOwnedViewDrawings(
        ctx,
        fallbacks.keys(),
        VIEW_CONTEXT_FORM,
        opts?.screens,
        (name) => formAppOwnedViewFallbackNote(fallbacks.get(name)),
      );
      return emit(ctx);
    },
  };
  if (opts?.target) {
    generator.target = opts.target;
  }
  return generator;
} as GeneratorFactory<FormFileOpts>;
