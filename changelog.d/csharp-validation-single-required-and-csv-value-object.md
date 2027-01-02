- **C#: report a missing `@required` field once on create, and serialize value objects as JSON in CSV exports.**
  - `MetaObjects.AspNetCore.ValidationIssues.Validate` no longer falls through to
    `Validator.TryValidateObject` after property validation fails on a key already recorded by
    `AddRequired`, and skips property attributes on top-level missing-required defaults. A POST
    omitting a `@required` field now reports a single `invalid_type` issue at `[<wireName>]`
    instead of a second `custom` (or `too_small`) duplicate.
  - `ReportExportGenerator` now emits `ReportExportWriter.JsonCell` and routes scalar
    `field.object` columns through it when an exported object has a value-object column, writing
    compact JSON (with `null` as an empty cell and no formula guard, matching TypeScript, Python,
    Java, Kotlin, and Rust) instead of the CLR class name. Models without a value-object column
    generate byte-identical output.
