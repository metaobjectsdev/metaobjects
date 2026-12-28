// REFERENCE TEMPLATE — copy this into your repo (e.g. codegen/generators/screen-map.ts) and own it.
// Then import it LOCALLY in metaobjects.config.ts:
//   import { screenMapFile } from "./codegen/generators/screen-map.js";
//
// RUNTIME: this file executes under whatever runs `meta gen`, and the published CLI's
// shebang is `#!/usr/bin/env node` — so it runs under NODE even in a Bun project. Do not
// reach for `Bun.*` globals here; they are undefined and take the whole run down with
// `Bun is not defined`. Use `node:` builtins instead.
// targets:       SVG diagram. It imports nothing.
// use-when:      you want to change where the screen-map SVG lands, its title, or how places
//                are filtered before rendering. The packaged `screenMapFile()` writes it
//                without this file; eject it only to change it.
// emits:         into the `docs` target: screen-map.svg, one box per place with hand pages
//                marked, steps inside their page, free arrows grey, and written arrows colored.
//                A model with no drawn objects and no written `place.page` emits no file.
// customize:     the file name (`fileName`), output directory (`subDir`), diagram title
//                (`title`), and what is rendered (`generate`).
// composes-with: docs-site (its Screens page draws the same SVG with frame/object scoping)
//                and agent-docs (its `agent/screens.md` lists the same places and arrows as text).
//
// HOW IT RUNS. Like every generator: list it in `generators` in metaobjects.config.ts, with
// a `docs` target declared, and `meta gen` writes the SVG (`meta verify --codegen` checks it).

import {
  DOCS_TARGET_NAME,
  buildScreensDocData,
  oncePerRun,
  renderScreenMapSvg,
  type EmittedFile,
  type Generator,
  type GeneratorFactory,
} from "@metaobjectsdev/codegen-ts/engine";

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
