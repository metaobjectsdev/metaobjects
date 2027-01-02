- **rust: cross-field rules compare `field.float` by its own shortest decimal digits instead of
  raw `f64::from` widening.** Generated `validate()` previously widened `f32` operands with
  `f64::from` before comparing against `field.double`, `field.decimal`, or numeric literals,
  turning `0.7_f32` into `0.699999988079071` and causing `eq` and `gte` rules to refuse valid
  equal values (and `lt`, `gt`, `lte`, `ne` to disagree in either direction). `meta_support::wire`
  now exposes `float_f64` (shared with `wire::float` serialization) and `Decimal::from_f32`, and
  generated comparison and gating rules use them so `field.float` matches TypeScript and the
  other ports. Generated-output change — regenerate with `cargo meta gen` to pick it up.
