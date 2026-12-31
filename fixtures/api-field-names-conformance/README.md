# API field-names conformance

Proves that real outside API field names load, generate, compile, preserve their database column
names, and round-trip through JSON with their original wire names across all six languages:

- **Leading underscore** (`_links` — e.g. GitHub API)
- **Field named like its enclosing class** (`Item.item`, `Record.record` — e.g. OpenAI, GitHub;
  C# CS0542)
- **Reserved words across all six languages** (`from`, `async`, `in`, `is`, `class`, `type`,
  `match`, `fn`, `object`, `val`, `default`, `package` — e.g. Resend `from`)

## Contents

- `model/meta.api-fields.json` — one `object.value` (`Item`) and one stored `object.entity`
  (`Record`) carrying all three categories of field name.
- `payload.json` — wire JSON payloads for `Item` and `Record` and the expected physical database
  column names for `Record`. Every port deserializes the JSON into its generated type, serializes
  it back to JSON, and asserts that every original key and value round-trips intact.
- `collisions/` — models where two fields on the same object map to the same generated member or
  parameter name after escaping. Each port tests the collision models applicable to its own
  escaping rules and asserts that codegen refuses with a clear error naming both fields rather
  than picking silently:
  - `class-escape-collision.json` (`class` + `class_` — Java, Kotlin, Python)
  - `from-escape-collision.json` (`from` + `from_` — Python)
  - `underscore-escape-collision.json` (`_links` + `links_` — Python)
  - `same-as-class-collision.json` (`Item.item` + `Item.item_` — C#)
  - `self-escape-collision.json` (`self` + `self_` — Rust)
  - `ts-param-escape-collision.json` (composite key `default` + `defaultValue` — TypeScript)

| Port | Test |
|---|---|
| TypeScript | `server/typescript/packages/codegen-ts/test/api-field-names-conformance.test.ts` |
| C# | `server/csharp/MetaObjects.Codegen.Tests/ApiFieldNamesConformanceTests.cs` |
| Java | `server/java/codegen-spring/src/test/java/com/metaobjects/generator/spring/SpringApiFieldNamesConformanceTest.java` |
| Kotlin | `server/java/codegen-kotlin/src/test/kotlin/com/metaobjects/generator/kotlin/KotlinApiFieldNamesConformanceTest.kt` |
| Python | `server/python/tests/codegen/test_api_field_names_conformance.py` |
| Rust | `server/rust/metaobjects-codegen/tests/api_field_names_conformance.rs` |
