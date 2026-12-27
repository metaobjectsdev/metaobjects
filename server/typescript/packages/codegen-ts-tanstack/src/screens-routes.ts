import {
  effectivePackage,
  hasScreensPlaces,
  screensPlacesModelOf,
  withClientDirective,
  type Generator,
  type GeneratorFactory,
} from "@metaobjectsdev/codegen-ts/engine";
import { renderScreensPlacesFile } from "./templates/screens-places-file.js";
import { renderScreensRoutesFile, type ScreensRoutesRenderOpts } from "./templates/screens-routes-file.js";

export interface ScreensRoutesOpts extends Omit<ScreensRoutesRenderOpts, "hasRecordPart"> {
  target?: string;
}

/**
 * Generates the application's typed places, addresses, `words` keys, `canOpen`,
 * per-frame menus (`app.client @shell`), typed `useOpen`, and `<ScreensApp>` routes.
 *
 * Emits `screens.places.ts` and `screens.routes.tsx` ONLY when the model declares at
 * least one written `place.page` or `app.client @shell` frame; without either it emits
 * nothing so existing models generate byte-for-byte what they did before.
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
