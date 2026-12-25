# Append-only objects API contract conformance (ADR-0074)

Shared generated-lane HTTP conformance corpus for `@appendOnly: true` on `object.entity`:

- `AuditEntry` declares `@appendOnly: true` directly.
- `InheritedEntry` inherits `@appendOnly: true` from abstract `BaseLog`.
- `Note` does not carry `@appendOnly` and keeps normal CRUD.

Every port runs its generated HTTP layer against these scenarios and proves:
- `POST` creates rows (`201`) and `GET` reads them (`200`).
- `PATCH`, `PUT`, and `DELETE` answer `405 {"error": "method_not_allowed"}`.
