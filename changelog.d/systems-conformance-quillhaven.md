- **A systems corpus: six repositories that read the same from every root (TypeScript runner).**
  `fixtures/systems-conformance/quillhaven/` is the systems half of one fictional estate: a parcel
  carrier, a payments provider, a vendor whose product the carrier deploys, and two partners that
  publish no metadata, laid out as six repositories with their own `.metaobjects/config.json`,
  dependency snapshots and locks. A runner checks that each published selection is exactly the
  snapshot its consumers committed, and that every contract package publishes from its own file
  alone; that each repository loads from its own root with only its own dependencies; that every
  package is byte-identical whichever root loads it; and 22 cases (one a known gap the runner skips), each one change that raises a
  loader code or, for a partner's stub replaced by its own package, leaves the model unchanged.
  TypeScript runs it (`cli/test/systems-conformance.test.ts`); the other ports' runners follow.
  Corpus only: no vocabulary or behaviour changed.
