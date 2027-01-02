- **runtime-ts: `ObjectManager` filters keep every operator on a field and every key beside
  `$and` / `$or`.** Previously, `compileEntry` returned after the first matching operator on a
  field — silently dropping later operators in range filters like `{ age: { $gte: 5, $lte: 10 } }`
  and ignoring unknown operators placed beside a known one — and `compileFilter` returned at
  `$and` or `$or`, silently dropping sibling keys on the same object (`{ $or: [...], status: "open" }`).
  Both now compose every condition with `AND` across reads, `count`, `updateMany`, and `deleteMany`,
  keep single-operator output unchanged, and refuse unknown operators by name with `MetadataError`.
  `$and: undefined` and `$or: undefined` are now refused by name instead of silently skipped.
  Generated code is unchanged.
