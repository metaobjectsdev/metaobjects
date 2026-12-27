// REFERENCE TEMPLATE — copy this into your repo (e.g. codegen/generators/record.ts) and own it.
// Then import it LOCALLY in metaobjects.config.ts:
//   import { recordFile } from "./codegen/generators/record.js";
//
// RUNTIME: this file executes under whatever runs `meta gen` — NODE, even in a Bun
// project. Do not reach for `Bun.*` globals here.
// targets:       React. The emitted component renders through `@metaobjectsdev/react`'s
//                `defaultComponents.Record` (or the app's component map) and reads `draw`
//                from `<ScreensProvider>` or the configured shared screens file.
// use-when:      you want a generated read-only record component per entity or projection.
// emits:         <target>/<Entity>.record.tsx
// customize:     this generator is YOURS. `renderRecordFile` (copied beside this file,
//                `templates/record-file.ts`) produces the component body — wrap it,
//                prepend to it, or replace the call entirely with your own renderer.
// composes-with: entity.ts (imports the Row type the record displays).

import type { MetaObject } from "@metaobjectsdev/metadata";
import {
  perEntity,
  type Generator,
  type GeneratorFactory,
  DEFAULT_OUTPUT_LAYOUT,
  entityOutputPath,
  inputFormsOf,
  servesClientTier,
  withClientDirective,
  effectivePackage,
  VIEW_CONTEXT_RECORD,
  warnMissingAppOwnedViewDrawings,
  assertNoProjectionWriteGroups,
} from "@metaobjectsdev/codegen-ts/engine";
import {
  recordActionWarnings,
  recordAppOwnedViewFallbackNote,
  recordAppOwnedViewFallbacks,
  renderRecordFile,
  type RecordAppOwnedViewFallback,
} from "../templates/record-file.js";

export interface RecordFileOpts {
  filter?: (entity: MetaObject) => boolean;
  target?: string;
  /**
   * The app's component map module (UI catalog v0/v1, exporting `components`). Absent:
   * renders through `defaultComponents.Record`. A relative specifier is relative to the
   * output root.
   */
  componentMap?: string;
  /**
   * The app's shared screens module (`defineScreens({ draw, ... })`, exporting `screens`).
   * Absent: reads `draw` from `<ScreensProvider>` or `props.draw`. A relative specifier is
   * relative to the output root.
   */
  screens?: string;
}

/**
 * Per-entity read-only record component, `<Entity>.record.tsx`.
 */
export const recordFile = function recordFile(opts?: RecordFileOpts): Generator {
  const userFilter = opts?.filter ?? (() => true);
  const emit = perEntity((entity, ctx) => {
    if (!ctx.renderContext) {
      throw new Error("record-file: renderContext is required (provided by runGen)");
    }
    const body = withClientDirective(
      renderRecordFile(entity, ctx.renderContext, {
        componentMap: opts?.componentMap,
        screens: opts?.screens,
        hasInputForm: inputFormsOf(ctx, opts?.target),
      }),
      ctx.renderContext.clientDirective,
    );
    return {
      path: entityOutputPath(ctx.config.outputLayout ?? DEFAULT_OUTPUT_LAYOUT, effectivePackage(entity), `${entity.name}.record.tsx`),
      content: body,
    };
  });
  const generator: Generator = {
    name: "record-file",
    provides: { uiTier: true },
    filter: (e: MetaObject) => userFilter(e) && servesClientTier(e),
    generate: async (ctx) => {
      assertNoProjectionWriteGroups(
        ctx.entities.filter((e) => (ctx.selected?.(e) ?? true) && userFilter(e)),
      );
      const fallbacks = new Map<string, RecordAppOwnedViewFallback>();
      for (const entity of ctx.entities) {
        if (!ctx.matches(entity) || !(ctx.selected?.(entity) ?? true)) continue;
        for (const warning of recordActionWarnings(entity, ctx.loadedRoot, inputFormsOf(ctx, opts?.target))) {
          ctx.warn(`record-file: ${warning}`);
        }
        for (const [subType, kind] of recordAppOwnedViewFallbacks(entity, ctx.loadedRoot)) {
          const prev = fallbacks.get(subType);
          if (prev === undefined) fallbacks.set(subType, kind);
          else if (prev !== kind) fallbacks.set(subType, "both");
        }
      }
      warnMissingAppOwnedViewDrawings(
        ctx,
        fallbacks.keys(),
        VIEW_CONTEXT_RECORD,
        opts?.screens,
        (name) => recordAppOwnedViewFallbackNote(fallbacks.get(name)),
      );
      return emit(ctx);
    },
  };
  if (opts?.target) {
    generator.target = opts.target;
  }
  return generator;
} as GeneratorFactory<RecordFileOpts>;
