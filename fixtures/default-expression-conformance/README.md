# Default expression corpus

Is a field's starting value a plain value or a SQL expression? Every port answers from this
one list, and every port's test loads `model.json` and checks `expected.json`.

- `@dbDefault` is a SQL expression, always.
- `@default` is a plain value, except for the exact `spellings` in `expected.json`: the whole
  value, compared without case. They were written before `@dbDefault` existed and still load.
  On a `field.enum` they name a member, so the value stays plain.
- `spellings` is closed. A port's constant must equal it. Do not add a pattern.

`fields` gives, per field of `Sample`: the `expression` the database works out (or null), the
`plain` value (or null), and whether the field has a `startingValue`, so a create may omit it.
`advisories` is what `verify` says, in order, under `advisoryCode`.
