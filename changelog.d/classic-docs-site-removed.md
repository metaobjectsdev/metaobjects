- **Breaking — the classic docs site is removed (TypeScript).** `docsSiteFile({ site: "classic" })`
  now throws and points to the explorer (`docsSiteFile()`); an owned classic theme under
  `codegen/docs-site/` is refused with an instruction to delete it and re-run
  `meta eject docs-site`. `@metaobjectsdev/docs-site` no longer exports `generateSite`,
  `DEFAULT_ASSET_BASE`, `SiteOptions`, `SiteResult`, `CLASSIC_TEMPLATE_NAMES` or
  `CLASSIC_ASSET_NAMES`, and `meta eject docs-site` copies the explorer theme only. The
  explorer's output is unchanged.
