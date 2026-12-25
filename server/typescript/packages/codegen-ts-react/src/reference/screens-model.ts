// REFERENCE TEMPLATE — copy this into your repo (e.g. codegen/generators/screens-model.ts) and own it.
// Then import it LOCALLY in metaobjects.config.ts:
//   import { screensModelFile } from "./codegen/generators/screens-model.js";
//
// RUNTIME: this file executes under whatever runs `meta gen` — NODE, even in a Bun
// project. Do not reach for `Bun.*` globals here.
// targets:       TypeScript web client (`@metaobjectsdev/runtime-web` + `@metaobjectsdev/react`).
// use-when:      you write a shared `screens.ts` (`defineScreens<ScreensModel>({ draw })`)
//                and want the compiler to type-check its `draw` keys against the model's
//                declared app-owned views.
// emits:         <target>/screens-model.ts
// customize:     this generator is YOURS. `renderScreensModelFile` (copied beside this
//                file, `templates/screens-model-file.ts`) writes the type definitions.

import type { MetaObject } from "@metaobjectsdev/metadata";
import { assertNoProjectionWriteGroups, type Generator, type GeneratorFactory } from "@metaobjectsdev/codegen-ts/engine";
import { renderScreensModelFile } from "../templates/screens-model-file.js";

export interface ScreensModelFileOpts {
  filter?: (entity: MetaObject) => boolean;
  target?: string;
  /** Output file path relative to the target outDir. Default: `"screens-model.ts"`. */
  filename?: string;
}

/**
 * Emits `screens-model.ts` — the model-derived TypeScript types (`AppViewKey`,
 * `ScreensDrawKey`, `ScreensModel`) that type `defineScreens<ScreensModel>({ draw })`.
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
