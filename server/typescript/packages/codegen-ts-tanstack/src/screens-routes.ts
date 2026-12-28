import type { MetaRoot } from "@metaobjectsdev/metadata";
import {
  effectivePackage,
  hasScreensPlaces,
  screensPlacesModelOf,
  withClientDirective,
  type Generator,
  type GeneratorFactory,
  type ScreensObjectInfo,
} from "@metaobjectsdev/codegen-ts/engine";
import { renderScreensPlacesFile } from "./templates/screens-places-file.js";
import {
  renderScreensRoutesFile,
  screensRoutesRequiredGenerators,
  type ScreensRoutesRenderOpts,
} from "./templates/screens-routes-file.js";

export interface ScreensRoutesOpts extends Omit<ScreensRoutesRenderOpts, "hasRecordPart"> {
  target?: string;
}

const SCREENS_ROUTES_OPTS = new WeakMap<Generator, ScreensRoutesOpts | undefined>();

function recordPartMatcher(
  root: MetaRoot,
  generators: readonly Generator[] | undefined,
  target: string | undefined,
): (o: ScreensObjectInfo) => boolean {
  const records = generators?.find((g) => g.name === "record-file" && g.target === target);
  const recordParts = new Set(
    records === undefined
      ? []
      : root.objects()
        .filter((o) => records.filter?.(o) ?? true)
        .map((o) => `${effectivePackage(o) ?? ""}::${o.name}`),
  );
  return (o) => recordParts.has(`${o.pkg ?? ""}::${o.name}`);
}

export function screensRoutesRequiredForRun(
  generator: Generator,
  generators: readonly Generator[],
  root: MetaRoot,
): string[] {
  if (!hasScreensPlaces(root)) return [];
  return screensRoutesRequiredGenerators(screensPlacesModelOf(root), {
    derivedScreens: SCREENS_ROUTES_OPTS.get(generator)?.derivedScreens,
    hasRecordPart: recordPartMatcher(root, generators, generator.target),
  });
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
      const hasRecordPart = recordPartMatcher(ctx.loadedRoot, ctx.generators, generator.target);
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
              hasRecordPart,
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
  SCREENS_ROUTES_OPTS.set(generator, opts);
  return generator;
} as GeneratorFactory<ScreensRoutesOpts | undefined>;
