- **Origin paths accept parent-relative references in every port.** An origin's `@from`, `@of`
  or `@via` written `..::Entity.field` (ADR-0059 sections 2 and 4) was refused with
  `ERR_INVALID_ORIGIN` because the loaders cut the value at its first `.`, inside the `..::`
  prefix. The TypeScript, C#, Java (and so Kotlin), Python and Rust loaders now split it where
  ADR-0059 says, at the first `.` after the last `::`, and resolve it exactly as the qualified
  `pkg::Entity.field` form. The new conformance fixture `origin-parent-relative-refs` loads to the
  same model as its `pkg::` twin, and `error-origin-parent-relative-unresolved` and
  `error-origin-parent-relative-wrong-kind` keep the existing `ERR_INVALID_ORIGIN` refusals. A
  `..::` origin path that climbs above the root package is `ERR_BAD_ATTR_VALUE`, the code every
  other reference uses for that case (`error-origin-parent-relative-over-drop`). No registry,
  manifest or generated output changes. Java (and so Kotlin) now refuses a trailing-dot `@via`
  (such as `acme::Week.days.`) with `ERR_INVALID_ORIGIN`, like the other ports, and reports one
  error per broken origin instead of only the first (`error-origin-via-trailing-dot`).
