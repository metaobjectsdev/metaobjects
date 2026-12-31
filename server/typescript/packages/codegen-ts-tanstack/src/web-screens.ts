import type { Generator } from "@metaobjectsdev/codegen-ts";
import { formFile, recordFile } from "@metaobjectsdev/codegen-ts-react";
import type { MetaObject } from "@metaobjectsdev/metadata";
import { screensPages } from "./screens-pages.js";
import { tanstackGrid } from "./tanstack-grid.js";
import { tanstackGridHook } from "./tanstack-grid-hook.js";
import { tanstackQuery } from "./tanstack-query.js";

export interface WebScreensOpts {
  /**
   * The objects that get screens: their names (`"Course"`, or `"learn::Course"` where two
   * packages use one name) or a test. Every object when it is absent.
   */
  views?: readonly string[] | ((entity: MetaObject) => boolean);
  target?: string;
  /** Module of the application's component map. A relative path starts at the output root. */
  componentMap?: string;
  /** Module of the application's shared screens file. A relative path starts at the output root. */
  screens?: string;
  /** `false` writes no forms, so there are no pages to add or edit either. */
  forms?: boolean;
  /** `false` writes the lists, records and forms without the pages around them. */
  pages?: boolean;
}

const namesOf = (e: MetaObject): readonly string[] => [e.name, e.resolutionKey()];

/** A name that matches no object is a mistake in the config, and would otherwise write nothing in silence. */
function checked(generator: Generator, views: readonly string[]): Generator {
  const generate = generator.generate.bind(generator);
  return Object.assign(generator, {
    generate: (ctx: Parameters<Generator["generate"]>[0]) => {
      const known = new Set(ctx.loadedRoot.objects().flatMap(namesOf));
      const unknown = views.filter((v) => !known.has(v));
      if (unknown.length > 0) {
        throw new Error(`webScreens: \`views\` names ${unknown.map((v) => `"${v}"`).join(", ")}, which the model does not have.`);
      }
      return generate(ctx);
    },
  });
}

/**
 * Every generator of the ready-made React screens, set once for a set of views:
 *
 *   generators: [entityFile(), ...webScreens({ views: ["Course", "Lesson"], target: "web" })]
 *
 * The same as `tanstackGrid()`, `tanstackGridHook()`, `tanstackQuery()`, `recordFile()`,
 * `formFile()` and `screensPages()` with one filter, target and look. Each still stands on
 * its own for a project that wants only some of them.
 */
export function webScreens(opts: WebScreensOpts = {}): Generator[] {
  const { views, forms = true, pages = true } = opts;
  const chosen = typeof views === "function" || views === undefined ? undefined : new Set(views);
  const filter = typeof views === "function" ? views : chosen && ((e: MetaObject) => namesOf(e).some((n) => chosen.has(n)));
  const where = {
    ...(filter !== undefined ? { filter } : {}),
    ...(opts.target !== undefined ? { target: opts.target } : {}),
  };
  const look = {
    ...where,
    ...(opts.componentMap !== undefined ? { componentMap: opts.componentMap } : {}),
    ...(opts.screens !== undefined ? { screens: opts.screens } : {}),
  };
  const grid = tanstackGrid(look);
  return [
    chosen === undefined ? grid : checked(grid, [...chosen]),
    tanstackGridHook(where),
    tanstackQuery(where),
    recordFile(look),
    ...(forms ? [formFile(look)] : []),
    ...(pages ? [screensPages(look)] : []),
  ];
}
