- **`meta verify` hands model rules the project's settings, and settings choose a product for one
  resource (ADR-0070, TypeScript only, experimental).** `ModelRule.check(root, context?)` takes a
  second argument, `ModelRuleContext`, whose `settings` is the loaded `.metaobjects/settings.json`
  (with what it extends), or undefined when the project has none. `meta verify` reads the file
  only when some provider registers a model rule; a settings file that does not load fails the
  model-rules gate with its `ERR_SETTINGS_*` code, and the rules then run without settings. A
  rule written for the one-argument form keeps working. In `@metaobjectsdev/sdk`, the settings
  file gains `resources` (a resource's own settings, keyed `pkg::System.resource`; chiefly its
  `product`), read by `resolveResource` as a new layer `resource` between `resourceDefaults` and
  `purpose` when the caller names the resource. `placement` entries are now typed (`location`,
  `purpose`, `environment`, `system`, `target`) and a target they name must be declared
  (`ERR_SETTINGS_UNKNOWN_TARGET`); the sdk exports `PlacementRule` and `PLACEMENT_KEYS`. The
  delivery pack's settings rules are the first rule to read them.
