- **runtime-ts: the write row check refuses what the generated Zod schemas refuse.**
  `runValidators` — the row check the ObjectManager runs on every write — let through three
  wrong values the generated insert/update schemas refuse: a value that is not one of a
  `field.enum`'s `@values` (an int-backed enum is checked by its member name, as the write
  contract gives the codec the symbol; an enum array checks each element), a fraction, `NaN`
  or `Infinity` in a `field.int` / `field.long` / `field.currency` given as a JavaScript
  number, and a `field.timestamp` / `field.date` / `field.time` value that is not a real
  date, time or timestamp — an Invalid Date, text outside the generated check's formats, or
  anything that is neither text nor a `Date`. Every refusal names the field
  (`'status' must be one of: DRAFT, PUBLISHED`), and the type messages now name it too
  (`'count' must be a number`, previously `expected number`). Everything the generated check
  accepts still passes: valid `Date` objects and every timestamp/date/time text form the
  runtime itself produces. The generated schemas are unchanged.