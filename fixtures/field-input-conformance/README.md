# Field input corpus

Which fields take input on `create` and on `update`? Every port's `takesInput(field, mode)`
helper answers from this one rule, and every port's test loads `model.json` and checks
`expected.json`:

- A field takes input only when the request accepts it.
- It takes none in either mode when it carries an `origin.*`, is a generated primary key
  (`identity.primary` with `@generation: "increment"` or `"uuid"`), declares `@autoSet`,
  declares `@mutability: "readOnly"`, or belongs to a read-only `object.projection`.
- A `@mutability: "writeOnce"` field, and an assigned primary key (`@generation: "assigned"`
  or omitted), take input on `create` only — never on `update`.
- Every read resolves through `extends` (ADR-0039); `origin.*` is own-only (ADR-0029).
- `@default`, `@dbDefault`, and `@formExclude` do not remove a field from request input:
  the server still accepts caller values for them.

`cases` gives, per `(object, field)`, the expected `create` and `update` booleans.
