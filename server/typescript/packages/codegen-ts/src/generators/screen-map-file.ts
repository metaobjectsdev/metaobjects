// screenMapFile() — the `screen-map` documentation generator.
//
// Emits a standalone, byte-stable SVG diagram (`screen-map.svg`) showing every screen place
// and every move (free arrows grey, written `@opens` arrows colored, hand pages marked,
// nested steps inside their parent page). Zero external binaries (no Graphviz): laid out and
// rendered directly from the model via `buildScreensDocData` + `renderScreenMapSvg`.
//
// Writes to the `docs` target by default (ADR-0034 Amendment 9), held by `meta verify --codegen`.
// Emits nothing when the model has no places (no drawn objects and no written `place.page`).

import type { EmittedFile, Generator, GeneratorFactory } from "../generator.js";
import { oncePerRun } from "../generator.js";
import { DOCS_TARGET_NAME } from "../docs-run.js";
import { buildScreensDocData, renderScreenMapSvg } from "../screens-places-walk.js";

const DEFAULT_FILENAME = "screen-map.svg";

export interface ScreenMapFileOpts {
  /** Output directory prefix relative to the target's outDir. Default: "" (root). */
  subDir?: string;
  /** File name of the emitted SVG. Default `"screen-map.svg"`. */
  fileName?: string;
  /** Optional diagram title printed above the legend. */
  title?: string;
  /** Named output target. Default `"docs"`, which `targets` must declare. */
  target?: string;
}

export const screenMapFile = function screenMapFile(opts?: ScreenMapFileOpts): Generator {
  const dirPrefix = opts?.subDir ? `${opts.subDir.replace(/\/$/, "")}/` : "";
  const fileName = opts?.fileName ?? DEFAULT_FILENAME;

  const generator: Generator = {
    name: "screen-map",
    target: opts?.target ?? DOCS_TARGET_NAME,
    generate: oncePerRun((_entities, ctx) => {
      const projectRoot = ctx.inputRoot ?? ctx.projectRoot;
      const data = buildScreensDocData(ctx.loadedRoot, {
        ...(projectRoot !== undefined && { projectRoot }),
      });
      if (data.places.length === 0) return [];

      const svg = renderScreenMapSvg(data.places, data.arrows, {
        ...(opts?.title !== undefined && { title: opts.title }),
      });
      const files: EmittedFile[] = [{ path: `${dirPrefix}${fileName}`, content: svg }];
      return files;
    }),
  };
  return generator;
} as GeneratorFactory<ScreenMapFileOpts>;
