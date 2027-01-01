- **rust: `field.float` values serialize with their shortest decimal digits instead of their `f64`
  widening.** Generated structs keep the `f32` type and annotate single, optional, list and map
  `field.float` members with `#[serde(serialize_with = "meta_support::wire::float")]`, which parses
  each `f32`'s shortest decimal text as `f64` before handing it to serde. A `0.7_f32` now reaches
  prompts and the database as `0.7` rather than `0.699999988079071`, matching the other five ports,
  without rounding or changing `field.double` or `field.decimal`.
