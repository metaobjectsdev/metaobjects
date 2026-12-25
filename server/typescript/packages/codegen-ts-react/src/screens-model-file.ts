import type { MetaObject } from "@metaobjectsdev/metadata";
import { assertNoProjectionWriteGroups, type Generator, type GeneratorFactory } from "@metaobjectsdev/codegen-ts";
import { renderScreensModelFile } from "./templates/screens-model-file.js";

export interface ScreensModelFileOpts {
  filter?: (entity: MetaObject) => boolean;
  target?: string;
  /** Output file path relative to the target outDir. Default: `"screens-model.ts"`. */
  filename?: string;
}

/**
 * Emits `screens-model.ts` — the model-derived TypeScript types (`AppViewKey`,
 * `ScreensDrawKey`, `ScreensModel`) that type `defineScreens<ScreensModel>({ draw })`.
 *
 * Any app-owned `view.<name>` declared on a field in the model becomes a legal key of
 * `draw`; a key for a view the model does not have fails to compile.
 */
export const screensModelFile = function screensModelFile(opts?: ScreensModelFileOpts): Generator {
  const userFilter = opts?.filter ?? (() => true);
  const filename = opts?.filename ?? "screens-model.ts";
  const generator: Generator = {
    name: "screens-model",
    provides: { uiTier: true },
    filter: (e: MetaObject) => userFilter(e),
    generate: (ctx) => {
      const matched = ctx.entities.filter((e) => ctx.matches(e));
      assertNoProjectionWriteGroups(matched);
      return [
        {
          path: filename,
          content: renderScreensModelFile(matched),
        },
      ];
    },
  };
  if (opts?.target) {
    generator.target = opts.target;
  }
  return generator;
} as GeneratorFactory<ScreensModelFileOpts>;
