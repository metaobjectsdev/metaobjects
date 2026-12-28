// docsSiteFile() — the `docs-site` generator: the browsable HTML site of the project's model
// (`@metaobjectsdev/docs-site`), with navigation, search, a page per package and per object,
// and kind-aware ER diagrams. It was `meta docs --site` until 1.1.0 (ADR-0034 Amendment 9).
//
// The site BUILDER stays in its package: it assembles the page data the site's templates
// read, and what an adopter changes is those templates and the assets beside them. `meta eject
// docs-site` copies both into `codegen/docs-site/`, and this generator reads them from there
// when they exist (Amendment 8, ruling 3, as Amendment 9 restates it).
//
// The site is the model explorer: what the software does (the requirement tree), the model
// map, a page per object, prompt, requirement and route, the coverage matrix, the trace and the
// gaps. Every page reads one document, `explorer.json`, which this generator builds from the
// effective model, the requirement ledger the caller computed (`ctx.requirementLedger`), the
// files this run wrote (`ctx.runOutput`) and the routes the run mounts. It runs after every
// other generator, so the files it lists are this run's. By default it writes one browser app
// that draws the pages from that document (`output: "app"`), and `output: "static"` writes
// every page as HTML instead. The per-package "classic" site was removed in 1.3.0.

import { readFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { existsSync } from "node:fs";
import { generateExplorerSite, readPromptTexts, type ExplorerOutput } from "@metaobjectsdev/docs-site";
import type { EmittedFile, GenContext, Generator, GeneratorFactory } from "../generator.js";
import { DOCS_TARGET_NAME } from "../docs-run.js";
import { runDocsView } from "../docs-view-run.js";
import { buildScreensDocData } from "../screens-places-walk.js";
import { makeScratchDir, removeTree } from "../scratch-dir.js";

/** The site lands here, under the target. */
const DEFAULT_SITE_DIR = "site";
/** Where `meta eject docs-site` writes the site's templates and assets, under the project. */
export const OWNED_DOCS_SITE_DIR = "codegen/docs-site";

/** The one site `docsSiteFile()` builds. `site` is accepted only as this value. */
export const DOCS_SITE_EXPLORER = "explorer";
export type DocsSiteKind = typeof DOCS_SITE_EXPLORER;

/** The file every explorer theme template set carries, so an owned classic set (removed in
 *  1.3.0) can be told apart from an owned explorer one. */
const EXPLORER_MARKER_TEMPLATE = "explorer-head.mustache";

export interface DocsSiteFileOpts {
  /** Only `explorer`, the default. `classic` was removed in 1.3.0 and is refused. */
  site?: DocsSiteKind;
  /** `app` (default) writes one browser app that draws every page from the
   *  docs view, runs from `file://` and follows a regenerated model while it is open; `static`
   *  writes a page per screen, for publishing without scripts or indexing for search. */
  output?: ExplorerOutput;
  /** A directory holding prompt `.mustache` sources outside `metaobjects/` and `templates/`,
   *  relative to the project, so the site can show prompt TEXT. */
  prompts?: string;
  /** Output prefix under the target. Default `site`. */
  subDir?: string;
  /** The site's title. Default: the project directory's name. */
  title?: string;
  /** Printed in every page's footer, e.g. a date or a version. Default: none, so the pages
   *  depend on the model alone and `meta verify --codegen` can hold them to it. A date here
   *  makes every day's run differ from the last. */
  stamp?: string;
  /** Where the pages load their third-party CSS and JS from. The explorer ships its graph libraries (Cytoscape and the map's 3D library) with the site
   *  and ignores this unless it is static: a static explorer (`output: "static"`) given one loads both
   *  from it and ships no copies. Give an absolute URL or a root-relative path. See `@metaobjectsdev/docs-site`. */
  assetBase?: string;
  /** Named output target. Default `"docs"`, which `targets` must declare. */
  target?: string;
}

export const docsSiteFile = function docsSiteFile(opts?: DocsSiteFileOpts): Generator {
  const dir = (opts?.subDir ?? DEFAULT_SITE_DIR).replace(/\/$/, "");
  const prefix = dir === "" ? "" : `${dir}/`;
  // An untyped JS config can still say `site: "classic"`.
  const site: unknown = opts?.site;
  if (site !== undefined && site !== DOCS_SITE_EXPLORER) {
    throw new Error(
      `docsSiteFile: site ${JSON.stringify(site)} was removed in 1.3.0; the explorer is the docs site. ` +
        "Drop the `site` option and use `docsSiteFile()`.",
    );
  }
  return {
    name: "docs-site",
    target: opts?.target ?? DOCS_TARGET_NAME,
    // The explorer lists the files the run generated, so it runs after the rest.
    readsRunOutput: true,
    readsMetadataSources: true,
    // ADR-0064: the prompts directory is read beside the model. `templates/` and the owned
    // copy under `codegen/` are fingerprinted for every run already.
    ...(opts?.prompts !== undefined ? { inputs: [opts.prompts] } : {}),
    async generate(ctx) {
      const project = ctx.inputRoot ?? ctx.projectRoot ?? process.cwd();
      return explorerSite(ctx, project, prefix, opts);
    },
  };
} as GeneratorFactory<DocsSiteFileOpts>;

/** Prompt `.mustache` sources are searched beside the model: the source roots, the project's
 *  `templates/` and the `prompts` directory when given. Deduplicated by path: one directory
 *  named twice would be loaded twice. */
function promptSourceDirs(ctx: GenContext, project: string, opts: DocsSiteFileOpts | undefined, roots: readonly string[]): string[] {
  const dirs = [...roots];
  const seen = new Set(dirs.map((d) => resolve(d)));
  const prompts = opts?.prompts === undefined ? undefined : resolve(project, opts.prompts);
  if (prompts !== undefined && !existsSync(prompts)) {
    ctx.warn(`docs-site: the prompts directory does not exist: ${prompts}`);
  }
  for (const d of [join(project, "templates"), ...(prompts !== undefined ? [prompts] : [])]) {
    const abs = resolve(d);
    if (existsSync(abs) && !seen.has(abs)) {
      dirs.push(abs);
      seen.add(abs);
    }
  }
  return dirs;
}

/** The owned site directories `meta eject docs-site` wrote, only those that exist. */
function ownedSiteDirs(project: string): { templatesDir?: string; assetsDir?: string } {
  const templatesDir = join(project, OWNED_DOCS_SITE_DIR, "templates");
  const assetsDir = join(project, OWNED_DOCS_SITE_DIR, "assets");
  return {
    ...(existsSync(templatesDir) && { templatesDir }),
    ...(existsSync(assetsDir) && { assetsDir }),
  };
}

/** The builder writes to a directory (its link check reads the pages back), so a site is built
 *  in a scratch directory and returned as files for the runner to write. `build` returns the
 *  page paths it wrote, relative to that directory. */
async function buildInScratch(prefix: string, build: (outDir: string) => string[] | Promise<string[]>): Promise<EmittedFile[]> {
  const scratch = makeScratchDir("meta-docs-site-");
  try {
    const paths = await build(scratch);
    return paths.map((path) => ({ path: `${prefix}${path}`, content: readFileSync(join(scratch, path), "utf8") }));
  } finally {
    removeTree(scratch);
  }
}

async function explorerSite(ctx: GenContext, project: string, prefix: string, opts: DocsSiteFileOpts | undefined): Promise<EmittedFile[]> {
  // The docs view is built from the model this run already loaded: ids, pages, inheritance and
  // references are the loader's, never re-derived from a serialized copy.
  const view = runDocsView(ctx, "docs-site");
  const texts = readPromptTexts(view, promptSourceDirs(ctx, project, opts, ctx.sourceRoots ?? []));
  const owned = ownedSiteDirs(project);
  if (owned.templatesDir !== undefined && !existsSync(join(owned.templatesDir, EXPLORER_MARKER_TEMPLATE))) {
    throw new Error(
      `docs-site: ${OWNED_DOCS_SITE_DIR}/templates holds the classic site's theme, which was removed in ` +
        `1.3.0 (it has no ${EXPLORER_MARKER_TEMPLATE}). Delete ${OWNED_DOCS_SITE_DIR} and re-run ` +
        "`meta eject docs-site` to own the explorer's theme.",
    );
  }
  const screens = buildScreensDocData(ctx.loadedRoot, { view, projectRoot: project });
  return buildInScratch(prefix, (outDir) => generateExplorerSite({
    view,
    outDir,
    title: opts?.title ?? (basename(project) || "Metadata"),
    stamp: opts?.stamp ?? "",
    texts,
    ...(screens.places.length > 0 && { screens }),
    ...(opts?.output !== undefined && { output: opts.output }),
    ...(opts?.assetBase !== undefined ? { assetBase: opts.assetBase } : {}),
    ...owned,
  }).files);
}
