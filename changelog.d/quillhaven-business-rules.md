- **The Quillhaven corpus exercises the experimental business-rules vocabulary.** The fictional
  carrier now declares a `Shipment.status` lifecycle (ten states, twelve `transition.action`s, a guard
  condition, a public transition), a `DepotApi` of commands and queries that claim transitions, name
  their entity, answer lists and declare errors, a permission on every operation and transition, and
  Parcels sets the strict `rules` and `verify.lifecycle` settings. It also fills the systems
  attributes it did not use (`resource.volume`, `@publicRead`, `@residency` on a key-value store,
  queue and stream, `@carries` on a queue, `@issuerSystem`, a service role's `@credential`) and adds
  Ledger's `ChargeEvents` event API. The systems-conformance rules arm now also runs the
  business-rules gate under each repository's own settings, and a `"rules"` case stage pins two of
  its findings; every port runs both. The delivery pack's Quillhaven expectations and the compose
  goldens are regenerated to match. No metadata vocabulary changes.
