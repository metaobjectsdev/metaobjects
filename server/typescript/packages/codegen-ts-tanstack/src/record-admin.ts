import type { MetaObject } from "@metaobjectsdev/metadata";
import { perEntity, type Generator, type GeneratorFactory, entityOutputPath, withClientDirective,
  effectivePackage, assertNoProjectionWriteGroups,
} from "@metaobjectsdev/codegen-ts";
import { hasRecordAdminScreen } from "./record-admin-gate.js";
import { renderAdminScreenFile } from "./templates/admin-screen-file.js";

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
    return {
      path: entityOutputPath(ctx.renderContext.outputLayout, effectivePackage(entity), `${entity.name}.admin.tsx`),
      content: withClientDirective(
        renderAdminScreenFile(entity, ctx.renderContext, {
          componentMap: opts?.componentMap,
          screens: opts?.screens,
        }),
        ctx.renderContext.clientDirective,
      ),
    };
  });
  const generator: Generator = {
    name: "record-admin",
    // Part of the CLIENT UI tier (see form-file.ts).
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
} as GeneratorFactory<RecordAdminOpts | void>;
