- **`meta verify` checks the systems model (plan row H2, ADR-0070 Amendment 5, TypeScript).** The
  systems provider registers three model rules, so `meta verify` now reports: an API declared in the
  project's own sources that no app provides or two apps provide (`ERR_API_NO_PROVIDER`,
  `ERR_API_TWO_PROVIDERS`); an eventing or batch API that no resource, or several, of its provider's
  system carry (`ERR_API_NOT_CARRIED`); a job that extracts from a resource its role holds no grant on
  (`ERR_EXTRACT_NOT_GRANTED`), a materialized view it may not refresh (`WARN_MATVIEW_NEVER_REFRESHED`,
  advice), or an object missing a field its export promises (`ERR_EXTRACT_SHAPE_MISMATCH`); and a job
  schedule that cannot keep an export's or import's frequency or `@availableBy`, judged by calendar
  period in UTC (`ERR_SCHEDULE_BREAKS_PROMISE`).
  - **Scoped to your own sources.** The provider rules judge only APIs whose package no dependency
    owns, and run only when your own sources declare a `system.software`, so a contract package you
    import without its system is never reported, and a 1.3.0 project with APIs and no systems sees no
    finding. The loaded root carries the dependencies' packages as `MetaRoot.importedPackages`.
  - **The adopted-key advisory moved to the delivery pack.** The design listed `ADV_ADOPTED_KEY_UNNAMED`
    with these rules, but it depends on deployments, so it ships in the delivery pack as
    `WARN_ADOPTED_KEY_UNNAMED` (`packs/delivery/CHANGELOG.md`).
  - **What you will see.** Every project's `meta verify` now has a `model-rules` gate row counting the
    four core rules (`modelRulesCounts` `{ "rules": 4, "providers": 1 }` in `--format json`, the three here and the `security` rules in `security-verify-rules.md`); a model
    with no system finds nothing. `readCron` is exported from `@metaobjectsdev/metadata` and still from
    the delivery pack. No vocabulary changes; `metamodelVersion` is unchanged.
