// REFERENCE TEMPLATE — copy this into your repo (e.g. codegen/generators/record-admin.ts) and own it.
// Then import it LOCALLY in metaobjects.config.ts:
//   import { recordAdmin } from "./codegen/generators/record-admin.js";
//
// RUNTIME: this file executes under whatever runs `meta gen` — NODE, even in a Bun
// project. Do not reach for `Bun.*` globals here.
// targets:       React + TanStack. The emitted screen renders through the app's component
//                map (UI catalog v0) and calls the generated TanStack hooks, so it is a
//                CLIENT component. If your framework needs a marker directive, prepend it
//                to `renderAdminScreenFile`'s result below.
// use-when:      you want a generated list + create + edit screen per entity that has a
//                generated form and a `layout.dataGrid`.
// emits:         <target>/<Entity>.admin.tsx
// customize:     this generator is YOURS. `renderAdminScreenFile` (copied beside this
//                file, `templates/admin-screen-file.ts`) produces the screen — wrap it,
//                prepend to it, or replace the call entirely with your own renderer.
// composes-with: form.ts, grid.ts, grid-hook.ts and hooks.ts, all into the SAME target
//                (the screen imports their files as siblings); give form.ts and grid.ts
//                the same `componentMap`.

import type { MetaObject } from "@metaobjectsdev/metadata";
import {
  perEntity,
  type Generator,
  type GeneratorFactory,
  entityOutputPath,
  withClientDirective,
  effectivePackage,
  assertNoProjectionWriteGroups,
} from "@metaobjectsdev/codegen-ts/engine";
import { hasRecordAdminScreen } from "@metaobjectsdev/codegen-ts-tanstack";
import { renderAdminScreenFile } from "../templates/admin-screen-file.js";

export interface RecordAdminOpts {
  filter?: (entity: MetaObject) => boolean;
  target?: string;
  /**
   * The app's component map module (UI catalog v0, exporting `components`). Absent: the
   * default map, `@metaobjectsdev/react`'s `defaultComponents` plus
   * `@metaobjectsdev/tanstack`'s `defaultDataGrid`. A relative specifier is relative to
   * the output root. Give `formFile()` and `tanstackGrid()` the same map.
   */
  componentMap?: string;
  /**
   * The app's shared screens module (`defineScreens({ draw, ... })`, exporting `screens`).
   * Set, forwards `screens.draw` to the grid and form. Give `formFile()` and `tanstackGrid()`
   * the same `screens` option.
   */
  screens?: string | boolean;
}

/**
 * Per-entity record-admin screen, `<Entity>.admin.tsx`: list, create and edit, derived
 * from the entity's generated form and its `layout.dataGrid`. No metadata of its own.
 *
 * It imports the files of four other generators from the same target, so wire them
 * beside it: `formFile()`, `tanstackGrid()`, `tanstackGridHook()` and `tanstackQuery()`.
 * Narrow it with `filter`.
 */
export const recordAdmin = function recordAdmin(opts?: RecordAdminOpts): Generator {
  const userFilter = opts?.filter ?? (() => true);
  const emit = perEntity((entity, ctx) => {
    if (!ctx.renderContext) {
      throw new Error("record-admin: renderContext is required (provided by runGen)");
    }
    // The framework-coupled seam: prepend a directive your framework needs here.
    const body = withClientDirective(
      renderAdminScreenFile(entity, ctx.renderContext, {
        componentMap: opts?.componentMap,
        screens: opts?.screens,
      }),
      ctx.renderContext.clientDirective,
    );
    return {
      path: entityOutputPath(ctx.renderContext.outputLayout, effectivePackage(entity), `${entity.name}.admin.tsx`),
      content: body,
    };
  });
  const generator: Generator = {
    name: "record-admin",
    // Part of the CLIENT UI tier: `agent/ui.md` describes the tier this run emits.
    provides: { uiTier: true },
    filter: (e: MetaObject) => userFilter(e) && hasRecordAdminScreen(e),
    generate: async (ctx) => {
      assertNoProjectionWriteGroups(
        ctx.entities.filter((e) => (ctx.selected?.(e) ?? true) && userFilter(e)),
      );
      return emit(ctx);
    },
  };
  if (opts?.target) {
    generator.target = opts.target;
  }
  return generator;
} as GeneratorFactory<RecordAdminOpts | undefined>;
