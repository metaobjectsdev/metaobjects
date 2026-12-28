- **reporting: check every column of a composite foreign key when deriving `@via` dimension nullability.**
  A report dimension reached through a multi-column `identity.reference` (or a `@cardinality: one`
  relationship crossing one) is now marked required only when every FK column exists and is
  effectively required (`@required` or `validator.required`), rather than checking only the first
  column. Fixed across TypeScript, Java (and Kotlin via `ReportShape`), C#, Python, and Rust, and
  pinned by `fixtures/persistence-conformance/report-shapes.json`.
