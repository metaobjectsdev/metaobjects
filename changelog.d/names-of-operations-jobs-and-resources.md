- **Declared operations, permissions, errors, jobs and resources have generated names in all six
  languages.** The `rules-names` generator is new in Java, Kotlin and Python, and every port's names
  now cover the same model: rename an operation, a job or a resource, and code that used the old
  constant stops building (in Python, importing). Generated-output change — regenerate to pick it up;
  three-way merge preserves hand edits.
  - Java and Kotlin: `ShippingOperations.PriceCheck.NAME` and `.PERMISSION`, `ShipmentRules`,
    `RulePermissions` and `RuleErrorCodes`. Python: `SHIPPING_PRICE_CHECK_NAME`,
    `SHIPPING_PRICE_CHECK_PERMISSION`, and the same lists. Opt-in, like the other generators: add
    `rules-names` (`SpringRulesNamesGenerator`, `KotlinRulesNamesGenerator`) to your generator list.
  - Every operation's API has its full name too (`acme::shipping::Shipping`).
  - A scheduled job's entry gains its full name (`acme::shipping::Warehouse.nightlyExport`), and each
    system gets a file with the name, kind and full name of its resources: databases, object stores,
    queues, streams. They come from `rules-names` in TypeScript, C# and Rust, and from `names` in
    Java, Kotlin and Python.

  Upgrading: a project that already runs the generator sees the added names, and a new
  `<System>Resources` file per system, on its next `gen`. A new file never takes a name another file
  has; it is skipped with a warning. Two names that would become one constant stop `gen` with an
  error naming both. An ejected copy of the generator keeps its old output until you eject it again.
