- **runtime-ts, fix (data loss): a bulk update or delete on one subtype no longer touches its sibling
  subtypes' rows.** When subtypes share one table (`@discriminator` / `@discriminatorValue`),
  `ObjectManager.updateMany` and `ObjectManager.deleteMany` on a subtype also changed or deleted every
  sibling row the filter matched. Both now reach only that subtype's rows. `updateMany` also ignores
  the type column in its data, as `update` does. A bulk write on the base entity still reaches every
  subtype.

  **Who is affected:** TypeScript projects that call `updateMany` or `deleteMany` on a subtype, on
  every `@metaobjectsdev/runtime-ts` release from 0.10.0. Until you upgrade, put the subtype in the
  filter: `om.deleteMany("BridgeAuth", { $and: [{ type: { $eq: "Bridge" } }, filter] })`, where `type`
  is the `@discriminator` field. Do this only when `filter` is not empty: the added condition passes
  the empty-filter check, so an empty `filter` would reach every row of the subtype. Single-row writes,
  generated queries and generated routes were always right. Rows already changed or deleted are not
  restored by upgrading.

  `ObjectManager.createMany` on a subtype, on the same releases, saved its rows without the type (or
  with a different type given in the data), so the subtype could not see them. It now writes the
  subtype's type into every row, as `create` does. Until you upgrade, put the type in each row; rows
  already saved without one need it set by hand.

  The other languages do not have this fault. In Java, one form of it exists from 7.3.0: a
  `deleteObjects` on a subtype whose expression has an `OR` (the "java, fix" entry on grouping the
  expression). Until you upgrade, call `.group()` on that expression before you pass it.
