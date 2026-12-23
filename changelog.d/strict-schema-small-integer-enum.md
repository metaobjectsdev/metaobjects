- **codegen-ts: the strict contract schema lists a small integer range as a closed set.** With
  `jsonSchemaFile({ profile: "strict" })`, a `field.int` whose declared range (`@min` and `@max` on a
  `validator.numeric`) holds at most 16 values is written as an integer `enum` instead of
  "Minimum: … Maximum: …" prose, so a structured-output host can enforce it. Wider ranges are
  unchanged, and `maxIntegerEnumValues` moves the limit (`0` turns it off). **Regenerated strict
  schemas change** for such fields: commit the new files, or `meta verify --codegen` reports drift.
