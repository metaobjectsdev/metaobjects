# Full-name conformance

What each port's `names` generator writes for every object of one model, and that code using a
generated name stops building when the object is renamed.

- `model/` holds three packages: `acme::common`, `acme::shipping` and the nested
  `acme::shipping::returns`. Two objects are called `Shipment` and two are called `Address`, each in
  its own package, so a full name joined from the wrong package fails.
- `expected.json` lists every object with its `name`, `fullName`, `subType`, field names and
  `form`:

| `form` | The object | What its names hold |
|---|---|---|
| `stored` | a table or view holds it (`physical`) | the names, the table or view, and the columns |
| `fragment` | no table of its own, but a stored object extends it | the names and the columns, no table |
| `names` | nothing stores it: a value object, a report with no view | the names only |

- `noFile` lists what gets no file: an abstract object no stored object extends.

Every port also changes the model's text (`Shipment` becomes `Consignment`, `Address` becomes
`PostalAddress`), generates again, and proves that code naming the old constant fails to compile,
or to import on Python.

| Port | Test |
|---|---|
| TypeScript | `server/typescript/packages/codegen-ts/test/full-name-conformance.test.ts` |
| C# | `server/csharp/MetaObjects.Codegen.Tests/FullNameConformanceTests.cs` |
| Java | `server/java/codegen-spring/src/test/java/com/metaobjects/generator/spring/SpringFullNameConformanceTest.java` |
| Kotlin | `server/java/codegen-kotlin/src/test/kotlin/com/metaobjects/generator/kotlin/KotlinFullNameConformanceTest.kt` |
| Python | `server/python/tests/codegen/test_full_name_conformance.py` |
| Rust | `server/rust/metaobjects-codegen/tests/full_name_conformance.rs` |
