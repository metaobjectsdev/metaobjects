# `api-contract-conformance/request-key-filters/`: key and back-reference filters without `@filterable`

Cross-port REST contract for filtering on the keys generated screens send without requiring
`@filterable: true` on every key:

- An entity's **single-field primary key** accepts `eq` and `in` (used by record pickers and
  reference batches: `filter[<pk>][in]=...`).
- Each **reference field a to-many relationship of another entity points back through** accepts
  `eq` and `in` (used by related lists and "See all": `filter[<fk>][eq]=...`).
- **No other operator** is admitted on an unmarked key (`gt`, `ne`, `like`, etc. answer
  `400 {"error": "invalid_filter_op", "field": "..."}`).
- **An ordinary unmarked reference** (an `identity.reference` with no to-many relationship pointing
  back through it) and any unmarked plain field are refused with
  `400 {"error": "invalid_filter_field", "field": "..."}`.
- **A credential** (`@secret: true` or `view.password`), even when it is a back-reference key, is
  refused with `400 {"error": "invalid_filter_field", "field": "..."}`.
- **A field marked `@filterable: true`** keeps its full subtype operator band.

## Model

`Program` (to-many `lessons` → `Lesson`), `Instructor` (no to-many), `Vault` (to-many `lessons` →
`Lesson`), and `Lesson` (`id`, `programId` back-reference, `instructorId` ordinary reference,
`secretVaultId` `@secret: true` back-reference, `name` plain unmarked, `status` `@filterable: true`).

`Auth` is a single-table inheritance base with an ordinary reference `customerId`, and `CouponAuth`
and `PermitAuth` are its subtypes. `Customer` has a to-many `couponAuths` → `CouponAuth`. Each route
answers for its own entity: `/auths/coupon` accepts `customerId` with `eq` and `in`, while `/auths`
and `/auths/permit` refuse it.

## Which lanes run it

Generated lane only, across all six ports (TypeScript, C#, Java, Kotlin, Python, Rust).
