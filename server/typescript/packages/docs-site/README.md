# @metaobjectsdev/docs-site

HTML documentation-site generator for metaobjects models: the model explorer. It shows what
the software does, the model map with slices and colour-by, a page per object, prompt and
requirement, the traceability matrix, the trace, the API index and the gaps, all drawn from one
`explorer.json`. By default it is one browser app that runs from `file://` and follows the model
while it is open; `output: "static"` writes a page per screen. See
[`docs/features/explorer-site.md`](../../../../docs/features/explorer-site.md). The per-package
"classic" site was removed in 1.3.0.

It is the engine behind the `docs-site` generator, `docsSiteFile()` from
`@metaobjectsdev/codegen-ts/generators` (it was `meta docs --site` until 1.1.0). Output
is deterministic and link-checked.

## Usage (via `meta gen`)

List the generator in `metaobjects.config.ts`, with a `docs` target:

```ts
import { docsSiteFile } from "@metaobjectsdev/codegen-ts/generators";

export default defineConfig({
  // ...
  targets: { docs: { outDir: "./docs/generated" } },
  generators: [/* ... */ docsSiteFile()],
});
```

`meta gen` writes the site to `site/` under the target (`./docs/generated/site/`), beside
whatever other documentation the config lists. Options: `output` (`"app"`, the default, or `"static"`),
`subDir` (default `site`),
`prompts` (an extra directory of prompt `.mustache` sources), `title`, `stamp` (footer
text; default none, so the pages depend on the model alone and `meta verify --codegen`
can check them), `assetBase` (see below) and `target`.

## Offline use: `assetBase`

The explorer needs no network access: its three typefaces (SIL OFL 1.1) are embedded in
`explorer.css`, and it ships its two third-party scripts, Cytoscape.js
3.30.2 (MIT) as `assets/cytoscape.min.js`, and 3d-force-graph 1.77.0 (MIT, bundling three.js)
as `assets/3d-force-graph.min.js`, which the map loads only when a reader switches it to 3D. A
static explorer given an `assetBase` loads them from
`${assetBase}/cytoscape@3.30.2/dist/cytoscape.min.js` and
`${assetBase}/3d-force-graph@1.77.0/dist/3d-force-graph.min.js` instead and ships no copies.
Without them every page still renders and the graphs show a notice.

The app can also follow a running application: open it as `index.html?source=<url>`, where the
URL is the application's `GET {apiPrefix}/_meta/docs` route (`mountMetaDocsRoute` in
`@metaobjectsdev/runtime-ts`). See `docs/features/explorer-site.md`.

## Usage (as a library)

```ts
import { buildDocsView } from "@metaobjectsdev/metadata";
import { generateExplorerSite, readPromptTexts } from "@metaobjectsdev/docs-site";

// root: the loaded model. verify, manifest and routes are optional (docs/features/docs-view.md).
const view = buildDocsView({ root, verify, manifest, routes });
generateExplorerSite({ view, outDir: "docs/site", title: "My Model", texts: readPromptTexts(view, ["prompts"]) });
```

It throws if the generated site contains any dangling link.

## Own your docs-site theme

The site ships with bundled templates + assets. To customize them, copy them into your
repo:

```
meta eject docs-site
```

This writes the explorer's mustache templates to `codegen/docs-site/templates/` (`explorer-*.mustache`) and its CSS/JS to `codegen/docs-site/assets/` — only files that don't already exist, so your edits are
never clobbered (`--force` overwrites). Edit them, then regenerate:

```
meta gen
```

`docsSiteFile()` reads `codegen/docs-site/` and uses your owned copies; any
file you didn't override falls back to the bundled default. The explorer app carries your
owned templates in `explorer-model.js` and draws with them, and writes your owned CSS and JS
in place of its own. The app keeps only each drawn page's title and body, so additions to an
owned `explorer-head.mustache`'s `<head>` (stylesheets, `<style>`, a favicon, `<meta>`) reach the
static export only; put them in your owned `explorer.css` or `explorer.js`. The engine
(`@metaobjectsdev/docs-site`) stays a versioned dependency — you own only the theme.

When calling `generateExplorerSite` directly, pass `templatesDir` / `assetsDir` to point at your
owned copies (a file of the same basename there wins over the bundled one).

## License

Apache-2.0
