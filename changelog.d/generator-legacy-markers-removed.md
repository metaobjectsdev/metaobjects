- **Breaking — the legacy generator markers are removed, and an owned 1.2 copy is refused
  (TypeScript).** `emitsEntityModule`, `emitsQueries`, `emitsNames`, `emitsReportExport`,
  `emitsUiTier`, `emitsHonoRoutes`, `mountsRoutes`, `emitsApiDocs` and `emitsModelDocs` (and
  `provides.modelDocs`) are gone from `Generator`; the `provides` declaration (ADR-0034
  Amendment 12) is the only way to say what a generator writes. `meta gen` now refuses a
  generator that still sets one, naming the marker and its `provides` replacement, instead of
  reading it. The name-based fallbacks that treated a copy named `queries-file`, `entity-file`,
  `routes-file` or a UI generator's name as providing its tier, and the two "ejected before it
  declared `provides`" warnings, are removed with them, as is `UI_TIER_GENERATOR_NAMES`. Generator
  copies ejected in 1.2 or earlier no longer load: re-eject them (`meta eject <name> --force`) or
  replace the markers with `provides` by hand.
