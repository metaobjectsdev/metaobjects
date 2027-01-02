- **runtime-ts and dynamic-grid: align temporal filter checks with writes and check undeclared
  members inside lists of value objects.** `@metaobjectsdev/runtime-ts`'s filter format check
  (`filter-value-format.ts`) now accepts hour-only UTC offsets (`+05`), UTC offsets on `field.time`
  (while continuing to refuse offsets on MySQL `TIME`, matching generated MySQL writes), arbitrary
  fractional-second precision, and calendar years `0000`–`0099` (fixing `Date.UTC`'s
  `0`–`99` → `1900`–`1999` mapping), reusing the existing UTC timestamp normalization so offset
  filters find stored rows on SQLite and PostgreSQL. In `examples/dynamic-grid`,
  `declaredValueIssues` now walks arrays of value objects — including lists nested inside value
  objects inside lists — and reports each undeclared member with its element position. Generated
  code is unchanged.
