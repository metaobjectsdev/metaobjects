# Rules-names conformance

What each port generates for the names a model's rules and systems declare: operations with their
API, permission and errors, lifecycle states and transitions, and each system's scheduled jobs and
resources. Code using a generated name stops building when the node is renamed.

- `model/` holds two packages, `acme::shipping` and `acme::shipping::returns`. Each has an API called
  `Shipping`, an operation called `priceCheck` and a system called `Warehouse` with a resource called
  `drops`, so a full name joined from the wrong package fails.
- `expected.json` lists every name. `permission` is `null` where there is nothing to ask the policy:
  a `@public` operation or transition, and a transition a declared command makes. `manualBackfill`
  has no `@schedule`, so it is in no list.
- A child of a system is addressed `package::System.child`, the form the loader's own systems rules
  use in every port.

`jobs` and `resources` come from the generator that writes a port's system files: `rules-names` in
TypeScript, C# and Rust, `names` in Java, Kotlin and Python. The rest comes from `rules-names`
everywhere.

Every port also changes the model's text (`priceCheck` becomes `quotePrice`, `drops` becomes
`uploads`, `nightlyExport` becomes `eveningExport`), generates again, and proves that code naming the
old constants fails to compile, or to import on Python.

| Port | Test |
|---|---|
| TypeScript | `server/typescript/packages/codegen-ts/test/rules-names-conformance.test.ts` |
| C# | `server/csharp/MetaObjects.Codegen.Tests/RulesNamesConformanceTests.cs` |
| Java | `server/java/codegen-spring/src/test/java/com/metaobjects/generator/spring/SpringRulesNamesConformanceTest.java` |
| Kotlin | `server/java/codegen-kotlin/src/test/kotlin/com/metaobjects/generator/kotlin/KotlinRulesNamesConformanceTest.kt` |
| Python | `server/python/tests/codegen/test_rules_names_conformance.py` |
| Rust | `server/rust/metaobjects-codegen/tests/rules_names_conformance.rs` |
