// REFERENCE TEMPLATE — copy this into your repo (e.g. codegen/generators/screens-routes.ts) and own it.
// Then import it LOCALLY in metaobjects.config.ts:
//   import { screensRoutes } from "./codegen/generators/screens-routes.js";
//
// RUNTIME: this file executes under whatever runs `meta gen` — NODE, even in a Bun
// project. Do not reach for `Bun.*` globals here.
// targets:       React + TanStack. Emits typed places, addresses, `words` keys, `canOpen`,
//                per-frame menus from `app.client @shell`, model-typed `useOpen`, and
//                `<ScreensApp>` routes over `webOpen` (no extra router dependency).
// use-when:      your model declares `place.page` nodes or an `app.client @shell` frame and
//                you want generated places, menus, permission checks, and routes.
// emits:         <target>/screens.places.ts, <target>/screens.routes.tsx
// customize:     this generator is YOURS. `renderScreensPlacesFile` and
//                `renderScreensRoutesFile` (copied beside this file under `templates/`)
//                produce the file contents — wrap or edit them directly.
// composes-with: entity.ts, form.ts, grid.ts, grid-hook.ts and hooks.ts into the SAME target
//                (record.ts too: in a model with `group.views` the record screen shows its part)
//                (or pass `{ derivedScreens: "custom" }` when rendering derived screens dynamically).

import {
  effectivePackage,
  hasScreensPlaces,
  screensPlacesModelOf,
  withClientDirective,
  type Generator,
  type GeneratorFactory,
} from "@metaobjectsdev/codegen-ts/engine";
import { renderScreensPlacesFile } from "../templates/screens-places-file.js";
import { renderScreensRoutesFile, type ScreensRoutesRenderOpts } from "../templates/screens-routes-file.js";

export interface ScreensRoutesOpts extends Omit<ScreensRoutesRenderOpts, "hasRecordPart"> {
  target?: string;
}

/**
 * Generates `screens.places.ts` and `screens.routes.tsx` from the model's screen map
 * (`place.page`, derived object places, and `app.client @shell` frames).
 */
export const screensRoutes = function screensRoutes(opts?: ScreensRoutesOpts): Generator {
  const generator: Generator = {
    name: "screens-routes",
    provides: { uiTier: true },
    generate: (ctx) => {
      if (!ctx.renderContext) {
        throw new Error("screens-routes: renderContext is required (provided by runGen)");
      }
      if (!hasScreensPlaces(ctx.loadedRoot)) return [];
      const model = screensPlacesModelOf(ctx.loadedRoot);
      // The record screen shows the generated `<Entity>Record` where `recordFile()` writes one.
      const records = ctx.generators?.find((g) => g.name === "record-file" && g.target === opts?.target);
      const recordParts = new Set(
        records === undefined
          ? []
          : ctx.loadedRoot.objects()
            .filter((o) => records.filter?.(o) ?? true)
            .map((o) => `${effectivePackage(o) ?? ""}::${o.name}`),
      );
      return [
        {
          path: "screens.places.ts",
          content: renderScreensPlacesFile(model, ctx.renderContext),
        },
        {
          path: "screens.routes.tsx",
          content: withClientDirective(
            renderScreensRoutesFile(model, ctx.renderContext, {
              componentMap: opts?.componentMap,
              derivedScreens: opts?.derivedScreens,
              hasRecordPart: (o) => recordParts.has(`${o.pkg ?? ""}::${o.name}`),
            }),
            ctx.renderContext.clientDirective,
          ),
        },
      ];
    },
  };
  if (opts?.target) {
    generator.target = opts.target;
  }
  return generator;
} as GeneratorFactory<ScreensRoutesOpts | undefined>;
