- **The `names` generator writes every object's full name, for every object, in all six languages.**
  Beside the short name (`Shipment`) each names file now has the full name
  (`acme::shipping::Shipment`), which timers, logs and loader lookups take: `ShipmentNames.fullName`
  and `Shipment.$fullName` in TypeScript, `ShipmentNames.FullName` in C#, `ShipmentNames.FULL_NAME` in
  Java and Kotlin, `SHIPMENT_FULL_NAME` in Python. Rename the object in the model, and code that used
  the constant stops building. Generated-output change — regenerate to pick it up; three-way merge
  preserves hand edits.
  - Value objects, and projections and reports with no source, get a names file too, holding their names and
    field names and nothing about a table. In Java and C# a report served from a view gets one as
    well. An abstract object gets one only when it has its own table or a stored object extends it.
  - Rust gets its first `names` generator: a `<package>_names` crate with a module per object
    (`acme_shipping_names::shipment::FULL_NAME`, `::TABLE`, `::field::TRACKING_NUMBER`,
    `::column::TRACKING_NUMBER`). It is opt-in: add `"names"` to `metaobjects.config.json`.
  - Java: a names class whose object extends one in another package now names its base class with the
    package, so it compiles.

  Upgrading: a project that already runs `names` sees new files on its next `gen`. A new file never
  takes a name another object's file has; that object is skipped with a warning. An ejected copy of
  the generator keeps its old output until you eject it again.
