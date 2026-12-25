# `verify` hidden-field-writable conformance corpus

A `view.hidden` child drops a field from generated forms without denying it on generated
write routes. When a field on a concrete writable entity declares `view.hidden` for forms
and the generated API still accepts it on write, `meta verify` emits the advisory
`WARN_HIDDEN_FIELD_WRITABLE` (never fails the build).

**TypeScript only:** `view.hidden` is registered for TypeScript only in
`spec/metamodel/view.json`.

## Cases

| Case | What it pins |
|---|---|
| `writable-hidden-field` | A `view.hidden` field on a writable entity with no write exclusion warns `WARN_HIDDEN_FIELD_WRITABLE` |
| `form-exclude-clean` | Adding `@formExclude: true` strips the field on write: clean |
| `readonly-clean` | `@mutability: "readOnly"` omits the field from write schemas: clean |
| `autoset-clean` | `@autoSet: "onCreate"` is server-supplied: clean |
| `projection-clean` | A `view.hidden` field on a read-only `object.projection` has no write surface: clean |

Each case directory holds `input/` (loaded strict) and `expected.json` (`{ "findings": [{ "code", "construct" }] }`).
Runner: `server/typescript/packages/cli/test/verify-hidden-field-writable.test.ts`.
